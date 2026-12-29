-- Tables and waiters (docs/phase-10-plan.md, part 2). No existing row changes but the roles' permissions.
ALTER TABLE "order_moves" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_moves" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "order_moves"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "order_moves" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "order_moves" TO tably_app;--> statement-breakpoint
CREATE TRIGGER order_moves_immutable BEFORE UPDATE OR DELETE ON "order_moves"
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

UPDATE roles SET permissions = array_append(permissions, 'orders:change_others')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('orders:change_others' = ANY (permissions));--> statement-breakpoint
-- A business's own roles: whoever may hire staff and void items could hire a manager, and still can.
UPDATE roles SET permissions = array_append(permissions, 'orders:change_others')
  WHERE NOT is_system AND permissions @> ARRAY['pos:use', 'staff:manage', 'orders:void']
    AND NOT ('orders:change_others' = ANY (permissions));
