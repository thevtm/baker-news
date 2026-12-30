import { createFileRoute, useNavigate, useRouter } from "@tanstack/solid-router";
import { createSignal } from "solid-js";

import { announceUserChange } from "#web/components/user-changes.ts";
import { signIn } from "#web/server/functions.ts";

export const Route = createFileRoute("/sign-in")({ component: SignInPage });

function SignInPage() {
  const router = useRouter();
  const navigate = useNavigate();
  const [error, setError] = createSignal("");

  async function handleSubmit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    const username = new FormData(event.currentTarget).get("username") as string;
    try {
      const result = await signIn({ data: { username } });
      if (result.error) return setError(result.error);
    } catch {
      return setError("Something went wrong. Please try again.");
    }
    announceUserChange();
    await router.invalidate();
    await navigate({ to: "/" });
  }

  return (
    // POST keeps the username out of the address if the form is sent before the page has loaded its scripts
    <form method="post" onSubmit={handleSubmit} class="flex flex-col items-center gap-2 p-16">
      <h1 class="text-base">Sign in / Register</h1>
      <p role="alert" class="min-h-6 text-center text-red-700">
        {error()}
      </p>
      <input class="bg-gray-100 p-1" name="username" aria-label="Username" placeholder="Username" required />
      <button type="submit" class="bg-gray-300 px-2 py-1">
        Submit
      </button>
    </form>
  );
}
