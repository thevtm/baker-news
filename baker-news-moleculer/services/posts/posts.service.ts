import { setTimeout } from "node:timers/promises";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Errors, type ServiceSchema } from "moleculer";
import invariant from "tiny-invariant";

import { keepInvariants } from "#db/invariants.ts";
import type { DatabaseSettings } from "#db/mixin.ts";
import { type OutboxVars, OutboxWriterMixin } from "#db/outbox.ts";
import { type ActionContext, type ActionResult, broadcast, type Meta } from "#services/actions.ts";

import type { Post } from "./contract.ts";
import { checkPost } from "./invariants.ts";
import { rebuildPostList, savePostChanged } from "./post-list.ts";
import { authors, postList, posts, postVotes } from "./schema.ts";

const PAGE_SIZE = 30;
const MAX_INTEGER = 2 ** 31 - 1; // of a PostgreSQL integer
const LIST_WAIT = 1_000; // the longest that posts.waitUntilListed waits, in milliseconds
const MAX_URL_LENGTH = 2048; // of the column

const voteValues = { up: 1, none: 0, down: -1 };

const scoreColumns = { id: posts.id, score: posts.score, scoreVersion: posts.scoreVersion };

/**
 * Checks a link and returns it as the URL parser writes it, so that the saved link is exactly the one that was checked.
 * The page shows it as a link, so other kinds, such as "javascript:", must not get in.
 */
function checkUrl(value: unknown, errors: { type: string; expected?: unknown; actual: unknown }[]) {
  if (typeof value !== "string") return value; // the "string" type reports this
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    errors.push({ type: "url", actual: value });
    return value;
  }
  // The parser can make a link longer, because it encodes some characters
  if (url.href.length > MAX_URL_LENGTH) {
    errors.push({ type: "stringMax", expected: MAX_URL_LENGTH, actual: url.href.length });
  }
  return url.href;
}

/** The columns of a post that are the same in both tables. */
const postColumns = <Table extends typeof posts | typeof postList>(table: Table) => ({
  title: table.title,
  url: table.url,
  authorId: table.authorId,
  score: table.score,
  scoreVersion: table.scoreVersion,
  commentCount: table.commentCount,
  createdAt: table.createdAt,
});

/** Finds the user's vote on a post. Without a user, it finds nothing. */
const isVoteOf = (user: Meta["user"], postId: typeof posts.id | typeof postList.postId) =>
  and(eq(postVotes.postId, postId), user ? eq(postVotes.userId, user.id) : sql`false`);

type PostRow = Omit<Post, "createdAt" | "author" | "vote"> & {
  createdAt: Date;
  authorId: number;
  username: string | null;
  vote: Post["vote"] | null;
};

function toPost({ authorId, username, vote, createdAt, ...rest }: PostRow): Post {
  return {
    ...rest,
    createdAt: createdAt.toISOString(),
    author: { id: authorId, username },
    vote: vote ?? "none",
  };
}

/**
 * Posts and the votes on them. Answers requests, and leaves the work in the background to the `posts--worker` service.
 */
