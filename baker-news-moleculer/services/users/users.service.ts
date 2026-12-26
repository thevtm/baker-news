import { inArray, sql } from "drizzle-orm";
import type { ServiceSchema } from "moleculer";

import { DatabaseMixin, type DatabaseSettings, type DatabaseVars } from "../../db/mixin.ts";
import type { ActionContext, ActionResult } from "../actions.ts";
import { users } from "./schema.ts";

const publicColumns = { id: users.id, username: users.username };

/** User accounts. */
const UsersService: ServiceSchema<DatabaseSettings, object, DatabaseVars> = {
  name: "users",
  mixins: [DatabaseMixin],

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
        const create = async () => {
          const values = { username, role: "user" } as const;
          const [user] = await this.db.insert(users).values(values).onConflictDoNothing().returning(publicColumns);
          return user;
        };

        // `create` returns nothing if another request has just created the same user, so look again
        const user = (await find()) ?? (await create()) ?? (await find());
        if (!user) throw new Error(`Could not find or create the user ${username}`);
        return user;
      },
    },

    /** Finds users by ID, in any order. Used by other services to show names. */
    getMany: {
      params: { ids: { type: "array", items: "number|integer" } },
      handler(ctx: ActionContext<"users.getMany">): ActionResult<"users.getMany"> {
        return this.db.select(publicColumns).from(users).where(inArray(users.id, ctx.params.ids)).execute();
      },
    },
  },
};

export default UsersService;
