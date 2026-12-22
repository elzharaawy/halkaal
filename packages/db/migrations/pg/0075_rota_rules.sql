-- Rotas (phase 6 slice 5): tenant isolation. A plan, so shifts may change and be removed.
ALTER TABLE "rota_shifts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rota_shifts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "rota_shifts" USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "rota_shifts" TO tably_app;--> statement-breakpoint

-- Plan the rota: managers and owners of existing organisations (the seed writes it for new ones).
UPDATE roles SET permissions = array_append(permissions, 'staff:schedule')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('staff:schedule' = ANY (permissions));
