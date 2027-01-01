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
mise run fuzz            # click and type at random in the web app, and check the rules for its pages
mise run format          # format the code
mise run hotspots        # rank the files that change often and are complex
mise run coverage        # run the tests, and add their coverage to the hotspots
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

### Broker in the browser's console

While `mise run dev` runs, you can also call the services from the console of your browser's developer tools, on any page
of the web app:

```js
dev.help(); // list the actions and their parameters
await dev.actions.posts.list({ page: 1 });
await dev.broker.call("posts.list", { page: 1 }); // the same
await dev.actions.posts.vote({ id: 1, vote: "up" }, { meta: { user: { id: 1 } } }); // as the user with this ID
await dev.broker.emit("posts.scoreChanged", { id: 1, score: 5, scoreVersion: 100 });
```

See [how it works](docs/web-app.md#broker-in-the-browsers-console).

### Run services in separate processes

The services find each other through NATS, so you can run each one in its own terminal:

```sh
pnpm run runner services/users/users.service.ts
pnpm run runner services/users/users--worker.service.ts
pnpm run runner services/posts/posts.service.ts
pnpm run runner services/posts/posts--worker.service.ts
pnpm run runner services/comments/comments.service.ts
pnpm run runner services/comments/comments--worker.service.ts
pnpm run dev:web
```

Each of these services has a [worker](docs/messages.md#workers) for its work in the background. Start the workers too, or
new usernames don't reach the other services, and new posts and comments don't appear in the lists.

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

## More documentation

- [Web app](docs/web-app.md): how it is built, submitting posts, live updates and comments
- [Messages between services](docs/messages.md): events and channels, failed and repeated messages, the post list, the
  comment list, author names and comment counts
- [Testing](docs/testing.md): the tests, the visual tests, the UI fuzzer and the dead code check
- [Hotspots](docs/hotspots.md): find code that may be better rewritten
- [Dependency graph](docs/dependency-graph.md): see which files depend on each other

## Database

There is one database, with a separate PostgreSQL schema for each service. A service reads and writes only its own
tables. For the rest, it calls other services or keeps a [copy that messages fill](docs/messages.md#author-names).

To change a table, edit `services/<name>/schema.ts`, then run:

```sh
mise run db:generate # create a migration in db/migrations
mise run db:migrate  # apply it
```

### Invariants

An invariant is a rule that must always hold, such as "the score of a post equals its votes". The rules for posts and
comments are in the `invariants.ts` file of their service. `keepInvariants` in [db/invariants.ts](db/invariants.ts) wraps
a change, and checks the rules right before and right after it:

```ts
await this.outbox.transaction(async (tx) => {
  // First lock the post with `.for("update")`
  await keepInvariants(tx, checkPost, id, async () => {
    // Change the post and its votes
  });
});
```

If a check fails, the transaction is undone and the action fails with an error that says what is wrong. So nobody can vote
on a post with a wrong score until someone corrects it.

The comment count of a post is not an invariant, because it may be a few seconds behind. A
[regular check](docs/messages.md#comment-counts) corrects it instead.

## Add a service

1. Create `services/<name>/<name>.service.ts` and export the service schema as the default export.
2. Create `services/<name>/contract.ts` with its actions and their input and output types, in an interface such as
   `PostsActions`. Create `services/<name>/index.ts` with only `export type * from "./contract.ts";`. Other code imports
   the types from there, and a lint rule forbids it to import other files of the service.
3. Add the interface to `Actions` in [services/actions.ts](services/actions.ts). Call the actions with the `call` helper
   from that file, so that TypeScript checks the names and inputs.
4. To use an action in the web app, add a server function that calls it to
   [web/src/server/functions.ts](web/src/server/functions.ts).
5. If it sends events, add their data to the contract, in an interface such as `PostsEvents`. Add that interface to
   `Events` in [services/actions.ts](services/actions.ts), and send the events with the `broadcast` helper.
6. If it sends [stored messages](docs/messages.md#sending-stored-messages), add their data to the contract, in an
   interface such as `PostsMessages`. Add that interface to `Messages` in
   [services/actions.ts](services/actions.ts), add an outbox to its tables with `outboxTable`, use `OutboxMixin` instead
   of `DatabaseMixin`, and save them with `saveMessages` in `this.outbox.transaction`.
7. If it receives stored messages that must not be [handled twice](docs/messages.md#repeated-messages), add a table with
   `handledMessagesTable` and handle them with `handleOnce`.
8. If it stores data, define its tables in `services/<name>/schema.ts` and add `DatabaseMixin`
   from [db/mixin.ts](db/mixin.ts), which provides `this.db`.
9. To move its work in the background to a service of its own, add a [worker](docs/messages.md#workers).
