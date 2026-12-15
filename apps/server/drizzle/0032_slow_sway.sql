ALTER TABLE "users" ADD COLUMN "mail_alerts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_seen_at" timestamp with time zone;