# Commit message check

Checks that commit messages in this repository follow
[Conventional Commits](https://www.conventionalcommits.org/), with [commitlint](https://commitlint.js.org/):

```
feat(moleculer): Add a page for comments
fix(go): Show which vote button is active
chore(ts/go): Update PostgreSQL
docs: Update the README
```

The version in parentheses is `go`, `ts`, `rb` or `moleculer`. Leave it out if the commit is about the whole repository. The
types are `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `style`, `build`, `ci`, `chore` and `revert`. To change the
versions or the types, edit [commitlint.config.js](commitlint.config.js), and update this
page, the root `AGENTS.md` and `.claude/commands/commit.md`.

GitHub checks every commit of a pull request, whatever it changes. Merges and reverts written by Git or GitHub can keep their
message. To run the same check on your computer, for the commits that are not on `origin/master` yet:

```sh
cd commit-check
mise trust && mise install # only the first time
mise run check
```

The check can't tell whether a commit fixes a bug, or whether it names the right version.

To correct the message of the last commit, run `git commit --amend`. For an older one, run `git rebase -i origin/master` and
choose `reword`. If you had already pushed the commits, push them again with `git push --force-with-lease`.
