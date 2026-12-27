import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { type Browser, chromium, type Page } from "@playwright/test";

import PostsService from "../services/posts/posts.service.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { users } from "../services/users/schema.ts";
import { addPost } from "./helpers/broker.ts";
import { startWebApp, type WebApp } from "./helpers/web.ts";

// Uses the built web app in a real browser
let app: WebApp;
let browser: Browser;
let page: Page;
let authorId: number;

before(
  async () => {
    [app, browser] = await Promise.all([startWebApp(), chromium.launch()]);
  },
  { timeout: 30_000 },
);

after(async () => {
  await browser?.close();
  await app?.stop();
});

beforeEach(async () => {
  await app.db.delete(postVotes);
  await app.db.delete(posts);
  await app.db.delete(users);
  const [author] = await app.db.insert(users).values({ username: "author", role: "user" }).returning();
  authorId = author!.id;
  page = await browser.newPage();
  page.setDefaultTimeout(5_000);
});

afterEach(() => page.close());

const post = (title: string) => page.getByRole("listitem").filter({ hasText: title });
const voteUp = (title: string) => post(title).getByRole("button", { name: "Vote up" });

async function signIn(username: string) {
  // Waits for the scripts, which send the form
  await page.goto(`${app.url}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill(username);
  await page.getByRole("button", { name: "Submit" }).click();
}

test("sign in, vote, remove the vote and sign out", async () => {
  await addPost(app.db, { authorId, title: "Fresh bread", score: 4 });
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
  await addPost(app.db, { authorId, title: "Fresh bread" });
  await page.goto(app.url, { waitUntil: "networkidle" });
  await voteUp("Fresh bread").click();
  await page.waitForURL(`${app.url}/sign-in`);
  assert.deepEqual(await app.db.select().from(postVotes), []);
});

test("explains which usernames are allowed", async () => {
  await signIn("a b");
  await page.getByRole("alert").getByText("Use 3 to 32 letters").waitFor();
  assert.equal(page.url(), `${app.url}/sign-in`);
});

test("shows more posts on the next page", async () => {
  for (let score = 31; score > 0; score--) await addPost(app.db, { authorId, title: `Post ${score}.`, score });
  await page.goto(app.url, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("listitem").count(), 30);

  await page.getByRole("link", { name: "More" }).click();
  await post("Post 1.").waitFor();
  assert.equal(await page.getByRole("listitem").count(), 1);
  assert.equal(page.url(), `${app.url}/?page=2`);
});

test("the server sends complete pages, also without JavaScript", async () => {
  await addPost(app.db, { authorId, title: "Fresh bread" });
  const html = await (await fetch(app.url)).text();
  assert.match(html, /Fresh bread/);
  assert.equal((await fetch(`${app.url}/?page=abc`)).status, 200);
  assert.equal((await fetch(`${app.url}/missing`)).status, 404);
});

test("does not send details of unexpected errors to the browser", async () => {
  await app.services.destroyService("posts");
  try {
    const response = await fetch(app.url);
    assert.equal(response.status, 500);
    const html = await response.text();
    assert.match(html, /Something went wrong/);
    assert.doesNotMatch(html, /posts\.list|SERVICE_NOT/);
  } finally {
    app.services.createService({
      ...PostsService,
      settings: { ...PostsService.settings, databaseUrl: app.databaseUrl },
    });
  }
});
