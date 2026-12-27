import { createFileRoute, getRouteApi, Link, notFound } from "@tanstack/solid-router";
import { createSignal, For, Show } from "solid-js";

import type { Comment } from "../../../services/actions.ts";
import { CommentForm } from "../components/comment-form.tsx";
import { CommentItem } from "../components/comment-item.tsx";
import { createLiveUpdates } from "../components/live-updates.ts";
import { PostItem } from "../components/post-item.tsx";
import { validatePageSearch } from "../page-search.ts";
import { createComment, getPostWithComments } from "../server/functions.ts";

const root = getRouteApi("__root__");

export const Route = createFileRoute("/post/$id")({
  validateSearch: validatePageSearch,
  loaderDeps: ({ search: { page } }) => ({ page }),
  loader: async ({ params, deps }) => {
    const data = await getPostWithComments({ data: { postId: Number(params.id), page: deps.page } });
    if (!data) throw notFound();
    return data;
  },
  component: PostPage,
});

function PostPage() {
  const data = Route.useLoaderData();
  const rootData = root.useLoaderData();
  const signedIn = () => rootData().user !== null;
  // Starts with the loaded comments. Your new ones are added here, without loading the list again, so that the others
  // don't move and forms keep their text.
  const [comments, setComments] = createSignal<Comment[]>(() => data().comments);
  const live = createLiveUpdates(() => [data().post]);

  /** Saves a comment, or a reply to `parent`, and shows it. Returns an error message if the text is not allowed. */
  async function addComment(content: string, parent?: Comment) {
    const loaded = data();
    const { user } = rootData();
    const postId = loaded.post.id;
    const result = await createComment({ data: { postId, parentId: parent?.id, content } });
    if ("error" in result) return result.error;
    if (data() !== loaded) return; // the page was loaded again in the meantime

    const comment: Comment = {
      id: result.id,
      parentId: parent?.id ?? null,
      depth: parent ? parent.depth + 1 : 0,
      content: content.trim(), // as the service saves it
      score: 0,
      createdAt: new Date().toISOString(),
      author: user!,
      vote: "none",
    };
    // First among the comments with the same parent. After a reload, it is in its normal place.
    setComments((comments) => comments.toSpliced(parent ? comments.indexOf(parent) + 1 : 0, 0, comment));
  }

  return (
    <div class="py-1">
      <PostItem
        post={data().post}
        liveScore={live.scores[data().post.id]}
        addedComments={comments().length - data().comments.length}
        signedIn={signedIn()}
      />
      {/* The next pages can start in the middle of a thread, so a new comment above it would look like its parent */}
      <Show when={data().page === 1}>
        <Show
          when={signedIn()}
          fallback={
            <p class="mx-9 my-4">
              <Link to="/sign-in" class="text-black underline">
                Sign in
              </Link>{" "}
              to comment.
            </p>
          }
        >
          <CommentForm label="Your comment" submitLabel="Add Comment" onSubmit={(content) => addComment(content)} />
        </Show>
      </Show>
      <ol aria-label="Comments" class="my-2">
        <For each={comments()}>
          {(comment) => (
            <CommentItem comment={comment} signedIn={signedIn()} onReply={(content) => addComment(content, comment)} />
          )}
        </For>
      </ol>
      <Show when={data().hasMore}>
        <Link
          to="/post/$id"
          params={{ id: String(data().post.id) }}
          search={{ page: data().page + 1 }}
          class="mx-9 my-2 inline-block text-black"
        >
          More
        </Link>
      </Show>
    </div>
  );
}
