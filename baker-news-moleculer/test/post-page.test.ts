import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { type Browser, chromium, type Page } from "@playwright/test";
import { eq, sql } from "drizzle-orm";

import { call } from "#services/actions.ts";
import { commentList, comments, commentVotes } from "#services/comments/schema.ts";
import { postList, posts } from "#services/posts/schema.ts";
import { users } from "#services/users/schema.ts";

import {
  addComment,
  addComments,
  addCommentWithVotes,
  addPost,
  addUser,
  deleteComments,
  deletePosts,
  waitForCommentList,
} from "./helpers/broker.ts";
import { sessionCookie, signIn, startWebApp, type WebApp } from "./helpers/web.ts";

// Uses the built web app in a real browser
let app: WebApp;
let browser: Browser;
let page: Page;
let authorId: number;
let postId: number;

before(
  async () => {
    [app, browser] = await Promise.all([startWebApp(), chromium.launch()]);
    authorId = await addUser(app.db, "author");
  },
  { timeout: 30_000 },
);

after(async () => {
  await browser?.close();
  await app?.stop();
});

beforeEach(async () => {
  await deleteComments(app.db);
  await deletePosts(app.db);
  postId = await addPost(app.db, { authorId, title: "Fresh bread" });
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(5_000);
});

afterEach(() => page.context().close()); // also closes other tabs

const add = (content: string, parentId?: number, score = 0) =>
  addComment(app.db, { postId, authorId, parentId, content, score });
const open = (path = `/post/${postId}`) => page.goto(app.url + path, { waitUntil: "networkidle" });
const comment = (content: string) => page.getByRole("listitem").filter({ hasText: content });
const contents = () => page.getByRole("listitem").getByRole("paragraph").allInnerTexts();
const newComment = () => page.getByLabel("Your comment");
const newReply = (content: string) => comment(content).getByLabel("Your reply");

/** Checks that the comment is indented by this many levels. */
async function assertDepth(content: string, depth: number) {
  const left = async (name: string) => (await comment(name).getByRole("button", { name: "Vote up" }).boundingBox())!.x;
  const postLeft = (await page.getByRole("button", { name: "Vote up" }).first().boundingBox())!.x;
  assert.equal(((await left(content)) - postLeft) / 32, depth, content);
}

test("opens from the post list, and shows each comment above its replies", async () => {
  const low = await add("Low", undefined, -1);
  await add("Reply to low", low, 5);
  await add("High", undefined, 2);
  for (const table of [posts, postList]) await app.db.update(table).set({ commentCount: 3 });

  await open("/");
  await page.getByRole("link", { name: "3 comments" }).click();
  await page.waitForURL(`${app.url}/post/${postId}`);
  await comment("Low").first().waitFor();
  assert.deepEqual(await contents(), ["High", "Low", "Reply to low"]);
  await assertDepth("High", 0);
  await assertDepth("Reply to low", 1);
  await comment("High").getByText("2 points by author just now").waitFor();
});

test("write a comment and a reply, without moving the others", async () => {
  await add("Old comment", undefined, 5);
  await signIn(page, app, "alice");
  await open();

  await newComment().fill("  Two\nlines <b>of text</b> ");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Two").getByText("0 points by alice just now").waitFor();
  assert.deepEqual(await contents(), ["Two\nlines <b>of text</b>", "Old comment"]);
  assert.equal(await newComment().inputValue(), "");
  await page.getByRole("link", { name: "1 comments" }).waitFor();

  // The new comment works like the others
  await comment("Two").getByRole("button", { name: "reply" }).click();
  await newReply("Two").fill("My reply");
  await comment("Two").getByRole("button", { name: "Reply", exact: true }).click();
  await comment("My reply").waitFor();
  assert.deepEqual(await contents(), ["Two\nlines <b>of text</b>", "My reply", "Old comment"]);
  await assertDepth("My reply", 1);
  assert.equal(await newReply("Two").isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), "reply");

  // After a reload, they are in their normal places
  await waitForCommentList(app.db);
  await page.reload({ waitUntil: "networkidle" });
  assert.deepEqual(await contents(), ["Old comment", "Two\nlines <b>of text</b>", "My reply"]);
  await assertDepth("My reply", 1);
});

