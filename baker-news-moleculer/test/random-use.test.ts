import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { eq } from "drizzle-orm";
import * as fc from "fast-check";
import type { ServiceBroker } from "moleculer";
import { connect } from "nats";

import { listFailedMessages } from "#messages/failed.ts";
import { natsUrl } from "#moleculer.config.ts";
import { call, type Messages } from "#services/actions.ts";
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

import { text, vote } from "./helpers/arbitraries.ts";
import { isCommentListCurrent, isPostListCurrent, startNode } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";
import { deleteStreams } from "./helpers/nats.ts";

// Uses the services in a random order, and keeps a simple record of what it did. In the end both must agree.
// fast-check makes up the steps. When a run fails, it looks for fewer and simpler steps that fail too
const RUNS = Number(process.env.RANDOM_USE_RUNS ?? 8);
const SEED = Number(process.env.RANDOM_USE_SEED ?? randomInt(2 ** 31));
const PATH = process.env.RANDOM_USE_PATH;
const REPLAY = process.env.RANDOM_USE_REPLAY;
const MAX_STEPS = 200; // in one run, including the ones that are not possible at that moment
const RUN_TIME_LIMIT = 60_000;
const SIMPLER_RUN_TIME_LIMIT = 20_000; // shorter, because a lost message makes every failing run wait for its limit
// How long it looks for fewer steps after a failure, in seconds. Repeating a failure needs no search
const SIMPLIFY = Number(process.env.RANDOM_USE_SIMPLIFY ?? (PATH ? 0 : 120));

const MARKER_ID = 2 ** 31 - 1; // for messages that mark the end of the others, and belong to no user or post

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
type PostRecord = { title: string; url: string; authorId: number; votes: Votes };
type CommentRecord = { postId: number; parentId: number | null; content: string; authorId: number; votes: Votes };

const as = (id: number) => ({ meta: { user: { id } } });
const scoreOf = (votes: Votes) => [...votes.values()].reduce((score, type) => score + voteValues[type], 0);

/** Chooses one of the items that exist at that moment. */
const pick = <Item>(items: Iterable<Item>, choice: number) => {
  const all = [...items];
  return all[choice % all.length]!;
};

/** The record of what one run did. */
class Model {
  users = new Map<number, string>();
  posts = new Map<number, PostRecord>();
  comments = new Map<number, CommentRecord>();
  running = new Set<ServiceName>(serviceNames);
  /** Messages that can be sent again when newer ones have arrived. */
  postMessages: Messages["posts.changed"][] = [];
  commentMessages: Messages["comments.changed"][] = [];

  commentsOf(postId: number) {
    return [...this.comments].filter(([, comment]) => comment.postId === postId);
  }
}

/** The services of one run, each on a node of its own, with their own database and NATS namespace. */
class App {
  namespace = `test-${randomUUID()}`;
  deadline: number;
  steps: string[] = [];
  database!: Awaited<ReturnType<typeof createTestDatabase>>;
  caller!: ServiceBroker;
  nodes = new Map<ServiceName, ServiceBroker>();

  constructor(timeLimit: number) {
    this.deadline = Date.now() + timeLimit;
  }

  async start() {
    this.database = await createTestDatabase();
    const starting = startNode(this.namespace, this.database.url);
    // Together, because messages can only be sent once a service has listened to their channel
    await Promise.all([
      starting.then((caller) => (this.caller = caller)),
      ...serviceNames.map((n) => this.startNode(n)),
    ]);
    await this.waitForNodes();
  }

  async stop() {
    await Promise.all([this.caller, ...this.nodes.values()].map((broker) => broker?.stop()));
    await deleteStreams(this.namespace);
    await this.database?.drop();
  }

  async startServices(...names: ServiceName[]) {
    await Promise.all(names.map((name) => this.startNode(name)));
    await this.waitForNodes();
  }

  async stopService(name: ServiceName) {
    const node = this.nodes.get(name)!;
    this.nodes.delete(name);
    await node.stop();
  }

  private async startNode(name: ServiceName) {
    this.nodes.set(name, await startNode(this.namespace, this.database.url, services[name]));
  }

  /** A new comment needs the posts service, and a correction needs the comments service, so all nodes must know all. */
  private async waitForNodes() {
    const running = [...this.nodes.keys()];
    await Promise.all([this.caller, ...this.nodes.values()].map((node) => node.waitForServices(running, 10_000, 20)));
  }

