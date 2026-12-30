import type { ServiceSchema } from "moleculer";

import type { DatabaseSettings } from "../../db/mixin.ts";
import { type OutboxSenderMethods, OutboxSenderMixin } from "../../db/outbox.ts";
import { usersOutbox } from "./schema.ts";

/** The background work of the `users` service, on the same tables. Sends the messages that `users` has saved. */
const UsersWorkerService: ServiceSchema<DatabaseSettings, OutboxSenderMethods> = {
  name: "users--worker",
  mixins: [OutboxSenderMixin(usersOutbox)],

  events: {
    /** Sends new messages at once. If this event gets lost, the regular check finds them within a second */
    "users.messagesSaved"() {
      this.wakeOutbox();
    },
  },
};

export default UsersWorkerService;
