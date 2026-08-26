import {
  NotificationType,
  Prisma,
  type IssuePriority,
  type IssueStatus,
  type Role,
} from '@prisma/client';
import type { Db } from '../../lib/prisma';
import { filterProjectMembers } from '../../shared/permissions';
import type { NotificationIntent, NotificationPayloadFor } from './notifications.schema';

/**
 * The enqueue half of the transactional outbox (docs/02 §17).
 *
 * Every `enqueue*` takes the caller's `Db` — the interactive-transaction client of the domain
 * write that caused the event — so the intent row and the domain change commit or roll back
 * together. There is no "send" here and no network call: this file only decides *who* should
 * be told *what*, and writes that down. `notifications.processor.ts` delivers it later.
 *
 * Two rules constrain every function below and are the reason this file exists at all:
 *
 *   1. A recipient must be a CURRENT project member. Eligibility is decided only by
 *      `filterProjectMembers` (INVARIANTS #2) — email must never become a second access
 *      path into a project the recipient cannot open in the app.
 *   2. Nobody is notified about their own action.
 *
 * Payloads carry only the fields docs/01 §6.1 whitelists. No issue description, no comment
 * body, no email address, no id the recipient could not already see. `notifications.schema.ts`
 * is `.strict()`, so an extra field here becomes an undeliverable row rather than a leak.
 */

/** Project fields every payload carries, plus the actor's display name when known. */
type ProjectFields = {
  projectName: string;
  projectKey: string;
  actorName?: string;
};

/**
 * The four issue events share exactly these fields; status/priority add `from`/`to`.
 *
 * `issueTitle` is copied verbatim from the issue, and `displayText` in `notifications.schema.ts`
 * caps a payload field at 200 characters — exactly the issue-title cap in `issues.schema.ts`,
 * with no slack. Raising the title cap without raising `displayText` would not fail here or at
 * typecheck: the row would be written, then rejected by `parseNotificationPayload` at delivery
 * and parked as FAILED, so long-titled issues would silently stop notifying. Deliberately not
 * truncated here — a payload bound is not a reason to alter what the issue actually says, and
 * validating it at enqueue time would roll back a legitimate issue update over a cosmetic
 * limit. Change the two bounds together.
 */
type IssueFields = ProjectFields & { issueTitle: string };

/** What an issue event needs to know about its issue. Never includes the description. */
interface IssueFacts {
  title: string;
  reporterId: string;
  assigneeId: string | null;
}

/**
 * Reporter + current assignee, minus the actor, deduped, reporter first.
 *
 * Deliberately NOT every project member: IssueHub has no watchers and no @mentions (both
 * explicitly out of scope in docs/01 §6), so the reporter and the assignee are the only
 * users with a domain relationship to an issue. Mailing a whole project on every comment
 * would be noise nobody asked for.
 *
 * Pure and order-stable so it can be unit tested without a database.
 */
export function selectIssueNotificationRecipients(input: {
  reporterId: string;
  assigneeId: string | null;
  actorId: string;
}): string[] {
  return [input.reporterId, input.assigneeId]
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .filter((id) => id !== input.actorId)
    .filter((id, index, ids) => ids.indexOf(id) === index);
}

/**
 * A referenced row vanished inside the very transaction that wrote it — a broken invariant,
 * not a client mistake. Thrown as a plain Error so it is logged with its stack and answered
 * with the fixed 500, never mistaken for a 404.
 */
function missing(what: string, id: string): Error {
  return new Error(`Cannot build a notification: ${what} ${id} was not found`);
}

async function loadProjectFields(db: Db, projectId: string, actorId: string): Promise<ProjectFields> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { name: true, key: true },
  });
  if (!project) throw missing('project', projectId);

  // Omitted rather than guessed when the actor cannot be loaded (the payload schema
  // makes `actorName` optional precisely so a deleted actor is still deliverable).
  const actor = await db.user.findUnique({ where: { id: actorId }, select: { name: true } });

  return {
    projectName: project.name,
    projectKey: project.key,
    ...(actor ? { actorName: actor.name } : {}),
  };
}

async function loadIssueFacts(db: Db, issueId: string): Promise<IssueFacts> {
  const issue = await db.issue.findUnique({
    where: { id: issueId },
    select: { title: true, reporterId: true, assigneeId: true },
  });
  if (!issue) throw missing('issue', issueId);
  return issue;
}

/** Candidates minus the actor, then narrowed to current members. The authorization boundary. */
function eligibleRecipients(
  db: Db,
  projectId: string,
  candidates: readonly string[],
  actorId: string,
): Promise<string[]> {
  return filterProjectMembers(
    db,
    projectId,
    candidates.filter((id) => id !== actorId),
  );
}

/**
 * Writes the intents. One `createMany`, so a fan-out costs one statement.
 * Errors propagate: this runs inside the domain transaction, and a notification we cannot
 * record is a reason to roll the domain change back rather than to lose the notification.
 */
export async function enqueueNotifications(db: Db, intents: NotificationIntent[]): Promise<void> {
  if (intents.length === 0) return;

  await db.notificationOutbox.createMany({
    data: intents.map((intent) => ({
      type: intent.type,
      recipientUserId: intent.recipientUserId,
      projectId: intent.projectId,
      issueId: intent.issueId ?? null,
      actorId: intent.actorId ?? null,
      // The only cast in this file, at the Json column boundary. The object was built as
      // a `NotificationPayloadFor<T>` above, so the contract is checked before this point.
      payload: intent.payload as unknown as Prisma.InputJsonValue,
    })),
  });
}

