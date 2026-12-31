import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { sql } from "drizzle-orm";

import { call } from "#services/actions.ts";
import { postList } from "#services/posts/schema.ts";
import { users } from "#services/users/schema.ts";

import { addPost, addUser, startNode } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";
import { deleteStreams } from "./helpers/nats.ts";
import { findFreePort } from "./helpers/web.ts";

// Runs `pnpm run start`, which finds and starts the services in another way than the other tests
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const namespace = `test-${randomUUID()}`;
let app: ChildProcess;
let closed: Promise<unknown>;
let output = "";
let url: string;

before(async () => {
  database = await createTestDatabase();
  const authorId = await addUser(database.db, "alice");
  await addPost(database.db, { authorId, title: "Fresh bread" });

  const port = await findFreePort();
  url = `http://localhost:${port}`;
  app = spawn("pnpm", ["run", "start"], {
    env: {
      ...process.env,
      PORT: String(port),
      NAMESPACE: namespace,
      DATABASE_URL: database.url,
      SESSION_SECRET: "test-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true, // in its own process group, so that `after` can stop pnpm and everything it started
  });
  // Emitted when every process that writes to the output has stopped
  closed = once(app, "close");
  for (const stream of [app.stdout!, app.stderr!]) stream.on("data", (data) => (output += data));
});

after(async () => {
  if (app?.pid) {
    try {
      process.kill(-app.pid);
    } catch {} // already stopped
    await closed;
  }
  await deleteStreams(namespace);
  await database?.drop();
});

test("`pnpm run start` starts the services and the web app", { timeout: 30_000 }, async () => {
  let response: Response | null = null;
  while (!response?.ok) {
    if (app.exitCode !== null) throw new Error(`The app stopped:\n${output}`);
    await setTimeout(100);
    response = await fetch(url).catch(() => null);
  }
  const html = await response.text();
  assert.match(html, /Fresh bread/);
  assert.match(html, /alice/);
});

test("the services work without the invariant checks", { timeout: 15_000 }, async () => {
  const caller = await startNode(namespace, database.url);
  try {
    await caller.waitForServices(["users", "posts", "comments"], 5_000);

    const user = await call(caller, "users.signIn", { username: "bob" });
    const options = { meta: { user: { id: user.id } } };
    const post = await call(caller, "posts.create", { title: "Rye bread", url: "https://example.com" }, options);
    assert.equal((await call(caller, "posts.vote", { id: post.id, vote: "up" }, options)).vote, "up");
    const comment = await call(caller, "comments.create", { postId: post.id, content: "Tasty" }, options);
    assert.equal((await call(caller, "comments.vote", { id: comment.id, vote: "up" }, options)).vote, "up");

    // Makes a check fail, to see that it is gone: PostgreSQL now ignores new users, so there is no user to return
    await database.db.execute(sql`
      create function ignore_row() returns trigger language plpgsql as 'begin return null; end';
      create trigger ignore_new_users before insert on ${users} for each row execute function ignore_row();
    `);
    assert.equal(await call(caller, "users.signIn", { username: "carol" }), undefined);
  } finally {
    await caller.stop();
  }
});

test("a page fails after 5 seconds when the database is stuck", { timeout: 15_000 }, async () => {
  await database.db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${postList} in access exclusive mode`);
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    assert.equal(response.status, 500);
    assert.match(await response.text(), /Something went wrong/);
  });
  // It works again afterwards
  assert.equal((await fetch(url)).status, 200);
});
