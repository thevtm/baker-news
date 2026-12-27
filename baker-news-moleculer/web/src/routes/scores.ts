import { createFileRoute } from "@tanstack/solid-router";

import { streamScores } from "../server/scores.server.ts";

/** Live scores for the browser, such as `/scores?ids=1,2`. */
export const Route = createFileRoute("/scores")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const ids = new URL(request.url).searchParams.get("ids") ?? "";
        return streamScores(ids.split(",").map(Number)); // the service checks them
      },
    },
  },
});