export async function enqueueMemberAdded(
  db: Db,
  args: { projectId: string; recipientUserId: string; actorId: string; role: Role },
): Promise<void> {
  const recipients = await eligibleRecipients(
    db,
    args.projectId,
    [args.recipientUserId],
    args.actorId,
  );
  if (recipients.length === 0) return;

  const fields = await loadProjectFields(db, args.projectId, args.actorId);
  const payload: NotificationPayloadFor<typeof NotificationType.PROJECT_MEMBER_ADDED> = {
    ...fields,
    role: args.role,
  };

  await enqueueNotifications(
    db,
    recipients.map((recipientUserId) => ({
      type: NotificationType.PROJECT_MEMBER_ADDED,
      recipientUserId,
      projectId: args.projectId,
      actorId: args.actorId,
      payload,
    })),
  );
}

export async function enqueueIssueAssigned(
  db: Db,
  args: { issueId: string; projectId: string; assigneeId: string; actorId: string },
): Promise<void> {
  const recipients = await eligibleRecipients(
    db,
    args.projectId,
    [args.assigneeId],
    args.actorId,
  );
  if (recipients.length === 0) return;

  const payload: NotificationPayloadFor<typeof NotificationType.ISSUE_ASSIGNED> =
    await loadIssueFields(db, args.issueId, args.projectId, args.actorId);

  await enqueueNotifications(
    db,
    recipients.map((recipientUserId) => ({
      type: NotificationType.ISSUE_ASSIGNED,
      recipientUserId,
      projectId: args.projectId,
      issueId: args.issueId,
      actorId: args.actorId,
      payload,
    })),
  );
}

async function loadIssueFields(
  db: Db,
  issueId: string,
  projectId: string,
  actorId: string,
): Promise<IssueFields> {
  const issue = await loadIssueFacts(db, issueId);
  const project = await loadProjectFields(db, projectId, actorId);
  return { ...project, issueTitle: issue.title };
}

/**
 * Reporter + current assignee of the issue as it stands NOW, membership-filtered, together
 * with the payload fields. `null` when nobody is left to notify, so callers write nothing.
 *
 * Callers run this after their own update inside the same transaction, so "current assignee"
 * means the post-update assignee — a hand-off notifies the new owner, not the old one.
 */
async function resolveIssueWatchers(
  db: Db,
  args: { issueId: string; projectId: string; actorId: string },
): Promise<{ recipients: string[]; fields: IssueFields } | null> {
  const issue = await loadIssueFacts(db, args.issueId);
  const candidates = selectIssueNotificationRecipients({
    reporterId: issue.reporterId,
    assigneeId: issue.assigneeId,
    actorId: args.actorId,
  });
  const recipients = await eligibleRecipients(db, args.projectId, candidates, args.actorId);
  if (recipients.length === 0) return null;

  const project = await loadProjectFields(db, args.projectId, args.actorId);
  return { recipients, fields: { ...project, issueTitle: issue.title } };
}

/**
 * The shared shape of the three "something happened to an issue you care about" events:
 * resolve the watchers once, then fan one intent out per watcher. `buildPayload` adds
 * whatever the specific event contributes beyond the common issue fields.
 */
async function enqueueIssueEvent<T extends NotificationType>(
  db: Db,
  type: T,
  args: { issueId: string; projectId: string; actorId: string },
  buildPayload: (fields: IssueFields) => NotificationPayloadFor<T>,
): Promise<void> {
  const context = await resolveIssueWatchers(db, args);
  if (!context) return;

  const payload = buildPayload(context.fields);
  await enqueueNotifications(
    db,
    context.recipients.map((recipientUserId) => ({
      type,
      recipientUserId,
      projectId: args.projectId,
      issueId: args.issueId,
      actorId: args.actorId,
      payload,
    })),
  );
}

export function enqueueIssueCommentAdded(
  db: Db,
  args: { issueId: string; projectId: string; actorId: string },
): Promise<void> {
  // A comment adds nothing to the payload: the body is deliberately never in the email.
  return enqueueIssueEvent(db, NotificationType.ISSUE_COMMENT_ADDED, args, (fields) => fields);
}

export function enqueueIssueStatusChanged(
  db: Db,
  args: {
    issueId: string;
    projectId: string;
    actorId: string;
    from: IssueStatus;
    to: IssueStatus;
  },
): Promise<void> {
  // A no-op transition is not an event, whatever the caller believed.
  if (args.from === args.to) return Promise.resolve();

  return enqueueIssueEvent(db, NotificationType.ISSUE_STATUS_CHANGED, args, (fields) => ({
    ...fields,
    from: args.from,
    to: args.to,
  }));
}

export function enqueueIssuePriorityChanged(
  db: Db,
  args: {
    issueId: string;
    projectId: string;
    actorId: string;
    from: IssuePriority;
    to: IssuePriority;
  },
): Promise<void> {
  if (args.from === args.to) return Promise.resolve();

  return enqueueIssueEvent(db, NotificationType.ISSUE_PRIORITY_CHANGED, args, (fields) => ({
    ...fields,
    from: args.from,
    to: args.to,
  }));
}
