import channels, { type Channel, type NatsAdapter, type NatsDefaultOptions } from "@moleculer/channels";
import type { JsMsg } from "nats";

export const FAILED_MESSAGES = "FAILED_MESSAGES";

/** Milliseconds to wait before each retry. The first attempt has no wait, so there is one attempt more than waits. */
const RETRY_DELAYS = [1_000, 5_000, 15_000, 30_000, 60_000, 120_000];

// How long to wait if a message can't be moved to FAILED_MESSAGES
const MOVE_RETRY_DELAY = 30_000;

// How long NATS waits before it sends a message again that arrived while the service was stopping. Without a wait, the
// stopping service could get it again many times, and each time counts as an attempt
const STOPPING_RETRY_DELAY = 200;

// How often to tell NATS that a handler is still running
const WORKING_INTERVAL = 10_000;

const MAX_REASON_LENGTH = 1_000;

type MessageHandler = (error: Error | null, message: JsMsg | null) => Promise<void>;

/** The parts of the adapter that its types leave out. */
interface NatsAdapterInternals extends NatsAdapter {
  createConsumerHandler(channel: Channel): MessageHandler;
  moveToDeadLetter(channel: Channel, message: JsMsg, errorHeaders: Record<string, string> | null): Promise<void>;
}
const { Adapters } = channels as unknown as {
  Adapters: { NATS: new (options: NatsDefaultOptions) => NatsAdapterInternals };
};

/** Returns the reason that started it all. Drizzle, for example, wraps "connection refused" in its own error. */
function getReason(error: unknown) {
  let cause = error;
  // The limit is for errors that are, by mistake, their own cause
  for (let i = 0; i < 10 && cause instanceof Error && cause.cause instanceof Error; i++) cause = cause.cause;
  if (!(cause instanceof Error)) return String(cause);
  // Node leaves the message empty if it tried several addresses, but sets the code
  return cause.message || (cause as NodeJS.ErrnoException).code || cause.name;
}

/**
 * The NATS adapter of @moleculer/channels, changed so that it does not lose messages:
 * - It waits longer and longer between retries. The original retries at once, so a short outage uses up all attempts.
 * - It never handles a message again while an earlier attempt is still running, for example with a slow database.
 * - It gives back a message that arrives while the service stops. The original ignores it, and NATS then sends nothing in
 *   that channel for 30 seconds, also not to the service after a restart.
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

    // The original also adds the stack and data of the error. Some data can't be converted, and large headers can make
    // the message too big for NATS. NATS also refuses line breaks, which many database errors have.
    this.transformErrorToHeaders = (error) => ({
      "x-error-message": getReason(error)
        .replace(/[\r\n]+/g, " ")
        .slice(0, MAX_REASON_LENGTH),
    });
  }

  override createConsumerHandler(channel: Channel): MessageHandler {
    const handle = super.createConsumerHandler(channel);
    return async (error, message) => {
      if (message && (channel as { unsubscribing?: boolean }).unsubscribing) return message.nak(STOPPING_RETRY_DELAY);
      if (message) {
        const reject = message.nak.bind(message);
        // The original calls this without a delay
        message.nak = (delay = this.retryDelays[message.info.deliveryCount - 1]) => reject(delay);
      }
      // Without this, NATS sends the message again after 30 seconds, while the first attempt is still running
      const keepWaiting = setInterval(() => message?.working(), WORKING_INTERVAL);
      try {
        await handle(error, message);
      } finally {
        clearInterval(keepWaiting);
      }
    };
  }

  override async moveToDeadLetter(channel: Channel, message: JsMsg, errorHeaders: Record<string, string> | null) {
    const headers = { "x-original-channel": channel.name!, "x-original-group": channel.group!, ...errorHeaders };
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
