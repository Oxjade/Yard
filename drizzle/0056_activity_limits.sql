ALTER TABLE "feedback" DROP CONSTRAINT "feedback_brand_id_brands_id_fk";
--> statement-breakpoint
DROP INDEX "activity_events_liked_ix";--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_events_seen_ux" ON "activity_events" USING btree ("person_id","product_id","at") WHERE kind = 'seen';--> statement-breakpoint
CREATE INDEX "activity_events_person_liked_ix" ON "activity_events" USING btree ("person_id","product_id") WHERE kind in ('save', 'unsave', 'bag_add', 'purchase', 'disliked');--> statement-breakpoint
CREATE INDEX "activity_events_liked_ix" ON "activity_events" USING btree ("product_id","person_id") WHERE kind in ('save', 'bag_add', 'purchase');