import type { Vote } from "#services/vote.ts";

export type CommentScore = { id: number; score: number };
export type Comment = CommentScore & {
  /** The comment that this one replies to, or null if it replies to the post. */
  parentId: number | null;
  /** The number of comments above it in the thread: 0 for a comment on the post itself, 1 for a reply to that. */
  depth: number;
  /** Plain text. It can contain HTML that must not be shown as HTML. */
  content: string;
  /** An ISO 8601 date. A Date would turn into one between processes, because messages are JSON. */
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

/** The input and output of every action of this service. */
export interface CommentsActions {
  "comments.list": { params: { postId: number; page?: number }; result: CommentPage };
  "comments.create": { params: { postId: number; parentId?: number; content: string }; result: { id: number } };
  /** Leaves out posts without comments. */
  "comments.getCounts": { params: { postIds: number[] }; result: { postId: number; count: number }[] };
  "comments.listIds": { params: { postId: number; afterId: number }; result: number[] };
  "comments.rebuildList": { params: object; result: { comments: number } };
  "comments.vote": { params: { id: number; vote: Vote }; result: CommentScore & { vote: Vote } };
}

/** The data of every event that this service sends. */
export interface CommentsEvents {
  /** The comments service may have saved messages in its outbox. Tells its worker to send them now. */
  "comments.messagesSaved": object;
}

/** The data of every message that this service stores in a channel. */
export interface CommentsMessages {
  /** Someone commented on a post or replied to a comment. */
  "comments.created": { id: number; postId: number };
  /** Someone wrote a comment or a reply, or its score changed. Has the whole comment, as it is after the change. */
  "comments.changed": Omit<Comment, "author" | "vote" | "depth"> & {
    postId: number;
    authorId: number;
    /** Messages can arrive twice or late. The comment with the highest version is the newest. */
    version: number;
  };
}
