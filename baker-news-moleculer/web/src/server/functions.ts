import { createServerFn } from "@tanstack/solid-start";
import { Errors } from "moleculer";

import type { Actions, Post, User } from "../../../services/actions.ts";
import { callService } from "./broker.server.ts";
import { endSession, getSession, startSession } from "./cookies.server.ts";

// The browser can call these functions over HTTP with any input. The services check it, so that every caller of an
// action gets the same checks. TanStack Start rejects calls from other websites.

export const getCurrentUser = createServerFn().handler(async (): Promise<User | null> => {
  const session = getSession();
  if (!session) return null;
  const [user] = await callService("users.getMany", { ids: [session.userId] });
  return user ?? null;
});

export const signIn = createServerFn({ method: "POST" })
  .validator((input: Actions["users.signIn"]["params"]) => input)
  .handler(async ({ data }): Promise<{ error?: string }> => {
    try {
      const user = await callService("users.signIn", data);
      startSession(user.id);
      return {};
    } catch (error) {
      if (!(error instanceof Errors.ValidationError)) throw error;
      return { error: "Use 3 to 32 letters, numbers, dots, dashes or underscores." };
    }
  });

export const signOut = createServerFn({ method: "POST" }).handler(() => endSession());

export const listPosts = createServerFn()
  .validator((input: Actions["posts.list"]["params"]) => input)
  .handler(({ data }) => callService("posts.list", data));

export const listNewPosts = createServerFn()
  .validator((input: Actions["posts.listNew"]["params"]) => input)
  .handler(({ data }) => callService("posts.listNew", data));

export const vote = createServerFn({ method: "POST" })
  .validator((input: Actions["posts.vote"]["params"]) => input)
  .handler(({ data }) => callService("posts.vote", data));

/** Creates a post. Returns its ID, or an error to show to the user. */
export const submitPost = createServerFn({ method: "POST" })
  .validator((input: Actions["posts.create"]["params"]) => input)
  .handler(async ({ data }): Promise<{ id: number } | { error: string }> => {
    try {
      const { id } = await callService("posts.create", data);
      return { id };
    } catch (error) {
      // The session can end while the form is open
      if (error instanceof Errors.MoleculerError && error.type === "NOT_SIGNED_IN") {
        return { error: "You are signed out. Sign in again in another tab, then submit the post here." };
      }
      if (!(error instanceof Errors.ValidationError)) throw error;
      const [problem] = error.data as { field: string; type: string }[];
      if (problem?.field === "title") return { error: "Use a title with 5 to 255 characters." };
      if (problem?.type === "stringMax") return { error: "Use a link with at most 2,048 characters." };
      return { error: "Use a link that starts with http:// or https://." };
    }
  });

/** Returns a post that was just submitted, or null if it does not exist. The ID comes from the address of the page. */
export const getSubmittedPost = createServerFn()
  .validator((input: Actions["posts.get"]["params"]) => input)
  .handler(async ({ data }): Promise<Post | null> => {
    try {
      return await callService("posts.get", data);
    } catch (error) {
      if (error instanceof Errors.MoleculerError && error.type === "POST_NOT_FOUND") return null;
      throw error;
    }
  });
