import { expect, type Page } from "@playwright/test";

/** Compares the page as it is now, without loading it again. The path is relative to the screenshots folder. */
export async function expectScreenshot(page: Page, path: string) {
  // The footer shows the current year, which would make the tests fail every January
  await page.getByRole("contentinfo").evaluate((footer) => {
    footer.textContent = footer.textContent!.replace(/\d{4}/, "2026");
  });
  await expect(page).toHaveScreenshot(path.split("/"), { fullPage: true });
}
