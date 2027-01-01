import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { asc, desc, eq, sql } from "drizzle-orm";
import { Errors, type ServiceBroker } from "moleculer";

import { type ActionContext, call, type Messages } from "#services/actions.ts";
import type { Vote } from "#services/vote.ts";
import { addComment as addCommentTo, addComments, startBroker } from "#test/helpers/broker.ts";
import { createTestDatabase } from "#test/helpers/database.ts";

import { updateCommentList } from "./comment-list.ts";
import CommentsService from "./comments.service.ts";
import { commentAuthors, commentList, comments, commentsOutbox, commentVotes } from "./schema.ts";

const POST_ID = 1;
const OTHER_POST_ID = 2;
const MISSING_ID = 2 ** 31 - 1;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;

before(async () => {
  database = await createTestDatabase();
  // Replaces the posts service
  const posts = {
    name: "posts",
    actions: {
      get(ctx: ActionContext<"posts.get">) {
        const { id } = ctx.params;
        if (id === MISSING_ID) throw new Errors.MoleculerClientError("Post not found", 404, "POST_NOT_FOUND");
        return { id };
      },
    },
  };
  broker = await startBroker(database.url, CommentsService, posts);
  const names = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, username: `user-${i + 1}` }));
  await database.db.insert(commentAuthors).values(names);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

beforeEach(async () => {
  for (const table of [commentVotes, comments, commentList, commentsOutbox]) await database.db.delete(table);
});

const as = (userId: number) => ({ meta: { user: { id: userId } } });
/** Lists comments after every message has arrived. There is no NATS here, so this passes the messages on. */
async function list(userId?: number, page?: number, postId = POST_ID) {
  const changes = eq(commentsOutbox.channel, "comments.changed");
  const messages = await database.db.select().from(commentsOutbox).where(changes).orderBy(asc(commentsOutbox.id));
  for (const { payload } of messages) {
    await updateCommentList(database.db, [payload as Messages["comments.changed"]]);
  }
  return call(broker, "comments.list", { postId, page }, userId ? as(userId) : {});
}
const create = (content: string, parentId?: number, userId = 1, postId = POST_ID) =>
  call(broker, "comments.create", { postId, parentId, content }, as(userId));
const vote = (id: number, type: Vote, userId = 1) => call(broker, "comments.vote", { id, vote: type }, as(userId));

/** Adds a comment without the service, to set any column, and returns its ID. */
const addComment = (values: Partial<typeof comments.$inferInsert> = {}) =>
  addCommentTo(database.db, { postId: POST_ID, authorId: 1, ...values });

test("creates a comment by the signed-in user", async () => {
  const before = Date.now();
  const { id } = await create("  Ação!\n\n\t<b>What's new?</b> 🥐 ", undefined, 7);

  const page = await list();
  const { createdAt, ...comment } = page.comments[0]!;
  assert.deepEqual(
    { ...page, comments: [comment] },
    {
      comments: [
        {
          id,
          parentId: null,
          depth: 0,
          content: "Ação!\n\n\t<b>What's new?</b> 🥐",
          author: { id: 7, username: "user-7" },
          score: 0,
          vote: "none",
        },
      ],
      page: 1,
      hasMore: false,
    },
  );
  assert.ok(Math.abs(Date.parse(createdAt) - before) < 60_000, createdAt);
});

