# Baker News (Moleculer)

A Hacker News clone built to learn microservices with [Moleculer](https://moleculer.services/).

**Status**: work in progress. You can sign in, submit posts, list them, vote on them, see their scores change live, and read, write and vote on comments.

## Overview

- **Services**: [Moleculer](https://moleculer.services/), in TypeScript that Node runs directly (no build step)
- **Web app**: [TanStack Start](https://tanstack.com/start) with [Solid](https://www.solidjs.com/) 2 and
  [Tailwind CSS](https://tailwindcss.com/)
- **Calls and events between services**: [NATS](https://nats.io/)
- **Stored messages**: [@moleculer/channels](https://github.com/moleculerjs/channels) on NATS JetStream
- **Database**: PostgreSQL, with [Drizzle](https://orm.drizzle.team/)
- **Linting and formatting**: [Oxlint](https://oxc.rs/docs/guide/usage/linter) and [Oxfmt](https://oxc.rs/docs/guide/usage/formatter)
- **Dead code check**: [Knip](https://knip.dev/)

## Usage

Tool versions (Node, pnpm) are pinned in [mise.toml](mise.toml). You also need [Podman](https://podman.io/)
or [Docker](https://www.docker.com/), with its `compose` command. With [mise](https://mise.jdx.dev/) installed:

```sh
mise trust && mise install # install the pinned tool versions
mise run setup             # install everything, start PostgreSQL and NATS, and migrate the database
mise run db:seed           # add sample users, posts, comments and votes
mise run dev               # run the services and the web app, in watch mode
```

Then open <http://localhost:3000> and sign in with any username, such as `alice`.

The tasks use Podman if it is installed, and Docker otherwise. If you have both and want Docker, set
`CONTAINER_ENGINE=docker`.

Other tasks (`mise tasks` lists them all):

```sh
mise run repl            # open a REPL connected to the running services (try `nodes` or `call posts.list`)
mise run lab             # the same in a web page, at http://localhost:3210
mise run check           # lint, check formatting, type check, look for dead code and run the tests
mise run test:visual     # compare pages with their reference images
mise run format          # format the code
mise run messages:failed # list the messages that a service could not handle
mise run services-down   # stop PostgreSQL and NATS
mise run db:reset        # delete all data in PostgreSQL and NATS, and start with an empty database
```

Stop the app before you run `db:reset`. The task asks you to confirm, because you can't get the data back. Run
`mise run db:seed` afterwards if you want sample data. Then sign out in your browser and sign in again: user IDs start
again from 1, so your old session could belong to another user. The task doesn't run while `DATABASE_URL` is set.

### Moleculer Laboratory

`mise run lab` starts [Moleculer Laboratory](https://github.com/moleculerjs/laboratory), a web page that shows the nodes,
services and actions, and can call actions and send events. Start the app with `mise run dev` first, in another terminal.
Then open <http://localhost:3210>.

To call an action as a signed-in user, open "Advanced options" and set the metadata to `{ "user": { "id": 1 } }`, with
the ID of any user.

The page has no sign-in and can act as any user, so it is only for development. It accepts connections only from your own
computer, and refuses requests from other websites. `pnpm run start` doesn't start it. The metrics, tracing and logs
pages stay empty, because the services don't send that data.

### Run services in separate processes

The services find each other through NATS, so you can run each one in its own terminal:

```sh
pnpm run runner services/users/users.service.ts
pnpm run runner services/posts/posts.service.ts
pnpm run runner services/comments/comments.service.ts
pnpm run dev:web
```

### Run the production build

```sh
pnpm run build
SESSION_SECRET=<a long random value> pnpm run start
```

### Services

| Service         | URL                      |
| --------------- | ------------------------ |
| Web app         | <http://localhost:3000/> |
| NATS            | `localhost:4222`         |
| NATS monitoring | <http://localhost:8222/> |
| Laboratory      | <http://localhost:3210/> |

Set `PORT`, `LAB_PORT`, `NATS_URL` or `DATABASE_URL` to use other addresses.

PostgreSQL uses the same port as in the other Baker News projects, so stop theirs first.

## Web app

The web app in [web/](web) is a TanStack Start server that joins Moleculer as another node:

```
Browser
   │  HTTP
TanStack Start server (a Moleculer node)
   │  NATS
   ├── users
   ├── posts
   └── comments
```

- **Pages** are in [web/src/routes](web/src/routes), one file for each address. The server renders them first, then Solid
  takes over in the browser.
- **Server functions** in [web/src/server/functions.ts](web/src/server/functions.ts) are the only way from the browser to
  the services. Each one calls an action.
- **Server-only code** is in files that end in `.server.ts`. The build fails if one would reach the browser.

The web app has its own package, because Solid needs a build step and different TypeScript settings. From the rest of the
project it imports only `services/actions.ts` and `moleculer.config.ts`.

TanStack Start's support for Solid 2 is still a release candidate, so those versions are pinned exactly.

Anyone can read posts and comments, but only signed-in users can submit posts, comment and vote. There are no passwords, so anyone who knows a username can sign
in with it. The session cookie is signed, which stops people from changing it to become another user.

### Submitting a post

After someone submits a post on `/submit`, the page of that post opens, where people can comment on it. The post starts at
0 points, so in the list it can be on a later page. Other people see it when they load the list again.

### Live updates

When someone votes on a post, every open page that shows the post shows the new score. The posts keep their place until you reload.

1. The `posts` service saves the vote and broadcasts the event `posts.scoreChanged` with the full score.
2. Each web server passes it on to the pages that show the post, through `/updates`, a stream of
   [Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events).
3. The page updates the number.

Events can get lost or arrive in the wrong order. Two things make pages end up with the latest score:

- Each post has a `scoreVersion`, which goes up by 1 with every change. A page ignores a score with a lower version than
  the one it shows.
- Each connection starts with the current scores. A page disconnects while it is hidden, and connects again when it is
  visible or when the connection breaks.

If the web server itself misses an event, the page shows the old score until the next vote on that post or the next
connection.

## Database

There is one database, with a separate PostgreSQL schema for each service. A service reads and writes only its own
tables. For the rest, it calls other services or keeps a copy that messages fill.

To change a table, edit `services/<name>/schema.ts`, then run:

```sh
mise run db:generate # create a migration in db/migrations
mise run db:migrate  # apply it
```

## Tests

GitHub runs the same mise tasks for each pull request, in [moleculer.yml](../.github/workflows/moleculer.yml).

A test of one service or file is next to the code it tests, such as `services/posts/posts.test.ts`. The `test` folder has
the tests that cover several parts of the app, the migration test, and the helpers that all tests share. The test command
finds every file that ends in `.test.ts`, in any folder.

`mise run check` starts PostgreSQL and NATS, because the tests use them:

- **Service tests** run one service, without NATS.
- **Web tests** use the built web app in a real browser, with [Playwright](https://playwright.dev/), real services and
  real NATS.
- **Start test** runs `pnpm run start`, and checks that the page works and doesn't wait forever for a stuck database.
- **Migration test** fails if you change a `schema.ts` file without creating a migration.
- **Message tests** use real NATS, because the in-memory replacement does not retry messages or keep failed ones.

Tests that need a database create their own and drop it afterwards, so your data is not touched.
See [test/helpers/database.ts](test/helpers/database.ts).

### Visual tests

`mise run test:visual` takes screenshots of the main page, also after live updates, of the submit page and of the page of a post. It compares them with the reference
images in [test/visual/screenshots](test/visual/screenshots).

If a test fails, run `pnpm exec playwright show-report` to see what changed. On GitHub, the same report is in the
`visual-test-report` artifact of the run. If the change is intended, replace the reference images and commit them:

```sh
mise run test:visual --update-snapshots
```

The browser runs in a container (`browser` in [compose.yml](compose.yml)), because fonts differ between computers. The
first run downloads it, which is about 1 GB. When you update `@playwright/test`, update both versions in `compose.yml`
as well.

## Dead code

`mise run dead-code` looks for unused files, exports and dependencies with [Knip](https://knip.dev/). `mise run check` and
GitHub run it too. If it reports something that is used in a way Knip can't see, add it to [knip.jsonc](knip.jsonc) with
the reason. The check also fails if an ignored dependency or command there no longer needs to be ignored.

Knip doesn't report everything. It misses actions that nobody calls, code that only tests use, and unused exports in the
`schema.ts` files, the config files and the scripts that `package.json` runs, such as `db/seed.ts`.

## Events or channels?

- **Events** are not stored. A service that is down misses them. Live updates use them.
- **Channels** store each message in JetStream until a service handles it, and retry if the handler fails.
  A message can arrive more than once, so handlers must cope with repeats.

### Failed messages

If a service can't handle a message, for example because the database is down, it tries again after 1, 5, 15, 30, 60 and
120 seconds. That is about 4 minutes in total, or longer if the database is so slow that attempts time out. The waits are in [messages/adapter.ts](messages/adapter.ts) and apply to
every channel.

A service handles the messages of a channel in order, one at a time. While one waits for its next attempt, the later ones
in that channel wait too. So a message that can never be handled holds up its channel for that long.

After the last attempt, the message moves to the `FAILED_MESSAGES` channel, a dead-letter queue. It stays there until you
replay it. Fix the cause first, then send the messages to their original channels again:

```sh
mise run messages:failed       # list the failed messages, with their IDs and errors
mise run messages:replay 3 5   # replay the messages with these IDs
mise run messages:replay --all # replay all of them
```

Every service that listens to the channel gets a replayed message, not only the one that failed. If it fails again, it
returns to `FAILED_MESSAGES` with a new ID.

### Repeated messages

For some messages a repeat does no harm: saving the same name twice changes nothing. Counting the same comment twice
would be wrong, so for such messages a service keeps a table of the ones it has handled. `handleOnce` in
[db/handled-messages.ts](db/handled-messages.ts) saves that record and the change in one transaction, and skips a message
that is already in the table.

### Sending stored messages

A service could save data and then crash before it sends the message about it. To prevent that, a service saves its
messages in its own `outbox` table, in the same transaction as the data. `OutboxMixin` in [db/outbox.ts](db/outbox.ts)
checks the table every second, sends the messages and removes each one once NATS has stored it. If NATS is down, or no
service has listened to the channel yet, the messages wait in the table.

## Comments

The `comments` service stores comments, replies and the votes on them. The page of a post, `/post/<id>`, shows them. There
are no live updates for comments: a page shows other people's new comments and votes after a reload.

Your own new comment appears at once, above the other comments with the same parent. After a reload, it is in its normal
place. The form for a new comment is only on the first page of comments, because the next pages can start in the middle
of a thread.

You can also call the actions in the REPL (`mise run repl`):

```
call comments.create --postId 1 --content "Tasty" --#user.id 1
call comments.list --postId 1
```

- `comments.list` returns pages of 100 comments. Each comment comes right before its replies, and `depth` tells how far
  to indent it. Comments with the same parent are sorted like posts: highest score first, then newest first.
- `comments.create` asks the `posts` service whether the post exists.
- Votes work like those on posts, but send no live updates.

The `posts` service keeps the number of comments of each post, so that the post list needs no call to `comments`. With
each new comment or reply, the `comments` service saves a `comments.created` message, and the `posts` service adds 1. The
number is normally up to date after about a second.

### Wrong comment counts

A count can become wrong, for example when a message fails too often. So the `posts` service checks up to 500 posts every
5 minutes, and logs each correction. It saves how far it has come, and starts again from the first post after the last
one. With 10,000 posts and one `posts` process, each post is checked about every 1 hour and 40 minutes. To check the next 500 posts now, run
`call posts.correctCommentCounts` in the REPL.

1. The service asks `comments` how many comments each of these posts has.
2. For a post with a different number, it gets the IDs of all its comments, saves their number as the new count, and
   records their messages as handled. A message that arrives later, even one that is sent again, then counts nothing.
3. If a message changes the count during step 2, the service leaves the post for a later check.

The check can also correct a count whose message was only a moment late, so a logged correction doesn't always mean that
a message was lost. If several processes run the `posts` service, each has its own timer, but a PostgreSQL advisory lock
lets only one check run at a time.

## Author names

The `posts` service keeps its own copy of every username, in the table `posts.authors`. This is a read model: a copy of
another service's data, stored for one purpose. The post list then needs one query and no call to the `users` service.

1. When someone signs in for the first time, the `users` service saves the account and a `users.created` message.
2. The message goes through the channel to the `posts` service, which saves the name.

If the `posts` service is down, the message waits, and the service catches up when it runs again. Until the name arrives,
which normally takes about a second, the post list shows "unknown user".

The `comments` service has a copy too, in `comments.authors`, which works the same way.

Usernames can't change. If that becomes possible, the message needs a version, because an old name could arrive after a
newer one.

## Add a service

1. Create `services/<name>/<name>.service.ts` and export the service schema as the default export.
2. Add its actions, with their input and output types, to [services/actions.ts](services/actions.ts).
   Call them with the `call` helper from that file, so that TypeScript checks the names and inputs.
3. To use an action in the web app, add a server function that calls it to
   [web/src/server/functions.ts](web/src/server/functions.ts).
4. If it sends events, add their data to `Events` in [services/actions.ts](services/actions.ts), and send them with the
   `broadcast` helper.
5. If it sends stored messages, add their data to `Messages` in [services/actions.ts](services/actions.ts), add an outbox
   to its tables with `outboxTable`, use `OutboxMixin` instead of `DatabaseMixin`, and save them with `saveMessages`.
6. If it receives stored messages that must not be handled twice, add a table with `handledMessagesTable` and handle
   them with `handleOnce`.
7. If it stores data, define its tables in `services/<name>/schema.ts` and add `DatabaseMixin`
   from [db/mixin.ts](db/mixin.ts), which provides `this.db`.
