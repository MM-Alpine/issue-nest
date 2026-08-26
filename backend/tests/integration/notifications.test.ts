import {
  IssuePriority,
  IssueStatus,
  NotificationStatus,
  NotificationType,
  Role,
} from '@prisma/client';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { env } from '../../src/config/env';
import { prisma } from '../../src/lib/prisma';
import { getEmailProvider } from '../../src/modules/notifications/email.provider';
import { processPendingNotifications } from '../../src/modules/notifications/notifications.processor';
import { assertNoPasswordHash, bearer } from '../helpers/auth';
import { failingEmailProvider, RecordingEmailProvider } from '../helpers/email';
import { addMember, createIssue, createProjectWith, createUser } from '../helpers/factories';

/**
 * Email notifications, end to end, against the real database (docs/06 §2 "Notifications").
 *
 * Two things only an integration test can prove, and both were called out as gaps by the
 * workers that built the halves:
 *
 *  1. A row written by a REAL domain mutation parses on the delivery read path. The unit tests
 *     hand-build payloads; here the outbox row is produced by an HTTP request and consumed by
 *     the real processor, so the enqueue→deliver contract is closed.
 *  2. Authorization holds at BOTH ends. Enqueue filters to current project members, and the
 *     processor re-checks membership immediately before sending — so a recipient who lost
 *     access between the two is suppressed rather than mailed.
 */

const app = buildApp();

/** Distinctive markers: if either ever reaches a payload or an email, an assertion fails. */
const SECRET_DESCRIPTION = 'CONFIDENTIAL-DESCRIPTION-DO-NOT-EMAIL';
const SECRET_COMMENT = 'CONFIDENTIAL-COMMENT-BODY-DO-NOT-EMAIL';

async function scenario(
  overrides: { projectName?: string; issueTitle?: string; maintainerName?: string } = {},
) {
  const maintainer = await createUser({ name: overrides.maintainerName ?? 'Asha Kumar' });
  const reporter = await createUser({ name: 'Ravi Menon' });
  const assignee = await createUser({ name: 'Priya Nair' });
  const bystander = await createUser({ name: 'Sam Bystander' });
  const stranger = await createUser({ name: 'Outsider' });

  const project = await createProjectWith(maintainer.id, {
    name: overrides.projectName ?? 'Apollo',
    key: 'APO',
  });
  await addMember(project.id, reporter.id, Role.MEMBER);
  await addMember(project.id, assignee.id, Role.MEMBER);
  await addMember(project.id, bystander.id, Role.MEMBER);

  const issue = await createIssue(project.id, reporter.id, {
    title: overrides.issueTitle ?? 'Login fails on Safari',
    description: SECRET_DESCRIPTION,
    assigneeId: assignee.id,
  });

  return { maintainer, reporter, assignee, bystander, stranger, project, issue };
}

/** Every outbox row, oldest first, with an id tiebreaker so ties cannot flake. */
function outbox() {
  return prisma.notificationOutbox.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
}

async function recipientsOf(type: NotificationType): Promise<string[]> {
  const rows = await prisma.notificationOutbox.findMany({
    where: { type },
    select: { recipientUserId: true },
  });
  return rows.map((row) => row.recipientUserId).sort();
}

function payloadOf(row: { payload: unknown }): Record<string, unknown> {
  return row.payload as Record<string, unknown>;
}