test("a comment is shown as saved, also if the session expires while it is being saved", async () => {
  await signIn(page, app, "alice");
  await open();
  await newComment().fill("Tasty");
  const [alice] = await app.db.select().from(users).where(eq(users.username, "alice"));
  const expiresAt = Date.now() + 2_000;
  await page.context().addCookies([{ ...sessionCookie({ userId: alice!.id, expiresAt }), url: app.url }]);

  // The comment can't be saved until this transaction ends
  await app.db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${comments}`);
    await page.getByRole("button", { name: "Add Comment" }).click();
    await setTimeout(expiresAt - Date.now() + 100);
  });
  await comment("Tasty").getByText("by alice").waitFor();
  assert.equal(await app.db.$count(comments), 1);
});

test("a new comment keeps votes and other forms as they are", async () => {
  await add("Old comment");
  await signIn(page, app, "alice");
  await open();
  await page.getByRole("button", { name: "Vote up" }).first().click();
  await page.getByText("1 points by author").waitFor();
  await comment("Old comment").getByRole("button", { name: "Vote down" }).click();
  await comment("Old comment").getByText("-1 points").waitFor();
  const reply = comment("Old comment").getByRole("button", { name: "reply", exact: true }).first();
  await reply.click();
  await newReply("Old comment").fill("A draft");

  await newComment().fill("New comment");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("New comment").waitFor();
  assert.equal(await page.getByRole("button", { name: "Vote up", pressed: true }).count(), 1);
  await comment("Old comment").getByText("-1 points").waitFor();
  assert.equal(await newReply("Old comment").inputValue(), "A draft");

  // Closing the form keeps the text too
  await reply.click();
  assert.equal(await newReply("Old comment").isVisible(), false);
  await reply.click();
  assert.equal(await newReply("Old comment").inputValue(), "A draft");
});

/** Holds back requests to save (POST) or load (GET) something, until `release` is called. */
async function hold(method: "GET" | "POST") {
  let release = () => {};
  let setAnswered = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  /** The server has answered the first request. */
  const answered = new Promise<void>((resolve) => (setAnswered = resolve));
  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    async (route) => {
      if (route.request().method() !== method) return route.fallback();
      const response = await route.fetch(); // the server answers now, but the page gets the answer later
      setAnswered();
      await released;
      await route.fulfill({ response });
    },
  );
  return { release, answered };
}

/** Makes the router load the page again in the background. */
const loadAgain = () => page.getByRole("link", { name: "comments" }).click();

test("loading the list again keeps drafts", async () => {
  await add("Old comment");
  await signIn(page, app, "alice");
  await open();
  await comment("Old comment").getByRole("button", { name: "reply" }).click();
  await newReply("Old comment").fill("A draft");
  await add("Someone else's comment", undefined, 5);

  await loadAgain();
  await comment("Someone else's comment").waitFor();
  assert.deepEqual(await contents(), ["Someone else's comment", "Old comment"]);
  assert.equal(await newReply("Old comment").inputValue(), "A draft");
});

test("a new comment stays when a list from before it arrives later", async () => {
  await add("Old comment");
  await signIn(page, app, "alice");
  await open();
  await add("Someone else's comment", undefined, 5);

  const load = await hold("GET");
  await loadAgain();
  await load.answered;
  const save = await hold("POST");
  await newComment().fill("New comment");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await save.answered;
  load.release();
  await comment("Someone else's comment").waitFor();
  save.release();
  await comment("New comment").waitFor();
  assert.deepEqual(await contents(), ["New comment", "Someone else's comment", "Old comment"]);

  // The next list has it too
  await add("Third comment", undefined, 9);
  await loadAgain();
  await comment("Third comment").waitFor();
  assert.deepEqual(await contents(), ["Third comment", "Someone else's comment", "New comment", "Old comment"]);
});

test("saving a reply doesn't take the focus from another form", async () => {
  await add("Old comment");
  await signIn(page, app, "alice");
  await open();
  await comment("Old comment").getByRole("button", { name: "reply" }).click();
  await newReply("Old comment").fill("My reply");
  const save = await hold("POST");
  await comment("Old comment").getByRole("button", { name: "Reply", exact: true }).click();
  await newComment().click();
  save.release();
  await comment("My reply").waitFor();
  await page.keyboard.type("Still here");
  assert.equal(await newComment().inputValue(), "Still here");
});

test("text for one post doesn't move to another post", async () => {
  const otherPost = await addPost(app.db, { authorId, title: "Old bread" });
  await signIn(page, app, "alice");
  await open("/");
  const openPost = (id: number) => page.locator(`a[href="/post/${id}"]`).click();
  await openPost(otherPost);
  await newComment().waitFor();
  await page.getByRole("link", { name: "Baker News" }).click();
  await openPost(postId);
  await newComment().fill("Only for fresh bread");

  await page.evaluate(() => history.go(-2));
  await page.getByText("Old bread").waitFor();
  assert.equal(await newComment().inputValue(), "");
});

test("signing out closes the forms", async () => {
  await add("Old comment");
  await signIn(page, app, "alice");
  await open();
  await comment("Old comment").getByRole("button", { name: "reply" }).click();
  await newReply("Old comment").waitFor();
  await page.getByRole("button", { name: "Sign Out" }).click();
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).waitFor();
  assert.equal(await page.getByRole("textbox").count(), 0);
});

/** Opens another tab of the same browser. */
async function openTab(path: string) {
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(5_000);
  await tab.goto(app.url + path, { waitUntil: "networkidle" });
  return tab;
}

test("after signing out, no reply button says that its form is open", async () => {
  await add("Tasty");
  await signIn(page, app, "alice");
  await open();
  const reply = comment("Tasty").getByRole("button", { name: "reply", exact: true });
  await reply.click();
  assert.equal(await reply.getAttribute("aria-expanded"), "true");

  await page.getByRole("button", { name: "Sign Out" }).click();
  await newReply("Tasty").waitFor({ state: "detached" });
  assert.equal(await reply.getAttribute("aria-expanded"), "false");
});

test("a comment by the longest username fits on a phone", async () => {
  const longestName = await addUser(app.db, "W".repeat(32));
  const ownPost = await addPost(app.db, { authorId: longestName });
  await addComment(app.db, { postId: ownPost, authorId: longestName });
  await page.setViewportSize({ width: 320, height: 600 });
  await open(`/post/${ownPost}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test("signing out in another tab keeps text that you haven't sent", async () => {
  await add("First");
  await add("Second");
  await signIn(page, app, "alice");
  await open();
  await newComment().fill("Tasty");
  for (const name of ["First", "Second"]) await comment(name).getByRole("button", { name: "reply" }).click();
  await newReply("First").fill("Agreed");
  await comment("First").getByRole("button", { name: "reply", exact: true }).click(); // a closed form counts too

  const otherTab = await openTab("/");
  await otherTab.getByRole("button", { name: "Sign Out" }).click();
  await page.getByRole("banner").getByRole("link", { name: "Sign In" }).waitFor();
  await page.getByRole("alert").getByText("then send the comment here.").first().waitFor();
  assert.equal(await newComment().inputValue(), "Tasty");
  assert.equal(await newReply("Second").count(), 0); // it was empty
  await comment("First").getByRole("button", { name: "reply", exact: true }).click();
  assert.equal(await newReply("First").inputValue(), "Agreed");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await page.waitForLoadState("networkidle");
  assert.equal(await newComment().inputValue(), "Tasty");
  assert.equal(await app.db.$count(comments), 2);

  await signIn(otherTab, app, "alice");
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Tasty").getByText("by alice").waitFor();
  await comment("First").getByRole("button", { name: "Reply", exact: true }).click();
  await comment("Agreed").getByText("by alice").waitFor();
});

test("signing in as someone else in another tab changes the user and the votes, and keeps text", async () => {
  await add("First");
  await signIn(page, app, "alice");
  await open();
  await comment("First").getByRole("button", { name: "Vote up" }).click();
  await comment("First").getByText("1 points").waitFor();
  // Now the score is as it was when the page loaded, so only the user tells that the vote is out of date
  await waitForCommentList(app.db);
  for (const table of [comments, commentList]) await app.db.update(table).set({ score: 0 });
  await newComment().fill("Tasty");

  const otherTab = await openTab("/");
  await signIn(otherTab, app, "bob");
  await page.getByRole("banner").getByText("bob", { exact: true }).waitFor();
  await comment("First").getByRole("button", { name: "Vote up", pressed: false }).waitFor();
  assert.equal(await newComment().inputValue(), "Tasty");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Tasty").getByText("by bob").waitFor();
});

test("a reply to your new comment stays when the user changes, also if the comment belongs on the next page", async () => {
  await addComments(
    app.db,
    Array.from({ length: 100 }, (_, i) => ({ postId, authorId, content: `Comment ${i}.`, score: 1 })),
  );
  await signIn(page, app, "alice");
  await open();
  await newComment().fill("Tasty");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Tasty").getByRole("button", { name: "reply" }).click();
  await newReply("Tasty").fill("Very");
  const otherTab = await openTab("/");
  await signIn(otherTab, app, "bob");
  await page.getByRole("banner").getByText("bob", { exact: true }).waitFor();
  assert.equal(await newReply("Tasty").inputValue(), "Very");
});

test("a reply stays when its comment moves to the next page", async () => {
  await addComments(
    app.db,
    Array.from({ length: 100 }, (_, i) => ({ postId, authorId, content: `Comment ${i}.`, score: -i })),
  );
  await signIn(page, app, "alice");
  await open();
  await comment("Comment 99.").getByRole("button", { name: "reply" }).click();
  await newReply("Comment 99.").fill("Very");
  await add("Popular", undefined, 5);
  const otherTab = await openTab("/");
  await otherTab.getByRole("button", { name: "Sign Out" }).click();
  await comment("Popular").waitFor();
  assert.equal(await newReply("Comment 99.").inputValue(), "Very");

  await signIn(otherTab, app, "alice");
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
  await comment("Comment 99.").getByRole("button", { name: "Reply", exact: true }).click();
  await comment("Very").getByText("by alice").waitFor();
  const shown = await contents();
  assert.equal(shown.indexOf("Very"), shown.indexOf("Comment 99.") + 1);
});

for (const [failing, isFailing] of [
  ["everything", () => true],
  ["the user", (url: URL) => !url.search.includes("postId")],
  ["the post", (url: URL) => url.search.includes("postId")],
] as const) {
  test(`when ${failing} can't load after a change in another tab, the page stays and tries again`, async () => {
    await signIn(page, app, "alice");
    await open();
    await newComment().fill("Tasty");
    await add("First");
    const otherTab = await openTab("/");
    await page.route(
      (url) => url.pathname.startsWith("/_serverFn") && isFailing(url),
      (route) => route.abort(),
    );
    const failed = page.waitForEvent("requestfailed");
    await signIn(otherTab, app, "bob");
    await failed;
    await page.waitForTimeout(300); // time to show an error page, which must not happen
    assert.equal(await newComment().inputValue(), "Tasty");
    assert.equal(await page.evaluate(() => document.styleSheets.length), 1);

    await page.unrouteAll();
    await comment("First").waitFor({ timeout: 10_000 });
    await page.getByRole("banner").getByText("bob", { exact: true }).waitFor();
    assert.equal(await newComment().inputValue(), "Tasty");
    await otherTab.getByRole("button", { name: "Sign Out" }).click();
    await page.getByRole("banner").getByRole("link", { name: "Sign In" }).waitFor();
  });
}

test("a user who changes while the page loads its scripts is noticed", async () => {
  await signIn(page, app, "alice");
  const otherTab = await openTab("/sign-in");
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*.js", async (route) => {
    await released;
    await route.continue();
  });
  await page.goto(`${app.url}/post/${postId}`, { waitUntil: "commit" });
  await page.getByRole("banner").getByText("alice", { exact: true }).waitFor();
  await signIn(otherTab, app, "bob");
  release();
  await page.getByRole("banner").getByText("bob", { exact: true }).waitFor();
});

