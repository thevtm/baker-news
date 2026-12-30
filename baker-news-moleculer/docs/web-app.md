# Web app

Part of the documentation of [Baker News (Moleculer)](../README.md).

The web app in [web/](../web) is a TanStack Start server that joins Moleculer as another node:

```
Browser
   │  HTTP
TanStack Start server (a Moleculer node)
   │  NATS
   ├── users
   ├── posts
   └── comments
```

- **Pages** are in [web/src/routes](../web/src/routes), one file for each address. The server renders them first, then Solid
  takes over in the browser.
- **Server functions** in [web/src/server/functions.ts](../web/src/server/functions.ts) are the way from the browser to the
  services. The one exception is `/updates`, which sends [live updates](#live-updates).
- **Server-only code** is in files that end in `.server.ts`. The build fails if one would reach the browser.

The web app has its own package, because Solid needs a build step and different TypeScript settings. From the rest of the
project it imports only `moleculer.config.ts`, `services/actions.ts`, `services/vote.ts` and the `index.ts` of each
service. None of these contains code of a service or its database tables.

Node only lets names such as `#services/actions.ts` point to files of the same package, or to another package. That is why
[web/package.json](../web/package.json) has the root package, `baker-news-moleculer`, as a dependency.

TanStack Start's support for Solid 2 is still a release candidate, so those versions are pinned exactly.

Anyone can read posts and comments, but only signed-in users can submit posts, comment and vote. There are no passwords, so anyone who knows a username can sign
in with it. The session cookie is signed, which stops people from changing it to become another user.

When you sign in or out in one tab, the other tabs of the same browser load their data again, so that they show the right
user and votes. The tab sends them a message without data through a
[BroadcastChannel](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel), and each tab asks the server who is
signed in. The tabs don't reload completely, because that would lose text that you haven't sent. If something can't load, the tab keeps showing what it has, and tries
again every 5 seconds. The code is in
[web/src/components/user-changes.ts](../web/src/components/user-changes.ts).

Signing out removes the forms to submit a post or write a comment, but a form with text stays. Whoever uses the browser
next can see that text, and can send it after signing in.

A session can also end by itself while a page is open, for example because it expired. The page doesn't notice this until
you submit a post, comment or vote. It then asks you to sign in again in another tab, and keeps your text, so you can send
it afterwards.

## Broker in the browser's console

In development, every page has a `dev` object in the browser's console. The [README](../README.md#broker-in-the-browsers-console)
has examples.

- `dev.broker` has `call`, `emit` and `broadcast`, which take the same arguments as on a Moleculer broker. `emit`
  reaches one instance of each service that listens to the event, and `broadcast` reaches all of them.
- `dev.actions` has a shortcut for each action, so that the console can suggest their names.
- `dev.help()` lists the actions of the running services. It gets them from Moleculer's own action, `$node.actions`, which
  you can also call yourself. After you add an action, `dev.help()` also creates its shortcut.

A call doesn't use your session. Without a user in `meta`, it is a call from someone who is signed out.

`dev.help()` can't show everything. Patterns and functions that check a parameter don't travel between processes, so it
leaves them out. Moleculer doesn't know what data an event has: see the
`contract.ts` of the service that sends it, such as [services/posts/contract.ts](../services/posts/contract.ts).

The code is in [web/console](../web/console): the part in the browser sends each call to `/__broker`, an address of Vite's
development server. It can act as any user without signing in, so it accepts requests only from the pages of the web app,
and only from your own computer. The build contains neither part.

## Submitting a post

After someone submits a post on `/submit`, the page of that post opens, where people can comment on it. The post starts at
0 points, so in the list it can be on a later page. Other people see it when they load the list again.

## Live updates

When someone votes on a post, every open page that shows the post shows the new score. The posts keep their place until you reload.

1. The `posts` service saves the vote and broadcasts the event `posts.scoreChanged` with the full score.
2. Each web server passes it on to the pages that show the post, through `/updates`, a stream of
   [Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events).
3. The page updates the number.

Events can get lost or arrive in the wrong order. Two things make pages end up with the latest score:

- Each post has a `scoreVersion`, which goes up by 1 with every change. A page ignores a score with a lower version than
  the one it shows.
- Each connection starts with the current scores. A page disconnects while it is hidden, and connects again when it is
  visible or when the connection breaks.

If the web server itself misses an event, the page shows the old score until the next vote on that post or the next
connection.

## Comments

The `comments` service stores comments, replies and the votes on them. The page of a post, `/post/<id>`, shows them. There
are no live updates for comments: a page shows other people's new comments and votes after a reload.

Your own new comment appears at once, above the other comments with the same parent. After a reload, it is in its normal
place. The form for a new comment is only on the first page of comments, because the next pages can start in the middle
of a thread.

You can also call the actions in the REPL (`mise run repl`):

```
call comments.create --postId 1 --content "Tasty" --#user.id 1
call comments.list --postId 1
```

- `comments.list` returns pages of 100 comments. Each comment comes right before its replies, and `depth` tells how far
  to indent it. Comments with the same parent are sorted like posts: highest score first, then newest first. It reads a
  table of its own, the [comment list](messages.md#comment-list).
- `comments.create` asks the `posts` service whether the post exists. For a reply, it only checks that the parent
  comment exists.
- Votes work like those on posts, but send no live updates.

The post list also shows the number of comments of each post. See [Comment counts](messages.md#comment-counts).