describe('notification enqueue — project member added', () => {
  it('writes one PROJECT_MEMBER_ADDED intent for the added user', async () => {
    const { maintainer, stranger, project } = await scenario();

    const res = await request(app)
      .post(`/api/projects/${project.id}/members`)
      .set('Authorization', bearer(maintainer.id))
      .send({ userId: stranger.id, role: 'MEMBER' });

    expect(res.status).toBe(201);

    const rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: NotificationType.PROJECT_MEMBER_ADDED,
      status: NotificationStatus.PENDING,
      recipientUserId: stranger.id,
      actorId: maintainer.id,
      projectId: project.id,
      issueId: null,
      attempts: 0,
      sentAt: null,
      lastError: null,
    });
  });

  it('carries only the whitelisted payload fields', async () => {
    const { maintainer, stranger, project } = await scenario();

    await request(app)
      .post(`/api/projects/${project.id}/members`)
      .set('Authorization', bearer(maintainer.id))
      .send({ userId: stranger.id, role: 'MAINTAINER' });

    const [row] = await outbox();
    expect(Object.keys(payloadOf(row!)).sort()).toEqual([
      'actorName',
      'projectKey',
      'projectName',
      'role',
    ]);
    expect(payloadOf(row!)).toMatchObject({
      projectName: 'Apollo',
      projectKey: 'APO',
      actorName: 'Asha Kumar',
      role: Role.MAINTAINER,
    });
    // No email address of anyone, and no password hash, ever reaches the outbox.
    expect(JSON.stringify(row!.payload)).not.toContain('@');
    assertNoPasswordHash(row);
  });

  it('writes nothing when the add is rejected as a duplicate (409)', async () => {
    const { maintainer, reporter, project } = await scenario();

    const res = await request(app)
      .post(`/api/projects/${project.id}/members`)
      .set('Authorization', bearer(maintainer.id))
      .send({ userId: reporter.id });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_MEMBER');
    // The intent is written inside the membership transaction, so a rolled-back add
    // must not leave an intent behind.
    expect(await outbox()).toHaveLength(0);
  });

  it('writes nothing when a MEMBER is refused permission to add (403)', async () => {
    const { reporter, stranger, project } = await scenario();

    const res = await request(app)
      .post(`/api/projects/${project.id}/members`)
      .set('Authorization', bearer(reporter.id))
      .send({ userId: stranger.id });

    expect(res.status).toBe(403);
    expect(await outbox()).toHaveLength(0);
  });

  it('writes nothing when a non-member is refused (404, existence never confirmed)', async () => {
    const { stranger, bystander, project } = await scenario();

    const res = await request(app)
      .post(`/api/projects/${project.id}/members`)
      .set('Authorization', bearer(stranger.id))
      .send({ userId: bystander.id });

    expect(res.status).toBe(404);
    expect(await outbox()).toHaveLength(0);
  });
});

describe('notification enqueue — issue assigned', () => {
  it('notifies the assignee when a maintainer assigns at creation', async () => {
    const { maintainer, assignee, project } = await scenario();

    const res = await request(app)
      .post(`/api/projects/${project.id}/issues`)
      .set('Authorization', bearer(maintainer.id))
      .send({ title: 'Assigned at birth', assigneeId: assignee.id });

    expect(res.status).toBe(201);

    const rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: NotificationType.ISSUE_ASSIGNED,
      recipientUserId: assignee.id,
      actorId: maintainer.id,
      issueId: res.body.issue.id as string,
    });
    expect(payloadOf(rows[0]!).issueTitle).toBe('Assigned at birth');
  });

  it('notifies nobody when an issue is created unassigned', async () => {
    const { maintainer, project } = await scenario();

    const res = await request(app)
      .post(`/api/projects/${project.id}/issues`)
      .set('Authorization', bearer(maintainer.id))
      .send({ title: 'Nobody owns this yet' });

    expect(res.status).toBe(201);
    expect(await outbox()).toHaveLength(0);
  });

  it('notifies nobody when a maintainer assigns an issue to themselves', async () => {
    const { maintainer, project } = await scenario();

    const res = await request(app)
      .post(`/api/projects/${project.id}/issues`)
      .set('Authorization', bearer(maintainer.id))
      .send({ title: 'Mine', assigneeId: maintainer.id });

    expect(res.status).toBe(201);
    expect(await outbox()).toHaveLength(0);
  });

  it('notifies the new assignee when the assignee actually changes', async () => {
    const { maintainer, bystander, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ assigneeId: bystander.id });

    expect(res.status).toBe(200);
    expect(await recipientsOf(NotificationType.ISSUE_ASSIGNED)).toEqual([bystander.id]);
  });

  it('notifies nobody when the issue is re-assigned to its current assignee', async () => {
    const { maintainer, assignee, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ assigneeId: assignee.id });

    expect(res.status).toBe(200);
    expect(await outbox()).toHaveLength(0);
  });

  it('notifies nobody when the assignment is cleared', async () => {
    const { maintainer, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ assigneeId: null });

    expect(res.status).toBe(200);
    expect(await outbox()).toHaveLength(0);
  });

  it('writes nothing when the assignee is not a project member (422)', async () => {
    const { maintainer, stranger, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ assigneeId: stranger.id });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ASSIGNEE_NOT_MEMBER');
    expect(await outbox()).toHaveLength(0);
  });
});

