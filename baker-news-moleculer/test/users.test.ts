import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import type { ServiceBroker } from "moleculer";

import { call } from "../services/actions.ts";
import UsersService from "../services/users/users.service.ts";
import { startBroker } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";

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
