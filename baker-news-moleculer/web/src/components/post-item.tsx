import { useNavigate } from "@tanstack/solid-router";
import { createMemo, createSignal, Show } from "solid-js";

import type { Post, PostScore, Vote } from "../../../services/actions.ts";
import { vote } from "../server/functions.ts";
import { newestScore } from "./live-updates.ts";
import { timeAgo } from "./time-ago.ts";

function VoteButton(props: { icon: string; label: string; active: boolean; pending: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={props.label}
      aria-pressed={props.active ? "true" : "false"}
      disabled={props.pending}
      onClick={() => props.onClick()}
      class={[
        "my-px inline-flex h-5 w-5 items-center justify-center text-lg leading-none disabled:opacity-50",
        // Hover shows a color halfway between the two states
        "enabled:hover:bg-orange-100 enabled:hover:text-orange-400",
        props.active ? "bg-orange-200 text-orange-600" : "bg-gray-200 text-gray-400",
      ]}
    >
      {props.icon}
    </button>
  );
}

export function PostItem(props: { post: Post; liveScore?: PostScore; signedIn: boolean }) {
  const navigate = useNavigate();
  // Voting changes these in place, without loading the list again, so that the posts don't move
  const [result, setResult] = createSignal<PostScore & { vote: Vote }>(() => props.post);
  const newest = createMemo(() => newestScore(result(), props.liveScore));
  const [pending, setPending] = createSignal(false);

  const site = () => (URL.canParse(props.post.url) ? new URL(props.post.url) : null);

  /** Votes, or removes the vote if it is already there. */
  async function toggleVote(value: Vote) {
    if (!props.signedIn) return navigate({ to: "/sign-in" });
    setPending(true);
    try {
      setResult(await vote({ data: { id: props.post.id, vote: result().vote === value ? "none" : value } }));
    } finally {
      setPending(false);
    }
  }

  return (
    <li class="my-1 flex">
      <div class="mx-2 flex flex-col">
        <VoteButton
          icon="▲"
          label="Vote up"
          active={result().vote === "up"}
          pending={pending()}
          onClick={() => toggleVote("up")}
        />
        <VoteButton
          icon="▼"
          label="Vote down"
          active={result().vote === "down"}
          pending={pending()}
          onClick={() => toggleVote("down")}
        />
      </div>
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
        <div class="text-xs text-gray-500">
          {newest().score} points by {props.post.author.username ?? "unknown user"} {timeAgo(props.post.createdAt)}
        </div>
      </div>
    </li>
  );
}
