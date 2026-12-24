CREATE TABLE "quality_problem_days" (
	"problem_id" text NOT NULL,
	"day" text NOT NULL,
	"device" text NOT NULL,
	"times" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "quality_problem_days_problem_id_day_device_pk" PRIMARY KEY("problem_id","day","device"),
	CONSTRAINT "quality_problem_days_device_ck" CHECK (device in ('phone', 'tablet', 'desktop', 'iphone_app', 'android_app', 'other'))
);
--> statement-breakpoint
CREATE TABLE "quality_problem_people" (
	"problem_id" text NOT NULL,
	"person" text NOT NULL,
	"device" text NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	CONSTRAINT "quality_problem_people_problem_id_person_pk" PRIMARY KEY("problem_id","person")
);
--> statement-breakpoint
CREATE TABLE "quality_problems" (
	"id" text PRIMARY KEY NOT NULL,
	"group_key" text NOT NULL,
	"kind" text NOT NULL,
	"screen" text,
	"code" text,
	"api" text,
	"message" text,
	"frames" text,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"times" bigint DEFAULT 0 NOT NULL,
	"versions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"fixed_at" timestamp with time zone,
	"fixed_by" text,
	"fixed_versions" jsonb,
	"back_at" timestamp with time zone,
	"alert_at" timestamp with time zone,
	CONSTRAINT "quality_problems_group_key_unique" UNIQUE("group_key"),
	CONSTRAINT "quality_problems_kind_ck" CHECK (kind in ('crash', 'error', 'failed', 'slow', 'frozen', 'stuck', 'photo', 'server')),
	CONSTRAINT "quality_problems_status_ck" CHECK (status in ('open', 'fixed'))
);
--> statement-breakpoint
CREATE TABLE "quality_visits" (
	"day" text NOT NULL,
	"screen" text NOT NULL,
	"device" text NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	"well" integer DEFAULT 0 NOT NULL,
	"left_early" integer DEFAULT 0 NOT NULL,
	"crash" integer DEFAULT 0 NOT NULL,
	"error" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"slow" integer DEFAULT 0 NOT NULL,
	"frozen" integer DEFAULT 0 NOT NULL,
	"stuck" integer DEFAULT 0 NOT NULL,
	"photo" integer DEFAULT 0 NOT NULL,
	"waits" integer[] DEFAULT '{}'::integer[] NOT NULL,
	CONSTRAINT "quality_visits_day_screen_device_pk" PRIMARY KEY("day","screen","device"),
	CONSTRAINT "quality_visits_device_ck" CHECK (device in ('phone', 'tablet', 'desktop', 'iphone_app', 'android_app'))
);
--> statement-breakpoint
ALTER TABLE "quality_problem_days" ADD CONSTRAINT "quality_problem_days_problem_id_quality_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."quality_problems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quality_problem_people" ADD CONSTRAINT "quality_problem_people_problem_id_quality_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."quality_problems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quality_problems" ADD CONSTRAINT "quality_problems_fixed_by_users_id_fk" FOREIGN KEY ("fixed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quality_problem_people_newest_ix" ON "quality_problem_people" USING btree ("problem_id","last_at");--> statement-breakpoint
CREATE INDEX "quality_problems_last_ix" ON "quality_problems" USING btree ("last_at");--> statement-breakpoint
CREATE INDEX "quality_problems_quiet_ix" ON "quality_problems" USING btree ("last_at") WHERE status = 'open' and alert_at is null;