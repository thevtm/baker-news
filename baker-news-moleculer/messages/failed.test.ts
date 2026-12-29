import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { ServiceBroker } from "moleculer";
import { connect, type NatsConnection } from "nats";

import config, { createChannels, natsUrl } from "../moleculer.config.ts";
import { deleteStreams } from "../test/helpers/nats.ts";
import { type FailedMessage, listFailedMessages } from "./failed.ts";

// Runs the command as `mise run messages:failed` and `mise run messages:replay` do, with real NATS.
// The new namespace keeps it away from the messages of the running app.
const namespace = `test-${randomUUID()}`;
const middlewares = [createChannels([])]; // no retries, so that a message fails at once
const broker = new ServiceBroker({ ...config, namespace, middlewares, logger: false });

type TestMessage = { name: string };

let nats: NatsConnection;
let isBroken: boolean;
let handled: string[];

before(async () => {
  broker.createService({
    name: "receiver",
    channels: {
      "test.sent"({ name }: TestMessage) {
        if (isBroken) throw new Error("Out of \x1b[31mflour");
        handled.push(name);
      },
    },
  });
  await broker.start();
  nats = await connect({ servers: natsUrl });
});

beforeEach(async () => {
  const stream = await findStream();
  if (stream) await (await nats.jetstreamManager()).streams.purge(stream);
  handled = [];
});

after(async () => {
  await nats?.close();
  await broker.stop();
  await deleteStreams(namespace);
});

async function findStream() {
  const { streams } = await nats.jetstreamManager();
  return streams
    .names(`${namespace}.FAILED_MESSAGES`)
    .next()
    .then(([name]) => name);
}

const listFailed = () => listFailedMessages(nats, namespace);
const nameOf = ({ data }: FailedMessage) => (JSON.parse(new TextDecoder().decode(data)) as TestMessage).name;

/** Waits until a check passes. The time limit of a test would not stop the loop, so it has its own. */
async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Waited more than 5 seconds");
    await setTimeout(20);
  }
}

/** Counts every message that was ever sent to the service, also those that it has not received yet. */
async function countSent() {
  const { streams } = await nats.jetstreamManager();
  const [name] = await streams.names(`${namespace}.test.sent`).next();
  return (await streams.info(name!)).state.last_seq;
}

/** Sends messages that fail, and returns their IDs. From then on, the service works again. */
async function fail(...names: string[]) {
  isBroken = true;
  for (const name of names) await broker.sendToChannel("test.sent", { name });
  await until(async () => (await listFailed()).length === names.length);
  isBroken = false;
  const failed = await listFailed();
  return names.map((name) => failed.find((message) => nameOf(message) === name)!.id);
}

/** Runs the command, and returns what it printed and its exit code. */
function run(...args: (string | number)[]) {
  const file = fileURLToPath(new URL("failed.ts", import.meta.url));
  const env = { ...process.env, NAMESPACE: namespace };
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      [file, ...args.map(String)],
      { env, timeout: 10_000 },
      (_, stdout, stderr) => resolve({ code: child.exitCode ?? -1, stdout, stderr }),
    );
  });
}

test("says so when there are no failed messages", { timeout: 15_000 }, async () => {
  const { code, stdout } = await run("list");
  assert.equal(stdout, "No failed messages\n");
  assert.equal(code, 0);
});

test("lists the failed messages, without color codes", { timeout: 15_000 }, async () => {
  const [bread, cake] = await fail("bread", "cake");
  const { code, stdout } = await run("list");
  assert.ok(stdout.includes(`${bread}: ${namespace}.test.sent to receiver, failed at 20`), stdout);
  assert.ok(stdout.includes(`${cake}: ${namespace}.test.sent to receiver, failed at 20`), stdout);
  assert.ok(stdout.includes("Error: Out of flour\n"), stdout);
  assert.ok(stdout.includes('Message: {"name":"bread"}\n'), stdout);
  assert.ok(stdout.endsWith("2 failed message(s)\n"), stdout);
  assert.equal(code, 0);
  assert.equal((await listFailed()).length, 2);
});

test("replays only the messages with these IDs", { timeout: 15_000 }, async () => {
  const [bread, , pie] = await fail("bread", "cake", "pie");
  const { code, stdout } = await run("replay", bread!, pie!);
  assert.equal(stdout, "Replayed 2 message(s)\n");
  assert.equal(code, 0);
  await until(() => handled.length === 2);
  assert.deepEqual(handled.toSorted(), ["bread", "pie"]);
  assert.deepEqual((await listFailed()).map(nameOf), ["cake"]);
});

test("replays all messages", { timeout: 15_000 }, async () => {
  await fail("bread", "cake");
  const { code, stdout } = await run("replay", "--all");
  assert.equal(stdout, "Replayed 2 message(s)\n");
  assert.equal(code, 0);
  await until(() => handled.length === 2);
  assert.deepEqual(handled.toSorted(), ["bread", "cake"]);
  assert.deepEqual(await listFailed(), []);
});

test("replays nothing if one of the IDs doesn't exist", { timeout: 15_000 }, async () => {
  const [bread] = await fail("bread");
  const sent = await countSent();
  const { code, stderr } = await run("replay", bread!, 999);
  assert.equal(stderr, "No failed message with ID 999. Nothing was replayed.\n");
  assert.equal(code, 1);
  assert.deepEqual((await listFailed()).map(nameOf), ["bread"]);
  assert.equal(await countSent(), sent);
});

test("explains how to use it, and replays nothing, after a wrong command", { timeout: 15_000 }, async () => {
  const [bread] = await fail("bread");
  const wrong = [[], ["remove"], ["list", bread!], ["replay"], ["replay", bread!, "--all"], ["replay", "bread"]];
  const sent = await countSent();
  const results = await Promise.all(wrong.map((args) => run(...args)));
  for (const [i, { code, stderr }] of results.entries()) {
    assert.equal(stderr, "Use `list`, `replay <id>...` or `replay --all`\n", wrong[i]!.join(" "));
    assert.equal(code, 1);
  }
  assert.deepEqual((await listFailed()).map(nameOf), ["bread"]);
  assert.equal(await countSent(), sent);
});
