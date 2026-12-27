import { connect } from "nats";

import { natsUrl } from "../../moleculer.config.ts";

/** Removes the stored messages of a test run, or NATS would keep them. */
export async function deleteStreams(namespace: string) {
  const nats = await connect({ servers: natsUrl });
  const { streams } = await nats.jetstreamManager();
  for await (const name of streams.names()) {
    if (name.startsWith(namespace)) await streams.delete(name);
  }
  await nats.close();
}
