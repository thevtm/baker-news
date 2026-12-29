---
allowed-tools: Bash(git diff:*), Bash(git log:*), Bash(git commit:*)
description: Commit staged changes
---

## Context

- Staged changes: !`git diff --cached`
- Recent commits (for style reference): !`git log --oneline -5`

## Your task

1. If the staged diff is empty, stop and tell the user there is nothing staged to commit.
2. Determine the scope based on which project the staged files belong to:
   - If all staged files are under `baker-news-ts/` → `(ts)`
   - If all staged files are under `baker-news-go/` → `(go)`
   - If all staged files are under `baker-news-rb/` → `(rb)`
   - If all staged files are under `baker-news-moleculer/` → `(moleculer)`
   - If staged files span multiple projects → like so: `(ts/go)`
   - If staged files are about the whole repository → no scope
3. Choose the type as described under "Commit messages" in `AGENTS.md`, such as `feat` or `fix`.
4. Write a concise commit message based on the staged changes. Focus on the "why" over the "what". Use the recent commits for style reference, but not for the prefix: older ones have another format.
5. Commit using:

```
git commit -m "$(cat <<'EOF'
<type>(<scope>): <your message here>
EOF
)"
```

Do not stage any additional files. Do not use any other tools.
