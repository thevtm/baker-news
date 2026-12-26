# Baker News (Moleculer)

A Hacker News clone built to learn microservices with [Moleculer](https://moleculer.services/).

**Status**: skeleton only. It has an HTTP gateway, one example service, and a database with a `users` table
that no service uses yet. There is no frontend.

## Overview

- **Services**: [Moleculer](https://moleculer.services/), in TypeScript that Node runs directly (no build step)
- **HTTP API**: [moleculer-web](https://github.com/moleculerjs/moleculer-web)
- **Calls and events between services**: [NATS](https://nats.io/)
- **Stored messages**: [@moleculer/channels](https://github.com/moleculerjs/channels) on NATS JetStream
- **Database**: PostgreSQL, with [Drizzle](https://orm.drizzle.team/)
- **Linting and formatting**: [Oxlint](https://oxc.rs/docs/guide/usage/linter) and [Oxfmt](https://oxc.rs/docs/guide/usage/formatter)

## Usage

Tool versions (Node, pnpm) are pinned in [mise.toml](mise.toml). You also need [Podman](https://podman.io/)
(with `podman compose`). With [mise](https://mise.jdx.dev/) installed:

```sh
mise trust && mise install # install the pinned tool versions
mise run setup             # install dependencies, start PostgreSQL and NATS, and migrate the database
mise run dev               # run all services in one process, in watch mode
```

Then try the example service:

```sh
curl http://localhost:3000/api/ping
curl http://localhost:3000/api/ping --json '{"message": "hello"}' # the service logs the message
```

Other tasks (`mise tasks` lists them all):

```sh
mise run repl          # open a REPL connected to the running services (try `nodes` or `call ping.ping`)
mise run check         # lint, check formatting, type check and run the tests
mise run format        # format the code
mise run services-down # stop PostgreSQL and NATS
```

### Run services in separate processes

The services find each other through NATS, so you can run each one in its own terminal:

```sh
pnpm run runner services/api.service.ts
pnpm run runner services/ping.service.ts
```

### Services

| Service         | URL                         |
| --------------- | --------------------------- |
| HTTP API        | <http://localhost:3000/api> |
| NATS            | `localhost:4222`            |
| NATS monitoring | <http://localhost:8222/>    |

Set `PORT`, `NATS_URL` or `DATABASE_URL` to use other addresses.

PostgreSQL uses the same port as in the other Baker News projects, so stop theirs first.

## Database

There is one database, with a separate PostgreSQL schema for each service. A service reads and writes only its own
tables, and calls other services for the rest.

To change a table, edit `services/<name>/schema.ts`, then run:

```sh
mise run db:generate # create a migration in db/migrations
mise run db:migrate  # apply it
```

## Tests

`mise run check` starts PostgreSQL and NATS, because the tests use them:

- **Database tests** each create their own migrated database and drop it afterwards, so your data is not touched.
  See [test/helpers/database.ts](test/helpers/database.ts).
- **Gateway tests** run several services in one process, with an in-memory replacement for NATS.
- **Message tests** use real NATS, because the in-memory replacement does not retry messages or keep failed ones.

## Events or channels?

- **Events** are not stored. A service that is down misses them.
- **Channels** store each message in JetStream until a service handles it, and retry if the handler fails.
  After 3 failed attempts, the message moves to the `FAILED_MESSAGES` channel.
  A message can arrive more than once, so handlers must cope with repeats.
  JetStream only keeps messages for a service that has already run at least once.

## Add a service

1. Create `services/<name>.service.ts` and export the service schema as the default export.
2. To expose an action over HTTP, give it a `rest` property, such as `rest: "GET /"`.
   The gateway serves it under `/api/<name>`.
