import { setTimeout } from "node:timers/promises";

import { asc, eq } from "drizzle-orm";
import { integer, jsonb, type PgSchema, timestamp, varchar } from "drizzle-orm/pg-core";
import type { ServiceBroker, ServiceSchema } from "moleculer";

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

/** Saves messages for a channel, in the transaction that saves the data. The sender of the outbox sends them afterwards. */
export async function saveMessages<Name extends keyof Messages>(
  tx: OutboxTransaction,
  outbox: OutboxTable,
  channel: Name,
  payloads: Messages[Name][],
) {
  if (payloads.length > 0) await tx.insert(outbox).values(payloads.map((payload) => ({ channel, payload })));
}

/** For the type of a service that uses `OutboxMixin` or `OutboxWriterMixin`. */
export type OutboxVars = DatabaseVars & { outbox: Outbox };

type SenderVars = DatabaseVars & {
  /** Ends the wait before the next look at the outbox. */
  outboxWake: AbortController;
  outboxStop: AbortController;
  outboxDone: Promise<void>;
};
/** For the type of a service that uses `OutboxSenderMixin`. */
export type OutboxSenderMethods = {
  /** Looks at the outbox now, instead of at the next regular check. */
  wakeOutbox(): void;
};
type SenderMethods = OutboxSenderMethods & { sendNextMessage(): Promise<boolean> };

/**
 * Gives a service a database connection pool as `this.db`, and `this.outbox` to save data together with messages. Sends
 * the messages too, as `OutboxSenderMixin` does. For a service without a worker, or a worker that saves messages itself.
 */
export function OutboxMixin(outbox: OutboxTable) {
  const mixin: Partial<ServiceSchema<object, SenderMethods, OutboxVars & SenderVars>> = {
    mixins: [OutboxSenderMixin(outbox)],

    created() {
      this.outbox = createOutbox(this, () => this.wakeOutbox());
    },
  };
  return mixin as Partial<ServiceSchema>;
}

/**
 * Like `OutboxMixin`, but leaves the sending to a worker service that uses `OutboxSenderMixin`. `wakeWorker` runs after
 * each transaction and tells the worker to look at the outbox. If that fails, the worker finds the messages by itself.
 */
export function OutboxWriterMixin(wakeWorker: (broker: ServiceBroker) => Promise<unknown>) {
  const mixin: Partial<ServiceSchema<object, object, OutboxVars>> = {
    mixins: [DatabaseMixin],

    created() {
      this.outbox = createOutbox(this, () => {
        // The data is saved, so the caller must not wait for this or get its error
        wakeWorker(this.broker).catch((error) => this.logger.warn("Could not wake the worker:", error.message));
      });
    },
  };
  return mixin as Partial<ServiceSchema>;
}

function createOutbox(service: DatabaseVars, afterCommit: () => void): Outbox {
  return {
    transaction: async (work) => {
      const result = await service.db.transaction((tx) => work(tx as OutboxTransaction));
      afterCommit();
      return result;
    },
  };
}

/**
 * Sends the messages of an outbox to their channels, oldest first. A message stays in the outbox until NATS has stored
 * it, so a crash can send it twice but can't lose it.
 */
export function OutboxSenderMixin(outbox: OutboxTable) {
  const mixin: Partial<ServiceSchema<object, SenderMethods, SenderVars>> = {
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

      wakeOutbox() {
        this.outboxWake.abort();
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
