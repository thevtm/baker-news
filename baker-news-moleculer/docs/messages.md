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
messages in its own `outbox` table, in the same transaction as the data. `OutboxMixin` in [db/outbox.ts](../db/outbox.ts)
checks the table every second, or earlier after `outboxWake.abort()`, sends the messages and removes each one once NATS has stored it. If NATS is down, or no
service has listened to the channel yet, the messages wait in the table.

## Post list

The `posts` service has two sets of tables, one to write and one to read. This split is called CQRS (command query
responsibility segregation):

- **To write**: `posts.posts` and `posts.post_votes` hold the posts and votes. Every change starts here.
- **To read**: `posts.post_list` has one row for each post, with everything that the list shows, also the author's name.

Messages bring each change from one to the other:

1. A new post, a vote or a comment changes a row in `posts.posts` and raises its `version` by 1. The same transaction
   saves a `posts.changed` message with the whole post.
2. The message goes through a channel back to the `posts` service, which writes the row in `post_list`.
3. `posts.list` reads `post_list` and adds the votes of the signed-in user, which are different for each person.

A repeated or late message does no harm, because the service ignores a version that is older than the one in the list.

The list is normally up to date within a few milliseconds, or after about a second for a comment. The `posts` service
sends its messages at once, and doesn't wait for the next regular look at its outbox. After you submit a post, the web
app also waits until the post is in the list, for up to a second, so that you find it there. `posts.get` reads the tables for writing, so
the page of a post is always up to date. That matters because it opens right after someone submits the post.

If the list is ever wrong, for example after you changed the database by hand, run `call posts.rebuildList` in the REPL.
It writes every post to the list again and removes the ones that no longer exist, also while the app is in use.

The migration that adds the list copies the posts that exist at that moment. If the app was running then, rebuild the list
after you restart it.

When you add code that changes a post, raise its `version` and call `savePostChanged` in the same transaction. The code
is in [services/posts/post-list.ts](../services/posts/post-list.ts).

## Author names

The `posts` service keeps its own copy of every username, in the table `posts.authors`. This is a read model: a copy of
another service's data, stored for one purpose. Showing posts then needs no call to the `users` service.

1. When someone signs in for the first time, the `users` service saves the account and a `users.created` message.
2. The message goes through the channel to the `posts` service, which saves the name, also in the [post list](#post-list).

If the `posts` service is down, the message waits, and the service catches up when it runs again. Until the name arrives,
which normally takes about a second, the post list shows "unknown user".

The `comments` service has a copy too, in `comments.authors`, which works the same way.

Usernames can't change. If that becomes possible, the message needs a version, because an old name could arrive after a
newer one.

## Comment counts

The `posts` service keeps the number of comments of each post, so that the post list needs no call to `comments`. With
each new comment or reply, the `comments` service saves a `comments.created` message, and the `posts` service adds 1. The
number is normally up to date after about a second.

### Wrong comment counts

A count can become wrong, for example when a message fails too often. So the `posts` service checks up to 500 posts every
5 minutes, and logs each correction. It saves how far it has come, and starts again from the first post after the last
one. With 10,000 posts and one `posts` process, each post is checked about every 1 hour and 40 minutes. To check the next 500 posts now, run
`call posts.correctCommentCounts` in the REPL.

1. The service asks `comments` how many comments each of these posts has.
2. For a post with a different number, it gets the IDs of all its comments, saves their number as the new count, and
   records their messages as handled. A message that arrives later, even one that is sent again, then counts nothing.
3. If a message changes the count during step 2, the service leaves the post for a later check.

The check can also correct a count whose message was only a moment late, so a logged correction doesn't always mean that
a message was lost. If several processes run the `posts` service, each has its own timer, but a PostgreSQL advisory lock
lets only one check run at a time.
