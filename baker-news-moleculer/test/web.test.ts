import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { type Browser, chromium, type Page } from "@playwright/test";

import { broadcast, call } from "#services/actions.ts";
import PostsService from "#services/posts/posts.service.ts";
import { posts, postVotes } from "#services/posts/schema.ts";
import { users } from "#services/users/schema.ts";

import { addPost, addPostWithVotes, addUser, deletePosts } from "./helpers/broker.ts";
import { signIn, startWebApp, type WebApp } from "./helpers/web.ts";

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
  await deletePosts(app.db);
  await app.db.delete(users);
  authorId = await addUser(app.db, "author");
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(5_000);
});

afterEach(() => page.context().close()); // also closes other tabs

const post = (title: string) => page.getByRole("listitem").filter({ hasText: title });
const voteUp = (title: string) => post(title).getByRole("button", { name: "Vote up" });

function startPostsService() {
  app.services.createService({
    ...PostsService,
    settings: { ...PostsService.settings, databaseUrl: app.databaseUrl },
  });
}

/** Votes as another user, outside the browser. */
const voteAs = (userId: number, id: number, vote: "up" | "down") =>
  call(app.services, "posts.vote", { id, vote }, { meta: { user: { id: userId } } });

/** Opens the main page and waits until it receives live updates. */
async function openLivePage() {
  const connected = page.waitForResponse((response) => response.url().includes("/updates"));
  await page.goto(app.url);
  await connected;
}

