import assert from "node:assert/strict";
import type { AddressInfo, Server } from "node:net";
import { after, before, test } from "node:test";

import type { ServiceBroker, ServiceSchema } from "moleculer";

import ApiService from "../services/api/api.service.ts";
import PostsService from "../services/posts/posts.service.ts";
import UsersService from "../services/users/users.service.ts";
import { addPost, startBroker } from "./helpers/broker.ts";
import { createTestDatabase } from "./helpers/database.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let broker: ServiceBroker;
let url: string;

before(async () => {
  database = await createTestDatabase();

  // The gateway adds the `rest` routes shortly after startup, then broadcasts this event
  const routesReady = Promise.withResolvers<void>();
  const listener: ServiceSchema = {
    name: "listener",
    events: { "$api.aliases.regenerated": () => routesReady.resolve() },
  };

  const api = { ...ApiService, settings: { ...ApiService.settings, port: 0 } };
  broker = await startBroker(database.url, api, PostsService, UsersService, listener);
  await routesReady.promise;

  const { server } = broker.getLocalService("api") as unknown as { server: Server };
  url = `http://localhost:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
  await broker?.stop();
  await database?.drop();
});

const send = (method: string, path: string, body: object = {}, cookie = "") =>
  fetch(url + path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });

test("sign in, vote, see the vote and sign out", async () => {
  const signIn = await send("POST", "/sign-in", { username: "alice" });
  assert.equal(signIn.status, 200);
  const alice = (await signIn.json()) as { id: number; username: string };
  assert.equal(alice.username, "alice");
  const setCookie = signIn.headers.get("Set-Cookie")!;
  assert.match(setCookie, /HttpOnly; SameSite=Lax/);
  const cookie = setCookie.split(";")[0]!;

  const id = await addPost(database.db, { authorId: alice.id, createdAt: new Date("2026-01-01") });
  const vote = await send("PUT", `/posts/${id}/vote`, { vote: "up" }, cookie);
  assert.equal(vote.status, 200);
  assert.deepEqual(await vote.json(), { id, score: 1, vote: "up" });

  const list = await fetch(`${url}/posts?page=1`, { headers: { Cookie: cookie } });
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), {
    posts: [
      {
        id,
        title: "A post",
        url: "https://example.com",
        score: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        author: alice,
        vote: "up",
      },
    ],
    page: 1,
    hasMore: false,
  });

  const signOut = await send("POST", "/sign-out", {}, cookie);
  assert.equal(signOut.status, 204);
  assert.match(signOut.headers.get("Set-Cookie")!, /baker_news_session=; .*Max-Age=0/);
});

test("signed-out users can read but not vote", async () => {
  const id = await addPost(database.db);
  assert.equal((await fetch(`${url}/posts`)).status, 200);
  // The body can't say who the user is
  const vote = await send("PUT", `/posts/${id}/vote`, { vote: "up", user: { id: 1 }, meta: { user: { id: 1 } } });
  assert.equal(vote.status, 401);
});

test("rejects invalid input", async () => {
  assert.equal((await send("POST", "/sign-in")).status, 422);
  assert.equal((await fetch(`${url}/posts?page=0`)).status, 422);
  assert.equal((await fetch(`${url}/posts?page=abc`)).status, 422);
  assert.equal((await send("PUT", "/posts/1/vote", { vote: "sideways" })).status, 422);
  assert.equal((await send("PUT", "/posts/99999999999/vote", { vote: "up" })).status, 422);
});

test("actions are not reachable by name", async () => {
  assert.equal((await send("POST", "/users/signIn", { username: "bob" })).status, 404);
  assert.equal((await send("POST", "/users/getMany", { ids: [1] })).status, 404);
});
