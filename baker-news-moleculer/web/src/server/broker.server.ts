import { Errors, ServiceBroker } from "moleculer";

import config from "../../../moleculer.config.ts";
import { type Actions, type ActionResult, call } from "../../../services/actions.ts";
import { getSession } from "./cookies.server.ts";

async function startBroker() {
  const broker = new ServiceBroker(config);
  await broker.start();
  // `mise run dev` starts the services at the same time as this server. A call to a missing service fails by itself.
  await broker.waitForServices(["users", "posts"], 10_000).catch(() => {});
  return broker;
}

// Kept outside this module, because Vite loads the module again after each change in development
const shared = globalThis as { webBroker?: Promise<ServiceBroker> };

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
