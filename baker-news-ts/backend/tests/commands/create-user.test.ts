import _ from "lodash";
import { expect } from "jsr:@std/expect";
import { spy } from "jsr:@std/testing/mock";

import { createCommands } from "../../src/commands/index.ts";
import { createQueries } from "../../src/queries/index.ts";
import { createEvents } from "../../src/events/index.ts";

import { InitializeDatabaseForTests } from "../helpers/db.ts";
import { disable_leaks_test_options } from "../helpers/test-config.ts";
import { eventsInQueueCount } from "../helpers/events.ts";

Deno.test("creates user", disable_leaks_test_options, async () => {
  const { db, clear_db } = await InitializeDatabaseForTests();

  const queries = createQueries(db);
  const events = createEvents(queries);
  const commands = createCommands(db, queries, events);

  // Spy on events
  const events_spy = spy();
  events.subject.subscribe(events_spy);

  // Create User
  const user_result = await commands.createUser({ username: "testuser" });
  expect(user_result.success).toBe(true);

  // Event queue should be empty
  expect(await eventsInQueueCount(db)).toBe(0);

  await clear_db();
});
