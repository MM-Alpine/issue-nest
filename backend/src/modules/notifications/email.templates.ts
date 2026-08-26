import { NotificationType } from '@prisma/client';
import { env } from '../../config/env';
import type {
  IssueAssignedPayload,
  IssueCommentAddedPayload,
  IssuePriorityChangedPayload,
  IssueStatusChangedPayload,
  MemberAddedPayload,
  NotificationPayload,
} from './notifications.schema';

/**
 * Email rendering. Two rules dominate this file:
 *
 * 1. Nothing confidential travels in the email. The body carries a project name/key, an
 *    issue title, who acted, what changed, and a plain deep link — never an issue
 *    description, a comment body, or a third party's email address (docs/01 §6.1).
 * 2. Every dynamic value is treated as hostile. A project name is user input, so it is
 *    single-lined before it reaches a subject (header injection) and HTML-escaped before it
 *    reaches the markup body (stored XSS delivered by email).
 *
 * The link is built from `APP_BASE_URL` and an id, and carries no token of any kind: the
 * recipient follows it, the SPA authenticates them, and the server re-authorises the read.
 */

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/**
 * Bidi controls, zero-width characters and word joiners. None of these can inject a header,
 * but all of them let a display name or project name *lie about itself* in a mail client —
 * a right-to-left override can visually reorder "Eve added you" and a zero-width space can
 * hide inside a name to defeat a reader's check of who acted. Since the only defence a
 * notification email offers is that the recipient can see who did what, they are stripped.
 */
const SPOOFING_CODEPOINTS: ReadonlySet<number> = new Set([
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f, // ZWSP, ZWNJ, ZWJ, LRM, RLM
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e, // LRE, RLE, PDF, LRO, RLO
  0x2060, 0x2066, 0x2067, 0x2068, 0x2069, // word joiner, LRI, RLI, FSI, PDI
  0xfeff, // BOM / zero-width no-break space
]);

/**
 * Anything that must not survive into a subject line or a single-line body field:
 *
 * - C0 controls and DEL — CR/LF are the header-injection vector.
 * - C1 controls, which include NEL (`U+0085`); some agents treat NEL as a line break.
 * - `U+2028`/`U+2029` line and paragraph separators.
 * - The bidi/invisible set above.
 *
 * Written as a codepoint filter rather than a regular expression so no control character
 * has to appear literally in this source file, and so eslint's `no-control-regex` stays
 * satisfied without a disable comment.
 */
function isUnsafeDisplayChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x20 || code === 0x7f) return true;
  if (code >= 0x80 && code <= 0x9f) return true;
  if (code === 0x2028 || code === 0x2029) return true;
  return SPOOFING_CODEPOINTS.has(code);
}

/**
 * Collapses a value to a single trimmed line: every unsafe character becomes a space, then
 * whitespace runs collapse to one space. Applied to every dynamic value that lands in a
 * subject line or in a single-line field of the text body, so no input can inject a header,
 * forge a second line of structure, or misrepresent itself visually.
 */
export function sanitiseHeaderValue(value: string): string {
  return Array.from(value, (char) => (isUnsafeDisplayChar(char) ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildIssueLink(issueId: string): string {
  return `${env.APP_BASE_URL}/issues/${issueId}`;
}

export function buildProjectLink(projectId: string): string {
  return `${env.APP_BASE_URL}/projects/${projectId}`;
}

const FOOTER = 'You are receiving this because you are a member of this project in IssueHub.';
const FALLBACK_ACTOR = 'Someone';

/** `IN_PROGRESS` → `In progress`. Enum values are internal spellings; emails are for humans. */
function humanise(value: string): string {
  const words = value.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface Summary {
  /** Without the `[KEY]` prefix; the composer adds it. */
  subject: string;
  body: string;
}

/**
 * One subject and one body per notification type. Exhaustive: the `never` default means a
 * new `NotificationType` cannot be added without a template.
 *
 * `payload` was parsed by `parseNotificationPayload` against the schema for exactly this
 * `type`, which is the narrowing the union cannot express structurally — hence the casts.
 */
function summarise(type: NotificationType, payload: NotificationPayload): Summary {
  const actor = sanitiseHeaderValue(payload.actorName ?? '') || FALLBACK_ACTOR;

  switch (type) {
    case NotificationType.PROJECT_MEMBER_ADDED: {
      const { projectName, role } = payload as MemberAddedPayload;
      return {
        subject: `You were added to ${sanitiseHeaderValue(projectName)}`,
        body: `${actor} added you to ${sanitiseHeaderValue(projectName)} as ${humanise(role)}.`,
      };
    }
    case NotificationType.ISSUE_ASSIGNED: {
      const { issueTitle } = payload as IssueAssignedPayload;
      return {
        subject: `Assigned to you: ${sanitiseHeaderValue(issueTitle)}`,
        body: `${actor} assigned this issue to you.`,
      };
    }
    case NotificationType.ISSUE_COMMENT_ADDED: {
      const { issueTitle } = payload as IssueCommentAddedPayload;
      return {
        subject: `New comment on: ${sanitiseHeaderValue(issueTitle)}`,
        body: `${actor} commented on this issue. Open it in IssueHub to read the comment.`,
      };
    }
    case NotificationType.ISSUE_STATUS_CHANGED: {
      const { issueTitle, from, to } = payload as IssueStatusChangedPayload;
      return {
        subject: `${humanise(to)}: ${sanitiseHeaderValue(issueTitle)}`,
        body: `${actor} changed the status from ${humanise(from)} to ${humanise(to)}.`,
      };
    }
    case NotificationType.ISSUE_PRIORITY_CHANGED: {
      const { issueTitle, from, to } = payload as IssuePriorityChangedPayload;
      return {
        subject: `${humanise(to)} priority: ${sanitiseHeaderValue(issueTitle)}`,
        body: `${actor} changed the priority from ${humanise(from)} to ${humanise(to)}.`,
      };
    }
    default: {
      const unreachable: never = type;
      throw new Error(`No email template for notification type: ${String(unreachable)}`);
    }
  }
}

interface ComposeInput {
  projectKey: string;
  subject: string;
  greetingName: string;
  body: string;
  link: string;
}

/** Every value reaching here is already single-lined; HTML additionally escapes it. */
function compose(input: ComposeInput): RenderedEmail {
  const subject = sanitiseHeaderValue(`[${input.projectKey}] ${input.subject}`);
  const greeting = `Hi ${input.greetingName},`;

  const text = [greeting, '', input.body, '', input.link, '', FOOTER].join('\n');

  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(input.body)}</p>`,
    `<p><a href="${escapeHtml(input.link)}">Open in IssueHub</a></p>`,
    `<p style="color:#64748b;font-size:12px">${escapeHtml(FOOTER)}</p>`,
  ].join('\n');

  return { subject, text, html };
}

export function renderNotificationEmail(input: {
  type: NotificationType;
  payload: NotificationPayload;
  recipientName: string;
  link: string;
}): RenderedEmail {
  const summary = summarise(input.type, input.payload);
  return compose({
    projectKey: sanitiseHeaderValue(input.payload.projectKey),
    subject: summary.subject,
    greetingName: sanitiseHeaderValue(input.recipientName),
    body: summary.body,
    link: sanitiseHeaderValue(input.link),
  });
}
