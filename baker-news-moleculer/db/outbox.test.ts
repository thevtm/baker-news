import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { eq } from "drizzle-orm";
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
  // An update moves a row to the end of the table, so a query that doesn't sort returns this one last
  await database.db.update(usersOutbox).set({ channel: "users.created" }).where(eq(usersOutbox.id, 1));

  const sent: unknown[] = [];
  let sending = 0;
  let mostAtOnce = 0;
  const brokers = ["a", "b"].map((nodeID) => {
    const broker = new ServiceBroker({ nodeID, logger: false });
    // Replaces NATS. The wait gives the other process time to read the same message
    broker.sendToChannel = async (_channel: string, payload: unknown) => {
      mostAtOnce = Math.max(mostAtOnce, ++sending);
      await setTimeout(20);
      sent.push(payload);
      sending--;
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
  assert.equal(mostAtOnce, 1); // messages that are sent at the same time could arrive in any order
});
