import type { IncomingMessage } from "node:http";
import { json } from "node:stream/consumers";

import type { Plugin } from "vite";

import type { getBroker } from "../src/server/broker.server.ts";

export type BrokerRequest = {
  method: "call" | "emit" | "broadcast";
  name: string;
  data?: unknown;
  options?: object;
};
export type BrokerResponse = { result?: unknown } | { error: { name: string; message: string } };

const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

/** Whether a page of this server sent the request, from this computer. Browsers don't let a page change its Origin. */
function isFromOwnPage({ headers, socket }: IncomingMessage) {
  // URL leaves out port 80, as browsers do
  const origins = ["localhost", "127.0.0.1"].map((name) => new URL(`http://${name}:${socket.localPort}`).origin);
  return origins.includes(headers.origin ?? "") && LOOPBACK_ADDRESSES.includes(socket.remoteAddress ?? "");
}

/**
 * Receives what is typed in the browser's console (see client.ts), and passes it to the web app's broker. It can act as
 * any user without signing in, so it only exists in Vite's development server, never in the build.
 */
export function brokerConsole(): Plugin {
  return {
    name: "broker-console",
    configureServer(server) {
      server.middlewares.use("/__broker", async (request, response) => {
        // Any website open in the same browser can send requests to this address
        if (!isFromOwnPage(request)) {
          response.writeHead(403).end("Only for the console of the web app, on the same computer");
          return;
        }

        let body: BrokerResponse;
        try {
          const { method, name, data, options } = (await json(request)) as BrokerRequest;
          if (!["call", "emit", "broadcast"].includes(method)) throw new Error(`Unknown method: ${method}`);
          // Loaded by Vite, because Node can't load the web app's code by itself
          const module = await server.ssrLoadModule("/src/server/broker.server.ts");
          const broker = await (module as { getBroker: typeof getBroker }).getBroker();
          // The three methods take the same arguments, but TypeScript can't call a union of them
          body = { result: await broker[method as "call"](name, data, options) };
        } catch (error) {
          // Also copies the details of Moleculer's errors, such as which parameter is wrong
          const { name, message } = error as Error;
          body = { error: Object.assign({}, error, { name, message }) };
        }
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(body));
      });
    },
  };
}
