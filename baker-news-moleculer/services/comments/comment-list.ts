import { and, asc, eq, getTableColumns, gt, gte, inArray, lte, notExists, sql } from "drizzle-orm";

import type { Database } from "#db/index.ts";
import { type OutboxTransaction, saveMessages } from "#db/outbox.ts";
import type { Messages } from "#services/actions.ts";
import type { User } from "#services/users/index.ts";

import { commentAuthors, commentList, comments, commentsOutbox } from "./schema.ts";

const COMMENTS_PER_BATCH = 1_000; // PostgreSQL accepts 65,535 parameters in a query, and each comment needs nine

const toMessage = (comment: typeof comments.$inferSelect): Messages["comments.changed"] => ({
  ...comment,
  createdAt: comment.createdAt.toISOString(),
});

/**
 * Saves the message that brings a new or changed comment to the comment list. Use the transaction that changes the
 * comment, and raise its `version` in every change.
 */
export const saveCommentChanged = (tx: OutboxTransaction, comment: typeof comments.$inferSelect) =>
  saveMessages(tx, commentsOutbox, "comments.changed", [toMessage(comment)]);

/**
 * Brings the rows of these comments in the comment list up to date. Each message has the whole comment, so a repeated one
 * changes nothing, and a version older than the one in the list is ignored.
 */
export async function updateCommentList(db: Database, messages: Messages["comments.changed"][]) {
  if (messages.length === 0) return;
  await db.transaction(async (tx) => {
    // A name can arrive at the same moment. Without this lock, neither side might see the other's row, and the comment
    // would stay without a name. `saveAuthor` waits here, or this waits for `saveAuthor`.
    await tx.execute(sql`lock table ${commentAuthors} in share mode`);
    const authorIds = [...new Set(messages.map(({ authorId }) => authorId))];
    const known = await tx.select().from(commentAuthors).where(inArray(commentAuthors.id, authorIds));
    const names = new Map(known.map(({ id, username }) => [id, username]));

    const rows = messages.map(({ id, createdAt, ...comment }) => ({
      ...comment,
      commentId: id,
      authorName: names.get(comment.authorId) ?? null,
      createdAt: new Date(createdAt),
    }));
    const { commentId, ...columns } = getTableColumns(commentList);
    const newValues = Object.entries(columns).map(([key, { name }]) => [key, sql`excluded.${sql.identifier(name)}`]);
    await tx
      .insert(commentList)
      .values(rows)
      .onConflictDoUpdate({
        target: commentId,
        set: Object.fromEntries(newValues),
        // The same version may be written again, so that a rebuild also repairs wrong rows
        setWhere: lte(commentList.version, sql`excluded.${sql.identifier(columns.version.name)}`),
      });
  });
}

/**
 * Saves the name of a user, also in the comment list, where the user's first comments can arrive before the name. If the
 * database was emptied but NATS was not, an old message can have the ID of a new user. The newest message wins.
 */
export async function saveAuthor(db: Database, { id, username }: User) {
  await db.transaction(async (tx) => {
    await tx
      .insert(commentAuthors)
      .values({ id, username })
      .onConflictDoUpdate({ target: commentAuthors.id, set: { username } });
    await tx
      .update(commentList)
      .set({ authorName: username })
      .where(and(eq(commentList.authorId, id), sql`${commentList.authorName} is distinct from ${username}`));
  });
}

/**
 * Writes every comment to the comment list again, and removes the ones that no longer exist, while the service keeps
 * working. Returns the number of comments. Also removes rows that are newer than their comment: they come from an old
 * message, from before the database was emptied, and would never be updated.
 */
export async function rebuildCommentList(db: Database) {
  const isSource = and(eq(comments.id, commentList.commentId), gte(comments.version, commentList.version));
  await db.delete(commentList).where(notExists(db.select().from(comments).where(isSource)));
  let count = 0;
  let lastId = 0;
  while (true) {
    const batch = await db
      .select()
      .from(comments)
      .where(gt(comments.id, lastId))
      .orderBy(asc(comments.id))
      .limit(COMMENTS_PER_BATCH);
    if (batch.length === 0) return count;
    await updateCommentList(db, batch.map(toMessage));
    count += batch.length;
    lastId = batch.at(-1)!.id;
  }
}
