import type { Location, RelayLocationStatus, SubscriptionView } from '@tably/domain';
import {
  Avatar,
  BrandMark,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarItem,
  SidebarNav,
} from '@tably/ui';
import {
  ChartColumn,
  Landmark,
  LayoutDashboard,
  LogOut,
  Moon,
  Package,
  Settings2,
  ShoppingBag,
  Sun,
  Tablet,
  Truck,
  Users,
  Utensils,
} from 'lucide-react';
import { useState } from 'react';
import {
  Form,
  isRouteErrorResponse,
  Link,
  Outlet,
  useFetcher,
  useLocation,
  useMatches,
} from 'react-router';
import { BillingBanner } from '../components/billing-banner';
import { RelayCard, SyncPill, useRelayStatus } from '../components/relay-status';
import { api, apiOrThrow, getAuth, requireSignIn } from '../lib/api.server';
import { readLocationId } from '../lib/session.server';
import type { Route } from './+types/app-layout';

export const middleware: Route.MiddlewareFunction[] = [requireSignIn];

interface Me {
  user: { id: string; displayName: string; email: string | null };
  organisation: { id: string; name: string };
  membership: {
    role: string;
    businessId: string | null;
    locationId: string | null;
    permissions: string[];
  };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const [me, locs, saved, relays, subscription] = await Promise.all([
    apiOrThrow<Me>(context, '/me'),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    readLocationId(request),
    // The Relay card and the synced pill are extras: the page works without them.
    api<{ relays: RelayLocationStatus[] }>(context, '/relays/status'),
    // The billing banner (phase 7): an extra as well.
    api<SubscriptionView>(context, '/me/subscription'),
  ]);
  const locations = locs.locations;
  // A location-scoped user always works in their own location.
  const currentLocationId =
    locations.length === 1
      ? locations[0]!.id
      : locations.some((l) => l.id === saved)
        ? saved
        : null;
  return {
    me,
    locations,
    currentLocationId,
    organisations: getAuth(context).organisations,
    // Rendered on the server and the client alike, so "12s ago" does not differ at hydration.
    relayStatus: { relays: relays.ok ? relays.data.relays : [], now: Date.now() },
    subscription: subscription.ok ? subscription.data : null,
  };
}

const NAV = [
  { to: '/', label: 'Operations', icon: LayoutDashboard, permission: null },
  { to: '/online-orders', label: 'Online orders', icon: ShoppingBag, permission: 'pos:use' },
  { to: '/menu', label: 'Menus', icon: Utensils, permission: 'menu:manage' },
  { to: '/inventory', label: 'Inventory', icon: Package, permission: 'inventory:view' },
  { to: '/purchasing', label: 'Purchasing', icon: Truck, permission: 'inventory:view' },
  { to: '/reports', label: 'Reports', icon: ChartColumn, permission: 'reports:read' },
  { to: '/reports/inventory', label: 'Reports', icon: ChartColumn, permission: 'inventory:view' },
  { to: '/finance/accounts', label: 'Finance', icon: Landmark, permission: 'finance:view' },
  { to: '/staff', label: 'Staff', icon: Users, permission: 'staff:manage' },
  // Managers who approve time and payroll reach the staff section through its timesheets.
  { to: '/rota', label: 'Staff', icon: Users, permission: 'staff:schedule' },
  { to: '/timesheets', label: 'Staff', icon: Users, permission: 'time:approve' },
  { to: '/timesheets', label: 'Staff', icon: Users, permission: 'payroll:run' },
  { to: '/devices', label: 'Devices', icon: Tablet, permission: 'devices:manage' },
  // Locations is a Settings tab in the design; either permission opens the Settings section.
  { to: '/settings', label: 'Settings', icon: Settings2, permission: 'business:manage' },
  { to: '/locations', label: 'Settings', icon: Settings2, permission: 'location:manage' },
] as const;

/** Page breadcrumb and title for the top bar. Every page route exports one as `handle`. */
export interface PageHandle {
  section: string;
  title: string;
  /** A title that depends on the page's data (falls back to `title`). */
  titleFrom?: (loaderData: unknown) => string | null;
}

function ThemeToggle() {
  const [dark, setDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  );
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('tably-theme', next ? 'dark' : 'light');
    setDark(next);
  };
  return (
    <Button variant="outline" size="icon" onClick={toggle} aria-label="Toggle dark mode">
      {dark ? <Sun /> : <Moon />}
    </Button>
  );
}

function useSwitch() {
  const fetcher = useFetcher();
  const { pathname, search } = useLocation();
  return (data: Record<string, string>) =>
    fetcher.submit(
      { ...data, redirectTo: pathname + search },
      { method: 'post', action: '/switch' },
    );
}

