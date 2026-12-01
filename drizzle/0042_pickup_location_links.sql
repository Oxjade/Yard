ALTER TABLE "auth_tokens" DROP CONSTRAINT "auth_tokens_purpose_ck";--> statement-breakpoint
ALTER TABLE "auth_tokens" ADD COLUMN "brand_id" text;--> statement-breakpoint
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_tokens_brand_purpose_ix" ON "auth_tokens" USING btree ("brand_id","purpose") WHERE brand_id is not null;--> statement-breakpoint
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_brand_ck" CHECK ((purpose = 'pickup_location') = (brand_id is not null));--> statement-breakpoint
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_purpose_ck" CHECK (purpose in ('verify_email', 'reset_password', 'magic_link', 'mfa_challenge', 'change_email', 'pickup_location'));