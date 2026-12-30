import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { asc, eq, sql } from "drizzle-orm";
import type { ServiceBroker, ServiceSchema } from "moleculer";

import { call } from "../services/actions.ts";
import CommentsWorkerService from "../services/comments/comments--worker.service.ts";
import CommentsService from "../services/comments/comments.service.ts";
import { commentAuthors, commentList, comments, commentsOutbox, commentVotes } from "../services/comments/schema.ts";
import PostsWorkerService from "../services/posts/posts--worker.service.ts";
import PostsService from "../services/posts/posts.service.ts";
import { authors, postList, posts, postsHandledMessages, postsOutbox, postVotes } from "../services/posts/schema.ts";
import { users, usersOutbox } from "../services/users/schema.ts";
import UsersWorkerService from "../services/users/users--worker.service.ts";
import UsersService from "../services/users/users.service.ts";
import { addPost, isCommentListCurrent, isPostListCurrent, startNode } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";
import { deleteStreams } from "./helpers/nats.ts";

// Runs the services as separate nodes on real NATS, to stop one while the other works
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let namespace: string;
let running: ServiceBroker[];

before(async () => {
  database = await createTestDatabase();
});

after(() => database?.drop());

beforeEach(async () => {
  namespace = `test-${randomUUID()}`;
  running = [];
  const { db } = database;
  for (const table of [users, usersOutbox]) await db.delete(table);
  for (const table of [commentVotes, comments, commentList, commentsOutbox, commentAuthors]) await db.delete(table);
  for (const table of [postVotes, posts, postList, postsOutbox, postsHandledMessages, authors]) await db.delete(table);
});

afterEach(async () => {
  await Promise.all(running.map((broker) => broker.stop()));
  await deleteStreams(namespace);
});

async function start(service: ServiceSchema<any, any, any>) {
  const broker = await startNode(namespace, database.url, service);
  running.push(broker);
  return broker;
}

async function stop(broker: ServiceBroker) {
  running = running.filter((other) => other !== broker);
  await broker.stop();
}

const signIn = (broker: ServiceBroker, username: string) => call(broker, "users.signIn", { username });
const knownAuthors = () => database.db.select().from(authors).orderBy(asc(authors.id));
const waitingMessages = () => database.db.$count(usersOutbox);

const comment = (broker: ServiceBroker, postId: number, parentId?: number) =>
  call(broker, "comments.create", { postId, parentId, content: "Tasty" }, { meta: { user: { id: 1 } } });
const commentCounts = async () => {
  const rows = await database.db.select({ count: posts.commentCount }).from(posts).orderBy(asc(posts.id));
  return rows.map(({ count }) => count);
};

/** Waits until a check passes. The test's own time limit stops it. */
async function until(check: () => Promise<boolean>) {
  while (!(await check())) await setTimeout(50);
}

test("the posts service learns the name of a new user", { timeout: 15_000 }, async () => {
  await start(PostsWorkerService);
  await start(UsersWorkerService);
  const alice = await signIn(await start(UsersService), "alice");
  await until(async () => (await knownAuthors()).length === 1);
  assert.deepEqual(await knownAuthors(), [alice]);
  await until(async () => (await waitingMessages()) === 0);
});

test("the posts service catches up after being down", { timeout: 15_000 }, async () => {
  const postsWorkerBroker = await start(PostsWorkerService);
  const usersBroker = await start(UsersService);
  const workerBroker = await start(UsersWorkerService);
  await stop(postsWorkerBroker);

  const alice = await signIn(usersBroker, "alice");
  const bob = await signIn(usersBroker, "bob");
  // NATS has stored the messages, so the users service and its worker can stop too
  await until(async () => (await waitingMessages()) === 0);
  await stop(usersBroker);
  await stop(workerBroker);
  assert.deepEqual(await knownAuthors(), []);

  await start(PostsWorkerService);
  await until(async () => (await knownAuthors()).length === 2);
  assert.deepEqual(await knownAuthors(), [alice, bob]);
});

