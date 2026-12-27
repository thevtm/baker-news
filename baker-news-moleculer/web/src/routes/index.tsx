import { createFileRoute, getRouteApi, Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";

import { createLiveUpdates } from "../components/live-updates.ts";
import { PostItem } from "../components/post-item.tsx";
import { validatePageSearch } from "../page-search.ts";
import { listPosts } from "../server/functions.ts";

const root = getRouteApi("__root__");

export const Route = createFileRoute("/")({
  validateSearch: validatePageSearch,
  loaderDeps: ({ search: { page } }) => ({ page }),
  loader: ({ deps }) => listPosts({ data: deps }),
  component: PostsPage,
});

function PostsPage() {
  const data = Route.useLoaderData();
  const rootData = root.useLoaderData();

  const liveScores = createLiveUpdates(() => data().posts);

  return (
    <div class="py-1">
      <ol>
        <For each={data().posts}>
          {(post) => (
            <li>
              <PostItem post={post} liveScore={liveScores[post.id]} signedIn={rootData().user !== null} />
            </li>
          )}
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
