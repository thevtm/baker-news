import { createFileRoute } from "@tanstack/solid-router";

import { streamUpdates } from "../server/updates.server.ts";

/** Live updates for the browser: new posts, and the scores of the posts in the address, such as `/updates?ids=1,2`. */
export const Route = createFileRoute("/updates")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const ids = new URL(request.url).searchParams.get("ids");
        return streamUpdates(ids ? ids.split(",").map(Number) : []); // the service checks them
      },
    },
  },
});
