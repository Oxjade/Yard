CREATE TABLE "courier_topup_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"destination_id" text,
	"bank_code" text,
	"bank_name" text,
	"account_last4" text,
	"account_name" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_topup_settings_id_ck" CHECK (id = 'default'),
	CONSTRAINT "courier_topup_settings_last4_ck" CHECK (account_last4 is null or account_last4 ~ '^[0-9]{4}$'),
	CONSTRAINT "courier_topup_settings_enabled_ck" CHECK (not enabled or destination_id is not null)
);
--> statement-breakpoint
CREATE TABLE "courier_topups" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"order_ref_id" text NOT NULL,
	"brand_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"currency" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"fee_minor" bigint NOT NULL,
	"reference" text NOT NULL,
	"destination_id" text NOT NULL,
	"payout_id" text,
	"status" text DEFAULT 'creating' NOT NULL,
	"provider_status" text,
	"failure_reason" text,
	"send_attempts" integer DEFAULT 0 NOT NULL,
	"day" date NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	CONSTRAINT "courier_topups_status_ck" CHECK (status in ('creating', 'unknown', 'pending', 'processing', 'completed', 'failed', 'needs_review')),
	CONSTRAINT "courier_topups_amounts_ck" CHECK (amount_minor > 0 and fee_minor >= 0 and attempt >= 1 and send_attempts >= 0),
	CONSTRAINT "courier_topups_reference_ck" CHECK (reference ~ '^[A-Za-z0-9._-]{1,100}$'),
	CONSTRAINT "courier_topups_reason_len_ck" CHECK (failure_reason is null or length(failure_reason) <= 300)
);
--> statement-breakpoint
ALTER TABLE "courier_events" DROP CONSTRAINT "courier_events_kind_ck";--> statement-breakpoint
ALTER TABLE "courier_shipments" DROP CONSTRAINT "courier_shipments_status_ck";--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_kind_ck";--> statement-breakpoint
ALTER TABLE "ledger_transactions" DROP CONSTRAINT "ledger_transactions_kind_ck";--> statement-breakpoint
ALTER TABLE "ledger_order_money" ADD COLUMN "courier_handling_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "courier_topups" ADD CONSTRAINT "courier_topups_shipment_id_courier_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."courier_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_topups" ADD CONSTRAINT "courier_topups_order_ref_id_order_refs_id_fk" FOREIGN KEY ("order_ref_id") REFERENCES "public"."order_refs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_topups" ADD CONSTRAINT "courier_topups_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "courier_topups_reference_ux" ON "courier_topups" USING btree ("reference");--> statement-breakpoint
CREATE UNIQUE INDEX "courier_topups_shipment_attempt_ux" ON "courier_topups" USING btree ("shipment_id","attempt");--> statement-breakpoint
CREATE INDEX "courier_topups_status_ix" ON "courier_topups" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "courier_topups_day_ix" ON "courier_topups" USING btree ("day");--> statement-breakpoint
CREATE INDEX "courier_topups_created_ix" ON "courier_topups" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "courier_events" ADD CONSTRAINT "courier_events_kind_ck" CHECK (kind in ('webhook', 'quote_failed', 'book_failed', 'track_failed', 'wallet_failed', 'price_over_cap', 'wallet_low', 'unmatched', 'topup_failed'));--> statement-breakpoint
ALTER TABLE "courier_shipments" ADD CONSTRAINT "courier_shipments_status_ck" CHECK (status in ('booking', 'booked', 'in_transit', 'delivered', 'cancelled', 'failed', 'needs_review', 'funding'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_kind_ck" CHECK (kind in ('brand_pending', 'brand_available', 'brand_reserve', 'brand_payout_hold', 'platform_commission', 'platform_adjustments', 'provider_clearing', 'shipping_collected', 'shipping_spent', 'courier_wallet', 'vat_payable', 'platform_service_fees', 'platform_courier_handling', 'courier_transfer_fees'));--> statement-breakpoint
ALTER TABLE "ledger_order_money" ADD CONSTRAINT "ledger_order_money_handling_ck" CHECK (courier_handling_minor between 0 and courier_shipping_minor);--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_kind_ck" CHECK (kind in ('payment_captured', 'refund', 'order_completed', 'reserve_released', 'payout_requested', 'payout_cancelled', 'payout_rejected', 'payout_paid', 'payout_failed', 'payout_reversed', 'adjustment', 'courier_booked', 'courier_topup'));