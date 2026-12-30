import { setTimeout } from "node:timers/promises";

import { eq, sql } from "drizzle-orm";
import { Errors, type ServiceSchema } from "moleculer";

import { handleOnce } from "../../db/handled-messages.ts";
import type { DatabaseSettings } from "../../db/mixin.ts";
import { OutboxMixin, type OutboxSenderMethods, type OutboxVars } from "../../db/outbox.ts";
import type { ActionResult, Messages } from "../actions.ts";
import { correctCommentCounts } from "./comment-counts.ts";
import { addAuthor, savePostChanged, updatePostList } from "./post-list.ts";
import { posts, postsHandledMessages, postsOutbox } from "./schema.ts";

// NATS remembers under this name which messages were handled. The `posts` service handled them before this worker
// existed. With the worker's own name, NATS would send every stored message again.
const group = "posts";

type WorkerSettings = DatabaseSettings & { countCheckInterval: number };
type WorkerVars = OutboxVars & {
  countChecksStop: AbortController;
  /** The loop of regular checks, and the checks that were started by hand and still run. */
  countChecks: Set<Promise<unknown>>;
};

/**
 * The background work of the `posts` service, on the same tables. Sends the messages that `posts` has saved, handles the
 * ones that fill the post list, and keeps the comment counts right.
 */
const PostsWorkerService: ServiceSchema<Partial<WorkerSettings>, OutboxSenderMethods, WorkerVars> = {
  name: "posts--worker",
  // Not only the sender, because this worker also changes posts and saves the messages about them
  mixins: [OutboxMixin(postsOutbox)],

  settings: {
    countCheckInterval: 5 * 60_000, // between two checks of the comment counts, in milliseconds
  },

  events: {
    /** Sends new messages at once. If this event gets lost, the regular check finds them within a second */
    "posts.messagesSaved"() {
      this.wakeOutbox();
    },
  },

  channels: {
    /** Copies the name of a new user. The same message can arrive twice, and the second one changes nothing */
    "users.created": {
      group,
      async handler(user: Messages["users.created"]) {
        await addAuthor(this.db, user);
      },
    },

    /** Shows a new or changed post in the post list. This worker sends these messages itself */
    "posts.changed": {
      group,
      async handler(post: Messages["posts.changed"]) {
        await updatePostList(this.db, [post]);
      },
    },

    /** Counts a new comment, once. The same message can arrive twice */
    "comments.created": {
      group,
      async handler({ id, postId }: Messages["comments.created"]) {
        await handleOnce(this.outbox, postsHandledMessages, "comments.created", id, async (tx) => {
          const [post] = await tx
            .update(posts)
            .set({ commentCount: sql`${posts.commentCount} + 1`, version: sql`${posts.version} + 1` })
            .where(eq(posts.id, postId))
            .returning();
          if (post) await savePostChanged(tx, post);
        });
      },
    },
  },

  actions: {
    /**
     * Compares the comment counts of the next 500 posts with the comments service, and corrects the wrong ones. The
     * worker also does this by itself every 5 minutes. Fails if a check is already running
     */
    async correctCommentCounts(): ActionResult<"posts--worker.correctCommentCounts"> {
      const check = correctCommentCounts(this.db, this.outbox, this.broker, this.countChecksStop.signal);
      this.countChecks.add(check);
      const result = await check.finally(() => this.countChecks.delete(check));
      if (!result) throw new Errors.MoleculerClientError("A check is already running", 409, "CHECK_RUNNING");
      return result;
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
          await correctCommentCounts(this.db, this.outbox, this.broker, signal);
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

export default PostsWorkerService;
