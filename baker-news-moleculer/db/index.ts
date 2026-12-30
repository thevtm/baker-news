import { drizzle } from "drizzle-orm/node-postgres";

export const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/baker_news";

/**
 * Opens a connection pool. Close it with `db.$client.end()`. Connecting and queries fail if the database doesn't answer
 * in time. By default they would wait forever, and a service could not retry the message that it is handling.
 */
export function connect(url = databaseUrl) {
  const db = drizzle({ connection: { connectionString: url, connectionTimeoutMillis: 5_000, query_timeout: 20_000 } });
  // The pool only listens to idle connections. Losing one in use, as in a transaction, would crash the process. The
  // query that uses it fails too, so the error is not hidden.
  db.$client.on("connect", (client) => client.on("error", () => {}));

  // Drizzle never gives the connection back if `begin` fails. The pool would run out of connections and never close.
  db.transaction = async (work, config) => {
    const client = await db.$client.connect();
    let failed = true;
    try {
      const result = await drizzle({ client }).transaction(work, config);
      failed = false;
      return result;
    } finally {
      client.release(failed); // closes it after an error, because it may be lost or still in the transaction
    }
  };
  return db;
}

export type Database = ReturnType<typeof connect>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