test("the message that you are signed out goes away when you sign in again in another tab", async () => {
  await add("First");
  await signIn(page, app, "alice");
  await open();
  await page.context().clearCookies(); // the session expires, which the page doesn't notice
  await newComment().fill("Tasty");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await page.getByRole("alert").getByText("then send the comment here.").waitFor();
  await comment("First").getByRole("button", { name: "Vote up" }).click();
  await page.getByRole("alert").getByText("then vote here.").waitFor();

  const otherTab = await openTab("/");
  await signIn(otherTab, app, "alice");
  await page.getByText("You are signed out.").first().waitFor({ state: "detached" });
  assert.equal(await page.getByText("You are signed out.").count(), 0);
  assert.equal(await newComment().inputValue(), "Tasty");
});

test("a comment and a vote sent while the user changes don't count for the wrong user", async () => {
  await add("First");
  await signIn(page, app, "alice");
  await open();
  const otherTab = await openTab("/");
  const load = await hold("GET");
  await newComment().fill("Tasty");
  await signIn(otherTab, app, "bob");
  await load.answered;
  // The server knows bob already, but the page still shows alice
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Tasty").getByText("by bob").waitFor();
  load.release();
  await page.getByRole("banner").getByText("bob", { exact: true }).waitFor();

  await page.unrouteAll();
  const save = await hold("POST");
  await comment("First").getByRole("button", { name: "Vote up" }).click();
  await save.answered;
  await signIn(otherTab, app, "carol");
  await page.getByRole("banner").getByText("carol", { exact: true }).waitFor();
  save.release();
  await comment("First").getByRole("button", { name: "Vote up", disabled: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Vote up", pressed: true }).count(), 0);
});

test("a comment sent before the page knows that you signed in again is shown", async () => {
  await signIn(page, app, "alice");
  await open();
  await newComment().fill("Tasty");
  const cookies = await page.context().cookies();
  await page.getByRole("button", { name: "Sign Out" }).click();
  await page.getByRole("banner").getByRole("link", { name: "Sign In" }).waitFor();
  await page.context().addCookies(cookies);
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Tasty").getByText("by alice").waitFor();
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
});

test("vote on a comment, and remove the vote", async () => {
  await addCommentWithVotes(app.db, { postId, authorId, content: "Tasty", score: 4 });
  await signIn(page, app, "alice");
  await open();
  const voteUp = comment("Tasty").getByRole("button", { name: "Vote up" });
  await voteUp.click();
  await comment("Tasty").getByText("5 points").waitFor();

  await waitForCommentList(app.db);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await voteUp.getAttribute("aria-pressed"), "true");
  await voteUp.click();
  await comment("Tasty").getByText("4 points").waitFor();
  assert.equal(await voteUp.getAttribute("aria-pressed"), "false");
});

/** Keeps votes from reaching the server until `release` is called. */
async function holdVotes() {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await released;
      await route.continue();
    },
  );
  return release;
}

