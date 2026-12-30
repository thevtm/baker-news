import { type AnyPgColumn, index, integer, pgSchema, primaryKey, timestamp, varchar } from "drizzle-orm/pg-core";

import { outboxTable } from "../../db/outbox.ts";

/** Tables of the comments service. Other services must call its actions instead of reading these. */
export const commentsSchema = pgSchema("comments");

export const commentVoteTypes = commentsSchema.enum("vote_types", ["up", "down"]);

/**
 * Comments on posts, and replies to those comments. Every change also raises `version` and calls `saveCommentChanged`,
 * which updates the comment list.
 */
export const comments = commentsSchema.table(
  "comments",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // A post ID. It has no foreign key, because posts belong to another service.
    postId: integer("post_id").notNull(),
    // The comment that this one replies to, on the same post. Null for a comment on the post itself.
    parentId: integer("parent_id").references((): AnyPgColumn => comments.id),
    // A user ID, without a foreign key
    authorId: integer("author_id").notNull(),
    content: varchar({ length: 2000 }).notNull(),
    // Up votes minus down votes. Changes in the same transaction as the vote.
    score: integer().notNull().default(0),
    // Goes up by 1 with every change of the comment, so that the newest of two messages about it is known.
    version: integer().notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("comments_post_id_idx").on(table.postId)],
);

/**
 * The comment list, ready to show: a read model with one row for each comment, which only `comments.changed` and
 * `users.created` messages fill. It has no foreign key, and can always be filled again from the other tables.
 */
export const commentList = commentsSchema.table(
  "comment_list",
  {
    commentId: integer("comment_id").primaryKey(),
    postId: integer("post_id").notNull(),
    parentId: integer("parent_id"),
    authorId: integer("author_id").notNull(),
    // Null until the name arrives
    authorName: varchar("author_name", { length: 255 }),
    content: varchar({ length: 2000 }).notNull(),
    score: integer().notNull(),
    // The version of the comment that this row shows
    version: integer().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    // Has all that is needed to sort the comments of a post into threads, so PostgreSQL doesn't read their contents. It
    // sorts nulls like the query, or PostgreSQL would not use it for the order, even though these are never null.
    index("comment_list_threads_idx").on(
      table.postId,
      table.score.desc().nullsFirst(),
      table.createdAt.desc().nullsFirst(),
      table.commentId.desc().nullsFirst(),
      table.parentId,
    ),
    // Finds the comments of a user whose name arrives
    index("comment_list_author_id_idx").on(table.authorId),
  ],
);

/** One row for each user's vote on a comment. Removing a vote deletes the row. */
export const commentVotes = commentsSchema.table(
  "comment_votes",
  {
    commentId: integer("comment_id")
      .notNull()
      .references(() => comments.id),
    // A user ID, without a foreign key
    userId: integer("user_id").notNull(),
    type: commentVoteTypes().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.commentId, table.userId] })],
);

/** A copy of the name of every user, as in the posts service. A new user can be missing here for a moment. */
export const commentAuthors = commentsSchema.table("authors", {
  // A user ID, without a foreign key
  id: integer().primaryKey(),
  username: varchar({ length: 255 }).notNull(),
});

/** Messages of the comments service that wait to be sent. */
export const commentsOutbox = outboxTable(commentsSchema);
