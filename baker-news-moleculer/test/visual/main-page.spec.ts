import { expect, type Page, test } from "@playwright/test";

import { posts, postVotes } from "../../services/posts/schema.ts";
import { users } from "../../services/users/schema.ts";
import { addPost } from "../helpers/broker.ts";
import { startWebApp, type WebApp } from "../helpers/web.ts";

const HOUR = 60 * 60 * 1000;

let app: WebApp;
let userId: number;

test.beforeAll(async () => {
  app = await startWebApp();
});

test.afterAll(() => app?.stop());

test.beforeEach(async () => {
  await app.db.delete(postVotes);
  await app.db.delete(posts);
  await app.db.delete(users);
  const [user] = await app.db.insert(users).values({ username: "alice", role: "user" }).returning();
  userId = user!.id;
});

/** Adds a post with an age that stays the same in every run. */
const addPostWithAge = (title: string, score: number, hours: number) =>
  addPost(app.db, { authorId: userId, title, score, createdAt: new Date(Date.now() - hours * HOUR) });

async function expectScreenshot(page: Page, name: string) {
  await page.goto(app.url, { waitUntil: "networkidle" });
  // The footer shows the current year, which would make the tests fail every January
  await page.getByRole("contentinfo").evaluate((footer) => {
    footer.textContent = footer.textContent!.replace(/\d{4}/, "2026");
  });
  await expect(page).toHaveScreenshot(["main-page", name], { fullPage: true });
}

test("signed out, with a full page of posts", async ({ page }) => {
  for (let i = 1; i <= 31; i++) await addPostWithAge(`Bread recipe number ${i}`, 100 - i, i);
  await expectScreenshot(page, "signed-out.png");
});

test("signed in, with votes", async ({ page }) => {
  const upId = await addPostWithAge("A post with an up vote", 3, 1);
  const downId = await addPostWithAge("A post with a down vote", 2, 2);
  await addPostWithAge("A post without a vote", 1, 48);
  await app.db.insert(postVotes).values([
    { postId: upId, userId, type: "up" },
    { postId: downId, userId, type: "down" },
  ]);

  await page.goto(`${app.url}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill("alice");
  // Not a click, which would leave the mouse over the posts
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
  await expectScreenshot(page, "signed-in.png");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("wraps long titles", async ({ page }) => {
    await addPostWithAge("A long title that needs more than one line on the narrow screen of a phone", 2, 1);
    await addPostWithAge("Unbroken".repeat(12), 1, 2);
    await expectScreenshot(page, "phone.png");
  });
});
