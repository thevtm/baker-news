import type { ServiceSchema } from "moleculer";

import type { DatabaseSettings, DatabaseVars } from "../../db/mixin.ts";
import { type OutboxSenderMethods, OutboxSenderMixin } from "../../db/outbox.ts";
import type { Messages } from "../actions.ts";
import { saveAuthor, updateCommentList } from "./comment-list.ts";
import { commentsOutbox } from "./schema.ts";

// NATS remembers under this name which messages were handled. The `comments` service handled them before this worker
// existed. With the worker's own name, NATS would send every stored message again.
const group = "comments";

/**
 * The background work of the `comments` service, on the same tables. Sends the messages that `comments` has saved, and
 * handles the ones that fill the comment list.
 */
const CommentsWorkerService: ServiceSchema<DatabaseSettings, OutboxSenderMethods, DatabaseVars> = {
  name: "comments--worker",
  mixins: [OutboxSenderMixin(commentsOutbox)],

  events: {
    /** Sends new messages at once. If this event gets lost, the regular check finds them within a second */
    "comments.messagesSaved"() {
      this.wakeOutbox();
    },
  },

  channels: {
    /** Copies the name of a new user. The same message can arrive twice, and the second one changes nothing */
    "users.created": {
      group,
      async handler(user: Messages["users.created"]) {
        await saveAuthor(this.db, user);
      },
    },

    /** Shows a new or changed comment in the comment list. This worker sends these messages itself */
    "comments.changed": {
      group,
      async handler(comment: Messages["comments.changed"]) {
        await updateCommentList(this.db, [comment]);
      },
    },
  },
};

export default CommentsWorkerService;
