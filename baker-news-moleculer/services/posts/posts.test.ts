import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { asc, desc, eq, sql } from "drizzle-orm";
import type { ServiceBroker } from "moleculer";

import { call, type EventContext, type Messages } from "#services/actions.ts";
import type { Vote } from "#services/vote.ts";
import { addPost, addPostWithVotes, startBroker } from "#test/helpers/broker.ts";
import { createTestDatabase } from "#test/helpers/database.ts";

import type { PostScore } from "./contract.ts";
import { updatePostList } from "./post-list.ts";
import PostsService from "./posts.service.ts";
import { authors, postList, posts, postsOutbox, postVotes } from "./schema.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;
/** The scores that the posts service sent in events. */
let sentScores: PostScore[];

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, PostsService, {
    name: "listener",
    events: {
      "posts.scoreChanged": (ctx: EventContext<"posts.scoreChanged">) => void sentScores.push(ctx.params),
    },
  });
  const names = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, username: `user-${i + 1}` }));
  await database.db.insert(authors).values(names);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

beforeEach(async () => {
  sentScores = [];
  for (const table of [postVotes, posts, postList, postsOutbox]) await database.db.delete(table);
});

const as = (userId: number) => ({ meta: { user: { id: userId } } });
/** Lists posts after every message has arrived. There is no NATS here, so this passes the messages on. */
async function list(page?: number, userId?: number) {
  const messages = await database.db.select().from(postsOutbox).orderBy(asc(postsOutbox.id));
  for (const { id, payload } of messages) {
    await updatePostList(database.db, [payload as Messages["posts.changed"]]);
    await database.db.delete(postsOutbox).where(eq(postsOutbox.id, id));
  }
  return call(broker, "posts.list", { page }, userId ? as(userId) : {});
}
const vote = (id: number, type: Vote, userId = 1) => call(broker, "posts.vote", { id, vote: type }, as(userId));
const create = (title: string, url = "https://example.com", userId = 1) =>
  call(broker, "posts.create", { title, url }, as(userId));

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
    const order = [desc(postList.score), desc(postList.createdAt), desc(postList.postId)];
    const query = tx
      .select()
      .from(postList)
      .orderBy(...order);
    return JSON.stringify((await tx.execute(sql`explain ${query.limit(31)}`)).rows);
  });
  assert.match(plan, /post_list_top_idx/);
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