  /** Waits until a check passes, or fails at the time limit. */
  async until(what: string, check: () => Promise<boolean>) {
    while (!(await check())) {
      if (Date.now() > this.deadline) throw new Error(`Reached the time limit while waiting until ${what}`);
      await setTimeout(50);
    }
  }
}

type Step<Input> = {
  name: string;
  /** How often it is chosen, compared with the others. */
  weight: number;
  /** The random input. Numbers choose one of the users, posts or comments that exist when the step runs. */
  input: { [Key in keyof Input]: fc.Arbitrary<Input[Key]> };
  /** The services that have to run. */
  needs: ServiceName[];
  isPossible?: (model: Model) => boolean;
  /** Returns what it did. */
  run: (model: Model, app: App, input: Input) => Promise<string>;
};

/** Makes the step known to fast-check, as often as its weight says. */
function step<Input>({ name, weight, input, needs, isPossible, run }: Step<Input>) {
  // Not simplified, so that all the time goes into finding fewer steps
  const inputs = fc.noShrink(fc.record(input, { noNullPrototype: true }));
  const command = inputs.map((values): fc.AsyncCommand<Model, App> => {
    let description = "not finished";
    return {
      check: (model) => needs.every((name) => model.running.has(name)) && (isPossible?.(model) ?? true),
      async run(model, app) {
        if (Date.now() > app.deadline) throw new Error("Reached the time limit");
        const index = app.steps.push(`${name} ${fc.stringify(values)} (not finished)`) - 1;
        description = await run(model, app, values as Input);
        app.steps[index] = description;
      },
      toString: () => description,
    };
  });
  return Array.from({ length: weight }, () => command);
}

const choice = fc.nat(99);
const hasUsers = ({ users }: Model) => users.size > 0;
const hasPosts = ({ posts }: Model) => posts.size > 0;
const hasComments = ({ comments }: Model) => comments.size > 0;

// Short, so that a failure is easy to read. test/action-inputs.test.ts tries harder texts
const isPlainText = (value: string) => /^[\P{Cc}\t\n\r]*$/u.test(value.trim());
const shortText = (minLength: number) =>
  text({ minLength, maxLength: 20 }).filter((value) => value.trim().length >= minLength && isPlainText(value));
const title = shortText(5);
const content = shortText(1);
const url = fc.webUrl({ withFragments: true, withQueryParameters: true, size: "small" });
/** The text as the services should save it. PostgreSQL can't store half of an emoji, and gets a "�" instead. */
const saved = (value: string) => value.trim().toWellFormed();

