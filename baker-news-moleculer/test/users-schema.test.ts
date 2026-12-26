import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { users } from "../services/users/schema.ts";
import { createTestDatabase } from "./helpers/database.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;

before(async () => {
  database = await createTestDatabase();
});

after(() => database?.drop());

test("usernames are unique whatever their letter case", async () => {
  const [user] = await database.db.insert(users).values({ username: "Alice", role: "user" }).returning();
  assert.equal(user?.username, "Alice");

  await assert.rejects(database.db.insert(users).values({ username: "alice", role: "user" }), (error: Error) => {
    assert.equal((error.cause as { constraint?: string }).constraint, "users_username_idx");
    return true;
  });
});
