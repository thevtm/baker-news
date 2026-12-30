import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";

import { eq, sql } from "drizzle-orm";
import { type BrokerOptions, ServiceBroker, type ServiceSchema } from "moleculer";

import type { Database } from "../../db/index.ts";
import config, { createChannels, natsUrl } from "../../moleculer.config.ts";
import { commentAuthors, comments } from "../../services/comments/schema.ts";
import { updatePostList } from "../../services/posts/post-list.ts";
import { authors, postList, posts, postVotes } from "../../services/posts/schema.ts";
import { users } from "../../services/users/schema.ts";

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
  const options = { namespace, nodeID, transporter, requestTimeout, middlewares: [createChannels()] };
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

/** Adds a comment and returns its ID. Doesn't change the comment count of the post. */
export async function addComment(
  db: Database,
  values: Pick<typeof comments.$inferInsert, "postId" | "authorId"> & Partial<typeof comments.$inferInsert>,
) {
  const [comment] = await db
    .insert(comments)
    .values({ content: "Tasty", ...values })
    .returning();
  return comment!.id;
}
