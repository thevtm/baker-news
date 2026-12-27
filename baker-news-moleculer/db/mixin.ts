import type { ServiceSchema, ServiceSettingSchema } from "moleculer";

import { connect, type Database, databaseUrl } from "./index.ts";

export type DatabaseSettings = ServiceSettingSchema & { databaseUrl: string };
export type DatabaseVars = { db: Database };

const mixin: Partial<ServiceSchema<DatabaseSettings, object, DatabaseVars>> = {
  settings: {
    databaseUrl,
    // Moleculer sends the settings to every node, except the ones listed here
    $secureSettings: ["databaseUrl"],
  },

  created() {
    this.db = connect(this.settings.databaseUrl);
    // Without a listener, losing an idle connection would crash the process. The pool replaces it by itself.
    this.db.$client.on("error", (error) => this.logger.warn("Lost a database connection:", error.message));
  },

  async stopped() {
    // Ctrl+C in watch mode reaches this process twice, but a pool can only be closed once
    if (!this.db.$client.ending) await this.db.$client.end();
  },
};

/** Gives a service a database connection pool as `this.db`, open for as long as the service runs. */
export const DatabaseMixin = mixin as Partial<ServiceSchema>;
