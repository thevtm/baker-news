import { and, asc, count, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { Errors, type ServiceSchema } from "moleculer";
import invariant from "tiny-invariant";

import { keepInvariants } from "#db/invariants.ts";
import type { DatabaseSettings } from "#db/mixin.ts";
import { type OutboxVars, OutboxWriterMixin, saveMessages } from "#db/outbox.ts";
import { type ActionContext, type ActionResult, broadcast, call } from "#services/actions.ts";

import { rebuildCommentList, saveCommentChanged } from "./comment-list.ts";
import { checkComment } from "./invariants.ts";
import { commentList, comments, commentsOutbox, commentVotes } from "./schema.ts";

// With the longest comments, a page is about 600 KB. NATS refuses messages of more than 1 MB.
const PAGE_SIZE = 100;
const MAX_IDS = 10_000; // about 110 KB with the longest IDs
const MAX_CONTENT_LENGTH = 2000; // of the column
const MAX_INTEGER = 2 ** 31 - 1; // of a PostgreSQL integer

const voteValues = { up: 1, none: 0, down: -1 };

const idParam = { type: "number", integer: true, min: 1, max: MAX_INTEGER };

type ThreadItem = { id: number; parentId: number | null };

/**
 * Puts each comment right before its replies, and adds its depth. Comments with the same parent keep their order. Leaves
 * out replies whose parent is missing: the message about the parent failed, or has not arrived yet
 */
function toThreads(items: ThreadItem[]) {
  const replies = Map.groupBy(items, (item) => item.parentId);
  const threads: { id: number; depth: number }[] = [];
  // The comments still to add, the next one last. A recursive function could run out of stack in a very deep thread.
  const waiting: { id: number; depth: number }[] = [];
  const addToWaiting = (parentId: number | null, depth: number) => {
    for (const { id } of (replies.get(parentId) ?? []).toReversed()) waiting.push({ id, depth });
  };

  addToWaiting(null, 0);
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    threads.push(next);
    addToWaiting(next.id, next.depth + 1);
  }
  return threads;
}

/**
 * Comments on posts, replies to them, and the votes on both. Answers requests, and leaves the work in the background to
 * the `comments--worker` service.
 */
