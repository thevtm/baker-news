import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { PgTable } from "drizzle-orm/pg-core";

import { connect, databaseUrl } from "../../db/index.ts";

/** Creates an empty, migrated database, so that test files can run at the same time without sharing data. */
export async function createTestDatabase() {
  const name = `baker_news_test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(databaseUrl);
  url.pathname = name;

  const admin = connect();
  await admin.execute(sql`create database ${sql.identifier(name)}`);
  const db = connect(url.href);
  // Without a listener, a connection that `setOutage` closes would crash the tests
  db.$client.on("error", () => {});

  async function drop() {
    await db.$client.end();
    await admin.execute(sql`drop database ${sql.identifier(name)}`);
    await admin.$client.end();
  }

  /** Makes the database refuse every connection and closes the open ones, or makes it work again. */
  async function setOutage(down: boolean) {
    await admin.execute(sql`alter database ${sql.identifier(name)} allow_connections ${sql.raw(String(!down))}`);
    if (down) await admin.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${name}`);
  }

  /**
   * Makes every transaction that adds a row to this table fail at the very end, after all its queries have worked.
   * Returns how to undo it.
   */
  async function failCommits(table: PgTable) {
    await db.execute(sql`
      create function fail_commit() returns trigger language plpgsql as $$ begin raise 'Commit failed'; end $$`);
    await db.execute(sql`
      create constraint trigger fail_commit after insert on ${table} deferrable initially deferred
      for each row execute function fail_commit()`);
    return () => db.execute(sql`drop function fail_commit cascade`);
  }

  try {
    await migrate(db, { migrationsFolder: "db/migrations" });
  } catch (error) {
    await drop();
    throw error;
  }

  return { db, url: url.href, setOutage, failCommits, drop };
}
