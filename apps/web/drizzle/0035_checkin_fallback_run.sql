ALTER TABLE "checkin_fallbacks" ADD COLUMN "run_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_fallbacks_run_uq" ON "checkin_fallbacks" USING btree ("repo","workflow","run_id");
