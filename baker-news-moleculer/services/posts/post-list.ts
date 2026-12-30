import { and, asc, eq, getTableColumns, gt, inArray, isNull, lte, notExists, sql } from "drizzle-orm";

import type { Database } from "#db/index.ts";
import { type OutboxTransaction, saveMessages } from "#db/outbox.ts";
import type { Messages } from "#services/actions.ts";
import type { User } from "#services/users/index.ts";

import { authors, postList, posts, postsOutbox } from "./schema.ts";

const POSTS_PER_BATCH = 1_000; // PostgreSQL accepts 65,535 parameters in a query, and each post needs ten

const toMessage = (post: typeof posts.$inferSelect): Messages["posts.changed"] => ({
  ...post,
  createdAt: post.createdAt.toISOString(),
});

/**
 * Saves the message that brings a new or changed post to the post list. Use the transaction that changes the post, and
 * raise its `version` in every change.
 */
export const savePostChanged = (tx: OutboxTransaction, post: typeof posts.$inferSelect) =>
  saveMessages(tx, postsOutbox, "posts.changed", [toMessage(post)]);

/**
 * Brings the rows of these posts in the post list up to date. Each message has the whole post, so a repeated one changes
 * nothing, and a version older than the one in the list is ignored.
 */
export async function updatePostList(db: Database, messages: Messages["posts.changed"][]) {
  if (messages.length === 0) return;
  await db.transaction(async (tx) => {
    // A name can arrive at the same moment. Without this lock, neither side might see the other's row, and the post
    // would stay without a name. `addAuthor` waits here, or this waits for `addAuthor`.
    await tx.execute(sql`lock table ${authors} in share mode`);
    const authorIds = [...new Set(messages.map(({ authorId }) => authorId))];
    const known = await tx.select().from(authors).where(inArray(authors.id, authorIds));
    const names = new Map(known.map(({ id, username }) => [id, username]));

    const rows = messages.map(({ id, createdAt, ...post }) => ({
      ...post,
      postId: id,
      authorName: names.get(post.authorId) ?? null,
      createdAt: new Date(createdAt),
    }));
    const { postId, ...columns } = getTableColumns(postList);
    const newValues = Object.entries(columns).map(([key, { name }]) => [key, sql`excluded.${sql.identifier(name)}`]);
    await tx
      .insert(postList)
      .values(rows)
      .onConflictDoUpdate({
        target: postId,
        set: Object.fromEntries(newValues),
        // The same version may be written again, so that a rebuild also repairs wrong rows
        setWhere: lte(postList.version, sql`excluded.${sql.identifier(columns.version.name)}`),
      });
  });
}

/** Saves the name of a user, also in the post list, where the user's first posts can arrive before the name. */
export async function addAuthor(db: Database, { id, username }: User) {
  await db.transaction(async (tx) => {
    await tx.insert(authors).values({ id, username }).onConflictDoNothing();
    await tx
      .update(postList)
      .set({ authorName: username })
      .where(and(eq(postList.authorId, id), isNull(postList.authorName)));
  });
}

/**
 * Writes every post to the post list again, and removes the ones that no longer exist, while the service keeps working.
 * Returns the number of posts.
 */
export async function rebuildPostList(db: Database) {
  await db.delete(postList).where(notExists(db.select().from(posts).where(eq(posts.id, postList.postId))));
  let count = 0;
  let lastId = 0;
  while (true) {
    const batch = await db
      .select()
      .from(posts)
      .where(gt(posts.id, lastId))
      .orderBy(asc(posts.id))
      .limit(POSTS_PER_BATCH);
    if (batch.length === 0) return count;
    await updatePostList(db, batch.map(toMessage));
    count += batch.length;
    lastId = batch.at(-1)!.id;
  }
}
