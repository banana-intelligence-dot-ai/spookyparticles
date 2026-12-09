CREATE TABLE "breaks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"what" text NOT NULL,
	"how_to_see" text NOT NULL,
	"noticed_by" text NOT NULL,
	"noticed_at" timestamp with time zone NOT NULL,
	"project" text,
	"check_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "breaks" ADD CONSTRAINT "breaks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breaks" ADD CONSTRAINT "breaks_check_job_id_checkin_jobs_id_fk" FOREIGN KEY ("check_job_id") REFERENCES "public"."checkin_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "breaks_user_noticed_idx" ON "breaks" USING btree ("user_id","noticed_at");