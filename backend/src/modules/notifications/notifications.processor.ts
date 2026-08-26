import { NotificationStatus } from '@prisma/client';
import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import { prisma } from '../../lib/prisma';
import { filterProjectMembers } from '../../shared/permissions';
import { publicUserSelect } from '../../shared/selectors';
import { getEmailProvider, type EmailProvider } from './email.provider';
import {
  buildIssueLink,
  buildProjectLink,
  renderNotificationEmail,
  sanitiseHeaderValue,
} from './email.templates';
import { parseNotificationPayload, type OutboxRecord } from './notifications.schema';

/**
 * Outbox delivery. Runs out of band, so a slow or broken email provider can never fail a
 * user's request, and a committed domain change can never lose its notification intent.
 *
 * Two properties matter more than throughput here:
 *
 * - **At most one send per attempt.** A row is claimed with a conditional `updateMany` on
 *   `(id, status, attempts)` *before* the provider is called. Losing that race means another
 *   pass owns the row, so it is skipped rather than sent twice. Because the claim only bumps
 *   `attempts` and leaves the row `PENDING`, a process that dies mid-send leaves no stuck
 *   intermediate state: the row is retried naturally, and `NOTIFICATIONS_MAX_ATTEMPTS`
 *   bounds how often.
 * - **Authorisation is re-derived at send time.** Membership when the row was enqueued is
 *   not permission to receive the email now; a recipient who has since been removed from the
 *   project gets the notification `CANCELLED`, never delivered.
 */

export interface ProcessResult {
  claimed: number;
  sent: number;
  failed: number;
  cancelled: number;
  retrying: number;
}

/** `skipped` == the claim was lost to a concurrent pass; the row is not ours this time. */
type RowOutcome = 'skipped' | 'sent' | 'failed' | 'cancelled' | 'retrying';

const EMPTY_RESULT: ProcessResult = {
  claimed: 0,
  sent: 0,
  failed: 0,
  cancelled: 0,
  retrying: 0,
};

/** Explicit column list: exactly `OutboxRecord`, so the query and the type cannot drift. */
const OUTBOX_SELECT = {
  id: true,
  type: true,
  status: true,
  recipientUserId: true,
  projectId: true,
  issueId: true,
  actorId: true,
  payload: true,
  attempts: true,
} as const;

const MAX_ERROR_LENGTH = 500;

/** Immutable tally: a new result per row, never a mutated accumulator. */
function tally(result: ProcessResult, outcome: RowOutcome): ProcessResult {
  if (outcome === 'skipped') return result;
  const claimed = result.claimed + 1;
  switch (outcome) {
    case 'sent':
      return { ...result, claimed, sent: result.sent + 1 };
    case 'failed':
      return { ...result, claimed, failed: result.failed + 1 };
    case 'cancelled':
      return { ...result, claimed, cancelled: result.cancelled + 1 };
    case 'retrying':
      return { ...result, claimed, retrying: result.retrying + 1 };
    default: {
      const unreachable: never = outcome;
      throw new Error(`Unhandled notification outcome: ${String(unreachable)}`);
    }
  }
}

/**
 * A stored `lastError` is operator-facing text, not a diagnostic dump: message only, control
 * characters stripped, credentials and connection strings redacted, and length-bounded. No
 * stack trace and no environment value is ever written to a database column.
 */
function sanitiseError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  // Single-lined by the same helper the templates use, so a multi-line provider message
  // cannot turn a `lastError` column into forged structure either.
  const redacted = sanitiseHeaderValue(
    (raw || 'Unknown error')
      .replace(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/\S+/gi, '[redacted-uri]')
      .replace(/\/\/[^\s/@]+:[^\s/@]+@/g, '//[redacted]@'),
  );
  return redacted.length > MAX_ERROR_LENGTH ? redacted.slice(0, MAX_ERROR_LENGTH) : redacted;
}

/** `updateMany` rather than `update`: a row cascade-deleted meanwhile must not throw. */
async function finalise(
  id: string,
  data: { status: NotificationStatus; sentAt?: Date; lastError: string | null },
): Promise<void> {
  await prisma.notificationOutbox.updateMany({ where: { id }, data });
}

/**
 * Claims the row for this pass by bumping `attempts` while it is still `PENDING` at the
 * attempt count we read. Exactly one concurrent pass can win.
 */
