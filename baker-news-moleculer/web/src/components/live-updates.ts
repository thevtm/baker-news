import { createEffect, createMemo, createStore } from "solid-js";

import type { Post, PostScore } from "../../../services/actions.ts";

/** Returns the newest of two scores of the same post. */
export function newestScore(score: PostScore, other: PostScore | undefined) {
  return other && other.scoreVersion > score.scoreVersion ? other : score;
}

/** Keeps the scores of posts up to date while the page is visible. Returns the scores received so far, by post ID. */
export function createLiveUpdates(posts: () => Post[]) {
  const [scores, setScores] = createStore<Record<number, PostScore>>({});
  const ids = createMemo(() =>
    posts()
      .map((post) => post.id)
      .join(),
  );

  createEffect(ids, (ids) => {
    if (!ids) return;
    let source: EventSource | undefined;

    // A hidden page disconnects, because browsers allow only 6 connections to a server over HTTP/1.1, for all tabs
    // together. Nothing is lost: each connection starts with the current scores.
    function connectIfVisible() {
      source?.close();
      if (document.hidden) return;
      source = new EventSource(`/updates?ids=${ids}`); // reconnects by itself
      source.addEventListener("posts.scoreChanged", (event: MessageEvent<string>) => {
        const score = JSON.parse(event.data) as PostScore;
        setScores((scores) => {
          scores[score.id] = newestScore(score, scores[score.id]);
        });
      });
    }

    connectIfVisible();
    document.addEventListener("visibilitychange", connectIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", connectIfVisible);
      source?.close();
    };
  });

  return scores;
}
