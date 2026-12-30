import type { CallingOptions, Context } from "moleculer";

import type { CommentsActions, CommentsEvents, CommentsMessages } from "#services/comments/index.ts";
import type { PostsActions, PostsEvents, PostsMessages } from "#services/posts/index.ts";
import type { UsersActions, UsersEvents, UsersMessages } from "#services/users/index.ts";

/**
 * Every action that this project defines. Moleculer doesn't link an action's name to its types, so use the helpers below
 * instead of `ctx.call` and `Context`. TypeScript then catches wrong names and inputs.
 */
export interface Actions extends CommentsActions, PostsActions, UsersActions {}

/** Every event that this project defines. Send them with `broadcast`, so that TypeScript checks them. */
export interface Events extends CommentsEvents, PostsEvents, UsersEvents {}

/** Every message that this project stores in a channel. Save them with `saveMessages`. */
export interface Messages extends CommentsMessages, PostsMessages, UsersMessages {}

/** Data that travels with a request through every service it reaches. */
export type Meta = {
  /** Set by the web app from the session cookie. */
  user?: { id: number } | null;
};

export type ActionContext<Name extends keyof Actions> = Context<Actions[Name]["params"], Meta>;
export type ActionResult<Name extends keyof Actions> = Promise<Actions[Name]["result"]>;

export type EventContext<Name extends keyof Events> = Context<Events[Name], Meta>;

type Caller = {
  call<Result, Params>(name: string, params: Params, options?: CallingOptions): Promise<Result>;
};

/** Calls an action through a context or a broker. */
export function call<Name extends keyof Actions>(
  caller: Caller,
  name: Name,
  params: Actions[Name]["params"],
  options?: CallingOptions & { meta?: Meta },
): ActionResult<Name> {
  return caller.call<Actions[Name]["result"], Actions[Name]["params"]>(name, params, options);
}

type Broadcaster = { broadcast(name: string, data: unknown): Promise<unknown> };

/** Sends an event to every node that listens to it, through a context or a broker. Does not fail if it can't be sent. */
export async function broadcast<Name extends keyof Events>(broadcaster: Broadcaster, name: Name, data: Events[Name]) {
  await broadcaster.broadcast(name, data);
}
