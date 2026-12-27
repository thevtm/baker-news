import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import { after, afterEach, before, beforeEach, test } from "node:test";

import type { ServiceBroker } from "moleculer";
import { type Browser, chromium, type Page } from "playwright";

import { natsUrl } from "../moleculer.config.ts";
import PostsService from "../services/posts/posts.service.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { users } from "../services/users/schema.ts";
import UsersService from "../services/users/users.service.ts";
import { addPost, startBrokerWith } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";

// Runs the built web app in its own process, as in production, and uses it in a real browser.
// A new namespace keeps it apart from the services of the running app.
const namespace = `test-${randomUUID()}`;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let services: ServiceBroker;
let web: ChildProcess;
let url: string;
let browser: Browser;
let page: Page;
let authorId: number;

async function findFreePort() {
  const server = createServer().listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

async function waitUntilReady() {
  for (;;) {
    if (web.exitCode !== null) throw new Error("The web app stopped");
    const response = await fetch(url).catch(() => null);
    if (response) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

before(
  async () => {
    database = await createTestDatabase();
    const transporter = { type: "NATS", options: { url: natsUrl } } as const;
    services = await startBrokerWith({ namespace, transporter }, database.url, PostsService, UsersService);

    const port = await findFreePort();
    url = `http://localhost:${port}`;
    web = spawn("node_modules/.bin/srvx", ["serve", "--prod", "--static", "../client", "dist/server/server.js"], {
      cwd: "web",
      env: { ...process.env, PORT: String(port), NAMESPACE: namespace, SESSION_SECRET: "test-secret" },
      stdio: ["ignore", "ignore", "inherit"],
    });
    [browser] = await Promise.all([chromium.launch(), waitUntilReady()]);
  },
  { timeout: 30_000 },
);

after(async () => {
  await browser?.close();
  if (web?.exitCode === null) {
    web.kill();
    await once(web, "exit");
  }
  await services?.stop();
  await database?.drop();
});

beforeEach(async () => {
  await database.db.delete(postVotes);
  await database.db.delete(posts);
  await database.db.delete(users);
  const [author] = await database.db.insert(users).values({ username: "author", role: "user" }).returning();
  authorId = author!.id;
  page = await browser.newPage();
  page.setDefaultTimeout(5_000);
});

afterEach(() => page.close());

const post = (title: string) => page.getByRole("listitem").filter({ hasText: title });
const voteUp = (title: string) => post(title).getByRole("button", { name: "Vote up" });

async function signIn(username: string) {
  // Waits for the scripts, which send the form
  await page.goto(`${url}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill(username);
  await page.getByRole("button", { name: "Submit" }).click();
}

test("sign in, vote, remove the vote and sign out", async () => {
  await addPost(database.db, { authorId, title: "Fresh bread", score: 4 });
  await signIn("alice");
  await page.getByText("alice", { exact: true }).waitFor();

  await voteUp("Fresh bread").click();
  await post("Fresh bread").getByText("5 points").waitFor();
  assert.equal(await voteUp("Fresh bread").getAttribute("aria-pressed"), "true");

  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("alice", { exact: true }).waitFor();
  assert.equal(await voteUp("Fresh bread").getAttribute("aria-pressed"), "true");
  await voteUp("Fresh bread").click();
  await post("Fresh bread").getByText("4 points").waitFor();
  assert.equal(await voteUp("Fresh bread").getAttribute("aria-pressed"), "false");

  await page.getByRole("button", { name: "Sign Out" }).click();
  await page.getByRole("link", { name: "Sign In" }).waitFor();
  assert.deepEqual(await page.context().cookies(), []);
});

test("voting while signed out leads to the sign-in page", async () => {
  await addPost(database.db, { authorId, title: "Fresh bread" });
  await page.goto(url, { waitUntil: "networkidle" });
  await voteUp("Fresh bread").click();
  await page.waitForURL(`${url}/sign-in`);
  assert.deepEqual(await database.db.select().from(postVotes), []);
});

test("explains which usernames are allowed", async () => {
  await signIn("a b");
  await page.getByRole("alert").getByText("Use 3 to 32 letters").waitFor();
  assert.equal(page.url(), `${url}/sign-in`);
});

test("shows more posts on the next page", async () => {
  for (let score = 31; score > 0; score--) await addPost(database.db, { authorId, title: `Post ${score}.`, score });
  await page.goto(url, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("listitem").count(), 30);

  await page.getByRole("link", { name: "More" }).click();
  await post("Post 1.").waitFor();
  assert.equal(await page.getByRole("listitem").count(), 1);
  assert.equal(page.url(), `${url}/?page=2`);
});

test("the server sends complete pages, also without JavaScript", async () => {
  await addPost(database.db, { authorId, title: "Fresh bread" });
  const html = await (await fetch(url)).text();
  assert.match(html, /Fresh bread/);
  assert.equal((await fetch(`${url}/?page=abc`)).status, 200);
  assert.equal((await fetch(`${url}/missing`)).status, 404);
});

test("does not send details of unexpected errors to the browser", async () => {
  await services.destroyService("posts");
  try {
    const response = await fetch(url);
    assert.equal(response.status, 500);
    const html = await response.text();
    assert.match(html, /Something went wrong/);
    assert.doesNotMatch(html, /posts\.list|SERVICE_NOT/);
  } finally {
    services.createService({ ...PostsService, settings: { ...PostsService.settings, databaseUrl: database.url } });
  }
});