const steps = [
  step({
    name: "sign in",
    weight: 3,
    // Mostly names from a few letters, so that some are the same or differ only in their letter case
    input: { username: fc.oneof(fc.stringMatching(/^[abAB]{3}$/), fc.stringMatching(/^[a-zA-Z0-9_.-]{3,32}$/)) },
    needs: ["users"],
    async run({ users }, { caller }, { username }) {
      const known = [...users].find(([, name]) => name.toLowerCase() === username.toLowerCase());
      const user = await call(caller, "users.signIn", { username });
      if (known) assert.deepEqual(user, { id: known[0], username: known[1] }, "signed in as somebody else");
      else assert.ok(!users.has(user.id) && user.username === username, `${username} got the account of somebody else`);
      users.set(user.id, user.username);
      return `${username} signs in as user ${user.id}`;
    },
  }),
  step({
    name: "submit a post",
    weight: 2,
    input: { author: choice, title, url },
    needs: ["posts"],
    isPossible: hasUsers,
    async run({ users, posts }, { caller }, { author, title, url }) {
      const [authorId] = pick(users, author);
      const { id } = await call(caller, "posts.create", { title, url }, as(authorId));
      posts.set(id, { title: saved(title), url: new URL(url).href, authorId, votes: new Map() });
      return `user ${authorId} submits post ${id} with the title ${JSON.stringify(title)} and the link ${url}`;
    },
  }),
  step({
    name: "vote on a post",
    weight: 6,
    input: { post: choice, user: choice, vote },
    needs: ["posts"],
    isPossible: hasPosts,
    async run({ users, posts }, { caller }, input) {
      const [id, { votes }] = pick(posts, input.post);
      const [userId] = pick(users, input.user);
      const result = await call(caller, "posts.vote", { id, vote: input.vote }, as(userId));
      votes.set(userId, input.vote);
      assert.equal(result.score, scoreOf(votes), `wrong score after user ${userId} votes ${input.vote} on post ${id}`);
      return `user ${userId} votes ${input.vote} on post ${id}`;
    },
  }),
  step({
    name: "vote on a comment",
    weight: 6,
    input: { comment: choice, user: choice, vote },
    needs: ["comments"],
    isPossible: hasComments,
    async run({ users, comments }, { caller }, input) {
      const [id, { votes }] = pick(comments, input.comment);
      const [userId] = pick(users, input.user);
      const result = await call(caller, "comments.vote", { id, vote: input.vote }, as(userId));
      votes.set(userId, input.vote);
      assert.equal(
        result.score,
        scoreOf(votes),
        `wrong score after user ${userId} votes ${input.vote} on comment ${id}`,
      );
      return `user ${userId} votes ${input.vote} on comment ${id}`;
    },
  }),
  step({
    name: "several votes",
    weight: 2,
    input: {
      kind: fc.constantFrom("posts", "comments"),
      item: choice,
      votes: fc.array(vote, { minLength: 2, maxLength: 20, size: "max" }),
    },
    needs: ["posts", "comments"],
    isPossible: hasComments,
    async run({ users, posts, comments }, { caller }, { kind, item, votes: types }) {
      const [id, { votes }] = pick<[number, { votes: Votes }]>(kind === "posts" ? posts : comments, item);
      const voters = [...users.keys()].slice(0, types.length);
      const newVotes = voters.map((userId, i) => ({ userId, vote: types[i]! }));
      await Promise.all(newVotes.map(({ userId, vote }) => call(caller, `${kind}.vote`, { id, vote }, as(userId))));
      for (const { userId, vote } of newVotes) votes.set(userId, vote);
      const list = newVotes.map(({ userId, vote }) => `user ${userId} ${vote}`).join(", ");
      return `several vote at the same time in ${kind}, on ${id}: ${list}`;
    },
  }),
  step({
    name: "comment",
    weight: 6,
    input: { post: choice, author: choice, content },
    needs: ["posts", "comments"],
    isPossible: hasPosts,
    async run(model, { caller }, { post, author, content }) {
      const [postId] = pick(model.posts, post);
      const [authorId] = pick(model.users, author);
      const { id } = await call(caller, "comments.create", { postId, content }, as(authorId));
      model.comments.set(id, { postId, parentId: null, content: saved(content), authorId, votes: new Map() });
      return `user ${authorId} writes comment ${id} on post ${postId}: ${JSON.stringify(content)}`;
    },
  }),
  step({
    name: "reply",
    weight: 6,
    input: { parent: choice, author: choice, content },
    needs: ["comments"], // the posts service can be down, and counts the reply later
    isPossible: hasComments,
    async run(model, { caller }, { parent, author, content }) {
      const [parentId, { postId }] = pick(model.comments, parent);
      const [authorId] = pick(model.users, author);
      const { id } = await call(caller, "comments.create", { postId, parentId, content }, as(authorId));
      model.comments.set(id, { postId, parentId, content: saved(content), authorId, votes: new Map() });
      return `user ${authorId} writes comment ${id} as a reply to comment ${parentId}: ${JSON.stringify(content)}`;
    },
  }),
  step({
    name: "send a message about a user again",
    weight: 1,
    input: { user: choice },
    needs: [],
    isPossible: hasUsers,
    async run({ users }, { caller }, { user }) {
      const [id, username] = pick(users, user);
      await caller.sendToChannel("users.created", { id, username });
      return `the message about the new user ${id} is sent again`;
    },
  }),
  step({
    name: "send a message about a new comment again",
    weight: 1,
    input: { comment: choice },
    needs: [],
    isPossible: hasComments,
    async run({ comments }, { caller }, { comment }) {
      const [id, { postId }] = pick(comments, comment);
      await caller.sendToChannel("comments.created", { id, postId });
      return `the message about the new comment ${id} is sent again`;
    },
  }),
  step({
    name: "send a message about a post again",
    weight: 1,
    input: { post: choice, message: choice },
    needs: [],
    isPossible: hasPosts,
    async run({ posts, postMessages }, { caller, database }, input) {
      const [id] = pick(posts, input.post);
      const [post] = await database.db.select().from(postsTable).where(eq(postsTable.id, id));
      postMessages.push({ ...post!, createdAt: post!.createdAt.toISOString() });
      const message = pick(postMessages, input.message); // the one from now, or an older one
      await caller.sendToChannel("posts.changed", message);
      return `the message about version ${message.version} of post ${message.id} is sent again`;
    },
  }),
  step({
    name: "send a message about a changed comment again",
    weight: 1,
    input: { comment: choice, message: choice },
    needs: [],
    isPossible: hasComments,
    async run({ comments, commentMessages }, { caller, database }, input) {
      const [id] = pick(comments, input.comment);
      const [comment] = await database.db.select().from(commentsTable).where(eq(commentsTable.id, id));
      commentMessages.push({ ...comment!, createdAt: comment!.createdAt.toISOString() });
      const message = pick(commentMessages, input.message); // the one from now, or an older one
      await caller.sendToChannel("comments.changed", message);
      return `the message about version ${message.version} of comment ${message.id} is sent again`;
    },
  }),
  step({
    name: "stop a service",
    weight: 1,
    input: { service: choice },
    needs: [],
    isPossible: ({ running }) => running.size > 0,
    async run({ running }, app, { service }) {
      const name = pick(running, service);
      running.delete(name);
      await app.stopService(name);
      return `${name} stops`;
    },
  }),
  step({
    name: "start a service",
    weight: 3, // or most of them would be stopped most of the time
    input: { service: choice },
    needs: [],
    isPossible: ({ running }) => running.size < serviceNames.length,
    async run({ running }, app, { service }) {
      const stopped = serviceNames.filter((name) => !running.has(name));
      const name = pick(stopped, service);
      await app.startServices(name);
      running.add(name);
      return `${name} starts`;
    },
  }),
].flat();