describe('notification enqueue — status and priority changes', () => {
  it('notifies the reporter and the assignee when the status changes', async () => {
    const { maintainer, reporter, assignee, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ status: IssueStatus.IN_PROGRESS });

    expect(res.status).toBe(200);
    expect(await recipientsOf(NotificationType.ISSUE_STATUS_CHANGED)).toEqual(
      [reporter.id, assignee.id].sort(),
    );

    const [row] = await outbox();
    expect(payloadOf(row!)).toMatchObject({
      from: IssueStatus.OPEN,
      to: IssueStatus.IN_PROGRESS,
      issueTitle: 'Login fails on Safari',
    });
  });

  it('notifies nobody when the status is re-sent unchanged', async () => {
    const { maintainer, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ status: IssueStatus.OPEN });

    expect(res.status).toBe(200);
    expect(await outbox()).toHaveLength(0);
  });

  it('notifies the reporter and the assignee when the priority changes', async () => {
    const { maintainer, reporter, assignee, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ priority: IssuePriority.CRITICAL });

    expect(res.status).toBe(200);
    expect(await recipientsOf(NotificationType.ISSUE_PRIORITY_CHANGED)).toEqual(
      [reporter.id, assignee.id].sort(),
    );
    expect(payloadOf((await outbox())[0]!)).toMatchObject({
      from: IssuePriority.MEDIUM,
      to: IssuePriority.CRITICAL,
    });
  });

  it('notifies nobody when the priority is re-sent unchanged', async () => {
    const { maintainer, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ priority: IssuePriority.MEDIUM });

    expect(res.status).toBe(200);
    expect(await outbox()).toHaveLength(0);
  });

  it('excludes the actor: a reporter changing their own issue notifies only the assignee', async () => {
    const { reporter, assignee, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(reporter.id))
      .send({ priority: IssuePriority.HIGH });

    expect(res.status).toBe(200);
    expect(await recipientsOf(NotificationType.ISSUE_PRIORITY_CHANGED)).toEqual([assignee.id]);
  });

  it('writes nothing when a reporting MEMBER is refused a status change (403)', async () => {
    const { reporter, issue } = await scenario();

    const res = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(reporter.id))
      .send({ status: IssueStatus.RESOLVED });

    expect(res.status).toBe(403);
    expect(await outbox()).toHaveLength(0);
  });
});

describe('notification enqueue — comments', () => {
  it('notifies the reporter and the assignee, never the author or other members', async () => {
    const { bystander, reporter, assignee, issue } = await scenario();

    const res = await request(app)
      .post(`/api/issues/${issue.id}/comments`)
      .set('Authorization', bearer(bystander.id))
      .send({ body: SECRET_COMMENT });

    expect(res.status).toBe(201);
    expect(await recipientsOf(NotificationType.ISSUE_COMMENT_ADDED)).toEqual(
      [reporter.id, assignee.id].sort(),
    );
  });

  it('excludes the author when the author is the reporter', async () => {
    const { reporter, assignee, issue } = await scenario();

    await request(app)
      .post(`/api/issues/${issue.id}/comments`)
      .set('Authorization', bearer(reporter.id))
      .send({ body: 'Still reproducing.' });

    expect(await recipientsOf(NotificationType.ISSUE_COMMENT_ADDED)).toEqual([assignee.id]);
  });

  it('never puts the comment body or the issue description in the payload', async () => {
    const { bystander, issue } = await scenario();

    await request(app)
      .post(`/api/issues/${issue.id}/comments`)
      .set('Authorization', bearer(bystander.id))
      .send({ body: SECRET_COMMENT });

    const rows = await outbox();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const serialised = JSON.stringify(row.payload);
      expect(serialised).not.toContain(SECRET_COMMENT);
      expect(serialised).not.toContain(SECRET_DESCRIPTION);
      expect(serialised).not.toContain('@');
      expect(Object.keys(payloadOf(row)).sort()).toEqual([
        'actorName',
        'issueTitle',
        'projectKey',
        'projectName',
      ]);
    }
  });

  it('writes nothing when a non-member is refused (404)', async () => {
    const { stranger, issue } = await scenario();

    const res = await request(app)
      .post(`/api/issues/${issue.id}/comments`)
      .set('Authorization', bearer(stranger.id))
      .send({ body: 'Let me in' });

    expect(res.status).toBe(404);
    expect(await outbox()).toHaveLength(0);
  });

  it('writes nothing when the body fails validation (400)', async () => {
    const { bystander, issue } = await scenario();

    const res = await request(app)
      .post(`/api/issues/${issue.id}/comments`)
      .set('Authorization', bearer(bystander.id))
      .send({ body: '   ' });

    expect(res.status).toBe(400);
    expect(await outbox()).toHaveLength(0);
  });
});

