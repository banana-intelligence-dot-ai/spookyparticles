ALTER TABLE "checkin_jobs" ADD COLUMN "factory" text;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "metric_name" text;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "input_tokens" integer;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "output_tokens" integer;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "estimated_usd" double precision;--> statement-breakpoint
ALTER TABLE "checkin_pings" ADD COLUMN "trace_id" text;