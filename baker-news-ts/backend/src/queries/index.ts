import { DBOrTx } from "../db/index.ts";

import { createUserExistQuery, UserExistsQueryFunction } from "./user-exists.ts";
import { createPostExistsQuery, PostExistsQueryFunction } from "./post-exists.ts";
import { CommentExistsQueryFunction, createCommentExistsQuery } from "./comment-exists.ts";
import * as pgmq from "./pgmq.ts";

export * from "./types.ts";
export * from "./pgmq.ts";

export type Queries = {
  userExists: UserExistsQueryFunction;
  postExists: PostExistsQueryFunction;
  commentsExists: CommentExistsQueryFunction;

  // PGMQ
  pgmqCreateQueue: pgmq.PGMQCreateQueueQueryFunction;
  pgmqSendMessage: pgmq.PGMQSendMessageQueryFunction;
  pgmqReadMessage: pgmq.PGMQReadMessageQueryFunction;
  pgmqReadMessageWithPoll: pgmq.PGMQReadMessageWithPollQueryFunction;
  pgmqPopMessage: pgmq.PGMQPopMessageQueryFunction;
  pgmqDeleteMessage: pgmq.PGMQDeleteMessageQueryFunction;
  pgmqArchiveMessage: pgmq.PGMQArchiveMessageQueryFunction;
  pgmqMetrics: pgmq.PGMQMetricsQueryFunction;
};

export function createQueries(db: DBOrTx): Queries {
  return {
    userExists: createUserExistQuery(db),
    postExists: createPostExistsQuery(db),
    commentsExists: createCommentExistsQuery(db),

    // PGMQ
    pgmqCreateQueue: pgmq.makePGMQCreateQueueQuery(db),
    pgmqSendMessage: pgmq.makePGMQSendMessageQuery(db),
    pgmqReadMessage: pgmq.makePGMQReadMessageQuery(db),
    pgmqReadMessageWithPoll: pgmq.makePGMQReadMessageWithPollQuery(db),
    pgmqPopMessage: pgmq.makePGMQPopMessageQuery(db),
    pgmqDeleteMessage: pgmq.makePGMQDeleteMessageQuery(db),
    pgmqArchiveMessage: pgmq.makePGMQArchiveMessageQuery(db),
    pgmqMetrics: pgmq.makePGMQMetricsQuery(db),
  };
}
