import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { findHotspots } from "./report.ts";

// Without the Git settings of the person or of a Git command that runs the tests
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
process.env.GIT_CONFIG_GLOBAL = devNull;
process.env.GIT_CONFIG_NOSYSTEM = "1";

/** Creates a Git repository with the code in a subfolder, like this one, and removes it after the test. */
async function createRepository(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "hotspots-"));
  t.after(() => rm(root, { recursive: true }));
  const cwd = join(root, "app");
  await mkdir(cwd);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd });
  git("init", "--quiet", "--initial-branch=master", root);

  const write = async (path: string, code: string) => {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), code);
  };
  const commit = (message = "Change") => {
    git("add", "--all", root);
    git("commit", "--quiet", "--message", message);
  };
  return { root, cwd, git, write, commit };
}

/** Code with this many `if` statements, so its complexity is one more. */
const withBranches = (count: number, name = "run") =>
  `export function ${name}(value: number) {\n${`  if (value > 1) value--;\n`.repeat(count)}  return value;\n}\n`;

const summary = ({ path, commits, complexity, score }: ReturnType<typeof findHotspots>["files"][number]) => ({
  path,
  commits,
  complexity,
  score,
});

test("ranks files and folders by commits and complexity", async (t) => {
  const { cwd, write, commit } = await createRepository(t);
  await write("posts/often.ts", withBranches(2));
  await write("posts/complex.tsx", `${withBranches(1)}export const Page = () => <p>{Date.now() ? "yes" : "no"}</p>;\n`);
  await write("simple.ts", "export const one = 1;\n");
  commit();
  await write("posts/often.ts", withBranches(3));
  await write("posts/complex.tsx", `${withBranches(4)}export const Page = () => <p>{Date.now() ? "yes" : "no"}</p>;\n`);
  commit();
  await write("posts/often.ts", withBranches(4));
  commit();

  const { files, folders } = findHotspots(cwd);
  assert.deepEqual(files.map(summary), [
    { path: "posts/often.ts", commits: 3, complexity: 5, score: 15 },
    { path: "posts/complex.tsx", commits: 2, complexity: 6, score: 12 },
    { path: "simple.ts", commits: 1, complexity: 1, score: 1 },
  ]);
  assert.deepEqual(files[0]!.hardest, { at: "posts/often.ts:1", complexity: 5 });
  // The commits that changed both files count once
  assert.deepEqual(folders.map(summary), [
    { path: "posts", commits: 3, complexity: 10, score: 30 },
    { path: ".", commits: 1, complexity: 1, score: 1 },
  ]);
});

test("keeps the history of a renamed file, but doesn't count the move", async (t) => {
  const { cwd, write, commit } = await createRepository(t);
  await write("a.ts", withBranches(3));
  commit();
  await write("a.ts", withBranches(4));
  commit();
  await rename(join(cwd, "a.ts"), join(cwd, "b.ts"));
  commit();
  await mkdir(join(cwd, "folder"));
  await rename(join(cwd, "b.ts"), join(cwd, "folder/c.ts"));
  commit();
  // A new file with the old name has its own history
  await write("a.ts", "export const one = 1;\n");
  commit();

  const { files } = findHotspots(cwd);
  assert.deepEqual(files.map(summary), [
    { path: "folder/c.ts", commits: 2, complexity: 5, score: 10 },
    { path: "a.ts", commits: 1, complexity: 1, score: 1 },
  ]);
});

test("counts commits from a branch that still used the old name, but not the merge", async (t) => {
  const { cwd, git, write, commit } = await createRepository(t);
  await write("old.ts", withBranches(5));
  commit();
  git("switch", "--quiet", "--create", "feature");
  await write("old.ts", withBranches(6));
  commit();
  git("switch", "--quiet", "master");
  await rename(join(cwd, "old.ts"), join(cwd, "new.ts"));
  commit();
  git("merge", "--quiet", "--no-edit", "feature");

  assert.deepEqual(findHotspots(cwd).files.map(summary), [{ path: "new.ts", commits: 2, complexity: 7, score: 14 }]);
});

test("leaves out tests, generated files and code outside the folder", async (t) => {
  const { cwd, write, commit } = await createRepository(t);
  for (const path of ["code.ts", "code.test.ts", "test/helper.ts", "tree.gen.ts", "../other.ts"]) {
    await write(path, withBranches(1));
  }
  commit();

  const paths = (tests: boolean) => findHotspots(cwd, { tests }).files.map(({ path }) => path);
  assert.deepEqual(paths(false), ["code.ts"]);
  assert.deepEqual(paths(true).toSorted(), ["code.test.ts", "code.ts", "test/helper.ts"]);
  assert.equal(findHotspots(cwd).folders[0]!.complexity, 2); // not the branches of the test next to it
});

test("counts only the commits since a date", async (t) => {
  const { cwd, write, commit } = await createRepository(t);
  await write("code.ts", withBranches(1));
  commit();

  assert.equal(findHotspots(cwd, { since: "2000-01-01" }).files.length, 1);
  assert.equal(findHotspots(cwd, { since: "2037-01-01" }).files.length, 0);
});

test("doesn't depend on the Git settings of the user", async (t) => {
  const { cwd, git, write, commit } = await createRepository(t);
  await write("a.ts", withBranches(20));
  await write("b.ts", `// Another file\n${withBranches(20, "other")}`);
  commit();
  await rename(join(cwd, "a.ts"), join(cwd, "c.ts"));
  await rename(join(cwd, "b.ts"), join(cwd, "d.ts"));
  await write("c.ts", withBranches(21));
  await write("d.ts", `// Another file\n${withBranches(21, "other")}`);
  commit();
  git("config", "log.showSignature", "true");
  git("config", "log.showRoot", "false");
  git("config", "diff.renameLimit", "1");

  assert.deepEqual(
    findHotspots(cwd).files.map(({ commits }) => commits),
    [2, 2],
  );
});

test("refuses to rank with a part of the history, or with code that Oxlint can't read", async (t) => {
  const { root, cwd, git, write, commit } = await createRepository(t);
  await write("code.ts", withBranches(1));
  commit();
  await write("code.ts", withBranches(2));
  commit();
  const copy = join(root, "copy");
  git("clone", "--quiet", "--depth=1", pathToFileURL(root).href, copy);
  assert.throws(() => findHotspots(join(copy, "app")), /git fetch --unshallow/);

  await write("scratch.ts", "function {"); // not in Git, so not in the report
  assert.equal(findHotspots(cwd).files.length, 1);
  await write("code.ts", "function {");
  assert.throws(() => findHotspots(cwd), /code\.ts/);
});
