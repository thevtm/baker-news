import { test } from "@playwright/test";

import { commentVotes } from "../../services/comments/schema.ts";
import { postVotes } from "../../services/posts/schema.ts";
import { addComment, addPost, addUser } from "../helpers/broker.ts";
import { signIn, startWebApp, type WebApp } from "../helpers/web.ts";
import { expectScreenshot } from "./screenshot.ts";

const HOUR = 60 * 60 * 1000;

let app: WebApp;
let userId: number;
let postId: number;

test.beforeAll(async () => {
  app = await startWebApp();
  userId = await addUser(app.db, "alice");
  const bobId = await addUser(app.db, "bob");
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR);
  const post = { authorId: userId, title: "How to bake bread", score: 11, commentCount: 14, createdAt: hoursAgo(20) };
  postId = await addPost(app.db, post);
  await app.db.insert(postVotes).values({ postId, userId, type: "up" });

  const add = (content: string, score: number, hours: number, parentId?: number) =>
    addComment(app.db, { postId, authorId: bobId, parentId, content, score, createdAt: hoursAgo(hours) });
  const first = await add("A short comment.\n\nWith a second paragraph.", 4, 19);
  const reply = await add("A long reply. ".repeat(20), 3, 18, first);
  await add("Unbroken".repeat(30), 0, 17, reply);
  // Goes deeper than the indentation does
  let parentId = await add("Level 0", 2, 16);
  for (let level = 1; level <= 10; level++) parentId = await add(`Level ${level}`, 1, 15, parentId);
  await app.db.insert(commentVotes).values([
    { commentId: first, userId, type: "up" },
    { commentId: reply, userId, type: "down" },
  ]);
});

test.afterAll(() => app?.stop());

test("signed out", async ({ page }) => {
  await page.goto(`${app.url}/post/${postId}`, { waitUntil: "networkidle" });
  await expectScreenshot(page, "post-page/signed-out.png");
});

test("signed in, with votes and an open reply form", async ({ page }) => {
  await signIn(page, app, "alice");
  await page.goto(`${app.url}/post/${postId}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "reply" }).first().press("Enter");
  await page.getByLabel("Your reply").fill("A reply that is not sent yet");
  // Without the focus, because the cursor blinks
  await page.getByLabel("Your reply").blur();
  await expectScreenshot(page, "post-page/signed-in.png");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("long and deep comments fit on the screen", async ({ page }) => {
    await page.goto(`${app.url}/post/${postId}`, { waitUntil: "networkidle" });
    await expectScreenshot(page, "post-page/phone.png");
  });
});
