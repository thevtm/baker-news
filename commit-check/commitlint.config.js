export default {
  extends: ["@commitlint/config-conventional"],
  helpUrl: "https://github.com/thevtm/baker-news/tree/master/commit-check",
  // Only messages that Git or GitHub writes. The default list also skips "fixup! " and any text after "Merge" or "Revert"
  defaultIgnores: false,
  ignores: [
    (message) => /^Merge (pull request #|branch(es)? '|remote-tracking branch(es)? '|commit '|tag ')/.test(message),
    // GitHub runs the check on a merge with this message
    (message) => /^Merge [0-9a-f]{40} into [0-9a-f]{40}\s*$/.test(message),
    (message) => /^(Revert|Reapply) "/.test(message),
  ],
  plugins: [
    {
      rules: {
        // commitlint also accepts "fix(ts, go): " and "fix(): ", which a search for bug fixes would miss
        "prefix-format": ({ header }) => [
          /^[a-z]+(\([a-z]+(\/[a-z]+)*\))?!?: /.test(header ?? ""),
          'the message must start like "docs: ", "fix(go): " or "chore(ts/go): "',
        ],
      },
    },
  ],
  rules: {
    "prefix-format": [2, "always"],
    // The versions of the app. A commit about the whole repository has none
    "scope-enum": [2, "always", ["go", "ts", "rb", "moleculer"]],
    // Only the start of the message matters
    "subject-case": [0],
    "subject-full-stop": [0],
    "header-max-length": [0],
    "body-max-line-length": [0],
    "footer-max-line-length": [0],
  },
};
