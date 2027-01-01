import { eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { InvariantCheck } from "#db/invariants.ts";

import { comments, commentVotes } from "./schema.ts";

const parents = alias(comments, "parents");

/** Checks that the score of a comment equals its votes, and that a reply is on the same post as its parent. */
export const checkComment: InvariantCheck = async (tx, id) => {
  // One query, so that the score and the votes are from the same moment
  const [comment] = await tx
    .select({
      score: comments.score,
      votes: sql<number>`(count(*) filter (where ${commentVotes.type} = 'up')
        - count(*) filter (where ${commentVotes.type} = 'down'))::integer`,
      postId: comments.postId,
      parentPostId: parents.postId, // null without a parent
    })
    .from(comments)
    .leftJoin(commentVotes, eq(commentVotes.commentId, comments.id))
    .leftJoin(parents, eq(parents.id, comments.parentId))
    .where(eq(comments.id, id))
    .groupBy(comments.id, parents.id);
  // Normal errors, for the same reason as in `checkPost` of the posts service
  if (!comment) throw new Error(`Comment ${id} must exist`);
  const { score, votes, postId, parentPostId } = comment;
  if (score !== votes) throw new Error(`The score of comment ${id} is ${score}, but its votes add up to ${votes}`);
  if (parentPostId !== null && parentPostId !== postId) {
    throw new Error(`Comment ${id} is on post ${postId}, but its parent is on post ${parentPostId}`);
  }
};
