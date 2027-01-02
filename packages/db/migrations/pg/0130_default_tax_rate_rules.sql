-- Businesses and tax rates point at each other, so this one is not in the Drizzle schema.
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_default_tax_fk"
  FOREIGN KEY ("default_tax_category_id", "org_id") REFERENCES "tax_categories" ("id", "org_id")
  ON DELETE SET NULL ("default_tax_category_id");--> statement-breakpoint
-- What HQ called the default until now: the first active rate, by rate and then by name.
UPDATE "businesses" b
SET "default_tax_category_id" = (
  SELECT t."id" FROM "tax_categories" t
  WHERE t."business_id" = b."id" AND t."org_id" = b."org_id" AND t."is_active"
  ORDER BY t."rate_ppm", t."name"
  LIMIT 1
);