test("lists replies after their comment, and sorts comments with the same parent like posts", async () => {
  const low = await addComment({ score: -1 });
  const older = await addComment({ score: 1, createdAt: new Date("2026-01-01") });
  const newer = await addComment({ score: 1, createdAt: new Date("2026-01-02") });
  // The score of a reply doesn't move its thread
  const olderReply = await addComment({ parentId: older, score: 9 });
  const lowReply1 = await addComment({ parentId: low, createdAt: new Date("2026-01-01") });
  const lowReply2 = await addComment({ parentId: low, createdAt: new Date("2026-01-01") });
  const lowReply3 = await addComment({ parentId: low, score: 1 });
  const nested = await addComment({ parentId: lowReply1 });
  await addComment({ postId: OTHER_POST_ID });

  assert.deepEqual(
    (await list()).comments.map(({ id, parentId, depth }) => [id, parentId, depth]),
    [
      [newer, null, 0],
      [older, null, 0],
      [olderReply, older, 1],
      [low, null, 0],
      [lowReply3, low, 1],
      [lowReply2, low, 1],
      [lowReply1, low, 1],
      [nested, lowReply1, 2],
    ],
  );
});

test("splits the list into pages of 100, also in the middle of a thread", async () => {
  // One chain of replies, so the order is known
  const ids: number[] = [];
  for (let i = 0; i < 101; i++) ids.push(await addComment({ parentId: ids.at(-1) }));

  const first = await list();
  const second = await list(undefined, 2);
  assert.deepEqual([first.comments.length, first.page, first.hasMore], [100, 1, true]);
  assert.deepEqual([second.comments.length, second.page, second.hasMore], [1, 2, false]);
  assert.deepEqual(
    [...first.comments, ...second.comments].map(({ id, depth }) => [id, depth]),
    ids.map((id, i) => [id, i]),
  );

  await database.db.delete(commentList).where(eq(commentList.commentId, ids.at(-1)!));
  assert.equal((await list()).hasMore, false);
});

test("the index has the order of the comments, and all that is needed to sort them into threads", async () => {
  await addComment();
  await database.db.execute(sql`vacuum ${commentList}`); // or PostgreSQL would look for deleted rows in the table
  const plan = await database.db.transaction(async (tx) => {
    // The test table is so small that PostgreSQL would read all of it otherwise
    await tx.execute(sql`set local enable_seqscan = off`);
    const query = tx
      .select({ id: commentList.commentId, parentId: commentList.parentId })
      .from(commentList)
      .where(eq(commentList.postId, POST_ID))
      .orderBy(desc(commentList.score), desc(commentList.createdAt), desc(commentList.commentId));
    return JSON.stringify((await tx.execute(sql`explain ${query}`)).rows);
  });
  assert.match(plan, /Index Only Scan using comment_list_threads_idx/);
  assert.doesNotMatch(plan, /Sort/);
});

test("a page of the longest comments fits in a message", async () => {
  // Each character takes 3 bytes. NATS refuses messages of more than 1 MB
  const content = "\u20ac".repeat(2000);
  await addComments(database.db, Array(100).fill({ postId: POST_ID, authorId: 1, content }));
  const page = await list();
  assert.equal(page.comments.length, 100);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 700_000);
});

test("a post without comments has an empty list", async () => {
  assert.deepEqual(await list(), { comments: [], page: 1, hasMore: false });
});

test("lists a comment without the author's name until the name arrives", async () => {
  await addComment({ authorId: 9 });
  assert.deepEqual((await list()).comments[0]?.author, { id: 9, username: null });
});

test("counts the comments and replies of each post", async () => {
  const id = await addComment();
  await addComment({ parentId: id });
  await addComment({ postId: OTHER_POST_ID });
  const counts = await call(broker, "comments.getCounts", { postIds: [POST_ID, MISSING_ID] });
  assert.deepEqual(counts, [{ postId: POST_ID, count: 2 }]);
});

test("lists the IDs of a post's comments in parts of 10,000", async () => {
  await addComment({ postId: OTHER_POST_ID });
  const rows = Array(5_001).fill({ postId: POST_ID, authorId: 1, content: "Tasty" });
  for (let i = 0; i < 2; i++) await database.db.insert(comments).values(rows);

  const listIds = (afterId: number) => call(broker, "comments.listIds", { postId: POST_ID, afterId });
  const first = await listIds(0);
  const second = await listIds(first.at(-1)!);
  assert.deepEqual([first.length, second.length], [10_000, 2]);
  assert.deepEqual(await listIds(second.at(-1)!), []);
  const ids = [...first, ...second];
  assert.deepEqual(
    ids,
    [...new Set(ids)].toSorted((a, b) => a - b),
  );
});

