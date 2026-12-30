import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { parseSync } from "oxc-parser";

export type Link = {
  /** The file that imports, calls or sends. */
  from: string;
  /** The file that is imported, or that handles the call or the message. */
  to: string;
  kind: "import" | "type import" | "call" | "event" | "stored message" | "HTTP";
  /** What is called or sent, such as "posts.list". Empty for imports. */
  names: string[];
};
export type Graph = {
  files: string[];
  /** Which of the files are only for tests. */
  tests: string[];
  links: Link[];
  /** Imports of files that don't exist, and calls and messages that no file handles. */
  problems: string[];
};

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "type" in value;

/** Calls `visit` for each node of the syntax tree. */
function walk(value: unknown, visit: (node: Node) => void) {
  if (Array.isArray(value)) for (const item of value) walk(item, visit);
  else if (isNode(value)) {
    visit(value);
    for (const child of Object.values(value)) if (typeof child === "object") walk(child, visit);
  }
}

const textOf = (node: unknown) =>
  isNode(node) && node.type === "Literal" && typeof node.value === "string" ? node.value : undefined;

/** Returns a text, or the part of a template before its first value, such as "/updates?ids=" in `/updates?ids=${ids}`. */
const startOf = (node: unknown) =>
  isNode(node) && node.type === "TemplateLiteral"
    ? (node.quasis as { value: { cooked: string } }[])[0]!.value.cooked
    : textOf(node);

/** Returns the name of a property, a method or a function, such as `list` in `{ list() {} }`. */
const nameOf = (node: unknown) => (isNode(node) && node.type === "Identifier" ? (node.name as string) : textOf(node));

const propertiesOf = (node: unknown) =>
  isNode(node) && node.type === "ObjectExpression"
    ? (node.properties as Node[]).filter(({ type }) => type === "Property")
    : [];

function parse(path: string, code: string) {
  const { program, errors } = parseSync(path, code);
  if (errors.length > 0) throw new Error(`${path} has a syntax error: ${errors[0]!.message}`);
  return program;
}

/**
 * Whether Node removes the whole import or export with the types. It doesn't for `import { type A }`: that only removes
 * the name, and the file still runs.
 */
const isTypeOnly = ({ importKind, exportKind }: Node) => importKind === "type" || exportKind === "type";

/** Reads what one file imports, sends and handles. */
function readFile(path: string, code: string) {
  const imports: { source: string; typeOnly: boolean }[] = [];
  /** The function that got a text as an argument, such as `call` and "posts.list". */
  const args: { callee?: string; text: string }[] = [];
  const handled: { kind: "call" | "event" | "stored message"; name: string }[] = [];
  /** Addresses such as "/updates" that the browser opens. */
  const requests: string[] = [];
  const addImport = (source: unknown, typeOnly: boolean) => {
    const text = textOf(source);
    if (text) imports.push({ source: text, typeOnly });
  };

  walk(parse(path, code), (node) => {
    switch (node.type) {
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
      case "ImportExpression":
        return addImport(node.source, isTypeOnly(node));
      case "TSImportType":
        return addImport(node.source, true);
      case "CallExpression":
      case "NewExpression": {
        const target = node.callee as Node;
        // `use` for `server.middlewares.use()`
        const callee = nameOf(target.type === "MemberExpression" ? target.property : target);
        const values = node.arguments as Node[];
        for (const text of values.map(textOf)) if (text) args.push({ callee, text });
        const address = startOf(values[0]);
        if ((callee === "EventSource" || callee === "fetch") && address?.startsWith("/")) {
          requests.push(address.split("?")[0]!);
        }
        return;
      }
      case "ObjectExpression": {
        // A Moleculer service: an object with a name, and with actions, events or channels
        const properties = new Map(propertiesOf(node).map(({ key, value }) => [nameOf(key), value]));
        const service = textOf(properties.get("name"));
        if (!service) return;
        const keys = (group: string) => propertiesOf(properties.get(group)).flatMap(({ key }) => nameOf(key) ?? []);
        for (const key of keys("actions")) handled.push({ kind: "call", name: `${service}.${key}` });
        for (const name of keys("events")) handled.push({ kind: "event", name });
        for (const name of keys("channels")) handled.push({ kind: "stored message", name });
      }
    }
  });
  return { imports, args, handled, requests };
}

type FileContent = ReturnType<typeof readFile>;

/** The functions that say which address a file handles: of TanStack Router, and of the server of Vite. */
const ADDRESS_HANDLERS = ["createFileRoute", "use"];

const isContract = (path: string) => /^services\/[^/]+\/contract\.ts$/.test(path);

/**
 * Reads the names of all actions, events and stored messages from the contracts of the services. The interfaces there
 * have names such as `PostsActions`.
 */
