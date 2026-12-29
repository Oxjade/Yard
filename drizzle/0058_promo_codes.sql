CREATE TABLE "promo_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"brand_id" text NOT NULL,
	"code" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"discount_type" text NOT NULL,
	"value" integer NOT NULL,
	"currency" text NOT NULL,
	"scope" text DEFAULT 'all' NOT NULL,
	"collection_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"product_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"usage_limit" integer,
	"once_per_customer" boolean DEFAULT false NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_codes_discount_type_ck" CHECK (discount_type in ('percentage', 'fixed')),
	CONSTRAINT "promo_codes_scope_ck" CHECK (scope in ('all', 'collection', 'products')),
	CONSTRAINT "promo_codes_code_ck" CHECK (code ~ '^[A-Z0-9]{3,20}$'),
	CONSTRAINT "promo_codes_value_ck" CHECK (value > 0 and (discount_type <> 'percentage' or value <= 90)),
	CONSTRAINT "promo_codes_limit_ck" CHECK (usage_limit is null or usage_limit > 0),
	CONSTRAINT "promo_codes_dates_ck" CHECK (ends_on is null or ends_on >= starts_on),
	CONSTRAINT "promo_codes_note_ck" CHECK (length(note) <= 80)
);
--> statement-breakpoint
CREATE TABLE "promo_uses" (
	"id" text PRIMARY KEY NOT NULL,
	"promo_id" text NOT NULL,
	"brand_id" text NOT NULL,
	"user_id" text NOT NULL,
	"checkout_id" text NOT NULL,
	"order_ref_id" text NOT NULL,
	"code" text NOT NULL,
	"discount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_uses_status_ck" CHECK (status in ('pending', 'confirmed', 'released')),
	CONSTRAINT "promo_uses_discount_ck" CHECK (discount_minor > 0)
);
--> statement-breakpoint
ALTER TABLE "order_refs" ADD COLUMN "discount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_refs" ADD COLUMN "promo_code" text;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "discount_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "discount_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_codes" ADD CONSTRAINT "promo_codes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_uses" ADD CONSTRAINT "promo_uses_promo_id_promo_codes_id_fk" FOREIGN KEY ("promo_id") REFERENCES "public"."promo_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_uses" ADD CONSTRAINT "promo_uses_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_uses" ADD CONSTRAINT "promo_uses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_uses" ADD CONSTRAINT "promo_uses_order_ref_id_order_refs_id_fk" FOREIGN KEY ("order_ref_id") REFERENCES "public"."order_refs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "promo_codes_brand_code_ux" ON "promo_codes" USING btree ("brand_id","code") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "promo_codes_code_ix" ON "promo_codes" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "promo_uses_order_ux" ON "promo_uses" USING btree ("order_ref_id");--> statement-breakpoint
CREATE INDEX "promo_uses_promo_status_ix" ON "promo_uses" USING btree ("promo_id","status");--> statement-breakpoint
CREATE INDEX "promo_uses_user_promo_ix" ON "promo_uses" USING btree ("user_id","promo_id");--> statement-breakpoint
CREATE INDEX "promo_uses_checkout_ix" ON "promo_uses" USING btree ("checkout_id");--> statement-breakpoint
CREATE INDEX "promo_uses_brand_ix" ON "promo_uses" USING btree ("brand_id");--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_discount_ck" CHECK (discount_minor >= 0 and discount_minor <= qty::bigint * unit_minor);