const CommentsService: ServiceSchema<DatabaseSettings, object, OutboxVars> = {
  name: "comments",
  mixins: [OutboxWriterMixin((broker) => broadcast(broker, "comments.messagesSaved", {}))],

  actions: {
    /**
     * Lists one page of a post's comments, each followed by its replies. Comments with the same parent are sorted like
     * posts: highest score first, then newest first. The list is empty if the post doesn't exist. Reads the comment
     * list, which can be a few seconds behind
     */
    list: {
      params: {
        postId: idParam,
        page: { type: "number", integer: true, min: 1, max: 1_000_000, default: 1 },
      },
      async handler(ctx: ActionContext<"comments.list">): ActionResult<"comments.list"> {
        const { postId, page = 1 } = ctx.params;
        const { user } = ctx.meta;

        // The place of a comment depends on all the others, so sort them all, but read the contents of one page only
        const items = await this.db
          .select({ id: commentList.commentId, parentId: commentList.parentId })
          .from(commentList)
          .where(eq(commentList.postId, postId))
          .orderBy(desc(commentList.score), desc(commentList.createdAt), desc(commentList.commentId));
        const threads = toThreads(items);
        const start = (page - 1) * PAGE_SIZE;
        const listed = threads.slice(start, start + PAGE_SIZE);

        const ids = listed.map(({ id }) => id);
        const rows = await this.db
          .select({ comment: commentList, vote: commentVotes.type })
          .from(commentList)
          .leftJoin(
            commentVotes,
            and(
              eq(commentVotes.commentId, commentList.commentId),
              user ? eq(commentVotes.userId, user.id) : sql`false`,
            ),
          )
          .where(inArray(commentList.commentId, ids));
        const rowsById = new Map(rows.map((row) => [row.comment.commentId, row]));

        return {
          comments: listed.flatMap(({ id, depth }) => {
            const row = rowsById.get(id);
            if (!row) return []; // a rebuild has just removed it
            const { comment, vote } = row;
            return {
              id,
              parentId: comment.parentId,
              depth,
              content: comment.content,
              score: comment.score,
              createdAt: comment.createdAt.toISOString(),
              author: { id: comment.authorId, username: comment.authorName },
              vote: vote ?? "none",
            };
          }),
          page,
          hasMore: threads.length > start + PAGE_SIZE,
        };
      },
    },

    /** Returns the number of comments, including replies, of each post. Leaves out posts without comments */
    getCounts: {
      params: {
        postIds: { type: "array", min: 1, max: 1_000, items: idParam },
      },
      handler(ctx: ActionContext<"comments.getCounts">): ActionResult<"comments.getCounts"> {
        return this.db
          .select({ postId: comments.postId, count: count() })
          .from(comments)
          .where(inArray(comments.postId, ctx.params.postIds))
          .groupBy(comments.postId);
      },
    },

    /**
     * Lists the IDs of a post's comments and replies, lowest first, at most 10,000. To get the rest, call it again with
     * the last ID as `afterId`, until the list is empty
     */
    listIds: {
      params: {
        postId: idParam,
        afterId: { type: "number", integer: true, min: 0, max: MAX_INTEGER },
      },
      async handler(ctx: ActionContext<"comments.listIds">): ActionResult<"comments.listIds"> {
        const { postId, afterId } = ctx.params;
        const rows = await this.db
          .select({ id: comments.id })
          .from(comments)
          .where(and(eq(comments.postId, postId), gt(comments.id, afterId)))
          .orderBy(asc(comments.id))
          .limit(MAX_IDS);
        return rows.map(({ id }) => id);
      },
    },

    /** Creates a comment on a post by the signed-in user, or a reply if `parentId` is set, and returns its ID */
    create: {
      params: {
        postId: idParam,
        parentId: { ...idParam, optional: true },
        // Control characters are not text, and PostgreSQL can't store all of them. Tabs and line breaks are fine.
        content: { type: "string", trim: true, min: 1, max: MAX_CONTENT_LENGTH, pattern: /^[\P{Cc}\t\n\r]*$/u },
      },
      async handler(ctx: ActionContext<"comments.create">): ActionResult<"comments.create"> {
        const { postId, parentId, content } = ctx.params;
        const { user } = ctx.meta;
        if (!user) throw new Errors.MoleculerClientError("Sign in to comment", 401, "NOT_SIGNED_IN");

        if (parentId) {
          const isParent = and(eq(comments.id, parentId), eq(comments.postId, postId));
          const [parent] = await this.db.select({ id: comments.id }).from(comments).where(isParent);
          if (!parent) throw new Errors.MoleculerClientError("Comment not found", 404, "COMMENT_NOT_FOUND");
        } else {
          await call(ctx, "posts.get", { id: postId }); // fails if the post doesn't exist
        }

        const id = await this.outbox.transaction(async (tx) => {
          const [comment] = await tx
            .insert(comments)
            .values({ postId, parentId, content, authorId: user.id })
            .returning();
          invariant(comment, "The insert must return the new comment");
          await checkComment(tx, comment.id);
          await saveCommentChanged(tx, comment);
          // The posts service counts the comments of each post
          await saveMessages(tx, commentsOutbox, "comments.created", [{ id: comment.id, postId }]);
          return comment.id;
        });
        return { id };
      },
    },

    /**
     * Fills the comment list again from the comments. Only needed if the list is wrong, for example after someone changed
     * the database by hand. It can run at any time
     */
    async rebuildList(): ActionResult<"comments.rebuildList"> {
      return { comments: await rebuildCommentList(this.db) };
    },

    /** Votes "up" or "down", or removes the vote with "none" */
    vote: {
      params: {
        id: idParam,
        vote: { type: "enum", values: ["up", "down", "none"] },
      },
      async handler(ctx: ActionContext<"comments.vote">): ActionResult<"comments.vote"> {
        const { id, vote } = ctx.params;
        const { user } = ctx.meta;
        if (!user) throw new Errors.MoleculerClientError("Sign in to vote", 401, "NOT_SIGNED_IN");

        const result = await this.outbox.transaction(async (tx) => {
          // Lock the comment, so that votes sent at the same time are counted one after the other
          const thisComment = eq(comments.id, id);
          const [comment] = await tx.select({ score: comments.score }).from(comments).where(thisComment).for("update");
          if (!comment) throw new Errors.MoleculerClientError("Comment not found", 404, "COMMENT_NOT_FOUND");

          const thisVote = and(eq(commentVotes.commentId, id), eq(commentVotes.userId, user.id));
          const [previous] = await tx.select({ type: commentVotes.type }).from(commentVotes).where(thisVote);
          const previousVote = previous?.type ?? "none";
          if (vote === previousVote) return { id, score: comment.score, vote };

          const score = comment.score + voteValues[vote] - voteValues[previousVote];
          const updated = await keepInvariants(tx, checkComment, id, async () => {
            if (vote === "none") {
              await tx.delete(commentVotes).where(thisVote);
            } else if (previousVote === "none") {
              await tx.insert(commentVotes).values({ commentId: id, userId: user.id, type: vote });
            } else {
              await tx.update(commentVotes).set({ type: vote }).where(thisVote);
            }
            const [updated] = await tx
              .update(comments)
              .set({ score, version: sql`${comments.version} + 1` })
              .where(thisComment)
              .returning();
            invariant(updated, "The update must return the comment, which is locked");
            return updated;
          });
          await saveCommentChanged(tx, updated);
          return { id, score, vote };
        });
        return result;
      },
    },
  },
};

export default CommentsService;
