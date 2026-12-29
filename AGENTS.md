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

Use [Conventional Commits](https://www.conventionalcommits.org/): a type, the version in parentheses, and what changes, such
as `feat(moleculer): Add a page for comments`.

- The versions are `go`, `ts`, `rb` and `moleculer`. If a commit changes several, write `chore(ts/go): `. If it is about the
  whole repository, leave the version out: `docs: Update the README`.
- The types are `feat` (a new feature), `fix` (a bug fix), `docs`, `test`, `refactor`, `perf`, `style`, `build` (dependencies
  and build tools), `ci`, `chore` (anything else) and `revert`.
- Use `fix` only for a bug that is already on `master`, so that we can count those. To correct something from the same pull
  request, such as what a review found, use the type of the change itself. To correct documentation or a test, use `docs`
  or `test`.
- Give each bug fix its own commit, with its test, so that the changed files show where the bug was.

After you commit, run `.github/check-commits.sh`. GitHub runs it for every pull request too. If you change the types or the
versions, change them in that script, here and in `.claude/commands/commit.md`.

This lists the bug fixes. Commits from before this rule are not in it:

```sh
git log --no-merges --format='%h %s' | grep -E '^[0-9a-f]+ fix(\([a-z/]+\))?!?: '
```
