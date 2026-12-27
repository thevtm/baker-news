import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { sql } from "drizzle-orm";

import { posts } from "../services/posts/schema.ts";
import { users } from "../services/users/schema.ts";
import { addPost } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";
import { findFreePort } from "./helpers/web.ts";

// Runs `pnpm run start`, which finds and starts the services in another way than the other tests
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ChildProcess;
let closed: Promise<unknown>;
let output = "";
let url: string;

before(async () => {
  database = await createTestDatabase();
  const [author] = await database.db.insert(users).values({ username: "alice", role: "user" }).returning();
  await addPost(database.db, { authorId: author!.id, title: "Fresh bread" });

  const port = await findFreePort();
  url = `http://localhost:${port}`;
  app = spawn("pnpm", ["run", "start"], {
    env: {
      ...process.env,
      PORT: String(port),
      NAMESPACE: `test-${randomUUID()}`,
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

test("a page fails after 5 seconds when the database is stuck", { timeout: 15_000 }, async () => {
  await database.db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${posts} in access exclusive mode`);
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    assert.equal(response.status, 500);
    assert.match(await response.text(), /Something went wrong/);
  });
  // It works again afterwards
  assert.equal((await fetch(url)).status, 200);
});
