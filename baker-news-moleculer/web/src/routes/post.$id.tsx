import { createFileRoute, getRouteApi, Link, notFound, useRouter } from "@tanstack/solid-router";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { Comment } from "#services/comments/index.ts";
import { CommentForm, hasText } from "#web/components/comment-form.tsx";
import { CommentItem } from "#web/components/comment-item.tsx";
import { createLiveUpdates } from "#web/components/live-updates.ts";
import { PostItem } from "#web/components/post-item.tsx";
import { loadOrKeep, refreshPage } from "#web/components/user-changes.ts";
import { validatePageSearch } from "#web/page-search.ts";
import { createComment, getPostWithComments } from "#web/server/functions.ts";

const root = getRouteApi("__root__");

export const Route = createFileRoute("/post/$id")({
  validateSearch: validatePageSearch,
  loaderDeps: ({ search: { page } }) => ({ page }),
  // Another post gets forms of its own, or it would show the text that you wrote for this one
  remountDeps: ({ params }) => params,
  loader: async (context) => {
    const { params, deps } = context;
    const data = await loadOrKeep(context, () =>
      getPostWithComments({ data: { postId: Number(params.id), page: deps.page } }),
    );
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
  const router = useRouter();
  const userId = () => rootData().user?.id;
  const signedIn = () => userId() !== undefined;
  let textarea: HTMLTextAreaElement | undefined;
  // Signing out removes the form, unless it has text, which would be lost
  const canComment = createMemo(() => signedIn() || hasText(textarea));
  const view = createMemo(() => `${data().post.id} ${data().page}`);
  // Your new comments, oldest first. They are shown without loading the list again, so that the others don't move. The
  // router can also load the list by itself, and that list can be from just before a new comment. So they stay here.
  const [added, setAdded] = createSignal<Comment[]>(() => (view(), []));
  const replies = new Map<number, HTMLTextAreaElement>();
  const list = createMemo<{ view: string; comments: Comment[]; addedCount: number }>((previous) => {
    // A comment can move to the next page. If you are writing a reply to it, it stays at the end, so that you keep the
    // text.
    const ids = new Set([...data().comments, ...added()].map(({ id }) => id));
    const shown = previous?.view === view() ? previous.comments : [];
    const loaded = [...data().comments, ...shown.filter(({ id }) => !ids.has(id) && hasText(replies.get(id)))];
    const comments = withAdded(loaded, added());
    return { view: view(), comments, addedCount: comments.length - loaded.length };
  });
  const liveScores = createLiveUpdates(() => [data().post]);

  /** Saves a comment, or a reply to `parent`, and shows it. Returns an error message if the service refuses it. */
  async function addComment(content: string, parent?: Comment) {
    const submittedFrom = view();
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
      author: result.author,
      vote: "none",
    };
    setAdded((added) => [...added, comment]);
    // Someone signed in or out in another tab, and this page doesn't show it yet
    if (result.author.id !== userId()) void refreshPage(router);
  }

  return (
    <div class="py-1">
      <PostItem
        post={data().post}
        liveScore={liveScores[data().post.id]}
        addedComments={list().addedCount}
        userId={userId()}
      />
      {/* The next pages can start in the middle of a thread, so a new comment above it would look like its parent */}
      <Show when={data().page === 1}>
        <Show
          when={canComment()}
          fallback={
            <p class="mx-9 my-4">
              <Link to="/sign-in" class="text-black underline">
                Sign in
              </Link>{" "}
              to comment.
            </p>
          }
        >
          <CommentForm
            label="Your comment"
            submitLabel="Add Comment"
            signedIn={signedIn()}
            onSubmit={(content) => addComment(content)}
            ref={(element) => (textarea = element)}
          />
        </Show>
      </Show>
      <ol aria-label="Comments" class="my-2">
        <For each={list().comments} keyed={(comment) => comment.id}>
          {(comment) => (
            <CommentItem
              comment={comment()}
              userId={userId()}
              onReply={(content) => addComment(content, comment())}
              ref={(textarea) => replies.set(comment().id, textarea)}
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
