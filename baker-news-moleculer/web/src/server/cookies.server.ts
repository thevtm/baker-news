import { getRequestHeader, setResponseHeader } from "@tanstack/solid-start/server";

import { clearSessionCookie, createSessionCookie, readSession } from "./session.server.ts";

/** Returns the session of the current request, or null when signed out. */
export const getSession = () => readSession(getRequestHeader("Cookie"));

/** Signs the user in from the next request on. */
export const startSession = (userId: number) => setResponseHeader("Set-Cookie", createSessionCookie(userId));

/** Signs the user out from the next request on. */
export const endSession = () => setResponseHeader("Set-Cookie", clearSessionCookie());