test("a vote that is saved after you have opened the post is shown there", async () => {
  await signIn(page, app, "alice");
  await open("/");
  const saveVote = await holdVotes();
  await page.getByRole("button", { name: "Vote up" }).click();
  await page.getByRole("link", { name: "comments" }).click();
  await newComment().fill("A draft");
  saveVote();
  await page.getByRole("button", { name: "Vote up", pressed: true }).waitFor();
  await page.getByText("1 points").waitFor();
  assert.equal(await newComment().inputValue(), "A draft");
});

test("a vote that is saved while the post is opening is shown there", async () => {
  await signIn(page, app, "alice");
  await open("/");
  const load = await hold("GET");
  const saveVote = await holdVotes();
  await page.getByRole("button", { name: "Vote up" }).click();
  await page.getByRole("link", { name: "comments" }).click();
  await load.answered; // without the vote
  saveVote();
  await page.getByRole("button", { name: "Vote up", pressed: true }).waitFor();
  load.release();
  await newComment().waitFor();
  await page.getByRole("button", { name: "Vote up", pressed: true }).waitFor();
});

test("a vote on a comment is shown if you leave and come back before it is saved", async () => {
  await add("Tasty");
  await signIn(page, app, "alice");
  await open();
  const saveVote = await holdVotes();
  await comment("Tasty").getByRole("button", { name: "Vote up" }).click();
  await page.getByRole("link", { name: "Baker News" }).click();
  await newComment().waitFor({ state: "detached" });
  await page.goBack({ waitUntil: "networkidle" });
  await newComment().waitFor();
  saveVote();
  await comment("Tasty").getByRole("button", { name: "Vote up", pressed: true }).waitFor();
});

