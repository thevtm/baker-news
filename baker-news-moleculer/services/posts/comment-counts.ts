import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { ServiceBroker } from "moleculer";

import type { Database } from "#db/index.ts";
import type { Outbox } from "#db/outbox.ts";
import { call } from "#services/actions.ts";

import { savePostChanged } from "./post-list.ts";
import { commentCountProgress, posts, postsHandledMessages } from "./schema.ts";

const POSTS_PER_CHECK = 500; // comments.getCounts accepts up to 1,000
const IDS_PER_INSERT = 10_000; // PostgreSQL accepts 65,535 parameters in a query, and each ID needs two

const LOCK_ID = 1; // an arbitrary number, but any other advisory lock in this database needs a different one

class CountChangedError extends Error {}

/** Returns the IDs of all comments on a post. */
async function getCommentIds(broker: ServiceBroker, postId: number) {
  const ids: number[] = [];
  let afterId = 0;
  while (true) {
    const page = await call(broker, "comments.listIds", { postId, afterId });
    const lastId = page.at(-1);
    if (lastId === undefined) return ids;
    // Otherwise this could read the same IDs forever. Not an invariant, because production needs this check too
    if (lastId <= afterId) throw new Error("Each page of comment IDs must end with a higher ID than the one before");
    for (const id of page) ids.push(id);
    afterId = lastId;
  }
}

/**
 * Corrects the comment count of one post. Returns the old and new count, or undefined if nothing was changed.
 *
 * The message about a counted comment may still be on its way, and must not count the comment again. So this also records
 * the messages of all counted comments as handled. The other way round, a message can be handled while this runs. The
 * count then differs from the one read at the start, and this changes nothing. A later check tries again.
 */
async function correctCommentCount(db: Database, outbox: Outbox, broker: ServiceBroker, postId: number) {
  // Before the comments, so that every message handled up to now belongs to one of them
  const [post] = await db.select({ count: posts.commentCount }).from(posts).where(eq(posts.id, postId));
  const ids = await getCommentIds(broker, postId);
  if (!post || post.count === ids.length) return;

  try {
    await outbox.transaction(async (tx) => {
      // First the messages, then the post, as in handleOnce. In the other order, the two could wait for each other.
      for (let start = 0; start < ids.length; start += IDS_PER_INSERT) {
        const messages = ids
          .slice(start, start + IDS_PER_INSERT)
          .map((messageId) => ({ channel: "comments.created", messageId }));
        await tx.insert(postsHandledMessages).values(messages).onConflictDoNothing();
      }
      const [updated] = await tx
        .update(posts)
        .set({ commentCount: ids.length, version: sql`${posts.version} + 1` })
        .where(and(eq(posts.id, postId), eq(posts.commentCount, post.count)))
        .returning();
      if (!updated) throw new CountChangedError(); // also undoes the records of the messages
      await savePostChanged(tx, updated);
    });
  } catch (error) {
    if (error instanceof CountChangedError) return;
    throw error;
  }
  return { from: post.count, to: ids.length };
}

/** Checks the posts after the ones that the last check ended with. Starts again from the first post after the last. */
async function checkNextPosts(db: Database, outbox: Outbox, broker: ServiceBroker, signal?: AbortSignal) {
  const [progress] = await db.select().from(commentCountProgress);
  const batch = await db
    .select({ id: posts.id, count: posts.commentCount })
    .from(posts)
    .where(gt(posts.id, progress?.lastPostId ?? 0))
    .orderBy(asc(posts.id))
    .limit(POSTS_PER_CHECK);

  let checked = 0;
  let corrected = 0;
  let failed = false;
  if (batch.length > 0) {
    const counts = await call(broker, "comments.getCounts", { postIds: batch.map(({ id }) => id) });
    const countsById = new Map(counts.map(({ postId, count }) => [postId, count]));
    for (const { id, count } of batch) {
      if (failed || signal?.aborted) break;
      checked++;
      if (count === (countsById.get(id) ?? 0)) continue;
      try {
        const change = await correctCommentCount(db, outbox, broker, id);
        if (!change) continue;
        corrected++;
        broker.logger.info(`Corrected the comment count of post ${id} from ${change.from} to ${change.to}`);
      } catch (error) {
        // The comments service may be down, so don't try the other posts now. The next check starts after this post, or
        // one post that always fails would keep all later posts from being checked.
        broker.logger.warn(`Could not correct the comment count of post ${id}:`, error);
        failed = true;
      }
    }
  }

  if (checked === 0 && batch.length > 0) return { checked, corrected }; // stopped before the first post
  const isLastPost = checked === batch.length && batch.length < POSTS_PER_CHECK;
  const lastPostId = isLastPost ? 0 : batch[checked - 1]!.id;
  await db
    .insert(commentCountProgress)
    .values({ lastPostId })
    .onConflictDoUpdate({ target: commentCountProgress.id, set: { lastPostId } });
  return { checked, corrected };
}

/**
 * Compares the comment counts of the next 500 posts with the comments service, and corrects the wrong ones. Returns
 * undefined if another process is already doing this. Stops early if `signal` is aborted.
 */
export async function correctCommentCounts(db: Database, outbox: Outbox, broker: ServiceBroker, signal?: AbortSignal) {
  // The lock belongs to one connection, and PostgreSQL releases it if that connection is lost
  const client = await db.$client.connect();
  // The check goes on if the connection is lost, because the corrections are safe without the lock too
  client.on("error", (error) => broker.logger.warn("Lost the lock of the comment count check:", error.message));
  try {
    const { rows } = await client.query<{ locked: boolean }>("select pg_try_advisory_lock($1) as locked", [LOCK_ID]);
    if (!rows[0]?.locked) return;
    try {
      return await checkNextPosts(db, outbox, broker, signal);
    } finally {
      await client.query("select pg_advisory_unlock($1)", [LOCK_ID]).catch(() => {}); // fails if the connection is lost
    }
  } finally {
    client.release(true); // closes the connection, so that the pool doesn't get it back with the listener
  }
}
