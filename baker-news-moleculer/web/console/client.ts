import type { BrokerRequest, BrokerResponse } from "./plugin.ts";

/** An action in the answer of `$node.actions`. The broker knows no parameters if the action doesn't define them. */
type ListedAction = { name: string; action?: { params?: Record<string, unknown> } };
type Shortcut = (params?: unknown, options?: object) => Promise<unknown>;

async function send(request: BrokerRequest) {
  const response = await fetch("/__broker", { method: "POST", body: JSON.stringify(request) });
  if (!response.ok) throw new Error(await response.text());
  const body = (await response.json()) as BrokerResponse;
  if ("error" in body) throw Object.assign(new Error(body.error.message), body.error);
  return body.result;
}

/** The same functions as on a Moleculer broker. */
const broker = {
  call: (name: string, params?: unknown, options?: object) => send({ method: "call", name, data: params, options }),
  emit: (name: string, data?: unknown, options?: object) => send({ method: "emit", name, data, options }),
  broadcast: (name: string, data?: unknown, options?: object) => send({ method: "broadcast", name, data, options }),
};

/** Asks the broker for the actions of the running services, and creates a shortcut such as `dev.actions.posts.list`. */
async function loadActions() {
  const list = (await broker.call("$node.actions", { onlyAvailable: true, skipInternal: true })) as ListedAction[];
  // Real properties, because the console suggests only those
  const actions: Record<string, Record<string, Shortcut>> = {};
  for (const { name } of list) {
    const dot = name.lastIndexOf(".");
    const service = (actions[name.slice(0, dot)] ??= {});
    service[name.slice(dot + 1)] = (params, options) => broker.call(name, params, options);
  }
  dev.actions = actions;
  return list;
}

/** Describes a rule of Moleculer's validator, such as `{ type: "number", min: 1 }`, as "number, min: 1". */
function describeRule(rule: unknown): string {
  if (typeof rule === "string") return rule.replaceAll("|", ", ");
  if (Array.isArray(rule)) return rule.map(describeRule).join(" or ");
  if (typeof rule !== "object" || rule === null || !("type" in rule)) return JSON.stringify(rule);
  const { type, ...options } = rule;
  const details = Object.entries(options).flatMap(([key, value]) => {
    if (key === "items") return `items: (${describeRule(value)})`;
    // Patterns and functions turn into {} or nothing on their way here
    if (JSON.stringify(value) === "{}") return [];
    return value === true ? key : `${key}: ${JSON.stringify(value)}`;
  });
  return [type, ...details].join(", ");
}

async function printHelp() {
  const list = await loadActions();
  const actions = list
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(({ name, action }) => {
      const params = Object.entries(action?.params ?? {});
      return [name, ...params.map(([param, rule]) => `    ${param}: ${describeRule(rule)}`)].join("\n");
    });
  console.log(`Call an action:    await dev.actions.posts.list({ page: 1 })
The same:          await dev.broker.call("posts.list", { page: 1 })
Act as a user:     await dev.actions.posts.vote({ id: 1, vote: "up" }, { meta: { user: { id: 1 } } })
Send an event:     await dev.broker.emit("name", data), or dev.broker.broadcast for every listener

Actions of the running services:

${actions.join("\n") || "None. Are the services running?"}`);
}

/** Everything that the console gets. */
const dev = { help: () => void printHelp(), actions: {}, broker };
Object.assign(window, { dev });
loadActions().then(
  () => console.info("Development only: type dev.help() to see how to call the services from here."),
  (error) => console.warn("The console could not list the actions. Type dev.help() to try again.", error),
);