describe('notification recipients are restricted to current project members', () => {
  it('never enqueues for a candidate who has been removed from the project', async () => {
    const { maintainer, reporter, assignee, issue, project } = await scenario();

    // The reporter stays the issue's reporter forever, but loses project access.
    const removal = await request(app)
      .delete(`/api/projects/${project.id}/members/${reporter.id}`)
      .set('Authorization', bearer(maintainer.id));
    expect(removal.status).toBe(204);

    const res = await request(app)
      .post(`/api/issues/${issue.id}/comments`)
      .set('Authorization', bearer(maintainer.id))
      .send({ body: 'Any update?' });
    expect(res.status).toBe(201);

    // Assignee only: the ex-member is filtered out by permissions.filterProjectMembers.
    expect(await recipientsOf(NotificationType.ISSUE_COMMENT_ADDED)).toEqual([assignee.id]);
    expect(
      await prisma.notificationOutbox.count({ where: { recipientUserId: reporter.id } }),
    ).toBe(0);
  });

  it('leaves the removed member with no access, so an old email link grants nothing', async () => {
    const { maintainer, assignee, issue, project } = await scenario();

    // The assignee is notified while still a member...
    await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ status: IssueStatus.IN_PROGRESS });
    expect(await prisma.notificationOutbox.count({ where: { recipientUserId: assignee.id } })).toBe(
      1,
    );

    await request(app)
      .delete(`/api/projects/${project.id}/members/${assignee.id}`)
      .set('Authorization', bearer(maintainer.id));

    // ...and following the link afterwards still yields the existing 404-for-non-member.
    const followLink = await request(app)
      .get(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(assignee.id));

    expect(followLink.status).toBe(404);
    expect(followLink.body.error.code).toBe('NOT_FOUND');
  });
});

