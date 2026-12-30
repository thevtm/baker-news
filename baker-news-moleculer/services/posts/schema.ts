import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgSchema, primaryKey, timestamp, varchar } from "drizzle-orm/pg-core";

import { handledMessagesTable } from "../../db/handled-messages.ts";
import { outboxTable } from "../../db/outbox.ts";

/** Tables of the posts service. Other services must call its actions instead of reading these. */
export const postsSchema = pgSchema("posts");

export const voteTypes = postsSchema.enum("vote_types", ["up", "down"]);

/** The posts themselves. Every change also raises `version` and calls `savePostChanged`, which updates the post list. */
export const posts = postsSchema.table("posts", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  title: varchar({ length: 255 }).notNull(),
  url: varchar({ length: 2048 }).notNull(),
  // A user ID. It has no foreign key, because users belong to another service.
  authorId: integer("author_id").notNull(),
  // Up votes minus down votes. Changes in the same transaction as the vote.
  score: integer().notNull().default(0),
  // Goes up by 1 with every change of the score, so that the newest of two scores is known.
  scoreVersion: integer("score_version").notNull().default(0),
  // Comments belong to another service, which sends a message about each new one.
  commentCount: integer("comment_count").notNull().default(0),
  // Goes up by 1 with every change of the post, so that the newest of two messages about it is known.
  version: integer().notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The post list, ready to show: a read model with one row for each post, which only `posts.changed` and `users.created`
 * messages fill. It has no foreign key, and can always be filled again from the other tables.
 */
export const postList = postsSchema.table(
  "post_list",
  {
    postId: integer("post_id").primaryKey(),
    title: varchar({ length: 255 }).notNull(),
    url: varchar({ length: 2048 }).notNull(),
    authorId: integer("author_id").notNull(),
    // Null until the name arrives
    authorName: varchar("author_name", { length: 255 }),
    score: integer().notNull(),
    scoreVersion: integer("score_version").notNull(),
    commentCount: integer("comment_count").notNull(),
    // The version of the post that this row shows
    version: integer().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    // The order of the list. PostgreSQL uses the index only if it sorts nulls the same way as the query, even though
    // these columns are never null.
    index("post_list_top_idx").on(
      table.score.desc().nullsFirst(),
      table.createdAt.desc().nullsFirst(),
      table.postId.desc().nullsFirst(),
    ),
    // Finds the few posts that wait for the name of their author
    index("post_list_nameless_idx")
      .on(table.authorId)
      .where(sql`${table.authorName} is null`),
  ],
);

/** One row for each user's vote on a post. Removing a vote deletes the row. */
export const postVotes = postsSchema.table(
  "post_votes",
  {
    postId: integer("post_id")
      .notNull()
      .references(() => posts.id),
    // A user ID, without a foreign key
    userId: integer("user_id").notNull(),
    type: voteTypes().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.postId, table.userId] })],
);

/**
 * A copy of the name of every user, so that showing posts needs no call to the users service. The users service owns
 * the names and sends them in messages, so a new user can be missing here for a moment.
 */
export const authors = postsSchema.table("authors", {
  // A user ID, without a foreign key
  id: integer().primaryKey(),
  username: varchar({ length: 255 }).notNull(),
});

/** Messages about posts that wait to be sent. */
export const postsOutbox = outboxTable(postsSchema);

/** Messages that the posts service has handled, for those that must not be handled twice. */
export const postsHandledMessages = handledMessagesTable(postsSchema);

/** How far the regular check of the comment counts has come. Has one row, or none before the first check. */
export const commentCountProgress = postsSchema.table(
  "comment_count_progress",
  {
    // Always true, so that there can't be a second row
    id: boolean().primaryKey().default(true),
    // The next check starts after this post
    lastPostId: integer("last_post_id").notNull(),
  },
  (table) => [check("comment_count_progress_one_row", sql`${table.id}`)],
);