test("saves a message for each new comment and reply", async () => {
  const { id } = await create("A comment");
  const reply = await create("A reply", id, 2);
  await assert.rejects(create(""));

  const messages = await database.db.select().from(commentsOutbox).orderBy(asc(commentsOutbox.id));
  assert.deepEqual(
    messages.filter(({ channel }) => channel === "comments.created").map(({ channel, payload }) => [channel, payload]),
    [
      ["comments.created", { id, postId: POST_ID }],
      ["comments.created", { id: reply.id, postId: POST_ID }],
    ],
  );
  const listed = (await list()).comments;
  assert.deepEqual(
    listed.map((comment) => [comment.id, comment.parentId, comment.depth, comment.author.id]),
    [
      [id, null, 0, 1],
      [reply.id, id, 1, 2],
    ],
  );
});

test("sends no message about a comment that could not be saved", async () => {
  const undo = await database.failCommits(comments);
  try {
    await assert.rejects(create("A comment"));
  } finally {
    await undo();
  }
  assert.equal(await database.db.$count(comments), 0);
  assert.equal(await database.db.$count(commentsOutbox), 0);
});

test("commenting on a missing post or replying to a missing comment fails", async () => {
  await assert.rejects(create("A comment", undefined, 1, MISSING_ID), { code: 404, type: "POST_NOT_FOUND" });
  await assert.rejects(create("A reply", MISSING_ID), { code: 404, type: "COMMENT_NOT_FOUND" });
  // The other comment exists, but on another post
  const other = await addComment({ postId: OTHER_POST_ID });
  await assert.rejects(create("A reply", other), { code: 404, type: "COMMENT_NOT_FOUND" });
  assert.equal(await database.db.$count(comments), 1);
  assert.equal(await database.db.$count(commentsOutbox), 0);
});

test("commenting and voting need a signed-in user", async () => {
  const id = await addComment();
  const error = { code: 401, type: "NOT_SIGNED_IN" };
  await assert.rejects(call(broker, "comments.create", { postId: POST_ID, content: "Tasty" }), error);
  await assert.rejects(call(broker, "comments.vote", { id, vote: "up" }), error);
  assert.deepEqual(
    (await list()).comments.map((comment) => [comment.id, comment.score]),
    [[id, 0]],
  );
});

test("every change of vote updates the score", async () => {
  const id = await addComment();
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
    const [comment] = (await list(1)).comments;
    assert.deepEqual([comment?.score, comment?.vote], [score, type]);
  }
});

test("a vote changes only its own comment, and only you see it", async () => {
  const id = await addComment();
  const reply = await addComment({ parentId: id });
  await vote(id, "up", 1);
  await vote(reply, "down", 2);

  const seenBy = async (userId?: number) => (await list(userId)).comments.map(({ score, vote }) => [score, vote]);
  assert.deepEqual(await seenBy(1), [
    [1, "up"],
    [-1, "none"],
  ]);
  assert.deepEqual(await seenBy(2), [
    [1, "none"],
    [-1, "down"],
  ]);
  assert.deepEqual(await seenBy(), [
    [1, "none"],
    [-1, "none"],
  ]);
});

test("votes sent at the same time are all counted once", async () => {
  const id = await addComment();
  const voters = Array.from({ length: 20 }, (_, i) => i + 1);
  // Each user sends the same vote twice
  await Promise.all([...voters, ...voters].map((userId) => vote(id, "up", userId)));
  assert.equal((await list()).comments[0]?.score, 20);
});

test("refuses a vote on a comment whose score was already wrong", async () => {
  const id = await addComment({ score: 5 });
  await assert.rejects(vote(id, "up"), { message: /The score of comment \d+ is 5, but its votes add up to 0/ });
  assert.equal(await database.db.$count(commentVotes), 0);
});

