import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { chromium } from "@playwright/test";

import { buildPage } from "./build.ts";
import { readGraph } from "./code.ts";

// Without the Git settings of the person or of a Git command that runs the tests
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
process.env.GIT_CONFIG_GLOBAL = devNull;
process.env.GIT_CONFIG_NOSYSTEM = "1";

/** Creates a Git repository with these files, and removes it after the test. */
async function createRepository(t: TestContext, files: Record<string, string>) {
  const cwd = await mkdtemp(join(tmpdir(), "dependency-graph-"));
  t.after(() => rm(cwd, { recursive: true }));
  execFileSync("git", ["init", "--quiet"], { cwd });
  for (const [path, code] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), code);
  }
  return cwd;
}

/** Writes each link in one line, such as "a.ts > b.ts, call: posts.list". */
const linksOf = (cwd: string) =>
  readGraph(cwd)
    .links.map(({ from, to, kind, names }) => `${from} > ${to}, ${[kind, ...names].join(": ")}`)
    .toSorted();

const services = {
  "services/posts/contract.ts": `
    export interface PostsActions { "posts.list": object; "posts.get": object }
    export interface PostsEvents { "posts.changed": object }
  `,
  "services/posts/posts.service.ts": `
    export default {
      name: "posts",
      channels: { async "users.created"() {} },
      actions: { list: { handler() { broadcast(ctx, "posts.changed", {}) } }, async get() {} },
    };
  `,
  "services/users/contract.ts": `
    export interface UsersActions { "users.get": object }
    export interface UsersMessages { "users.created": object }
  `,
  "services/users/users.service.ts": `
    const service: ServiceSchema = { name: "users", actions: { get: {} } };
    saveMessages(tx, outbox, "users.created", []);
  `,
};

test("finds imports, and which ones are only for types", async (t) => {
  const cwd = await createRepository(t, {
    "a.ts": `
      import { b } from "./b.ts";
      import type { C } from "./folder/c.tsx";
      import { type D } from "./d.ts";
      import type { E } from "./e.ts";
      import { e } from "./e.ts";
      import "node:fs";
      export * from "./f.ts";
      type G = import("./g.ts").G;
      import style from "./style.css?url";
      import(\`./\${name}.ts\`);
    `,
    "folder/c.tsx": `const Page = () => <p>{import("../b")}</p>;`,
    ...Object.fromEntries(["b.ts", "d.ts", "e.ts", "f.ts", "g.ts", "style.css"].map((path) => [path, ""])),
  });

  assert.deepEqual(linksOf(cwd), [
    "a.ts > b.ts, import",
    "a.ts > d.ts, import",
    "a.ts > e.ts, import",
    "a.ts > f.ts, import",
    "a.ts > folder/c.tsx, type import",
    "a.ts > g.ts, type import",
    "a.ts > style.css, import",
    "folder/c.tsx > b.ts, import",
  ]);
  assert.deepEqual(readGraph(cwd).problems, []);
});

test("follows the # names of the closest package.json", async (t) => {
  const cwd = await createRepository(t, {
    "package.json": JSON.stringify({ name: "root", imports: { "#db/*": "./db/*", "#config.ts": "./config.ts" } }),
    "web/package.json": JSON.stringify({
      name: "web",
      imports: { "#db/*": "root/db/*", "#web/*": "./src/*", "#solid": "solid-js" },
    }),
    "config.ts": 'import type { Database } from "#db/index.ts";',
    "db/index.ts": 'import "#config.ts"; import "#web/page.ts"; import "#db/missing.ts";',
    "web/src/page.ts": 'import "#db/index.ts"; import "#web/style.css?url"; import "#solid";',
    "web/src/style.css": "",
  });

  assert.deepEqual(linksOf(cwd), [
    "config.ts > db/index.ts, type import",
    "db/index.ts > config.ts, import",
    "web/src/page.ts > db/index.ts, import",
    "web/src/page.ts > web/src/style.css, import",
  ]);
  assert.deepEqual(readGraph(cwd).problems, [
    "db/index.ts imports #web/page.ts, which is not a code file here",
    "db/index.ts imports #db/missing.ts, which is not a code file here",
  ]);
});

