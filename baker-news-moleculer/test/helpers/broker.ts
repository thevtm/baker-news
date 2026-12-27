import { type BrokerOptions, ServiceBroker, type ServiceSchema } from "moleculer";

import type { Database } from "../../db/index.ts";
import { commentAuthors, comments } from "../../services/comments/schema.ts";
import { authors, posts } from "../../services/posts/schema.ts";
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

/** Adds a user whose name the posts and comments services already know, and returns the user's ID. */
export async function addUser(db: Database, username: string) {
  const [user] = await db.insert(users).values({ username, role: "user" }).returning();
  await db.insert(authors).values({ id: user!.id, username });
  await db.insert(commentAuthors).values({ id: user!.id, username });
  return user!.id;
}

/** Adds a post and returns its ID. */
export async function addPost(db: Database, values: Partial<typeof posts.$inferInsert> = {}) {
  const [post] = await db
    .insert(posts)
    .values({ title: "A post", url: "https://example.com", authorId: 1, ...values })
    .returning();
  return post!.id;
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
