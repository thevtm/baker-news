import { faker } from "@faker-js/faker";
import { inArray } from "drizzle-orm";

import { posts, postVotes } from "../services/posts/schema.ts";
import { users, usersOutbox } from "../services/users/schema.ts";
import { connect, type Database } from "./index.ts";
import { saveMessages } from "./outbox.ts";

const USERNAMES = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi", "ivan", "judy", "mallory"];
const POST_COUNT = 50;

/** Adds sample users, posts and votes. Running it again adds more posts by the same users. */
export async function seed(db: Database) {
  await db.transaction(async (tx) => {
    const created = await tx
      .insert(users)
      .values(USERNAMES.map((username) => ({ username, role: "user" as const })))
      .onConflictDoNothing()
      .returning({ id: users.id, username: users.username });
    // The users service sends these when it runs, and the posts service then knows the names
    await saveMessages(tx, usersOutbox, "users.created", created);

    const sampleUsers = await tx.select({ id: users.id }).from(users).where(inArray(users.username, USERNAMES));

    for (let i = 0; i < POST_COUNT; i++) {
      // Some users vote on each post, up more often than down
      const votes = faker.helpers.arrayElements(sampleUsers).map((user) => ({
        userId: user.id,
        type: faker.helpers.weightedArrayElement([
          { value: "up" as const, weight: 3 },
          { value: "down" as const, weight: 1 },
        ]),
      }));

      const [post] = await tx
        .insert(posts)
        .values({
          title: faker.hacker.phrase(),
          url: faker.internet.url(),
          authorId: faker.helpers.arrayElement(sampleUsers).id,
          score: votes.reduce((score, { type }) => score + (type === "up" ? 1 : -1), 0),
          createdAt: faker.date.recent({ days: 7 }),
        })
        .returning();
      if (votes.length > 0) await tx.insert(postVotes).values(votes.map((vote) => ({ ...vote, postId: post!.id })));
    }
  });
}

if (import.meta.main) {
  const db = connect();
  await seed(db);
  await db.$client.end();
  console.log(`Added ${POST_COUNT} posts. Sign in as any of: ${USERNAMES.join(", ")}`);
}