/** Sidebar location switcher card (design: "Nonna's Kitchen / Camden High St"). */
function LocationSwitcher({
  locations,
  currentLocationId,
  orgName,
}: {
  locations: Location[];
  currentLocationId: string | null;
  orgName: string;
}) {
  const submit = useSwitch();
  const current = locations.find((l) => l.id === currentLocationId);
  const caption = current?.businessName ?? orgName;
  return (
    <Select
      value={currentLocationId ?? 'all'}
      disabled={locations.length <= 1}
      onValueChange={(value) => submit({ intent: 'location', locationId: value })}
    >
      <SelectTrigger
        aria-label="Location"
        className="h-7 gap-1.5 px-1.5 text-left disabled:opacity-100 [&>svg]:shrink-0"
      >
        <Avatar
          name={caption}
          tone="primary"
          size="sm"
          className="size-4.5 rounded-md text-body-sm"
        />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate text-caption text-muted-foreground">{caption}</span>
          <span className="truncate font-semibold">
            <SelectValue />
          </span>
        </span>
      </SelectTrigger>
      <SelectContent>
        {locations.length > 1 ? <SelectItem value="all">All locations</SelectItem> : null}
        {locations.map((l) => (
          <SelectItem key={l.id} value={l.id}>
            {l.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function OrganisationSwitcher({
  organisations,
  orgId,
}: {
  organisations: { orgId: string; orgName: string }[];
  orgId: string;
}) {
  const submit = useSwitch();
  if (organisations.length <= 1) return null;
  return (
    <Select
      value={orgId}
      onValueChange={(value) => submit({ intent: 'organisation', orgId: value })}
    >
      <SelectTrigger aria-label="Organisation" className="h-4.5">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {organisations.map((o) => (
          <SelectItem key={o.orgId} value={o.orgId}>
            {o.orgName}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const SETTINGS_PATHS = ['/settings', '/locations'];
const STAFF_PATHS = ['/staff', '/rota', '/timesheets', '/leave', '/payroll'];

export default function AppLayout({ loaderData }: Route.ComponentProps) {
  const { me, locations, currentLocationId, organisations, subscription } = loaderData;
  const relayStatus = useRelayStatus(loaderData.relayStatus);
  const relayHere = relayStatus.relays.find((r) => r.locationId === currentLocationId);
  const { pathname } = useLocation();
  const match = useMatches().findLast((m) => (m.handle as PageHandle | undefined)?.title);
  const handle = match?.handle as PageHandle | undefined;
  const page = handle
    ? { ...handle, title: handle.titleFrom?.(match?.loaderData) ?? handle.title }
    : undefined;
  const perms = me.membership.permissions;
  // One entry per label: Settings opens whichever settings tab the user may see.
  const allowed = NAV.filter(
    (n, i) =>
      (n.permission === null || perms.includes(n.permission)) &&
      !NAV.slice(0, i).some(
        (m) => m.label === n.label && (m.permission === null || perms.includes(m.permission)),
      ),
  );
  const isActive = (to: string) =>
    to === '/'
      ? pathname === '/'
      : SETTINGS_PATHS.includes(to)
        ? SETTINGS_PATHS.some((p) => pathname.startsWith(p))
        : to.startsWith('/finance/')
          ? pathname.startsWith('/finance')
          : STAFF_PATHS.includes(to)
            ? STAFF_PATHS.some((p) => pathname.startsWith(p))
            : pathname.startsWith(to);
  return (
    <div className="flex h-dvh bg-background">
      <Sidebar>
        <SidebarHeader>
          <BrandMark />
          <span className="text-title-sm font-bold">Tably</span>
          <span className="text-caption font-semibold text-muted-foreground">HQ</span>
        </SidebarHeader>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-1 px-2 pb-1">
          <OrganisationSwitcher organisations={organisations} orgId={me.organisation.id} />
          <LocationSwitcher
            locations={locations}
            currentLocationId={currentLocationId}
            orgName={me.organisation.name}
          />
        </div>
        <SidebarNav>
          {allowed.map((n) => (
            <SidebarItem key={n.to} asChild active={isActive(n.to)}>
              <Link to={n.to}>
                <n.icon aria-hidden />
                <span className="truncate">{n.label}</span>
              </Link>
            </SidebarItem>
          ))}
        </SidebarNav>
        <SidebarFooter>
          {relayHere ? (
            <RelayCard
              relay={relayHere}
              now={relayStatus.now}
              linkTo={perms.includes('devices:manage') ? '/devices/sync' : null}
            />
          ) : null}
          <div className="flex items-center gap-1">
            <Avatar name={me.user.displayName} />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate font-medium">{me.user.displayName}</div>
              <div className="truncate text-caption capitalize text-muted-foreground">
                {me.membership.role}
              </div>
            </div>
            <Form method="post" action="/logout">
              <Button variant="ghost" size="icon" type="submit" aria-label="Sign out">
                <LogOut className="text-muted-foreground" />
              </Button>
            </Form>
          </div>
        </SidebarFooter>
      </Sidebar>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-8 shrink-0 items-center justify-between gap-2 border-b bg-surface px-4">
          <div className="min-w-0 leading-tight">
            {page ? (
              <>
                <div className="text-body-sm text-muted-foreground">{page.section}</div>
                <h1 className="truncate text-title font-semibold">{page.title}</h1>
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <SyncPill
              relays={relayStatus.relays}
              linkTo={perms.includes('devices:manage') ? '/devices/sync' : null}
            />
            <ThemeToggle />
            <Avatar name={me.user.displayName} tone="primary" title={me.user.displayName} />
          </div>
        </header>
        {/* Sections keep their height and the page scrolls (a long table must not squeeze the header). */}
        <main className="flex flex-1 flex-col gap-3 overflow-auto p-4 [&>*]:shrink-0">
          {subscription ? (
            <BillingBanner
              subscription={subscription}
              canPay={perms.includes('billing:manage')}
              canExport={perms.includes('finance:view')}
            />
          ) : null}
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const detail = isRouteErrorResponse(error)
    ? String(error.data || error.statusText)
    : 'Please try again.';
  return (
    <main className="mx-auto max-w-80 p-4">
      <h1 className="text-title font-semibold">
        {status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'Something went wrong'}
      </h1>
      <p className="mt-1 text-muted-foreground">{detail}</p>
      <Button asChild className="mt-2">
        <a href="/">Back to overview</a>
      </Button>
    </main>
  );
}
