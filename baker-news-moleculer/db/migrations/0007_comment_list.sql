CREATE TABLE "comments"."comment_list" (
	"comment_id" integer PRIMARY KEY NOT NULL,
	"post_id" integer NOT NULL,
	"parent_id" integer,
	"author_id" integer NOT NULL,
	"author_name" varchar(255),
	"content" varchar(2000) NOT NULL,
	"score" integer NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comments"."comments" ADD COLUMN "version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "comment_list_threads_idx" ON "comments"."comment_list" USING btree ("post_id","score" DESC NULLS FIRST,"created_at" DESC NULLS FIRST,"comment_id" DESC NULLS FIRST,"parent_id");--> statement-breakpoint
CREATE INDEX "comment_list_author_id_idx" ON "comments"."comment_list" USING btree ("author_id");
--> statement-breakpoint
-- Comments that already exist. Messages have dates in milliseconds, so the list has too.
INSERT INTO "comments"."comment_list" ("comment_id", "post_id", "parent_id", "author_id", "author_name", "content", "score", "version", "created_at")
SELECT c."id", c."post_id", c."parent_id", c."author_id", a."username", c."content", c."score", c."version", date_trunc('milliseconds', c."created_at")
FROM "comments"."comments" c LEFT JOIN "comments"."authors" a ON a."id" = c."author_id";
