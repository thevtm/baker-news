import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { chromium, type Page } from "@playwright/test";

// `mise run coverage` loads this file before each test file. Node measures its own processes, but not the browser. So
// this saves what every page of a test ran, in the same folder and format as Node, when the page closes.
const folder = process.env.NODE_V8_COVERAGE;
if (!folder) throw new Error("Set NODE_V8_COVERAGE to the folder for the measurements");

async function save(page: Page) {
  const scripts = await page.coverage.stopJSCoverage();
  const result = scripts
    .map(({ url, scriptId, functions }) => ({ path: new URL(url).pathname, scriptId, functions }))
    // Only the built app has these. The development server changes the code too much.
    .filter(({ path }) => path.startsWith("/assets/"))
    .map(({ path, ...script }) => ({ ...script, url: pathToFileURL(resolve(`web/dist/client${path}`)).href }));
  await writeFile(join(folder!, `coverage-browser-${randomUUID()}.json`), JSON.stringify({ result }));
}

const launch = chromium.launch.bind(chromium);
chromium.launch = async (launchOptions) => {
  const browser = await launch(launchOptions);
  const openPages = new Set<Page>();

  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (pageOptions) => {
    const page = await newPage(pageOptions);
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    openPages.add(page);
    const closePage = page.close.bind(page);
    page.close = async (closeOptions) => {
      try {
        if (openPages.delete(page)) await save(page);
      } finally {
        await closePage(closeOptions);
      }
    };
    return page;
  };

  const closeBrowser = browser.close.bind(browser);
  browser.close = async (closeOptions) => {
    for (const page of openPages) await page.close();
    await closeBrowser(closeOptions);
  };
  return browser;
};
