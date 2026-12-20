import _ from "lodash";
import { expect } from "jsr:@std/expect";
import { spy } from "jsr:@std/testing/mock";

import { createCommands } from "../../src/commands/index.ts";
import { createQueries } from "../../src/queries/index.ts";
import { createEvents, Event, EventType, UserCreatedPostEventData } from "../../src/events/index.ts";

import { InitializeDatabaseForTests } from "../helpers/db.ts";
import { disable_leaks_test_options } from "../helpers/test-config.ts";
import { processOneEvent, eventsInQueueCount } from "../helpers/events.ts";

Deno.test("creates post", disable_leaks_test_options, async () => {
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
  const user_id = user_result.data!.user!.id;

  // Create Post
  const post_result = await commands.createPost({
    title: "Test Post",
    url: "https://example.com",
    authorId: user_id,
  });
  expect(post_result.success).toBe(true);

  const post_id = post_result.data!.post.id;

  // Check if event was emitted
  await processOneEvent(db, events);

  const event = _.last(events_spy.calls)!.args[0] as Event;
  expect(event.type).toBe(EventType.USER_CREATED_POST);
  expect((event.data! as UserCreatedPostEventData).post.id).toBe(post_id);

  // Event queue should be empty
  expect(await eventsInQueueCount(db)).toBe(0);

  await clear_db();
});
