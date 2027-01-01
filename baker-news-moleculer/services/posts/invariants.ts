import { eq, sql } from "drizzle-orm";

import type { InvariantCheck } from "#db/invariants.ts";

import { posts, postVotes } from "./schema.ts";

/**
 * Checks that the score of a post equals its votes. The comment count is not checked here, because it can be a few
 * seconds behind. `comment-counts.ts` corrects it.
 */
export const checkPost: InvariantCheck = async (tx, id) => {
  // One query, so that the score and the votes are from the same moment
  const [post] = await tx
    .select({
      score: posts.score,
      votes: sql<number>`(count(*) filter (where ${postVotes.type} = 'up')
        - count(*) filter (where ${postVotes.type} = 'down'))::integer`,
    })
    .from(posts)
    .leftJoin(postVotes, eq(postVotes.postId, posts.id))
    .where(eq(posts.id, id))
    .groupBy(posts.id);
  // Normal errors, because tiny-invariant leaves out the message if NODE_ENV is "production"
  if (!post) throw new Error(`Post ${id} must exist`);
  const { score, votes } = post;
  if (score !== votes) throw new Error(`The score of post ${id} is ${score}, but its votes add up to ${votes}`);
};
