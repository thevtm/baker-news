import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";

import { ServiceBroker } from "moleculer";

import { findFreePort } from "../test/helpers/web.ts";
import lab from "./lab.service.ts";

let broker: ServiceBroker;
let port: number;

before(async () => {
  port = await findFreePort();
  broker = new ServiceBroker({ logger: false });
  broker.createService({ ...lab, settings: { ...lab.settings, server: { enabled: false, port } } });
  broker.createService({ name: "greeter", actions: { hello: (ctx) => `Hello ${ctx.params.name}` } });
  await broker.start();
});

after(() => broker?.stop());

/** Calls an action the way the page does. Not with `fetch`, which doesn't allow another Host header. */
function callAction(headers: Record<string, string>) {
  return new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const url = `http://127.0.0.1:${port}/api/actions/call`;
    const call = request(url, { method: "POST", headers }, async (response) => {
      resolve({ status: response.statusCode, body: (await response.toArray()).join("") });
    });
    call.on("error", reject);
    call.end(JSON.stringify({ action: "greeter.hello", params: { name: "Alice" } }));
  });
}

test("the page can call an action", async () => {
  const page = await fetch(`http://localhost:${port}`);
  assert.match(await page.text(), /<html/);
  assert.equal(page.headers.get("x-frame-options"), "DENY");

  const { status, body } = await callAction({ host: `localhost:${port}`, origin: `http://localhost:${port}` });
  assert.equal(status, 200);
  assert.equal(JSON.parse(body).response, "Hello Alice");
});

test("other websites can't call an action", async () => {
  assert.equal((await callAction({ host: `localhost:${port}`, origin: "https://example.com" })).status, 403);
  // A website whose domain points to 127.0.0.1
  const host = `example.com:${port}`;
  assert.equal((await callAction({ host, origin: `http://${host}` })).status, 403);
});
