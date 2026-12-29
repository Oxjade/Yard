ALTER TABLE "email_outbox" ADD COLUMN "problem" text;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "refusals" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "studio_push_preferences" ADD COLUMN "orders_email" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "order_states_paid_ix" ON "order_states" USING btree ("paid_at") WHERE paid_at is not null;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_problem_ck" CHECK (problem is null or problem in ('address', 'content', 'account', 'sender', 'quota', 'busy'));--> statement-breakpoint
-- From here on every paid order's messages are checked and written if missing (src/server/orders/order-alerts.ts). Orders paid before this moment are left alone: nobody is told about an old order again.
INSERT INTO "app_meta" ("key", "value") VALUES ('order_alerts_since', to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) ON CONFLICT ("key") DO NOTHING;
