import { createServerFn } from "@tanstack/solid-start";
import { Errors } from "moleculer";

import type { Actions } from "#services/actions.ts";
import type { Comment, CommentPage } from "#services/comments/index.ts";
import type { Post } from "#services/posts/index.ts";
import type { User } from "#services/users/index.ts";
import { signedOutMessages } from "#web/signed-out-messages.ts";

import { callService } from "./broker.server.ts";
import { endSession, getSession, startSession } from "./cookies.server.ts";

// The browser can call these functions over HTTP with any input. The services check it, so that every caller of an
// action gets the same checks. TanStack Start rejects calls from other websites.

/** Whether the user is not signed in any more. The session can end while a page is open. */
const isSignedOut = (error: unknown) => error instanceof Errors.MoleculerError && error.type === "NOT_SIGNED_IN";

/** Returns the result of a vote, or an error to show to the user. */
async function voteOrExplain<Result>(vote: Promise<Result>): Promise<Result | { error: string }> {
  try {
    return await vote;
  } catch (error) {
    if (!isSignedOut(error)) throw error;
    return { error: signedOutMessages.vote };
  }
}

async function loadUser(session = getSession()): Promise<User | null> {
  if (!session) return null;
  const [user] = await callService("users.getMany", { ids: [session.userId] });
  return user ?? null;
}

export const getCurrentUser = createServerFn().handler(() => loadUser());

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

export const vote = createServerFn({ method: "POST" })
  .validator((input: Actions["posts.vote"]["params"]) => input)
  .handler(({ data }) => voteOrExplain(callService("posts.vote", data)));

/** Creates a post. Returns its ID, or an error to show to the user. */
export const submitPost = createServerFn({ method: "POST" })
  .validator((input: Actions["posts.create"]["params"]) => input)
  .handler(async ({ data }): Promise<{ id: number } | { error: string }> => {
    try {
      const { id } = await callService("posts.create", data);
      // The post is saved, so a problem with the list must not look like an error
      await callService("posts.waitUntilListed", { id }).catch(() => {});
      return { id };
    } catch (error) {
      if (isSignedOut(error)) return { error: signedOutMessages.post };
      if (!(error instanceof Errors.ValidationError)) throw error;
      const [problem] = error.data as { field: string; type: string }[];
      if (problem?.field === "title") return { error: "Use a title with 5 to 255 characters of plain text." };
      if (problem?.type === "stringMax") return { error: "Use a link with at most 2,048 characters." };
      return { error: "Use a link that starts with http:// or https://." };
    }
  });

/** Returns a post with one page of its comments, or null if the post doesn't exist. */
export const getPostWithComments = createServerFn()
  .validator((input: Actions["comments.list"]["params"]) => input)
  .handler(async ({ data }): Promise<({ post: Post } & CommentPage) | null> => {
    try {
      const [post, comments] = await Promise.all([
        callService("posts.get", { id: data.postId }),
        callService("comments.list", data),
      ]);
      return { post, ...comments };
    } catch (error) {
      // The post is missing, or the address has something else in place of its ID
      if (error instanceof Errors.MoleculerClientError) return null;
      throw error;
    }
  });

/** Saves a comment. Returns its ID and its author, who can be someone else than the page shows. */
export const createComment = createServerFn({ method: "POST" })
  .validator((input: Actions["comments.create"]["params"]) => input)
  .handler(async ({ data }): Promise<{ id: number; author: Comment["author"] } | { error: string }> => {
    // Read only once, because the session can expire while the comment is being saved
    const session = getSession();
    if (!session) return { error: signedOutMessages.comment };
    try {
      const { id } = await callService("comments.create", data);
      // The comment is saved, so a missing name must not look like an error
      const user = await loadUser(session).catch(() => null);
      return { id, author: { id: session.userId, username: user?.username ?? null } };
    } catch (error) {
      if (isSignedOut(error)) return { error: signedOutMessages.comment };
      if (!(error instanceof Errors.ValidationError)) throw error;
      return { error: "Write 1 to 2,000 characters of plain text." };
    }
  });

export const voteOnComment = createServerFn({ method: "POST" })
  .validator((input: Actions["comments.vote"]["params"]) => input)
  .handler(({ data }) => voteOrExplain(callService("comments.vote", data)));
