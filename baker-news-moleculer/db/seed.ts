import { faker } from "@faker-js/faker";
import { ServiceBroker } from "moleculer";

import config from "#moleculer.config.ts";
import { call } from "#services/actions.ts";
import CommentsWorkerService from "#services/comments/comments--worker.service.ts";
import CommentsService from "#services/comments/comments.service.ts";
import PostsWorkerService from "#services/posts/posts--worker.service.ts";
import PostsService from "#services/posts/posts.service.ts";
import type { User } from "#services/users/index.ts";
import UsersWorkerService from "#services/users/users--worker.service.ts";
import UsersService from "#services/users/users.service.ts";

const USERNAMES = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi", "ivan", "judy", "mallory"];
const POST_COUNT = 50;
const MAX_COMMENTS = 8; // for each post

/**
 * Adds sample users, posts, comments and votes. Running it again adds more posts and comments by the same users.
 * It calls the same actions as the web app, so that the data follows the same rules and the same messages are sent.
 */
export async function seed(broker: ServiceBroker) {
  const as = (user: User) => ({ meta: { user: { id: user.id } } });

  // Some users vote on each post and comment, up more often than down
  const addVotes = async (action: "posts.vote" | "comments.vote", id: number) => {
    for (const voter of faker.helpers.arrayElements(users)) {
      const vote = faker.helpers.weightedArrayElement([
        { value: "up" as const, weight: 3 },
        { value: "down" as const, weight: 1 },
      ]);
      await call(broker, action, { id, vote }, as(voter));
    }
  };

  const users: User[] = [];
  for (const username of USERNAMES) users.push(await call(broker, "users.signIn", { username }));

  for (let i = 0; i < POST_COUNT; i++) {
    const post = { title: faker.hacker.phrase(), url: faker.internet.url() };
    const { id } = await call(broker, "posts.create", post, as(faker.helpers.arrayElement(users)));
    await addVotes("posts.vote", id);

    // About half of the comments reply to an earlier one
    const commentIds: number[] = [];
    for (let left = faker.number.int(MAX_COMMENTS); left > 0; left--) {
      const isReply = commentIds.length > 0 && faker.datatype.boolean();
      const parentId = isReply ? faker.helpers.arrayElement(commentIds) : undefined;
      const comment = { postId: id, parentId, content: faker.lorem.sentences({ min: 1, max: 3 }) };
      const { id: commentId } = await call(broker, "comments.create", comment, as(faker.helpers.arrayElement(users)));
      commentIds.push(commentId);
      await addVotes("comments.vote", commentId);
    }
  }
}

if (import.meta.main) {
  // Runs the services itself, so that it works whether or not the app is running
  const broker = new ServiceBroker({ ...config, logLevel: "warn" });
  broker.createService(UsersService);
  broker.createService(UsersWorkerService);
  broker.createService(PostsService);
  broker.createService(PostsWorkerService);
  broker.createService(CommentsService);
  broker.createService(CommentsWorkerService);
  await broker.start();
  try {
    await seed(broker);
  } finally {
    await broker.stop();
  }
  console.log(`Added ${POST_COUNT} posts with comments. Sign in as any of: ${USERNAMES.join(", ")}`);
}
