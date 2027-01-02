ALTER TABLE "storefront_hours" DROP CONSTRAINT "storefront_hours_shape";--> statement-breakpoint
ALTER TABLE "storefront_hours" ADD CONSTRAINT "storefront_hours_shape" CHECK (("storefront_hours"."closed_on" is null and "storefront_hours"."weekday" between 0 and 6 and "storefront_hours"."opens_minute" between 0 and 1439
        and "storefront_hours"."closes_minute" between 1 and 2880 and "storefront_hours"."closes_minute" > "storefront_hours"."opens_minute"
        and "storefront_hours"."closes_minute" - "storefront_hours"."opens_minute" <= 1440)
        or ("storefront_hours"."closed_on" is not null and "storefront_hours"."weekday" is null and "storefront_hours"."opens_minute" is null and "storefront_hours"."closes_minute" is null));