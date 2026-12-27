import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { seed } from "../db/seed.ts";
import { posts, postVotes } from "../services/posts/schema.ts";
import { users, usersOutbox } from "../services/users/schema.ts";
import { createTestDatabase } from "./helpers/database.ts";

test("the seed can run twice, and its scores match its votes", async () => {
  const { db, drop } = await createTestDatabase();
  try {
    await seed(db);
    await seed(db);

    const counted = sql<number>`coalesce(sum(case ${postVotes.type} when 'up' then 1 when 'down' then -1 end), 0)::int`;
    const rows = await db
      .select({ score: posts.score, counted })
      .from(posts)
      .leftJoin(postVotes, eq(postVotes.postId, posts.id))
      .groupBy(posts.id);
    assert.equal(rows.length, 100);
    for (const row of rows) assert.equal(row.score, row.counted);

    // The other services get to know each user once
    assert.equal(await db.$count(usersOutbox), await db.$count(users));
  } finally {
    await drop();
  }
});
