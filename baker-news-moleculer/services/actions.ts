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
  /** Includes replies. A new comment counts once its message reaches the posts service, or when a regular check finds it. */
  commentCount: number;
};
type PostPage = {
  posts: Post[];
  page: number;
  hasMore: boolean;
};

export type CommentScore = { id: number; score: number };
export type Comment = CommentScore & {
  /** The comment that this one replies to, or null if it replies to the post. */
  parentId: number | null;
  /** The number of comments above it in the thread: 0 for a comment on the post itself, 1 for a reply to that. */
  depth: number;
  /** Plain text. It can contain HTML that must not be shown as HTML. */
  content: string;
  /** An ISO 8601 date, as in `Post`. */
  createdAt: string;
  /** The name is null until the message about the new account reaches the comments service. */
  author: { id: number; username: string | null };
  /** The signed-in user's vote. Always "none" when signed out. */
  vote: Vote;
};
export type CommentPage = {
  /** Each comment comes right before its replies, so a page can start in the middle of a thread. */
  comments: Comment[];
  page: number;
  hasMore: boolean;
};

/**
 * The input and output of every action that this project defines. Moleculer doesn't link an action's name to its types,
 * so use the helpers below instead of `ctx.call` and `Context`. TypeScript then catches wrong names and inputs.
 */
export interface Actions {
  "comments.list": { params: { postId: number; page?: number }; result: CommentPage };
  "comments.create": { params: { postId: number; parentId?: number; content: string }; result: { id: number } };
  /** Leaves out posts without comments. */
  "comments.getCounts": { params: { postIds: number[] }; result: { postId: number; count: number }[] };
  "comments.listIds": { params: { postId: number; afterId: number }; result: number[] };
  "comments.rebuildList": { params: object; result: { comments: number } };
  "comments.vote": { params: { id: number; vote: Vote }; result: CommentScore & { vote: Vote } };
  "posts.list": { params: { page?: number }; result: PostPage };
  "posts.get": { params: { id: number }; result: Post };
  "posts.getScores": { params: { ids: number[] }; result: PostScore[] };
  "posts.create": { params: { title: string; url: string }; result: { id: number } };
  "posts.vote": { params: { id: number; vote: Vote }; result: PostScore & { vote: Vote } };
  "posts.waitUntilListed": { params: { id: number }; result: { listed: boolean } };
  "posts.rebuildList": { params: object; result: { posts: number } };
  "posts--worker.correctCommentCounts": { params: object; result: { checked: number; corrected: number } };
  "users.getMany": { params: { ids: number[] }; result: User[] };
  "users.signIn": { params: { username: string }; result: User };
}

/** The data of every event that this project defines. Send them with `broadcast`, so that TypeScript checks them. */
export interface Events {
  /** The comments service may have saved messages in its outbox. Tells its worker to send them now. */
  "comments.messagesSaved": object;
  /** The posts service may have saved messages in its outbox. Tells its worker to send them now. */
  "posts.messagesSaved": object;
  /** A vote changed the score of a post. */
  "posts.scoreChanged": PostScore;
  /** The users service may have saved messages in its outbox. Tells its worker to send them now. */
  "users.messagesSaved": object;
}

/** The data of every message that this project stores in a channel. Save them with `saveMessages`. */
export interface Messages {
  /** Someone signed in for the first time. */
  "users.created": User;
  /** Someone commented on a post or replied to a comment. */
  "comments.created": { id: number; postId: number };
  /** Someone wrote a comment or a reply, or its score changed. Has the whole comment, as it is after the change. */
  "comments.changed": Omit<Comment, "author" | "vote" | "depth"> & {
    postId: number;
    authorId: number;
    /** As in `posts.changed`. */
    version: number;
  };
  /** Someone submitted a post, or its score or comment count changed. Has the whole post, as it is after the change. */
  "posts.changed": Omit<Post, "author" | "vote"> & {
    authorId: number;
    /** Messages can arrive twice or late. The post with the highest version is the newest. */
    version: number;
  };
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
