import { inArray, sql } from "drizzle-orm";
import type { ServiceSchema } from "moleculer";
import invariant from "tiny-invariant";

import type { DatabaseSettings } from "#db/mixin.ts";
import { type OutboxVars, OutboxWriterMixin, saveMessages } from "#db/outbox.ts";
import { type ActionContext, type ActionResult, broadcast } from "#services/actions.ts";

import { users, usersOutbox } from "./schema.ts";

const MAX_INTEGER = 2 ** 31 - 1; // of a PostgreSQL integer

const publicColumns = { id: users.id, username: users.username };

/** User accounts. Answers requests, and leaves the work in the background to the `users--worker` service. */
const UsersService: ServiceSchema<DatabaseSettings, object, OutboxVars> = {
  name: "users",
  mixins: [OutboxWriterMixin((broker) => broadcast(broker, "users.messagesSaved", {}))],

  actions: {
    /** Finds a user by name, or creates the account if the name is new. There are no passwords. */
    signIn: {
      params: {
        username: { type: "string", trim: true, min: 3, max: 32, pattern: /^[a-zA-Z0-9_.-]+$/ },
      },
      async handler(ctx: ActionContext<"users.signIn">): ActionResult<"users.signIn"> {
        const { username } = ctx.params;

        const find = async () => {
          const sameName = sql`lower(${users.username}) = lower(${username})`;
          const [user] = await this.db.select(publicColumns).from(users).where(sameName);
          return user;
        };
        const create = () =>
          this.outbox.transaction(async (tx) => {
            const values = { username, role: "user" } as const;
            const created = await tx.insert(users).values(values).onConflictDoNothing().returning(publicColumns);
            await saveMessages(tx, usersOutbox, "users.created", created);
            return created[0];
          });

        // `create` returns nothing if another request has just created the same user, so look again
        const user = (await find()) ?? (await create()) ?? (await find());
        invariant(user, `Could not find or create the user ${username}`);
        return user;
      },
    },

    /** Finds users by ID, in any order. Used by other services to show names. */
    getMany: {
      params: {
        ids: { type: "array", max: 1_000, items: { type: "number", integer: true, min: 1, max: MAX_INTEGER } },
      },
      handler(ctx: ActionContext<"users.getMany">): ActionResult<"users.getMany"> {
        return this.db.select(publicColumns).from(users).where(inArray(users.id, ctx.params.ids)).execute();
      },
    },
  },
};

export default UsersService;
