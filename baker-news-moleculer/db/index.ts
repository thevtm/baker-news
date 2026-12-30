import { drizzle } from "drizzle-orm/node-postgres";

export const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/baker_news";

/**
 * Opens a connection pool. Close it with `db.$client.end()`. Connecting and queries fail if the database doesn't answer
 * in time. By default they would wait forever, and a service could not retry the message that it is handling.
 */
export function connect(url = databaseUrl) {
  return drizzle({ connection: { connectionString: url, connectionTimeoutMillis: 5_000, query_timeout: 20_000 } });
}

export type Database = ReturnType<typeof connect>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
