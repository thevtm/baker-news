import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { eq, sql } from "drizzle-orm";
import type { ServiceBroker } from "moleculer";

import { call } from "#services/actions.ts";
import { startBroker } from "#test/helpers/broker.ts";
import { createTestDatabase } from "#test/helpers/database.ts";

import type { User } from "./contract.ts";
import { users, usersOutbox } from "./schema.ts";
import UsersService from "./users.service.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, UsersService);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

const signIn = (username: string) => call(broker, "users.signIn", { username });

/** Waits until a query in the test database is blocked by another transaction. */
async function waitForLock() {
  const blocked = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
  const deadline = Date.now() + 5_000;
  while ((await database.db.execute(blocked)).rows.length === 0) {
    if (Date.now() > deadline) throw new Error("No query is blocked");
    await setTimeout(10);
  }
}

test("signing in creates the account once, whatever the letter case", async () => {
  const alice = await signIn(" Alice ");
  assert.equal(alice.username, "Alice");
  assert.deepEqual(await signIn("alice"), alice);
  assert.notEqual((await signIn("bob")).id, alice.id);
});

test("signing in twice at the same time creates one account", async () => {
  const found = await Promise.all(Array.from({ length: 10 }, () => signIn("carol")));
  assert.equal(new Set(found.map((user) => user.id)).size, 1);
});

test("signing in finds an account that another request is creating", async () => {
  let signingIn: Promise<User> | undefined;
  const id = await database.db.transaction(async (tx) => {
    const [user] = await tx.insert(users).values({ username: "erin", role: "user" }).returning();
    // Doesn't see the new account yet, so it tries to create it too, and waits for this transaction
    signingIn = signIn("erin");
    await waitForLock();
    return user!.id;
  });
  assert.deepEqual(await signingIn, { id, username: "erin" });
});

test("saves one message for each new account", async () => {
  await database.db.delete(usersOutbox);
  const grace = await signIn("grace");
  await signIn("Grace");
  // The worker, which sends the messages, doesn't run here, so the message stays in the outbox
  const messages = await database.db.select().from(usersOutbox);
  assert.deepEqual(
    messages.map(({ channel, payload }) => ({ channel, payload })),
    [{ channel: "users.created", payload: grace }],
  );
});

test("does not create an account if its message can't be saved", async () => {
  await database.db.execute(sql`alter table ${usersOutbox} rename to hidden`);
  try {
    await assert.rejects(signIn("heidi"));
  } finally {
    await database.db.execute(sql`alter table users.hidden rename to outbox`);
  }
  assert.deepEqual(await database.db.select().from(users).where(eq(users.username, "heidi")), []);
});

test("sends no message about an account that could not be saved", async () => {
  await database.db.delete(usersOutbox);
  const undo = await database.failCommits(users);
  try {
    await assert.rejects(signIn("ivan"));
  } finally {
    await undo();
  }
  assert.deepEqual(await database.db.select().from(users).where(eq(users.username, "ivan")), []);
  assert.equal(await database.db.$count(usersOutbox), 0);
});

test("new accounts are normal users, and their role stays private", async () => {
  const frank = await signIn("frank");
  const [row] = await database.db.select({ role: users.role }).from(users).where(eq(users.id, frank.id));
  assert.equal(row?.role, "user");

  assert.deepEqual(Object.keys(frank).toSorted(), ["id", "username"]);
  const [found] = await call(broker, "users.getMany", { ids: [frank.id] });
  assert.deepEqual(Object.keys(found!).toSorted(), ["id", "username"]);
});

test("rejects invalid usernames", async () => {
  for (const username of ["ab", "a".repeat(33), "with space", "semi;colon", "   "]) {
    await assert.rejects(signIn(username), { code: 422 }, username);
  }
});

test("getMany finds users by ID", async () => {
  const dave = await signIn("dave");
  assert.deepEqual(await call(broker, "users.getMany", { ids: [dave.id, 999_999] }), [dave]);
  assert.deepEqual(await call(broker, "users.getMany", { ids: [] }), []);
});

test("getMany rejects invalid IDs", async () => {
  for (const ids of [undefined, 1, ["1"], [0], [1.5], [2 ** 31], [null], Array(1_001).fill(1)]) {
    await assert.rejects(broker.call("users.getMany", { ids }), { code: 422 }, JSON.stringify(ids));
  }
});
