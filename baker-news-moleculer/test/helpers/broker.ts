import { type BrokerOptions, ServiceBroker, type ServiceSchema } from "moleculer";

import type { Database } from "../../db/index.ts";
import type { User } from "../../services/actions.ts";
import { posts } from "../../services/posts/schema.ts";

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

/** Stands in for the users service. Every ID belongs to a user, named after it. */
export const FakeUsersService: ServiceSchema = {
  name: "users",
  actions: {
    getMany: (ctx): User[] => ctx.params.ids.map((id: number) => ({ id, username: `user-${id}` })),
  },
};

/** Adds a post and returns its ID. */
export async function addPost(db: Database, values: Partial<typeof posts.$inferInsert> = {}) {
  const [post] = await db
    .insert(posts)
    .values({ title: "A post", url: "https://example.com", authorId: 1, ...values })
    .returning();
  return post!.id;
}
