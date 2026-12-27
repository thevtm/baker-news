import type { Events } from "../../../services/actions.ts";
import { callService, onEvent } from "./broker.server.ts";

/**
 * Streams updates as Server-Sent Events: first the current scores of the posts and the ID of the newest post, then each
 * change. The browser gets them under the same names as the events between services.
 */
export function streamUpdates(ids: number[]) {
  const encoder = new TextEncoder();
  let stop: () => void;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send<Name extends keyof Events>(name: Name, data: Events[Name]) {
        controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
      }
      // A comment, which starts the response. If it failed before that, browsers would retry several times at once.
      controller.enqueue(encoder.encode(": connected\n\n"));
      // Listens before it reads the current state, so that no change is missed in between
      const stopScores = onEvent("posts.scoreChanged", (score) => {
        if (ids.includes(score.id)) send("posts.scoreChanged", score);
      });
      const stopPosts = onEvent("posts.created", (post) => send("posts.created", post));
      stop = () => {
        stopScores();
        stopPosts();
      };
      try {
        const [scores, latestId] = await Promise.all([
          ids.length > 0 ? callService("posts.getScores", { ids }) : [],
          callService("posts.getLatestId", {}),
        ]);
        for (const score of scores) send("posts.scoreChanged", score);
        send("posts.created", { id: latestId });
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
