# Baker News (Moleculer)

A Hacker News clone built to learn microservices with [Moleculer](https://moleculer.services/).

**Status**: work in progress. You can sign in, list posts and vote on them over HTTP. You can't submit posts or
comment yet, and there is no frontend.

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

Add sample data, then try it. `cookies.txt` keeps you signed in between the commands:

```sh
mise run db:seed
curl http://localhost:3000/api/posts
curl --cookie-jar cookies.txt http://localhost:3000/api/sign-in --json '{"username": "alice"}'
curl --cookie cookies.txt -X PUT http://localhost:3000/api/posts/1/vote --json '{"vote": "up"}'
```

Other tasks (`mise tasks` lists them all):

```sh
mise run repl          # open a REPL connected to the running services (try `nodes` or `call posts.list`)
mise run check         # lint, check formatting, type check and run the tests
mise run format        # format the code
mise run services-down # stop PostgreSQL and NATS
```

### Run services in separate processes

The services find each other through NATS, so you can run each one in its own terminal:

```sh
pnpm run runner services/api/api.service.ts
pnpm run runner services/users/users.service.ts
pnpm run runner services/posts/posts.service.ts
```

### Services

| Service         | URL                         |
| --------------- | --------------------------- |
| HTTP API        | <http://localhost:3000/api> |
| NATS            | `localhost:4222`            |
| NATS monitoring | <http://localhost:8222/>    |

Set `PORT`, `NATS_URL` or `DATABASE_URL` to use other addresses.

PostgreSQL uses the same port as in the other Baker News projects, so stop theirs first.

## HTTP API

| Request                    | Body                    | What it does                                             |
| -------------------------- | ----------------------- | -------------------------------------------------------- |
| `POST /api/sign-in`        | `{"username": "alice"}` | Signs in, and creates the account if the username is new |
| `POST /api/sign-out`       |                         | Signs out                                                |
| `GET /api/posts?page=1`    |                         | Lists 30 posts, highest score first, with your own votes |
| `PUT /api/posts/<id>/vote` | `{"vote": "up"}`        | Votes `up` or `down`, or removes the vote with `none`    |

Anyone can list posts, but only signed-in users can vote.

There are no passwords, so anyone who knows a username can sign in with it. The session cookie is signed, which stops
people from changing it to become another user. Set `SESSION_SECRET` to sign it with your own secret.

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

- **Service tests** run one service, with fake versions of the services that it calls.
- **Gateway tests** send HTTP requests to several services that run in one process, without NATS.
- **Message tests** use real NATS, because the in-memory replacement does not retry messages or keep failed ones.

Tests that need a database create their own and drop it afterwards, so your data is not touched.
See [test/helpers/database.ts](test/helpers/database.ts).

## Events or channels?

- **Events** are not stored. A service that is down misses them.
- **Channels** store each message in JetStream until a service handles it, and retry if the handler fails.
  After 3 failed attempts, the message moves to the `FAILED_MESSAGES` channel.
  A message can arrive more than once, so handlers must cope with repeats.
  JetStream only keeps messages for a service that has already run at least once.

## Add a service

1. Create `services/<name>/<name>.service.ts` and export the service schema as the default export.
2. Add its actions, with their input and output types, to [services/actions.ts](services/actions.ts).
   Call them with the `call` helper from that file, so that TypeScript checks the names and inputs.
3. To expose an action over HTTP, give it a `rest` property, such as `rest: "GET /"`.
   The gateway serves it under `/api/<name>`. An action without `rest` can only be called by other services.
4. If it stores data, define its tables in `services/<name>/schema.ts` and add `DatabaseMixin`
   from [db/mixin.ts](db/mixin.ts), which provides `this.db`.
