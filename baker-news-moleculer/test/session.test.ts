import assert from "node:assert/strict";
import { test } from "node:test";

import { clearSessionCookie, createSessionCookie, readSession } from "../web/src/server/session.server.ts";

const DAY = 24 * 60 * 60 * 1000;
const cookiePair = (setCookie: string) => setCookie.split(";")[0]!;

test("reads the session back, also among other cookies", () => {
  const cookie = cookiePair(createSessionCookie(42));
  assert.equal(readSession(cookie)?.userId, 42);
  assert.equal(readSession(`theme=dark; ${cookie}; lang=en`)?.userId, 42);
});

test("rejects a changed session", () => {
  const [name, value] = cookiePair(createSessionCookie(42)).split("=") as [string, string];
  const [, signature] = value.split(".");
  const forged = Buffer.from(JSON.stringify({ userId: 1, expiresAt: Date.now() + DAY })).toString("base64url");
  assert.equal(readSession(`${name}=${forged}.${signature}`), null);
  assert.equal(readSession(`${name}=${forged}.`), null);
  assert.equal(readSession(`${name}=${forged}`), null);
});

test("a session expires after 30 days", () => {
  const cookie = cookiePair(createSessionCookie(42));
  assert.equal(readSession(cookie, Date.now() + 29 * DAY)?.userId, 42);
  assert.equal(readSession(cookie, Date.now() + 31 * DAY), null);
});

test("no session when signed out", () => {
  assert.equal(readSession(undefined), null);
  assert.equal(readSession(cookiePair(clearSessionCookie())), null);
});
