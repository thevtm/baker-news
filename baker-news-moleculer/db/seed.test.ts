import assert from "node:assert/strict";
import { test } from "node:test";

import CommentsService from "../services/comments/comments.service.ts";
import { comments, commentVotes } from "../services/comments/schema.ts";
import PostsService from "../services/posts/posts.service.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { users } from "../services/users/schema.ts";
import UsersService from "../services/users/users.service.ts";
import { startBroker } from "../test/helpers/broker.ts";
import { createTestDatabase } from "../test/helpers/database.ts";
import { seed } from "./seed.ts";

test("the seed can run twice, and adds posts by the same users", async () => {
  const { db, url, drop } = await createTestDatabase();
  try {
    const broker = await startBroker(url, UsersService, PostsService, CommentsService);
    try {
      await seed(broker);
      const userCount = await db.$count(users);
      assert.ok(userCount > 0);

      await seed(broker);
      assert.equal(await db.$count(users), userCount);
      assert.equal(await db.$count(posts), 100);
      for (const table of [postVotes, comments, commentVotes]) assert.ok((await db.$count(table)) > 0);
    } finally {
      await broker.stop();
    }
  } finally {
    await drop();
  }
});
