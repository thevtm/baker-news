import { type AnyRouter, useRouter } from "@tanstack/solid-router";
import { createEffect, createSignal } from "solid-js";

import { getCurrentUser } from "#web/server/functions.ts";

const RETRY_MS = 5_000;

// Reaches the other tabs of the same browser, but not the tab that sends the message. Node has this class too, and an
// open channel there would be shared by all requests, so the server gets none.
const channel = import.meta.env.SSR ? undefined : new BroadcastChannel("user-changed");

// The server never changes any of these, because all requests would share them
const [userChanges, setUserChanges] = createSignal(0);
let shown: { href: string; data: Map<string, unknown> } | undefined;
let retry: () => void = () => {};
let retryTimer: ReturnType<typeof setTimeout> | undefined;

/** How often someone signed in or out in another tab. A message that you are signed out is outdated after that. */
export { userChanges };

/** Tells the other tabs that someone signed in or out. They ask the server who it is, so the message has no data. */
export const announceUserChange = () => channel?.postMessage(null);

/** Loads the page again without losing typed text. If something can't load, the page keeps what it has, and retries. */
export async function refreshPage(router: AnyRouter) {
  clearTimeout(retryTimer);
  retry = () => void refreshPage(router);
  const loaded = router.state.matches.filter(({ status }) => status === "success");
  const current = {
    href: router.latestLocation.href,
    data: new Map(loaded.map((match) => [match.routeId as string, match.loaderData as unknown])),
  };
  shown = current;
  await router.invalidate(); // by now all loaders have started
  if (shown === current) shown = undefined;
}

/**
 * Loads data for a page. If that fails while the page refreshes by itself, it returns the data that the page shows,
 * because the error page would replace the forms and the text in them.
 */
export async function loadOrKeep<Data>(
  { route, location }: { route: { id: string; isRoot: boolean }; location: { href: string } },
  load: () => Promise<Data>,
): Promise<Data> {
  const kept = shown && (route.isRoot || shown.href === location.href) ? shown.data : undefined;
  try {
    return await load();
  } catch (error) {
    if (!kept?.has(route.id)) throw error;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(retry, RETRY_MS);
    return kept.get(route.id) as Data;
  }
}

/** Refreshes the page when someone signs in or out in another tab. */
export function followUserChanges(userId: () => number | undefined) {
  const router = useRouter();
  createEffect(
    () => {},
    () => {
      const handleChange = () => {
        setUserChanges((changes) => changes + 1);
        void refreshPage(router);
      };
      channel?.addEventListener("message", handleChange);
      // The user can have changed after the server made this page, but before the page could get messages
      getCurrentUser().then(
        (user) => user?.id !== userId() && void refreshPage(router),
        () => {},
      );
      return () => channel?.removeEventListener("message", handleChange);
    },
  );
}
