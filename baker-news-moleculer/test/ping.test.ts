import assert from "node:assert/strict";
import type { AddressInfo, Server } from "node:net";
import { after, before, test } from "node:test";

import { Middleware as ChannelsMiddleware } from "@moleculer/channels";
import { ServiceBroker } from "moleculer";

import ApiService from "../services/api.service.ts";
import PingService from "../services/ping.service.ts";

// No transporter and an in-memory channel adapter, so the tests don't need NATS
const broker = new ServiceBroker({
  logger: false,
  middlewares: [ChannelsMiddleware({ adapter: "Fake" })],
});

const received: unknown[] = [];
let url: string;

// The gateway adds the `rest` routes shortly after startup, then broadcasts this event
const routesReady = Promise.withResolvers<void>();

before(async () => {
  const api = broker.createService({ ...ApiService, settings: { ...ApiService.settings, port: 0 } });
  broker.createService(PingService);
  broker.createService({
    name: "listener",
    events: {
      "$api.aliases.regenerated": () => routesReady.resolve(),
    },
    channels: {
      "ping.sent": (payload: unknown) => {
        received.push(payload);
      },
    },
  });

  await broker.start();
  await routesReady.promise;

  const { port } = (api as unknown as { server: Server }).server.address() as AddressInfo;
  url = `http://localhost:${port}/api/ping`;
});

after(() => broker.stop());

const post = (body: object) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("GET /api/ping replies", async () => {
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { pong: true, nodeID: broker.nodeID });
});

test("POST /api/ping sends the message to the channel", async () => {
  const response = await post({ message: "hello" });
  assert.equal(response.status, 200);
  assert.deepEqual(received, [{ message: "hello" }]);
});

test("POST /api/ping rejects an invalid message", async () => {
  const response = await post({});
  assert.equal(response.status, 422);
});

test("actions are not reachable by name", async () => {
  const response = await fetch(url.replace("/ping", "/ping/send"));
  assert.equal(response.status, 404);
});
