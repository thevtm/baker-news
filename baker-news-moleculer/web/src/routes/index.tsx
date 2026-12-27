import { createFileRoute, getRouteApi, Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";

import { createLiveScores } from "../components/live-scores.ts";
import { PostItem } from "../components/post-item.tsx";
import { listPosts } from "../server/functions.ts";

const root = getRouteApi("__root__");

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { page?: number } => {
    const page = Number(search.page);
    // Leaving out an invalid page isn't enough: the router then keeps the value from the address
    return { page: Number.isInteger(page) && page > 1 && page <= 1_000_000 ? page : undefined };
  },
  loaderDeps: ({ search: { page } }) => ({ page }),
  loader: ({ deps }) => listPosts({ data: deps }),
  component: PostsPage,
});

function PostsPage() {
  const data = Route.useLoaderData();
  const rootData = root.useLoaderData();
  const liveScores = createLiveScores(() => data().posts);

  return (
    <div class="py-1">
      <ol>
        <For each={data().posts}>
          {(post) => <PostItem post={post} liveScore={liveScores[post.id]} signedIn={rootData().user !== null} />}
        </For>
      </ol>
      <Show when={data().posts.length === 0}>
        <p class="p-16 text-center">No posts here.</p>
      </Show>
      <Show when={data().hasMore}>
        <Link to="/" search={{ page: data().page + 1 }} class="mx-9 my-2 inline-block text-black">
          More
        </Link>
      </Show>
    </div>
  );
}
