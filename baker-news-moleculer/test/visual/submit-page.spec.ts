import { test } from "@playwright/test";

import { signIn, startWebApp, type WebApp } from "#test/helpers/web.ts";

import { expectScreenshot } from "./screenshot.ts";

let app: WebApp;

test.beforeAll(async () => {
  app = await startWebApp();
});

test.afterAll(() => app?.stop());

test("the form, with an error", async ({ page }) => {
  await signIn(page, app, "alice");
  await page.getByRole("link", { name: "Submit" }).click();

  await page.getByLabel("Title").fill("Warm bread");
  await page.getByLabel("Link").fill("ftp://example.com");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("Use a link").waitFor();
  await expectScreenshot(page, "submit-page/form.png");
});