/** Pretends that the user switches to another tab, or back. A test can't really hide a page. */
const setHidden = (hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

test("sign in, vote, remove the vote and sign out", async () => {
  await addPostWithVotes(app.db, { authorId, title: "Fresh bread", score: 4 });
  await signIn(page, app, "alice");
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

test("a vote updates the score in other browsers, and the posts keep their place", async () => {
  await addPostWithVotes(app.db, { authorId, title: "Fresh bread", score: 2 });
  const id = await addPostWithVotes(app.db, { authorId, title: "Old bread", score: 1 });
  await signIn(page, app, "alice");

  const otherPage = await browser.newPage();
  await otherPage.goto(app.url, { waitUntil: "networkidle" });
  await otherPage.getByText("1 points").waitFor();
  await voteUp("Old bread").click();
  await voteAs(authorId, id, "up");

  for (const view of [page, otherPage]) {
    await view.getByText("3 points").waitFor();
    const titles = await view.getByRole("listitem").allInnerTexts();
    assert.match(titles[0]!, /Fresh bread/);
    assert.match(titles[1]!, /Old bread/);
  }
  await otherPage.close();
});

test("a page still gets live scores after another page has closed", async () => {
  const id = await addPost(app.db, { authorId, title: "Fresh bread" });
  await openLivePage();
  const disconnected = page.waitForEvent("requestfailed", (request) => request.url().includes("/updates"));
  await setHidden(true); // disconnects, as closing the page does
  await disconnected;
  await openLivePage();
  await voteAs(1_000, id, "up");
  await post("Fresh bread").getByText("1 points").waitFor();
});

test("a page gets the live scores of its own posts only", { timeout: 10_000 }, async ({ signal }) => {
  const shownId = await addPost(app.db, { authorId });
  const otherId = await addPost(app.db, { authorId });
  const stop = new AbortController();
  const response = await fetch(`${app.url}/updates?ids=${shownId}`, { signal: AbortSignal.any([signal, stop.signal]) });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let received = "";
  const receive = async (text: string) => {
    while (!received.includes(text)) received += (await reader.read()).value ?? assert.fail("The stream ended");
  };
  try {
    await receive(`"score":0`);
    await voteAs(1_000, otherId, "up");
    await voteAs(1_000, shownId, "up");
    await receive(`"score":1`);
    assert.doesNotMatch(received, new RegExp(`"id":${otherId}\\b`));
  } finally {
    stop.abort();
  }
});

test("ignores a score that arrives after a newer one", async () => {
  const id = await addPost(app.db, { authorId, title: "Fresh bread" });
  const otherId = await addPost(app.db, { authorId, title: "Old bread" });
  await openLivePage();

  await broadcast(app.services, "posts.scoreChanged", { id, score: 20, scoreVersion: 2 });
  await post("Fresh bread").getByText("20 points").waitFor();
  await broadcast(app.services, "posts.scoreChanged", { id, score: 10, scoreVersion: 1 });
  await broadcast(app.services, "posts.scoreChanged", { id: otherId, score: 5, scoreVersion: 1 });
  // The last event has arrived, so the one before it has too
  await post("Old bread").getByText("5 points").waitFor();
  await post("Fresh bread").getByText("20 points").waitFor();
});

test("a hidden page disconnects, and shows the current scores when it is visible again", async () => {
  const id = await addPost(app.db, { authorId, title: "Fresh bread" });
  await openLivePage();
  await voteAs(1, id, "up");
  await post("Fresh bread").getByText("1 points").waitFor();

  const disconnected = page.waitForEvent("requestfailed", (request) => request.url().includes("/updates"));
  await setHidden(true);
  await disconnected;
  await voteAs(2, id, "up");
  await voteAs(3, id, "up");
  assert.match(await post("Fresh bread").innerText(), /1 points/);

  await setHidden(false);
  await post("Fresh bread").getByText("3 points").waitFor();
});

test("connects again by itself when the posts service comes back", async () => {
  const id = await addPost(app.db, { authorId, title: "Fresh bread" });
  await openLivePage();
  await setHidden(true);
  await voteAs(1, id, "up");

  await app.services.destroyService("posts");
  try {
    const failed = page.waitForEvent("requestfailed", (request) => request.url().includes("/updates"));
    await setHidden(false);
    await failed;
  } finally {
    startPostsService();
  }
  await post("Fresh bread").getByText("1 points").waitFor({ timeout: 10_000 }); // browsers wait a few seconds
});

test("voting while signed out leads to the sign-in page", async () => {
  await addPost(app.db, { authorId, title: "Fresh bread" });
  await page.goto(app.url, { waitUntil: "networkidle" });
  await voteUp("Fresh bread").click();
  await page.waitForURL(`${app.url}/sign-in`);
  assert.deepEqual(await app.db.select().from(postVotes), []);
});

test("a vote that can't be saved can be tried again", async () => {
  await addPost(app.db, { authorId, title: "Fresh bread" });
  await signIn(page, app, "alice");
  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    (route) => route.abort(),
  );
  const failed = page.waitForEvent("requestfailed", (request) => request.method() === "POST");
  await voteUp("Fresh bread").click();
  await failed;
  await post("Fresh bread").getByRole("alert").getByText("Something went wrong. Please try again.").waitFor();
  await page.unrouteAll();
  await post("Fresh bread").getByText("0 points").waitFor();
  await voteUp("Fresh bread").click(); // waits until the button works again
  await post("Fresh bread").getByText("1 points").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("a vote after the session has ended explains that you are signed out", async () => {
  await addPost(app.db, { authorId, title: "Fresh bread" });
  await signIn(page, app, "alice");
  const cookies = await page.context().cookies();
  await page.context().clearCookies();
  await voteUp("Fresh bread").click();
  await post("Fresh bread").getByRole("alert").getByText("You are signed out.").waitFor();
  assert.deepEqual(await app.db.select().from(postVotes), []);

  // As if you signed in again in another tab
  await page.context().addCookies(cookies);
  await voteUp("Fresh bread").click();
  await post("Fresh bread").getByText("1 points").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("signing out removes the message of a failed vote", async () => {
  await addPost(app.db, { authorId, title: "Fresh bread" });
  await signIn(page, app, "alice");
  await page.context().clearCookies();
  await voteUp("Fresh bread").click();
  await post("Fresh bread").getByRole("alert").waitFor();
  await page.getByRole("button", { name: "Sign Out" }).click();
  await page.getByRole("link", { name: "Sign In" }).waitFor();
  await page.getByRole("alert").waitFor({ state: "detached" });
});

test("explains which usernames are allowed", async () => {
  // Not the shared signIn, which waits until the user is signed in
  await page.goto(`${app.url}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill("a b");
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByRole("alert").getByText("Use 3 to 32 letters").waitFor();
  assert.equal(page.url(), `${app.url}/sign-in`);
});

async function openSubmitPage() {
  await signIn(page, app, "alice");
  await page.getByRole("link", { name: "Submit" }).click();
  await page.getByRole("heading", { name: "Submit a post" }).waitFor();
}

async function submitPost(title: string, url: string) {
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Link").fill(url);
  await page.getByRole("button", { name: "Submit" }).click();
}

/** Waits for the page of a post that was just submitted. */
const waitForPostPage = () => page.waitForURL(/\/post\/\d+$/);

test("submitting a post opens its page, with the comment form", async () => {
  await openSubmitPage();
  await submitPost("Warm bread", "https://example.com/bread");
  await waitForPostPage();
  await page.getByRole("link", { name: "Warm bread" }).waitFor();
  await page.getByLabel("Your comment").waitFor();

  const [saved] = await app.db.select().from(posts);
  assert.equal(page.url(), `${app.url}/post/${saved!.id}`);
  assert.equal(saved!.url, "https://example.com/bread");
});

test("explains what is wrong with a submitted post, and keeps the input", async () => {
  await openSubmitPage();
  await submitPost(" abc ", "https://example.com");
  await page.getByRole("alert").getByText("Use a title with 5 to 255 characters of plain text.").waitFor();
  await submitPost("Warm bread", "ftp://example.com");
  await page.getByRole("alert").getByText("Use a link that starts with http:// or https://.").waitFor();
  await submitPost("Warm bread", `https://example.com/${"a".repeat(2048)}`);
  await page.getByRole("alert").getByText("Use a link with at most 2,048 characters.").waitFor();
  assert.equal(await page.getByLabel("Title").inputValue(), "Warm bread");
  assert.deepEqual(await app.db.select().from(posts), []);

  // For example, the session has expired or another tab signed out
  await page.context().clearCookies();
  await submitPost("Warm bread", "https://example.com");
  await page.getByRole("alert").getByText("You are signed out.").waitFor();
  assert.deepEqual(await app.db.select().from(posts), []);
});

test("signing out in another tab keeps the input of the submit page", async () => {
  await openSubmitPage();
  const otherTab = await page.context().newPage();
  await otherTab.goto(app.url, { waitUntil: "networkidle" });
  await page.getByLabel("Title").fill("Warm bread");
  await otherTab.getByRole("button", { name: "Sign Out" }).click();
  await page.getByRole("alert").getByText("then submit the post here.").waitFor();
  assert.equal(await page.getByLabel("Title").inputValue(), "Warm bread");

  await signIn(otherTab, app, "alice");
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
  assert.equal(await page.getByRole("alert").innerText(), "");
  await submitPost("Warm bread", "https://example.com");
  await waitForPostPage();

  // Without text, the form goes away
  await page.getByRole("link", { name: "Submit" }).click();
  await page.getByLabel("Title").waitFor();
  await otherTab.getByRole("button", { name: "Sign Out" }).click();
  await page.getByText("to submit a post.").waitFor();
  assert.equal(await page.getByLabel("Title").count(), 0);
});

test("a post that can't be saved stays in the form, with a message", async () => {
  await openSubmitPage();
  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    (route) => route.abort(),
  );
  await submitPost("Warm bread", "https://example.com");
  await page.getByRole("alert").getByText("Something went wrong. Please try again.").waitFor();
  assert.equal(await page.getByLabel("Title").inputValue(), "Warm bread");

  await page.unrouteAll();
  await page.getByRole("button", { name: "Submit" }).click();
  await waitForPostPage();
});

test("the list is up to date when it is opened after submitting a post", async () => {
  await openSubmitPage(); // signing in opened the list, so the router has a copy without the new post
  await submitPost("Warm bread", "https://example.com/bread");
  await waitForPostPage();
  await page.getByLabel("Your comment").waitFor();

  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.continue();
    },
  );
  await page.getByRole("link", { name: "Baker News" }).click();
  await page.getByLabel("Your comment").waitFor({ state: "detached" });
  // Without waiting: the first list that is shown has the post
  assert.equal(await post("Warm bread").count(), 1);
});

test("someone who leaves the submit page while the post is being saved stays where they went", async () => {
  await openSubmitPage();
  let savePost = () => {};
  const held = new Promise<void>((resolve) => (savePost = resolve));
  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    },
  );
  await submitPost("Warm bread", "https://example.com/bread");
  await page.getByRole("link", { name: "Baker News" }).click();
  await page.getByText("No posts here.").waitFor();
  savePost();
  await post("Warm bread").waitFor(); // the list loads again by itself
  await page.waitForTimeout(200); // time to go to another page, which must not happen
  assert.equal(page.url(), `${app.url}/`);
});

test("the header fits on a phone with the longest username", async () => {
  await page.setViewportSize({ width: 375, height: 600 });
  await signIn(page, app, "w".repeat(32));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
});

test("the submit page asks signed-out people to sign in", async () => {
  await page.goto(`${app.url}/submit`, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("link", { name: "Submit" }).count(), 0);
  assert.equal(await page.getByLabel("Title").count(), 0);
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await page.getByLabel("Username").waitFor();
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

test("shows a post whose author's name has not arrived yet", async () => {
  await addPost(app.db, { authorId: 2 ** 31 - 1, title: "Fresh bread" });
  await page.goto(app.url);
  await post("Fresh bread").getByText("0 points by unknown user").waitFor();
});

test("the build has no broker in the browser's console", async () => {
  const body = JSON.stringify({ method: "call", name: "posts.list" });
  const response = await fetch(`${app.url}/__broker`, { method: "POST", headers: { origin: app.url }, body });
  assert.equal(response.status, 404);

  await page.goto(app.url, { waitUntil: "networkidle" });
  assert.equal(await page.evaluate("typeof dev"), "undefined");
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
    startPostsService();
  }
});
