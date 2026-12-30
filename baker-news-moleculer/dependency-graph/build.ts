import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { type Graph, readGraph } from "./code.ts";

/** What the page gets. */
export type PageData = Graph & { createdAt: string; commit: string; changed: boolean };

const readHere = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

/** Returns the page with the graph of the code in `cwd`, as one file that needs nothing else. */
export function buildPage(cwd: string) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const graph = readGraph(cwd);
  const data: PageData = {
    ...graph,
    createdAt: new Date().toLocaleString("sv"),
    commit: git("rev-parse", "--short", "HEAD"),
    changed: git("status", "--porcelain", "--", ".") !== "",
  };
  // "</script>" in the data would end the script
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  const html = readHere("page.html")
    .replace("/* data */", () => `const data = ${json};`)
    .replace("/* script */", () => stripTypeScriptTypes(readHere("page.ts")));
  return { html, graph };
}

if (import.meta.main) {
  try {
    const { html, graph } = buildPage(process.cwd());
    const path = join(import.meta.dirname, "graph.html");
    writeFileSync(path, html);
    for (const problem of graph.problems) console.warn(`Not in the graph: ${problem}`);
    console.log(`${graph.files.length} files and ${graph.links.length} links. Open the graph in your browser:`);
    console.log(pathToFileURL(path).href);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
