import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { Faker, en } from "@faker-js/faker";
import { eq } from "drizzle-orm";
import type { ServiceBroker } from "moleculer";
import { connect } from "nats";

import { listFailedMessages } from "#messages/failed.ts";
import { natsUrl } from "#moleculer.config.ts";
import { call } from "#services/actions.ts";
import CommentsWorkerService from "#services/comments/comments--worker.service.ts";
import CommentsService from "#services/comments/comments.service.ts";
import type { Comment } from "#services/comments/index.ts";
import { commentAuthors, comments as commentsTable, commentsOutbox } from "#services/comments/schema.ts";
import type { Post } from "#services/posts/index.ts";
import PostsWorkerService from "#services/posts/posts--worker.service.ts";
import PostsService from "#services/posts/posts.service.ts";
import { authors, posts as postsTable, postsHandledMessages } from "#services/posts/schema.ts";
import { usersOutbox } from "#services/users/schema.ts";
import UsersWorkerService from "#services/users/users--worker.service.ts";
import UsersService from "#services/users/users.service.ts";
import type { Vote } from "#services/vote.ts";

import { isCommentListCurrent, isPostListCurrent, startNode } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";
import { deleteStreams } from "./helpers/nats.ts";

// Uses the services in a random order, and keeps a simple record of what it did. In the end both must agree
const STEPS = Number(process.env.RANDOM_USE_STEPS ?? 300);
const SEED = Number(process.env.RANDOM_USE_SEED ?? randomInt(2 ** 31));
const TIME_LIMIT = 60_000 + STEPS * 200;

let nextMarkerId = 2 ** 31 - 1; // for messages that mark the end of the others, and belong to no user or post

const services = {
  users: UsersService,
  "users--worker": UsersWorkerService,
  posts: PostsService,
  "posts--worker": PostsWorkerService,
  comments: CommentsService,
  "comments--worker": CommentsWorkerService,
};
type ServiceName = keyof typeof services;
const serviceNames = Object.keys(services) as ServiceName[];

const voteValues = { up: 1, none: 0, down: -1 };
type Votes = Map<number, Vote>; // by user ID
type PostRecord = { title: string; authorId: number; votes: Votes };
type CommentRecord = { postId: number; parentId: number | null; content: string; authorId: number; votes: Votes };

const random = new Faker({ locale: en, seed: SEED });
const pick = <T>(items: Iterable<T>) => random.helpers.arrayElement([...items]);
const pickVote = () => pick<Vote>(["up", "down", "none"]);

const namespace = `test-${randomUUID()}`;
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let caller: ServiceBroker;
const nodes = new Map<ServiceName, ServiceBroker>();

const users = new Map<number, string>();
const posts = new Map<number, PostRecord>();
const comments = new Map<number, CommentRecord>();
const steps: string[] = [];
let lastStep: Promise<unknown> = Promise.resolve();
let deadline = Infinity;

before(async () => {
  database = await createTestDatabase();
  caller = await startNode(namespace, database.url);
  // Together, because messages can only be sent once a service has listened to their channel
  await Promise.all(serviceNames.map(startService));
});

after(async () => {
  await lastStep.catch(() => {}); // it can still be starting a service
  await Promise.all([caller, ...nodes.values()].map((broker) => broker?.stop()));
  await deleteStreams(namespace);
  await database?.drop();
});

async function startService(name: ServiceName) {
  const node = await startNode(namespace, database.url, services[name]);
  nodes.set(name, node);
  await caller.waitForServices(name, 10_000, 20);
  // A new comment needs the posts service, and a correction needs the comments service
  const running = [...nodes.keys()];
  await Promise.all([...nodes.values()].map((other) => other.waitForServices(running, 10_000, 20)));
}

async function stopService(name: ServiceName) {
  const node = nodes.get(name)!;
  nodes.delete(name);
  await node.stop();
}

const as = (id: number) => ({ meta: { user: { id } } });

