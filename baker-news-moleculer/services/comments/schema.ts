import { type AnyPgColumn, index, integer, pgSchema, primaryKey, timestamp, varchar } from "drizzle-orm/pg-core";

import { outboxTable } from "../../db/outbox.ts";

/** Tables of the comments service. Other services must call its actions instead of reading these. */
export const commentsSchema = pgSchema("comments");

export const commentVoteTypes = commentsSchema.enum("vote_types", ["up", "down"]);

/** Comments on posts, and replies to those comments. */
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("comments_post_id_idx").on(table.postId)],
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
