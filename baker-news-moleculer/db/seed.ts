import { faker } from "@faker-js/faker";
import { ServiceBroker } from "moleculer";

import config from "../moleculer.config.ts";
import { call, type User } from "../services/actions.ts";
import PostsService from "../services/posts/posts.service.ts";
import UsersService from "../services/users/users.service.ts";

const USERNAMES = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi", "ivan", "judy", "mallory"];
const POST_COUNT = 50;

/**
 * Adds sample users, posts and votes. Running it again adds more posts by the same users.
 * It calls the same actions as the web app, so that the data follows the same rules and the same messages are sent.
 */
export async function seed(broker: ServiceBroker) {
  const as = (user: User) => ({ meta: { user: { id: user.id } } });

  const users: User[] = [];
  for (const username of USERNAMES) users.push(await call(broker, "users.signIn", { username }));

  for (let i = 0; i < POST_COUNT; i++) {
    const post = { title: faker.hacker.phrase(), url: faker.internet.url() };
    const { id } = await call(broker, "posts.create", post, as(faker.helpers.arrayElement(users)));

    // Some users vote on each post, up more often than down
    for (const voter of faker.helpers.arrayElements(users)) {
      const vote = faker.helpers.weightedArrayElement([
        { value: "up" as const, weight: 3 },
        { value: "down" as const, weight: 1 },
      ]);
      await call(broker, "posts.vote", { id, vote }, as(voter));
    }
  }
}

if (import.meta.main) {
  // Runs the services itself, so that it works whether or not the app is running
  const broker = new ServiceBroker({ ...config, logLevel: "warn" });
  broker.createService(UsersService);
  broker.createService(PostsService);
  await broker.start();
  try {
    await seed(broker);
  } finally {
    await broker.stop();
  }
  console.log(`Added ${POST_COUNT} posts. Sign in as any of: ${USERNAMES.join(", ")}`);
}
