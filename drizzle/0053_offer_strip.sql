CREATE TABLE "announcements" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "announcements_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"enabled" boolean NOT NULL,
	"message" text NOT NULL,
	"link_label" text,
	"link_path" text,
	"audience" text DEFAULT 'everyone' NOT NULL,
	"ends_at" timestamp with time zone,
	"created_by" text,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "announcements_audience_ck" CHECK (audience in ('everyone', 'non_sellers')),
	CONSTRAINT "announcements_message_ck" CHECK (length(message) between 1 and 120),
	CONSTRAINT "announcements_link_pair_ck" CHECK ((link_label is null) = (link_path is null)),
	CONSTRAINT "announcements_link_label_ck" CHECK (link_label is null or length(link_label) between 1 and 24),
	CONSTRAINT "announcements_link_path_ck" CHECK (link_path is null or (link_path like '/%' and link_path not like '//%' and length(link_path) <= 500))
);
--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "announcements_seq_ux" ON "announcements" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "announcements_created_ix" ON "announcements" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
-- The first offer strip, live once this migration has run (src/lib/announcement.ts › ANNOUNCEMENT_SEED says the same). Admins change it in Admin › Push campaigns › Offer strip; every save adds a new version.
INSERT INTO "announcements" ("id", "enabled", "message", "link_label", "link_path", "audience", "ends_at", "created_by", "created_by_name") VALUES ('ann_seed_first_3_months', true, 'Your first 3 months on us.', 'Start selling now', '/sell', 'non_sellers', NULL, NULL, 'Yard');
