import { useNavigate } from "@tanstack/solid-router";
import { createSignal, flush, Show } from "solid-js";

import type { Comment, CommentScore, Vote } from "../../../services/actions.ts";
import { voteOnComment } from "../server/functions.ts";
import { CommentForm } from "./comment-form.tsx";
import { timeAgo } from "./time-ago.ts";
import { VoteButtons } from "./vote-buttons.tsx";

/** Deeper replies get no more space on their left, so that there is room for the text. */
const MAX_INDENT = 8;

export function CommentItem(props: {
  comment: Comment;
  signedIn: boolean;
  /** Saves a reply, and returns an error message if it can't. */
  onReply: (content: string) => Promise<string | undefined>;
}) {
  const navigate = useNavigate();
  // Signing out also resets these, because the vote is not yours any more
  const [result, setResult] = createSignal<CommentScore & { vote: Vote }>(() => (props.signedIn, props.comment));
  const [voteError, setVoteError] = createSignal(() => (props.signedIn, props.comment, ""));
  // A closed form stays on the page, hidden, so that it keeps its text
  const [form, setForm] = createSignal<"never opened" | "open" | "closed">("never opened");
  let textarea: HTMLTextAreaElement | undefined;
  let replyButton: HTMLButtonElement | undefined;

  function toggleForm() {
    if (!props.signedIn) return navigate({ to: "/sign-in" });
    setForm((form) => (form === "open" ? "closed" : "open"));
    flush();
    if (form() === "open") textarea?.focus();
  }

  async function handleReply(content: string) {
    const error = await props.onReply(content);
    if (error) return error;
    const { activeElement } = document;
    const hadFocus = activeElement === document.body || textarea?.form?.contains(activeElement);
    setForm("closed");
    flush();
    // The form that had the focus is gone. If you already write somewhere else, the focus stays there.
    if (hadFocus) replyButton?.focus();
  }

  return (
    <li
      style={{ "--indent": String(Math.min(props.comment.depth, MAX_INDENT)) }}
      class="pl-[calc(var(--indent)*1rem)] sm:pl-[calc(var(--indent)*2rem)]"
    >
      <article class="my-1 flex">
        <VoteButtons
          vote={result().vote}
          signedIn={props.signedIn}
          onVote={async (vote) => {
            const result = await voteOnComment({ data: { id: props.comment.id, vote } });
            if ("error" in result) return result.error;
            setResult(result);
          }}
          onError={setVoteError}
        />
        <div class="mr-2 min-w-0 text-black">
          <div class="text-xs text-gray-500">
            {result().score} points by {props.comment.author.username ?? "unknown user"}{" "}
            {timeAgo(props.comment.createdAt)}
            <span aria-hidden="true" class="mx-1">
              |
            </span>
            <button
              type="button"
              ref={(element) => (replyButton = element)}
              aria-expanded={form() === "open" ? "true" : "false"}
              onClick={toggleForm}
              class="hover:underline"
            >
              reply
            </button>
          </div>
          <Show when={voteError()}>
            <p role="alert" class="text-xs text-red-700">
              {voteError()}
            </p>
          </Show>
          <p class="text-sm break-words whitespace-pre-wrap">{props.comment.content}</p>
        </div>
      </article>
      <Show when={props.signedIn && form() !== "never opened"}>
        <div hidden={form() === "closed"}>
          <CommentForm
            label="Your reply"
            submitLabel="Reply"
            onSubmit={handleReply}
            ref={(element) => (textarea = element)}
          />
        </div>
      </Show>
    </li>
  );
}
