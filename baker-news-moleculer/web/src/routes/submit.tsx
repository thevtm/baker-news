import { createFileRoute, getRouteApi, Link, useRouter } from "@tanstack/solid-router";
import { createMemo, createSignal, Show } from "solid-js";

import { userChanges } from "#web/components/user-changes.ts";
import { submitPost } from "#web/server/functions.ts";
import { signedOutMessages } from "#web/signed-out-messages.ts";

const root = getRouteApi("__root__");

export const Route = createFileRoute("/submit")({ component: SubmitPage });

function SubmitPage() {
  const rootData = root.useLoaderData();
  const signedIn = () => rootData().user !== null;
  let form: HTMLFormElement | undefined;
  // Signing out removes the form, unless it has text, which would be lost
  const canSubmit = createMemo(
    () => signedIn() || (form?.isConnected && [...new FormData(form).values()].some(Boolean)),
  );

  return (
    <Show
      when={canSubmit()}
      fallback={
        <p class="p-16 text-center">
          <Link to="/sign-in" class="text-black underline">
            Sign in
          </Link>{" "}
          to submit a post.
        </p>
      }
    >
      <SubmitForm signedIn={signedIn()} ref={(element) => (form = element)} />
    </Show>
  );
}

function SubmitForm(props: { signedIn: boolean; ref: (form: HTMLFormElement) => void }) {
  const router = useRouter();
  const [error, setError] = createSignal(() => (userChanges(), ""));
  const [pending, setPending] = createSignal(false);

  async function handleSubmit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    setPending(true);
    try {
      const result = await submitPost({ data: { title: form.get("title") as string, url: form.get("url") as string } });
      if ("error" in result) return setError(result.error);
      // Going back to the list would show the saved copy of the router for a moment, which doesn't know the new post
      const isList = (match: { routeId: string }) => match.routeId === "/";
      router.clearCache({ filter: isList });
      // Someone who has gone to another page in the meantime stays there. If that is the list, it loads again.
      if (router.latestLocation.pathname !== "/submit") return await router.invalidate({ filter: isList });
      await router.navigate({ to: "/post/$id", params: { id: String(result.id) } });
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    // POST keeps the post out of the address if the form is sent before the page has loaded its scripts
    <form
      ref={(element) => props.ref(element)}
      method="post"
      onSubmit={handleSubmit}
      class="mx-auto flex max-w-lg flex-col items-center gap-2 px-4 py-16"
    >
      <h1 class="text-base">Submit a post</h1>
      <p role="alert" class="min-h-6 text-center text-red-700">
        {props.signedIn ? error() : signedOutMessages.post}
      </p>
      {/* No maxlength, because it would cut off a long pasted link without a message */}
      <input class="w-full bg-gray-100 p-1" name="title" aria-label="Title" placeholder="Title" required />
      <input
        class="w-full bg-gray-100 p-1"
        type="url"
        name="url"
        aria-label="Link"
        placeholder="Link, such as https://example.com"
        required
      />
      <button type="submit" disabled={pending()} class="bg-gray-300 px-2 py-1 disabled:opacity-50">
        Submit
      </button>
    </form>
  );
}
