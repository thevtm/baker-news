# Testing

Part of the documentation of [Baker News (Moleculer)](../README.md).

## Tests

`mise run check` runs the tests after the other checks, and `mise run test` runs only the tests. For each pull request,
GitHub runs the checks, the tests and the visual tests, in [moleculer.yml](../../.github/workflows/moleculer.yml).

A test of one service or file is next to the code it tests, such as `services/posts/posts.test.ts`. The `test` folder has
the tests that cover several parts of the app, the migration test, and the helpers that all tests share. `mise run test`
finds every file that ends in `.test.ts`, in any folder.

Both commands start PostgreSQL and NATS, because the tests use them:

- **Service tests** run one service, without NATS.
- **Web tests** use the built web app in a real browser, with [Playwright](https://playwright.dev/), real services and
  real NATS. The test of the [broker in the browser's console](web-app.md#broker-in-the-browsers-console) uses the
  development server instead, because the build doesn't have it.
- **Start test** runs `pnpm run start`, and checks that the page works and doesn't wait forever for a stuck database.
- **Migration test** fails if you change a `schema.ts` file without creating a migration.
- **Message tests** use real NATS, because the in-memory replacement does not retry messages or keep failed ones.
- **Random-use test** uses the services in a random order and compares the result with what it did. See
  [below](#random-use-test).

Tests that need a database create their own and drop it afterwards, so your data is not touched.
See [test/helpers/database.ts](../test/helpers/database.ts).

### Random-use test

The other tests check situations that someone thought of. [test/random-use.test.ts](../test/random-use.test.ts) looks for
the rest. It signs people in, submits posts, comments, replies and votes in a random order. Meanwhile it stops and starts
services, sends messages twice and corrects comment counts. It keeps its own simple record of what it did. Halfway and at the
end, the services must agree with it. For example, the score of a post must equal its votes.

Every run is different, so this test can fail in a pull request that did not cause the problem. The error shows the last
steps, a seed and the number of steps. With both numbers you can repeat the same steps, but not their exact timing:

```sh
RANDOM_USE_SEED=<seed> RANDOM_USE_STEPS=<steps> node --test test/random-use.test.ts
RANDOM_USE_STEPS=2000 node --test test/random-use.test.ts # a longer run, to search for problems
```

### Visual tests

`mise run test:visual` takes screenshots of the main page, also after live updates, of the submit page and of the page of a post. It compares them with the reference
images in [test/visual/screenshots](../test/visual/screenshots).

If a test fails, run `pnpm exec playwright show-report` to see what changed. On GitHub, the same report is in the
`visual-test-report` artifact of the run. If the change is intended, replace the reference images and commit them:

```sh
mise run test:visual --update-snapshots
```

The browser runs in a container (`browser` in [compose.yml](../compose.yml)), because fonts differ between computers. The
first run downloads it, which is about 1 GB. When you update `@playwright/test`, update both versions in `compose.yml`
as well.

## UI fuzzer

`mise run fuzz` runs [Bombadil](https://github.com/antithesishq/bombadil), which uses the web app like an impatient person.
It clicks, types, goes back, reloads and resizes the window at random, about 10 times a second. After every step it checks
the rules for the pages. It uses the built app with its own database, filled with sample data, so your data is not touched.

It is not part of `mise run check` and doesn't run on GitHub, because every run is different. Run it after you change what
a page does. It stops after a minute, or when a page breaks a rule:

```sh
mise run fuzz                     # one minute
mise run fuzz --time 10m          # longer, to search for rare problems
mise run fuzz --keep-going        # don't stop at the first broken rule
mise run fuzz --reproduce <trace> # repeat the steps of an earlier run
```

Each run saves a trace in `fuzz/traces`, and prints the command to open it. You then see every step with a screenshot.
Repeating a run doesn't always work, because the timing differs. If Bombadil says that the "reproduction and original test
diverged", try again. The exit code is 2 if a page broke a rule, and 1 if the run itself failed.

The code is in [fuzz](../fuzz):

- [rules.ts](../fuzz/rules.ts) has the rules. Each export is one rule, and its name appears when a page breaks it. Examples
  are `noSidewaysScrolling` and `unsentTextStays`.
- [page.ts](../fuzz/page.ts) reads from the page what the rules need, such as the scores and the text in the fields.
- [actions.ts](../fuzz/actions.ts) decides what Bombadil does, and how often.
- [run.ts](../fuzz/run.ts) starts the app and Bombadil.

To add a rule, export it from `rules.ts`. Then break the page on purpose, and check that the fuzzer notices. A rule that
waits for something, such as "the comment appears soon", can pass without checking anything, because the fuzzer often goes
to another page first.

## Dead code

`mise run dead-code` looks for unused files, exports and dependencies with [Knip](https://knip.dev/). `mise run check` and
GitHub run it too. If it reports something that is used in a way Knip can't see, add it to [knip.jsonc](../knip.jsonc) with
the reason. The check also fails if an ignored dependency or command there no longer needs to be ignored.

Knip doesn't report everything. It misses actions that nobody calls, code that only tests use, and unused exports in the
`schema.ts` files, the config files and the scripts that `package.json` runs, such as `db/seed.ts`.
