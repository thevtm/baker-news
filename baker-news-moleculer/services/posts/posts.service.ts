import { and, desc, eq, sql } from "drizzle-orm";
import { Errors, type ServiceSchema } from "moleculer";

import { DatabaseMixin, type DatabaseSettings, type DatabaseVars } from "../../db/mixin.ts";
import { type ActionContext, type ActionResult, call } from "../actions.ts";
import { posts, postVotes } from "./schema.ts";

const PAGE_SIZE = 30;
const MAX_INTEGER = 2 ** 31 - 1; // of a PostgreSQL integer

const voteValues = { up: 1, none: 0, down: -1 };

/** Posts and the votes on them. */
const PostsService: ServiceSchema<DatabaseSettings, object, DatabaseVars> = {
  name: "posts",
  mixins: [DatabaseMixin],

  actions: {
    /** GET /api/posts?page=1 - highest score first, then newest first */
    list: {
      rest: "GET /",
      params: {
        page: { type: "number", integer: true, min: 1, max: 1_000_000, convert: true, default: 1 },
      },
      async handler(ctx: ActionContext<"posts.list">): ActionResult<"posts.list"> {
        const { page = 1 } = ctx.params;
        const { user } = ctx.meta;

        const rows = await this.db
          .select({ post: posts, vote: postVotes.type })
          .from(posts)
          .leftJoin(postVotes, and(eq(postVotes.postId, posts.id), user ? eq(postVotes.userId, user.id) : sql`false`))
          .orderBy(desc(posts.score), desc(posts.createdAt), desc(posts.id))
          .limit(PAGE_SIZE + 1) // one more, to know if there is a next page
          .offset((page - 1) * PAGE_SIZE);
        const pageRows = rows.slice(0, PAGE_SIZE);

        const authorIds = [...new Set(pageRows.map(({ post }) => post.authorId))];
        const authors = await call(ctx, "users.getMany", { ids: authorIds });
        const authorsById = new Map(authors.map((author) => [author.id, author]));

        return {
          posts: pageRows.map(({ post: { authorId, ...post }, vote }) => ({
            ...post,
            createdAt: post.createdAt.toISOString(),
            author: authorsById.get(authorId)!, // accounts are never deleted
            vote: vote ?? "none",
          })),
          page,
          hasMore: rows.length > PAGE_SIZE,
        };
      },
    },

    /** PUT /api/posts/1/vote { "vote": "up" } - or "down", or "none" to remove the vote */
    vote: {
      rest: "PUT /:id/vote",
      params: {
        id: { type: "number", integer: true, min: 1, max: MAX_INTEGER, convert: true },
        vote: { type: "enum", values: ["up", "down", "none"] },
      },
      async handler(ctx: ActionContext<"posts.vote">): ActionResult<"posts.vote"> {
        const { id, vote } = ctx.params;
        const { user } = ctx.meta;
        if (!user) throw new Errors.MoleculerClientError("Sign in to vote", 401, "NOT_SIGNED_IN");

        return this.db.transaction(async (tx) => {
          // Lock the post, so that votes sent at the same time are counted one after the other
          const [post] = await tx.select({ score: posts.score }).from(posts).where(eq(posts.id, id)).for("update");
          if (!post) throw new Errors.MoleculerClientError("Post not found", 404, "POST_NOT_FOUND");

          const thisVote = and(eq(postVotes.postId, id), eq(postVotes.userId, user.id));
          const [previous] = await tx.select({ type: postVotes.type }).from(postVotes).where(thisVote);
          const previousVote = previous?.type ?? "none";
          if (vote === previousVote) return { id, score: post.score, vote };

          if (vote === "none") {
            await tx.delete(postVotes).where(thisVote);
          } else if (previousVote === "none") {
            await tx.insert(postVotes).values({ postId: id, userId: user.id, type: vote });
          } else {
            await tx.update(postVotes).set({ type: vote }).where(thisVote);
          }

          const score = post.score + voteValues[vote] - voteValues[previousVote];
          await tx.update(posts).set({ score }).where(eq(posts.id, id));
          return { id, score, vote };
        });
      },
    },
  },
};

export default PostsService;
