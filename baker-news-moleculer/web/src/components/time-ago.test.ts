import assert from "node:assert/strict";
import { test } from "node:test";

import { timeAgo } from "./time-ago.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test("describes a time in the largest unit that fits, rounded down", () => {
  const now = Date.parse("2026-06-15T12:00:00Z");
  const ago = (milliseconds: number) => timeAgo(new Date(now - milliseconds).toISOString(), now);
  assert.equal(ago(-5 * SECOND), "just now"); // the clocks of two computers can differ
  assert.equal(ago(59 * SECOND), "just now");
  assert.equal(ago(MINUTE), "1 minute ago");
  assert.equal(ago(HOUR - SECOND), "59 minutes ago");
  assert.equal(ago(HOUR), "1 hour ago");
  assert.equal(ago(DAY - SECOND), "23 hours ago");
  assert.equal(ago(DAY), "1 day ago");
  assert.equal(ago(30 * DAY), "1 month ago");
  assert.equal(ago(2 * 365 * DAY), "2 years ago");
});
