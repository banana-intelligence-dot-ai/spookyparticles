ALTER TABLE "checkin_jobs" ADD COLUMN "fallback" jsonb;--> statement-breakpoint
CREATE TABLE "checkin_fallbacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"repo" text NOT NULL,
	"workflow" text NOT NULL,
	"ref" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"line" text,
	"started_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "checkin_fallbacks" ADD CONSTRAINT "checkin_fallbacks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_fallbacks" ADD CONSTRAINT "checkin_fallbacks_job_id_checkin_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."checkin_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_fallbacks_job_window_uq" ON "checkin_fallbacks" USING btree ("job_id","window_start");--> statement-breakpoint
CREATE INDEX "checkin_fallbacks_status_idx" ON "checkin_fallbacks" USING btree ("status","started_at");
