import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { asc } from "drizzle-orm";
import type { Context, ServiceBroker } from "moleculer";

import { handleOnce } from "#db/handled-messages.ts";
import { call } from "#services/actions.ts";
import CommentsService from "#services/comments/comments.service.ts";
import { comments } from "#services/comments/schema.ts";
import { addPost, startBroker } from "#test/helpers/broker.ts";
import { createTestDatabase } from "#test/helpers/database.ts";

import PostsWorkerService from "./posts--worker.service.ts";
import { commentCountProgress, posts, postsHandledMessages } from "./schema.ts";

// Without NATS, so messages arrive only when a test calls `receiveMessage`
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;
/** Runs just before the comments service returns IDs, to change something while a check is running. */
let beforeListIds: (ctx: Context<{ afterId: number }>) => Promise<void>;

const CommentsServiceWithHook = {
  ...CommentsService,
  hooks: { before: { listIds: (ctx: Context<{ afterId: number }>) => beforeListIds(ctx) } },
};

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, PostsWorkerService, CommentsServiceWithHook);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

beforeEach(async () => {
  beforeListIds = async () => {};
  for (const table of [comments, posts, postsHandledMessages, commentCountProgress]) await database.db.delete(table);
});

const check = (on = broker) => call(on, "posts--worker.correctCommentCounts", {});

/** Adds comments without sending messages, and returns their IDs. */
async function addComments(postId: number, count: number) {
  const rows = Array(count).fill({ postId, authorId: 1, content: "Tasty" });
  return (await database.db.insert(comments).values(rows).returning()).map(({ id }) => id);
}

/** Calls the handler of the posts worker, as when a message arrives. */
async function receiveMessage(id: number, postId: number) {
  type Channel = { handler: (payload: object) => Promise<void> };
  const { handler } = PostsWorkerService.channels!["comments.created"] as Channel;
  await handler.call(broker.getLocalService("posts--worker"), { id, postId });
}

const counts = async () => {
  const rows = await database.db.select({ count: posts.commentCount }).from(posts).orderBy(asc(posts.id));
  return rows.map(({ count }) => count);
};

test("corrects counts that are too low or too high, and leaves the others", async () => {
  const low = await addPost(database.db, { commentCount: 1 });
  const high = await addPost(database.db, { commentCount: 5 });
  const right = await addPost(database.db, { commentCount: 2 });
  await addPost(database.db, { commentCount: 3 }); // has no comments
  await addPost(database.db);
  for (const [postId, count] of [
    [low, 3],
    [high, 1],
    [right, 2],
  ] as const)
    await addComments(postId, count);

  assert.equal((await check()).corrected, 3);
  assert.deepEqual(await counts(), [3, 1, 2, 0, 0]);
  assert.equal((await check()).corrected, 0);
});

test("a message that arrives after the correction is not counted again", async () => {
  const postId = await addPost(database.db);
  const ids = await addComments(postId, 3);
  await receiveMessage(ids[0]!, postId);
  assert.equal((await check()).corrected, 1);

  for (const id of ids) await receiveMessage(id, postId);
  assert.deepEqual(await counts(), [3]);

  // A new comment still counts
  const [id] = await addComments(postId, 1);
  await receiveMessage(id!, postId);
  assert.deepEqual(await counts(), [4]);
});

test("leaves a post to the next check if a message is handled during this one", async () => {
  const postId = await addPost(database.db);
  const ids = await addComments(postId, 3);
  beforeListIds = async () => {
    beforeListIds = async () => {};
    await receiveMessage(ids[0]!, postId);
  };
  assert.equal((await check()).corrected, 0);
  assert.deepEqual(await counts(), [1]);
  // The other messages must not be recorded as handled, because they are not counted yet
  assert.equal(await database.db.$count(postsHandledMessages), 1);

  await receiveMessage(ids[1]!, postId);
  assert.equal((await check()).corrected, 1);
  assert.deepEqual(await counts(), [3]);
});

test("waits for a message that is being handled, without a deadlock", { timeout: 15_000 }, async () => {
  const postId = await addPost(database.db);
  const ids = await addComments(postId, 2);
  let checking: ReturnType<typeof check>;
  await handleOnce(database.db, postsHandledMessages, "comments.created", ids[1]!, async (tx) => {
    checking = check();
    await setTimeout(500); // the check now waits for this message
    await tx.update(posts).set({ commentCount: 1 });
  });
  assert.equal((await checking!).corrected, 0);
  assert.deepEqual(await counts(), [1]);
});

