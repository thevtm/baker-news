# Dependency graph

Part of the documentation of [Baker News (Moleculer)](../README.md).

```sh
mise run dependency-graph
```

This creates `dependency-graph/graph.html`, a page that shows which files depend on each other, and prints its address.
Open it in your browser. It reads the code as it is now, committed or not. Run the task again after a change, and reload
the page. Git ignores the page. The task doesn't need PostgreSQL, NATS, Podman or Docker.

Click a file to see what it imports, and which files import it, directly or through others. So you can check what a
change could affect.

## What the arrows mean

- **Blue**: a file imports another. A dashed line means that it imports only types, so nothing is left of it when the
  code runs. `import { type A }` is not one of these, because Node still runs the imported file.
- **Pink**: a file calls an action, or sends an event or a [stored message](messages.md), and another one handles it.
  These links are not imports, so the task finds them by name.

The task finds the pink links like this:

1. It reads the names from the `contract.ts` of each service, from the interfaces with names that end in `Actions`,
   `Events` or `Messages`, such as `PostsActions` in [services/posts/contract.ts](../services/posts/contract.ts).
2. For an action, it looks for its name as an argument of any function. For an event or a message, it looks for the
   `broadcast` and `saveMessages` helpers.
3. It connects them to the service that has an action, an event or a channel with that name.

It also connects an address that the browser opens with `fetch` or `EventSource` to the file that handles it, with `createFileRoute` or with `use` of the development server.

## What it can't show

It doesn't see a name that is put together while the code runs. An event ends at the service that receives it, such as
the one in `web/src/server/broker.server.ts`, and not at the code that gets it from there. If no file handles a name, or an imported file doesn't
exist, the task prints a warning. The links are between files, not between functions.

A new folder appears by itself, in the column of the folder above it. To give it another place, change `COLUMNS` in
[dependency-graph/page.ts](../dependency-graph/page.ts).
