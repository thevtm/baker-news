import { createFileRoute, getRouteApi, Link, notFound } from "@tanstack/solid-router";
import { createMemo, createSignal, For, Show } from "solid-js";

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

/** Puts each new comment first among those with the same parent, unless the loaded list has it already. */
function withAdded(loaded: Comment[], added: Comment[]) {
  const comments = [...loaded];
  const ids = new Set(loaded.map(({ id }) => id));
  for (const comment of added) {
    if (ids.has(comment.id)) continue;
    // Without its parent in the list, this is -1, so it goes to the top
    comments.splice(comments.findIndex(({ id }) => id === comment.parentId) + 1, 0, comment);
  }
  return comments;
}

function PostPage() {
  const data = Route.useLoaderData();
  const rootData = root.useLoaderData();
  const signedIn = () => rootData().user !== null;
  const view = createMemo(() => `${data().post.id} ${data().page} ${rootData().user?.id}`);
  // Your new comments, oldest first. They are shown without loading the list again, so that the others don't move. The
  // router can also load the list by itself, and that list can be from just before a new comment. So they stay here.
  const [added, setAdded] = createSignal<Comment[]>(() => (view(), []));
  const comments = createMemo(() => withAdded(data().comments, added()));
  const liveScores = createLiveUpdates(() => [data().post]);

  /** Saves a comment, or a reply to `parent`, and shows it. Returns an error message if the text is not allowed. */
  async function addComment(content: string, parent?: Comment) {
    const submittedFrom = view();
    const { user } = rootData();
    const postId = data().post.id;
    const result = await createComment({ data: { postId, parentId: parent?.id, content } });
    if ("error" in result) return result.error;
    if (view() !== submittedFrom) return; // the comment belongs to another page than the one shown now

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
    setAdded((added) => [...added, comment]);
  }

  return (
    <div class="py-1">
      <PostItem
        post={data().post}
        liveScore={liveScores[data().post.id]}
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
        <For each={comments()} keyed={(comment) => comment.id}>
          {(comment) => (
            <CommentItem
              comment={comment()}
              signedIn={signedIn()}
              onReply={(content) => addComment(content, comment())}
            />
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
