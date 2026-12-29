#!/bin/sh
# Claude Code runs this each time Claude is about to finish. If baker-news-moleculer has changed and the linter, the
# formatter or the type check fails, Claude gets the errors and has to go on. The tests take longer, so they are not here.
#
# Claude Code reads only the settings of the folder it starts in. So .claude/settings.json in the root runs this too.

input=$(cat)
cd "$(dirname "$0")/../.." || exit 0

# Changes that are not committed, or that are not on master yet
base=$(git merge-base HEAD origin/master 2>/dev/null || git merge-base HEAD master 2>/dev/null || echo HEAD)
if git diff --quiet "$base" -- . && [ -z "$(git ls-files --others --exclude-standard -- .)" ]; then exit 0; fi

# mise knows the right version of Node, which may not be on the PATH of this script
run() {
  if command -v mise >/dev/null 2>&1; then mise exec -- "$@"; else "$@"; fi
}

if [ ! -d node_modules ] || [ ! -d web/node_modules ] || ! run node --version >/dev/null 2>&1; then
  echo '{"systemMessage": "baker-news-moleculer was not checked, because Node or its dependencies are not installed."}'
  exit 0
fi

errors=$( (
  failed=0
  run node_modules/.bin/oxlint --deny-warnings || failed=1
  run node_modules/.bin/oxfmt --check || failed=1
  run node_modules/.bin/tsc || failed=1
  run node_modules/.bin/tsc -p web || failed=1
  exit $failed
) 2>&1) && exit 0

# Claude has already gone on once, so let it finish. The person sees the message.
if printf '%s\n' "$input" | grep -q '"stop_hook_active": *true'; then
  echo '{"systemMessage": "The lint, format or type check of baker-news-moleculer still fails. Run `mise run check` to see why."}'
  exit 0
fi

{
  echo "These checks of baker-news-moleculer fail. If you caused it, fix it before you finish."
  echo "If you didn't, leave that code alone and tell the user. \`mise run format\` fixes the formatting."
  echo "If a package is missing, run \`pnpm install\`."
  printf '%s\n' "$errors" | tail -n 100
} >&2
exit 2
