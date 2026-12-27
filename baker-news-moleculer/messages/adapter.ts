import channels, { type Channel, type NatsAdapter, type NatsDefaultOptions } from "@moleculer/channels";
import type { JsMsg } from "nats";

export const FAILED_MESSAGES = "FAILED_MESSAGES";

/** Milliseconds to wait before each retry. The first attempt has no wait, so there is one attempt more than waits. */
export const RETRY_DELAYS = [1_000, 5_000, 15_000, 30_000, 60_000, 120_000];

// How long to wait if a message can't be moved to FAILED_MESSAGES
const MOVE_RETRY_DELAY = 30_000;

type MessageHandler = (error: Error | null, message: JsMsg | null) => Promise<void>;

/** The parts of the adapter that its types leave out. */
interface NatsAdapterInternals extends NatsAdapter {
  createConsumerHandler(channel: Channel): MessageHandler;
  moveToDeadLetter(channel: Channel, message: JsMsg, errorHeaders: Record<string, string> | null): Promise<void>;
}
const { Adapters } = channels as unknown as {
  Adapters: { NATS: new (options: NatsDefaultOptions) => NatsAdapterInternals };
};

/** Returns the message of the error that started it all. Drizzle, for example, wraps "connection refused" in its own. */
function getReason(error: Error) {
  let cause = error;
  while (cause.cause instanceof Error) cause = cause.cause;
  // Node leaves the message empty if it tried several addresses, but sets the code
  return cause.message || (cause as NodeJS.ErrnoException).code || cause.name;
}

/**
 * The NATS adapter of @moleculer/channels, changed so that it does not lose messages:
 * - It waits longer and longer between retries. The original retries at once, so a short outage uses up all attempts.
 * - A message that can't be moved to FAILED_MESSAGES stays in its channel. The original drops it.
 */
export class PatientNatsAdapter extends Adapters.NATS {
  private retryDelays: number[];

  constructor(options: NatsDefaultOptions, retryDelays = RETRY_DELAYS) {
    super({
      ...options,
      maxRetries: retryDelays.length + 1, // counts every attempt, including the first
      deadLettering: { enabled: true, queueName: FAILED_MESSAGES },
    });
    this.retryDelays = retryDelays;

    const toHeaders = this.transformErrorToHeaders;
    this.transformErrorToHeaders = (error) => {
      const headers = toHeaders(error);
      return error instanceof Error ? { ...headers, "x-error-message": getReason(error) } : headers;
    };
  }

  override createConsumerHandler(channel: Channel): MessageHandler {
    const handle = super.createConsumerHandler(channel);
    return (error, message) => {
      if (message) {
        const reject = message.nak.bind(message);
        // The original calls this without a delay
        message.nak = (delay = this.retryDelays[message.info.deliveryCount - 1]) => reject(delay);
      }
      return handle(error, message);
    };
  }

  override async moveToDeadLetter(channel: Channel, message: JsMsg, errorHeaders: Record<string, string> | null) {
    const headers: Record<string, string> = {
      "x-original-channel": channel.name!,
      "x-original-group": channel.group!,
    };
    // NATS refuses headers with line breaks, which many database errors have
    for (const [name, value] of Object.entries(errorHeaders ?? {})) headers[name] = value.replace(/[\r\n]+/g, " ");

    try {
      await this.publish(channel.deadLettering!.queueName!, message.data, { raw: true, headers });
      this.metricsIncrement("moleculer.channels.messages.deadLettering.total", channel);
      this.logger.error(`Moved message ${message.seq} of '${channel.name}' to ${FAILED_MESSAGES}`);
    } catch (error) {
      this.logger.error(`Could not move message ${message.seq} of '${channel.name}'. It will be retried:`, error);
      // The adapter removes the message from the channel after this, but NATS only accepts the first answer
      message.nak(MOVE_RETRY_DELAY);
    }
  }
}