test("counts are right after messages and a check at the same time", { timeout: 30_000 }, async () => {
  const postId = await addPost(database.db);
  // One check for each round, so that no later check can repair a mistake before the count is compared
  for (let round = 1; round <= 100; round++) {
    const ids = await addComments(postId, 3);
    const receiveLater = async (id: number) => {
      await setTimeout(Math.random() * 10);
      await receiveMessage(id, postId);
    };
    await Promise.all([check(), ...ids.map(receiveLater)]);
    assert.deepEqual(await counts(), [3 * round]);
  }
});

test("checks 500 posts at a time, and starts again after the last one", async () => {
  const rows = Array(1_001).fill({ title: "A post", url: "https://example.com", authorId: 1, commentCount: 1 });
  await database.db.insert(posts).values(rows);

  assert.deepEqual(await check(), { checked: 500, corrected: 500 });
  // Another process, or the same one after a restart, goes on where this one stopped
  const other = await startBroker(database.url, PostsWorkerService, CommentsServiceWithHook);
  try {
    assert.deepEqual(await check(other), { checked: 500, corrected: 500 });
  } finally {
    await other.stop();
  }
  assert.deepEqual(await check(), { checked: 1, corrected: 1 });
  assert.deepEqual(await counts(), Array(1_001).fill(0));
  assert.deepEqual(await check(), { checked: 500, corrected: 0 });
});

test("starts again when the last post was also the last of a full check", async () => {
  await database.db.insert(posts).values(Array(500).fill({ title: "A post", url: "https://example.com", authorId: 1 }));
  assert.equal((await check()).checked, 500);
  assert.equal((await check()).checked, 0);
  assert.equal((await check()).checked, 500);
});

test("corrects a post with more comments than fit in one insert", async () => {
  const postId = await addPost(database.db);
  for (let i = 0; i < 2; i++) await addComments(postId, 5_001);
  assert.equal((await check()).corrected, 1);
  assert.deepEqual(await counts(), [10_002]);
  assert.equal(await database.db.$count(postsHandledMessages), 10_002);
});

test("only one check runs at a time", async () => {
  const postId = await addPost(database.db);
  await addComments(postId, 1);
  beforeListIds = () => assert.rejects(check(), { code: 409, type: "CHECK_RUNNING" });
  assert.equal((await check()).corrected, 1);
  assert.equal((await check()).corrected, 0);
});

test("stops at a post that can't be corrected, and goes on after it in the next check", async () => {
  for (let i = 0; i < 3; i++) await addComments(await addPost(database.db), 1);
  beforeListIds = () => {
    beforeListIds = async () => {};
    return Promise.reject(new Error("Failed on purpose"));
  };
  assert.deepEqual(await check(), { checked: 1, corrected: 0 });
  assert.deepEqual(await check(), { checked: 2, corrected: 2 });
  assert.deepEqual(await counts(), [0, 1, 1]);
  assert.deepEqual(await check(), { checked: 3, corrected: 1 });
});

test("stops reading comment IDs if the same page comes again", async () => {
  await addComments(await addPost(database.db), 2);
  let calls = 0;
  beforeListIds = async (ctx) => {
    if (++calls > 5) throw new Error("This would never end");
    ctx.params.afterId = 0;
  };
  assert.deepEqual(await check(), { checked: 1, corrected: 0 });
  assert.equal(calls, 2);
});

test("the worker can stop during a check while all connections are busy", { timeout: 10_000 }, async () => {
  for (let i = 0; i < 3; i++) await addComments(await addPost(database.db), 1);
  const other = await startBroker(database.url, PostsWorkerService, CommentsServiceWithHook);
  const { db } = other.getLocalService("posts--worker") as unknown as { db: typeof database.db };
  const queries: Promise<unknown>[] = [];
  beforeListIds = async () => {
    beforeListIds = async () => {};
    for (let i = 0; i < 30; i++) queries.push(db.$client.query("select pg_sleep(0.1)"));
  };
  const checking = check(other);
  // The first correction now waits for a connection, behind the queries
  while (db.$client.waitingCount < 22) await setTimeout(5);
  await other.stop();
  assert.deepEqual(await checking, { checked: 1, corrected: 1 });
  await Promise.all(queries);
});

test(
  "the worker checks by itself, and does the same posts again after a failed check",
  { timeout: 15_000 },
  async () => {
    await addComments(await addPost(database.db), 1);
    const settings = { ...PostsWorkerService.settings, countCheckInterval: 10 };
    const other = await startBroker(database.url, { ...PostsWorkerService, settings });
    try {
      await setTimeout(200); // the checks fail, because the comments service is not running
      assert.deepEqual(await counts(), [0]);
      assert.equal(await database.db.$count(commentCountProgress), 0);

      other.createService({ ...CommentsService, settings: { ...CommentsService.settings, databaseUrl: database.url } });
      while ((await counts())[0] !== 1) await setTimeout(20);
    } finally {
      await other.stop();
    }
  },
);
