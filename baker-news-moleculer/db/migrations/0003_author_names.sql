CREATE TABLE "posts"."authors" (
	"id" integer PRIMARY KEY NOT NULL,
	"username" varchar(255) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users"."outbox" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users"."outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"channel" varchar(255) NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Accounts from before the outbox never sent a message, so save one for each. The users service sends them when it runs.
INSERT INTO "users"."outbox" ("channel", "payload")
SELECT 'users.created', jsonb_build_object('id', "id", 'username', "username") FROM "users"."users" ORDER BY "id";
