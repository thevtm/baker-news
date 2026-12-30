import type { Vote } from "#services/vote.ts";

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

/** The input and output of every action of this service and its worker. */
export interface PostsActions {
  "posts.list": { params: { page?: number }; result: PostPage };
  "posts.get": { params: { id: number }; result: Post };
  "posts.getScores": { params: { ids: number[] }; result: PostScore[] };
  "posts.create": { params: { title: string; url: string }; result: { id: number } };
  "posts.vote": { params: { id: number; vote: Vote }; result: PostScore & { vote: Vote } };
  "posts.waitUntilListed": { params: { id: number }; result: { listed: boolean } };
  "posts.rebuildList": { params: object; result: { posts: number } };
  "posts--worker.correctCommentCounts": { params: object; result: { checked: number; corrected: number } };
}

/** The data of every event that this service sends. */
export interface PostsEvents {
  /** The posts service may have saved messages in its outbox. Tells its worker to send them now. */
  "posts.messagesSaved": object;
  /** A vote changed the score of a post. */
  "posts.scoreChanged": PostScore;
}

/** The data of every message that this service stores in a channel. */
export interface PostsMessages {
  /** Someone submitted a post, or its score or comment count changed. Has the whole post, as it is after the change. */
  "posts.changed": Omit<Post, "author" | "vote"> & {
    authorId: number;
    /** Messages can arrive twice or late. The post with the highest version is the newest. */
    version: number;
  };
}
