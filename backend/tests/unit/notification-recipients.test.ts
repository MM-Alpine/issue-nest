import { describe, expect, it } from 'vitest';
import { selectIssueNotificationRecipients } from '../../src/modules/notifications/notifications.service';

/**
 * Who gets told about an issue event, decided without a database.
 *
 * This is the pure half of the notification authorization story: it answers "who has a
 * domain relationship to this issue", and `filterProjectMembers` then answers "and may they
 * still see the project". Both must hold, so this suite deliberately never asserts anything
 * about membership — it asserts the candidate set only.
 */

const REPORTER = 'creporterxxxxxxxxxxxxxxxx';
const ASSIGNEE = 'cassigneexxxxxxxxxxxxxxxx';
const OUTSIDER = 'coutsiderxxxxxxxxxxxxxxxx';

describe('selectIssueNotificationRecipients', () => {
  it('notifies both the reporter and the assignee when a third party acts', () => {
    expect(
      selectIssueNotificationRecipients({
        reporterId: REPORTER,
        assigneeId: ASSIGNEE,
        actorId: OUTSIDER,
      }),
    ).toEqual([REPORTER, ASSIGNEE]);
  });

  it('excludes the actor when the actor is the reporter', () => {
    expect(
      selectIssueNotificationRecipients({
        reporterId: REPORTER,
        assigneeId: ASSIGNEE,
        actorId: REPORTER,
      }),
    ).toEqual([ASSIGNEE]);
  });

  it('excludes the actor when the actor is the assignee', () => {
    expect(
      selectIssueNotificationRecipients({
        reporterId: REPORTER,
        assigneeId: ASSIGNEE,
        actorId: ASSIGNEE,
      }),
    ).toEqual([REPORTER]);
  });

  it('notifies only the reporter when the issue is unassigned', () => {
    expect(
      selectIssueNotificationRecipients({
        reporterId: REPORTER,
        assigneeId: null,
        actorId: OUTSIDER,
      }),
    ).toEqual([REPORTER]);
  });

  it('notifies nobody when the unassigned issue’s reporter is the actor', () => {
    expect(
      selectIssueNotificationRecipients({
        reporterId: REPORTER,
        assigneeId: null,
        actorId: REPORTER,
      }),
    ).toEqual([]);
  });

  it('never notifies a self-assigned reporter about their own action', () => {
    expect(
      selectIssueNotificationRecipients({
        reporterId: REPORTER,
        assigneeId: REPORTER,
        actorId: REPORTER,
      }),
    ).toEqual([]);
  });

  it('sends one notification, not two, when the reporter is also the assignee', () => {
    expect(
      selectIssueNotificationRecipients({
        reporterId: REPORTER,
        assigneeId: REPORTER,
        actorId: OUTSIDER,
      }),
    ).toEqual([REPORTER]);
  });

  it('orders the reporter before the assignee, whatever the ids are', () => {
    // Ordering must come from the role in the issue, not from id or insertion order:
    // here the assignee sorts first alphabetically and must still come second.
    const result = selectIssueNotificationRecipients({
      reporterId: 'czzzreporterxxxxxxxxxxxxx',
      assigneeId: 'caaaassigneexxxxxxxxxxxxx',
      actorId: OUTSIDER,
    });
    expect(result).toEqual(['czzzreporterxxxxxxxxxxxxx', 'caaaassigneexxxxxxxxxxxxx']);
  });

  it('is stable across repeated calls with the same input', () => {
    const input = { reporterId: REPORTER, assigneeId: ASSIGNEE, actorId: OUTSIDER };
    expect(selectIssueNotificationRecipients(input)).toEqual(
      selectIssueNotificationRecipients(input),
    );
  });

  it('does not mutate its input', () => {
    const input = { reporterId: REPORTER, assigneeId: ASSIGNEE, actorId: OUTSIDER };
    selectIssueNotificationRecipients(input);
    expect(input).toEqual({ reporterId: REPORTER, assigneeId: ASSIGNEE, actorId: OUTSIDER });
  });
});
