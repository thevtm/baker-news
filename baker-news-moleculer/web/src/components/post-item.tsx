import { Link } from "@tanstack/solid-router";
import { createMemo, createSignal, Show } from "solid-js";

import type { Post, PostScore } from "#services/posts/index.ts";
import type { Vote } from "#services/vote.ts";
import { vote } from "#web/server/functions.ts";

import { newestScore } from "./live-updates.ts";
import { timeAgo } from "./time-ago.ts";
import { userChanges } from "./user-changes.ts";
import { VoteButtons } from "./vote-buttons.tsx";

/** A post in a list, or above its comments. */
export function PostItem(props: {
  post: Post;
  liveScore?: PostScore;
  /** How many comments were added on this page since the post was loaded. */
  addedComments?: number;
  /** The signed-in user. */
  userId: number | undefined;
}) {
  // Voting changes these in place, without loading the list again, so that the posts don't move. Another user has other
  // votes, so a change of user resets them.
  const [result, setResult] = createSignal<PostScore & { vote: Vote }>(() => (props.userId, props.post));
  const newest = createMemo(() => newestScore(result(), props.liveScore));

  const [voteError, setVoteError] = createSignal(() => (props.userId, props.post, userChanges(), ""));

  const site = () => (URL.canParse(props.post.url) ? new URL(props.post.url) : null);

  return (
    <div class="my-1 flex">
      <VoteButtons
        vote={result().vote}
        signedIn={props.userId !== undefined}
        onVote={async (value) => {
          const { userId } = props;
          const result = await vote({ data: { id: props.post.id, vote: value } });
          if (props.userId !== userId) return; // the vote of someone who has signed out
          if ("error" in result) return result.error;
          setResult(result);
        }}
        onError={setVoteError}
      />
      <div class="flex min-w-0 flex-col text-black">
        <div class="break-words">
          <a href={props.post.url}>{props.post.title}</a>
          <Show when={site()}>
            {(url) => (
              <a href={url().origin} class="pl-1 text-xs text-gray-500 hover:underline">
                ({url().host})
              </a>
            )}
          </Show>
        </div>
        <div class="text-xs break-words text-gray-500">
          {newest().score} points by {props.post.author.username ?? "unknown user"} {timeAgo(props.post.createdAt)}
          <span aria-hidden="true" class="mx-1">
            |
          </span>
          <Link to="/post/$id" params={{ id: String(props.post.id) }} class="hover:underline">
            {props.post.commentCount + (props.addedComments ?? 0)} comments
          </Link>
        </div>
        <Show when={voteError()}>
          <p role="alert" class="text-xs text-red-700">
            {voteError()}
          </p>
        </Show>
      </div>
    </div>
  );
}
