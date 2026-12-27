import assert from "node:assert/strict";
import { glob, readFile } from "node:fs/promises";
import { test } from "node:test";

import { generateDrizzleJson } from "drizzle-kit/api";

const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));

/** Clears the IDs, which are new each time. */
const withoutIds = (snapshot: object) => ({ ...snapshot, id: null, prevId: null });

test("every change to a schema.ts file has a migration", async () => {
  const tables: Record<string, unknown> = {};
  for await (const path of glob("services/*/schema.ts")) Object.assign(tables, await import(`../${path}`));

  // Drizzle saves what the tables look like after each migration
  const { entries } = await readJson("db/migrations/meta/_journal.json");
  const number = String(entries.at(-1).idx).padStart(4, "0");
  const migrated = await readJson(`db/migrations/meta/${number}_snapshot.json`);

  // Turned into JSON and back, to compare it with a file
  const current = JSON.parse(JSON.stringify(generateDrizzleJson(tables)));
  assert.deepEqual(withoutIds(current), withoutIds(migrated), "Run `mise run db:generate` to create the migration");
});
