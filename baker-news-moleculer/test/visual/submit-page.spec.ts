import { expect, test } from "@playwright/test";

import { startWebApp, type WebApp } from "../helpers/web.ts";

let app: WebApp;

test.beforeAll(async () => {
  app = await startWebApp();
});

test.afterAll(() => app?.stop());

test("the form, with an error", async ({ page }) => {
  await page.goto(`${app.url}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill("alice");
  await page.keyboard.press("Enter");
  await page.getByRole("link", { name: "Submit" }).click();

  await page.getByLabel("Title").fill("Warm bread");
  await page.getByLabel("Link").fill("ftp://example.com");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("Use a link").waitFor();
  // The footer shows the current year, which would make the test fail every January
  await page.getByRole("contentinfo").evaluate((footer) => {
    footer.textContent = footer.textContent!.replace(/\d{4}/, "2026");
  });
  await expect(page).toHaveScreenshot(["submit-page", "form.png"], { fullPage: true });
});
