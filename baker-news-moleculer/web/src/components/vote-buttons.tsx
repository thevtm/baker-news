import { useNavigate } from "@tanstack/solid-router";
import { createSignal } from "solid-js";

import type { Vote } from "../../../services/actions.ts";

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

/** The buttons to vote on a post or a comment. `onVote` saves the vote. */
export function VoteButtons(props: { vote: Vote; signedIn: boolean; onVote: (vote: Vote) => Promise<unknown> }) {
  const navigate = useNavigate();
  const [pending, setPending] = createSignal(false);

  /** Votes, or removes the vote if it is already there. */
  async function toggleVote(value: Vote) {
    if (!props.signedIn) return navigate({ to: "/sign-in" });
    setPending(true);
    try {
      await props.onVote(props.vote === value ? "none" : value);
    } finally {
      setPending(false);
    }
  }

  return (
    <div class="mx-2 flex flex-col">
      <VoteButton
        icon="▲"
        label="Vote up"
        active={props.vote === "up"}
        pending={pending()}
        onClick={() => toggleVote("up")}
      />
      <VoteButton
        icon="▼"
        label="Vote down"
        active={props.vote === "down"}
        pending={pending()}
        onClick={() => toggleVote("down")}
      />
    </div>
  );
}
