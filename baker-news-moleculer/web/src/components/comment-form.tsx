import { createSignal } from "solid-js";

import { signedOutMessages } from "#web/signed-out-messages.ts";

import { userChanges } from "./user-changes.ts";

/** Whether the textarea is on the page and has text that would be lost without it. */
export const hasText = (textarea: HTMLTextAreaElement | undefined) => Boolean(textarea?.isConnected && textarea.value);

/** A form to write a comment or a reply. `onSubmit` saves the text, and returns an error message if it can't. */
export function CommentForm(props: {
  label: string;
  submitLabel: string;
  signedIn: boolean;
  onSubmit: (content: string) => Promise<string | undefined>;
  ref?: (textarea: HTMLTextAreaElement) => void;
}) {
  const [error, setError] = createSignal(() => (userChanges(), ""));
  const [pending, setPending] = createSignal(false);

  async function handleSubmit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    if (pending()) return;
    const form = event.currentTarget;
    setPending(true);
    setError("");
    try {
      const error = await props.onSubmit(new FormData(form).get("content") as string);
      if (error) setError(error);
      else form.reset();
    } catch {
      setError("Something went wrong. Please try again."); // the text stays in the form
    } finally {
      setPending(false);
    }
  }

  return (
    // POST keeps the text out of the address if the form is sent before the page has loaded its scripts
    <form method="post" onSubmit={handleSubmit} class="mx-9 mt-2 mb-6">
      <textarea
        ref={(element) => props.ref?.(element)}
        name="content"
        aria-label={props.label}
        rows="8"
        required
        // Not disabled, because that would take the focus away
        readonly={pending()}
        class="my-2 block w-full bg-white p-1 text-black"
      />
      <button type="submit" disabled={pending()} class="bg-gray-300 px-2 py-1 disabled:opacity-50">
        {props.submitLabel}
      </button>
      <span role="alert" class="ml-2 text-red-700">
        {props.signedIn ? error() : signedOutMessages.comment}
      </span>
    </form>
  );
}
