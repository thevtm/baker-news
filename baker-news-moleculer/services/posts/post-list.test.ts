import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { asc, eq, sql } from "drizzle-orm";
import type { ServiceBroker } from "moleculer";

import { addPost, startBroker } from "../../test/helpers/broker.ts";
import { createTestDatabase } from "../../test/helpers/database.ts";
import { call, type Messages } from "../actions.ts";
import { addAuthor, updatePostList } from "./post-list.ts";
import PostsWorkerService from "./posts--worker.service.ts";
import PostsService from "./posts.service.ts";
import { authors, postList, posts, postsHandledMessages, postsOutbox, postVotes } from "./schema.ts";

type PostChange = Messages["posts.changed"];

// Without NATS, so the messages stay in the outbox
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, PostsService, PostsWorkerService);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

beforeEach(async () => {
  for (const table of [authors, postVotes, posts, postList, postsOutbox, postsHandledMessages]) {
    await database.db.delete(table);
  }
});

const alice = { id: 1, username: "alice" };
const as = (id: number) => ({ meta: { user: { id } } });
const create = () => call(broker, "posts.create", { title: "Fresh bread", url: "https://example.com" }, as(alice.id));
const rows = () => database.db.select().from(postList).orderBy(asc(postList.postId));
const change = (values: Partial<PostChange> = {}): PostChange => ({
  id: 1,
  title: "Fresh bread",
  url: "https://example.com/",
  authorId: alice.id,
  score: 0,
  scoreVersion: 0,
  commentCount: 0,
  version: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...values,
});

async function sentMessages() {
  const messages = await database.db.select().from(postsOutbox).orderBy(asc(postsOutbox.id));
  assert.ok(messages.every(({ channel }) => channel === "posts.changed"));
  return messages.map(({ payload }) => payload as PostChange);
}

/** Calls the handler of the posts worker, as when a message about a comment arrives. */
async function receiveComment(id: number, postId: number) {
  type Channel = { handler: (payload: object) => Promise<void> };
  const { handler } = PostsWorkerService.channels!["comments.created"] as Channel;
  await handler.call(broker.getLocalService("posts--worker"), { id, postId });
}

test("every change of a post saves a message with the whole post", async () => {
  const { id } = await create();
  await call(broker, "posts.vote", { id, vote: "up" }, as(2));
  await call(broker, "posts.vote", { id, vote: "up" }, as(2)); // changes nothing
  await receiveComment(1, id);
  await receiveComment(1, id); // a repeat, which changes nothing

  const messages = await sentMessages();
  const { createdAt } = await call(broker, "posts.get", { id });
  const post = change({ id, createdAt });
  assert.deepEqual(messages, [
    post,
    { ...post, score: 1, scoreVersion: 1, version: 1 },
    { ...post, score: 1, scoreVersion: 1, commentCount: 1, version: 2 },
  ]);
});

test("nothing is saved if the message can't be saved", async () => {
  const id = await addPost(database.db);
  const undo = await database.failCommits(postsOutbox);
  try {
    await assert.rejects(create());
    await assert.rejects(call(broker, "posts.vote", { id, vote: "up" }, as(2)));
    await assert.rejects(receiveComment(1, id));
  } finally {
    await undo();
  }
  const saved = await database.db.select().from(posts);
  assert.deepEqual(
    saved.map(({ id, score, commentCount }) => ({ id, score, commentCount })),
    [{ id, score: 0, commentCount: 0 }],
  );
});

test("the list ends with the newest version, in whatever order the messages arrive", async () => {
  const versions = [0, 1, 2].map((version) => change({ version, score: version * 10, commentCount: version }));
  const [first, second, third] = versions as [PostChange, PostChange, PostChange];
  for (const order of [
    [first, second, third],
    [third, second, first],
    [second, first, third, third, first],
  ]) {
    await database.db.delete(postList);
    for (const message of order) await updatePostList(database.db, [message]);
    const [row, ...others] = await rows();
    assert.deepEqual([row?.score, row?.commentCount, row?.version], [20, 2, 2]);
    assert.equal(others.length, 0);
  }
});

test("shows the author's name, whether it arrives before or after the post", async () => {
  await updatePostList(database.db, [change()]);
  assert.equal((await rows())[0]?.authorName, null);
  await addAuthor(database.db, alice);
  await updatePostList(database.db, [change({ id: 2 }), change({ id: 3, authorId: 2 })]);
  assert.deepEqual(
    (await rows()).map(({ authorName }) => authorName),
    ["alice", "alice", null],
  );
});

test("shows the author's name if it arrives at the same moment as the post", { timeout: 15_000 }, async () => {
  const { db } = database;
  // The post is in the list, but not saved yet, when the name arrives
  let adding: Promise<void>;
  await db.transaction(async (tx) => {
    await updatePostList(tx as unknown as typeof db, [change()]);
    adding = addAuthor(db, alice);
    await setTimeout(300);
  });
  await adding!;
  assert.equal((await rows())[0]?.authorName, "alice");

  // And the other way round
  await db.delete(postList);
  await db.delete(authors);
  let updating: Promise<void>;
  await db.transaction(async (tx) => {
    await addAuthor(tx as unknown as typeof db, alice);
    updating = updatePostList(db, [change()]);
    await setTimeout(300);
  });
  await updating!;
  assert.equal((await rows())[0]?.authorName, "alice");
});

test("waits until a new post is in the list, for up to a second", async () => {
  const { id } = await create();
  assert.deepEqual(await call(broker, "posts.waitUntilListed", { id }), { listed: false });
  const waiting = call(broker, "posts.waitUntilListed", { id });
  await setTimeout(100);
  await updatePostList(database.db, await sentMessages());
  assert.deepEqual(await waiting, { listed: true });
});

test("a rebuild adds missing posts, repairs wrong ones and removes deleted ones", async () => {
  await addAuthor(database.db, alice);
  // More than fit in one batch
  const many = Array(1_001).fill({ title: "Fresh bread", url: "https://example.com", authorId: 1, score: 3 });
  await database.db.insert(posts).values(many);
  assert.deepEqual(await call(broker, "posts.rebuildList", {}), { posts: 1_001 });
  const built = await rows();
  assert.equal(built.length, 1_001);
  assert.ok(built.every(({ score, authorName }) => score === 3 && authorName === "alice"));

  await updatePostList(database.db, [change({ id: 2 ** 31 - 1 })]); // no such post
  await database.db.update(postList).set({ score: 100, authorName: null }).where(eq(postList.postId, built[0]!.postId));
  await call(broker, "posts.rebuildList", {});
  assert.deepEqual(await rows(), built);
});

test("the migration adds the posts that already exist", async () => {
  await addAuthor(database.db, alice);
  await addPost(database.db, { score: 2, version: 3 });
  await addPost(database.db, { authorId: 2, commentCount: 4 });
  const expected = await rows();
  await database.db.delete(postList);

  const migration = await readFile("db/migrations/0006_post_list.sql", "utf8");
  await database.db.execute(sql.raw(migration.split("--> statement-breakpoint").at(-1)!));
  assert.deepEqual(await rows(), expected);
});
