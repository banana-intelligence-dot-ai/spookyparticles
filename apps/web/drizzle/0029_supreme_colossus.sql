CREATE TABLE "quiet_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "quiet_windows_reason_check" CHECK (char_length("quiet_windows"."reason") between 1 and 120)
);
--> statement-breakpoint
CREATE INDEX "quiet_windows_user_starts_idx" ON "quiet_windows" USING btree ("user_id","starts_at");