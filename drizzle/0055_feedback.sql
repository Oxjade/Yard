CREATE TABLE "feedback" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"from_kind" text NOT NULL,
	"user_id" text,
	"brand_id" text,
	"order_ref_id" text,
	"variant_id" text,
	"product_id" text,
	"product_title" text,
	"answer" text,
	"about" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"email" text,
	"device" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"read_by" text,
	CONSTRAINT "feedback_kind_ck" CHECK (kind in ('order', 'idea', 'problem', 'praise')),
	CONSTRAINT "feedback_from_ck" CHECK (from_kind in ('shopper', 'brand', 'anon')),
	CONSTRAINT "feedback_answer_ck" CHECK (answer in ('love', 'okay', 'not_for_me')),
	CONSTRAINT "feedback_device_ck" CHECK (device in ('phone', 'tablet', 'desktop', 'iphone_app', 'android_app')),
	CONSTRAINT "feedback_message_len_ck" CHECK (length(message) <= 1000),
	CONSTRAINT "feedback_order_ck" CHECK ((kind = 'order') = (order_ref_id is not null and variant_id is not null and answer is not null and user_id is not null))
);
--> statement-breakpoint
ALTER TABLE "activity_events" DROP CONSTRAINT "activity_events_kind_ck";--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_order_ref_id_order_refs_id_fk" FOREIGN KEY ("order_ref_id") REFERENCES "public"."order_refs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_newest_ix" ON "feedback" USING btree ("updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "feedback_unread_ix" ON "feedback" USING btree ("kind") WHERE read_at is null;--> statement-breakpoint
CREATE INDEX "feedback_user_ix" ON "feedback" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "feedback_brand_ix" ON "feedback" USING btree ("brand_id");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_order_item_ux" ON "feedback" USING btree ("order_ref_id","variant_id") WHERE kind = 'order';--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_kind_ck" CHECK (kind in ('product_view', 'seen', 'search', 'share', 'more_like_this', 'not_for_me', 'save', 'unsave', 'follow', 'unfollow', 'bag_add', 'checkout', 'purchase', 'loved', 'disliked'));