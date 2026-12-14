CREATE TYPE "public"."failure_kind" AS ENUM('rejected', 'not_connected', 'gave_up', 'missed', 'uncertain');--> statement-breakpoint
ALTER TABLE "publication_variants" ADD COLUMN "failure_kind" "failure_kind";--> statement-breakpoint
ALTER TABLE "publication_variants" ADD COLUMN "attempt_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "publication_variants" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "publication_variants" ADD COLUMN "publish_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "publication_variants" ADD COLUMN "provider_checkpoint" jsonb;