ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_window" text;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "last_ok" integer;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "last_failed" integer;