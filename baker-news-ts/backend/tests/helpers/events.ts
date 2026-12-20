import { DBOrTx } from "../../src/db/index.ts";
import { Events, processEventPO } from "../../src/events/index.ts";
import { QUEUE_NAME } from "../../src/events/persisted.ts";
import { createQueries } from "../../src/queries/index.ts";
import { PGMQMessage } from "../../src/queries/pgmq.ts";

export async function processOneEvent(db: DBOrTx, events: Events): Promise<void> {
  const queries = createQueries(db);
  const result = await queries.pgmqPopMessage(QUEUE_NAME);

  if (!result.success) throw new Error(`Failed to read message from queue: ${result.error}`);
  if (result.data === undefined) throw new Error("No messages in queue");

  const message = result.data;

  await processEventPO(db, message, (event) => events.dispatch(event));
}

export async function eventsInQueueCount(db: DBOrTx): Promise<number> {
  const queries = createQueries(db);
  const result = await queries.pgmqMetrics(QUEUE_NAME);

  if (!result.success) throw new Error(`Failed to count messages in queue: ${result.error}`);

  return result.data!.queue_length;
}

export async function popEventFromQueue(db: DBOrTx): Promise<PGMQMessage> {
  const queries = createQueries(db);
  const result = await queries.pgmqPopMessage(QUEUE_NAME);

  if (!result.success) throw new Error(`Failed to pop message from queue: ${result.error}`);
  if (result.data === undefined) throw new Error("No messages in queue");

  return result.data;
}
