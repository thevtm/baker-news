import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";

import { faker } from "@faker-js/faker";
import { chromium } from "@playwright/test";

import { seed } from "#db/seed.ts";
import { call } from "#services/actions.ts";
import { findFreePort, startWebApp } from "#test/helpers/web.ts";

// Runs Bombadil on the built web app, with a database of its own. It clicks and types at random, and checks the rules
// in rules.ts after every step. See docs/testing.md.

const { values: options } = parseArgs({
  options: {
    time: { type: "string", default: "1m" },
    "keep-going": { type: "boolean", default: false },
    reproduce: { type: "string" },
  },
});

const app = await startWebApp();

// When someone stops this script, it still has to stop Bombadil and remove the database. Moleculer would end the process
// before that.
let isInterrupted = false;
let bombadil: ChildProcess | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.removeAllListeners(signal).on(signal, () => {
    process.exitCode = 1;
    isInterrupted = true;
    bombadil?.kill(signal);
  });
}

try {
  faker.seed(1); // the same data every time, so that a run can be repeated
  await seed(app.services);
  await addLongThread();
  if (!isInterrupted) await runBombadil();
} finally {
  await app.stop();
}

async function runBombadil() {
  const traces = "fuzz/traces";
  await mkdir(traces, { recursive: true });
  const trace = `${traces}/${new Date().toISOString().replaceAll(":", "-")}.bin`;

  // The browser that the other tests use, so that nobody has to install another one
  const debuggingPort = await findFreePort();
  const browser = await chromium.launch({
    args: [`--remote-debugging-port=${debuggingPort}`],
    handleSIGINT: false,
    handleSIGTERM: false,
  });
  const limits = options.reproduce
    ? ["--reproduce", options.reproduce]
    : ["--time-limit", options.time, ...(options["keep-going"] ? [] : ["--exit-on-violation"])];
  const debuggerUrl = `http://127.0.0.1:${debuggingPort}`;
  bombadil = spawn(
    "node_modules/.bin/bombadil",
    [
      "browser",
      "test-external",
      "--remote-debugger",
      debuggerUrl,
      "--create-target",
      "--output-path",
      trace,
      ...limits,
      app.url,
      "fuzz/rules.ts",
    ],
    { stdio: "inherit" },
  );
  const [exitCode] = (await once(bombadil, "exit")) as [number | null];
  await browser.close();

  console.log(`\nTo see every step:   pnpm exec bombadil browser inspect ${trace}`);
  const hasBrokenRule = exitCode === 2; // other codes mean that the run itself failed
  if (hasBrokenRule && !options.reproduce) console.log(`To repeat the steps: mise run fuzz --reproduce ${trace}`);
  process.exitCode ??= exitCode ?? 1;
}

/** Adds a post with two pages of comments, and with replies to replies. The sample data has neither. */
async function addLongThread() {
  const { id: userId } = await call(app.services, "users.signIn", { username: "alice" });
  const as = { meta: { user: { id: userId } } };
  const post = { title: "The longest thread about bread", url: "https://example.com" };
  const { id: postId } = await call(app.services, "posts.create", post, as);
  await call(app.services, "posts.vote", { id: postId, vote: "up" }, as);
  let parentId: number | undefined;
  for (let i = 1; i <= 110; i++) {
    const comment = { postId, parentId: i % 12 === 0 ? undefined : parentId, content: `Loaf number ${i}` };
    parentId = (await call(app.services, "comments.create", comment, as)).id;
  }
}
