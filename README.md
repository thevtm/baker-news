# Baker News

A mono repo containing multiple implementations of a [Hacker News](https://news.ycombinator.com/) clone,
each built with a different tech stack. The goal is to learn and experiment with new technologies by
building the same product over and over.

![Screenshot of baker-news](https://github.com/thevtm/baker-news/blob/master/baker-news-go/docs/screenshots/index.png?raw=true)

## Projects

### [baker-news-go](./baker-news-go)

A Hacker News clone built while learning Go.

| Layer    | Technology                                                                     |
| -------- | ------------------------------------------------------------------------------ |
| Language | Go                                                                             |
| Frontend | [Templ](https://templ.guide/), [HTMX](https://htmx.org/), Tailwind CSS         |
| Backend  | Go, [Dapr](https://dapr.io/), [pgx](https://github.com/jackc/pgx)              |
| Database | PostgreSQL                                                                     |
| Queue    | Redis (via Dapr)                                                               |

---

### [baker-news-ts](./baker-news-ts)

A Hacker News clone built to experiment with Deno as a backend runtime and PGMQ for message queuing.

| Layer    | Technology                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------- |
| Language | TypeScript                                                                                                       |
| Frontend | React, [Vite](https://vite.dev/), [TanStack Router](https://tanstack.com/router), [Valtio](https://valtio.dev/), [Vanilla Extract](https://vanilla-extract.style/) |
| Backend  | [Deno](https://deno.com/), [Fastify](https://fastify.dev/), [ConnectRPC (gRPC)](https://connectrpc.com/), [DrizzleORM](https://orm.drizzle.team/) |
| Database | PostgreSQL                                                                                                       |
| Queue    | [pgmq](https://github.com/pgmq/pgmq)                                                                             |

---

### [baker-news-rb](./baker-news-rb) *(work in progress)*

A Hacker News clone built while learning Ruby on Rails.

| Layer    | Technology                                                                     |
| -------- | ------------------------------------------------------------------------------ |
| Language | Ruby                                                                           |
| Frontend | [Hotwire](https://hotwired.dev/) (Turbo + Stimulus), Tailwind CSS              |
| Backend  | [Rails 8](https://rubyonrails.org/), Puma                                      |
| Database | MySQL                                                                          |
| Queue    | [Solid Queue](https://github.com/rails/solid_queue)                            |

---

### [baker-news-moleculer](./baker-news-moleculer) *(work in progress)*

A Hacker News clone built to learn microservices with Moleculer. So far you can sign in, list posts and vote.

| Layer    | Technology                                                                     |
| -------- | ------------------------------------------------------------------------------ |
| Language | TypeScript                                                                     |
| Frontend | [TanStack Start](https://tanstack.com/start), [Solid](https://www.solidjs.com/), Tailwind CSS |
| Backend  | [Moleculer](https://moleculer.services/), Node.js                              |
| Database | PostgreSQL                                                                     |
| Queue    | [NATS JetStream](https://docs.nats.io/nats-concepts/jetstream)                 |

## Commit messages

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/), such as
`feat(go): Add hover preview to vote buttons`. GitHub checks them in every pull request, with
[a short script](./.github/check-commits.sh) that you can also run yourself. The rules are in [AGENTS.md](./AGENTS.md#commit-messages).
