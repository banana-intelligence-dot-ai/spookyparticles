ALTER TABLE "alert_settings" ADD COLUMN "notify_level" text DEFAULT 'needs_me' NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_settings" ADD COLUMN "account_email" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_settings" ADD COLUMN "digest" boolean DEFAULT false NOT NULL;