describe('notification delivery', () => {
  async function enqueueStatusChange() {
    const context = await scenario();
    const res = await request(app)
      .patch(`/api/issues/${context.issue.id}`)
      .set('Authorization', bearer(context.maintainer.id))
      .send({ status: IssueStatus.IN_PROGRESS });
    expect(res.status).toBe(200);
    return context;
  }

  it('uses a local provider in tests, so no real email can be sent', () => {
    expect(['console', 'noop']).toContain(getEmailProvider().name);
  });

  it('marks rows SENT and hands one message per row to the provider', async () => {
    const { reporter, assignee } = await enqueueStatusChange();
    const provider = new RecordingEmailProvider();

    const result = await processPendingNotifications({ provider });

    expect(result).toMatchObject({ claimed: 2, sent: 2, failed: 0, cancelled: 0, retrying: 0 });
    expect(provider.sent).toHaveLength(2);
    expect(provider.sent.map((m) => m.to).sort()).toEqual([reporter.email, assignee.email].sort());
    expect(provider.sent.every((m) => m.from === env.EMAIL_FROM)).toBe(true);

    const rows = await outbox();
    for (const row of rows) {
      expect(row.status).toBe(NotificationStatus.SENT);
      expect(row.sentAt).toBeInstanceOf(Date);
      expect(row.lastError).toBeNull();
      expect(row.attempts).toBe(1);
    }
  });

  it('does not re-deliver a row that was already sent', async () => {
    await enqueueStatusChange();
    await processPendingNotifications({ provider: new RecordingEmailProvider() });

    const second = new RecordingEmailProvider();
    const result = await processPendingNotifications({ provider: second });

    expect(result.claimed).toBe(0);
    expect(second.attempted).toHaveLength(0);
  });

  it('bounds a pass with limit', async () => {
    await enqueueStatusChange();
    const provider = new RecordingEmailProvider();

    const result = await processPendingNotifications({ provider, limit: 1 });

    expect(result.claimed).toBe(1);
    expect(provider.sent).toHaveLength(1);
    expect(await prisma.notificationOutbox.count({ where: { status: NotificationStatus.PENDING } })).toBe(1);
  });

  it('retries a failing provider and parks the row FAILED at the attempt limit', async () => {
    await enqueueStatusChange();
    const provider = failingEmailProvider('smtp gateway refused the connection');

    for (let pass = 1; pass < env.NOTIFICATIONS_MAX_ATTEMPTS; pass += 1) {
      const result = await processPendingNotifications({ provider });
      expect(result.retrying).toBe(2);
      expect(result.sent).toBe(0);

      const rows = await outbox();
      for (const row of rows) {
        expect(row.status).toBe(NotificationStatus.PENDING);
        expect(row.attempts).toBe(pass);
        expect(row.sentAt).toBeNull();
      }
    }

    const final = await processPendingNotifications({ provider });
    expect(final.failed).toBe(2);

    const rows = await outbox();
    for (const row of rows) {
      expect(row.status).toBe(NotificationStatus.FAILED);
      expect(row.attempts).toBe(env.NOTIFICATIONS_MAX_ATTEMPTS);
      // A failed send is never recorded as delivered.
      expect(row.sentAt).toBeNull();
      expect(row.lastError).toContain('smtp gateway refused the connection');
      // Operator-facing text only: single line, no connection string.
      expect(row.lastError).not.toMatch(/[\r\n]/);
      expect(row.lastError).not.toContain('postgresql://');
      expect(row.lastError).not.toContain('issuehub_test');
    }

    // Parked rows are not picked up again.
    const after = await processPendingNotifications({ provider });
    expect(after.claimed).toBe(0);
  });

  it('cancels rather than sends when the recipient lost membership after enqueue', async () => {
    const { maintainer, reporter, assignee, project } = await enqueueStatusChange();

    await request(app)
      .delete(`/api/projects/${project.id}/members/${assignee.id}`)
      .set('Authorization', bearer(maintainer.id));

    const provider = new RecordingEmailProvider();
    const result = await processPendingNotifications({ provider });

    expect(result).toMatchObject({ sent: 1, cancelled: 1 });
    expect(provider.sent.map((m) => m.to)).toEqual([reporter.email]);

    const cancelled = await prisma.notificationOutbox.findFirst({
      where: { recipientUserId: assignee.id },
    });
    expect(cancelled?.status).toBe(NotificationStatus.CANCELLED);
    expect(cancelled?.sentAt).toBeNull();
    expect(cancelled?.lastError).toMatch(/no longer a member/i);
  });

  it('fails a row permanently when its stored payload does not match its type', async () => {
    const { assignee, project, issue } = await scenario();
    await prisma.notificationOutbox.create({
      data: {
        type: NotificationType.ISSUE_ASSIGNED,
        recipientUserId: assignee.id,
        projectId: project.id,
        issueId: issue.id,
        payload: { unexpected: 'shape' },
      },
    });

    const provider = new RecordingEmailProvider();
    const result = await processPendingNotifications({ provider });

    expect(result.failed).toBe(1);
    expect(provider.attempted).toHaveLength(0);

    const [row] = await outbox();
    expect(row!.status).toBe(NotificationStatus.FAILED);
    expect(await processPendingNotifications({ provider })).toMatchObject({ claimed: 0 });
  });
});

