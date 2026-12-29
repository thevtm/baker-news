import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { CoverageReport } from "monocart-coverage-reports";

/** How many lines with code a file has, and how many of them the tests ran. */
export type Coverage = { lines: number; covered: number };
type SavedCoverage = { startedAt: string; files: Record<string, Coverage> };

const SAVED_COVERAGE = "hotspots/coverage.json";
/** Between the name of a built file and the source file in it. */
const SEPARATOR = "@@";

/**
 * Reads what V8 measured in each process and page. The built web app holds some files twice, for the server and for the
 * browser. A line counts as covered if the tests ran it in any of them.
 */
export async function readMeasurements(folder: string, cwd: string) {
  const root = `${pathToFileURL(cwd).href}/`;
  const output = await mkdtemp(join(tmpdir(), "coverage-report-"));
  try {
    const report = new CoverageReport({
      baseDir: cwd,
      outputDir: output,
      logging: "error",
      reports: ["json"],
      entryFilter: ({ url }) => url.startsWith(root) && !url.slice(root.length).includes("node_modules/"),
      sourceFilter: (path) => !path.includes("node_modules/"),
      // Otherwise the version for the server or the one for the browser would replace the other
      sourcePath: (path, { distFile }) => {
        if (!distFile) return path;
        // In what the browser measured, the paths start in web/
        const fromRoot = path.startsWith("src/") ? `web/${path}` : path;
        return `${basename(distFile)}${SEPARATOR}${fromRoot}`;
      },
    });
    await report.addFromDir(folder);
    await report.generate();
    const measured: Record<string, { statementMap: Record<string, { start: { line: number } }>; s: number[] }> =
      JSON.parse(await readFile(join(output, "coverage-final.json"), "utf8"));

    const lines = new Map<string, Map<number, boolean>>();
    for (const [name, { statementMap, s: counts }] of Object.entries(measured)) {
      // TanStack Start splits some files, and adds the name of the part
      const path = name
        .split(SEPARATOR)
        .at(-1)!
        .replace(/(\.tsx?)(tsr-|tss-|\?).*$/, "$1");
      const fileLines = lines.get(path) ?? new Map<number, boolean>();
      lines.set(path, fileLines);
      for (const [id, { start }] of Object.entries(statementMap)) {
        fileLines.set(start.line, fileLines.get(start.line) || counts[Number(id)]! > 0);
      }
    }
    return Object.fromEntries(
      [...lines].map(([path, fileLines]): [string, Coverage] => [
        path,
        { lines: fileLines.size, covered: [...fileLines.values()].filter(Boolean).length },
      ]),
    );
  } finally {
    await rm(output, { recursive: true });
  }
}

/** Reads the result of the last `mise run coverage`, and which files changed after it. */
export function readSavedCoverage(cwd: string) {
  let saved: SavedCoverage;
  try {
    saved = JSON.parse(readFileSync(join(cwd, SAVED_COVERAGE), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const startedAt = new Date(saved.startedAt);
  const get = (path: string) => {
    const coverage = saved.files[path];
    return coverage && { ...coverage, outdated: statSync(join(cwd, path)).mtime > startedAt };
  };
  return { startedAt, get };
}

if (import.meta.main) {
  const folder = await mkdtemp(join(tmpdir(), "coverage-"));
  const startedAt = new Date().toISOString();
  const run = (command: string, args: string[], env?: NodeJS.ProcessEnv) => {
    const { status } = spawnSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
    if (status !== 0) throw new Error("Coverage was not saved, because the build or a test failed.");
  };
  try {
    // The source maps show which line of the source each part of the built app came from. Minifying joins statements, so
    // the build for the browser would no longer have the same lines as the one for the server.
    run("pnpm", ["--filter", "./web", "run", "build", "--sourcemap", "--minify", "false"]);
    run("node", ["--import", "./hotspots/browser-coverage.ts", "--test", "**/*.test.ts"], { NODE_V8_COVERAGE: folder });
    const files = await readMeasurements(folder, process.cwd());
    await writeFile(SAVED_COVERAGE, JSON.stringify({ startedAt, files } satisfies SavedCoverage, null, 2));
    console.log("Saved the coverage. `mise run hotspots` now shows it.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await rm(folder, { recursive: true });
  }
}
