CREATE TABLE "promo_pushes" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"url" text NOT NULL,
	"subject" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"send_after" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"skipped_at" timestamp with time zone,
	"skipped_reason" text,
	CONSTRAINT "promo_pushes_kind_ck" CHECK (kind in ('new_from_follows', 'drop_announced', 'saved_low_stock', 'cart_reminder', 'weekly_picks', 'come_back', 'charts', 'campaign')),
	CONSTRAINT "promo_pushes_skipped_reason_ck" CHECK (skipped_reason in ('stale', 'opted_out', 'account', 'cap_24h', 'cap_7d', 'no_longer_true')),
	CONSTRAINT "promo_pushes_skipped_ck" CHECK ((skipped_reason is null) = (skipped_at is null)),
	CONSTRAINT "promo_pushes_done_ck" CHECK (sent_at is null or skipped_reason is null),
	CONSTRAINT "promo_pushes_url_ck" CHECK (url like '/%' and url not like '//%' and length(url) <= 500),
	CONSTRAINT "promo_pushes_text_len_ck" CHECK (length(title) between 1 and 160 and length(body) <= 300 and length(dedupe_key) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "inapp_offers" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "offers_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "offers_consent_source" text;--> statement-breakpoint
ALTER TABLE "promo_pushes" ADD CONSTRAINT "promo_pushes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "promo_pushes_user_dedupe_ux" ON "promo_pushes" USING btree ("user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "promo_pushes_due_ix" ON "promo_pushes" USING btree ("send_after") WHERE sent_at is null and skipped_reason is null;--> statement-breakpoint
CREATE INDEX "promo_pushes_user_sent_ix" ON "promo_pushes" USING btree ("user_id","sent_at") WHERE sent_at is not null;--> statement-breakpoint
CREATE INDEX "promo_pushes_user_kind_ix" ON "promo_pushes" USING btree ("user_id","kind","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_offers_source_ck" CHECK (offers_consent_source in ('settings', 'prompt', 'web'));--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_offers_consent_ck" CHECK (inapp_offers = (offers_consent_at is not null and offers_consent_source is not null));