test("a message that can't be sent waits in the outbox", { timeout: 20_000 }, async () => {
  // NATS refuses messages for a channel until a service has listened to it once
  await start(UsersWorkerService);
  const usersBroker = await start(UsersService);
  const alice = await signIn(usersBroker, "alice");
  await setTimeout(1_500); // longer than the time between two checks of the outbox
  assert.equal(await waitingMessages(), 1);

  await start(PostsWorkerService);
  await until(async () => (await knownAuthors()).length === 1);
  assert.deepEqual(await knownAuthors(), [alice]);
});

test("a worker in another process sends new messages at once", { timeout: 15_000 }, async () => {
  await start(PostsWorkerService);
  await start(UsersWorkerService);
  const usersBroker = await start(UsersService);
  // An event only reaches a node that this one already knows
  await usersBroker.waitForServices("users--worker", 5_000);

  const startTime = Date.now();
  for (let i = 1; i <= 5; i++) {
    await signIn(usersBroker, `user-${i}`);
    while ((await waitingMessages()) > 0) await setTimeout(5);
  }
  assert.ok(Date.now() - startTime < 2_500, "This takes about 5 seconds if each message waits for the next look");
});

test("people can sign in while the worker is down, and it sends the messages later", { timeout: 15_000 }, async () => {
  await start(PostsWorkerService);
  const alice = await signIn(await start(UsersService), "alice");
  await setTimeout(1_500); // longer than the time between two checks of the outbox
  assert.equal(await waitingMessages(), 1);

  await start(UsersWorkerService);
  await until(async () => (await knownAuthors()).length === 1);
  assert.deepEqual(await knownAuthors(), [alice]);
});

test("people can comment while the worker is down, and it sends the messages later", { timeout: 15_000 }, async () => {
  await start(PostsService);
  await start(PostsWorkerService);
  const broker = await start(CommentsService);
  const postId = await addPost(database.db);
  await broker.waitForServices("posts", 5_000);
  const { id } = await comment(broker, postId);
  await call(broker, "comments.vote", { id, vote: "up" }, { meta: { user: { id: 1 } } });
  await setTimeout(1_500); // longer than the time between two checks of the outbox
  assert.equal(await database.db.$count(commentsOutbox), 3); // one for the count, and two for the list
  assert.equal(await database.db.$count(commentList), 0);

  await start(CommentsWorkerService);
  await until(async () => (await isCommentListCurrent(database.db)) && (await commentCounts())[0] === 1);
  const [listed] = (await call(broker, "comments.list", { postId })).comments;
  assert.deepEqual([listed?.id, listed?.score], [id, 1]);
});

test("the comments worker continues where the comments service stopped", { timeout: 15_000 }, async () => {
  // Before the split, the comments service handled these messages itself
  let received = 0;
  const receive = () => {
    received++;
  };
  const oldService = { name: "comments", channels: { "users.created": receive, "comments.changed": receive } };
  const sender = await startNode(namespace, database.url);
  running.push(sender);
  /** Sends a message about a user and one about a comment, both with this ID. */
  const send = async (id: number) => {
    await sender.sendToChannel("users.created", { id, username: `user-${id}` });
    const comment = { id, postId: 1, parentId: null, authorId: id, content: "Tasty", score: 0, version: 0 };
    await sender.sendToChannel("comments.changed", { ...comment, createdAt: new Date().toISOString() });
  };

  const oldBroker = await start(oldService);
  for (const id of [1, 2]) await send(id);
  await until(async () => received === 4);
  await stop(oldBroker);
  await send(3);

  await start(CommentsWorkerService);
  await send(4);
  // NATS sends the messages of a channel in order, so repeats of the first two would be here by now
  const { db } = database;
  await until(async () => (await db.$count(commentAuthors, eq(commentAuthors.id, 4))) === 1);
  await until(async () => (await db.$count(commentList, eq(commentList.commentId, 4))) === 1);
  const names = await db.select({ id: commentAuthors.id }).from(commentAuthors).orderBy(asc(commentAuthors.id));
  const listed = await db.select({ id: commentList.commentId }).from(commentList).orderBy(asc(commentList.commentId));
  assert.deepEqual(names, [{ id: 3 }, { id: 4 }]);
  assert.deepEqual(listed, [{ id: 3 }, { id: 4 }]);
});

