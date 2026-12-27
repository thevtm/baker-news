import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { asc, sql } from "drizzle-orm";
import type { ServiceBroker, ServiceSchema } from "moleculer";

import { createChannels, natsUrl } from "../moleculer.config.ts";
import { call } from "../services/actions.ts";
import PostsService from "../services/posts/posts.service.ts";
import { authors } from "../services/posts/schema.ts";
import { users, usersOutbox } from "../services/users/schema.ts";
import UsersService from "../services/users/users.service.ts";
import { startBrokerWith } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";
import { deleteStreams } from "./helpers/nats.ts";

// Runs the two services as separate nodes on real NATS, to stop one while the other works
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let namespace: string;
let running: ServiceBroker[];

before(async () => {
  database = await createTestDatabase();
});

after(() => database?.drop());

beforeEach(async () => {
  namespace = `test-${randomUUID()}`;
  running = [];
  for (const table of [users, usersOutbox, authors]) await database.db.delete(table);
});

afterEach(async () => {
  await Promise.all(running.map((broker) => broker.stop()));
  await deleteStreams(namespace);
});

async function start(service: ServiceSchema<any, any, any>) {
  const transporter = { type: "NATS", options: { url: natsUrl } } as const;
  const nodeID = `${service.name}-${randomUUID()}`; // a new one each time, as after a real restart
  const options = { namespace, nodeID, transporter, middlewares: [createChannels()] };
  const broker = await startBrokerWith(options, database.url, service);
  running.push(broker);
  return broker;
}

async function stop(broker: ServiceBroker) {
  running = running.filter((other) => other !== broker);
  await broker.stop();
}

const signIn = (broker: ServiceBroker, username: string) => call(broker, "users.signIn", { username });
const knownAuthors = () => database.db.select().from(authors).orderBy(asc(authors.id));
const waitingMessages = () => database.db.$count(usersOutbox);

/** Waits until a check passes. The test's own time limit stops it. */
async function until(check: () => Promise<boolean>) {
  while (!(await check())) await setTimeout(50);
}

test("the posts service learns the name of a new user", { timeout: 15_000 }, async () => {
  await start(PostsService);
  const alice = await signIn(await start(UsersService), "alice");
  await until(async () => (await knownAuthors()).length === 1);
  assert.deepEqual(await knownAuthors(), [alice]);
  await until(async () => (await waitingMessages()) === 0);
});

test("the posts service catches up after being down", { timeout: 15_000 }, async () => {
  const postsBroker = await start(PostsService);
  const usersBroker = await start(UsersService);
  await stop(postsBroker);

  const alice = await signIn(usersBroker, "alice");
  const bob = await signIn(usersBroker, "bob");
  // NATS has stored the messages, so the users service can stop too
  await until(async () => (await waitingMessages()) === 0);
  await stop(usersBroker);
  assert.deepEqual(await knownAuthors(), []);

  await start(PostsService);
  await until(async () => (await knownAuthors()).length === 2);
  assert.deepEqual(await knownAuthors(), [alice, bob]);
});

test("a message that can't be sent waits in the outbox", { timeout: 20_000 }, async () => {
  // NATS refuses messages for a channel until a service has listened to it once
  const usersBroker = await start(UsersService);
  const alice = await signIn(usersBroker, "alice");
  await setTimeout(1_500); // longer than the time between two checks of the outbox
  assert.equal(await waitingMessages(), 1);

  await start(PostsService);
  await until(async () => (await knownAuthors()).length === 1);
  assert.deepEqual(await knownAuthors(), [alice]);
});

test("a repeated message changes nothing", { timeout: 15_000 }, async () => {
  const failed: unknown[] = [];
  await start({ name: "failures", channels: { FAILED_MESSAGES: (payload: unknown) => void failed.push(payload) } });
  const broker = await start(PostsService);

  const alice = { id: 1, username: "alice" };
  const bob = { id: 2, username: "bob" };
  for (const user of [alice, alice, bob]) await broker.sendToChannel("users.created", user);
  await until(async () => (await knownAuthors()).length === 2);
  assert.deepEqual(await knownAuthors(), [alice, bob]);
  assert.deepEqual(failed, []);
});

test("the migration saves a message for each account that already exists", async () => {
  const [alice] = await database.db.insert(users).values({ username: "alice", role: "user" }).returning();
  const migration = await readFile("db/migrations/0003_author_names.sql", "utf8");
  await database.db.execute(sql.raw(migration.split("--> statement-breakpoint").at(-1)!));

  const [message] = await database.db.select().from(usersOutbox);
  assert.equal(message?.channel, "users.created");
  assert.deepEqual(message?.payload, { id: alice!.id, username: "alice" });
});
