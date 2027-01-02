CREATE TABLE "relay_streams" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"last_batch_at" timestamp with time zone,
	"last_applied_at" timestamp with time zone,
	"clock_offset_ms" integer,
	"queue_pending" integer DEFAULT 0 NOT NULL,
	"queue_oldest_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relay_streams_last_seq_check" CHECK ("relay_streams"."last_seq" >= 0)
);
--> statement-breakpoint
ALTER TABLE "relay_streams" ADD CONSTRAINT "relay_streams_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_streams" ADD CONSTRAINT "relay_streams_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_streams" ADD CONSTRAINT "relay_streams_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE no action ON UPDATE no action;