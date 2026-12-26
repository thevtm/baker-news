CREATE SCHEMA "users";
--> statement-breakpoint
CREATE TYPE "users"."user_roles" AS ENUM('guest', 'user', 'admin');--> statement-breakpoint
CREATE TABLE "users"."users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users"."users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"username" varchar(255) NOT NULL,
	"role" "users"."user_roles" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_idx" ON "users"."users" USING btree (lower("username"));