# Rules for coding agents

This repository has the same Hacker News clone several times, each with other technologies. The versions are independent:
a change to one never needs a change to another.

| Folder                 | Version                                    |
| ---------------------- | ------------------------------------------ |
| `baker-news-go`        | Go, HTMX, Dapr                             |
| `baker-news-ts`        | Deno, React                                |
| `baker-news-rb`        | Ruby on Rails                              |
| `baker-news-moleculer` | Moleculer, TanStack Start with Solid, NATS |

Before you work in `baker-news-moleculer`, read [its own rules](baker-news-moleculer/AGENTS.md).

## Commit messages

[.githooks/commit-msg](.githooks/commit-msg) defines the format and checks it. Run `.githooks/commit-msg --help` before you
write a message. Before your first commit, run `git config core.hooksPath .githooks`, so that Git checks each message. GitHub
runs the same check for every pull request.
