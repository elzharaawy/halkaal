import { canOpenPage, hqPage, newId, type PageViewer } from '@tably/domain';
import { cn, Input, Label, TabNav, tabNavItemActiveClass, tabNavItemClass } from '@tably/ui';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { NavLink, useRouteLoaderData } from 'react-router';

/**
 * The line under the top bar: a muted description on the left, page actions on the right. The
 * page title itself is in the top bar (each route exports a `handle` with section and title);
 * `title` is for a page whose design draws it here as well.
 */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex min-h-4.5 flex-wrap items-center justify-between gap-2">
      {title ? (
        <div className="min-w-0">
          <h2 className="text-display font-bold">{title}</h2>
          {description ? (
            <p className="mt-0.5 text-body text-muted-foreground">{description}</p>
          ) : null}
        </div>
      ) : description ? (
        <p className="text-body-lg text-muted-foreground">{description}</p>
      ) : (
        <span />
      )}
      {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
    </div>
  );
}

/** Label + control + hint, wired for accessibility. */
export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-0.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function TextField({
  label,
  id,
  hint,
  ...props
}: ComponentProps<typeof Input> & { label: string; id: string; hint?: string }) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input id={id} name={props.name ?? id} {...props} />
    </Field>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-sm text-danger">
      {message}
    </p>
  );
}

/** Result shape returned by every HQ action. */
export type ActionResult =
  { ok: true; message?: string; code?: string } | { ok: false; error: string; code?: string };

export const fail = (error: string): ActionResult => ({ ok: false, error });

/** Dialog open state that closes itself when the form's action reports success. */
export function useDialogState(result: ActionResult | undefined) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  return [open, setOpen] as const;
}

/**
 * The id a form gives the record it makes, so the same form sent twice is booked once. It stays the same until the
 * form has worked (also when the dialog is closed after an error), and then the next record gets its own.
 */
export function useRecordId(result: ActionResult | undefined): string {
  const [id, setId] = useState(() => newId());
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setId(newId());
  }
  return id;
}

function Tabs({
  label,
  tabs,
}: {
  label: string;
  tabs: { to: string; label: string; end?: boolean }[];
}) {
  return (
    <TabNav label={label}>
      {tabs.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end={t.end ?? false}
          className={({ isActive }) => cn(tabNavItemClass, isActive && tabNavItemActiveClass)}
        >
          {t.label}
        </NavLink>
      ))}
    </TabNav>
  );
}

/** Sub-navigation shared by the menu builder screens; one location's manager has only its availability. */
export function MenuTabs() {
  const viewer = useViewer();
  const tabs = (
    [
      { page: 'menu-items', label: 'Items', end: true },
      { page: 'menu-bulk', label: 'Bulk edit' },
      { page: 'item-availability', label: 'Availability' },
      { page: 'menu-modifiers', label: 'Modifiers' },
      { page: 'recipe-changes', label: 'Recipe changes' },
      { page: 'menu-setup', label: 'Categories & tax' },
      { page: 'discounts', label: 'Discounts' },
    ] as const
  )
    .filter((t) => canOpenPage(hqPage(t.page), viewer))
    .map((t) => ({ ...t, to: hqPage(t.page).path }));
  return tabs.length > 1 ? <Tabs label="Menu sections" tabs={tabs} /> : null;
}

/** Settings sections (design: Taxes & currency, Roles & permissions, Locations, Payments, Receipts); everyone signed in may see the plan. */
export function SettingsTabs() {
  const viewer = useViewer();
  const tabs = (
    [
      { page: 'settings', end: true },
      { page: 'receipts' },
      { page: 'invoice-settings' },
      { page: 'locations' },
      { page: 'inventory-method' },
      { page: 'plan' },
      { page: 'profile' },
    ] as const
  )
    .map((t) => ({ ...t, ...hqPage(t.page) }))
    .filter((t) => canOpenPage(t, viewer))
    .map((t) => ({ to: t.path, label: t.label, end: 'end' in t }));
  return <Tabs label="Settings sections" tabs={tabs} />;
}

/** Who is signed in, for `canOpenPage` and `canOpenReport`, from the layout loader. */
export function useViewer(): PageViewer {
  const layout = useRouteLoaderData<{ me: { membership: PageViewer } }>('routes/app-layout');
  return layout?.me.membership ?? { permissions: [], locationId: null };
}

/** The signed-in person's own membership, and whether it covers all locations. */
export function useOwnAccess(): { membershipId: string | null; allLocations: boolean } {
  const layout = useRouteLoaderData<{
    me: { membership: { id: string; businessId: string | null; locationId: string | null } };
  }>('routes/app-layout');
  const m = layout?.me.membership;
  return { membershipId: m?.id ?? null, allLocations: !!m && !m.businessId && !m.locationId };
}

/** The signed-in member's permissions. */
export const usePermissions = (): readonly string[] => useViewer().permissions;

/** Sub-navigation of the inventory screens (design: Stock items, Counts, Waste, Needs attention). */
export function InventoryTabs() {
  const viewer = useViewer();
  const tabs = (
    [
      { page: 'inventory-dashboard' },
      { page: 'stock-items', end: true },
      { page: 'stock-categories' },
      { page: 'stock-places' },
      { page: 'stock-counts' },
      { page: 'inventory-closing' },
      { page: 'stock-waste' },
      { page: 'stock-transfers' },
      { page: 'stock-attention' },
    ] as const
  )
    .map((t) => ({ ...t, ...hqPage(t.page) }))
    .filter((t) => canOpenPage(t, viewer))
    .map((t) => ({ to: t.path, label: t.label, end: 'end' in t }));
  return <Tabs label="Inventory sections" tabs={tabs} />;
}

/** Sub-navigation of purchasing. */
export function PurchasingTabs() {
  return (
    <Tabs
      label="Purchasing sections"
      tabs={[
        { to: '/purchasing', label: 'Purchase orders', end: true },
        { to: '/purchasing/suppliers', label: 'Suppliers' },
        { to: '/purchasing/bills', label: 'Bills' },
      ]}
    />
  );
}

/** Staff sections (design: Staff, Rota, Timesheets, Leave, Payroll; the later ones come with their slices). */
export function StaffTabs() {
  const permissions = usePermissions();
  const tabs = [
    { to: '/staff', label: 'Staff', end: true, show: permissions.includes('staff:manage') },
    { to: '/staff/roles', label: 'Roles', show: permissions.includes('staff:manage') },
    {
      to: '/rota',
      label: 'Rota',
      show: ['staff:schedule', 'time:approve', 'payroll:run'].some((p) => permissions.includes(p)),
    },
    {
      to: '/timesheets',
      label: 'Timesheets',
      show: ['time:approve', 'payroll:run', 'staff:manage'].some((p) => permissions.includes(p)),
    },
    {
      to: '/leave',
      label: 'Leave',
      show: ['staff:schedule', 'time:approve', 'payroll:run', 'staff:manage'].some((p) =>
        permissions.includes(p),
      ),
    },
    { to: '/payroll', label: 'Payroll', show: permissions.includes('payroll:run') },
  ].filter((t) => t.show);
  return tabs.length > 1 ? <Tabs label="Staff sections" tabs={tabs} /> : null;
}
