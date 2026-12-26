# Baker News (Moleculer)

A Hacker News clone built to learn microservices with [Moleculer](https://moleculer.services/).

**Status**: skeleton only. It has an HTTP gateway and one example service. There is no database or frontend yet.

## Overview

- **Services**: [Moleculer](https://moleculer.services/), in TypeScript that Node runs directly (no build step)
- **HTTP API**: [moleculer-web](https://github.com/moleculerjs/moleculer-web)
- **Calls and events between services**: [NATS](https://nats.io/)
- **Stored messages**: [@moleculer/channels](https://github.com/moleculerjs/channels) on NATS JetStream

## Usage

Tool versions (Node, pnpm) are pinned in [mise.toml](mise.toml). You also need [Podman](https://podman.io/)
(with `podman compose`). With [mise](https://mise.jdx.dev/) installed:

```sh
mise trust && mise install # install the pinned tool versions
mise run setup             # install dependencies and start NATS
mise run dev               # run all services in one process, in watch mode
```

Then try the example service:

```sh
curl http://localhost:3000/api/ping
curl http://localhost:3000/api/ping --json '{"message": "hello"}' # the service logs the message
```

Other tasks (`mise tasks` lists them all):

```sh
mise run repl      # open a REPL connected to the running services (try `nodes` or `call ping.ping`)
mise run check     # type check and run the tests (NATS isn't needed)
mise run nats-down # stop NATS
```

### Run services in separate processes

The services find each other through NATS, so you can run each one in its own terminal:

```sh
pnpm run runner services/api.service.ts
pnpm run runner services/ping.service.ts
```

### Services

| Service         | URL                          |
| --------------- | ---------------------------- |
| HTTP API        | <http://localhost:3000/api>  |
| NATS            | `localhost:4222`             |
| NATS monitoring | <http://localhost:8222/>     |

Set `PORT` or `NATS_URL` to use other addresses.

## Events or channels?

- **Events** are not stored. A service that is down misses them.
- **Channels** store each message in JetStream until a service handles it, and retry if the handler fails.
  A message can arrive more than once, so handlers must cope with repeats.
  JetStream only keeps messages for a service that has already run at least once.

## Add a service

1. Create `services/<name>.service.ts` and export the service schema as the default export.
2. To expose an action over HTTP, give it a `rest` property, such as `rest: "GET /"`.
   The gateway serves it under `/api/<name>`.
