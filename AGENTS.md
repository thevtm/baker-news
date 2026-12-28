# Rules for coding agents

This repository has the same Hacker News clone several times, each with other technologies. The versions are independent:
a change to one never needs a change to another.

| Folder                 | Version                                    |
| ---------------------- | ------------------------------------------ |
| `baker-news-go`        | Go, HTMX, Dapr                             |
| `baker-news-ts`        | Deno, React                                |
| `baker-news-rb`        | Ruby on Rails                              |
| `baker-news-moleculer` | Moleculer, TanStack Start with Solid, NATS |

Start commit messages with the version, such as `moleculer: Check for dead code with Knip` (or `go:`, `ts:`, `rb:`).

The rest is about `baker-news-moleculer`. Run its commands in that folder. The paths below start there too.

## Before you finish

- Run `mise run check`: lint, format, types, dead code and tests. Fix what fails, and never skip a test to make it pass.
- If you changed how a page looks, also run `mise run test:visual`. Replace the reference images only if the change is
  intended.
- Update the documentation in the same change: `README.md` for setup, and `docs/` for how things work.

`mise run format` fixes the formatting. Claude Code runs the lint, format and type checks by itself before it finishes,
except in cloud threads of a project, which don't run hooks from the repository.

Without mise, use Node 24 and pnpm 12, start PostgreSQL and NATS with `docker compose up --detach`, and run the scripts in
`package.json`. If the tests hang without an error, NATS is probably not running.

## Where to read more

- `README.md`: setup, commands, and the steps to add a service
- `docs/messages.md`: before you send or handle a message between services
- `docs/web-app.md`: before you change a page or a server function
- `docs/testing.md`: the kinds of tests, and the visual tests

## Services

- A service reads and writes only its own tables. For other data, it calls the other service, or keeps a copy that
  messages fill.
- Declare every action, event and message in `services/actions.ts`, and use the `call`, `broadcast` and `saveMessages`
  helpers, so that TypeScript checks them.
- Save a message in the same transaction as the data it is about: use `tx`, not `this.db`.
- A stored message can arrive twice. If a repeat would do harm, use `handleOnce`.
- Check input in the `params` of the action. The browser can call the server functions of the web app with any input.
- After a change to a `schema.ts` file, run `mise run db:generate`. Never edit a migration that is already on `master`.

## Code

- TypeScript runs in Node without a build step, so use only syntax that Node can strip: no `enum`, no `namespace`, and
  `.ts` in import paths. Only `web/` is built.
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
