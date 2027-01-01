import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";

import { eq, sql } from "drizzle-orm";
import { type BrokerOptions, ServiceBroker, type ServiceSchema } from "moleculer";

import type { Database } from "#db/index.ts";
import config, { createChannels, natsUrl } from "#moleculer.config.ts";
import { updateCommentList } from "#services/comments/comment-list.ts";
import { commentAuthors, commentList, comments, commentVotes } from "#services/comments/schema.ts";
import { updatePostList } from "#services/posts/post-list.ts";
import { authors, postList, posts, postVotes } from "#services/posts/schema.ts";
import { users } from "#services/users/schema.ts";

/** Starts services in this process, without NATS. */
export function startBroker(databaseUrl: string, ...services: ServiceSchema<any, any, any>[]) {
  return startBrokerWith({}, databaseUrl, ...services);
}

/** Starts services in this process, with other broker options, such as a connection to NATS. */
export async function startBrokerWith(
  options: BrokerOptions,
  databaseUrl: string,
  ...services: ServiceSchema<any, any, any>[]
) {
  const broker = new ServiceBroker({ ...options, logger: false });
  for (const service of services) {
    broker.createService({ ...service, settings: { ...service.settings, databaseUrl } });
  }
  await broker.start();
  return broker;
}

/** Starts services as a node of their own on real NATS. Only nodes with the same namespace see each other. */
export function startNode(namespace: string, databaseUrl: string, ...services: ServiceSchema<any, any, any>[]) {
  const transporter = { type: "NATS", options: { url: natsUrl } } as const;
  const nodeID = `${services[0]?.name ?? "caller"}-${randomUUID()}`; // a new one each time, as after a real restart
  const { requestTimeout } = config; // or a call without an answer would wait for the time limit of the test
  // Tells the other nodes about a new service at once, not after a second. Its type leaves this option out
  const transit: object = { serviceChangedDebounceTime: 0 };
  const options = { namespace, nodeID, transporter, transit, requestTimeout, middlewares: [createChannels()] };
  return startBrokerWith(options, databaseUrl, ...services);
}

/** Adds a user whose name the posts and comments services already know, and returns the user's ID. */
export async function addUser(db: Database, username: string) {
  const [user] = await db.insert(users).values({ username, role: "user" }).returning();
  await db.insert(authors).values({ id: user!.id, username });
  await db.insert(commentAuthors).values({ id: user!.id, username });
  return user!.id;
}

/** Adds a post, also to the post list, and returns its ID. */
export async function addPost(db: Database, values: Partial<typeof posts.$inferInsert> = {}) {
  const [post] = await db
    .insert(posts)
    .values({ title: "A post", url: "https://example.com", authorId: 1, ...values })
    .returning();
  await updatePostList(db, [{ ...post!, createdAt: post!.createdAt.toISOString() }]);
  return post!.id;
}

/** The votes of other users that add up to a score, which can't be negative. */
const votesFor = (score: number) =>
  Array.from({ length: score }, (_, i) => ({ userId: 1_000_000 + i, type: "up" as const }));

/**
 * Adds a post as `addPost` does, and the votes for its score. Use it if the test votes on the post, because the service
 * refuses a vote if the score is wrong.
 */
export async function addPostWithVotes(db: Database, values: Parameters<typeof addPost>[1] & { score: number }) {
  const postId = await addPost(db, values);
  await db.insert(postVotes).values(votesFor(values.score).map((vote) => ({ postId, ...vote })));
  return postId;
}

/** Checks whether the post list shows the newest version of every post. */
export async function isPostListCurrent(db: Database) {
  const behind = await db
    .select({ id: posts.id })
    .from(posts)
    .leftJoin(postList, eq(postList.postId, posts.id))
    .where(sql`${postList.version} is distinct from ${posts.version}`);
  return behind.length === 0;
}

/**
 * Removes all posts and votes while the services run. First waits for the messages about them, because a late one would
 * put its post back in the list.
 */
export async function deletePosts(db: Database) {
  while (!(await isPostListCurrent(db))) await setTimeout(50);
  for (const table of [postVotes, posts, postList]) await db.delete(table);
}

type NewComment = Pick<typeof comments.$inferInsert, "postId" | "authorId"> & Partial<typeof comments.$inferInsert>;

/** Adds comments, also to the comment list, and returns their IDs. Doesn't change the comment count of the post. */
export async function addComments(db: Database, values: NewComment[]) {
  const added = await db
    .insert(comments)
    .values(values.map((value) => ({ content: "Tasty", ...value })))
    .returning();
  await updateCommentList(
    db,
    added.map((comment) => ({ ...comment, createdAt: comment.createdAt.toISOString() })),
  );
  return added.map(({ id }) => id);
}

/** Adds one comment, as `addComments` does, and returns its ID. */
export async function addComment(db: Database, values: NewComment) {
  const [id] = await addComments(db, [values]);
  return id!;
}

/** Adds a comment and the votes for its score, for the same reason as in `addPostWithVotes`. */
export async function addCommentWithVotes(db: Database, values: NewComment & { score: number }) {
  const commentId = await addComment(db, values);
  await db.insert(commentVotes).values(votesFor(values.score).map((vote) => ({ commentId, ...vote })));
  return commentId;
}

/** Checks whether the comment list shows the newest version of every comment. */
export async function isCommentListCurrent(db: Database) {
  const behind = await db
    .select({ id: comments.id })
    .from(comments)
    .leftJoin(commentList, eq(commentList.commentId, comments.id))
    .where(sql`${commentList.version} is distinct from ${comments.version}`);
  return behind.length === 0;
}

/** Waits until every message about a comment has reached the comment list. */
export async function waitForCommentList(db: Database) {
  while (!(await isCommentListCurrent(db))) await setTimeout(50);
}

/** Removes all comments and their votes while the services run, for the same reason as in `deletePosts`. */
export async function deleteComments(db: Database) {
  await waitForCommentList(db);
  for (const table of [commentVotes, comments, commentList]) await db.delete(table);
}
