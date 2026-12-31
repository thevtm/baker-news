import assert from "node:assert/strict";
import { test } from "node:test";

import { stripInvariants } from "./strip-invariants.ts";

const strip = (code: string) => stripInvariants("file.ts", code);

test("removes the checks, and keeps the rest at the same place", () => {
  const code = `import check from "tiny-invariant";
const name: string = "é🍞"; check(name, "Text"); save(name);
check(
  isCorrect(name),
  () => \`Wrong: \${name}\`,
);
if (name) check(name.length > 1);
throw new Error(name);`;
  const stripped = strip(code);

  assert.doesNotMatch(stripped, /check\(|isCorrect|Wrong|length/);
  for (const kept of ['const name: string = "é🍞";', "save(name);", "if (name) ;", "throw new Error(name);"]) {
    assert.ok(stripped.includes(kept), kept);
  }
  assert.equal(stripped.length, code.length);
  assert.equal(stripped.indexOf("throw"), code.indexOf("throw"));
  assert.equal(stripped.split("\n").length, code.split("\n").length);
});

test("removes a check inside another check", () => {
  const code = `import invariant from "tiny-invariant";
invariant(list.every((item) => { invariant(item); return item.ok; }));
done();`;
  assert.match(strip(code), /"tiny-invariant";\n; +\ndone\(\);$/);
});

test("keeps functions with the same name from elsewhere", () => {
  const code = `import invariant from "./other.ts"; // not tiny-invariant
invariant(true);`;
  assert.equal(strip(code), code);
});
