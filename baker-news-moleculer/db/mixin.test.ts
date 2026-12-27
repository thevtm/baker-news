import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { sql } from "drizzle-orm";
import type { ServiceBroker, ServiceSchema } from "moleculer";

import { startBroker } from "../test/helpers/broker.ts";
import { createTestDatabase } from "../test/helpers/database.ts";
import { DatabaseMixin, type DatabaseSettings, type DatabaseVars } from "./mixin.ts";

const TestService: ServiceSchema<DatabaseSettings, object, DatabaseVars> = {
  name: "test",
  mixins: [DatabaseMixin],
  actions: {
    async connectionId() {
      const { rows } = await this.db.execute<{ id: number }>(sql`select pg_backend_pid() as id`);
      return rows[0]!.id;
    },
  },
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, TestService);
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

test("a service survives a lost database connection", async () => {
  const id = await broker.call<number>("test.connectionId");
  await database.db.execute(sql`select pg_terminate_backend(${id}, 5000)`);
  assert.notEqual(await broker.call<number>("test.connectionId"), id);
});

test("other nodes don't get the database address", () => {
  const { services } = broker.registry.getLocalNodeInfo();
  const service = services.find((info) => info.name === "test");
  assert.ok(service);
  assert.ok(!JSON.stringify(service).includes(database.url));
});

test("a service can be stopped twice", async () => {
  const other = await startBroker(database.url, TestService);
  const errors: unknown[] = [];
  other.localBus.on("$broker.error", ({ error }: { error: unknown }) => errors.push(error));
  await Promise.all([other.stop(), other.stop()]);
  assert.deepEqual(errors, []);
});
