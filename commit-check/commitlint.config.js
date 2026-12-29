export default {
  extends: ["@commitlint/config-conventional"],
  helpUrl: "https://github.com/thevtm/baker-news/tree/master/commit-check",
  rules: {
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
