ALTER TABLE "courier_quotes" ADD COLUMN "receiver_lat" double precision;--> statement-breakpoint
ALTER TABLE "courier_quotes" ADD COLUMN "receiver_lng" double precision;--> statement-breakpoint
ALTER TABLE "courier_settings" ADD COLUMN "pickup_lat" double precision;--> statement-breakpoint
ALTER TABLE "courier_settings" ADD COLUMN "pickup_lng" double precision;--> statement-breakpoint
ALTER TABLE "courier_shipments" ADD COLUMN "parcel_location" text;--> statement-breakpoint
ALTER TABLE "courier_shipments" ADD COLUMN "parcel_lat" double precision;--> statement-breakpoint
ALTER TABLE "courier_shipments" ADD COLUMN "parcel_lng" double precision;--> statement-breakpoint
ALTER TABLE "courier_shipments" ADD COLUMN "parcel_precise" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "courier_shipments" ADD COLUMN "parcel_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "courier_quotes" ADD CONSTRAINT "courier_quotes_coords_ck" CHECK ((receiver_lat is null) = (receiver_lng is null) and (receiver_lat is null or (receiver_lat between -90 and 90 and receiver_lng between -180 and 180)));--> statement-breakpoint
ALTER TABLE "courier_settings" ADD CONSTRAINT "courier_settings_coords_ck" CHECK ((pickup_lat is null) = (pickup_lng is null) and (pickup_lat is null or (pickup_lat between -90 and 90 and pickup_lng between -180 and 180)));--> statement-breakpoint
ALTER TABLE "courier_shipments" ADD CONSTRAINT "courier_shipments_parcel_ck" CHECK ((parcel_lat is null) = (parcel_lng is null) and (parcel_lat is null or (parcel_lat between -90 and 90 and parcel_lng between -180 and 180)) and (parcel_location is null or length(parcel_location) <= 120));