describe('email content and deep links', () => {
  it('links to the issue using APP_BASE_URL and carries no authorisation secret', async () => {
    const { maintainer, issue } = await scenario();
    await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ status: IssueStatus.RESOLVED });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    const link = `${env.APP_BASE_URL}/issues/${issue.id}`;
    expect(provider.sent.length).toBeGreaterThan(0);
    for (const message of provider.sent) {
      expect(message.text).toContain(link);
      expect(message.html).toContain(link);
      for (const forbidden of ['token', 'jwt', 'Bearer', 'secret', 'password', 'passwordHash']) {
        expect(message.text.toLowerCase()).not.toContain(forbidden.toLowerCase());
        expect(message.html.toLowerCase()).not.toContain(forbidden.toLowerCase());
      }
      // A plain deep link: no query string is present to smuggle credentials in.
      expect(message.text).not.toContain(`${link}?`);
      expect(message.subject).not.toMatch(/[\r\n]/);
    }
  });

  it('never quotes the comment body or the issue description in a rendered email', async () => {
    const { bystander, issue } = await scenario();
    await request(app)
      .post(`/api/issues/${issue.id}/comments`)
      .set('Authorization', bearer(bystander.id))
      .send({ body: SECRET_COMMENT });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    expect(provider.sent.length).toBeGreaterThan(0);
    for (const message of provider.sent) {
      for (const part of [message.subject, message.text, message.html]) {
        expect(part).not.toContain(SECRET_COMMENT);
        expect(part).not.toContain(SECRET_DESCRIPTION);
      }
      // The reader is sent to the app to read the comment, not given a copy of it.
      expect(message.text).toContain('Open it in IssueHub');
    }
  });

  it('strips bidi and zero-width characters that would misrepresent who acted', async () => {
    // A display name is user input. A right-to-left override or a zero-width space cannot
    // inject a header, but it can make a mail client render a lie about who acted — and the
    // only assurance a notification email offers is that the recipient can see who acted.
    // Escape sequences, never literals: an invisible character in a source file is unreviewable.
    const rlo = '\u202E';
    const zwsp = '\u200B';
    const nel = '\u0085';
    const { maintainer, issue } = await scenario({
      maintainerName: `Eve${rlo}${zwsp}${nel}TrustedAdmin`,
    });

    await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ status: IssueStatus.RESOLVED });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    expect(provider.sent.length).toBeGreaterThan(0);
    for (const message of provider.sent) {
      for (const part of [message.subject, message.text, message.html]) {
        for (const unsafe of [rlo, zwsp, nel, '\u200E', '\u2066', '\uFEFF', '\u2028']) {
          expect(part).not.toContain(unsafe);
        }
      }
      // Collapsed to one visible space, so the name reads as exactly what it is.
      expect(message.text).toContain('Eve TrustedAdmin');
    }
  });

  it('links a member-added notification to the project, never to an issue', async () => {
    const { maintainer, stranger, project } = await scenario();
    await request(app)
      .post(`/api/projects/${project.id}/members`)
      .set('Authorization', bearer(maintainer.id))
      .send({ userId: stranger.id });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]!.text).toContain(`${env.APP_BASE_URL}/projects/${project.id}`);
    expect(provider.sent[0]!.text).not.toContain('/issues/');
  });

  it('escapes a hostile project name instead of rendering it as markup', async () => {
    // The project name reaches the HTML body of the member-added template.
    const { maintainer, stranger, project } = await scenario({
      projectName: '<script>alert(1)</script> & "quoted"',
    });

    await request(app)
      .post(`/api/projects/${project.id}/members`)
      .set('Authorization', bearer(maintainer.id))
      .send({ userId: stranger.id });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    expect(provider.sent).toHaveLength(1);
    const { html, subject } = provider.sent[0]!;
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp;');
    expect(html).toContain('&quot;');
    // The subject is single-lined but deliberately not HTML-escaped: it is not markup.
    expect(subject).not.toMatch(/[\r\n]/);
  });

  it('escapes a hostile actor display name instead of rendering it as markup', async () => {
    // The actor name reaches the HTML body of every issue template.
    const { maintainer, issue } = await scenario({
      maintainerName: "Eve <img src=x onerror=alert(1)> 'admin'",
    });

    await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ status: IssueStatus.CLOSED });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    expect(provider.sent.length).toBeGreaterThan(0);
    for (const message of provider.sent) {
      // The whole hostile value survives as inert text: the tag delimiters and quotes are
      // escaped, so `onerror` can never be parsed as an attribute of anything.
      expect(message.html).toContain(
        '&lt;img src=x onerror=alert(1)&gt; &#39;admin&#39;',
      );
      expect(message.html).not.toContain('<img');
    }
  });

  it('escapes a hostile issue title where it is rendered, and never breaks the subject', async () => {
    // The issue title reaches the SUBJECT of issue templates, so the property that matters
    // there is single-lining, not HTML escaping.
    const { maintainer, issue } = await scenario({
      issueTitle: 'Broken <b>now</b>\r\nBcc: attacker@example.com',
    });

    await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ priority: IssuePriority.CRITICAL });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    expect(provider.sent.length).toBeGreaterThan(0);
    for (const message of provider.sent) {
      expect(message.subject).not.toMatch(/[\r\n]/);
      expect(message.subject).toContain('Broken <b>now</b> Bcc: attacker@example.com');
      // Forward guard, not a proof: no template interpolates the title into the html body
      // today, so this passes structurally. It fails the day one starts to, unescaped.
      expect(message.html).not.toContain('<b>now</b>');
    }
  });

  it('keeps the subject on one line even when a title contains newlines', async () => {
    const { maintainer, issue } = await scenario({
      issueTitle: 'Crash\r\nBcc: attacker@example.com',
    });

    await request(app)
      .patch(`/api/issues/${issue.id}`)
      .set('Authorization', bearer(maintainer.id))
      .send({ priority: IssuePriority.HIGH });

    const provider = new RecordingEmailProvider();
    await processPendingNotifications({ provider });

    expect(provider.sent.length).toBeGreaterThan(0);
    for (const message of provider.sent) {
      expect(message.subject).not.toMatch(/[\r\n]/);
      expect(message.subject.split('\n')).toHaveLength(1);
    }
  });
});
