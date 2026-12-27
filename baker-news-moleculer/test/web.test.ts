import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { type Browser, chromium, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";

import { broadcast, call } from "../services/actions.ts";
import PostsService from "../services/posts/posts.service.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { users } from "../services/users/schema.ts";
import { addPost, addUser } from "./helpers/broker.ts";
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
  authorId = await addUser(app.db, "author");
  page = await browser.newPage();
  page.setDefaultTimeout(5_000);
});

afterEach(() => page.close());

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

/** Creates a post outside the browser, and returns its ID. */
async function createPost(title: string) {
  const params = { title, url: "https://example.com" };
  return (await call(app.services, "posts.create", params, { meta: { user: { id: authorId } } })).id;
}

const notice = () => page.getByRole("button", { name: "Show new posts" });

/** Opens the main page and waits until it receives live updates. */
async function openLivePage(path = "/") {
  const connected = page.waitForResponse((response) => response.url().includes("/updates"));
  await page.goto(app.url + path);
  await connected;
}

/** Pretends that the user switches to another tab, or back. A test can't really hide a page. */
const setHidden = (hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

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

test("a vote updates the score in other browsers, and the posts keep their place", async () => {
  await addPost(app.db, { authorId, title: "Fresh bread", score: 2 });
  const id = await addPost(app.db, { authorId, title: "Old bread", score: 1 });
  await signIn("alice");
  await page.getByText("alice", { exact: true }).waitFor();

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

test("shows a notice for new posts, and loads them above the list after a click", async () => {
  for (let score = 31; score > 0; score--) await addPost(app.db, { authorId, title: `Post ${score}.`, score });
  await openLivePage();
  const titles = () =>
    page
      .getByRole("listitem")
      .getByRole("link")
      .filter({ hasNotText: /\(|comments/ })
      .allInnerTexts();
  const titlesBefore = await titles();
  const place = await post("Post 31.").boundingBox();
  assert.equal(await notice().count(), 0);

  const id = await createPost("Fresh bread");
  await notice().waitFor();
  // Nothing moves until the click
  assert.deepEqual(await titles(), titlesBefore);
  assert.deepEqual(await post("Post 31.").boundingBox(), place);

  await notice().click();
  await page.getByRole("region", { name: "New posts" }).getByText("Fresh bread").waitFor();
  assert.deepEqual(await titles(), ["Fresh bread", ...titlesBefore]);
  await notice().waitFor({ state: "detached" });

  // The new post gets live scores too, and a second one joins it
  await voteAs(1, id, "up");
  await post("Fresh bread").getByText("1 points").waitFor();
  await createPost("Warm bread");
  await notice().click();
  await post("Warm bread").waitFor();
  assert.deepEqual(await titles(), ["Warm bread", "Fresh bread", ...titlesBefore]);

  // After a reload, they are in their normal place on the next page
  await page.reload({ waitUntil: "networkidle" });
  assert.deepEqual(await titles(), titlesBefore);
  assert.equal(await notice().count(), 0);
});

test("loading more new posts keeps a vote that is being saved", async () => {
  await signIn("alice");
  await page.getByText("alice", { exact: true }).waitFor();
  await createPost("Fresh bread");
  await notice().press("Enter");
  await post("Fresh bread").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), "New posts");

  // Holds back the vote until the second new post is there
  let sendVote = () => {};
  const held = new Promise<void>((resolve) => (sendVote = resolve));
  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    },
  );
  await voteUp("Fresh bread").click();
  await createPost("Warm bread");
  await notice().click();
  await post("Warm bread").waitFor();
  sendVote();
  await post("Fresh bread").getByText("1 points").waitFor();
  await post("Fresh bread").getByRole("button", { name: "Vote up", pressed: true }).waitFor();
});

test("shows the notice when the list is empty", async () => {
  await openLivePage();
  await page.getByText("No posts here.").waitFor();
  await createPost("Fresh bread");
  await notice().click();
  await post("Fresh bread").waitFor();
  assert.equal(await page.getByText("No posts here.").count(), 0);
});

test("a page that was hidden finds out about the posts it missed", async () => {
  await addPost(app.db, { authorId, title: "Old bread" });
  await openLivePage();
  const disconnected = page.waitForEvent("requestfailed", (request) => request.url().includes("/updates"));
  await setHidden(true);
  await disconnected;
  await createPost("Fresh bread");
  assert.equal(await notice().count(), 0);

  await setHidden(false);
  await notice().click();
  await post("Fresh bread").waitFor();
});

