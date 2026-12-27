import { Middleware as ChannelsMiddleware } from "@moleculer/channels";
import type { BrokerOptions } from "moleculer";

export const natsUrl = process.env.NATS_URL ?? "nats://localhost:4222";

/**
 * Channels: messages stored in NATS JetStream until a service handles them. A message whose handler fails 3 times moves
 * to the FAILED_MESSAGES channel. Without that, it would be deleted. Every broker in a process needs its own.
 */
export const createChannels = () =>
  ChannelsMiddleware({
    adapter: {
      type: "NATS",
      options: {
        nats: {
          url: natsUrl,
          // A service that listens for the first time also receives the messages that are already stored
          consumerOptions: { config: { deliver_policy: "all" } },
        },
        maxRetries: 3, // counts every attempt, including the first
        deadLettering: { enabled: true, queueName: "FAILED_MESSAGES" },
      },
    },
  });

const config: BrokerOptions = {
  // Nodes only see others in the same namespace
  namespace: process.env.NAMESPACE ?? "baker-news",

  // Calls and events between nodes. Not stored: a service that is down misses them.
  transporter: { type: "NATS", options: { url: natsUrl } },

  // A call fails after 5 seconds without an answer. By default it would wait forever, for example for a stuck database.
  requestTimeout: 5_000,

  middlewares: [createChannels()],
};

export default config;