/** These repair wrong data, so they could hide a lost message. Only half of the runs have them. */
const repairs = [
  step({
    name: "rebuild the comment list",
    weight: 1,
    input: {},
    needs: ["comments"],
    async run({ comments }, { caller }) {
      assert.equal((await call(caller, "comments.rebuildList", {})).comments, comments.size);
      return "the comment list is rebuilt";
    },
  }),
  step({
    name: "rebuild the post list",
    weight: 1,
    input: {},
    needs: ["posts"],
    async run({ posts }, { caller }) {
      assert.equal((await call(caller, "posts.rebuildList", {})).posts, posts.size);
      return "the post list is rebuilt";
    },
  }),
  step({
    name: "correct the comment counts",
    weight: 1,
    input: {},
    needs: ["posts--worker", "comments"],
    async run(_model, { caller }) {
      const { corrected } = await call(caller, "posts--worker.correctCommentCounts", {});
      return `the comment counts are checked, which corrects ${corrected}`;
    },
  }),
].flat();

/** Starts what is stopped, and waits until every message has been handled. */
async function settle(app: App) {
  await app.startServices(...serviceNames.filter((name) => !app.nodes.has(name)));
  const { db } = app.database;
  await app.until("all messages are sent", async () => {
    return (await db.$count(usersOutbox)) + (await db.$count(commentsOutbox)) === 0;
  });

  // Each service handles the messages of a channel in order, so the others are done when it has handled these
  await app.caller.sendToChannel("users.created", { id: MARKER_ID, username: "marker" });
  await app.caller.sendToChannel("comments.created", { id: MARKER_ID, postId: MARKER_ID });
  await app.until("all messages are handled", async () => {
    const handled = await Promise.all([
      db.$count(authors, eq(authors.id, MARKER_ID)),
      db.$count(commentAuthors, eq(commentAuthors.id, MARKER_ID)),
      db.$count(postsHandledMessages, eq(postsHandledMessages.messageId, MARKER_ID)),
    ]);
    return handled.every((count) => count === 1);
  });
  await app.until("the post list is up to date", () => isPostListCurrent(db));
  await app.until("the comment list is up to date", () => isCommentListCurrent(db));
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

async function checkPosts(model: Model, { caller }: App, userId: number) {
  const listed = await loadAll<Post>(async (page) => {
    const { posts, hasMore } = await call(caller, "posts.list", { page }, as(userId));
    return { items: posts, hasMore };
  });
  assertSorted(listed, "posts");
  assert.deepEqual(
    listed.toSorted(byId).map(({ createdAt: _createdAt, scoreVersion: _scoreVersion, ...post }) => post),
    [...model.posts].map(([id, { title, url, authorId, votes }]) => ({
      id,
      title,
      url,
      score: scoreOf(votes),
      commentCount: model.commentsOf(id).length,
      author: { id: authorId, username: model.users.get(authorId) },
      vote: votes.get(userId) ?? "none",
    })),
  );
}

async function checkComments(model: Model, { caller }: App, postId: number, userId: number) {
  const listed = await loadAll<Comment>(async (page) => {
    const { comments, hasMore } = await call(caller, "comments.list", { postId, page }, as(userId));
    return { items: comments, hasMore };
  });
  const depthOf = (parentId: number | null): number =>
    parentId === null ? 0 : 1 + depthOf(model.comments.get(parentId)!.parentId);
  assert.deepEqual(
    listed.toSorted(byId).map(({ createdAt: _createdAt, ...comment }) => comment),
    model.commentsOf(postId).map(([id, { parentId, content, authorId, votes }]) => ({
      id,
      parentId,
      depth: depthOf(parentId),
      content,
      score: scoreOf(votes),
      author: { id: authorId, username: model.users.get(authorId) },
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

/** Compares everything that the services return with the record, as one of the users. */
async function checkEverything(model: Model, app: App, viewer: number) {
  await settle(app);
  const userId = model.users.size > 0 ? pick(model.users.keys(), viewer) : 1;
  await checkPosts(model, app, userId);
  for (const postId of model.posts.keys()) await checkComments(model, app, postId, userId);

  const nats = await connect({ servers: natsUrl });
  try {
    assert.deepEqual(await listFailedMessages(nats, app.namespace), [], "the services could not handle these messages");
  } finally {
    await nats.close();
  }
}

/** Explains which steps failed, and how to repeat them. */
const explainFailure: fc.Plugin<[Iterable<fc.AsyncCommand<Model, App>>, number]> = () => ({
  onAllRunsComplete({ failed, seed, counterexample, counterexamplePath, errorInstance }) {
    if (!failed || !counterexample) return;
    // Empty if it has not looked for fewer steps
    const replay = /replayPath="(.+)"/.exec(fc.stringify(counterexample))?.[1] ?? ":";
    const settings = [`RANDOM_USE_SEED=${seed}`, `RANDOM_USE_PATH=${counterexamplePath}`];
    if (replay !== ":") settings.push(`RANDOM_USE_REPLAY=${replay}`);
    const { message, cause } = errorInstance as Error;
    throw new Error(`${message}\nRepeat them with: ${settings.join(" ")} node --test test/random-use.test.ts`, {
      cause,
    });
  },
});

const timeout = (RUNS + 1) * RUN_TIME_LIMIT + SIMPLIFY * 1_000; // only for a step that never ends
test("the services agree with a record of random use", { timeout }, async () => {
  const constraints = { maxCommands: MAX_STEPS, size: "max", replayPath: REPLAY } as const;
  // Without `noBias`, most runs would have only a few steps
  const someSteps = fc.noBias(
    fc.oneof(fc.commands(steps, constraints), fc.commands([...steps, ...repairs], constraints)),
  );
  let firstFailure = Infinity;
  let runs = 0;

  const agrees = fc.property(someSteps, choice, async (commands, viewer) => {
    // Every simpler version that passes from now on makes fast-check stop with the simplest one it has found
    if (Date.now() > firstFailure + SIMPLIFY * 1_000) return;
    // If the repeated steps pass, fast-check would go on with the other versions of them
    if (runs++ > 0 && PATH && SIMPLIFY === 0) return;
    const app = new App(firstFailure === Infinity ? RUN_TIME_LIMIT : SIMPLER_RUN_TIME_LIMIT);
    try {
      await app.start();
      const model = new Model();
      await fc.asyncModelRun(() => ({ model, real: app }), commands);
      await checkEverything(model, app, viewer);
    } catch (cause) {
      firstFailure = Math.min(firstFailure, Date.now());
      const list = app.steps.map((description, i) => `${i + 1}. ${description}`).join("\n");
      throw new Error(`The services don't agree with the record after these steps:\n${list || "(none)"}`, { cause });
    } finally {
      await app.stop();
    }
  });
  await fc.assert(agrees, {
    seed: SEED,
    path: PATH,
    numRuns: RUNS,
    endOnFailure: SIMPLIFY === 0,
    plugins: [explainFailure],
  });
});
