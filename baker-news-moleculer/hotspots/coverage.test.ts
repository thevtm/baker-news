import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { readMeasurements, readSavedCoverage } from "./coverage.ts";

async function createFolder(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "coverage-test-"));
  t.after(() => rm(cwd, { recursive: true }));
  const write = async (path: string, code: string) => {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), code);
  };
  const measured = join(cwd, "measured");
  const run = (path: string, ...args: string[]) =>
    execFileSync("node", [path, ...args], { cwd, env: { ...process.env, NODE_V8_COVERAGE: measured } });
  return { cwd, write, run, measured };
}

const code = `const side: string | undefined = process.argv[2];
if (side === "server") {
  console.log("server");
}
if (side === "browser") {
  console.log("browser");
}
if (side === "nobody") {
  console.log("nobody");
}
`;

test("counts the lines with code that ran", async (t) => {
  const { cwd, write, run, measured } = await createFolder(t);
  await write("package.json", '{ "type": "module" }');
  await write("code.ts", `// A comment\n\n${code}`);
  run("code.ts", "server");
  assert.deepEqual(await readMeasurements(measured, cwd), { "code.ts": { lines: 7, covered: 5 } });
});

test("adds up what ran in the builds for the server and the browser", async (t) => {
  const { cwd, write, run, measured } = await createFolder(t);
  await write("package.json", '{ "type": "module" }');
  await write("web/src/code.ts", code);
  const build = async (path: string, source: string) => {
    const [built, map] = stripTypeScriptTypes(code, { mode: "transform", sourceMap: true }).split(/^\/\/# source.*,/m);
    const sourceMap = { ...JSON.parse(Buffer.from(map!, "base64").toString()), sources: [source] };
    await write(`${path}.map`, JSON.stringify(sourceMap));
    await write(path, `${built}\n//# sourceMappingURL=${path.split("/").at(-1)}.map\n`);
  };
  await build("web/dist/server/a.js", "../../src/code.ts");
  await build("web/dist/client/b.js", "../../src/code.ts");
  run("web/dist/server/a.js", "server");
  run("web/dist/client/b.js", "browser");
  assert.deepEqual(await readMeasurements(measured, cwd), { "web/src/code.ts": { lines: 7, covered: 6 } });
});

test("marks the coverage of a file that changed after the measurement", async (t) => {
  const { cwd, write } = await createFolder(t);
  assert.equal(readSavedCoverage(cwd), undefined);

  const coverage = { lines: 4, covered: 3 };
  const files = { "same.ts": coverage, "changed.ts": coverage };
  await write("hotspots/coverage.json", JSON.stringify({ startedAt: "2026-01-02T00:00:00Z", files }));
  await write("same.ts", code);
  await write("changed.ts", code);
  await utimes(join(cwd, "same.ts"), new Date("2026-01-01"), new Date("2026-01-01"));

  const saved = readSavedCoverage(cwd)!;
  assert.deepEqual(saved.get("same.ts"), { ...coverage, outdated: false });
  assert.deepEqual(saved.get("changed.ts"), { ...coverage, outdated: true });
  assert.equal(saved.get("unknown.ts"), undefined);
});
