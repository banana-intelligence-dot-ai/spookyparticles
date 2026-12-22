CREATE TABLE "public_status_pages" (
	"user_id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "public_status_pages_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "public_status_enabled" boolean;--> statement-breakpoint
ALTER TABLE "checkin_jobs" ADD COLUMN "public_status_slug" text;--> statement-breakpoint
ALTER TABLE "public_status_pages" ADD CONSTRAINT "public_status_pages_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_jobs_public_status_slug_uq" ON "checkin_jobs" USING btree ("public_status_slug");