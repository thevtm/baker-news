import { useNavigate } from "@tanstack/solid-router";
import { createMemo, createSignal, flush, Show } from "solid-js";

import type { Comment, CommentScore } from "#services/comments/index.ts";
import type { Vote } from "#services/vote.ts";
import { voteOnComment } from "#web/server/functions.ts";

import { CommentForm, hasText } from "./comment-form.tsx";
import { timeAgo } from "./time-ago.ts";
import { userChanges } from "./user-changes.ts";
import { VoteButtons } from "./vote-buttons.tsx";

/** Deeper replies get no more space on their left, so that there is room for the text. */
const MAX_INDENT = 8;

export function CommentItem(props: {
  comment: Comment;
  /** The signed-in user. */
  userId: number | undefined;
  /** Saves a reply, and returns an error message if it can't. */
  onReply: (content: string) => Promise<string | undefined>;
  /** Gets the field for the reply when it opens. */
  ref: (textarea: HTMLTextAreaElement) => void;
}) {
  const navigate = useNavigate();
  const signedIn = () => props.userId !== undefined;
  // Another user has other votes, so signing in or out also resets these
  const [result, setResult] = createSignal<CommentScore & { vote: Vote }>(() => (props.userId, props.comment));
  const [voteError, setVoteError] = createSignal(() => (props.userId, props.comment, userChanges(), ""));
  // A closed form stays on the page, hidden, so that it keeps its text
  const [form, setForm] = createSignal<"never opened" | "open" | "closed">("never opened");
  let textarea: HTMLTextAreaElement | undefined;
  let replyButton: HTMLButtonElement | undefined;
  // Signing out removes the form, unless it has text, which would be lost
  const canReply = createMemo(() => signedIn() || hasText(textarea));
  const isOpen = () => canReply() && form() === "open";

  function toggleForm() {
    if (!canReply()) return navigate({ to: "/sign-in" });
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
          signedIn={signedIn()}
          onVote={async (vote) => {
            const { userId } = props;
            const result = await voteOnComment({ data: { id: props.comment.id, vote } });
            if (props.userId !== userId) return; // the vote of someone who has signed out
            if ("error" in result) return result.error;
            setResult(result);
          }}
          onError={setVoteError}
        />
        <div class="mr-2 min-w-0 text-black">
          <div class="text-xs break-words text-gray-500">
            {result().score} points by {props.comment.author.username ?? "unknown user"}{" "}
            {timeAgo(props.comment.createdAt)}
            <span aria-hidden="true" class="mx-1">
              |
            </span>
            <button
              type="button"
              ref={(element) => (replyButton = element)}
              aria-expanded={isOpen() ? "true" : "false"}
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
      <Show when={canReply() && form() !== "never opened"}>
        <div hidden={form() === "closed"}>
          <CommentForm
            label="Your reply"
            submitLabel="Reply"
            signedIn={signedIn()}
            onSubmit={handleReply}
            ref={(element) => {
              textarea = element;
              props.ref(element);
            }}
          />
        </div>
      </Show>
    </li>
  );
}
