-- Customer ledger and supplier bills by age (docs/phase-9-plan.md §4): two permissions. No other data changes.
UPDATE roles SET permissions = array_append(permissions, 'reports:customer_ledger')
  WHERE is_system AND key IN ('owner', 'manager', 'bookkeeper') AND NOT ('reports:customer_ledger' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'reports:supplier_aging')
  WHERE is_system AND key IN ('owner', 'manager', 'bookkeeper') AND NOT ('reports:supplier_aging' = ANY (permissions));--> statement-breakpoint
-- Roles of the business's own: whoever works with the customers or the bills today sees the report about them.
UPDATE roles SET permissions = array_append(permissions, 'reports:customer_ledger')
  WHERE NOT is_system AND 'customers:manage' = ANY (permissions) AND NOT ('reports:customer_ledger' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'reports:supplier_aging')
  WHERE NOT is_system AND 'inventory:manage' = ANY (permissions) AND NOT ('reports:supplier_aging' = ANY (permissions));--> statement-breakpoint
-- Nobody gives a role that may do more than they may: roles that hire bookkeepers keep giving Bookkeeper.
UPDATE roles SET permissions = array_append(permissions, 'reports:customer_ledger')
  WHERE NOT is_system AND permissions @> ARRAY['staff:manage', 'finance:manage'] AND NOT ('reports:customer_ledger' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'reports:supplier_aging')
  WHERE NOT is_system AND permissions @> ARRAY['staff:manage', 'finance:manage'] AND NOT ('reports:supplier_aging' = ANY (permissions));
