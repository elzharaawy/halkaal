import type {
  HqPageKey,
  Location,
  HqApprovalAlert,
  NavCounts,
  RelayLocationStatus,
  SubscriptionView,
} from '@tably/domain';
import {
  Avatar,
  BrandMark,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTrigger,
  Sidebar,
  SidebarFooter,
  SidebarHeader,
} from '@tably/ui';
import { LogOut, Menu, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Form, Link, Outlet, useFetcher, useLocation, useMatches } from 'react-router';
import { PlanBanner } from '../components/plan-banner';
import { RouteError } from '../components/route-error';
import { AppNav, useNavCounts } from '../components/app-nav';
import { ApprovalAlerts, useApprovalAlerts } from '../components/approval-alerts';
import { BillingBanner } from '../components/billing-banner';
import { LocationClock } from '../components/location-clock';
import { OrderPanel } from '../components/order-panel';
import { RelayCard, SyncPill, useRelayStatus } from '../components/relay-status';
import { api, apiOrThrow, getAuth, requireSignIn } from '../lib/api.server';
import { navFor } from '../lib/nav';
import { requirePageAccess } from '../lib/page-access.server';
import { readLocationId } from '../lib/session.server';
import type { Route } from './+types/app-layout';

export const middleware: Route.MiddlewareFunction[] = [requireSignIn, requirePageAccess];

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
  const saved = await readLocationId(request);
  const [me, locs, relays, subscription, counts, favourites, alerts] = await Promise.all([
    apiOrThrow<Me>(context, '/me'),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    // The Relay card and the synced pill are extras: the page works without them.
    api<{ relays: RelayLocationStatus[] }>(context, '/relays/status'),
    // The billing banner (phase 7): an extra as well.
    api<SubscriptionView>(context, '/me/subscription'),
    // The sidebar's counts and starred pages: extras too.
    api<NavCounts>(context, '/me/nav-counts', { query: { locationId: saved } }),
    api<{ keys: HqPageKey[] }>(context, '/me/page-favourites'),
    // Refused offline PINs (403 for people who could not have approved them).
    api<{ alerts: HqApprovalAlert[] }>(context, '/me/approval-alerts'),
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
    counts: counts.ok ? counts.data : null,
    favourites: favourites.ok ? favourites.data.keys : [],
    alerts: alerts.ok ? alerts.data.alerts : [],
  };
}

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
  // Paper is white: a page printed in the dark theme would come out in pale text (and codes nobody can scan).
  useEffect(() => {
    if (!dark) return;
    const root = document.documentElement.classList;
    const light = () => root.remove('dark');
    const back = () => root.add('dark');
    window.addEventListener('beforeprint', light);
    window.addEventListener('afterprint', back);
    return () => {
      window.removeEventListener('beforeprint', light);
      window.removeEventListener('afterprint', back);
    };
  }, [dark]);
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

