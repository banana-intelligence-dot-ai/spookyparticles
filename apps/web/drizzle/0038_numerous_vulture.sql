CREATE TABLE "checkin_count_buckets" (
	"job_id" uuid NOT NULL REFERENCES "public"."checkin_jobs"("id") ON DELETE cascade,
	"bucket_at" timestamp with time zone NOT NULL,
	"ok_total" bigint DEFAULT 0 NOT NULL,
	"failed_total" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_threshold" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_min_attempts" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_breached" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_breached_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "fail_rate_reason" text;--> statement-breakpoint
ALTER TABLE "unclaimed_checkins" ADD COLUMN "ok_total" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "unclaimed_checkins" ADD COLUMN "failed_total" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_count_buckets_job_hour_uq" ON "checkin_count_buckets" USING btree ("job_id","bucket_at");--> statement-breakpoint
CREATE INDEX "checkin_count_buckets_bucket_idx" ON "checkin_count_buckets" USING btree ("bucket_at");
