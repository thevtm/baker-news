import type { Context, ServiceSchema } from "moleculer";

type PingMessage = { message: string };

/** Example service: one action that replies, and one that sends a stored message. Delete it once there is a real one. */
const PingService: ServiceSchema = {
  name: "ping",

  actions: {
    /** GET /api/ping */
    ping: {
      rest: "GET /",
      handler() {
        return { pong: true, nodeID: this.broker.nodeID };
      },
    },

    /** POST /api/ping { "message": "hello" } */
    send: {
      rest: "POST /",
      params: { message: "string|min:1" },
      async handler(ctx: Context<PingMessage>) {
        await this.broker.sendToChannel("ping.sent", { message: ctx.params.message });
        return { sent: true };
      },
    },
  },

  channels: {
    "ping.sent"(payload: PingMessage) {
      this.logger.info("Received ping.sent:", payload.message);
    },
  },
};

export default PingService;
