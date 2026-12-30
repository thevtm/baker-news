CREATE TABLE "posts"."post_list" (
	"post_id" integer PRIMARY KEY NOT NULL,
	"title" varchar(255) NOT NULL,
	"url" varchar(2048) NOT NULL,
	"author_id" integer NOT NULL,
	"author_name" varchar(255),
	"score" integer NOT NULL,
	"score_version" integer NOT NULL,
	"comment_count" integer NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts"."outbox" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "posts"."outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"channel" varchar(255) NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "posts"."posts_top_idx";--> statement-breakpoint
ALTER TABLE "posts"."posts" ADD COLUMN "version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "post_list_top_idx" ON "posts"."post_list" USING btree ("score" DESC NULLS FIRST,"created_at" DESC NULLS FIRST,"post_id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "post_list_nameless_idx" ON "posts"."post_list" USING btree ("author_id") WHERE "posts"."post_list"."author_name" is null;
--> statement-breakpoint
-- Posts that already exist. Messages have dates in milliseconds, so the list has too.
INSERT INTO "posts"."post_list" ("post_id", "title", "url", "author_id", "author_name", "score", "score_version", "comment_count", "version", "created_at")
SELECT p."id", p."title", p."url", p."author_id", a."username", p."score", p."score_version", p."comment_count", p."version", date_trunc('milliseconds', p."created_at")
FROM "posts"."posts" p LEFT JOIN "posts"."authors" a ON a."id" = p."author_id";
