import { Link, useRouter } from "@tanstack/solid-router";
import { Show } from "solid-js";

import type { User } from "../../../services/actions.ts";
import { signOut } from "../server/functions.ts";
import { announceUserChange } from "./user-changes.ts";

export function Header(props: { user: User | null }) {
  const router = useRouter();

  async function handleSignOut() {
    await signOut();
    announceUserChange();
    await router.invalidate();
  }

  return (
    <header class="container mx-auto bg-orange-800 text-gray-200">
      <nav class="flex py-1">
        <div class="shrink-0 grow">
          <Link to="/" class="mx-1 font-bold">
            🥖 Baker News
          </Link>
        </div>
        <Show
          when={props.user}
          fallback={
            <Link to="/sign-in" class="mx-2">
              Sign In
            </Link>
          }
        >
          {(user) => (
            <div class="mr-2 flex min-w-0 gap-1 whitespace-nowrap">
              <Link to="/submit">Submit</Link>
              <span aria-hidden="true">|</span>
              <span class="truncate">{user().username}</span>
              <span aria-hidden="true">|</span>
              <button type="button" onClick={handleSignOut}>
                Sign Out
              </button>
            </div>
          )}
        </Show>
      </nav>
    </header>
  );
}