test("shows no notice on the next pages", async () => {
  for (let score = 31; score > 0; score--) await addPost(app.db, { authorId, title: `Post ${score}.`, score });
  await openLivePage("/?page=2");
  const id = await createPost("Fresh bread");
  const [last] = await app.db.select().from(posts).where(eq(posts.title, "Post 1."));
  // The first score can be part of the state that a connection starts with. The second one arrives after the new post.
  await voteAs(1, last!.id, "up");
  await post("Post 1.").getByText("2 points").waitFor();
  await voteAs(2, last!.id, "up");
  await post("Post 1.").getByText("3 points").waitFor();
  assert.ok(id > last!.id);
  assert.equal(await notice().count(), 0);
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

async function openSubmitPage() {
  await signIn("alice");
  await page.getByRole("link", { name: "Submit" }).click();
  await page.getByRole("heading", { name: "Submit a post" }).waitFor();
}

async function submitPost(title: string, url: string) {
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Link").fill(url);
  await page.getByRole("button", { name: "Submit" }).click();
}

const newPosts = () => page.getByRole("region", { name: "New posts" });

test("a submitted post is above the list, until the list is opened again", async () => {
  for (let score = 31; score > 0; score--) await addPost(app.db, { authorId, title: `Post ${score}.`, score });
  await openSubmitPage();
  await submitPost("Warm bread", "https://example.com/bread");

  await newPosts().getByText("Warm bread").waitFor();
  assert.equal(await newPosts().getByRole("listitem").count(), 1);
  assert.equal(await page.getByRole("listitem").count(), 31);

  // A reload keeps it. A newer post by someone else joins it after a click on the notice
  await page.reload({ waitUntil: "networkidle" });
  await newPosts().getByText("Warm bread").waitFor();
  assert.equal(await notice().count(), 0);
  await createPost("Fresh bread");
  await notice().click();
  await newPosts().getByText("Fresh bread").waitFor();
  assert.equal(await newPosts().getByRole("listitem").count(), 2);

  await page.getByRole("link", { name: "Baker News" }).click();
  await newPosts().waitFor({ state: "detached" });
  assert.equal(await page.getByRole("listitem").count(), 30);
  assert.equal(await page.getByText("Warm bread").count(), 0);
});

test("a submitted post that is also on this page of the list is shown once", async () => {
  await addPost(app.db, { authorId, title: "Old bread", score: 1 });
  await openSubmitPage();
  await submitPost("Warm bread", "https://example.com/bread");
  await newPosts().getByText("Warm bread").waitFor();
  assert.equal(await page.getByRole("listitem").count(), 2);

  // A newer post that someone else created before a reload is in the list, so there is no notice for it
  await createPost("Fresh bread");
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await page.getByRole("listitem").count(), 3);
  assert.equal(await notice().count(), 0);

  await page.getByRole("link", { name: "Baker News" }).click();
  await newPosts().waitFor({ state: "detached" });
  await post("Warm bread").waitFor();
  assert.equal(await page.getByRole("listitem").count(), 3);
});

test("explains what is wrong with a submitted post, and keeps the input", async () => {
  await openSubmitPage();
  await submitPost(" abc ", "https://example.com");
  await page.getByRole("alert").getByText("Use a title with 5 to 255 characters.").waitFor();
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

test("the list is up to date when it is opened after submitting a post", async () => {
  await openSubmitPage(); // signing in opened the list, so the router has a copy without the new post
  await submitPost("Warm bread", "https://example.com/bread");
  await newPosts().getByText("Warm bread").waitFor();

  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.continue();
    },
  );
  await page.getByRole("link", { name: "Baker News" }).click();
  await newPosts().waitFor({ state: "detached" });
  // Without waiting: the first list that is shown has the post
  assert.equal(await post("Warm bread").count(), 1);
  assert.equal(await notice().count(), 0);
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
  const saved = page.waitForResponse((response) => response.request().method() === "POST");
  savePost();
  await (await saved).finished();
  await notice().waitFor();
  await page.waitForTimeout(200); // time for the page to handle the response
  assert.equal(page.url(), `${app.url}/`);
});

test("the header fits on a phone with the longest username", async () => {
  await page.setViewportSize({ width: 375, height: 600 });
  await signIn("w".repeat(32));
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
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
  for (const search of ["page=abc", "submitted=abc", "submitted=2147483647", "submitted=2147483648"]) {
    assert.equal((await fetch(`${app.url}/?${search}`)).status, 200, search);
  }
  assert.equal((await fetch(`${app.url}/missing`)).status, 404);
});

test("shows a post whose author's name has not arrived yet", async () => {
  await addPost(app.db, { authorId: 2 ** 31 - 1, title: "Fresh bread" });
  await page.goto(app.url);
  await post("Fresh bread").getByText("0 points by unknown user").waitFor();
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
