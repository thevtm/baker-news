import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import type { ServiceBroker } from "moleculer";

import { call, type Vote } from "../services/actions.ts";
import PostsService from "../services/posts/posts.service.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { addPost, FakeUsersService, startBroker } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, PostsService, FakeUsersService);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

beforeEach(async () => {
  await database.db.delete(postVotes);
  await database.db.delete(posts);
});

const as = (userId: number) => ({ meta: { user: { id: userId } } });
const list = (page?: number, userId?: number) => call(broker, "posts.list", { page }, userId ? as(userId) : {});
const vote = (id: number, type: Vote, userId = 1) => call(broker, "posts.vote", { id, vote: type }, as(userId));

test("lists the highest score first, then the newest", async () => {
  const older = await addPost(database.db, { score: 1, createdAt: new Date("2026-01-01") });
  const top = await addPost(database.db, { score: 2, createdAt: new Date("2025-01-01") });
  const newer = await addPost(database.db, { score: 1, createdAt: new Date("2026-01-02") });
  const last = await addPost(database.db, { score: -1 });

  const { posts } = await list();
  assert.deepEqual(
    posts.map((post) => post.id),
    [top, newer, older, last],
  );
});

test("shows the author of each post", async () => {
  await addPost(database.db, { authorId: 7, score: 1 });
  await addPost(database.db, { authorId: 8 });

  const { posts } = await list();
  assert.deepEqual(
    posts.map((post) => post.author),
    [
      { id: 7, username: "user-7" },
      { id: 8, username: "user-8" },
    ],
  );
});

test("splits the list into pages of 30", async () => {
  for (let i = 0; i < 31; i++) await addPost(database.db);

  const first = await list();
  const second = await list(2);
  assert.deepEqual([first.posts.length, first.page, first.hasMore], [30, 1, true]);
  assert.deepEqual([second.posts.length, second.page, second.hasMore], [1, 2, false]);
  assert.equal(new Set([...first.posts, ...second.posts].map((post) => post.id)).size, 31);
});

test("a full last page has no next page", async () => {
  for (let i = 0; i < 30; i++) await addPost(database.db);
  assert.equal((await list()).hasMore, false);
});

test("an empty list works", async () => {
  assert.deepEqual(await list(), { posts: [], page: 1, hasMore: false });
});

test("shows only your own vote", async () => {
  const id = await addPost(database.db);
  await vote(id, "up", 1);
  await vote(id, "down", 2);

  const voteSeenBy = async (userId?: number) => (await list(1, userId)).posts.map((post) => post.vote);
  assert.deepEqual(await voteSeenBy(1), ["up"]);
  assert.deepEqual(await voteSeenBy(2), ["down"]);
  assert.deepEqual(await voteSeenBy(3), ["none"]);
  assert.deepEqual(await voteSeenBy(), ["none"]);
});

test("every change of vote updates the score", async () => {
  const id = await addPost(database.db);
  const steps: [Vote, number][] = [
    ["none", 0],
    ["up", 1],
    ["up", 1],
    ["down", -1],
    ["down", -1],
    ["none", 0],
    ["down", -1],
    ["up", 1],
    ["none", 0],
  ];

  for (const [type, score] of steps) {
    assert.deepEqual(await vote(id, type), { id, score, vote: type });
    const [post] = (await list(1, 1)).posts;
    assert.deepEqual([post?.score, post?.vote], [score, type]);
  }
});

test("a vote changes only its own post", async () => {
  const id = await addPost(database.db);
  const other = await addPost(database.db);
  await vote(id, "up");
  await vote(other, "up");
  await vote(id, "none");

  const { posts } = await list(1, 1);
  assert.deepEqual(
    posts.map((post) => [post.id, post.score, post.vote]),
    [
      [other, 1, "up"],
      [id, 0, "none"],
    ],
  );
});

test("votes sent at the same time are all counted once", async () => {
  const id = await addPost(database.db);
  const voters = Array.from({ length: 20 }, (_, i) => i + 1);
  // Each user sends the same vote twice
  await Promise.all([...voters, ...voters].map((userId) => vote(id, "up", userId)));
  assert.equal((await list()).posts[0]?.score, 20);
});

test("voting needs a signed-in user", async () => {
  const id = await addPost(database.db);
  await assert.rejects(call(broker, "posts.vote", { id, vote: "up" }), { code: 401, type: "NOT_SIGNED_IN" });
  assert.equal((await list()).posts[0]?.score, 0);
});

test("voting on a missing post fails", async () => {
  await assert.rejects(vote(2 ** 31 - 1, "up"), { code: 404, type: "POST_NOT_FOUND" });
});
