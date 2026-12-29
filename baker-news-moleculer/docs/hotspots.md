# Hotspots

Part of the documentation of [Baker News (Moleculer)](../README.md).

`mise run hotspots` ranks the files and folders that change often and are also complex. Problems tend to gather there, so
they are the first places to consider for a rewrite. It is only a report: no check uses it, and it never fails a build.
It doesn't need PostgreSQL, NATS, Podman or Docker. Only the task that measures the [test coverage](#test-coverage) does.

```sh
mise run hotspots                        # the whole history
mise run hotspots --since "3 months ago" # only recent commits
mise run hotspots --top 5                # fewer rows (15 by default)
mise run hotspots --tests                # also the tests
```

## What the columns mean

- **Commits**: how many commits changed the file. Merges and moves without other changes don't count. If a file was
  renamed, the commits under its old name count too.
- **Complexity**: 1, plus 1 for each branch in a function, such as an `if`, a loop, a `&&` or a `??`. The report adds up all
  functions, so a long file of simple functions can score higher than one hard function. It uses the
  [complexity rule](https://oxc.rs/docs/guide/usage/linter/rules/eslint/complexity) of Oxlint, which reads TypeScript and
  TSX.
- **Score**: commits × complexity. Compare it only within one report, because it grows with the history.
- **Test coverage**: the share of the lines with code that the tests ran. It is not part of the score. See
  [below](#test-coverage).
- **Lines changed**: lines added plus lines removed. It is not part of the score.
- **Most complex function**: its own complexity, and where it starts.

A folder doesn't include its subfolders. A commit that changes three files in a folder counts once for that folder.

## Test coverage

```sh
mise run coverage # run the tests, except the visual ones, and save what they covered
mise run hotspots # shows the coverage from then on
```

The first task takes a little longer than `mise run test`, and needs PostgreSQL and NATS like the tests do. It saves the
result in `hotspots/coverage.json`, which Git ignores, but only if all tests pass. The report shows when that was, and
marks a file with `(old)` if it changed later.

The number covers the services, the server of the web app and the code that runs in the browser. A line counts if the
tests ran it anywhere, even if no test checks its result. So a low number shows that tests are missing, but a high number
doesn't prove that the tests are good. If only a part of a line ran, such as one side of a `? :`, the line still counts.

A `-` means that there is no number. Either nothing was measured yet, or the tests never loaded the file, or the file
runs only in the development server, which isn't measured, such as `web/console/`. The number of a folder leaves these
files out.

The task leaves a build of the web app in `web/dist` that is meant for measuring. Run `pnpm run build` before you start
the production version.

## How to use it

A high score is a reason to look, not a reason to rewrite. First read the file and its history
(`git log --follow -p <file>`):

- **Many changes for new features** are normal for a file at the center of the app.
- **Many fixes in the same place** suggest that the design doesn't fit. Consider rewriting the file.
- **One very complex function in a simple file**: rewrite only that function.
- **A folder with a high score, but no file that stands out**: the files may be split in the wrong places. Look at which
  ones always change together.

With `--since`, the report starts with the date that it used. Check it, because Git guesses a date if it doesn't
understand yours.

Before you rewrite a file with a low test coverage, first add tests for what it does now.

The report doesn't see branches inside SQL or outside functions, functions with a comment that turns off the linter, or a
design that is hard to follow without having many branches. Files such as `schema.ts` therefore always have a complexity
of 1.
