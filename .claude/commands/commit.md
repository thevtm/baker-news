---
allowed-tools: Bash(git diff:*), Bash(git log:*), Bash(git commit:*), Bash(.githooks/commit-msg:*)
description: Commit staged changes
---

## Context

- Staged changes: !`git diff --cached`
- Recent commits (for style reference): !`git log --oneline -5`

## Your task

1. If the staged diff is empty, stop and tell the user there is nothing staged to commit.
2. Run `.githooks/commit-msg --help` in the root folder of the repository. It explains how a commit message must start.
3. Write a concise commit message based on the staged changes. Focus on the "why" over the "what". Use the recent commits for style reference, but not for how the message starts: older ones have another format.
4. Commit using:

```
git commit -m "$(cat <<'EOF'
<your message here>
EOF
)"
```

5. Run `.githooks/commit-msg --new-commits` in the root folder. If it reports the commit that you just made, correct its message with `git commit --amend -m`.

Do not stage any additional files. Do not use any other tools.
