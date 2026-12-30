import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { asc, eq, sql } from "drizzle-orm";
import type { ServiceBroker } from "moleculer";

import { addComment, addComments, startBroker } from "../../test/helpers/broker.ts";
import { createTestDatabase } from "../../test/helpers/database.ts";
import { call, type Messages } from "../actions.ts";
import { saveAuthor, updateCommentList } from "./comment-list.ts";
import CommentsService from "./comments.service.ts";
import { commentAuthors, commentList, comments, commentsOutbox, commentVotes } from "./schema.ts";

type CommentChange = Messages["comments.changed"];

const POST_ID = 1;

// Without NATS, so the messages stay in the outbox
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;

before(async () => {
  database = await createTestDatabase();
  // Replaces the posts service
  const posts = { name: "posts", actions: { get: () => ({ id: POST_ID }) } };
  broker = await startBroker(database.url, CommentsService, posts);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

beforeEach(async () => {
  for (const table of [commentAuthors, commentVotes, comments, commentList, commentsOutbox]) {
    await database.db.delete(table);
  }
});

const alice = { id: 1, username: "alice" };
const as = (id: number) => ({ meta: { user: { id } } });
const create = (parentId?: number) =>
  call(broker, "comments.create", { postId: POST_ID, parentId, content: "Tasty" }, as(alice.id));
const list = async () => (await call(broker, "comments.list", { postId: POST_ID })).comments;
const rows = () => database.db.select().from(commentList).orderBy(asc(commentList.commentId));
const change = (values: Partial<CommentChange> = {}): CommentChange => ({
  id: 1,
  postId: POST_ID,
  parentId: null,
  authorId: alice.id,
  content: "Tasty",
  score: 0,
  version: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...values,
});

async function sentChanges() {
  const messages = await database.db.select().from(commentsOutbox).orderBy(asc(commentsOutbox.id));
  return messages
    .filter(({ channel }) => channel === "comments.changed")
    .map(({ payload }) => payload as CommentChange);
}

test("every change of a comment saves a message with the whole comment", async () => {
  const { id } = await create();
  const { id: replyId } = await create(id);
  await call(broker, "comments.vote", { id: replyId, vote: "up" }, as(2));
  await call(broker, "comments.vote", { id: replyId, vote: "up" }, as(2)); // changes nothing
  await call(broker, "comments.vote", { id: replyId, vote: "down" }, as(2));

  const [first, second] = await database.db.select().from(comments).orderBy(asc(comments.id));
  const reply = change({ id: replyId, parentId: id, createdAt: second!.createdAt.toISOString() });
  assert.deepEqual(await sentChanges(), [
    change({ id, createdAt: first!.createdAt.toISOString() }),
    reply,
    { ...reply, score: 1, version: 1 },
    { ...reply, score: -1, version: 2 },
  ]);
});

test("nothing is saved if the message can't be saved", async () => {
  const id = await addComment(database.db, { postId: POST_ID, authorId: 1 });
  const undo = await database.failCommits(commentsOutbox);
  try {
    await assert.rejects(create());
    await assert.rejects(call(broker, "comments.vote", { id, vote: "up" }, as(2)));
  } finally {
    await undo();
  }
  const saved = await database.db.select().from(comments);
  assert.deepEqual(
    saved.map(({ id, score, version }) => ({ id, score, version })),
    [{ id, score: 0, version: 0 }],
  );
  assert.equal(await database.db.$count(commentVotes), 0);
});

test("the list ends with the newest version, in whatever order the messages arrive", async () => {
  const versions = [0, 1, 2].map((version) => change({ version, score: version * 10 }));
  const [first, second, third] = versions as [CommentChange, CommentChange, CommentChange];
  for (const order of [
    [first, second, third],
    [third, second, first],
    [second, first, third, third, first],
  ]) {
    await database.db.delete(commentList);
    for (const message of order) await updateCommentList(database.db, [message]);
    const [row, ...others] = await rows();
    assert.deepEqual([row?.score, row?.version], [20, 2]);
    assert.equal(others.length, 0);
  }
});

test("a reply stays hidden while its parent is missing", async () => {
  await updateCommentList(database.db, [change({ id: 2, parentId: 1 }), change({ id: 3 })]);
  const page = await call(broker, "comments.list", { postId: POST_ID });
  assert.deepEqual([page.comments.map(({ id }) => id), page.hasMore], [[3], false]);

  await updateCommentList(database.db, [change({ score: 1 })]);
  assert.deepEqual(
    (await list()).map(({ id, depth }) => [id, depth]),
    [
      [1, 0],
      [2, 1],
      [3, 0],
    ],
  );
});

test("shows the author's name, whether it arrives before or after the comment", async () => {
  await updateCommentList(database.db, [change()]);
  assert.equal((await rows())[0]?.authorName, null);
  await saveAuthor(database.db, alice);
  await updateCommentList(database.db, [change({ id: 2 }), change({ id: 3, authorId: 2 })]);
  assert.deepEqual(
    (await rows()).map(({ authorName }) => authorName),
    ["alice", "alice", null],
  );
});

test("shows the newest name when an old message has the ID of a new user", async () => {
  await updateCommentList(database.db, [change()]);
  await saveAuthor(database.db, { id: alice.id, username: "old-name" });
  await saveAuthor(database.db, alice);
  assert.equal((await rows())[0]?.authorName, "alice");
});

test("shows the author's name if it arrives at the same moment as the comment", { timeout: 15_000 }, async () => {
  const { db } = database;
  // The comment is in the list, but not saved yet, when the name arrives
  let saving: Promise<void>;
  await db.transaction(async (tx) => {
    await updateCommentList(tx as unknown as typeof db, [change()]);
    saving = saveAuthor(db, alice);
    await setTimeout(300);
  });
  await saving!;
  assert.equal((await rows())[0]?.authorName, "alice");

  // And the other way round
  await db.delete(commentList);
  await db.delete(commentAuthors);
  let updating: Promise<void>;
  await db.transaction(async (tx) => {
    await saveAuthor(tx as unknown as typeof db, alice);
    updating = updateCommentList(db, [change()]);
    await setTimeout(300);
  });
  await updating!;
  assert.equal((await rows())[0]?.authorName, "alice");
});

test("a rebuild adds missing comments, repairs wrong ones and removes deleted ones", async () => {
  await saveAuthor(database.db, alice);
  // More than fit in one batch
  const many = Array(1_001).fill({ postId: POST_ID, authorId: 1, content: "Tasty", score: 3 });
  await database.db.insert(comments).values(many);
  assert.deepEqual(await call(broker, "comments.rebuildList", {}), { comments: 1_001 });
  const built = await rows();
  assert.equal(built.length, 1_001);
  assert.ok(built.every(({ score, authorName }) => score === 3 && authorName === "alice"));

  await updateCommentList(database.db, [change({ id: 2 ** 31 - 1 })]); // no such comment
  const isFirst = eq(commentList.commentId, built[0]!.commentId);
  await database.db.update(commentList).set({ score: 100, authorName: null }).where(isFirst);
  // From before the database was emptied, when another comment had this ID
  await updateCommentList(database.db, [change({ id: built[1]!.commentId, content: "Old", version: 50 })]);
  await call(broker, "comments.rebuildList", {});
  assert.deepEqual(await rows(), built);
});

test("the migration adds the comments that already exist", async () => {
  await saveAuthor(database.db, alice);
  const [id] = await addComments(database.db, [{ postId: POST_ID, authorId: 1, score: 2, version: 3 }]);
  await addComments(database.db, [{ postId: 2, authorId: 2, parentId: id }]);
  const expected = await rows();
  await database.db.delete(commentList);

  const migration = await readFile("db/migrations/0007_comment_list.sql", "utf8");
  await database.db.execute(sql.raw(migration.split("--> statement-breakpoint").at(-1)!));
  assert.deepEqual(await rows(), expected);
});
