import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, connect as connectSocket, createServer, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { ServiceBroker } from "moleculer";

// The service reaches NATS through this proxy, so that the test can cut the connection without stopping NATS, which
// other tests use at the same time
const natsAddress = new URL(process.env.NATS_URL ?? "nats://localhost:4222");
const sockets = new Set<Socket>();
let isDown = false;
let broker: ServiceBroker;

const namespace = `test-${randomUUID()}`;
const received: number[] = [];

// Keeps its port during an outage, or another test could take it
const proxy = createServer((client) => {
  client.on("error", () => {});
  if (isDown) return client.destroy();
  const nats = connectSocket(Number(natsAddress.port || 4222), natsAddress.hostname);
  nats.on("error", () => {});
  client.on("close", () => nats.destroy());
  nats.on("close", () => client.destroy());
  client.pipe(nats).pipe(client);
  sockets.add(client);
  client.on("close", () => sockets.delete(client));
});

function setOutage(down: boolean) {
  isDown = down;
  if (down) for (const socket of sockets) socket.destroy();
}

before(async () => {
  await once(proxy.listen(0), "listening");
  const { port } = proxy.address() as AddressInfo;
  // Set before anything loads the config, which reads the address only once. So the imports above must not load it
  process.env.NATS_URL = `nats://localhost:${port}`;
  const { default: config, createChannels } = await import("../moleculer.config.ts");
  broker = new ServiceBroker({ ...config, namespace, middlewares: [createChannels()], logger: false });
  broker.createService({
    name: "receiver",
    channels: { "test.sent": ({ id }: { id: number }) => void received.push(id) },
  });
  await broker.start();
});

after(async () => {
  setOutage(false); // stopping needs NATS
  await broker?.stop();
  const { deleteStreams } = await import("./helpers/nats.ts");
  await deleteStreams(namespace);
  proxy.close();
});

test("a service gets messages again after NATS was down for a while", { timeout: 50_000 }, async ({ signal }) => {
  // The signal ends the loops below when the time limit is reached. Otherwise they would never stop
  const wait = (milliseconds: number) => setTimeout(milliseconds, undefined, { signal });
  const isSent = (id: number) =>
    broker.sendToChannel("test.sent", { id }).then(
      () => true,
      () => false,
    );

  assert.ok(sockets.size > 0, "The service doesn't use the proxy");
  assert.ok(await isSent(1));
  while (!received.includes(1)) await wait(50);

  setOutage(true);
  await wait(25_000); // by default, the client gives up after about 20 seconds
  setOutage(false);

  while (!(await isSent(2))) await wait(500); // fails until the connection is back
  while (!received.includes(2)) await wait(50);
  assert.deepEqual([...new Set(received)], [1, 2]);
});
