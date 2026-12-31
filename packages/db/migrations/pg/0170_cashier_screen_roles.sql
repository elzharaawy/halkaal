-- 0169 gave "See the cashier screen and its totals" to some of a business's own roles that may not run the cash
-- drawer (shifts:manage): they would see what a drawer should hold before it is counted. Taken back from those only.
-- The built-in roles, own roles with shifts:manage and payments:confirm stay as they are.
UPDATE roles SET permissions = array_remove(permissions, 'shifts:cashier')
  WHERE NOT is_system AND 'shifts:cashier' = ANY (permissions)
    AND NOT ('shifts:manage' = ANY (permissions));
