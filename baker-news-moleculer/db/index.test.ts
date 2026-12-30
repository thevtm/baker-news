import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import { sql } from "drizzle-orm";

import { connect, type Database } from "./index.ts";

let db: Database;

beforeEach(() => {
  db = connect();
  db.$client.on("error", () => {}); // for idle connections, as in db/mixin.ts
});

afterEach(async () => {
  if (!db.$client.ending) await isClosed(db.$client.end()); // with a limit, so that a failed test doesn't stall the run
});

/** Whether the pool closes within 2 seconds. */
const isClosed = (closing: Promise<void>) => Promise.race([closing.then(() => true), setTimeout(2_000, false)]);

test("losing the connection in a transaction fails only that transaction", async () => {
  const work = db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: number }>(sql`select pg_backend_pid() as id`);
    await db.execute(sql`select pg_terminate_backend(${rows[0]!.id}, 5000)`);
    await setTimeout(100); // no query is running when the error arrives, so nothing else would catch it
    await tx.execute(sql`select 1`);
  });
  await assert.rejects(work);
  assert.equal(await db.transaction(async () => "works again"), "works again");
});

test("the pool can close after a connection is lost at the start of a transaction", async () => {
  db.$client.once(
    "acquire",
    (client) => void client.query("select pg_terminate_backend(pg_backend_pid())").catch(() => {}),
  );
  await assert.rejects(db.transaction(async () => {}));
  assert.equal(db.$client.totalCount, 0);
  assert.ok(await isClosed(db.$client.end()), "The pool still waits for the lost connection");
});

test("a failed transaction is undone and gives its own error", async () => {
  const table = sql.identifier(`rollback_test_${process.pid}`);
  const work = db.transaction(async (tx) => {
    await tx.execute(sql`create table ${table} (id integer)`);
    throw new Error("Not today");
  });
  await assert.rejects(work, { message: "Not today" });
  assert.equal(db.$client.totalCount, 0, "A connection that may still be in the transaction must not be used again");
  await assert.rejects(db.execute(sql`select * from ${table}`));
});
