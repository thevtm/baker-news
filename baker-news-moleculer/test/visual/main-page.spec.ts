import { expect, type Page, test } from "@playwright/test";

import { call } from "../../services/actions.ts";
import { posts, postVotes } from "../../services/posts/schema.ts";
import { users } from "../../services/users/schema.ts";
import { addPost, addUser } from "../helpers/broker.ts";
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
  userId = await addUser(app.db, "alice");
});

/** Adds a post with an age that stays the same in every run. */
const addPostWithAge = (title: string, score: number, hours: number) =>
  addPost(app.db, { authorId: userId, title, score, createdAt: new Date(Date.now() - hours * HOUR) });

const openMainPage = (page: Page) => page.goto(app.url, { waitUntil: "networkidle" });

async function signIn(page: Page, username: string) {
  await page.goto(`${app.url}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill(username);
  // Not a click, which would leave the mouse over the posts
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
}

/** Compares the page as it is now, without loading it again. */
async function expectScreenshot(page: Page, name: string) {
  // The footer shows the current year, which would make the tests fail every January
  await page.getByRole("contentinfo").evaluate((footer) => {
    footer.textContent = footer.textContent!.replace(/\d{4}/, "2026");
  });
  await expect(page).toHaveScreenshot(["main-page", name], { fullPage: true });
}

test("signed out, with a full page of posts", async ({ page }) => {
  for (let i = 1; i <= 31; i++) await addPostWithAge(`Bread recipe number ${i}`, 100 - i, i);
  await openMainPage(page);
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

  await signIn(page, "alice");
  await openMainPage(page);
  await expectScreenshot(page, "signed-in.png");
});

test("a notice for a new post, and the post after a click", async ({ page }) => {
  await addPostWithAge("Fresh bread", 2, 1);
  await addPostWithAge("Old bread", 1, 2);
  await openMainPage(page);

  const params = { title: "Warm bread", url: "https://example.com" };
  await call(app.services, "posts.create", params, { meta: { user: { id: userId } } });
  const notice = page.getByRole("button", { name: "Show new posts" });
  await notice.waitFor();
  await expectScreenshot(page, "new-posts-notice.png");

  await notice.click();
  await page.getByRole("region", { name: "New posts" }).getByText("Warm bread").waitFor();
  await notice.waitFor({ state: "detached" });
  await expectScreenshot(page, "new-posts.png");
});

test("a new score after another person votes", async ({ page, browser }) => {
  await addPostWithAge("Fresh bread", 2, 1);
  await addPostWithAge("Old bread", 2, 2);
  await signIn(page, "alice");
  await openMainPage(page);

  // Has its own cookies, so this is another person
  const otherPage = await browser.newPage();
  await signIn(otherPage, "bob");
  await openMainPage(otherPage);
  const oldBread = (view: Page) => view.getByRole("listitem").filter({ hasText: "Old bread" });
  await oldBread(otherPage).getByRole("button", { name: "Vote up" }).click();

  // Alice's page shows the new score, but not Bob's vote, and the post keeps its place below a lower score
  await oldBread(page).getByText("3 points").waitFor();
  await expectScreenshot(page, "score-after-another-vote.png");
  await otherPage.close();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("wraps long titles", async ({ page }) => {
    await addPostWithAge("A long title that needs more than one line on the narrow screen of a phone", 2, 1);
    await addPostWithAge("Unbroken".repeat(12), 1, 2);
    await openMainPage(page);
    await expectScreenshot(page, "phone.png");
  });
});
