import { setTimeout } from "node:timers/promises";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Errors, type ServiceSchema } from "moleculer";

import { handleOnce } from "../../db/handled-messages.ts";
import type { DatabaseSettings } from "../../db/mixin.ts";
import { OutboxMixin, type OutboxVars } from "../../db/outbox.ts";
import { type ActionContext, type ActionResult, broadcast, type Messages, type Meta, type Post } from "../actions.ts";
import { correctCommentCounts } from "./comment-counts.ts";
import { addAuthor, rebuildPostList, savePostChanged, updatePostList } from "./post-list.ts";
import { authors, postList, posts, postsHandledMessages, postsOutbox, postVotes } from "./schema.ts";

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

type PostsSettings = DatabaseSettings & { countCheckInterval: number };
type PostsVars = OutboxVars & {
  countChecksStop: AbortController;
  /** The loop of regular checks, and the checks that were started by hand and still run. */
  countChecks: Set<Promise<unknown>>;
};

/** Posts and the votes on them. */
const PostsService: ServiceSchema<Partial<PostsSettings>, object, PostsVars> = {
  name: "posts",
  mixins: [OutboxMixin(postsOutbox)],

  settings: {
    countCheckInterval: 5 * 60_000, // between two checks of the comment counts, in milliseconds
  },

  channels: {
    /** Copies the name of a new user. The same message can arrive twice, and the second one changes nothing */
    async "users.created"(user: Messages["users.created"]) {
      await addAuthor(this.db, user);
    },

    /** Shows a new or changed post in the post list. This service sends these messages itself */
    async "posts.changed"(post: Messages["posts.changed"]) {
      await updatePostList(this.db, [post]);
    },

    /** Counts a new comment, once. The same message can arrive twice */
    async "comments.created"({ id, postId }: Messages["comments.created"]) {
      await handleOnce(this.db, postsHandledMessages, "comments.created", id, async (tx) => {
        const [post] = await tx
          .update(posts)
          .set({ commentCount: sql`${posts.commentCount} + 1`, version: sql`${posts.version} + 1` })
          .where(eq(posts.id, postId))
          .returning();
        if (post) await savePostChanged(tx, post);
      });
      this.outboxWake.abort();
    },
  },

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
        title: { type: "string", trim: true, min: 5, max: 255 },
        url: { type: "string", custom: checkUrl },
      },
      async handler(ctx: ActionContext<"posts.create">): ActionResult<"posts.create"> {
        const { title, url } = ctx.params;
        const { user } = ctx.meta;
        if (!user) throw new Errors.MoleculerClientError("Sign in to submit a post", 401, "NOT_SIGNED_IN");

        const id = await this.db.transaction(async (tx) => {
          const [post] = await tx.insert(posts).values({ title, url, authorId: user.id }).returning();
          await savePostChanged(tx, post!);
          return post!.id;
        });
        this.outboxWake.abort();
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

    /**
     * Compares the comment counts of the next 500 posts with the comments service, and corrects the wrong ones. The
     * service also does this by itself every 5 minutes. Fails if a check is already running
     */
    async correctCommentCounts(): ActionResult<"posts.correctCommentCounts"> {
      const check = correctCommentCounts(this.db, this.broker, this.countChecksStop.signal);
      this.countChecks.add(check);
      const result = await check.finally(() => this.countChecks.delete(check));
      if (!result) throw new Errors.MoleculerClientError("A check is already running", 409, "CHECK_RUNNING");
      return result;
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

        const { changed, ...result } = await this.db.transaction(async (tx) => {
          // Lock the post, so that votes sent at the same time are counted one after the other
          const [post] = await tx.select(scoreColumns).from(posts).where(eq(posts.id, id)).for("update");
          if (!post) throw new Errors.MoleculerClientError("Post not found", 404, "POST_NOT_FOUND");

          const thisVote = and(eq(postVotes.postId, id), eq(postVotes.userId, user.id));
          const [previous] = await tx.select({ type: postVotes.type }).from(postVotes).where(thisVote);
          const previousVote = previous?.type ?? "none";
          if (vote === previousVote) return { ...post, vote, changed: false };

          if (vote === "none") {
            await tx.delete(postVotes).where(thisVote);
          } else if (previousVote === "none") {
            await tx.insert(postVotes).values({ postId: id, userId: user.id, type: vote });
          } else {
            await tx.update(postVotes).set({ type: vote }).where(thisVote);
          }

          const score = post.score + voteValues[vote] - voteValues[previousVote];
          const scoreVersion = post.scoreVersion + 1;
          const [updated] = await tx
            .update(posts)
            .set({ score, scoreVersion, version: sql`${posts.version} + 1` })
            .where(eq(posts.id, id))
            .returning();
          await savePostChanged(tx, updated!);
          return { id, score, scoreVersion, vote, changed: true };
        });

        // After the transaction, so that nobody sees a score that could still be rolled back
        if (changed) {
          this.outboxWake.abort();
          const { score, scoreVersion } = result;
          await broadcast(ctx, "posts.scoreChanged", { id, score, scoreVersion });
        }
        return result;
      },
    },
  },

  started() {
    this.countChecksStop = new AbortController();
    const { signal } = this.countChecksStop;

    const checkCounts = async () => {
      while (true) {
        await setTimeout(this.settings.countCheckInterval, undefined, { signal }).catch(() => {}); // stopping ends the wait
        if (signal.aborted) return;
        try {
          await correctCommentCounts(this.db, this.broker, signal);
        } catch (error) {
          // For example, the comments service is down
          this.logger.warn("Could not check the comment counts. The next check tries again:", (error as Error).message);
        }
      }
    };
    this.countChecks = new Set([checkCounts()]);
  },

  async stopped() {
    // Not set if the service failed to start
    this.countChecksStop?.abort();
    // A check needs a second connection while it holds one. If the pool closed first, both could wait forever.
    await Promise.allSettled(this.countChecks ?? []);
  },
};

export default PostsService;
