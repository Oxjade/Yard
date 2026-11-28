ALTER TABLE "checkouts" DROP CONSTRAINT "checkouts_amounts_ck";--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_kind_ck";--> statement-breakpoint
ALTER TABLE "order_refs" ADD COLUMN "vat_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_refs" ADD COLUMN "vat_rate_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_refs" ADD COLUMN "service_fee_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "vat_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "vat_rate_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "service_fee_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_refunds" ADD COLUMN "vat_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_order_money" ADD COLUMN "vat_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_order_money" ADD COLUMN "vat_refunded_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_order_money" ADD COLUMN "service_fee_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_order_money" ADD COLUMN "service_fee_refunded_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_amounts_ck" CHECK (subtotal_minor >= 0 and shipping_minor >= 0 and vat_minor >= 0 and service_fee_minor >= 0 and total_minor = subtotal_minor + shipping_minor + vat_minor + service_fee_minor);--> statement-breakpoint
ALTER TABLE "order_refunds" ADD CONSTRAINT "order_refunds_vat_ck" CHECK (vat_minor between 0 and amount_minor);--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_kind_ck" CHECK (kind in ('brand_pending', 'brand_available', 'brand_reserve', 'brand_payout_hold', 'platform_commission', 'platform_adjustments', 'provider_clearing', 'shipping_collected', 'shipping_spent', 'courier_wallet', 'vat_payable', 'platform_service_fees'));--> statement-breakpoint
ALTER TABLE "ledger_order_money" ADD CONSTRAINT "ledger_order_money_charges_ck" CHECK (vat_minor >= 0 and service_fee_minor >= 0 and courier_shipping_minor + vat_minor + service_fee_minor <= gross_minor and vat_refunded_minor between 0 and vat_minor and service_fee_refunded_minor between 0 and service_fee_minor);