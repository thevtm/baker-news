# Messages between services

Part of the documentation of [Baker News (Moleculer)](../README.md).

## Events or channels?

- **Events** are not stored. A service that is down misses them. [Live updates](web-app.md#live-updates) use them.
- **Channels** store each message in JetStream until a service handles it, and retry if the handler fails.
  A message can arrive more than once, so handlers must cope with repeats.

## Failed messages

If a service can't handle a message, for example because the database is down, it tries again after 1, 5, 15, 30, 60 and
120 seconds. That is about 4 minutes in total, or longer if the database is so slow that attempts time out. The waits are in [messages/adapter.ts](../messages/adapter.ts) and apply to
every channel.

A service handles the messages of a channel in order, one at a time. While one waits for its next attempt, the later ones
in that channel wait too. So a message that can never be handled holds up its channel for that long.

After the last attempt, the message moves to the `FAILED_MESSAGES` channel, a dead-letter queue. It stays there until you
replay it. Fix the cause first, then send the messages to their original channels again:

```sh
mise run messages:failed       # list the failed messages, with their IDs and errors
mise run messages:replay 3 5   # replay the messages with these IDs
mise run messages:replay --all # replay all of them
```

Every service that listens to the channel gets a replayed message, not only the one that failed. If it fails again, it
returns to `FAILED_MESSAGES` with a new ID.

## Repeated messages

For some messages a repeat does no harm: saving the same name twice changes nothing. Counting the same comment twice
would be wrong, so for such messages a service keeps a table of the ones it has handled. `handleOnce` in
[db/handled-messages.ts](../db/handled-messages.ts) saves that record and the change in one transaction, and skips a message
that is already in the table.

## Sending stored messages

A service could save data and then crash before it sends the message about it. To prevent that, a service saves its
messages in its own `outbox` table, in the same transaction as the data. This is known as the transactional outbox pattern.

```ts
await this.outbox.transaction(async (tx) => {
  const [user] = await tx.insert(users).values(values).returning();
  await saveMessages(tx, usersOutbox, "users.created", [user]);
});
```

`OutboxMixin` in [db/outbox.ts](../db/outbox.ts) provides `this.outbox`. It also sends the messages right after the
transaction, and removes each one once NATS has stored it. TypeScript refuses `saveMessages` in any other transaction.

The mixin also checks the table every second, for messages that are still there, for example after a crash. If NATS is
down, or no service has listened to the channel yet, the messages wait in the table.

## Workers

A service can be split in two: one answers requests, and a worker does the work in the background. They share a folder and
their tables, so together they still count as one service. The worker has the same name with `--worker` at the end. All
three services are split:

- [`users`](../services/users/users.service.ts) saves accounts and the messages about them.
- [`users--worker`](../services/users/users--worker.service.ts) sends these messages.
- [`posts`](../services/posts/posts.service.ts) saves posts and votes, and the messages about them. It also reads the
  post list.
- [`posts--worker`](../services/posts/posts--worker.service.ts) sends these messages. It also handles the messages that
  fill the [post list](#post-list) and the [author names](#author-names), and keeps the
  [comment counts](#comment-counts).
- [`comments`](../services/comments/comments.service.ts) saves comments and votes, and the messages about them. It also
  reads the comment list.
- [`comments--worker`](../services/comments/comments--worker.service.ts) sends these messages. It also handles the
  messages that fill the [comment list](#comment-list) and the [author names](#author-names).

`mise run dev` runs all of them in one process. They also work in [separate processes](../README.md#run-services-in-separate-processes),
also with several of each. A slow or stopped worker then doesn't affect signing in, commenting or voting.

Instead of `OutboxMixin`, the service uses `OutboxWriterMixin` and the worker uses `OutboxSenderMixin`:

1. `users` saves an account and its message, and sends the event `users.messagesSaved`.
2. The event wakes the worker, which sends the message right away. In separate processes the event goes through NATS.
3. Events are not stored, so the worker can miss one, for example in the first second after it starts. It then finds the
   message with its check every second.

`posts` and `comments` do the same with the events `posts.messagesSaved` and `comments.messagesSaved`.

`posts--worker` changes posts itself when it updates a comment count, and saves messages about that. So it uses
`OutboxMixin`, which does both: it saves messages and sends them.

If a worker is down, people can still sign in, post, comment and vote. The messages wait until the worker runs again:

- Without `comments--worker`, the comment list doesn't change, and only the [regular check](#wrong-comment-counts)
  updates the comment counts.
- Without `posts--worker`, the post list and the comment counts don't change. The page of a post still shows its current
  score.
  Submitting a post takes about a second longer, because the web app waits that long for the post to appear in the list.

Start `posts--worker` at least once before people comment. Until a service has listened to `comments.created`, NATS refuses
that message, and the later messages of `comments` wait behind it.

### Moving a message handler to a worker

NATS remembers which messages of a channel a service has handled. It keeps this under the name of the service, called the
group. A worker has another name, so NATS would send it every message that is still stored, also the ones that the service
handled long ago. The old group would stay in NATS, without a service. So when you move a handler to a worker, set its
`group` to the old name, as `posts--worker` and `comments--worker` do. The worker then continues where the service stopped.

`mise run messages:failed` shows this group as the service, so a message that `posts--worker` could not handle is
listed under `posts`.

## Post list

The `posts` service has two sets of tables, one to write and one to read. This split is called CQRS (command query
responsibility segregation):

- **To write**: `posts.posts` and `posts.post_votes` hold the posts and votes. Every change starts here.
- **To read**: `posts.post_list` has one row for each post, with everything that the list shows, also the author's name.

Messages bring each change from one to the other:

1. A new post, a vote or a comment changes a row in `posts.posts` and raises its `version` by 1. The same transaction
   saves a `posts.changed` message with the whole post.
2. The [worker](#workers) of the `posts` service sends the message through a channel. It also handles the message, and
   writes the row in `post_list`.
3. `posts.list` reads `post_list` and adds the votes of the signed-in user, which are different for each person.

A repeated or late message does no harm, because the worker ignores a version that is older than the one in the list.

The list is normally up to date within a few milliseconds. After you submit a post, the web app also
waits until the post is in the list, for up to a second, so that you find it there. `posts.get` reads the tables for
writing, so the page of a post is always up to date. That matters because it opens right after someone submits the post.

If the list is ever wrong, for example after you changed the database by hand, run `call posts.rebuildList` in the REPL.
It writes every post to the list again and removes the ones that no longer exist, also while the app is in use.

The migration that adds the list copies the posts that exist at that moment. If the app was running then, rebuild the list
after you restart it.

When you add code that changes a post, raise its `version` and call `savePostChanged` in the same transaction. The code
is in [services/posts/post-list.ts](../services/posts/post-list.ts).

## Comment list

The `comments` service has the same split as the [post list](#post-list). `comments.comments` and `comments.comment_votes`
are the tables to write. `comments.comment_list` is the table to read, with one row for each comment, including the
author's name. Each new comment or vote raises the `version` of the comment and saves a `comments.changed` message with
the whole comment. Its [worker](#workers) sends that message, handles it too, and writes the row. `comments.list` adds the votes of the
signed-in user.

- The list is normally up to date within a few milliseconds. The page shows your new comment and your vote by itself,
  until you load it again. If the list is behind at that moment, for example because the database was down, you see the old
  score, and your new comment is missing until the list has caught up.
- A reply whose parent is not in the list stays hidden until the parent arrives. This happens if the message about the
  parent failed, or if the parent was written while the migration ran.
- To repair the list, run `call comments.rebuildList` in the REPL, for the same reasons as for posts, also after the
  migration if the app was running then.
- When you add code that changes a comment, raise its `version` and call `saveCommentChanged` in the same transaction. The
  code is in [services/comments/comment-list.ts](../services/comments/comment-list.ts).

### Order of the comments

The place of a comment depends on the scores of all the comments above it in its thread. The table doesn't store that
place. `comments.list` reads the IDs of all the post's comments, already sorted by score, from an index, puts them into
threads in memory, and then reads one page of rows.

The other way is to store a sort key in each row, made of the scores and IDs of all the comments above it. PostgreSQL could
then read a page directly. That is faster for posts with thousands of comments, but:

- A vote would have to change the key of every reply below the comment, and a message that arrives late could leave wrong
  keys behind.
- Each level makes the key longer, and an index entry can have at most about 2,700 bytes after compression. Replying in a
  very deep thread would fail.

## Author names

The `posts` service keeps its own copy of every username, in the table `posts.authors`. This is a read model: a copy of
another service's data, stored for one purpose. Showing posts then needs no call to the `users` service.

1. When someone signs in for the first time, the `users` service saves the account and a `users.created` message.
   Its [worker](#workers) sends the message.
2. The message goes through the channel to the worker of the `posts` service, which saves the name, also in the
   [post list](#post-list).

If that worker is down, the message waits, and the worker catches up when it runs again. Until the name arrives,
which normally takes a few milliseconds, the post list shows "unknown user".

The `comments` service has a copy too, in `comments.authors`. It works the same way, and also fills the
[comment list](#comment-list).

Usernames can't change. If that becomes possible, the message needs a version, because an old name could arrive after a
newer one.

## Comment counts

The `posts` service keeps the number of comments of each post, so that the post list needs no call to `comments`. With
each new comment or reply, the `comments` service saves a `comments.created` message, and `posts--worker` adds 1. The
number is normally up to date within a few milliseconds.

### Wrong comment counts

A count can become wrong, for example when a message fails too often. So `posts--worker` checks up to 500 posts every
5 minutes, and logs each correction. It saves how far it has come, and starts again from the first post after the last
one. With 10,000 posts and one `posts--worker` process, each post is checked about every 1 hour and 40 minutes. To check the next 500 posts now, run
`call posts--worker.correctCommentCounts` in the REPL.

1. The worker asks `comments` how many comments each of these posts has.
2. For a post with a different number, it gets the IDs of all its comments, saves their number as the new count, and
   records their messages as handled. A message that arrives later, even one that is sent again, then counts nothing.
3. If a message changes the count during step 2, the worker leaves the post for a later check.

The check can also correct a count whose message was only a moment late, so a logged correction doesn't always mean that
a message was lost. If several processes run `posts--worker`, each has its own timer, but a PostgreSQL advisory lock
lets only one check run at a time.