test("a comment that is not allowed stays in the form, with an explanation", async () => {
  await signIn(page, app, "alice");
  await open();
  for (const content of ["   ", "a".repeat(2001)]) {
    await newComment().fill(content);
    await page.getByRole("button", { name: "Add Comment" }).click();
    await page.getByRole("alert").getByText("Write 1 to 2,000 characters").waitFor();
    assert.equal(await newComment().inputValue(), content);
  }
  await newComment().fill("a".repeat(2000));
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("aaa").waitFor();
  assert.equal(await page.getByRole("alert").innerText(), "");
});

test("a comment that can't be saved stays in the form, with a message", async () => {
  await signIn(page, app, "alice");
  await open();
  await page.route(
    (url) => url.pathname.startsWith("/_serverFn"),
    (route) => route.abort(),
  );
  await newComment().fill("Tasty");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await page.getByRole("alert").getByText("Something went wrong. Please try again.").waitFor();
  assert.equal(await newComment().inputValue(), "Tasty");

  await page.unrouteAll();
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Tasty").waitFor();
});

test("after the session has ended, commenting and voting explain that you are signed out", async () => {
  await add("First");
  await signIn(page, app, "alice");
  await open();
  await comment("First").getByRole("button", { name: "reply" }).click();
  const cookies = await page.context().cookies();
  await page.context().clearCookies();

  await newComment().fill("Tasty");
  await page.getByRole("button", { name: "Add Comment" }).click();
  await page.getByRole("alert").getByText("You are signed out.").waitFor();
  await newReply("First").fill("Agreed");
  await comment("First").getByRole("button", { name: "Reply", exact: true }).click();
  await comment("First").getByRole("alert").getByText("then send the comment here.").waitFor();
  await comment("First").getByRole("button", { name: "Vote up" }).click();
  await comment("First").getByRole("alert").getByText("then vote here.").waitFor();
  assert.equal(await newComment().inputValue(), "Tasty");
  assert.equal(await newReply("First").inputValue(), "Agreed");
  assert.equal((await app.db.select().from(comments)).length, 1);
  assert.deepEqual(await app.db.select().from(commentVotes), []);

  // As if you signed in again in another tab
  await page.context().addCookies(cookies);
  await comment("First").getByRole("button", { name: "Vote up" }).click();
  await comment("First").getByText("1 points").waitFor();
  await page.getByRole("button", { name: "Add Comment" }).click();
  await comment("Tasty").waitFor();
  await comment("First").getByRole("button", { name: "Reply", exact: true }).click();
  await comment("Agreed").waitFor();
});

