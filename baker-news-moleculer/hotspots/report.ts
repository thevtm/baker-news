import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { readSavedCoverage } from "./coverage.ts";

export type Hotspot = {
  /** A file, or a folder without its subfolders. */
  path: string;
  /** Commits that changed it, without merges and plain moves. */
  commits: number;
  /** Lines added plus lines removed, over all those commits. */
  linesChanged: number;
  /** 1, plus 1 for each branch in its functions, such as an `if`, a loop or a `&&`. */
  complexity: number;
  /** Commits × complexity. */
  score: number;
  /** Where the most complex function is, such as "db/outbox.ts:40", and its own complexity. */
  hardest?: { at: string; complexity: number };
  /** The share of the lines with code that the tests ran, in percent. Outdated if the code changed after that. */
  coverage?: { percent: number; outdated: boolean };
};

type Change = { commit: string; path: string; lines: number };

const run = (command: string, args: string[], cwd: string) =>
  execFileSync(command, args, { cwd, encoding: "utf8", maxBuffer: Infinity });

/** Reads the changes to each file from Git, under the name that the file has now. */
function readChanges(cwd: string, files: Set<string>, since?: string): Change[] {
  if (run("git", ["rev-parse", "--is-shallow-repository"], cwd).trim() === "true") {
    throw new Error("This copy of the repository has only part of the history. Run `git fetch --unshallow` first.");
  }
  // With --topo-order, a commit always comes before the older ones that it builds on
  const args = ["log", "--topo-order", "--no-merges", "--relative", "--numstat", "--find-renames", "-z"];
  // The settings of the user could change the counts
  args.push("--root", "--no-show-signature", "-l0");
  if (since) args.push(`--since=${since}`);

  const changes: Change[] = [];
  // From an old name to the name that the file has now
  const renames = new Map<string, string>();
  let commit = "";
  const parts = run("git", [...args, "--format=%x01%H", "--", "."], cwd).split("\0");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!.trimStart();
    if (part.startsWith("\x01")) {
      commit = part.slice(1);
      continue;
    }
    // "added, removed, path". For a renamed file the path is empty, and the old and the new path follow.
    const [added, removed, samePath] = part.split("\t");
    if (removed === undefined) continue;
    const oldPath = samePath || parts[++i]!;
    const newPath = samePath || parts[++i]!;
    const path = renames.get(newPath) ?? newPath;
    if (oldPath !== newPath) renames.set(oldPath, path);
    // Git writes "-" instead of a number for a binary file
    changes.push({ commit, path, lines: (Number(added) || 0) + (Number(removed) || 0) });
  }

  return (
    changes
      .filter(({ lines }) => lines > 0) // a plain move
      // Another branch can change a file under its old name while it is renamed, so that commit may come first
      .map((change) => (files.has(change.path) ? change : { ...change, path: renames.get(change.path) ?? change.path }))
      .filter(({ path }) => files.has(path))
  );
}

/** Measures every function in these files with Oxlint. */
function readFunctions(cwd: string, files: Set<string>) {
  const oxlint = fileURLToPath(new URL("../node_modules/.bin/oxlint", import.meta.url));
  const config = fileURLToPath(new URL("complexity.oxlintrc.json", import.meta.url));
  // Not `run`: when Oxlint fails on a syntax error, its output says in which file
  const args = ["--config", config, "--format", "json", "."];
  const { stdout, stderr, error } = spawnSync(oxlint, args, { cwd, encoding: "utf8", maxBuffer: Infinity });
  if (error) throw error;
  if (!stdout.startsWith("{")) throw new Error(`Oxlint failed: ${stderr || stdout}`);
  const { diagnostics } = JSON.parse(stdout) as {
    diagnostics: { message: string; filename: string; labels: { span: { line: number } }[] }[];
  };
  const included = diagnostics.filter(({ filename }) => files.has(filename));
  return included.map(({ message, filename, labels }) => {
    const complexity = Number(/has a complexity of (\d+)/.exec(message)?.[1]);
    if (!complexity) throw new Error(`Oxlint could not measure ${filename}: ${message}`);
    return { path: filename, line: labels[0]!.span.line, complexity };
  });
}

