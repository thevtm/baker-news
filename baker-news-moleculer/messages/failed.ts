import { stripVTControlCharacters } from "node:util";

import { connect, type NatsConnection } from "nats";

import config, { natsUrl } from "../moleculer.config.ts";
import { FAILED_MESSAGES } from "./adapter.ts";

export type FailedMessage = {
  /** The number of the message in the FAILED_MESSAGES channel. */
  id: number;
  /** Where the message came from, with the namespace, such as "baker-news.users.created". */
  channel?: string;
  /** The service that could not handle the message. */
  service?: string;
  error?: string;
  failedAt: Date;
  /** Usually JSON, but it can be anything: a message that is not JSON also fails. */
  data: Uint8Array;
};

/** Returns the name of the JetStream stream that stores the failed messages, or undefined if no service has run yet. */
async function findStream(nats: NatsConnection, namespace: string) {
  const manager = await nats.jetstreamManager();
  const [name] = await manager.streams.names(`${namespace}.${FAILED_MESSAGES}`).next();
  return name;
}

/** Lists the failed messages, oldest first. They stay in the channel. */
export async function listFailedMessages(nats: NatsConnection, namespace: string): Promise<FailedMessage[]> {
  const stream = await findStream(nats, namespace);
  if (!stream) return [];
  const manager = await nats.jetstreamManager();
  const { state } = await manager.streams.info(stream);
  if (state.messages === 0) return [];

  const consumer = await nats.jetstream().consumers.get(stream);
  const failed: FailedMessage[] = [];
  for await (const message of await consumer.fetch({ max_messages: state.messages, expires: 5_000 })) {
    const header = (name: string) => message.headers?.get(name) || undefined;
    failed.push({
      id: message.seq,
      channel: header("x-original-channel"),
      service: header("x-original-group"),
      error: header("x-error-message"),
      failedAt: new Date(message.info.timestampNanos / 1e6),
      data: message.data,
    });
  }
  return failed;
}

/**
 * Sends a failed message to its original channel again, and then removes it from the failed ones. A crash in between
 * can send it twice but can't lose it. Every service that listens to the channel gets it, not only the one that failed.
 */
export async function replayFailedMessage(nats: NatsConnection, namespace: string, message: FailedMessage) {
  if (!message.channel) throw new Error(`Message ${message.id} does not say which channel it came from`);
  const stream = await findStream(nats, namespace);
  const manager = await nats.jetstreamManager();
  await nats.jetstream().publish(message.channel, message.data); // waits until NATS has stored it
  await manager.streams.deleteMessage(stream!, message.id);
}

function print({ id, channel, service, error, failedAt, data }: FailedMessage) {
  const lines = [
    `${id}: ${channel ?? "unknown channel"} to ${service ?? "unknown service"}, failed at ${failedAt.toISOString()}`,
    `   Error: ${error ?? "unknown"}`,
    `   Message: ${new TextDecoder().decode(data)}`,
  ];
  // Messages can contain what users typed, which must not control the terminal
  for (const line of lines) console.log(stripVTControlCharacters(line));
}

/** Runs `list`, or `replay` with the IDs to replay or `--all`. Returns the exit code. */
async function main([command, ...args]: string[]) {
  const ids = args.filter((arg) => arg !== "--all").map(Number);
  const all = args.includes("--all");
  const isList = command === "list" && args.length === 0;
  const isReplay = command === "replay" && all !== ids.length > 0 && ids.every(Number.isInteger);
  if (!isList && !isReplay) {
    console.error("Use `list`, `replay <id>...` or `replay --all`");
    return 1;
  }

  const nats = await connect({ servers: natsUrl });
  try {
    const namespace = config.namespace!;
    const failed = await listFailedMessages(nats, namespace);
    if (isList) {
      failed.forEach(print);
      console.log(failed.length > 0 ? `${failed.length} failed message(s)` : "No failed messages");
      return 0;
    }

    const missing = ids.filter((id) => !failed.some((message) => message.id === id));
    if (missing.length > 0) {
      console.error(`No failed message with ID ${missing.join(", ")}. Nothing was replayed.`);
      return 1;
    }
    const selected = all ? failed : failed.filter(({ id }) => ids.includes(id));
    for (const message of selected) await replayFailedMessage(nats, namespace, message);
    console.log(`Replayed ${selected.length} message(s)`);
    return 0;
  } finally {
    await nats.close();
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