test("undoes a vote that makes the score wrong", async () => {
  const id = await addComment();
  // Stands for a mistake in the code: the database ignores the new score
  await database.db.execute(sql`
    create function keep_score() returns trigger language plpgsql as $$
    begin new.score := old.score; return new; end $$`);
  await database.db.execute(sql`
    create trigger keep_score before update on ${comments} for each row execute function keep_score()`);
  try {
    await assert.rejects(vote(id, "down"), { message: /The score of comment \d+ is 0, but its votes add up to -1/ });
  } finally {
    await database.db.execute(sql`drop function keep_score cascade`);
  }

  assert.equal(await database.db.$count(commentVotes), 0);
  assert.equal(await database.db.$count(commentsOutbox), 0);
});

test("refuses a vote on a reply that is on another post than its parent", async () => {
  const parent = await addComment({ postId: OTHER_POST_ID });
  const id = await addComment({ parentId: parent });
  await assert.rejects(vote(id, "up"), { message: /is on post 1, but its parent is on post 2/ });
  await vote(parent, "up");
});

test("doesn't save a new comment that breaks a rule", async () => {
  // Stands for a mistake in the code: a new comment starts with a score, but without votes
  await database.db.execute(sql`alter table ${comments} alter column score set default 1`);
  try {
    await assert.rejects(create("A comment"), { message: /The score of comment \d+ is 1, but its votes add up to 0/ });
  } finally {
    await database.db.execute(sql`alter table ${comments} alter column score set default 0`);
  }
  assert.equal(await database.db.$count(comments), 0);
  assert.equal(await database.db.$count(commentsOutbox), 0);
});

test("voting on a missing comment fails", async () => {
  await assert.rejects(vote(MISSING_ID, "up"), { code: 404, type: "COMMENT_NOT_FOUND" });
});

test("rejects invalid input", async () => {
  const id = await addComment();
  await create("a".repeat(2000));
  const count = await database.db.$count(comments);

  const invalidInputs: [string, object][] = [
    ...[0, 1.5, 2 ** 31, "1", undefined].map((postId): [string, object] => ["comments.list", { postId }]),
    ...[0, 1.5, 1_000_001, "1"].map((page): [string, object] => ["comments.list", { postId: POST_ID, page }]),
    ...[0, 1.5, 2 ** 31, "1", undefined].map((postId): [string, object] => [
      "comments.create",
      { postId, content: "Tasty" },
    ]),
    ...[0, 1.5, 2 ** 31, "1"].map((parentId): [string, object] => [
      "comments.create",
      { postId: POST_ID, parentId, content: "Tasty" },
    ]),
    ...["", " \n ", "a".repeat(2001), "a\u0000b", "a\u001bb", 1, undefined].map((content): [string, object] => [
      "comments.create",
      { postId: POST_ID, content },
    ]),
    ...[0, 1.5, 2 ** 31, "1", undefined].map((id): [string, object] => ["comments.vote", { id, vote: "up" }]),
    ...[[], [0], ["1"], Array(1_001).fill(1), undefined].map((postIds): [string, object] => [
      "comments.getCounts",
      { postIds },
    ]),
    ...[0, "1", undefined].map((postId): [string, object] => ["comments.listIds", { postId, afterId: 0 }]),
    ...[-1, 1.5, 2 ** 31, "1", undefined].map((afterId): [string, object] => [
      "comments.listIds",
      { postId: POST_ID, afterId },
    ]),
    ...["sideways", undefined].map((vote): [string, object] => ["comments.vote", { id, vote }]),
  ];
  for (const [action, params] of invalidInputs) {
    await assert.rejects(broker.call(action, params, as(1)), { code: 422 }, `${action} ${JSON.stringify(params)}`);
  }
  assert.equal(await database.db.$count(comments), count);
});