test("lists a post without the author's name until the name arrives", async () => {
  await addPost(database.db, { authorId: 9 });
  assert.deepEqual((await list()).posts[0]?.author, { id: 9, username: null });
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

test("returns one post, as it is in the list", async () => {
  const id = await addPost(database.db, { authorId: 7, commentCount: 3 });
  await addPost(database.db);
  await vote(id, "up", 2);

  const post = await call(broker, "posts.get", { id }, as(2));
  assert.deepEqual([post.id, post.vote, post.commentCount], [id, "up", 3]);
  assert.deepEqual(post, (await list(1, 2)).posts[0]);
  assert.equal((await call(broker, "posts.get", { id })).vote, "none");
  await assert.rejects(call(broker, "posts.get", { id: 2 ** 31 - 1 }), { code: 404, type: "POST_NOT_FOUND" });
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
  const id = await addPostWithVotes(database.db, { score: 10 });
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
  const id = await addPostWithVotes(database.db, { score: 3 });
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

test("refuses a vote on a post whose score was already wrong", async () => {
  const id = await addPostWithVotes(database.db, { score: 2 });
  await database.db.update(posts).set({ score: 5 });
  await assert.rejects(vote(id, "up"), { message: /The score of post \d+ is 5, but its votes add up to 2/ });
  assert.equal(await database.db.$count(postVotes), 2);
});

test("undoes a vote that makes the score wrong", async () => {
  const id = await addPostWithVotes(database.db, { score: 2 });
  // Stands for a mistake in the code: the database counts each vote twice
  await database.db.execute(sql`
    create function count_twice() returns trigger language plpgsql as $$
    begin new.score := new.score + new.score - old.score; return new; end $$`);
  await database.db.execute(sql`
    create trigger count_twice before update on ${posts} for each row execute function count_twice()`);
  try {
    await assert.rejects(vote(id, "up"), { message: /The score of post \d+ is 4, but its votes add up to 3/ });
  } finally {
    await database.db.execute(sql`drop function count_twice cascade`);
  }

  const [post] = await database.db.select().from(posts);
  assert.deepEqual([post?.score, post?.version], [2, 0]);
  assert.equal(await database.db.$count(postVotes), 2);
  assert.equal(await database.db.$count(postsOutbox), 0);
  assert.deepEqual(sentScores, []);
});

test("doesn't save a new post that breaks a rule", async () => {
  // Stands for a mistake in the code: a new post starts with a score, but without votes
  await database.db.execute(sql`alter table ${posts} alter column score set default 1`);
  try {
    await assert.rejects(create("A post"), { message: /The score of post \d+ is 1, but its votes add up to 0/ });
  } finally {
    await database.db.execute(sql`alter table ${posts} alter column score set default 0`);
  }
  assert.equal(await database.db.$count(posts), 0);
  assert.equal(await database.db.$count(postsOutbox), 0);
});

test("voting needs a signed-in user", async () => {
  const id = await addPost(database.db);
  await assert.rejects(call(broker, "posts.vote", { id, vote: "up" }), { code: 401, type: "NOT_SIGNED_IN" });
  assert.equal((await list()).posts[0]?.score, 0);
});

test("voting on a missing post fails", async () => {
  await assert.rejects(vote(2 ** 31 - 1, "up"), { code: 404, type: "POST_NOT_FOUND" });
});

test("creates a post by the signed-in user", async () => {
  const before = Date.now();
  const { id } = await create("  Ação: what's new? ", " https://example.com/a?b=c#d ", 7);

  const { posts } = await list();
  assert.equal(posts.length, 1);
  const { createdAt, ...post } = posts[0]!;
  assert.deepEqual(post, {
    id,
    title: "Ação: what's new?",
    url: "https://example.com/a?b=c#d",
    author: { id: 7, username: "user-7" },
    score: 0,
    scoreVersion: 0,
    vote: "none",
    commentCount: 0,
  });
  assert.ok(Math.abs(Date.parse(createdAt) - before) < 60_000, createdAt);
});

test("saves links the way the URL parser writes them", async () => {
  const links = [
    ["HTTPS://Example.com", "https://example.com/"],
    ["https:example.com", "https://example.com/"], // a browser would read this as a path on our own site
    ["https://example.com/a b\u0000c", "https://example.com/a%20b%00c"],
    ["https://example.com/caf\u00e9", "https://example.com/caf%C3%A9"],
  ] as const;
  for (const [link, saved] of links) {
    const { id } = await create("A post", link);
    const post = (await list()).posts.find((post) => post.id === id);
    assert.equal(post?.url, saved);
  }
});

test("ignores an author sent as input", async () => {
  const params = { title: "A post", url: "https://example.com", authorId: 8, score: 100 };
  await broker.call("posts.create", params, as(7));
  const [post] = (await list()).posts;
  assert.deepEqual([post?.author.id, post?.score], [7, 0]);
});

test("two posts can have the same title and link", async () => {
  const first = await create("Same title");
  const second = await create("Same title");
  assert.notEqual(first.id, second.id);
  assert.equal((await list()).posts.length, 2);
});

test("creating a post needs a signed-in user", async () => {
  const params = { title: "A post", url: "https://example.com" };
  await assert.rejects(call(broker, "posts.create", params), { code: 401, type: "NOT_SIGNED_IN" });
  assert.equal((await list()).posts.length, 0);
});

test("checks the title and link of a new post", async () => {
  const longestUrl = "https://example.com/".padEnd(2048, "a");
  await create("a".repeat(5));
  await create("a".repeat(255), longestUrl);
  await create("A\tpost", "HTTP://localhost:3000");

  const invalidPosts = [
    { title: "a".repeat(4) },
    { title: "  aaaa  " },
    { title: "a".repeat(256) },
    { title: "bread\u0000" },
    { title: "bread\u001b and butter" },
    { title: 12345 },
    { title: undefined },
    { url: `${longestUrl}a` },
    { url: "" },
    { url: "example.com" },
    { url: "https://" },
    { url: "https://exa mple.com" },
    { url: `https://example.com/${"é".repeat(1000)}` }, // too long once encoded
    { url: "https://example.com:port" },
    { url: "ftp://example.com" },
    { url: "javascript:alert(1)//https://example.com" },
    { url: " java\nscript:alert(1)" },
    { url: "data:text/html,hello" },
    { url: 1 },
    { url: undefined },
  ];
  for (const invalid of invalidPosts) {
    const params = { title: "A post", url: "https://example.com", ...invalid };
    await assert.rejects(broker.call("posts.create", params, as(1)), { code: 422 }, JSON.stringify(invalid));
  }
  assert.equal((await list()).posts.length, 3);
});

test("rejects invalid input", async () => {
  for (const page of [0, -1, 1.5, 1_000_001, "1"]) {
    await assert.rejects(broker.call("posts.list", { page }), { code: 422 }, `page ${page}`);
  }

  for (const id of [0, 1.5, 2 ** 31, "1", undefined]) {
    await assert.rejects(broker.call("posts.get", { id }), { code: 422 }, `id ${id}`);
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
