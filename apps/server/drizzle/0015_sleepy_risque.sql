ALTER TABLE "entities" ADD COLUMN "always_allow" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "withheld_topics" jsonb DEFAULT '[]'::jsonb NOT NULL;