test("finds calls, events and stored messages by their names", async (t) => {
  const cwd = await createRepository(t, {
    ...services,
    "web.ts": `
      vote("posts.list");
      callService("posts.get", {});
      callService("users.get", {});
      broker.createService({ name: "web", events: { "posts.changed"() {} } });
      type Params = Actions["posts.list"];
      onEvent("posts.changed", listener);
      handleOnce(db, table, "users.created", id);
    `,
    "web.test.ts": `call(broker, "posts.list", {});`,
  });

  assert.deepEqual(linksOf(cwd), [
    "services/posts/posts.service.ts > web.ts, event: posts.changed",
    "services/users/users.service.ts > services/posts/posts.service.ts, stored message: users.created",
    "web.ts > services/posts/posts.service.ts, call: posts.list: posts.get",
    "web.ts > services/users/users.service.ts, call: users.get",
  ]);
});

test("finds the file that handles an address", async (t) => {
  const cwd = await createRepository(t, {
    "page.ts": 'new EventSource(`/updates?ids=${ids}`); fetch("https://example.com/updates");',
    "client.ts": 'fetch("/api"); navigate("/updates");',
    "other.ts": 'fetch("/api");',
    "plugin.ts": 'server.middlewares.use("/api", handle);',
    "route.ts": 'export const Route = createFileRoute("/updates")({});',
  });
  assert.deepEqual(linksOf(cwd), [
    "client.ts > plugin.ts, HTTP: /api",
    "other.ts > plugin.ts, HTTP: /api",
    "page.ts > route.ts, HTTP: /updates",
  ]);
});

test("reports what it can't connect", async (t) => {
  const cwd = await createRepository(t, {
    "services/posts/contract.ts": 'export interface PostsActions { "posts.list": object }',
    "a.ts": 'import "./missing.ts"; call(broker, "posts.list", {}); fetch("/nowhere");',
  });
  assert.deepEqual(readGraph(cwd).problems, [
    "a.ts imports ./missing.ts, which is not a code file here",
    "a.ts uses posts.list, but no service handles it",
    "a.ts opens /nowhere, but no file handles it",
  ]);
});

test("says which file has a syntax error", async (t) => {
  const cwd = await createRepository(t, { "wrong.ts": "const = 1;" });
  assert.throws(() => readGraph(cwd), /wrong\.ts has a syntax error/);
});

test("the page shows the links of the file that you click", async (t) => {
  const cwd = await createRepository(t, {
    ...services,
    "services/users/index.ts": 'export type * from "./contract.ts";',
    "services/posts/names.ts": 'import type { User } from "../users/index.ts";',
    "new-folder/</script>.ts": 'import { list } from "../../services/posts/posts.service.ts";',
    "test/posts.test.ts": 'import posts from "../services/posts/posts.service.ts";',
  });
  const git = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  execFileSync("git", ["add", "--all"], { cwd });
  execFileSync("git", [...git, "commit", "--quiet", "--message", "Code"], { cwd });
  const path = join(cwd, "graph.html");
  await writeFile(path, buildPage(cwd).html);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(`file://${path}`);
  const details = page.locator("#details");

  assert.equal(await page.locator("h1").textContent(), "No service imports private files of another");
  assert.equal(await page.locator(".file").count(), 7);
  await page.getByRole("button", { name: "services/posts/posts.service.ts" }).first().click();
  assert.equal(await page.locator(".link.on").count(), 2);
  assert.match((await details.textContent())!, /Imported by 1 file and 1 test file/);
  assert.match(
    (await details.textContent())!,
    /users\.service\.tsReceived by this file, stored message: users\.created/,
  );

  await page.getByLabel("Tests").check();
  assert.equal(await page.locator(".file").count(), 8);
  assert.equal(await page.locator(".link.on").count(), 3);

  await page.getByLabel("Find a file").fill("users.serv");
  await page.keyboard.press("Enter");
  assert.equal(await details.locator("h2").textContent(), "services/users/users.service.ts");
  await page.getByRole("button", { name: "Show all" }).click();
  // The focus stays visible on a file that is also highlighted
  await page.locator('.file[data-file="services/users/users.service.ts"]').press("Enter");
  assert.equal(await details.locator("h2").textContent(), "services/users/users.service.ts");
  assert.equal(await page.locator(".file.on:focus rect").evaluate((box) => getComputedStyle(box).strokeWidth), "2px");
  await page.getByRole("button", { name: "Show all" }).click();
  assert.equal(await details.locator("h2").textContent(), "Most imported files");
  assert.deepEqual(errors, []);
});