test(
  "people can post and vote while the worker is down, and it sends the messages later",
  { timeout: 15_000 },
  async () => {
    const broker = await start(PostsService);
    const as = { meta: { user: { id: 1 } } };
    const { id } = await call(broker, "posts.create", { title: "Fresh bread", url: "https://example.com" }, as);
    await call(broker, "posts.vote", { id, vote: "up" }, as);
    await setTimeout(1_500); // longer than the time between two checks of the outbox
    assert.equal(await database.db.$count(postsOutbox), 2);
    assert.equal(await database.db.$count(postList), 0);

    await start(PostsWorkerService);
    await until(() => isPostListCurrent(database.db));
    const [listed] = (await call(broker, "posts.list", {})).posts;
    assert.deepEqual([listed?.id, listed?.score], [id, 1]);
  },
);

test("the posts worker continues where the posts service stopped", { timeout: 15_000 }, async () => {
  // Before the split, the posts service handled these messages itself
  let received = 0;
  const receive = () => {
    received++;
  };
  const channels = { "users.created": receive, "posts.changed": receive, "comments.created": receive };
  const sender = await startNode(namespace, database.url);
  running.push(sender);
  /** Sends a message about a user, one about a post and one about a comment, all with this ID. */
  const send = async (id: number) => {
    await sender.sendToChannel("users.created", { id, username: `user-${id}` });
    const post = { id, title: "Fresh bread", url: "https://example.com", authorId: id, score: 0, scoreVersion: 0 };
    const createdAt = new Date().toISOString();
    await sender.sendToChannel("posts.changed", { ...post, commentCount: 0, version: 0, createdAt });
    await sender.sendToChannel("comments.created", { id, postId: id });
  };

  const oldBroker = await start({ name: "posts", channels });
  for (const id of [1, 2]) await send(id);
  await until(async () => received === 6);
  await stop(oldBroker);
  await send(3);

  await start(PostsWorkerService);
  await send(4);
  // NATS sends the messages of a channel in order, so repeats of the first two would be here by now
  const { db } = database;
  const handled = () =>
    Promise.all([
      db.select({ id: authors.id }).from(authors).orderBy(asc(authors.id)),
      db.select({ id: postList.postId }).from(postList).orderBy(asc(postList.postId)),
      db
        .select({ id: postsHandledMessages.messageId })
        .from(postsHandledMessages)
        .orderBy(asc(postsHandledMessages.messageId)),
    ]);
  await until(async () => (await handled()).every((rows) => rows.at(-1)?.id === 4));
  const expected = [{ id: 3 }, { id: 4 }];
  assert.deepEqual(await handled(), [expected, expected, expected]);
});

test("a repeated message changes nothing", { timeout: 15_000 }, async () => {
  const failed: unknown[] = [];
  await start({ name: "failures", channels: { FAILED_MESSAGES: (payload: unknown) => void failed.push(payload) } });
  const broker = await start(PostsWorkerService);

  const alice = { id: 1, username: "alice" };
  const bob = { id: 2, username: "bob" };
  for (const user of [alice, alice, bob]) await broker.sendToChannel("users.created", user);
  await until(async () => (await knownAuthors()).length === 2);
  assert.deepEqual(await knownAuthors(), [alice, bob]);
  assert.deepEqual(failed, []);
});

test("a service that is added later learns the names that others already know", { timeout: 15_000 }, async () => {
  await start(PostsWorkerService);
  await start(UsersWorkerService);
  const alice = await signIn(await start(UsersService), "alice");
  await until(async () => (await knownAuthors()).length === 1);

  await start(CommentsWorkerService);
  await until(async () => (await database.db.$count(commentAuthors)) === 1);
  assert.deepEqual(await database.db.select().from(commentAuthors), [alice]);
});

