import { createServerFn } from "@tanstack/solid-start";
import { Errors } from "moleculer";

import type { Actions, User } from "../../../services/actions.ts";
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
