CREATE TABLE "posts"."comment_count_progress" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"last_post_id" integer NOT NULL,
	CONSTRAINT "comment_count_progress_one_row" CHECK ("posts"."comment_count_progress"."id")
);
