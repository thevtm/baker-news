import type { CallingOptions, Context } from "moleculer";

export type User = { id: number; username: string };
export type Vote = "up" | "down" | "none";
export type PostScore = {
  id: number;
  score: number;
  /** Messages can arrive in another order than the votes. The score with the highest version is the newest. */
  scoreVersion: number;
};
export type Post = PostScore & {
  title: string;
  url: string;
  /** An ISO 8601 date. A Date would turn into one between processes, because messages are JSON. */
  createdAt: string;
  /** The name is null until the message about the new account reaches the posts service. */
  author: { id: number; username: string | null };
  /** The signed-in user's vote. Always "none" when signed out. */
  vote: Vote;
};
export type PostPage = {
  posts: Post[];
  page: number;
  hasMore: boolean;
  /** The ID of the newest post on any page, or 0 without posts. Posts created later have a higher ID, except when two are saved at the same moment. */
  latestId: number;
};

/**
 * The input and output of every action that this project defines. Moleculer doesn't link an action's name to its types,
 * so use the helpers below instead of `ctx.call` and `Context`. TypeScript then catches wrong names and inputs.
 */
export interface Actions {
  "posts.list": { params: { page?: number }; result: PostPage };
  "posts.listNew": { params: { afterId: number }; result: Post[] };
  "posts.getLatestId": { params: object; result: number };
  "posts.getScores": { params: { ids: number[] }; result: PostScore[] };
  "posts.create": { params: { title: string; url: string }; result: { id: number } };
  "posts.vote": { params: { id: number; vote: Vote }; result: PostScore & { vote: Vote } };
  "users.getMany": { params: { ids: number[] }; result: User[] };
  "users.signIn": { params: { username: string }; result: User };
}

/** The data of every event that this project defines. Send them with `broadcast`, so that TypeScript checks them. */
export interface Events {
  /** A vote changed the score of a post. */
  "posts.scoreChanged": PostScore;
  /** Someone submitted a post. */
  "posts.created": { id: number };
}

/** The data of every message that this project stores in a channel. Save them with `saveMessages`. */
export interface Messages {
  /** Someone signed in for the first time. */
  "users.created": User;
}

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
