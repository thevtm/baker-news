#!/usr/bin/env bash
# Checks how the messages of the commits that are not on origin/master yet start. AGENTS.md explains the format.
set -euo pipefail

types="feat|fix|docs|test|refactor|perf|style|build|ci|chore|revert"
versions="go|ts|rb|moleculer"
pattern="^($types)(\(($versions)(/($versions))*\))?!?: [^ ]"
revert='^(Revert|Reapply) "' # written by Git and by the "Revert" button on GitHub

commits=$(git log --no-merges --no-show-signature --format="%h %s" origin/master..HEAD)

failed=0
while read -r hash subject; do
  if [[ -n $hash && ! $subject =~ $pattern && ! $subject =~ $revert ]]; then
    echo "Wrong start: $hash $subject"
    failed=1
  fi
done <<< "$commits"

if [[ $failed == 1 ]]; then
  echo
  echo 'Start with a type and the version, such as "fix(go): ", "chore(ts/go): " or, for the whole repository, "docs: ".'
  echo "Types: ${types//|/, }. Versions: ${versions//|/, }."
  echo 'To change a message, run "git rebase -i origin/master" and choose "reword".'
  exit 1
fi
echo "All commit messages start correctly."
