#!/bin/sh
# Claude Code runs this each time Claude is about to finish. If baker-news-moleculer has changed and the linter, the
# formatter or the type check fails, Claude gets the errors and has to go on. The tests take longer, so they are not here.

input=$(cat)
root=$(git rev-parse --show-toplevel) || exit 0
cd "$root/baker-news-moleculer" || exit 0

# Changes that are not committed, or that are not on master yet
base=$(git merge-base HEAD origin/master 2>/dev/null || echo HEAD)
if git diff --quiet "$base" -- . && [ -z "$(git ls-files --others --exclude-standard -- .)" ]; then exit 0; fi

if [ ! -d node_modules ]; then
  echo '{"systemMessage": "baker-news-moleculer was not checked, because its dependencies are not installed."}'
  exit 0
fi

# Not through pnpm, because the version that Claude finds may not be the one in mise.toml
PATH="$PWD/node_modules/.bin:$PATH"
errors=$( (
  failed=0
  oxlint --deny-warnings || failed=1
  oxfmt --check || failed=1
  tsc || failed=1
  tsc -p web || failed=1
  exit $failed
) 2>&1) && exit 0

# Claude has already gone on once, so let it finish. The person sees the message.
case $input in
*'"stop_hook_active":true'*)
  echo '{"systemMessage": "The lint, format or type check of baker-news-moleculer still fails. Run `mise run check` to see why."}'
  exit 0
  ;;
esac

{
  echo "These checks of baker-news-moleculer fail. Fix them before you finish. \`mise run format\` fixes the formatting."
  echo "$errors" | tail -n 100
} >&2
exit 2
