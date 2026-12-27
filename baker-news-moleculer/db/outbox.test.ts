import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { ServiceBroker } from "moleculer";

import { usersOutbox } from "../services/users/schema.ts";
import UsersService from "../services/users/users.service.ts";
import { createTestDatabase } from "../test/helpers/database.ts";
import { saveMessages } from "./outbox.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;

before(async () => {
  database = await createTestDatabase();
});

after(() => database?.drop());

test("two processes of a service send each message once, oldest first", { timeout: 10_000 }, async () => {
  const users = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, username: `user-${i + 1}` }));
  await saveMessages(database.db, usersOutbox, "users.created", users);

  const sent: unknown[] = [];
  const brokers = ["a", "b"].map((nodeID) => {
    const broker = new ServiceBroker({ nodeID, logger: false });
    // Replaces NATS. The wait gives the other process time to read the same message
    broker.sendToChannel = async (_channel: string, payload: unknown) => {
      sent.push(payload);
      await setTimeout(20);
    };
    broker.createService({ ...UsersService, settings: { ...UsersService.settings, databaseUrl: database.url } });
    return broker;
  });
  try {
    await Promise.all(brokers.map((broker) => broker.start()));
    while ((await database.db.$count(usersOutbox)) > 0) await setTimeout(20);
  } finally {
    await Promise.all(brokers.map((broker) => broker.stop()));
  }
  assert.deepEqual(sent, users);
});
