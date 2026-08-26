import { IssuePriority, IssueStatus, NotificationType, Role } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { env } from '../../src/config/env';
import {
  buildIssueLink,
  buildProjectLink,
  escapeHtml,
  renderNotificationEmail,
  sanitiseHeaderValue,
} from '../../src/modules/notifications/email.templates';
import {
  parseNotificationPayload,
  type NotificationPayload,
} from '../../src/modules/notifications/notifications.schema';

const ISSUE_ID = 'cissue0000000000000000001';
const PROJECT_ID = 'cproject00000000000000001';

const project = { projectName: 'Apollo', projectKey: 'APOLLO', actorName: 'Dana Scully' };
const issue = { ...project, issueTitle: 'Login button does nothing' };

/** One valid payload per notification type — the exhaustiveness fixture. */
const PAYLOADS: Record<NotificationType, NotificationPayload> = {
  [NotificationType.PROJECT_MEMBER_ADDED]: { ...project, role: Role.MEMBER },
  [NotificationType.ISSUE_ASSIGNED]: issue,
  [NotificationType.ISSUE_COMMENT_ADDED]: issue,
  [NotificationType.ISSUE_STATUS_CHANGED]: {
    ...issue,
    from: IssueStatus.OPEN,
    to: IssueStatus.IN_PROGRESS,
  },
  [NotificationType.ISSUE_PRIORITY_CHANGED]: {
    ...issue,
    from: IssuePriority.LOW,
    to: IssuePriority.CRITICAL,
  },
};

/**
 * The same fixture with `actorName` omitted. The enqueuing service leaves it out whenever the
 * actor row could not be loaded, so every template must survive its absence — not just one.
 */
const projectNoActor = { projectName: 'Apollo', projectKey: 'APOLLO' };
const issueNoActor = { ...projectNoActor, issueTitle: 'Login button does nothing' };

const PAYLOADS_WITHOUT_ACTOR: Record<NotificationType, NotificationPayload> = {
  [NotificationType.PROJECT_MEMBER_ADDED]: { ...projectNoActor, role: Role.MEMBER },
  [NotificationType.ISSUE_ASSIGNED]: issueNoActor,
  [NotificationType.ISSUE_COMMENT_ADDED]: issueNoActor,
  [NotificationType.ISSUE_STATUS_CHANGED]: {
    ...issueNoActor,
    from: IssueStatus.OPEN,
    to: IssueStatus.IN_PROGRESS,
  },
  [NotificationType.ISSUE_PRIORITY_CHANGED]: {
    ...issueNoActor,
    from: IssuePriority.LOW,
    to: IssuePriority.CRITICAL,
  },
};

const ALL_TYPES = Object.values(NotificationType);

/**
 * The link the processor would really build for this type: `PROJECT_MEMBER_ADDED` rows carry
 * no `issueId`, so they get a project link; the four issue events get an issue link.
 */
const linkFor = (type: NotificationType): string =>
  type === NotificationType.PROJECT_MEMBER_ADDED
    ? buildProjectLink(PROJECT_ID)
    : buildIssueLink(ISSUE_ID);

const render = (type: NotificationType, payload: NotificationPayload = PAYLOADS[type]) =>
  renderNotificationEmail({
    type,
    payload,
    recipientName: 'Fox Mulder',
    link: linkFor(type),
  });

