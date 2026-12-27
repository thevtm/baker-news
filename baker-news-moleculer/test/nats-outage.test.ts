import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, connect as connectSocket, createServer, type Server, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { ServiceBroker } from "moleculer";

// The service reaches NATS through this proxy, so that the test can cut the connection without stopping NATS, which
// other tests use at the same time
const natsAddress = new URL(process.env.NATS_URL ?? "nats://localhost:4222");
const sockets = new Set<Socket>();
let proxy: Server;
let port = 0;

const namespace = `test-${randomUUID()}`;
const received: number[] = [];
let broker: ServiceBroker;

async function startProxy() {
  proxy = createServer((client) => {
    const nats = connectSocket(Number(natsAddress.port || 4222), natsAddress.hostname);
    for (const [socket, other] of [
      [client, nats],
      [nats, client],
    ] as const) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        other.destroy();
      });
      socket.pipe(other);
    }
  }).listen(port);
  await once(proxy, "listening");
  ({ port } = proxy.address() as AddressInfo);
}

async function stopProxy() {
  const closed = once(proxy, "close");
  proxy.close();
  for (const socket of sockets) socket.destroy();
  await closed;
}

before(async () => {
  await startProxy();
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
  await broker?.stop();
  const { deleteStreams } = await import("./helpers/nats.ts");
  await deleteStreams(namespace);
  await stopProxy();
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

  await stopProxy();
  await wait(25_000); // by default, the client gives up after about 20 seconds
  await startProxy();

  while (!(await isSent(2))) await wait(500); // fails until the connection is back
  while (!received.includes(2)) await wait(50);
  assert.deepEqual([...new Set(received)], [1, 2]);
});
