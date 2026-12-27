import { Errors, ServiceBroker } from "moleculer";

import config from "../../../moleculer.config.ts";
import { type Actions, type ActionResult, call, type EventContext, type Events } from "../../../services/actions.ts";
import { getSession } from "./cookies.server.ts";

type Listener<Name extends keyof Events> = (data: Events[Name]) => void;
type Listeners = { [Name in keyof Events]: Set<Listener<Name>> };

// Kept outside this module, because Vite loads the module again after each change in development
const shared = globalThis as { webBroker?: Promise<ServiceBroker>; eventListeners?: Listeners };
const eventListeners = (shared.eventListeners ??= { "posts.scoreChanged": new Set(), "posts.created": new Set() });

async function startBroker() {
  const broker = new ServiceBroker(config);
  // Moleculer delivers events to services only
  broker.createService({
    name: "web",
    events: {
      "posts.scoreChanged"(ctx: EventContext<"posts.scoreChanged">) {
        for (const listener of eventListeners["posts.scoreChanged"]) listener(ctx.params);
      },
      "posts.created"(ctx: EventContext<"posts.created">) {
        for (const listener of eventListeners["posts.created"]) listener(ctx.params);
      },
    },
  });
  await broker.start();
  // `mise run dev` starts the services at the same time as this server. A call to a missing service fails by itself.
  await broker.waitForServices(["users", "posts", "comments"], 10_000).catch(() => {});
  return broker;
}

/** Joins the Moleculer network as a node at the first call, and stays connected. */
function getBroker() {
  return (shared.webBroker ??= startBroker());
}

/** Calls an action of a service as the signed-in user. The browser can read the message of an error thrown here. */
export async function callService<Name extends keyof Actions>(
  name: Name,
  params: Actions[Name]["params"],
): ActionResult<Name> {
  const session = getSession();
  const broker = await getBroker();
  try {
    return await call(broker, name, params, { meta: { user: session && { id: session.userId } } });
  } catch (error) {
    // Client errors, such as invalid input, are meant for the user. Others can reveal details such as SQL.
    if (error instanceof Errors.MoleculerClientError) throw error;
    broker.logger.error(`The call to ${name} failed:`, error);
    throw new Error("Something went wrong");
  }
}

/** Calls the listener for each event with this name, once the server has called a service. Returns how to stop it. */
export function onEvent<Name extends keyof Events>(name: Name, listener: Listener<Name>) {
  const listeners: Set<Listener<Name>> = eventListeners[name];
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