describe('escapeHtml', () => {
  it('escapes every HTML-significant character', () => {
    expect(escapeHtml(`<script>alert("x & 'y'")</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x &amp; &#39;y&#39;&quot;)&lt;/script&gt;',
    );
  });

  it('leaves safe text untouched', () => {
    expect(escapeHtml('Login button does nothing')).toBe('Login button does nothing');
  });
});

describe('sanitiseHeaderValue', () => {
  it('strips CR and LF so a value cannot start a new header', () => {
    const sanitised = sanitiseHeaderValue('Apollo\r\nBcc: attacker@example.com');
    expect(sanitised).not.toMatch(/[\r\n]/);
    expect(sanitised).toBe('Apollo Bcc: attacker@example.com');
  });

  it('strips other control characters and collapses whitespace', () => {
    const NUL = String.fromCharCode(0);
    const ESC = String.fromCharCode(27);
    expect(sanitiseHeaderValue(`  a${NUL}b\tc${ESC}d   e  `)).toBe('a b c d e');
  });
});

describe('link building', () => {
  it('derives an issue link from APP_BASE_URL', () => {
    expect(buildIssueLink(ISSUE_ID)).toBe(`${env.APP_BASE_URL}/issues/${ISSUE_ID}`);
  });

  it('derives a project link from APP_BASE_URL', () => {
    expect(buildProjectLink(PROJECT_ID)).toBe(`${env.APP_BASE_URL}/projects/${PROJECT_ID}`);
  });

  it('never hardcodes a host', () => {
    expect(buildIssueLink(ISSUE_ID).startsWith(env.APP_BASE_URL)).toBe(true);
    expect(buildProjectLink(PROJECT_ID).startsWith(env.APP_BASE_URL)).toBe(true);
  });

  it('carries no credential, token or query string', () => {
    for (const link of [buildIssueLink(ISSUE_ID), buildProjectLink(PROJECT_ID)]) {
      expect(link).not.toMatch(/token|jwt|bearer|secret|password|session|signature/i);
      expect(link).not.toContain('?');
      expect(link).not.toContain('#');
      expect(link).not.toContain('@');
    }
  });
});

describe('renderNotificationEmail — every notification type', () => {
  it('covers all five types in the fixture', () => {
    expect(ALL_TYPES).toHaveLength(5);
  });

  for (const type of ALL_TYPES) {
    describe(type, () => {
      it('renders a non-empty single-line subject prefixed with the project key', () => {
        const { subject } = render(type);
        expect(subject.length).toBeGreaterThan(0);
        expect(subject).not.toMatch(/[\r\n]/);
        expect(subject.startsWith('[APOLLO] ')).toBe(true);
      });

      it('renders a text body with the actor, the link and the footer', () => {
        const { text } = render(type);
        expect(text).toContain(linkFor(type));
        expect(text).toContain('Hi Fox Mulder,');
        expect(text).toMatch(/member of this project in IssueHub/);
      });

      it('renders an HTML body linking to the deep link', () => {
        const { html } = render(type);
        expect(html).toContain(`href="${linkFor(type)}"`);
        expect(html).toContain('<p>');
      });

      it('still renders when no actor was recorded', () => {
        const { subject, text } = render(type, PAYLOADS_WITHOUT_ACTOR[type]);
        expect(subject.startsWith('[APOLLO] ')).toBe(true);
        expect(text).toContain('Someone ');
        expect(text).not.toContain('undefined');
      });
    });
  }

  it('describes a status change with both ends of the transition', () => {
    const { subject, text } = render(NotificationType.ISSUE_STATUS_CHANGED);
    expect(subject).toContain('In progress');
    expect(text).toContain('from Open to In progress');
  });

  it('describes a priority change with both ends of the transition', () => {
    const { subject, text } = render(NotificationType.ISSUE_PRIORITY_CHANGED);
    expect(subject).toContain('Critical');
    expect(text).toContain('from Low to Critical');
  });

  it('names the role a member was added with', () => {
    const { text } = render(NotificationType.PROJECT_MEMBER_ADDED);
    expect(text).toContain('added you to Apollo as Member');
  });

  it('never quotes the comment itself', () => {
    const { text } = render(NotificationType.ISSUE_COMMENT_ADDED);
    expect(text).toMatch(/commented on this issue/);
    expect(text).toContain('Open it in IssueHub to read the comment.');
  });

  it('falls back to a neutral actor rather than naming nobody', () => {
    const { text } = render(NotificationType.ISSUE_ASSIGNED, issueNoActor);
    expect(text).toContain('Someone assigned this issue to you.');
  });

  it('links a member-added notification to the project, not to an issue', () => {
    // The row carries no issueId, so the processor builds a project link for this type.
    const { text, html } = render(NotificationType.PROJECT_MEMBER_ADDED);
    expect(text).toContain(buildProjectLink(PROJECT_ID));
    expect(html).toContain(`href="${buildProjectLink(PROJECT_ID)}"`);
    expect(text).not.toContain('/issues/');
  });
});

/**
 * The rest of this file hand-builds payloads, which only proves the renderer works on values
 * a *test* wrote. These cases instead render what the read path really receives: the payload
 * JSON-round-tripped the way Prisma's `Json` column stores and returns it, then run through
 * `parseNotificationPayload`. That closes the enqueue→deliver contract as far as a DB-free
 * test can — what remains genuinely needs an integration test (see the report).
 */
describe('renderNotificationEmail — payloads that actually parsed', () => {
  for (const type of ALL_TYPES) {
    it(`renders a ${type} payload that survived the outbox Json column`, () => {
      const stored: unknown = JSON.parse(JSON.stringify(PAYLOADS[type]));
      const parsed = parseNotificationPayload(type, stored);
      if (!parsed) throw new Error(`fixture payload for ${type} does not satisfy its schema`);

      const { subject, text, html } = renderNotificationEmail({
        type,
        payload: parsed,
        recipientName: 'Fox Mulder',
        link: linkFor(type),
      });
      expect(subject.startsWith('[APOLLO] ')).toBe(true);
      expect(text).toContain(linkFor(type));
      expect(html).toContain(`href="${linkFor(type)}"`);
    });

    it(`accepts a ${type} payload with no actorName after a round-trip`, () => {
      const stored: unknown = JSON.parse(JSON.stringify(PAYLOADS_WITHOUT_ACTOR[type]));
      expect(parseNotificationPayload(type, stored)).not.toBeNull();
    });
  }

  /**
   * `displayText` caps every payload field at 200 and the issue-title schema caps titles at
   * exactly 200 — the two bounds are equal, with no slack. A 200-character title must
   * therefore still parse: if it did not, a legitimately-titled issue would produce
   * permanently FAILED notifications rather than a delivered email.
   */
  it('accepts an issue title at the 200-character contract boundary', () => {
    const title = 'a'.repeat(200);
    const parsed = parseNotificationPayload(NotificationType.ISSUE_ASSIGNED, {
      ...issueNoActor,
      issueTitle: title,
    });
    expect(parsed).not.toBeNull();
    expect(render(NotificationType.ISSUE_ASSIGNED, parsed ?? issueNoActor).subject).toContain(
      title,
    );
  });

  it('reports an unparseable payload as null rather than throwing', () => {
    expect(parseNotificationPayload(NotificationType.ISSUE_ASSIGNED, { nope: true })).toBeNull();
    expect(parseNotificationPayload(NotificationType.ISSUE_ASSIGNED, null)).toBeNull();
  });
});

describe('renderNotificationEmail — hostile input', () => {
  const hostile = `<script>alert("xss")</script> & 'quoted'`;

  // The actor's display name is the value that actually reaches the HTML body of an issue
  // template; the issue title reaches the subject. Named for what it verifies.
  it('escapes an actor display name in the HTML body instead of emitting live markup', () => {
    const { html } = render(NotificationType.ISSUE_COMMENT_ADDED, {
      ...issue,
      actorName: hostile,
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp;');
    expect(html).toContain('&#39;quoted&#39;');
    expect(html).toContain('&quot;xss&quot;');
  });

  it('escapes a project name in the HTML body', () => {
    const { html } = render(NotificationType.PROJECT_MEMBER_ADDED, {
      projectName: hostile,
      projectKey: 'APOLLO',
      actorName: 'Dana Scully',
      role: Role.MAINTAINER,
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('escapes a recipient name in the HTML body', () => {
    const { html } = renderNotificationEmail({
      type: NotificationType.ISSUE_ASSIGNED,
      payload: PAYLOADS[NotificationType.ISSUE_ASSIGNED],
      recipientName: hostile,
      link: buildIssueLink(ISSUE_ID),
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('cannot be made to break the subject onto a second line', () => {
    const { subject } = render(NotificationType.ISSUE_ASSIGNED, {
      ...issue,
      issueTitle: 'Crash\r\nBcc: attacker@example.com',
    });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject.split('\n')).toHaveLength(1);
    expect(subject).toContain('Crash Bcc: attacker@example.com');
  });

  it('cannot be made to forge a second line inside the text body', () => {
    const { text } = renderNotificationEmail({
      type: NotificationType.ISSUE_ASSIGNED,
      payload: PAYLOADS[NotificationType.ISSUE_ASSIGNED],
      recipientName: 'Mulder\nFrom: admin@issuehub.local',
      link: buildIssueLink(ISSUE_ID),
    });
    expect(text.split('\n')[0]).toBe('Hi Mulder From: admin@issuehub.local,');
  });

  it('cannot smuggle a newline into the project key prefix', () => {
    const { subject } = render(NotificationType.ISSUE_ASSIGNED, {
      ...issue,
      projectKey: 'APOLLO\r\nX-Injected: 1',
    });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject.startsWith('[APOLLO X-Injected: 1]')).toBe(true);
  });
});
