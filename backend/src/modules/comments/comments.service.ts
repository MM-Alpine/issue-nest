import { notFound } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { requireMembership } from '../../shared/permissions';
import { publicUserSelect } from '../../shared/selectors';
import { enqueueIssueCommentAdded } from '../notifications/notifications.service';
import type { CreateCommentBody } from './comments.schema';

const commentInclude = { author: { select: publicUserSelect } } as const;

/**
 * Comments inherit the parent issue's project membership: any member may read and
 * write, and maintainer status is irrelevant here (docs/04 §15).
 */
async function requireIssueAccess(
  issueId: string,
  userId: string,
): Promise<{ id: string; projectId: string }> {
  const issue = await prisma.issue.findUnique({
    where: { id: issueId },
    select: { id: true, projectId: true },
  });
  if (!issue) throw notFound('Issue not found');

  await requireMembership(issue.projectId, userId, 'Issue');
  // `projectId` is returned as well as the id so a caller can scope a notification without
  // reloading the issue. The load, the 404 and the membership check are unchanged.
  return issue;
}

/** Oldest first — a conversation reads top to bottom (docs/05 §2.5). */
export async function listComments(issueId: string, userId: string) {
  await requireIssueAccess(issueId, userId);

  return prisma.comment.findMany({
    where: { issueId },
    include: commentInclude,
    orderBy: { createdAt: 'asc' },
  });
}

export async function createComment(
  issueId: string,
  userId: string,
  input: CreateCommentBody,
) {
  const issue = await requireIssueAccess(issueId, userId);

  // The comment and its notification intents commit together (docs/02 §17). Recipients are
  // the issue's reporter and current assignee minus the author — never the whole project,
  // since IssueHub has no watchers or @mentions (docs/01 §6).
  return prisma.$transaction(async (tx) => {
    const comment = await tx.comment.create({
      data: { issueId: issue.id, authorId: userId, body: input.body },
      include: commentInclude,
    });
    await enqueueIssueCommentAdded(tx, {
      issueId: issue.id,
      projectId: issue.projectId,
      actorId: userId,
    });
    return comment;
  });
}
