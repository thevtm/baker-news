import { registerHooks } from "node:module";

import { parseSync, Visitor } from "oxc-parser";

/**
 * Removes the calls of tiny-invariant from the code of a file, with their conditions and messages. Everything else stays
 * at the same line and column, so that stack traces still match the file. A call that is only a part of a statement, such
 * as `() => invariant(post)`, stays.
 */
export function stripInvariants(path: string, code: string) {
  if (!code.includes("tiny-invariant")) return code;
  const { program, errors } = parseSync(path, code);
  if (errors.length > 0) throw new Error(`${path} has a syntax error: ${errors[0]!.message}`);

  const names = new Set<string>();
  const calls: { start: number; end: number }[] = [];
  new Visitor({
    ImportDeclaration({ source, specifiers }) {
      if (source.value === "tiny-invariant") for (const { local } of specifiers) names.add(local.name);
    },
    ExpressionStatement({ expression, start, end }) {
      if (expression.type !== "CallExpression" || expression.callee.type !== "Identifier") return;
      if (names.has(expression.callee.name)) calls.push({ start, end });
    },
  }).visit(program);

  let stripped = "";
  let position = 0;
  for (const { start, end } of calls) {
    if (start < position) continue; // inside a call that is already removed
    // The semicolon is for a call without braces, such as `if (post) invariant(post.id)`
    stripped += `${code.slice(position, start)};${code.slice(start + 1, end).replace(/[^\r\n]/g, " ")}`;
    position = end;
  }
  return stripped + code.slice(position);
}

// `pnpm run start` loads this file before the services. Development and the other tests keep the checks.
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (loaded.format !== "module-typescript" || !loaded.source) return loaded;
    const code = typeof loaded.source === "string" ? loaded.source : new TextDecoder().decode(loaded.source);
    return { ...loaded, source: stripInvariants(url, code) };
  },
});
