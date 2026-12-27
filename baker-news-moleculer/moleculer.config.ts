import { type AdapterConfig, Middleware as ChannelsMiddleware } from "@moleculer/channels";
import type { BrokerOptions } from "moleculer";

import { PatientNatsAdapter } from "./messages/adapter.ts";

export const natsUrl = process.env.NATS_URL ?? "nats://localhost:4222";

/**
 * Channels: messages stored in NATS JetStream until a service handles them. A message whose handler keeps failing is
 * retried for about 4 minutes, then moves to the FAILED_MESSAGES channel. Every broker in a process needs its own.
 */
export const createChannels = (retryDelays?: number[]) => {
  const options = {
    nats: {
      url: natsUrl,
      // By default, a service stops trying after about 20 seconds without NATS, and gets no messages until it restarts
      connectionOptions: { maxReconnectAttempts: -1 },
      // A service that listens for the first time also receives the messages that are already stored
      consumerOptions: { config: { deliver_policy: "all" } },
    },
  };
  // The types leave out that `adapter` can be an adapter
  const adapter = new PatientNatsAdapter(options, retryDelays) as unknown as AdapterConfig;
  return ChannelsMiddleware({ adapter });
};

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
