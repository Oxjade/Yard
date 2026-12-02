CREATE TABLE "courier_city_points" (
	"id" text PRIMARY KEY NOT NULL,
	"city_slug" text NOT NULL,
	"city" text NOT NULL,
	"contact_name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text NOT NULL,
	"address" text NOT NULL,
	"state" text DEFAULT '' NOT NULL,
	"country" text DEFAULT 'NG' NOT NULL,
	"provider" text,
	"provider_address_code" text,
	"formatted_address" text,
	"verified_at" timestamp with time zone,
	"pickup_lat" double precision,
	"pickup_lng" double precision,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_city_points_slug_ck" CHECK (city_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "courier_city_points_country_ck" CHECK (country ~ '^[A-Z]{2}$'),
	CONSTRAINT "courier_city_points_coords_ck" CHECK ((pickup_lat is null) = (pickup_lng is null) and (pickup_lat is null or (pickup_lat between -90 and 90 and pickup_lng between -180 and 180))),
	CONSTRAINT "courier_city_points_len_ck" CHECK (length(city) between 1 and 80 and length(address) between 5 and 300 and length(contact_name) between 1 and 120 and length(phone) between 6 and 30 and length(email) between 3 and 200)
);
--> statement-breakpoint
ALTER TABLE "courier_settings" ADD COLUMN "source" text DEFAULT 'brand' NOT NULL;--> statement-breakpoint
ALTER TABLE "courier_settings" ADD COLUMN "city_point_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "courier_city_points_city_ux" ON "courier_city_points" USING btree ("country","city_slug");--> statement-breakpoint
ALTER TABLE "courier_settings" ADD CONSTRAINT "courier_settings_city_point_id_courier_city_points_id_fk" FOREIGN KEY ("city_point_id") REFERENCES "public"."courier_city_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "courier_settings_city_point_ix" ON "courier_settings" USING btree ("city_point_id") WHERE city_point_id is not null;--> statement-breakpoint
ALTER TABLE "courier_settings" ADD CONSTRAINT "courier_settings_source_ck" CHECK (source in ('brand', 'yard', 'link', 'city_default'));--> statement-breakpoint
ALTER TABLE "courier_settings" ADD CONSTRAINT "courier_settings_city_point_ck" CHECK ((source = 'city_default') = (city_point_id is not null));