/** Ranks the files and the folders in `cwd`, the worst first. It measures the files as they are now, saved or not. */
export function findHotspots(cwd: string, { since, tests = false }: { since?: string; tests?: boolean } = {}) {
  const files = run("git", ["ls-files", "--deduplicate", "-z", "--", "*.ts", "*.tsx"], cwd)
    .split("\0")
    .filter((path) => path && existsSync(`${cwd}/${path}`))
    .filter((path) => !path.endsWith(".gen.ts"))
    .filter((path) => tests || !/(^test\/|\.test\.tsx?$)/.test(path));
  const included = new Set(files);
  const changes = readChanges(cwd, included, since);
  const functions = readFunctions(cwd, included);
  const coverages = readSavedCoverage(cwd);

  const measure = (path: string, isPart: (file: string) => boolean): Hotspot => {
    const ownChanges = changes.filter((change) => isPart(change.path));
    const ownFunctions = functions.filter((fn) => isPart(fn.path)).toSorted((a, b) => b.complexity - a.complexity);
    const commits = new Set(ownChanges.map(({ commit }) => commit)).size;
    // Every function starts at 1. Without that, splitting a function in two doesn't make a file look worse.
    const complexity = ownFunctions.reduce((sum, fn) => sum + fn.complexity - 1, 1);
    const [top] = ownFunctions;
    const ownCoverages = files.filter(isPart).flatMap((file) => coverages?.get(file) ?? []);
    const lines = ownCoverages.reduce((sum, coverage) => sum + coverage.lines, 0);
    const covered = ownCoverages.reduce((sum, coverage) => sum + coverage.covered, 0);
    return {
      path,
      commits,
      linesChanged: ownChanges.reduce((sum, { lines }) => sum + lines, 0),
      complexity,
      score: commits * complexity,
      hardest: top && { at: `${top.path}:${top.line}`, complexity: top.complexity },
      coverage: lines
        ? { percent: Math.floor((100 * covered) / lines), outdated: ownCoverages.some(({ outdated }) => outdated) }
        : undefined,
    };
  };
  const rank = (hotspots: Hotspot[]) =>
    hotspots
      .filter(({ commits }) => commits > 0)
      .toSorted((a, b) => b.score - a.score || b.linesChanged - a.linesChanged);

  return {
    coverageDate: coverages?.startedAt,
    files: rank(files.map((path) => measure(path, (file) => file === path))),
    folders: rank([...new Set(files.map(dirname))].map((path) => measure(path, (file) => dirname(file) === path))),
  };
}

/** Writes a Markdown table that is also easy to read in a terminal. */
function table(name: string, hotspots: Hotspot[]) {
  const rows = [
    [name, "Score", "Commits", "Complexity", "Test coverage", "Lines changed", "Most complex function"],
    ...hotspots.map(({ path, score, commits, complexity, linesChanged, hardest, coverage }) => [
      path,
      ...[score, commits, complexity].map(String),
      coverage ? `${coverage.outdated ? "(old) " : ""}${coverage.percent}%` : "-",
      String(linesChanged),
      hardest ? `${hardest.complexity} at ${hardest.at}` : "",
    ]),
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  const isNumber = (column: number) => column >= 1 && column <= 5;
  const lines = rows.map((row) =>
    row.map((cell, i) => (isNumber(i) ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!))),
  );
  lines.splice(
    1,
    0,
    widths.map((width, i) => (isNumber(i) ? `${"-".repeat(width - 1)}:` : "-".repeat(width))),
  );
  return lines.map((cells) => `| ${cells.join(" | ")} |`).join("\n");
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: { since: { type: "string" }, top: { type: "string", default: "15" }, tests: { type: "boolean" } },
    });
    const top = Number(values.top);
    if (!Number.isInteger(top) || top < 1) throw new Error("--top must be a whole number, 1 or more");

    if (values.since === "") throw new Error("--since needs a date");
    if (values.since) {
      // Git accepts any text and guesses a date, so show which one it took
      const seconds = run("git", ["rev-parse", `--since=${values.since}`], process.cwd()).split("=")[1];
      console.log(`Commits since ${new Date(Number(seconds) * 1000).toLocaleString("sv")}\n`);
    }
    const { files, folders, coverageDate } = findHotspots(process.cwd(), values);
    if (files.length === 0) console.log("No code file changed in this period.");
    else {
      console.log(`${table("File", files.slice(0, top))}\n\n${table("Folder", folders.slice(0, top))}\n`);
      console.log("Score = commits × complexity. See docs/hotspots.md for what to do with it.");
      console.log(
        coverageDate
          ? `The test coverage is from ${coverageDate.toLocaleString("sv")}.`
          : "For the test coverage, first run `mise run coverage`. It runs all tests, so it starts PostgreSQL and NATS.",
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
