import { sql } from "drizzle-orm";
import { integer, pgSchema, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

import { outboxTable } from "../../db/outbox.ts";

/** Tables of the users service and its worker. Other services must call its actions instead of reading these. */
export const usersSchema = pgSchema("users");

export const userRoles = usersSchema.enum("user_roles", ["guest", "user", "admin"]);

export const users = usersSchema.table(
  "users",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    username: varchar({ length: 255 }).notNull(),
    role: userRoles().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Usernames are unique whatever their letter case
  (table) => [uniqueIndex("users_username_idx").on(sql`lower(${table.username})`)],
);

/** Messages of the users service that wait to be sent. */
export const usersOutbox = outboxTable(usersSchema);
