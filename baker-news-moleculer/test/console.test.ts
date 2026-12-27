import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { type Browser, chromium, type Page } from "@playwright/test";

import { addPost, addUser } from "./helpers/broker.ts";
import { developmentServer, startWebApp, type WebApp } from "./helpers/web.ts";

// The broker in the browser's console, which only the development server has
let app: WebApp;
let browser: Browser;
let page: Page;
let userId: number;
let postId: number;

before(
  async () => {
    [app, browser] = await Promise.all([startWebApp(developmentServer), chromium.launch()]);
    userId = await addUser(app.db, "alice");
    postId = await addPost(app.db, { authorId: userId, title: "Fresh bread" });

    page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    const ready = page.waitForEvent("console", (message) => message.text().includes("type dev.help()"));
    const connected = page.waitForResponse((response) => response.url().includes("/updates"));
    await page.goto(app.url);
    await Promise.all([ready, connected]);
  },
  { timeout: 60_000 },
);

after(async () => {
  await browser?.close();
  await app?.stop();
});

/** Runs an expression as if someone typed it in the console. */
const type = (expression: string) => page.evaluate<any>(expression);

test("calls an action as any user, by its name or its shortcut", async () => {
  const options = `{ meta: { user: { id: ${userId} } } }`;
  const up = await type(`dev.broker.call("posts.vote", { id: ${postId}, vote: "up" }, ${options})`);
  assert.equal(up.score, 1);
  const none = await type(`dev.actions.posts.vote({ id: ${postId}, vote: "none" }, ${options})`);
  assert.equal(none.score, 0);
});

test("shows why a call failed", async () => {
  await assert.rejects(type(`dev.actions.posts.vote({ id: ${postId}, vote: "up" })`), /Sign in to vote/);
  const error = await type(`dev.actions.posts.get({ id: "one" }).catch(({ name, data }) => ({ name, data }))`);
  assert.equal(error.name, "ValidationError");
  assert.equal(error.data[0].field, "id");
  // Its result contains itself, so it can't be sent as JSON. The server keeps running.
  await assert.rejects(type(`dev.broker.call("$node.list", { withServices: true })`), /circular structure/);
  assert.ok(await type(`dev.broker.call("posts.list")`));
});

test("help lists the actions of the running services with their parameters", async () => {
  // Not known when the page was opened
  app.services.createService({
    name: "bakery",
    actions: { bake: { params: { bread: "string|min:3", minutes: { type: "number", optional: true } }, handler() {} } },
  });
  await app.services.waitForServices("bakery");
  // Moleculer tells the other nodes about a new service up to a second later
  await page.waitForFunction(`dev.broker.call("bakery.bake", { bread: "rye" }).then(() => true, () => false)`);

  const printed = page.waitForEvent("console", (message) => message.text().includes("Actions of the running services"));
  await type("dev.help()");
  const help = (await printed).text();
  assert.match(help, /\nbakery\.bake\n {4}bread: string, min:3\n {4}minutes: number, optional\n/);
  assert.match(help, /\nposts\.vote\n {4}id: number, .*\n {4}vote: enum, values: \["up","down","none"\]\n/);
  assert.equal(await type("typeof dev.actions.bakery.bake"), "function");
});

test("lists the actions with Moleculer's own action", async () => {
  const names = await type(`dev.broker.call("$node.actions").then((list) => list.map(({ name }) => name))`);
  assert.ok(names.includes("posts.list"));
  assert.ok(names.includes("$node.actions"));
});

test("sends events", async () => {
  await type(`dev.broker.emit("posts.scoreChanged", { id: ${postId}, score: 20, scoreVersion: 100 })`);
  await page.getByText("20 points").waitFor();
  await type(`dev.broker.broadcast("posts.scoreChanged", { id: ${postId}, score: 30, scoreVersion: 101 })`);
  await page.getByText("30 points").waitFor();
});

test("other websites can't call an action", async () => {
  const callFrom = async (origin?: string) => {
    const headers = origin ? { origin } : undefined;
    const body = JSON.stringify({ method: "call", name: "posts.list" });
    return (await fetch(`${app.url}/__broker`, { method: "POST", headers, body })).status;
  };
  assert.equal(await callFrom(app.url), 200);
  assert.equal(await callFrom(), 403);
  assert.equal(await callFrom("https://example.com"), 403);
  // Another app on this computer
  assert.equal(await callFrom("http://localhost:1"), 403);
  // A website whose domain points to 127.0.0.1
  assert.equal(await callFrom(app.url.replace("localhost", "example.com")), 403);
});
