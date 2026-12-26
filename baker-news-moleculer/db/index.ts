import { drizzle } from "drizzle-orm/node-postgres";

export const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/baker_news";

/** Opens a connection pool. Close it with `db.$client.end()`. */
export function connect(url = databaseUrl) {
  return drizzle(url);
}

export type Database = ReturnType<typeof connect>;
