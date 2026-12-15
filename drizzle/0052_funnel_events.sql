CREATE TABLE "funnel_events" (
	"seq" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "funnel_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"flow" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"detail" text,
	"path" text,
	"device" text NOT NULL,
	"visitor_id" text NOT NULL,
	CONSTRAINT "funnel_events_kind_ck" CHECK (kind in ('step', 'error')),
	CONSTRAINT "funnel_events_device_ck" CHECK (device in ('phone', 'tablet', 'desktop'))
);
--> statement-breakpoint
CREATE INDEX "funnel_events_at_ix" ON "funnel_events" USING btree ("at");