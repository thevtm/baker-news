import { setTimeout } from "node:timers/promises";

import { asc, eq } from "drizzle-orm";
import { integer, jsonb, type PgSchema, timestamp, varchar } from "drizzle-orm/pg-core";
import type { ServiceSchema } from "moleculer";

import type { Messages } from "../services/actions.ts";
import type { Transaction } from "./index.ts";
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

declare const canSaveMessages: unique symbol;
/** A transaction of `Outbox`. TypeScript refuses any other one, because nothing would send its messages at once. */
export type OutboxTransaction = Transaction & { [canSaveMessages]: true };

export type Outbox = {
  /**
   * Runs a transaction that saves data and the messages about it, both or neither. Sends the messages right after it.
   * Works like `this.db.transaction`.
   */
  transaction<Result>(work: (tx: OutboxTransaction) => Promise<Result>): Promise<Result>;
};

/** Saves messages for a channel, in the transaction that saves the data. `OutboxMixin` sends them afterwards. */
export async function saveMessages<Name extends keyof Messages>(
  tx: OutboxTransaction,
  outbox: OutboxTable,
  channel: Name,
  payloads: Messages[Name][],
) {
  if (payloads.length > 0) await tx.insert(outbox).values(payloads.map((payload) => ({ channel, payload })));
}

/** For the type of a service that uses `OutboxMixin`. */
export type OutboxVars = DatabaseVars & {
  outbox: Outbox;
  /** Ends the wait before the next look at the outbox. `outbox.transaction` uses it, so a service doesn't need to. */
  outboxWake: AbortController;
  outboxStop: AbortController;
  outboxDone: Promise<void>;
};

/**
 * Gives a service a database connection pool as `this.db`, and `this.outbox` to save data together with messages. Sends
 * the messages to their channels, oldest first. A message stays in the outbox until NATS has stored it, so a crash can
 * send it twice but can't lose it.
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
      this.outbox = {
        transaction: async (work) => {
          const result = await this.db.transaction((tx) => work(tx as OutboxTransaction));
          this.outboxWake.abort();
          return result;
        },
      };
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