const PostsService: ServiceSchema<DatabaseSettings, object, OutboxVars> = {
  name: "posts",
  mixins: [OutboxWriterMixin((broker) => broadcast(broker, "posts.messagesSaved", {}))],

  actions: {
    /**
     * Lists one page of posts: highest score first, then newest first. Reads the post list, which can be a few seconds
     * behind
     */
    list: {
      params: {
        page: { type: "number", integer: true, min: 1, max: 1_000_000, default: 1 },
      },
      async handler(ctx: ActionContext<"posts.list">): ActionResult<"posts.list"> {
        const { page = 1 } = ctx.params;

        const rows = await this.db
          .select({
            id: postList.postId,
            ...postColumns(postList),
            username: postList.authorName,
            vote: postVotes.type,
          })
          .from(postList)
          .leftJoin(postVotes, isVoteOf(ctx.meta.user, postList.postId))
          .orderBy(desc(postList.score), desc(postList.createdAt), desc(postList.postId))
          .limit(PAGE_SIZE + 1) // one more, to know if there is a next page
          .offset((page - 1) * PAGE_SIZE);

        return {
          posts: rows.slice(0, PAGE_SIZE).map(toPost),
          page,
          hasMore: rows.length > PAGE_SIZE,
        };
      },
    },

    /** Returns one post, always up to date: its page opens right after someone submits it */
    get: {
      params: {
        id: { type: "number", integer: true, min: 1, max: MAX_INTEGER },
      },
      async handler(ctx: ActionContext<"posts.get">): ActionResult<"posts.get"> {
        const [row] = await this.db
          .select({ id: posts.id, ...postColumns(posts), username: authors.username, vote: postVotes.type })
          .from(posts)
          .leftJoin(authors, eq(authors.id, posts.authorId))
          .leftJoin(postVotes, isVoteOf(ctx.meta.user, posts.id))
          .where(eq(posts.id, ctx.params.id));
        if (!row) throw new Errors.MoleculerClientError("Post not found", 404, "POST_NOT_FOUND");
        return toPost(row);
      },
    },

    /** Returns the current scores of posts, in any order. Skips IDs that don't exist */
    getScores: {
      params: {
        ids: {
          type: "array",
          min: 1,
          max: PAGE_SIZE,
          items: { type: "number", integer: true, min: 1, max: MAX_INTEGER },
        },
      },
      handler(ctx: ActionContext<"posts.getScores">): ActionResult<"posts.getScores"> {
        return this.db.select(scoreColumns).from(posts).where(inArray(posts.id, ctx.params.ids));
      },
    },

    /** Creates a post by the signed-in user and returns its ID. Several posts can have the same title or link */
    create: {
      params: {
        // Control characters are not text, and PostgreSQL can't store all of them. Tabs and line breaks do no harm.
        title: { type: "string", trim: true, min: 5, max: 255, pattern: /^[\P{Cc}\t\n\r]*$/u },
        url: { type: "string", custom: checkUrl },
      },
      async handler(ctx: ActionContext<"posts.create">): ActionResult<"posts.create"> {
        const { title, url } = ctx.params;
        const { user } = ctx.meta;
        if (!user) throw new Errors.MoleculerClientError("Sign in to submit a post", 401, "NOT_SIGNED_IN");

        const id = await this.outbox.transaction(async (tx) => {
          const [post] = await tx.insert(posts).values({ title, url, authorId: user.id }).returning();
          invariant(post, "The insert must return the new post");
          await checkPost(tx, post.id);
          await savePostChanged(tx, post);
          return post.id;
        });
        return { id };
      },
    },

    /**
     * Waits until the post list has a new post, so that its author finds it there. Normally this takes a few
     * milliseconds. Gives up after a second
     */
    waitUntilListed: {
      params: {
        id: { type: "number", integer: true, min: 1, max: MAX_INTEGER },
      },
      async handler(ctx: ActionContext<"posts.waitUntilListed">): ActionResult<"posts.waitUntilListed"> {
        const deadline = Date.now() + LIST_WAIT;
        while (true) {
          if ((await this.db.$count(postList, eq(postList.postId, ctx.params.id))) > 0) return { listed: true };
          if (Date.now() > deadline) return { listed: false };
          await setTimeout(20);
        }
      },
    },

    /**
     * Fills the post list again from the posts. Only needed if the list is wrong, for example after someone changed the
     * database by hand. It can run at any time
     */
    async rebuildList(): ActionResult<"posts.rebuildList"> {
      return { posts: await rebuildPostList(this.db) };
    },

    /** Votes "up" or "down", or removes the vote with "none" */
    vote: {
      params: {
        id: { type: "number", integer: true, min: 1, max: MAX_INTEGER },
        vote: { type: "enum", values: ["up", "down", "none"] },
      },
      async handler(ctx: ActionContext<"posts.vote">): ActionResult<"posts.vote"> {
        const { id, vote } = ctx.params;
        const { user } = ctx.meta;
        if (!user) throw new Errors.MoleculerClientError("Sign in to vote", 401, "NOT_SIGNED_IN");

        const { changed, ...result } = await this.outbox.transaction(async (tx) => {
          // Lock the post, so that votes sent at the same time are counted one after the other
          const [post] = await tx.select(scoreColumns).from(posts).where(eq(posts.id, id)).for("update");
          if (!post) throw new Errors.MoleculerClientError("Post not found", 404, "POST_NOT_FOUND");

          const thisVote = and(eq(postVotes.postId, id), eq(postVotes.userId, user.id));
          const [previous] = await tx.select({ type: postVotes.type }).from(postVotes).where(thisVote);
          const previousVote = previous?.type ?? "none";
          if (vote === previousVote) return { ...post, vote, changed: false };

          const score = post.score + voteValues[vote] - voteValues[previousVote];
          const scoreVersion = post.scoreVersion + 1;
          const updated = await keepInvariants(tx, checkPost, id, async () => {
            if (vote === "none") {
              await tx.delete(postVotes).where(thisVote);
            } else if (previousVote === "none") {
              await tx.insert(postVotes).values({ postId: id, userId: user.id, type: vote });
            } else {
              await tx.update(postVotes).set({ type: vote }).where(thisVote);
            }
            const [updated] = await tx
              .update(posts)
              .set({ score, scoreVersion, version: sql`${posts.version} + 1` })
              .where(eq(posts.id, id))
              .returning();
            invariant(updated, "The update must return the post, which is locked");
            return updated;
          });
          await savePostChanged(tx, updated);
          return { id, score, scoreVersion, vote, changed: true };
        });

        // After the transaction, so that nobody sees a score that could still be rolled back
        if (changed) {
          const { score, scoreVersion } = result;
          await broadcast(ctx, "posts.scoreChanged", { id, score, scoreVersion });
        }
        return result;
      },
    },
  },
};

export default PostsService;
