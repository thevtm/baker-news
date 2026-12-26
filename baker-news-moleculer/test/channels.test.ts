import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { ServiceBroker } from "moleculer";
import { connect } from "nats";

import config, { natsUrl } from "../moleculer.config.ts";

// Uses real NATS, because the in-memory adapter doesn't retry messages or keep failed ones.
// A new namespace for each run keeps its messages apart from those of other runs and of the running app.
const broker = new ServiceBroker({ ...config, namespace: `test-${randomUUID()}`, logger: false });

type TestMessage = { id: number };

let flakyAttempts = 0;
const recovered = Promise.withResolvers<TestMessage>();

let brokenAttempts = 0;
const failed = Promise.withResolvers<{ payload: TestMessage; attempts: number }>();

before(async () => {
  broker.createService({
    name: "receiver",
    channels: {
      "test.flaky"(payload: TestMessage) {
        flakyAttempts++;
        if (flakyAttempts === 1) throw new Error("Fails once");
        recovered.resolve(payload);
      },
      "test.broken"() {
        brokenAttempts++;
        throw new Error("Always fails");
      },
      FAILED_MESSAGES(payload: TestMessage) {
        failed.resolve({ payload, attempts: brokenAttempts });
      },
    },
  });
  await broker.start();
});

after(async () => {
  await broker.stop();

  // Remove the streams of this run, or NATS would keep them
  const nats = await connect({ servers: natsUrl });
  const { streams } = await nats.jetstreamManager();
  for await (const name of streams.names()) {
    if (name.startsWith(broker.namespace)) await streams.delete(name);
  }
  await nats.close();
});

test("a message is retried when its handler fails", { timeout: 10_000 }, async () => {
  await broker.sendToChannel("test.flaky", { id: 1 });
  assert.deepEqual(await recovered.promise, { id: 1 });
  assert.equal(flakyAttempts, 2);
});

test("a message that keeps failing is moved to FAILED_MESSAGES", { timeout: 10_000 }, async () => {
  await broker.sendToChannel("test.broken", { id: 2 });
  assert.deepEqual(await failed.promise, { payload: { id: 2 }, attempts: 3 });
});
