import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { authors, postsHandledMessages } from "../services/posts/schema.ts";
import { createTestDatabase } from "../test/helpers/database.ts";
import { handleOnce } from "./handled-messages.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;

before(async () => {
  database = await createTestDatabase();
});

after(() => database?.drop());

beforeEach(async () => {
  await database.db.delete(postsHandledMessages);
  await database.db.delete(authors);
});

/** Handles a message by saving an author, whose ID can't be used twice. */
const handle = (messageId: number, authorId: number, error?: Error) =>
  handleOnce(database.db, postsHandledMessages, "comments.created", messageId, async (tx) => {
    await tx.insert(authors).values({ id: authorId, username: "alice" });
    if (error) throw error;
  });

test("handles each message once, also when it arrives twice at the same time", async () => {
  await Promise.all([1, 2, 3, 4].map((authorId) => handle(1, authorId)));
  assert.equal(await database.db.$count(authors), 1);
  await handle(2, 5);
  assert.equal(await database.db.$count(authors), 2);
});

test("a message whose handler failed is handled again, and leaves no changes behind", async () => {
  const error = new Error("Fails once");
  await assert.rejects(handle(1, 1, error), error);
  assert.equal(await database.db.$count(authors), 0);

  await handle(1, 2);
  assert.deepEqual(await database.db.select().from(authors), [{ id: 2, username: "alice" }]);
});
