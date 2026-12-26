import type { ServiceSchema } from "moleculer";
import ApiGateway, { type ApiSettingsSchema, type IncomingRequest } from "moleculer-web";

import { type ActionContext, type ActionResult, call, type Meta } from "../actions.ts";
import { clearSessionCookie, createSessionCookie, readSession } from "./session.ts";

/** HTTP gateway. Exposes the actions that define a `rest` property under /api, and manages the session cookie. */
const ApiService: ServiceSchema<ApiSettingsSchema> = {
  name: "api",
  mixins: [ApiGateway],

  settings: {
    port: Number(process.env.PORT ?? 3000),
    routes: [
      {
        path: "/api",
        autoAliases: true,
        // Only the generated aliases are reachable, not every action by name
        mappingPolicy: "restrict",
        bodyParsers: { json: true },
        // Runs `authenticate` before each action
        authentication: true,
      },
    ],
  },

  actions: {
    /** POST /api/sign-in { "username": "alice" } */
    signIn: {
      rest: { method: "POST", basePath: "/", path: "sign-in" },
      async handler(ctx: ActionContext<"api.signIn">): ActionResult<"api.signIn"> {
        // The users service checks the input
        const user = await call(ctx, "users.signIn", { username: ctx.params.username });
        ctx.meta.$responseHeaders = { "Set-Cookie": createSessionCookie(user.id) };
        return user;
      },
    },

    /** POST /api/sign-out */
    signOut: {
      rest: { method: "POST", basePath: "/", path: "sign-out" },
      async handler(ctx: ActionContext<"api.signOut">): ActionResult<"api.signOut"> {
        ctx.meta.$responseHeaders = { "Set-Cookie": clearSessionCookie() };
        ctx.meta.$statusCode = 204;
      },
    },
  },

  methods: {
    /** Returns the user for `ctx.meta.user`, or null when signed out. An action that needs a user must check it. */
    authenticate(_ctx: unknown, _route: unknown, req: IncomingRequest): Meta["user"] {
      const session = readSession(req.headers.cookie);
      return session && { id: session.userId };
    },
  },
};

export default ApiService;
