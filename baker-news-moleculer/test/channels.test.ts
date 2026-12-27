import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { ServiceBroker } from "moleculer";
import { connect, type JsMsg, type NatsConnection } from "nats";

import { PatientNatsAdapter } from "../messages/adapter.ts";
import { listFailedMessages, replayFailedMessage } from "../messages/failed.ts";
import config, { createChannels, natsUrl } from "../moleculer.config.ts";
import { deleteStreams } from "./helpers/nats.ts";

// Uses real NATS, because the in-memory adapter doesn't retry messages or keep failed ones.
// A new namespace for each run keeps its messages apart from those of other runs and of the running app.
const namespace = `test-${randomUUID()}`;
const middlewares = [createChannels([100, 300])];
const broker = new ServiceBroker({ ...config, namespace, middlewares, logger: false });

type TestMessage = { id: number };

let nats: NatsConnection;
let handle: (payload: TestMessage) => void;
let attempts: { id: number; time: number }[];

before(async () => {
  broker.createService({
    name: "receiver",
    channels: {
      "test.sent"(payload: TestMessage) {
        attempts.push({ id: payload.id, time: Date.now() });
        handle(payload);
      },
    },
  });
  await broker.start();
  nats = await connect({ servers: natsUrl });
});

beforeEach(() => {
  attempts = [];
});

after(async () => {
  await nats?.close();
  await broker.stop();
  await deleteStreams(namespace);
});

const listFailed = () => listFailedMessages(nats, namespace);

/** Waits until a check passes. The test's own time limit stops it. */
async function until(check: () => boolean | Promise<boolean>) {
  while (!(await check())) await setTimeout(20);
}

test("each retry waits longer, and later messages wait for it", { timeout: 10_000 }, async () => {
  handle = ({ id }) => {
    if (id === 1 && attempts.length < 3) throw new Error("Fails twice");
  };
  await broker.sendToChannel("test.sent", { id: 1 });
  await broker.sendToChannel("test.sent", { id: 2 });
  await until(() => attempts.length === 4);

  assert.deepEqual(
    attempts.map(({ id }) => id),
    [1, 1, 1, 2],
  );
  const waits = attempts.slice(1, 3).map(({ time }, i) => time - attempts[i]!.time);
  assert.ok(waits[0]! >= 90 && waits[1]! >= 290, `Waited ${waits.join(" and ")} ms`);
  assert.deepEqual(await listFailed(), []);
});

test("a message that keeps failing can be listed and replayed", { timeout: 10_000 }, async () => {
  handle = () => {
    // As Drizzle reports a database that is down. NATS refuses the line break, which lost the message before
    const data: { self?: unknown } = {};
    data.self = data; // can't be converted to JSON
    const cause = new Error("Connection\nrefused");
    throw Object.assign(new Error("Failed query: select 1\nparams: ", { cause }), { data });
  };
  await broker.sendToChannel("test.sent", { id: 3 });
  await until(async () => (await listFailed()).length === 1);
  assert.equal(attempts.length, 3);

  const [failed] = await listFailed();
  assert.equal(failed!.channel, `${namespace}.test.sent`);
  assert.equal(failed!.service, "receiver");
  assert.equal(failed!.error, "Connection refused");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(failed!.data)), { id: 3 });

  handle = () => {};
  await replayFailedMessage(nats, namespace, failed!);
  await until(() => attempts.length === 4);
  assert.equal(attempts[3]!.id, 3);
  assert.deepEqual(await listFailed(), []);
});

test("a message stays in its channel if it can't be moved to the failed ones", { timeout: 10_000 }, async () => {
  const adapter = new PatientNatsAdapter({}, [100]);
  adapter.logger = broker.logger;
  adapter.publish = () => Promise.reject(new Error("NATS is full"));
  const answers: string[] = [];
  const message = { seq: 1, nak: (delay: number) => answers.push(`retry in ${delay}`) } as unknown as JsMsg;
  await adapter.moveToDeadLetter(
    { name: "test.sent", group: "receiver", deadLettering: { enabled: true, queueName: "FAILED_MESSAGES" } },
    message,
    null,
  );
  assert.deepEqual(answers, ["retry in 30000"]);
});
