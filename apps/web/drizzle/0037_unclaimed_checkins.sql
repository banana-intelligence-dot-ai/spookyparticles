CREATE TABLE "unclaimed_checkins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token" text NOT NULL,
	"claim_code_hash" text NOT NULL,
	"name" text NOT NULL,
	"period_minutes" integer NOT NULL,
	"grace_minutes" integer NOT NULL,
	"schedule" text,
	"time_zone" text,
	"client" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ping_count" integer DEFAULT 0 NOT NULL,
	"day_pings" integer DEFAULT 0 NOT NULL,
	"day_started_at" timestamp with time zone,
	"last_ping_at" timestamp with time zone,
	"last_ping_kind" text,
	"claimed_at" timestamp with time zone,
	"claimed_by" text,
	"claimed_job_id" uuid
);
--> statement-breakpoint
ALTER TABLE "unclaimed_checkins" ADD CONSTRAINT "unclaimed_checkins_claimed_by_user_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unclaimed_checkins" ADD CONSTRAINT "unclaimed_checkins_claimed_job_id_checkin_jobs_id_fk" FOREIGN KEY ("claimed_job_id") REFERENCES "public"."checkin_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "unclaimed_checkins_token_uq" ON "unclaimed_checkins" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "unclaimed_checkins_claim_code_hash_uq" ON "unclaimed_checkins" USING btree ("claim_code_hash");--> statement-breakpoint
CREATE INDEX "unclaimed_checkins_expires_idx" ON "unclaimed_checkins" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "unclaimed_checkins_created_idx" ON "unclaimed_checkins" USING btree ("created_at");