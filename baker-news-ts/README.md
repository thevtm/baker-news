# Baker News (TypeScript)

A Hacker News clone built with **TypeScript**, **React** and **Deno**.

## Overview

- **Frontend**: [React](https://react.dev/), [Vite](https://vite.dev/), [TanStack Router](https://tanstack.com/router), [Valtio](https://valtio.dev/), [Vanilla Extract](https://vanilla-extract.style/) and [Storybook](https://storybook.js.org/)
- **Backend**: [Deno](https://deno.com/), [Fastify](https://fastify.dev/), [ConnectRPC (gRPC)](https://connectrpc.com/), [DrizzleORM](https://orm.drizzle.team/) and [pgmq](https://github.com/pgmq/pgmq)
- **Database**: PostgreSQL, with the pgmq extension for the message queue

The goal is to create a functional clone while experimenting with Deno as a backend runtime and [pgmq](https://github.com/pgmq/pgmq) for message queuing.

## Features

- **Real-Time Updates**: The post feed and post pages use ConnectRPC server-streaming calls, so new posts, comments and votes show up without a refresh.
- **Type-Safe Codebase**: Written in TypeScript, with the API defined once in Protobuf and shared by the backend and frontend.
- **Message Queueing**: Uses pgmq for reliable message handling, with "exactly once" delivery within a visibility timeout (see [pgmq features](https://github.com/pgmq/pgmq#features)).
- **PostgreSQL Integration**: PostgreSQL stores both the data and the queue.

## How it works

1. A command (create post, vote, comment, …) writes its changes and sends an event to pgmq **in the same transaction**. Either both happen or neither does.
2. A background worker in the backend reads events from the queue.
3. The worker pushes each event to the open streaming requests, and the browser updates.

## Why Deno?

I chose Deno for the backend because I believe it has potential to replace Node in the future.

## Why pgmq?

[pgmq](https://github.com/pgmq/pgmq) is a lightweight message queue built on PostgreSQL.
Because the queue lives in the same database as the data, an event can be written in the same transaction
as the change that caused it. This solves the dual write problem without running a separate message broker.

## Usage

### Tooling

Tool versions (Deno, Node, pnpm) are pinned in [mise.toml](mise.toml), which also loads the database
variables from [backend/.envrc](backend/.envrc). You also need [Podman](https://podman.io/) (with `podman compose`).
With [mise](https://mise.jdx.dev/) installed:

```sh
mise trust && mise install # install the pinned tool versions
mise run setup             # install dependencies, start services, migrate the databases
mise run dev               # start the services, backend and frontend
```

`mise run setup` doesn't seed the database. Seeding is part of the demo below.

Other tasks (`mise tasks` lists them all):

```sh
mise run db-up # start Postgres and pgAdmin only
mise run seed  # seed the database (see "Try it")
```

### Try it: watch the seed arrive live

The seed script inserts users, posts, comments and votes **one at a time, with a short delay between each**.
Run it with the app open in a browser to watch the real-time updates work:

1. Start everything: `mise run dev`
2. Open the frontend at <http://localhost:5173/>
3. In another terminal, run `mise run seed`
4. Watch posts appear and votes change in the browser. Open a post page to see its comments arrive.

<!-- TODO: add a GIF of the feed filling up during the seed -->

### Services

| Service  | URL                                      |
| -------- | ---------------------------------------- |
| Frontend | <http://localhost:5173/>                 |
| Backend  | <http://localhost:8080/> (ConnectRPC)    |
| pgAdmin  | <http://localhost:5050/>                 |
| Postgres | `localhost:5432` (`postgres`/`postgres`) |

### Backend

Run these from [backend/](backend). Without mise, load the variables in [backend/.envrc](backend/.envrc) yourself
(for example with [direnv](https://direnv.net/)) before running `podman compose`.

- [pgmq](https://github.com/pgmq/pgmq) is built into the Postgres image and enabled by the first migration (`db:migrate`)
- The Postgres container creates the `baker_news` and `baker_news_test` databases the first time it starts
  (see [compose/postgres/init](backend/compose/postgres/init)), so there's no create step
- Credentials are managed with schluessel, see [backend/README.md](backend/README.md)

```sh
cd backend
deno install                                # install dependencies
podman compose up --detach                  # run dependent services (creates the databases on first start)
deno run db:migrate                         # migrate the development database
NODE_ENV=test deno run db:migrate           # migrate the test database
deno run dev                                # run the app (development mode)
deno run db:seed                            # optional: seed with fake data (see "Try it")
```

Other tasks:

```sh
deno run db:reset          # drop, create and migrate the database
deno run protobuf:generate # regenerate src/proto/gen from src/proto/baker-news.proto
```

#### Tests

Tests need the services running and the test database migrated (`NODE_ENV=test deno run db:migrate`, done by `mise run setup`).
Each test runs inside a transaction that is rolled back, so your dev data is left untouched.

```sh
cd backend
deno run test # NODE_ENV=test deno test --allow-all
```

### Frontend

Run these from [frontend/](frontend). The frontend expects the backend at `http://localhost:8080`.

```sh
cd frontend
pnpm install         # install dependencies
pnpm run dev         # run the dev server
pnpm run storybook   # run Storybook at http://localhost:6006/
pnpm run lint        # lint
pnpm run build       # type check and build
```
