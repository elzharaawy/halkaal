-- The inventory dashboard (docs/phase-8-plan.md §7) has a permission of its own: owners, managers, and the roles owners made
-- themselves that may already change stock items.
UPDATE roles SET permissions = array_append(permissions, 'inventory:dashboard')
  WHERE (is_system AND key IN ('owner', 'manager') OR NOT is_system AND 'inventory:manage' = ANY (permissions))
    AND NOT ('inventory:dashboard' = ANY (permissions));
