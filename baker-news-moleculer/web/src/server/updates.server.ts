import type { PostScore } from "../../../services/actions.ts";
import { callService, onEvent } from "./broker.server.ts";

/**
 * Streams the scores of posts as Server-Sent Events: first the current scores, then each change. The browser gets them
 * under the same name as the event between services.
 */
export function streamUpdates(ids: number[]) {
  const encoder = new TextEncoder();
  let stop: () => void;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (score: PostScore) =>
        controller.enqueue(encoder.encode(`event: posts.scoreChanged\ndata: ${JSON.stringify(score)}\n\n`));
      // A comment, which starts the response. If it failed before that, browsers would retry several times at once.
      controller.enqueue(encoder.encode(": connected\n\n"));
      // Listens before it reads the current scores, so that no change is missed in between
      stop = onEvent("posts.scoreChanged", (score) => {
        if (ids.includes(score.id)) send(score);
      });
      try {
        for (const score of await callService("posts.getScores", { ids })) send(score);
      } catch (error) {
        // Ends the response. The browser then connects again after a few seconds.
        stop();
        controller.error(error);
      }
    },
    cancel: () => stop(),
  });

  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
}
