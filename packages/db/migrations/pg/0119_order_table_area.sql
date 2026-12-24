ALTER TABLE "orders" ADD COLUMN "table_area" text;--> statement-breakpoint
-- Orders from before this: the area their table is in now, the only one on record. From here on it never changes by itself.
UPDATE "orders" o SET "table_area" = t."area" FROM "dining_tables" t WHERE t."id" = o."table_id";
