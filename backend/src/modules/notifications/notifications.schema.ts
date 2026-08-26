import {
  IssuePriority,
  IssueStatus,
  NotificationType,
  Role,
  type NotificationOutbox,
} from '@prisma/client';
import { z } from 'zod';

/**
 * The notification contract: what an outbox row's `payload` may contain, and nothing else.
 *
 * `payload` is a `Json` column, so it is a boundary in exactly the sense docs/02 §7 means:
 * whatever the enqueuing code wrote could have been written by an older deployment. It is
 * therefore Zod-parsed on the way out, before it is rendered into an email, and a row whose
 * payload does not match its type is treated as a permanent failure rather than guessed at.
 *
 * Deliberately absent, per docs/01 §6.1: issue descriptions, comment bodies, recipient or
 * actor email addresses, ids of anything the recipient cannot already see, and any token.
 * The email carries a summary plus a plain deep link; the application is what grants access.
 */

/** Long enough for the longest source field (an issue title, capped at 200 by docs/05 §2.4). */
const displayText = z.string().trim().min(1).max(200);

const projectFields = {
  projectName: displayText,
  projectKey: displayText,
  /** Absent when no human caused the event, or when the actor is unknown. */
  actorName: displayText.optional(),
};

const issueFields = { ...projectFields, issueTitle: displayText };

export const MemberAddedPayload = z
  .object({ ...projectFields, role: z.nativeEnum(Role) })
  .strict();

export const IssueAssignedPayload = z.object(issueFields).strict();

export const IssueCommentAddedPayload = z.object(issueFields).strict();

export const IssueStatusChangedPayload = z
  .object({ ...issueFields, from: z.nativeEnum(IssueStatus), to: z.nativeEnum(IssueStatus) })
  .strict();

export const IssuePriorityChangedPayload = z
  .object({ ...issueFields, from: z.nativeEnum(IssuePriority), to: z.nativeEnum(IssuePriority) })
  .strict();

export type MemberAddedPayload = z.infer<typeof MemberAddedPayload>;
export type IssueAssignedPayload = z.infer<typeof IssueAssignedPayload>;
export type IssueCommentAddedPayload = z.infer<typeof IssueCommentAddedPayload>;
export type IssueStatusChangedPayload = z.infer<typeof IssueStatusChangedPayload>;
export type IssuePriorityChangedPayload = z.infer<typeof IssuePriorityChangedPayload>;

/**
 * One schema per event type. Exhaustive by construction — a new enum member fails typecheck.
 * Not exported: `parseNotificationPayload` is the only sanctioned way in, so no caller can
 * parse a payload against the wrong type's schema.
 */
const NOTIFICATION_PAYLOAD_SCHEMAS = {
  [NotificationType.PROJECT_MEMBER_ADDED]: MemberAddedPayload,
  [NotificationType.ISSUE_ASSIGNED]: IssueAssignedPayload,
  [NotificationType.ISSUE_COMMENT_ADDED]: IssueCommentAddedPayload,
  [NotificationType.ISSUE_STATUS_CHANGED]: IssueStatusChangedPayload,
  [NotificationType.ISSUE_PRIORITY_CHANGED]: IssuePriorityChangedPayload,
} as const satisfies Record<NotificationType, z.ZodTypeAny>;

/** A payload discriminated by its notification type. */
export type NotificationPayloadFor<T extends NotificationType> = z.infer<
  (typeof NOTIFICATION_PAYLOAD_SCHEMAS)[T]
>;

export type NotificationPayload = {
  [T in NotificationType]: NotificationPayloadFor<T>;
}[NotificationType];

/**
 * An intent to notify one recipient about one event. Produced inside a domain transaction by
 * `notifications.service.ts`; never constructed by a controller.
 */
export interface NotificationIntent<T extends NotificationType = NotificationType> {
  type: T;
  /** Verified to be a current project member before the row is written. */
  recipientUserId: string;
  projectId: string;
  issueId?: string | null;
  /** The user whose action caused this, when there is one. */
  actorId?: string | null;
  payload: NotificationPayloadFor<T>;
}

/** The columns the delivery processor needs. Keeps the processor's query explicit. */
export type OutboxRecord = Pick<
  NotificationOutbox,
  | 'id'
  | 'type'
  | 'status'
  | 'recipientUserId'
  | 'projectId'
  | 'issueId'
  | 'actorId'
  | 'payload'
  | 'attempts'
>;

/**
 * Parses a stored payload against the schema for its type.
 * Returns `null` rather than throwing so one malformed row cannot abort a whole batch.
 */
export function parseNotificationPayload(
  type: NotificationType,
  value: unknown,
): NotificationPayload | null {
  const result = NOTIFICATION_PAYLOAD_SCHEMAS[type].safeParse(value);
  return result.success ? (result.data as NotificationPayload) : null;
}