/** Waits until a check passes, or fails at the time limit. */
async function until(what: string, check: () => Promise<boolean>) {
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Reached the time limit while waiting until ${what}`);
    await setTimeout(50);
  }
}

type Action = {
  name: string;
  /** How often it is chosen, compared with the others. */
  weight: number;
  /** The services that have to run. */
  needs: ServiceName[];
  isPossible?: () => boolean;
  run: () => Promise<string>;
};

const actions: Action[] = [
  {
    name: "sign in",
    weight: 2,
    needs: ["users"],
    async run() {
      const isKnown = users.size > 0 && random.datatype.boolean();
      const username = isKnown ? pick(users.values()) : `user-${users.size + 1}`;
      const user = await call(caller, "users.signIn", {
        username: random.datatype.boolean() ? username : username.toUpperCase(),
      });
      if (isKnown) assert.equal(user.username, username, "signed in as somebody else");
      users.set(user.id, user.username);
      return `sign in as ${user.username}`;
    },
  },
  {
    name: "submit a post",
    weight: 2,
    needs: ["posts"],
    isPossible: () => users.size > 0,
    async run() {
      const authorId = pick(users.keys());
      const title = `Post ${posts.size + 1}`;
      const { id } = await call(caller, "posts.create", { title, url: "https://example.com" }, as(authorId));
      posts.set(id, { title, authorId, votes: new Map() });
      return `user ${authorId} submits post ${id}`;
    },
  },
  {
    name: "vote on a post",
    weight: 6,
    needs: ["posts"],
    isPossible: () => posts.size > 0,
    async run() {
      const [id, { votes }] = pick(posts);
      const userId = pick(users.keys());
      const vote = pickVote();
      const result = await call(caller, "posts.vote", { id, vote }, as(userId));
      votes.set(userId, vote);
      assert.equal(result.score, scoreOf(votes), `wrong score after voting on post ${id}`);
      return `user ${userId} votes ${vote} on post ${id}`;
    },
  },
  {
    name: "vote on a comment",
    weight: 6,
    needs: ["comments"],
    isPossible: () => comments.size > 0,
    async run() {
      const [id, { votes }] = pick(comments);
      const userId = pick(users.keys());
      const vote = pickVote();
      const result = await call(caller, "comments.vote", { id, vote }, as(userId));
      votes.set(userId, vote);
      assert.equal(result.score, scoreOf(votes), `wrong score after voting on comment ${id}`);
      return `user ${userId} votes ${vote} on comment ${id}`;
    },
  },
  {
    name: "everyone votes",
    weight: 2,
    needs: ["posts", "comments"],
    isPossible: () => comments.size > 0,
    async run() {
      const kind = pick(["posts", "comments"] as const);
      const [id, { votes }] = pick<[number, { votes: Votes }]>(kind === "posts" ? posts : comments);
      const newVotes = [...users.keys()].map((userId) => ({ userId, vote: pickVote() }));
      await Promise.all(newVotes.map(({ userId, vote }) => call(caller, `${kind}.vote`, { id, vote }, as(userId))));
      for (const { userId, vote } of newVotes) votes.set(userId, vote);
      return `everyone votes at the same time in ${kind}, on ${id}`;
    },
  },
  {
    name: "comment",
    weight: 6,
    needs: ["posts", "comments"],
    isPossible: () => posts.size > 0,
    async run() {
      const postId = pick(posts.keys());
      return `comment ${await addComment(postId, null)} on post ${postId}`;
    },
  },
  {
    name: "reply",
    weight: 6,
    needs: ["comments"], // the posts service can be down, and counts the reply later
    isPossible: () => comments.size > 0,
    async run() {
      const [parentId, { postId }] = pick(comments);
      return `comment ${await addComment(postId, parentId)} replies to ${parentId} on post ${postId}`;
    },
  },
  {
    name: "send a message again",
    weight: 2,
    needs: [],
    isPossible: () => comments.size > 0,
    async run() {
      if (random.datatype.boolean()) {
        const [id, username] = pick(users);
        await caller.sendToChannel("users.created", { id, username });
        return `the message about user ${id} is sent again`;
      }
      const [id, { postId }] = pick(comments);
      await caller.sendToChannel("comments.created", { id, postId });
      return `the message about comment ${id} is sent again`;
    },
  },
  {
    name: "send a message about a post again",
    weight: 1,
    needs: [],
    isPossible: () => posts.size > 0,
    async run() {
      const [post] = await database.db
        .select()
        .from(postsTable)
        .where(eq(postsTable.id, pick(posts.keys())));
      await caller.sendToChannel("posts.changed", { ...post!, createdAt: post!.createdAt.toISOString() });
      return `the message about version ${post!.version} of post ${post!.id} is sent again`;
    },
  },
  {
    name: "send a message about a changed comment again",
    weight: 1,
    needs: [],
    isPossible: () => comments.size > 0,
    async run() {
      const [comment] = await database.db
        .select()
        .from(commentsTable)
        .where(eq(commentsTable.id, pick(comments.keys())));
      await caller.sendToChannel("comments.changed", { ...comment!, createdAt: comment!.createdAt.toISOString() });
      return `the message about version ${comment!.version} of comment ${comment!.id} is sent again`;
    },
  },
  {
    name: "rebuild the comment list",
    weight: 1,
    needs: ["comments"],
    isPossible: () => steps.length > STEPS / 2, // as for the corrections below
    async run() {
      const { comments: count } = await call(caller, "comments.rebuildList", {});
      assert.equal(count, comments.size);
      return "rebuild the comment list";
    },
  },
  {
    name: "rebuild the post list",
    weight: 1,
    needs: ["posts"],
    isPossible: () => steps.length > STEPS / 2, // as for the corrections below
    async run() {
      const { posts: count } = await call(caller, "posts.rebuildList", {});
      assert.equal(count, posts.size);
      return "rebuild the post list";
    },
  },
  {
    name: "correct the comment counts",
    weight: 1,
    needs: ["posts--worker", "comments"],
    // Corrections would hide lost messages, so the first half has none
    isPossible: () => steps.length > STEPS / 2,
    async run() {
      const { corrected } = await call(caller, "posts--worker.correctCommentCounts", {});
      return `check the comment counts, which corrects ${corrected}`;
    },
  },
  {
    name: "start or stop a service",
    weight: 2,
    needs: [],
    async run() {
      const name = pick(serviceNames);
      if (nodes.has(name)) {
        await stopService(name);
        return `stop ${name}`;
      }
      await startService(name);
      return `start ${name}`;
    },
  },
];

async function addComment(postId: number, parentId: number | null) {
  const authorId = pick(users.keys());
  const content = `Comment ${comments.size + 1}`;
  const input = { postId, parentId: parentId ?? undefined, content };
  const { id } = await call(caller, "comments.create", input, as(authorId));
  comments.set(id, { postId, parentId, content, authorId, votes: new Map() });
  return id;
}

const scoreOf = (votes: Votes) => [...votes.values()].reduce((score, vote) => score + voteValues[vote], 0);
const commentsOf = (postId: number) => [...comments].filter(([, comment]) => comment.postId === postId);

/** Starts what is stopped, and waits until every message has been handled. */
async function settle() {
  for (const name of serviceNames) if (!nodes.has(name)) await startService(name);
  const { db } = database;
  await until("all messages are sent", async () => {
    return (await db.$count(usersOutbox)) + (await db.$count(commentsOutbox)) === 0;
  });

  // Each service handles the messages of a channel in order, so the others are done when it has handled these
  const id = nextMarkerId--;
  await caller.sendToChannel("users.created", { id, username: "marker" });
  await caller.sendToChannel("comments.created", { id, postId: id });
  await until("all messages are handled", async () => {
    const handled = await Promise.all([
      db.$count(authors, eq(authors.id, id)),
      db.$count(commentAuthors, eq(commentAuthors.id, id)),
      db.$count(postsHandledMessages, eq(postsHandledMessages.messageId, id)),
    ]);
    return handled.every((count) => count === 1);
  });
  await until("the post list is up to date", () => isPostListCurrent(db));
  await until("the comment list is up to date", () => isCommentListCurrent(db));
}

/** Loads every page of a list. */
async function loadAll<Item>(load: (page: number) => Promise<{ items: Item[]; hasMore: boolean }>) {
  const all: Item[] = [];
  for (let page = 1; ; page++) {
    const { items, hasMore } = await load(page);
    all.push(...items);
    if (!hasMore) return all;
  }
}

const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;

/** Checks that items come highest score first, then newest first. IDs go up with time. */
function assertSorted(items: { id: number; score: number }[], name: string) {
  assert.deepEqual(
    items.map(({ id }) => id),
    items.toSorted((a, b) => b.score - a.score || b.id - a.id).map(({ id }) => id),
    `${name} are in the wrong order`,
  );
}

async function checkPosts(userId: number) {
  const listed = await loadAll<Post>(async (page) => {
    const { posts, hasMore } = await call(caller, "posts.list", { page }, as(userId));
    return { items: posts, hasMore };
  });
  assertSorted(listed, "posts");
  assert.deepEqual(
    listed
      .toSorted(byId)
      .map(({ id, title, author, score, vote, commentCount }) => ({ id, title, author, score, vote, commentCount })),
    [...posts].map(([id, { title, authorId, votes }]) => ({
      id,
      title,
      author: { id: authorId, username: users.get(authorId) },
      score: scoreOf(votes),
      vote: votes.get(userId) ?? "none",
      commentCount: commentsOf(id).length,
    })),
  );
}

async function checkComments(postId: number, userId: number) {
  const listed = await loadAll<Comment>(async (page) => {
    const { comments, hasMore } = await call(caller, "comments.list", { postId, page }, as(userId));
    return { items: comments, hasMore };
  });
  const depthOf = (parentId: number | null): number =>
    parentId === null ? 0 : 1 + depthOf(comments.get(parentId)!.parentId);
  assert.deepEqual(
    listed.toSorted(byId).map(({ id, parentId, depth, content, author, score, vote }) => ({
      id,
      parentId,
      depth,
      content,
      author,
      score,
      vote,
    })),
    commentsOf(postId).map(([id, { parentId, content, authorId, votes }]) => ({
      id,
      parentId,
      depth: depthOf(parentId),
      content,
      author: { id: authorId, username: users.get(authorId) },
      score: scoreOf(votes),
      vote: votes.get(userId) ?? "none",
    })),
  );

  for (const [parentId, siblings] of Map.groupBy(listed, (comment) => comment.parentId)) {
    assertSorted(siblings, `replies to ${parentId}`);
  }
  // Going up from a comment to the ones with a lower depth, the first one is its parent
  for (const [index, { id, parentId, depth }] of listed.entries()) {
    const above = listed.slice(0, index).findLast((comment) => comment.depth < depth);
    assert.equal(above?.id ?? null, parentId, `comment ${id} is not below its parent`);
  }
}

async function takeStep() {
  const possible = actions.filter(
    ({ needs, isPossible }) => needs.every((name) => nodes.has(name)) && (isPossible?.() ?? true),
  );
  const { name, run } = random.helpers.weightedArrayElement(
    possible.map((action) => ({ value: action, weight: action.weight })),
  );
  const index = steps.push(`${name} (not finished)`) - 1;
  steps[index] = await run();
}

/** Compares everything that the services return with the record, as one of the users. */
async function checkEverything() {
  await settle();
  const userId = pick(users.keys());
  await checkPosts(userId);
  for (const postId of posts.keys()) await checkComments(postId, userId);
}

// The limit of the test itself is only for a step that never ends. It would not show the steps
test("the services agree with a record of random use", { timeout: TIME_LIMIT + 30_000 }, async () => {
  deadline = Date.now() + TIME_LIMIT;
  try {
    for (let i = 0; i < STEPS; i++) {
      if (Date.now() > deadline) throw new Error("Reached the time limit");
      if (i === Math.floor(STEPS / 2) && users.size > 0) await checkEverything();
      lastStep = takeStep();
      await lastStep;
    }
    await checkEverything();

    const nats = await connect({ servers: natsUrl });
    try {
      assert.deepEqual(await listFailedMessages(nats, namespace), []);
    } finally {
      await nats.close();
    }
  } catch (cause) {
    const first = Math.max(steps.length - 20, 0);
    const lastSteps = steps.slice(first).map((step, i) => `${first + i + 1}. ${step}`);
    const settings = `RANDOM_USE_SEED=${SEED} RANDOM_USE_STEPS=${STEPS}`;
    throw new Error(`Failed with ${settings}, after these steps:\n${lastSteps.join("\n")}`, { cause });
  }
});
