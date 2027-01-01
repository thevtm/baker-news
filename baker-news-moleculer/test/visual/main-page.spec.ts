import { type Page, test } from "@playwright/test";

import { postVotes } from "#services/posts/schema.ts";
import { users } from "#services/users/schema.ts";
import { addPost, addPostWithVotes, addUser, deletePosts } from "#test/helpers/broker.ts";
import { signIn, startWebApp, type WebApp } from "#test/helpers/web.ts";

import { expectScreenshot } from "./screenshot.ts";

const HOUR = 60 * 60 * 1000;

let app: WebApp;
let userId: number;

test.beforeAll(async () => {
  app = await startWebApp();
});

test.afterAll(() => app?.stop());

test.beforeEach(async () => {
  await deletePosts(app.db);
  await app.db.delete(users);
  userId = await addUser(app.db, "alice");
});

/** Adds a post with an age that stays the same in every run. */
const addPostWithAge = (title: string, score: number, hours: number) =>
  addPost(app.db, { authorId: userId, title, score, createdAt: new Date(Date.now() - hours * HOUR) });

const openMainPage = (page: Page) => page.goto(app.url, { waitUntil: "networkidle" });

test("signed out, with a full page of posts", async ({ page }) => {
  for (let i = 1; i <= 31; i++) await addPostWithAge(`Bread recipe number ${i}`, 100 - i, i);
  await openMainPage(page);
  await expectScreenshot(page, "main-page/signed-out.png");
});

test("signed in, with votes", async ({ page }) => {
  const upId = await addPostWithAge("A post with an up vote", 3, 1);
  const downId = await addPostWithAge("A post with a down vote", 2, 2);
  await addPostWithAge("A post without a vote", 1, 48);
  await app.db.insert(postVotes).values([
    { postId: upId, userId, type: "up" },
    { postId: downId, userId, type: "down" },
  ]);

  await signIn(page, app, "alice");
  await openMainPage(page);
  await expectScreenshot(page, "main-page/signed-in.png");
});

test("a new score after another person votes", async ({ page, browser }) => {
  for (const [title, hours] of [
    ["Fresh bread", 1],
    ["Old bread", 2],
  ] as const) {
    const createdAt = new Date(Date.now() - hours * HOUR);
    await addPostWithVotes(app.db, { authorId: userId, title, score: 2, createdAt });
  }
  await signIn(page, app, "alice");
  await openMainPage(page);

  // Has its own cookies, so this is another person
  const otherPage = await browser.newPage();
  await signIn(otherPage, app, "bob");
  await openMainPage(otherPage);
  const oldBread = (view: Page) => view.getByRole("listitem").filter({ hasText: "Old bread" });
  await oldBread(otherPage).getByRole("button", { name: "Vote up" }).click();

  // Alice's page shows the new score, but not Bob's vote, and the post keeps its place below a lower score
  await oldBread(page).getByText("3 points").waitFor();
  await expectScreenshot(page, "main-page/score-after-another-vote.png");
  await otherPage.close();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("wraps long titles", async ({ page }) => {
    await addPostWithAge("A long title that needs more than one line on the narrow screen of a phone", 2, 1);
    await addPostWithAge("Unbroken".repeat(12), 1, 2);
    await openMainPage(page);
    await expectScreenshot(page, "main-page/phone.png");
  });
});