test("the posts service counts comments and replies", { timeout: 15_000 }, async () => {
  await start(PostsService);
  await start(PostsWorkerService);
  const broker = await start(CommentsService);
  await start(CommentsWorkerService);
  const postId = await addPost(database.db);
  await addPost(database.db);

  // Comments use another node to check the post, so wait until it is known
  await broker.waitForServices("posts", 5_000);
  const { id } = await comment(broker, postId);
  await comment(broker, postId, id);
  await until(async () => (await database.db.$count(postsHandledMessages)) === 2);
  assert.deepEqual(await commentCounts(), [2, 0]);
});

test("the posts service counts the replies that were sent while its worker was down", { timeout: 15_000 }, async () => {
  await start(PostsService);
  const workerBroker = await start(PostsWorkerService);
  const broker = await start(CommentsService);
  await start(CommentsWorkerService);
  const postId = await addPost(database.db);
  await broker.waitForServices("posts", 5_000);
  const { id } = await comment(broker, postId);
  await until(async () => (await database.db.$count(postsHandledMessages)) === 1);
  await stop(workerBroker);

  await comment(broker, postId, id);
  await until(async () => (await database.db.$count(commentsOutbox)) === 0);
  assert.deepEqual(await commentCounts(), [1]);

  await start(PostsWorkerService);
  await until(async () => (await database.db.$count(postsHandledMessages)) === 2);
  assert.deepEqual(await commentCounts(), [2]);
});

test("the post list shows new posts, votes, comments and names", { timeout: 15_000 }, async () => {
  const postsBroker = await start(PostsService);
  await start(PostsWorkerService);
  const usersBroker = await start(UsersService);
  await start(UsersWorkerService);
  const commentsBroker = await start(CommentsService);
  await start(CommentsWorkerService);
  await commentsBroker.waitForServices("posts", 5_000);

  const author = await signIn(usersBroker, "alice");
  const as = { meta: { user: { id: author.id } } };
  const { id } = await call(postsBroker, "posts.create", { title: "Fresh bread", url: "https://example.com" }, as);
  await call(postsBroker, "posts.vote", { id, vote: "up" }, as);
  await comment(commentsBroker, id);

  const listed = async () => (await call(postsBroker, "posts.list", {}, as)).posts;
  await until(async () => (await listed())[0]?.commentCount === 1 && (await knownAuthors()).length === 1);
  const [post, ...others] = await listed();
  assert.deepEqual([post?.id, post?.title, post?.score, post?.vote], [id, "Fresh bread", 1, "up"]);
  assert.deepEqual(post?.author, author);
  assert.equal(others.length, 0);
});

test("the comment list shows new comments, replies, votes and names", { timeout: 15_000 }, async () => {
  const postsBroker = await start(PostsService);
  await start(PostsWorkerService); // or NATS refuses the messages for the count, and the later ones wait behind them
  const usersBroker = await start(UsersService);
  await start(UsersWorkerService);
  const broker = await start(CommentsService);
  await start(CommentsWorkerService);
  const postId = await addPost(database.db);
  await broker.waitForServices("posts", 5_000);

  const { id: replyTo } = await comment(broker, postId);
  await stop(postsBroker); // comments don't need it any more
  const author = await signIn(usersBroker, "alice");
  const as = { meta: { user: { id: author.id } } };
  const reply = { postId, parentId: replyTo, content: "Agreed" };
  const { id } = await call(broker, "comments.create", reply, as);
  await call(broker, "comments.vote", { id, vote: "up" }, as);

  const listed = async () => (await call(broker, "comments.list", { postId }, as)).comments;
  await until(async () => {
    const last = (await listed()).at(-1);
    return last?.score === 1 && last.author.username !== null;
  });
  const [first, second, ...others] = await listed();
  assert.deepEqual([first?.id, first?.depth, first?.score], [replyTo, 0, 0]);
  assert.deepEqual([second?.id, second?.depth, second?.content, second?.vote], [id, 1, "Agreed", "up"]);
  assert.deepEqual(second?.author, author);
  assert.equal(others.length, 0);
});

