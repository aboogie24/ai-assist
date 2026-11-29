ALTER TABLE "messages" ADD COLUMN "web" jsonb;--> statement-breakpoint
ALTER TABLE "model_calls" ADD COLUMN "web_searches" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "model_calls" ADD COLUMN "web_fetches" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "model_calls" ADD COLUMN "web_log" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "web_access" boolean DEFAULT false NOT NULL;