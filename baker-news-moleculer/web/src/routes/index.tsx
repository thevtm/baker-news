import { createFileRoute, getRouteApi, Link } from "@tanstack/solid-router";
import { createMemo, createSignal, flush, For, Show } from "solid-js";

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

/** The posts service returns live scores for this many posts above the list. */
const MAX_NEW_POSTS = 30;

function PostsPage() {
  const data = Route.useLoaderData();
  const rootData = root.useLoaderData();

  // Posts created since the list was loaded. They go above the list, because they start with 0 points: in the list,
  // they could be on a later page. Loading the list again empties this, and each post is then in its normal place.
  const [newPosts, setNewPosts] = createSignal<Post[]>(() => (data(), []));
  const newestShownId = () => newPosts()[0]?.id ?? data().latestId;
  const [loading, setLoading] = createSignal(false);
  const allPosts = createMemo(() => [...newPosts(), ...data().posts]);
  const live = createLiveUpdates(allPosts);
  const hasUnseenPosts = () => data().page === 1 && live.latestId() > newestShownId();
  let heading: HTMLHeadingElement | undefined;

  async function showNewPosts() {
    const list = data();
    setLoading(true);
    try {
      const posts = await listNewPosts({ data: { afterId: newestShownId() } });
      if (data() !== list) return; // the list was loaded again in the meantime
      // Keeps the posts that are already there, because the page may be waiting for the result of a vote on one
      setNewPosts((shown) => [...posts, ...shown].slice(0, MAX_NEW_POSTS));
      flush();
      // The button that had the focus is gone. This also makes screen readers announce the new posts.
      heading?.focus();
      window.scrollTo({ top: 0 });
    } finally {
      setLoading(false);
    }
  }

  // Takes a function, so that a change adds or removes single posts instead of drawing the whole list again
  const items = (posts: () => Post[]) => (
    <ol>
      <For each={posts()}>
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
          <h2
            id="new-posts"
            ref={(element) => (heading = element)}
            tabindex="-1"
            class="mx-9 text-sm font-bold text-orange-800"
          >
            New posts
          </h2>
          {items(newPosts)}
        </section>
      </Show>
      {items(() => data().posts)}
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
