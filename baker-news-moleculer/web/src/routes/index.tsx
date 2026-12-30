import { createFileRoute, getRouteApi, Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";

import { createLiveUpdates } from "#web/components/live-updates.ts";
import { PostItem } from "#web/components/post-item.tsx";
import { loadOrKeep } from "#web/components/user-changes.ts";
import { validatePageSearch } from "#web/page-search.ts";
import { listPosts } from "#web/server/functions.ts";

const root = getRouteApi("__root__");

export const Route = createFileRoute("/")({
  validateSearch: validatePageSearch,
  loaderDeps: ({ search: { page } }) => ({ page }),
  loader: (context) => loadOrKeep(context, () => listPosts({ data: context.deps })),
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
              <PostItem post={post} liveScore={liveScores[post.id]} userId={rootData().user?.id} />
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
