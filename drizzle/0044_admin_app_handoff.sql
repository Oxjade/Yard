CREATE TABLE "auth_admin_app_starts" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"client" text NOT NULL,
	"challenge" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "auth_admin_app_starts_client_ck" CHECK (client in ('android', 'ios'))
);
--> statement-breakpoint
ALTER TABLE "auth_app_handoffs" DROP CONSTRAINT "auth_app_handoffs_provider_ck";--> statement-breakpoint
CREATE UNIQUE INDEX "auth_admin_app_starts_token_ux" ON "auth_admin_app_starts" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "auth_admin_app_starts_expires_ix" ON "auth_admin_app_starts" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "auth_app_handoffs" ADD CONSTRAINT "auth_app_handoffs_admin_ck" CHECK ((actor = 'admin') = (provider = 'password'));--> statement-breakpoint
ALTER TABLE "auth_app_handoffs" ADD CONSTRAINT "auth_app_handoffs_provider_ck" CHECK (provider in ('google', 'apple', 'auth0', 'password'));