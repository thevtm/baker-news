import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { type Browser, chromium, type Page } from "@playwright/test";

import { call } from "../services/actions.ts";
import { comments, commentVotes } from "../services/comments/schema.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { addComment, addPost, addUser } from "./helpers/broker.ts";
import { signIn, startWebApp, type WebApp } from "./helpers/web.ts";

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
  await app.db.delete(commentVotes);
  await app.db.delete(comments);
  await app.db.delete(postVotes);
  await app.db.delete(posts);
  postId = await addPost(app.db, { authorId, title: "Fresh bread" });
  page = await browser.newPage();
  page.setDefaultTimeout(5_000);
});

afterEach(() => page.close());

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
  await app.db.update(posts).set({ commentCount: 3 });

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
  await page.reload({ waitUntil: "networkidle" });
  assert.deepEqual(await contents(), ["Old comment", "Two\nlines <b>of text</b>", "My reply"]);
  await assertDepth("My reply", 1);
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

test("vote on a comment, and remove the vote", async () => {
  await add("Tasty", undefined, 4);
  await signIn(page, app, "alice");
  await open();
  const voteUp = comment("Tasty").getByRole("button", { name: "Vote up" });
  await voteUp.click();
  await comment("Tasty").getByText("5 points").waitFor();

  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await voteUp.getAttribute("aria-pressed"), "true");
  await voteUp.click();
  await comment("Tasty").getByText("4 points").waitFor();
  assert.equal(await voteUp.getAttribute("aria-pressed"), "false");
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
  await app.db
    .insert(comments)
    .values(Array.from({ length: 101 }, (_, i) => ({ postId, authorId, content: `Comment ${i}.`, score: -i })));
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