test("submitting a comment again while it is being saved doesn't save it twice", async () => {
  await signIn(page, app, "alice");
  await open();
  const save = await hold("POST");
  await newComment().fill("Tasty");
  const submit = () => page.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await submit();
  await save.answered;
  await submit();
  await page.waitForTimeout(200); // time for a second request, which must not happen
  save.release();
  await comment("Tasty").waitFor();
  assert.equal(await app.db.$count(comments), 1);
});

test("signed-out people can read, but have to sign in to comment, reply or vote", async () => {
  await add("Tasty");
  for (const name of ["Vote up", "reply"]) {
    await open();
    assert.equal(await newComment().count(), 0);
    await comment("Tasty").getByRole("button", { name }).click();
    await page.waitForURL(`${app.url}/sign-in`);
  }
  await open();
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await page.waitForURL(`${app.url}/sign-in`);
  assert.equal(await app.db.$count(commentVotes), 0);
});

test("shows more comments on the next page, without the comment form", async () => {
  await addComments(
    app.db,
    Array.from({ length: 101 }, (_, i) => ({ postId, authorId, content: `Comment ${i}.`, score: -i })),
  );
  await signIn(page, app, "alice");
  await open();
  assert.equal(await page.getByRole("listitem").count(), 100);

  await page.getByRole("link", { name: "More" }).click();
  await comment("Comment 100.").waitFor();
  assert.equal(page.url(), `${app.url}/post/${postId}?page=2`);
  assert.equal(await page.getByRole("listitem").count(), 1);
  assert.equal(await page.getByRole("link", { name: "More" }).count(), 0);
  assert.equal(await newComment().count(), 0);
});

test("updates the score of the post live, but not the comments", async () => {
  const id = await add("Tasty");
  const connected = page.waitForResponse((response) => response.url().includes("/updates"));
  await page.goto(`${app.url}/post/${postId}`);
  await connected;
  const meta = { meta: { user: { id: authorId } } };
  await call(app.services, "comments.vote", { id, vote: "up" }, meta);
  await call(app.services, "posts.vote", { id: postId, vote: "down" }, meta);
  await page.getByText("-1 points by author").waitFor();
  await comment("Tasty").getByText("0 points").waitFor();
});

test("the server sends the comments, and answers 404 for a post that doesn't exist", async () => {
  await add("<script>alert(1)</script>");
  const response = await fetch(`${app.url}/post/${postId}`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /&lt;script>alert\(1\)/);
  for (const id of ["2147483647", "2147483648", "0", "1.5", "abc"]) {
    const response = await fetch(`${app.url}/post/${id}`);
    assert.equal(response.status, 404, id);
    assert.match(await response.text(), /This page does not exist/);
  }
});
