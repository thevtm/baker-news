import { expect } from "jsr:@std/expect";

import { schema } from "../../src/db/index.ts";
import { createCommands } from "../../src/commands/index.ts";
import { createQueries } from "../../src/queries/index.ts";
import { createEvents } from "../../src/events/index.ts";

import { InitializeDatabaseForTests } from "../helpers/db.ts";
import { disable_leaks_test_options } from "../helpers/test-config.ts";
import { eventsInQueueCount } from "../helpers/events.ts";

Deno.test("smoke test", disable_leaks_test_options, async () => {
  const { db, clear_db } = await InitializeDatabaseForTests();

  const queries = createQueries(db);
  const events = createEvents(queries);
  const commands = createCommands(db, queries, events);

  // Create User
  const create_user_result = await commands.createUser({ username: "test_user" });
  expect(create_user_result.success).toBe(true);
  const user_id = create_user_result.data!.user!.id;

  // Create Post
  const create_post_result = await commands.createPost({
    title: "Test Post",
    url: "https://example.com",
    authorId: user_id,
  });
  expect(create_post_result.success).toBe(true);
  const post_id = create_post_result.data!.post.id;

  // Create Comment
  const create_comment_result = await commands.createComment({
    postId: post_id,
    authorId: user_id,
    content: "Test Comment",
  });
  expect(create_comment_result.success).toBe(true);
  const comment_id = create_comment_result.data!.comment.id;

  // Vote Post
  const vote_post_result = await commands.votePost({
    postId: post_id,
    userId: user_id,
    voteType: schema.VoteType.UP_VOTE,
  });
  expect(vote_post_result.success).toBe(true);

  // Vote Comment
  const vote_comment_result = await commands.voteComment({
    commentId: comment_id,
    userId: user_id,
    voteType: schema.VoteType.DOWN_VOTE,
  });
  expect(vote_comment_result.success).toBe(true);

  expect(await eventsInQueueCount(db)).toBe(4);

  await clear_db();
});