async function claimRow(row: OutboxRecord): Promise<boolean> {
  try {
    const claimed = await prisma.notificationOutbox.updateMany({
      where: { id: row.id, status: NotificationStatus.PENDING, attempts: row.attempts },
      data: { attempts: row.attempts + 1 },
    });
    return claimed.count === 1;
  } catch (error) {
    logger.error(`notification ${row.id}: could not be claimed`, error);
    return false;
  }
}

async function cancel(row: OutboxRecord, reason: string): Promise<RowOutcome> {
  await finalise(row.id, { status: NotificationStatus.CANCELLED, lastError: reason });
  return 'cancelled';
}

async function fail(row: OutboxRecord, reason: string): Promise<RowOutcome> {
  await finalise(row.id, { status: NotificationStatus.FAILED, lastError: reason });
  return 'failed';
}

/** Keeps the attempt already recorded by the claim; parks the row once attempts run out. */
async function recordSendFailure(row: OutboxRecord, error: unknown): Promise<RowOutcome> {
  const attempts = row.attempts + 1;
  const lastError = sanitiseError(error);
  logger.error(
    `notification ${row.id}: send failed (attempt ${attempts}/${env.NOTIFICATIONS_MAX_ATTEMPTS})`,
    error,
  );

  if (attempts >= env.NOTIFICATIONS_MAX_ATTEMPTS) {
    return fail(row, lastError);
  }
  // Status stays PENDING, so a later pass retries it.
  await prisma.notificationOutbox.updateMany({ where: { id: row.id }, data: { lastError } });
  return 'retrying';
}

/** Delivers one already-claimed row. */
async function deliver(row: OutboxRecord, provider: EmailProvider): Promise<RowOutcome> {
  const stillMember = await filterProjectMembers(prisma, row.projectId, [row.recipientUserId]);
  if (stillMember.length === 0) {
    return cancel(row, 'Suppressed: recipient is no longer a member of this project.');
  }

  const recipient = await prisma.user.findUnique({
    where: { id: row.recipientUserId },
    select: publicUserSelect,
  });
  if (!recipient) {
    return cancel(row, 'Suppressed: recipient no longer exists.');
  }

  const payload = parseNotificationPayload(row.type, row.payload);
  if (!payload) {
    // Permanent by nature: re-reading the same stored payload cannot start matching.
    return fail(row, `Unrecognised payload for notification type ${row.type}.`);
  }

  const link = row.issueId ? buildIssueLink(row.issueId) : buildProjectLink(row.projectId);
  const email = renderNotificationEmail({
    type: row.type,
    payload,
    recipientName: recipient.name,
    link,
  });

  try {
    await provider.send({ to: recipient.email, from: env.EMAIL_FROM, ...email });
  } catch (error) {
    return recordSendFailure(row, error);
  }

  await finalise(row.id, {
    status: NotificationStatus.SENT,
    sentAt: new Date(),
    lastError: null,
  });
  return 'sent';
}

async function processRow(row: OutboxRecord, provider: EmailProvider): Promise<RowOutcome> {
  const claimed = await claimRow(row);
  if (!claimed) return 'skipped';
  return deliver(row, provider);
}

/**
 * Processes one batch of pending notifications, oldest first. One row's failure never aborts
 * the batch. `provider` exists so tests can inject a recording provider — there is no
 * mutable global test seam.
 */
export async function processPendingNotifications(
  options: { provider?: EmailProvider; limit?: number } = {},
): Promise<ProcessResult> {
  const provider = options.provider ?? getEmailProvider();
  const rows = await prisma.notificationOutbox.findMany({
    where: {
      status: NotificationStatus.PENDING,
      attempts: { lt: env.NOTIFICATIONS_MAX_ATTEMPTS },
    },
    orderBy: { createdAt: 'asc' },
    take: options.limit ?? env.NOTIFICATIONS_BATCH_SIZE,
    select: OUTBOX_SELECT,
  });

  let result = EMPTY_RESULT;
  for (const row of rows) {
    // An unexpected throw here (a database blip, say) leaves the claimed row PENDING with
    // its attempt recorded, so it is retried on a later pass and stays bounded.
    const outcome = await processRow(row, provider).catch((error: unknown): RowOutcome => {
      logger.error(`notification ${row.id}: unexpected delivery error`, error);
      return 'retrying';
    });
    result = tally(result, outcome);
  }
  return result;
}