function readNames(contracts: { path: string; code: string }[]) {
  const names = { Actions: new Set<string>(), Events: new Set<string>(), Messages: new Set<string>() };
  for (const { path, code } of contracts) {
    walk(parse(path, code), (node) => {
      if (node.type !== "TSInterfaceDeclaration") return;
      const group = /(Actions|Events|Messages)$/.exec(nameOf(node.id) ?? "")?.[1] as keyof typeof names | undefined;
      if (!group) return;
      for (const { key } of (node.body as { body: Node[] }).body) {
        const name = nameOf(key);
        if (name) names[group].add(name);
      }
    });
  }
  return names;
}

const isTest = (path: string) => /(^test\/|\.test\.tsx?$)/.test(path);

type Package = { folder: string; name?: string; imports?: Record<string, string> };

/**
 * Returns the path that an import points to, or nothing if it is a package. Names that start with `#` are in `imports` of
 * the closest package.json. They point to a file of that package, or of another package in this project.
 */
function pathOf(source: string, from: string, packages: Package[]) {
  if (source.startsWith(".")) return posix.join(posix.dirname(from), source);
  if (!source.startsWith("#")) return;
  const own = packages
    .filter(({ folder }) => folder === "." || from.startsWith(`${folder}/`))
    .toSorted((a, b) => b.folder.length - a.folder.length)[0];
  for (const [name, target] of Object.entries(own?.imports ?? {})) {
    const [start, end] = name.split("*") as [string, string?];
    if (end === undefined ? source !== name : !source.startsWith(start)) continue;
    const path = target.replace("*", () => source.slice(start.length));
    if (path.startsWith("./")) return posix.join(own!.folder, path);
    const other = packages.find((option) => option.name && path.startsWith(`${option.name}/`));
    return other && posix.join(other.folder, path.slice(other.name!.length + 1));
  }
  return source; // no such name, so there is no such file
}

/** Finds the links between the files in `cwd`. It reads the files as they are now, committed or not. */
export function readGraph(cwd: string): Graph {
  const patterns = ["*.ts", "*.tsx", "*.css", "package.json", "*/package.json"];
  const args = ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z", "--", ...patterns];
  const listed = execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: Infinity })
    .split("\0")
    .filter((path) => path && existsSync(join(cwd, path)))
    .toSorted();
  const read = (path: string) => readFileSync(join(cwd, path), "utf8");
  const isPackage = (path: string) => posix.basename(path) === "package.json";
  const packages = listed
    .filter(isPackage)
    .map((path): Package => ({ ...(JSON.parse(read(path)) as object), folder: posix.dirname(path) }));
  const files = listed.filter((path) => !isPackage(path));
  const known = new Set(files);
  const code = new Map<string, FileContent>(
    files.filter((path) => !path.endsWith(".css")).map((path) => [path, readFile(path, read(path))]),
  );
  const names = readNames(files.filter(isContract).map((path) => ({ path, code: read(path) })));

  const links = new Map<string, Link>();
  const problems = new Set<string>();
  const add = (from: string, to: string, kind: Link["kind"], name?: string) => {
    const key = `${from}\0${to}\0${kind}`;
    const link = links.get(key) ?? { from, to, kind, names: [] };
    links.set(key, link);
    if (name && !link.names.includes(name)) link.names.push(name);
  };
  const addHandled = (from: string, kind: "call" | "event" | "stored message", name: string) => {
    const handlers = [...code].filter(
      ([path, { handled }]) => !isTest(path) && handled.some((other) => other.kind === kind && other.name === name),
    );
    if (handlers.length === 0) problems.add(`${from} uses ${name}, but no service handles it`);
    for (const [to] of handlers) if (to !== from) add(from, to, kind, name);
  };

  for (const [from, { imports, args, requests }] of code) {
    for (const { source, typeOnly } of imports) {
      const path = pathOf(source.split("?")[0]!, from, packages); // Vite allows "styles.css?url"
      if (!path) continue; // a package
      // The generated route tree leaves out the extension
      const to = [path, `${path}.ts`, `${path}.tsx`].find((option) => known.has(option));
      if (!to) problems.add(`${from} imports ${source}, which is not a code file here`);
      else if (!typeOnly) {
        add(from, to, "import");
        links.delete(`${from}\0${to}\0type import`);
      } else if (!links.has(`${from}\0${to}\0import`)) add(from, to, "type import");
    }

    if (isTest(from)) continue; // tests call almost everything
    for (const { callee, text } of args) {
      // An action can also pass through another function first, so any call with its name counts
      if (names.Actions.has(text)) addHandled(from, "call", text);
      if (callee === "broadcast" && names.Events.has(text)) addHandled(from, "event", text);
      if (callee === "saveMessages" && names.Messages.has(text)) addHandled(from, "stored message", text);
    }
    for (const address of requests) {
      const handlers = [...code].filter(
        ([path, file]) =>
          path !== from &&
          !isTest(path) &&
          file.args.some(({ callee, text }) => text === address && ADDRESS_HANDLERS.includes(callee ?? "")),
      );
      if (handlers.length === 0) problems.add(`${from} opens ${address}, but no file handles it`);
      for (const [to] of handlers) add(from, to, "HTTP", address);
    }
  }
  return { files, tests: files.filter(isTest), links: [...links.values()], problems: [...problems] };
}
