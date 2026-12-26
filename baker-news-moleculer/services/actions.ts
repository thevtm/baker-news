import type { CallingOptions, Context } from "moleculer";

export type User = { id: number; username: string };
export type Vote = "up" | "down" | "none";
export type Post = {
  id: number;
  title: string;
  url: string;
  score: number;
  /** An ISO 8601 date. A Date would turn into one between processes, because messages are JSON. */
  createdAt: string;
  author: User;
  /** The signed-in user's vote. Always "none" when signed out. */
  vote: Vote;
};

/**
 * The input and output of every action that this project defines. Moleculer doesn't link an action's name to its types,
 * so use the helpers below instead of `ctx.call` and `Context`. TypeScript then catches wrong names and inputs.
 */
export interface Actions {
  "api.signIn": { params: { username: string }; result: User };
  "api.signOut": { params: Record<string, never>; result: void };
  "posts.list": { params: { page?: number }; result: { posts: Post[]; page: number; hasMore: boolean } };
  "posts.vote": { params: { id: number; vote: Vote }; result: { id: number; score: number; vote: Vote } };
  "users.getMany": { params: { ids: number[] }; result: User[] };
  "users.signIn": { params: { username: string }; result: User };
}

/** Data that travels with a request through every service it reaches. */
export type Meta = {
  /** Set by the gateway from the session cookie. */
  user?: { id: number } | null;
  $responseHeaders?: Record<string, string>;
  $statusCode?: number;
};

export type ActionContext<Name extends keyof Actions> = Context<Actions[Name]["params"], Meta>;
export type ActionResult<Name extends keyof Actions> = Promise<Actions[Name]["result"]>;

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
