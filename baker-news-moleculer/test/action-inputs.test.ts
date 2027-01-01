import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import * as fc from "fast-check";
import { Errors, type ServiceBroker } from "moleculer";

import CommentsService from "#services/comments/comments.service.ts";
import PostsService from "#services/posts/posts.service.ts";
import UsersService from "#services/users/users.service.ts";

import { text } from "./helpers/arbitraries.ts";
import { addComment, addPost, addUser, startBroker } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";

// Calls every action with random input, made from the rules in its `params`. An action may refuse the input, but must
// never fail with an internal error
const RUNS = Number(process.env.ACTION_INPUTS_RUNS ?? 300);

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;

before(async () => {
  database = await createTestDatabase();
  broker = await startBroker(database.url, UsersService, PostsService, CommentsService);
  // The first ones have the IDs 1 to 3, which the random input often has
  for (const username of ["alice", "bob", "carol"]) {
    const authorId = await addUser(database.db, username);
    const postId = await addPost(database.db, { authorId });
    await addComment(database.db, { postId, authorId });
  }
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

type Rule = { type: string; min?: number; max?: number; values?: string[]; items?: Rule };

/** Input that follows the rule of a parameter, or nearly. */
function inputFor({ type, min = 0, max, values = [], items }: Rule): fc.Arbitrary<unknown> {
  switch (type) {
    case "number": {
      // Without a limit, try numbers that PostgreSQL can't store
      const limit = max ?? Number.MAX_SAFE_INTEGER - 1;
      return fc.oneof(
        { weight: 6, arbitrary: fc.integer({ min, max: min + 4 }) },
        { weight: 3, arbitrary: fc.integer({ min, max: limit }) },
        { weight: 1, arbitrary: fc.constantFrom(min - 1, min + 0.5, limit, limit + 1) },
      );
    }
    case "string": {
      const limit = max ?? 3_000;
      // Harmless characters, because one that is refused would hide what happens at the limits
      const harmless = (minLength: number, maxLength: number) =>
        fc.string({ unit: fc.constantFrom("a", "B", "7"), minLength, maxLength, size: "max" });
      return fc.oneof(
        harmless(min, limit),
        fc.constantFrom(min - 1, min, limit, limit + 1).map((length) => "a".repeat(Math.max(length, 0))),
        text({ maxLength: 20 }),
        text({ minLength: min, maxLength: limit + 1 }),
        fc.webUrl({ withFragments: true, withQueryParameters: true }),
        fc.oneof(text({ maxLength: 20 }), harmless(0, limit)).map((path) => `https://example.com/${path}`),
      );
    }
    case "enum":
      return fc.constantFrom(...values);
    case "array": {
      // Without a limit, try more items than a query can have parameters
      const limit = max ?? 70_000;
      const tooMany = inputFor(items!).map((item) => Array(limit + 1).fill(item));
      return fc.oneof(
        { weight: 20, arbitrary: fc.array(inputFor(items!), { maxLength: Math.min(limit, 50), size: "max" }) },
        { weight: 1, arbitrary: tooMany },
      );
    }
    default:
      throw new Error(`Add random input for a rule with the type "${type}"`);
  }
}

// The validator fails with a TypeError when it puts such a value into its error message. The input is refused anyway
const breaksValidator = (value: unknown) => JSON.stringify(value).includes('"toString"');

/** Mostly input that follows the rule, or the value is missing or something else. */
const anyInputFor = (rule: Rule) =>
  fc.oneof(
    { weight: 18, arbitrary: inputFor(rule) },
    { weight: 1, arbitrary: fc.constant(undefined) },
    { weight: 1, arbitrary: fc.jsonValue().filter((value) => !breaksValidator(value)) },
  );

const meta = fc.oneof(
  { weight: 5, arbitrary: fc.integer({ min: 1, max: 3 }).map((id) => ({ user: { id } })) },
  { weight: 1, arbitrary: fc.constant({ user: null }) },
);

for (const service of [UsersService, PostsService, CommentsService]) {
  for (const [action, definition] of Object.entries(service.actions!)) {
    const rules = (definition as { params?: Record<string, Rule> }).params;
    if (!rules) continue; // takes no input
    const name = `${service.name}.${action}`;

    test(`${name} gives a result or refuses the input`, async () => {
      const inputs = Object.fromEntries(Object.entries(rules).map(([key, rule]) => [key, anyInputFor(rule)]));
      const params = fc.record(inputs, { noNullPrototype: true });
      let results = 0;
      const neverBreaks = fc.property(params, meta, async (params, meta) => {
        try {
          const result = await broker.call(name, params, { meta });
          results++;
          // Between processes, the result travels as JSON
          assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
        } catch (error) {
          if (!(error instanceof Errors.MoleculerClientError)) throw error;
        }
      });
      // It waits up to a second for a post that doesn't exist
      const numRuns = name === "posts.waitUntilListed" ? 10 : RUNS;
      await fc.assert(neverBreaks, { numRuns });
      assert.ok(results > 0, "it refused every input, so this test checked very little");
    });
  }
}
