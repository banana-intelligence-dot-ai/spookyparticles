CREATE TABLE "checkin_ping_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ping_id" uuid NOT NULL,
	"source" text NOT NULL,
	"matched_by" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"cache_read_tokens" integer NOT NULL,
	"cache_write_tokens" integer NOT NULL,
	"estimated_usd" double precision,
	"session_ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "checkin_ping_usage" ADD CONSTRAINT "checkin_ping_usage_ping_id_checkin_pings_id_fk" FOREIGN KEY ("ping_id") REFERENCES "public"."checkin_pings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_ping_usage_ping_source_uq" ON "checkin_ping_usage" USING btree ("ping_id","source");
