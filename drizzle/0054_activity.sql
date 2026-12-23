CREATE TABLE "activity_events" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "activity_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"product_id" text,
	"brand_id" text,
	"category_slug" text,
	"price_band" integer,
	"query" text,
	"results" integer,
	"seconds" integer,
	"count" integer DEFAULT 1 NOT NULL,
	"source" text,
	"device" text,
	CONSTRAINT "activity_events_kind_ck" CHECK (kind in ('product_view', 'seen', 'search', 'share', 'more_like_this', 'not_for_me', 'save', 'unsave', 'follow', 'unfollow', 'bag_add', 'checkout', 'purchase')),
	CONSTRAINT "activity_events_source_ck" CHECK (source in ('home', 'for_you', 'search', 'shop', 'category', 'brand', 'collection', 'drop', 'product', 'saved', 'link')),
	CONSTRAINT "activity_events_device_ck" CHECK (device in ('phone', 'tablet', 'desktop', 'iphone_app', 'android_app'))
);
--> statement-breakpoint
CREATE TABLE "hidden_pieces" (
	"person_id" text NOT NULL,
	"product_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hidden_pieces_person_id_product_id_pk" PRIMARY KEY("person_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "person_likes" (
	"person_id" text PRIMARY KEY NOT NULL,
	"likes" jsonb,
	"computed_at" timestamp with time zone,
	"dirty_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "funnel_events" DROP CONSTRAINT "funnel_events_device_ck";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "personal_picks" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "activity_events_person_at_ix" ON "activity_events" USING btree ("person_id","at");--> statement-breakpoint
CREATE INDEX "activity_events_kind_at_ix" ON "activity_events" USING btree ("kind","at");--> statement-breakpoint
CREATE INDEX "activity_events_at_ix" ON "activity_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "activity_events_liked_ix" ON "activity_events" USING btree ("product_id","person_id") WHERE kind in ('save', 'bag_add', 'purchase', 'share', 'more_like_this');--> statement-breakpoint
CREATE INDEX "person_likes_dirty_ix" ON "person_likes" USING btree ("dirty_at") WHERE dirty_at is not null;--> statement-breakpoint
ALTER TABLE "funnel_events" ADD CONSTRAINT "funnel_events_device_ck" CHECK (device in ('phone', 'tablet', 'desktop', 'iphone_app', 'android_app'));