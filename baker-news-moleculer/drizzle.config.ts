import { defineConfig } from "drizzle-kit";

import { databaseUrl } from "./db/index.ts";

export default defineConfig({
  dialect: "postgresql",
  // Each service keeps its tables in its own PostgreSQL schema, defined in its own folder
  schema: "./services/*/schema.ts",
  out: "./db/migrations",
  dbCredentials: { url: databaseUrl },
});
