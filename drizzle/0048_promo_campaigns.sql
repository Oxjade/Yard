CREATE TABLE "promo_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"url" text DEFAULT '/' NOT NULL,
	"audience" text DEFAULT 'opted_in' NOT NULL,
	"city" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"send_at" timestamp with time zone,
	"send_key" text,
	"confirmed_count" integer,
	"test_key" text,
	"queued_count" integer,
	"queued_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"sent_count" integer,
	"skipped_count" integer,
	"skipped_reasons" jsonb,
	"created_by" text,
	"created_by_name" text,
	"updated_by" text,
	"updated_by_name" text,
	"sent_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_campaigns_status_ck" CHECK (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled')),
	CONSTRAINT "promo_campaigns_audience_ck" CHECK (audience in ('opted_in', 'city')),
	CONSTRAINT "promo_campaigns_text_len_ck" CHECK (length(title) <= 50 and length(body) <= 140 and length(url) <= 500),
	CONSTRAINT "promo_campaigns_queued_ck" CHECK ((status in ('sending', 'sent')) = (queued_count is not null)),
	CONSTRAINT "promo_campaigns_send_at_ck" CHECK ((status = 'draft') = (send_at is null))
);
--> statement-breakpoint
ALTER TABLE "promo_campaigns" ADD CONSTRAINT "promo_campaigns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_campaigns" ADD CONSTRAINT "promo_campaigns_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "promo_campaigns_status_ix" ON "promo_campaigns" USING btree ("status","send_at");--> statement-breakpoint
CREATE INDEX "promo_campaigns_updated_ix" ON "promo_campaigns" USING btree ("updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "promo_pushes_campaign_ix" ON "promo_pushes" USING btree ("dedupe_key") WHERE kind = 'campaign';--> statement-breakpoint
CREATE INDEX "promo_pushes_created_ix" ON "promo_pushes" USING btree ("created_at");