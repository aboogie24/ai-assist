ALTER TABLE "files" ADD COLUMN "learned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "learned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD COLUMN "subject" text DEFAULT 'You' NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD COLUMN "sensitivity" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD COLUMN "quote" text DEFAULT '' NOT NULL;