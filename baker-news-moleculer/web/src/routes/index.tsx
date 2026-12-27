import { createFileRoute, getRouteApi, Link } from "@tanstack/solid-router";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { Post } from "../../../services/actions.ts";
import { createLiveUpdates } from "../components/live-updates.ts";
import { PostItem } from "../components/post-item.tsx";
import { listNewPosts, listPosts } from "../server/functions.ts";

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

  // Posts created since the list was loaded. They go above the list, because they start with 0 points: in the list,
  // they could be on a later page. Loading the list again empties this, and each post is then in its normal place.
  const [loadedPosts, setLoadedPosts] = createSignal<Post[]>(() => (data(), []));
  const newPosts = createMemo(() => {
    const listed = new Set(data().posts.map((post) => post.id));
    return loadedPosts().filter((post) => !listed.has(post.id));
  });
  const [loading, setLoading] = createSignal(false);
  const allPosts = createMemo(() => [...newPosts(), ...data().posts]);
  const live = createLiveUpdates(allPosts);
  const hasUnseenPosts = () => data().page === 1 && live.latestId() > (loadedPosts()[0]?.id ?? data().latestId);

  async function showNewPosts() {
    const list = data();
    setLoading(true);
    try {
      const posts = await listNewPosts({ data: { afterId: list.latestId } });
      if (data() !== list) return; // the list was loaded again in the meantime
      setLoadedPosts(posts);
      window.scrollTo({ top: 0 });
    } finally {
      setLoading(false);
    }
  }

  const items = (posts: Post[]) => (
    <ol>
      <For each={posts}>
        {(post) => <PostItem post={post} liveScore={live.scores[post.id]} signedIn={rootData().user !== null} />}
      </For>
    </ol>
  );

  return (
    <div class="py-1">
      {/* Floats over the header, so that the posts don't move when it appears */}
      <div role="status" class="fixed top-1 left-1/2 z-10 -translate-x-1/2 lg:top-3">
        <Show when={hasUnseenPosts()}>
          <button
            type="button"
            disabled={loading()}
            onClick={showNewPosts}
            class="rounded-full bg-orange-200 px-3 text-sm leading-6 whitespace-nowrap text-black shadow enabled:hover:bg-orange-100"
          >
            Show new posts
          </button>
        </Show>
      </div>
      <Show when={newPosts().length > 0}>
        <section aria-labelledby="new-posts" class="mb-2 border-b border-orange-200 pb-1">
          <h2 id="new-posts" class="mx-9 text-sm font-bold text-orange-800">
            New posts
          </h2>
          {items(newPosts())}
        </section>
      </Show>
      {items(data().posts)}
      <Show when={allPosts().length === 0}>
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
