DROP INDEX "notes_owner_created_at_id";--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "created_at" SET DATA TYPE timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "notes" ALTER COLUMN "created_at" SET DEFAULT now();--> statement-breakpoint
CREATE INDEX "notes_owner_created_at_id" ON "notes" USING btree ("owner","created_at","id");