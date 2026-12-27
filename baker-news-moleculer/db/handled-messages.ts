import { integer, type PgSchema, primaryKey, timestamp, varchar } from "drizzle-orm/pg-core";

import type { Messages } from "../services/actions.ts";
import type { Database } from "./index.ts";

/** Defines a table for the messages that a service has handled. Each service that uses `handleOnce` needs its own. */
export function handledMessagesTable(schema: PgSchema) {
  return schema.table(
    "handled_messages",
    {
      channel: varchar({ length: 255 }).notNull(),
      messageId: integer("message_id").notNull(),
      handledAt: timestamp("handled_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [primaryKey({ columns: [table.channel, table.messageId] })],
  );
}

type HandledMessagesTable = ReturnType<typeof handledMessagesTable>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Handles a message, or does nothing if it was handled before. Only needed if a repeat would do harm, such as counting
 * something twice. Make every change with the transaction that `handle` receives, so that the changes and the record of
 * the message are saved together or not at all.
 *
 * `messageId` must be different for each message in the channel, and the same when a message is repeated.
 */
export async function handleOnce(
  db: Database,
  handledMessages: HandledMessagesTable,
  channel: keyof Messages,
  messageId: number,
  handle: (tx: Transaction) => Promise<void>,
) {
  await db.transaction(async (tx) => {
    // If the same message is being handled at this moment, this waits until that is done
    const recorded = await tx
      .insert(handledMessages)
      .values({ channel, messageId })
      .onConflictDoNothing()
      .returning({ messageId: handledMessages.messageId });
    if (recorded.length > 0) await handle(tx);
  });
}
