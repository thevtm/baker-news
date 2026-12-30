import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { eq } from "drizzle-orm";
import { ServiceBroker, type ServiceSchema } from "moleculer";

import { call, type Messages } from "../services/actions.ts";
import PostsWorkerService from "../services/posts/posts--worker.service.ts";
import PostsService from "../services/posts/posts.service.ts";
import { postsOutbox } from "../services/posts/schema.ts";
import { usersOutbox } from "../services/users/schema.ts";
import UsersWorkerService from "../services/users/users--worker.service.ts";
import UsersService from "../services/users/users.service.ts";
import { createTestDatabase } from "../test/helpers/database.ts";
import { type Outbox, saveMessages } from "./outbox.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;

before(async () => {
  database = await createTestDatabase();
});

after(() => database?.drop());

test("two processes of a service send each message once, oldest first", { timeout: 10_000 }, async () => {
  const users = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, username: `user-${i + 1}` }));
  await database.db.insert(usersOutbox).values(users.map((payload) => ({ channel: "users.created", payload })));
  // An update moves a row to the end of the table, so a query that doesn't sort returns this one last
  await database.db.update(usersOutbox).set({ channel: "users.created" }).where(eq(usersOutbox.id, 1));

  const sent: unknown[] = [];
  let sending = 0;
  let mostAtOnce = 0;
  const brokers = ["a", "b"].map((nodeID) => {
    const broker = new ServiceBroker({ nodeID, logger: false });
    // Replaces NATS. The wait gives the other process time to read the same message
    broker.sendToChannel = async (_channel: string, payload: unknown) => {
      mostAtOnce = Math.max(mostAtOnce, ++sending);
      await setTimeout(20);
      sent.push(payload);
      sending--;
    };
    broker.createService({
      ...UsersWorkerService,
      settings: { ...UsersWorkerService.settings, databaseUrl: database.url },
    });
    return broker;
  });
  try {
    await Promise.all(brokers.map((broker) => broker.start()));
    while ((await database.db.$count(usersOutbox)) > 0) await setTimeout(20);
  } finally {
    await Promise.all(brokers.map((broker) => broker.stop()));
  }
  assert.deepEqual(sent, users);
  assert.equal(mostAtOnce, 1); // messages that are sent at the same time could arrive in any order
});

/** Starts services that send their messages nowhere. */
async function startWithoutNats(...services: ServiceSchema<any, any, any>[]) {
  const broker = new ServiceBroker({ logger: false });
  broker.sendToChannel = async () => {};
  for (const service of services) {
    broker.createService({ ...service, settings: { ...service.settings, databaseUrl: database.url } });
  }
  await broker.start();
  return broker;
}

/** Saves messages one after the other, and checks that each is sent before the next regular look at the outbox. */
async function assertSentAtOnce(outbox: typeof usersOutbox, save: (i: number) => Promise<unknown>) {
  const start = Date.now();
  for (let i = 1; i <= 5; i++) {
    await save(i);
    while ((await database.db.$count(outbox)) > 0) await setTimeout(5);
  }
  assert.ok(Date.now() - start < 2_500, "This takes about 5 seconds if each message waits for the next look");
}

test("a service sends a new message without waiting for the next look at the outbox", { timeout: 10_000 }, async () => {
  // Has both sides of the outbox, because it also saves messages itself
  const broker = await startWithoutNats(PostsWorkerService);
  const { outbox } = broker.getLocalService("posts--worker") as unknown as { outbox: Outbox };
  try {
    const payload = { id: 1, version: 0 } as Messages["posts.changed"];
    await assertSentAtOnce(postsOutbox, () =>
      outbox.transaction((tx) => saveMessages(tx, postsOutbox, "posts.changed", [payload])),
    );
  } finally {
    await broker.stop();
  }
});

test("a worker sends a new message without waiting for the next look at the outbox", { timeout: 10_000 }, async () => {
  const broker = await startWithoutNats(UsersService, UsersWorkerService);
  try {
    await assertSentAtOnce(usersOutbox, (i) => call(broker, "users.signIn", { username: `alice-${i}` }));
  } finally {
    await broker.stop();
  }
});

test("the posts worker sends the messages of the posts service without waiting", { timeout: 10_000 }, async () => {
  const broker = await startWithoutNats(PostsService, PostsWorkerService);
  try {
    const post = { title: "Fresh bread", url: "https://example.com" };
    await assertSentAtOnce(postsOutbox, () => call(broker, "posts.create", post, { meta: { user: { id: 1 } } }));
  } finally {
    await broker.stop();
  }
});

test("saving works when the worker can't be woken, and the worker finds the message", { timeout: 10_000 }, async () => {
  const broker = await startWithoutNats(UsersService, UsersWorkerService);
  broker.broadcast = () => Promise.reject(new Error("No connection"));
  try {
    const bob = await call(broker, "users.signIn", { username: "bob" });
    assert.equal(bob.username, "bob");
    while ((await database.db.$count(usersOutbox)) > 0) await setTimeout(20);
  } finally {
    await broker.stop();
  }
});
