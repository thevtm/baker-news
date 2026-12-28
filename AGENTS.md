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

Before you work in `baker-news-moleculer`, read [its own rules](baker-news-moleculer/AGENTS.md).
