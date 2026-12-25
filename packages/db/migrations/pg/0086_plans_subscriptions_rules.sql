-- Plans and subscriptions (phase 7 slice 1, docs/phase-7-plan.md §6, §14.5).
-- plans: global, read-only for the app. Prices start as obvious placeholders ($999.99, flagged); Tably's operator sets
-- real ones with `pnpm --filter @tably/api plans:set-price` as the schema owner, and production refuses to start until then.
REVOKE INSERT, UPDATE, DELETE ON "plans" FROM tably_app;--> statement-breakpoint
GRANT SELECT ON "plans" TO tably_app;--> statement-breakpoint
INSERT INTO "plans" ("key", "name", "description", "price_minor", "price_is_placeholder", "features", "max_locations", "sort_order")
VALUES
  ('core', 'Core', 'POS, kitchen display, menu, reports and finance', 99999, true, '{}'::text[], 2, 1),
  ('pro', 'Pro', 'Everything in Core, plus the Relay, inventory, payroll and the online storefront', 99999, true,
   ARRAY['relay', 'inventory', 'payroll', 'storefront'], 5, 2)
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint

-- subscriptions: one per organisation, isolated like every tenant table. The app reads it; the seed and this migration
-- write it (slice 2 lets the processor's webhook handler update it). Never deleted by the app.
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "subscriptions"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "subscriptions" FROM tably_app;--> statement-breakpoint
GRANT SELECT ON "subscriptions" TO tably_app;--> statement-breakpoint

-- Organisations that exist already start a 30-day trial of Pro, like new ones.
INSERT INTO "subscriptions" ("org_id", "plan_key", "status", "trial_ends_at")
SELECT id, 'pro', 'trialing', now() + interval '30 days' FROM "organisations"
ON CONFLICT ("org_id") DO NOTHING;
