import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { connect, databaseUrl } from "../../db/index.ts";

/** Creates an empty, migrated database, so that test files can run at the same time without sharing data. */
export async function createTestDatabase() {
  const name = `baker_news_test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(databaseUrl);
  url.pathname = name;

  const admin = connect();
  await admin.execute(sql`create database ${sql.identifier(name)}`);
  const db = connect(url.href);

  async function drop() {
    await db.$client.end();
    await admin.execute(sql`drop database ${sql.identifier(name)}`);
    await admin.$client.end();
  }

  try {
    await migrate(db, { migrationsFolder: "db/migrations" });
  } catch (error) {
    await drop();
    throw error;
  }

  return { db, url: url.href, drop };
}
