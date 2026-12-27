import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";

import { AgentService } from "@moleculer/lab";
import type { ServiceSchema, ServiceSettingSchema } from "moleculer";

type LabSettings = ServiceSettingSchema & { name: string; server: { enabled: boolean; port: number } };
type LabVars = { getRequestListener: () => RequestListener; localServer?: Server };

/**
 * Moleculer Laboratory: a web page that shows the services and calls their actions, as any user and without signing in.
 * It is only for development, so it is not in the `services` folder, which `pnpm run start` runs.
 */
const lab: ServiceSchema<LabSettings, object, LabVars> = {
  name: "$lab",
  mixins: [AgentService as unknown as ServiceSchema],
  settings: {
    name: "Baker News",
    // Its own server accepts connections from other computers, so `started` starts one that doesn't
    server: { enabled: false, port: Number(process.env.LAB_PORT || 3210) },
  },

  methods: {
    // The original logs that the page is at the address of a moleculer-web server, which this project doesn't have
    printBanner() {},
  },

  async started() {
    const { port } = this.settings.server;
    // URL leaves out port 80, as browsers do
    const allowedHosts = ["localhost", "127.0.0.1"].map((name) => new URL(`http://${name}:${port}`).host);
    const listener = this.getRequestListener();
    this.localServer = createServer((request, response) => {
      const { host = "", origin } = request.headers;
      // Any website open in the same browser can send requests to this address, and so call actions
      if (!allowedHosts.includes(host) || (origin && origin !== `http://${host}`)) {
        response.writeHead(403).end("Open this page at its own address");
        return;
      }
      // Another website could show the page in a frame and trick someone into clicking in it
      response.setHeader("X-Frame-Options", "DENY");
      listener(request, response);
    });
    this.localServer.listen(port, "127.0.0.1");
    await once(this.localServer, "listening"); // rejects if the port is in use
    this.logger.info(`Moleculer Laboratory is at http://localhost:${port}`);
  },

  async stopped() {
    if (!this.localServer?.listening) return;
    const closed = once(this.localServer, "close");
    this.localServer.close();
    this.localServer.closeAllConnections();
    await closed;
  },
};

export default lab;