export default function AppLayout({ loaderData }: Route.ComponentProps) {
  const { me, locations, currentLocationId, organisations, subscription, favourites } = loaderData;
  const relayStatus = useRelayStatus(loaderData.relayStatus);
  const counts = useNavCounts(loaderData.counts);
  const alerts = useApprovalAlerts(loaderData.alerts);
  const relayHere = relayStatus.relays.find((r) => r.locationId === currentLocationId);
  // The mobile menu, open until the next page: `visit` changes with every navigation.
  const { key: visit } = useLocation();
  const [menuAt, setMenuAt] = useState<string | null>(null);
  const match = useMatches().findLast((m) => (m.handle as PageHandle | undefined)?.title);
  const handle = match?.handle as PageHandle | undefined;
  const page = handle
    ? { ...handle, title: handle.titleFrom?.(match?.loaderData) ?? handle.title }
    : undefined;
  const perms = me.membership.permissions;
  // Pages about one venue open the selected one, or the first while HQ shows all of them (or the head office).
  const venues = locations.filter((l) => l.kind === 'venue');
  const venue = venues.find((l) => l.id === currentLocationId) ?? venues[0];
  const modules = navFor({
    viewer: me.membership,
    features: subscription?.plan.features ?? null,
    venueId: venue?.id ?? null,
    counts,
  });

  /** The sidebar's content: the same on the left of a wide screen and in the menu of a narrow one. */
  const sidebar = (desktop: boolean) => (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-1 px-2 pb-1">
        <OrganisationSwitcher organisations={organisations} orgId={me.organisation.id} />
        <LocationSwitcher
          locations={locations}
          currentLocationId={currentLocationId}
          orgName={me.organisation.name}
        />
      </div>
      <AppNav modules={modules} favourites={favourites} shortcut={desktop} />
      <SidebarFooter className="border-t">
        {relayHere ? (
          <RelayCard
            relay={relayHere}
            now={relayStatus.now}
            linkTo={perms.includes('devices:manage') ? '/devices/sync' : null}
          />
        ) : null}
        <div className="flex items-center gap-1">
          <Link
            to="/settings/profile"
            aria-label={`${me.user.displayName}, your profile`}
            className="flex min-w-0 flex-1 items-center gap-1 rounded-md hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Avatar name={me.user.displayName} />
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate font-medium">{me.user.displayName}</span>
              <span className="block truncate text-caption capitalize text-muted-foreground">
                {me.membership.role.replace('_', ' ')}
              </span>
            </span>
          </Link>
          <Form method="post" action="/logout">
            <Button variant="ghost" size="icon" type="submit" aria-label="Sign out">
              <LogOut className="text-muted-foreground" />
            </Button>
          </Form>
        </div>
      </SidebarFooter>
    </>
  );

  return (
    <LocationClock locations={locations} currentLocationId={currentLocationId}>
      <div className="flex h-dvh bg-background print:block print:h-auto">
        <Sidebar className="max-lg:hidden print:hidden">
          <SidebarHeader>
            <BrandMark />
            <span className="text-title-sm font-bold">Tably</span>
            <span className="text-caption font-semibold text-muted-foreground">HQ</span>
          </SidebarHeader>
          {sidebar(true)}
        </Sidebar>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-8 shrink-0 items-center justify-between gap-2 border-b bg-surface px-4 max-lg:px-2 print:hidden">
            <Sheet open={menuAt === visit} onOpenChange={(open) => setMenuAt(open ? visit : null)}>
              <SheetTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Open the menu"
                  className="size-6 lg:hidden [&_svg]:size-2.5"
                >
                  <Menu />
                </Button>
              </SheetTrigger>
              <SheetContent
                side="left"
                title="Tably HQ"
                // The panel, not the search box inside it: that would bring up a phone's keyboard.
                onOpenAutoFocus={(e) => {
                  e.preventDefault();
                  (e.currentTarget as HTMLElement).focus();
                }}
                className="w-[min(88%,320px)] gap-1.5 px-0 pb-0 pt-2 [&>div:first-child]:pl-3"
              >
                <div className="flex h-full flex-col">{sidebar(false)}</div>
              </SheetContent>
            </Sheet>
            <div className="min-w-0 flex-1 leading-tight">
              {page ? (
                <>
                  <div className="text-body-sm text-muted-foreground">{page.section}</div>
                  <h1 className="truncate text-title font-semibold">{page.title}</h1>
                </>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5">
              {/* A phone has no room for it; the menu's Relay card says the same. */}
              <div className="max-sm:hidden">
                <SyncPill
                  relays={relayStatus.relays}
                  linkTo={perms.includes('devices:manage') ? '/devices/sync' : null}
                />
              </div>
              <ThemeToggle />
              <Avatar name={me.user.displayName} tone="primary" title={me.user.displayName} />
            </div>
          </header>
          {/* Sections keep their height and the page scrolls (a long table must not squeeze the header). */}
          <main className="flex flex-1 flex-col gap-3 overflow-auto p-4 max-sm:p-2 [&>*]:shrink-0 print:block print:overflow-visible print:p-0">
            <div className="contents print:hidden">
              {subscription ? (
                <BillingBanner
                  subscription={subscription}
                  canPay={perms.includes('billing:manage')}
                  canExport={perms.includes('finance:view')}
                />
              ) : null}
              <ApprovalAlerts alerts={alerts} />
              {subscription ? <PlanBanner subscription={subscription} /> : null}
            </div>
            <Outlet />
            <OrderPanel />
          </main>
        </div>
      </div>
    </LocationClock>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return (
    <main className="p-4">
      <RouteError error={error} />
    </main>
  );
}
