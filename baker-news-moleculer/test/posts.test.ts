import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { desc, sql } from "drizzle-orm";
import type { ServiceBroker } from "moleculer";

import { call, type EventContext, type PostScore, type Vote } from "../services/actions.ts";
import PostsService from "../services/posts/posts.service.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { addPost, FakeUsersService, startBroker } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;
/** The scores that the posts service sent in events. */
let sentScores: PostScore[];

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, PostsService, FakeUsersService, {
    name: "listener",
    events: {
      "posts.scoreChanged": (ctx: EventContext<"posts.scoreChanged">) => void sentScores.push(ctx.params),
    },
  });
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

beforeEach(async () => {
  sentScores = [];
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

test("lists the highest ID first when the score and time are equal", async () => {
  const createdAt = new Date("2026-01-01");
  const ids: number[] = [];
  for (let i = 0; i < 3; i++) ids.push(await addPost(database.db, { createdAt }));

  const { posts } = await list();
  assert.deepEqual(
    posts.map((post) => post.id),
    ids.toReversed(),
  );
});

test("the index matches the order of the list", async () => {
  // PostgreSQL ignores an index with another order, even if only the place of nulls differs, and sorts every post
  const plan = await database.db.transaction(async (tx) => {
    // The test table is so small that PostgreSQL would read all of it otherwise
    await tx.execute(sql`set local enable_seqscan = off`);
    const order = [desc(posts.score), desc(posts.createdAt), desc(posts.id)];
    const query = tx
      .select()
      .from(posts)
      .orderBy(...order);
    return JSON.stringify((await tx.execute(sql`explain ${query.limit(31)}`)).rows);
  });
  assert.match(plan, /posts_top_idx/);
  assert.doesNotMatch(plan, /Sort/);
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
  // The version goes up only when the score changes
  const steps: [Vote, number, number][] = [
    ["none", 0, 0],
    ["up", 1, 1],
    ["up", 1, 1],
    ["down", -1, 2],
    ["down", -1, 2],
    ["none", 0, 3],
    ["down", -1, 4],
    ["up", 1, 5],
    ["none", 0, 6],
  ];

  for (const [type, score, scoreVersion] of steps) {
    assert.deepEqual(await vote(id, type), { id, score, scoreVersion, vote: type });
    const [post] = (await list(1, 1)).posts;
    assert.deepEqual([post?.score, post?.vote], [score, type]);
  }
});

test("sends the full score to other services when it changes", async () => {
  const id = await addPost(database.db, { score: 10 });
  await vote(id, "up");
  await vote(id, "up"); // changes nothing
  await vote(id, "down");
  await assert.rejects(vote(2 ** 31 - 1, "up"));

  assert.deepEqual(sentScores, [
    { id, score: 11, scoreVersion: 1 },
    { id, score: 9, scoreVersion: 2 },
  ]);
});

test("returns the current scores of the requested posts", async () => {
  const id = await addPost(database.db, { score: 3 });
  await addPost(database.db);
  await vote(id, "up");

  const missingId = 2 ** 31 - 1;
  assert.deepEqual(await call(broker, "posts.getScores", { ids: [id, missingId] }), [
    { id, score: 4, scoreVersion: 1 },
  ]);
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
  // Each change has its own version, and the last one has the final score
  const last = sentScores.toSorted((a, b) => a.scoreVersion - b.scoreVersion).at(-1);
  assert.equal(new Set(sentScores.map((score) => score.scoreVersion)).size, 20);
  assert.deepEqual(last, { id, score: 20, scoreVersion: 20 });
});

test("voting needs a signed-in user", async () => {
  const id = await addPost(database.db);
  await assert.rejects(call(broker, "posts.vote", { id, vote: "up" }), { code: 401, type: "NOT_SIGNED_IN" });
  assert.equal((await list()).posts[0]?.score, 0);
});

test("voting on a missing post fails", async () => {
  await assert.rejects(vote(2 ** 31 - 1, "up"), { code: 404, type: "POST_NOT_FOUND" });
});

test("rejects invalid input", async () => {
  for (const page of [0, -1, 1.5, 1_000_001, "1"]) {
    await assert.rejects(broker.call("posts.list", { page }), { code: 422 }, `page ${page}`);
  }

  for (const ids of [[], [0], [1.5], ["1"], [null], Array(31).fill(1), undefined]) {
    await assert.rejects(broker.call("posts.getScores", { ids }), { code: 422 }, `ids ${JSON.stringify(ids)}`);
  }

  const id = await addPost(database.db);
  const votes = [{ id: 0 }, { id: 1.5 }, { id: 2 ** 31 }, { id: "1" }, { vote: "sideways" }, { vote: undefined }];
  for (const invalid of votes) {
    const params = { id, vote: "up", ...invalid };
    await assert.rejects(broker.call("posts.vote", params, as(1)), { code: 422 }, JSON.stringify(invalid));
  }
});
