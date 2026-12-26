import { Middleware as ChannelsMiddleware } from "@moleculer/channels";
import type { BrokerOptions } from "moleculer";

const natsUrl = process.env.NATS_URL ?? "nats://localhost:4222";

const config: BrokerOptions = {
  namespace: "baker-news",

  // Calls and events between nodes. Not stored: a service that is down misses them.
  transporter: { type: "NATS", options: { url: natsUrl } },

  // Channels: messages stored in NATS JetStream and retried until a service handles them.
  middlewares: [
    ChannelsMiddleware({
      adapter: { type: "NATS", options: { nats: { url: natsUrl } } },
    }),
  ],
};

export default config;
