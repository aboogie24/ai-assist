CREATE TABLE "memory_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"fact_ids" jsonb NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"found_by" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"applied" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_tidy_day" text;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "memory_suggestions_key_idx" ON "memory_suggestions" USING btree ("user_id","key");--> statement-breakpoint
CREATE INDEX "memory_suggestions_open_idx" ON "memory_suggestions" USING btree ("user_id","status");