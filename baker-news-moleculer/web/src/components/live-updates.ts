import { createEffect, createMemo, createSignal, createStore } from "solid-js";

import type { Events, Post, PostScore } from "../../../services/actions.ts";

/** Returns the newest of two scores of the same post. */
export function newestScore(score: PostScore, other: PostScore | undefined) {
  return other && other.scoreVersion > score.scoreVersion ? other : score;
}

function listen<Name extends keyof Events>(source: EventSource, name: Name, listener: (data: Events[Name]) => void) {
  source.addEventListener(name, (event: MessageEvent<string>) => listener(JSON.parse(event.data) as Events[Name]));
}

/**
 * Receives updates while the page is visible. Returns the scores of these posts received so far, by post ID, and the ID
 * of the newest post on the site, or 0 before it is known.
 */
export function createLiveUpdates(posts: () => Post[]) {
  const [scores, setScores] = createStore<Record<number, PostScore>>({});
  const [latestId, setLatestId] = createSignal(0);
  const ids = createMemo(() =>
    posts()
      .map((post) => post.id)
      .join(),
  );

  createEffect(ids, (ids) => {
    let source: EventSource | undefined;

    // A hidden page disconnects, because browsers allow only 6 connections to a server over HTTP/1.1, for all tabs
    // together. Nothing is lost: each connection starts with the current state.
    function connectIfVisible() {
      source?.close();
      if (document.hidden) return;
      source = new EventSource(`/updates?ids=${ids}`); // reconnects by itself
      listen(source, "posts.scoreChanged", (score) => {
        setScores((scores) => {
          scores[score.id] = newestScore(score, scores[score.id]);
        });
      });
      listen(source, "posts.created", ({ id }) => setLatestId((latestId) => Math.max(latestId, id)));
    }

    connectIfVisible();
    document.addEventListener("visibilitychange", connectIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", connectIfVisible);
      source?.close();
    };
  });

  return { scores, latestId };
}
