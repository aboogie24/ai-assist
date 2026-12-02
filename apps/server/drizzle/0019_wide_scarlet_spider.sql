ALTER TABLE "items" ADD COLUMN "terms" text[];--> statement-breakpoint
CREATE INDEX "items_terms_idx" ON "items" USING gin ("terms");