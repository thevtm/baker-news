# Rules for coding agents: Moleculer version

Run the commands in this folder. All paths start here too. The rules for the whole repository are in
[the root folder](../AGENTS.md).

## Before you finish

- Run `mise run check`: lint, format, types, dead code and tests. Fix what fails, and never skip a test to make it pass.
- If you changed how a page looks, also run `mise run test:visual`. Replace the reference images only if the change is
  intended.
- If you changed what a page does, also run `mise run fuzz`. If a page should now follow another rule, change
  `fuzz/rules.ts`. Never weaken a rule only to make it pass.
- Update the documentation in the same change: `README.md` for setup, and `docs/` for how things work.

`mise run format` fixes the formatting. Claude Code runs the lint, format and type checks by itself before it finishes,
except in cloud threads of a project, which don't run hooks from the repository.

Without mise, use Node 24 and pnpm 12, start PostgreSQL and NATS with `docker compose up --detach`, and run the scripts in
`package.json`. If the tests hang without an error, NATS is probably not running.

## Where to read more

- `README.md`: setup, commands, and the steps to add a service
- `docs/messages.md`: before you send or handle a message between services
- `docs/web-app.md`: before you change a page or a server function
- `docs/testing.md`: the kinds of tests, the visual tests and the UI fuzzer

## Services

- A service reads and writes only its own tables. For other data, it calls the other service, or keeps a copy that
  messages fill.
- Declare every action, event and message in the `contract.ts` of its service, and use the `call`, `broadcast` and
  `saveMessages` helpers, so that TypeScript checks them. `services/actions.ts` combines the contracts.
- Save a message in the same transaction as the data it is about: use `this.outbox.transaction`, and its `tx` for both.
- If you change data that a check in `invariants.ts` reads, such as a score, do it inside `keepInvariants`. After an
  insert, call the check alone. See `README.md`.
- A worker, such as `users--worker`, does the background work of the service in the same folder, on the same tables. See
  `docs/messages.md`.
- A stored message can arrive twice. If a repeat would do harm, use `handleOnce`.
- Check input in the `params` of the action. The browser can call the server functions of the web app with any input.
- After a change to a `schema.ts` file, run `mise run db:generate`. Never edit a migration that is already on `master`.

## Code

- TypeScript runs in Node without a build step, so use only syntax that Node can strip: no `enum`, no `namespace`, and
  `.ts` in import paths. Only `web/` is built.
- Import a file from the same folder or below with `./`, and any other file with a name that starts with `#`, such as
  `#db/outbox.ts`. Never use `../`. The names are in `imports` in `package.json`, and those of the web app in
  `web/package.json`. If you add a top-level folder that others import from, add its name to `package.json`.
- Use pnpm. The versions of Solid 2 and TanStack Start are pinned exactly on purpose.
- Write comments, documentation and messages to users in short, plain English. A comment says why, not what.

## Tests

- A test of one service or file is next to it, such as `services/posts/posts.test.ts`. Tests of several services or in a
  browser are in `test/`.
- When you fix a bug, first write a test that fails because of it.
- Use the helpers in `test/helpers`. Each test file creates its own database and NATS namespace, so files can run at the
  same time.
- Run one file with `node --test <file>`. `test/web.test.ts`, `test/post-page.test.ts` and `test/start.test.ts` use the
  built web app, so run `pnpm run build` first.
