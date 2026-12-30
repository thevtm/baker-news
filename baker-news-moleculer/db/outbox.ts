import { setTimeout } from "node:timers/promises";

import { asc, eq } from "drizzle-orm";
import { integer, jsonb, type PgSchema, timestamp, varchar } from "drizzle-orm/pg-core";
import type { ServiceSchema } from "moleculer";

import type { Messages } from "../services/actions.ts";
import type { Database } from "./index.ts";
import { DatabaseMixin, type DatabaseVars } from "./mixin.ts";

const POLL_INTERVAL = 1_000;
const RETRY_DELAY = 5_000;

/** Defines a table for messages that wait to be sent. Each service that sends messages needs its own. */
export function outboxTable(schema: PgSchema) {
  return schema.table("outbox", {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    channel: varchar({ length: 255 }).notNull(),
    payload: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  });
}

type OutboxTable = ReturnType<typeof outboxTable>;

/**
 * Saves messages for a channel. Use the transaction that saves the data, so that both are saved or neither.
 * `OutboxMixin` sends them afterwards.
 */
export async function saveMessages<Name extends keyof Messages>(
  tx: Pick<Database, "insert">,
  outbox: OutboxTable,
  channel: Name,
  payloads: Messages[Name][],
) {
  if (payloads.length > 0) await tx.insert(outbox).values(payloads.map((payload) => ({ channel, payload })));
}

/** For the type of a service that uses `OutboxMixin`. */
export type OutboxVars = DatabaseVars & {
  /** Ends the wait before the next look at the outbox. Without this, a new message waits for up to a second. */
  outboxWake: AbortController;
  outboxStop: AbortController;
  outboxDone: Promise<void>;
};

/**
 * Gives a service a database connection pool as `this.db`, and sends the messages in its outbox to their channels,
 * oldest first. A message stays in the outbox until NATS has stored it, so a crash can send it twice but can't lose it.
 */
export function OutboxMixin(outbox: OutboxTable) {
  const mixin: Partial<ServiceSchema<object, { sendNextMessage(): Promise<boolean> }, OutboxVars>> = {
    // Listed here and not in the service, because this mixin has to stop before the pool closes
    mixins: [DatabaseMixin],

    methods: {
      /** Returns false if there is nothing to send. */
      sendNextMessage() {
        return this.db.transaction(async (tx) => {
          // The lock makes other processes of the same service wait, so that they don't send the message too
          const [message] = await tx.select().from(outbox).orderBy(asc(outbox.id)).limit(1).for("update");
          if (!message) return false;
          await this.broker.sendToChannel(message.channel, message.payload);
          await tx.delete(outbox).where(eq(outbox.id, message.id));
          return true;
        });
      },
    },

    created() {
      this.outboxWake = new AbortController();
    },

    started() {
      this.outboxStop = new AbortController();
      const { signal } = this.outboxStop;

      const sendMessages = async () => {
        while (!signal.aborted) {
          // Before it looks, so that a message saved in the meantime ends the next wait at once
          this.outboxWake = new AbortController();
          let wait = { delay: POLL_INTERVAL, signal: AbortSignal.any([signal, this.outboxWake.signal]) };
          try {
            while (!signal.aborted && (await this.sendNextMessage()));
          } catch (error) {
            // For example, NATS is down, or no service that receives from this channel has ever run
            this.logger.warn("Could not send a message. It stays in the outbox:", (error as Error).message);
            wait = { delay: RETRY_DELAY, signal }; // new messages would fail too
          }
          await setTimeout(wait.delay, undefined, { signal: wait.signal }).catch(() => {}); // a signal ends the wait
        }
      };
      this.outboxDone = sendMessages();
    },

    async stopped() {
      // Not set if the service failed to start
      this.outboxStop?.abort();
      await this.outboxDone;
    },
  };
  return mixin as Partial<ServiceSchema>;
}