test("the post list stays up to date when the worker restarts under load", { timeout: 25_000 }, async () => {
  const worker = await start(PostsWorkerService);
  // Keeps sending while the first worker stops, and leaves the handling to that one
  await start({ ...PostsWorkerService, channels: {} });
  const voter = await start(PostsService);
  // Both have to be known, or the event that wakes the workers doesn't reach the second one
  await until(async () => {
    const nodes: { services: { name: string }[] }[] = await voter.call("$node.list", { withServices: true });
    return nodes.filter(({ services }) => services.some(({ name }) => name === "posts--worker")).length === 2;
  });
  const id = await addPost(database.db);

  // Votes keep arriving in the channel while the first worker stops
  let isVoting = true;
  const voting = (async () => {
    for (let userId = 1; isVoting; userId++) {
      await call(voter, "posts.vote", { id, vote: "up" }, { meta: { user: { id: userId } } });
    }
  })();
  await setTimeout(300);
  await stop(worker);
  isVoting = false;
  await voting;

  await start(PostsWorkerService);
  const startTime = Date.now();
  while (!(await isPostListCurrent(database.db))) {
    assert.ok(Date.now() - startTime < 10_000, "NATS waits 30 seconds for an answer to a message that was ignored");
    await setTimeout(50);
  }
});

test("messages sent during a database outage are handled afterwards", { timeout: 30_000 }, async () => {
  const broker = await start(PostsWorkerService);
  const postId = await addPost(database.db);
  await database.setOutage(true);
  try {
    await broker.sendToChannel("users.created", { id: 1, username: "alice" });
    await broker.sendToChannel("comments.created", { id: 1, postId });
    await setTimeout(2_000); // without waits between the attempts, both would have failed for good by now
  } finally {
    await database.setOutage(false);
  }

  await until(async () => (await knownAuthors()).length === 1 && (await commentCounts())[0] === 1);
  assert.deepEqual(await knownAuthors(), [{ id: 1, username: "alice" }]);
});

test("a repeated message about a comment is counted once", { timeout: 15_000 }, async () => {
  const broker = await start(PostsWorkerService);
  const postId = await addPost(database.db);
  for (const id of [1, 1, 2, 1]) await broker.sendToChannel("comments.created", { id, postId });

  // Messages are handled in order, so the last repeat is done when a message sent after it is
  await broker.sendToChannel("comments.created", { id: 3, postId });
  await until(async () => (await database.db.$count(postsHandledMessages)) === 3);
  assert.deepEqual(await commentCounts(), [3]);
});

test("the migrations save a message for each account that already exists", async () => {
  const [alice] = await database.db.insert(users).values({ username: "alice", role: "user" }).returning();
  for (const name of ["0003_author_names", "0004_comments"]) {
    await database.db.delete(usersOutbox);
    const migration = await readFile(`db/migrations/${name}.sql`, "utf8");
    await database.db.execute(sql.raw(migration.split("--> statement-breakpoint").at(-1)!));

    const [message] = await database.db.select().from(usersOutbox);
    assert.equal(message?.channel, "users.created", name);
    assert.deepEqual(message?.payload, { id: alice!.id, username: "alice" }, name);
  }
});

test(
  "the comments service uses the newest name when old messages have the same user ID",
  { timeout: 15_000 },
  async () => {
    const broker = await start(CommentsWorkerService);
    for (const username of ["old-name", "alice"]) await broker.sendToChannel("users.created", { id: 1, username });
    await broker.sendToChannel("users.created", { id: 2, username: "bob" });
    await until(async () => (await database.db.$count(commentAuthors)) === 2);
    assert.deepEqual(await database.db.select().from(commentAuthors).orderBy(asc(commentAuthors.id)), [
      { id: 1, username: "alice" },
      { id: 2, username: "bob" },
    ]);
  },
);
