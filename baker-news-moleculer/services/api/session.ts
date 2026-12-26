import { createHmac, timingSafeEqual } from "node:crypto";

const COOKIE_NAME = "baker_news_session";
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Anyone who knows the secret can sign in as any user, so the default is only for development. */
const secret = process.env.SESSION_SECRET ?? "development-secret";

if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET) {
  throw new Error("Set SESSION_SECRET in production");
}

export type Session = { userId: number; expiresAt: number };

const sign = (payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");

function setCookie(value: string, maxAge: number) {
  return `${COOKIE_NAME}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`;
}

/** Returns a `Set-Cookie` header that signs a user in. The user can read the session but can't change it. */
export function createSessionCookie(userId: number, now = Date.now()) {
  const session: Session = { userId, expiresAt: now + MAX_AGE_SECONDS * 1000 };
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return setCookie(`${payload}.${sign(payload)}`, MAX_AGE_SECONDS);
}

/** Returns a `Set-Cookie` header that signs the user out. */
export function clearSessionCookie() {
  return setCookie("", 0);
}

/** Reads the session from a `Cookie` header. Returns null if it is missing, changed or expired. */
export function readSession(cookieHeader: string | undefined, now = Date.now()): Session | null {
  const cookie = cookieHeader?.split("; ").find((pair) => pair.startsWith(`${COOKIE_NAME}=`));
  const [payload, signature] = cookie?.slice(COOKIE_NAME.length + 1).split(".") ?? [];
  if (!payload || !signature) return null;

  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  const session = JSON.parse(Buffer.from(payload, "base64url").toString()) as Session;
  return session.expiresAt > now ? session : null;
}
