ALTER TABLE "checkin_jobs" ADD COLUMN "value_mode" text DEFAULT 'total' NOT NULL;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "value_cap" double precision;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "value_reset" text;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "daily_threshold" double precision;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "milestone" double precision;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "value" double precision;