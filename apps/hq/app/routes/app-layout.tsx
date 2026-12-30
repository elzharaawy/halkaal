import {
  tradingDay,
  type HqApprovalAlert,
  type HqPageKey,
  type Location,
  type NavCounts,
  type RelayLocationStatus,
  type SubscriptionView,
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
  sidebarRailItemClass,
  SidebarRail,
  Tooltip,
} from '@tably/ui';
import { LogOut, Menu, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Form, Link, Outlet, useFetcher, useLocation, useMatches } from 'react-router';
import { PlanBanner } from '../components/plan-banner';
import { RouteError } from '../components/route-error';
import { AppNav, RailNav, useNavCounts } from '../components/app-nav';
import { ApprovalAlerts, useApprovalAlerts } from '../components/approval-alerts';
import { BillingBanner } from '../components/billing-banner';
import { LocationClock } from '../components/location-clock';
import { OrderPanel } from '../components/order-panel';
import { RelayCard, RelayIcon, useRelayStatus } from '../components/relay-status';
import { TopBar } from '../components/top-bar';
import { api, apiOrThrow, getAuth, requireSignIn } from '../lib/api.server';
import { lookCookie, readLook, type Look } from '../lib/look';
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
    look: readLook(request.headers.get('Cookie')),
    // Which key to name beside the search, known before the page is live.
    mac: /Mac|iPhone|iPad/.test(request.headers.get('User-Agent') ?? ''),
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
  compact = false,
}: {
  locations: Location[];
  currentLocationId: string | null;
  orgName: string;
  /** The narrow sidebar's: initials only, the names in a tooltip. */
  compact?: boolean;
}) {
  const submit = useSwitch();
  const current = locations.find((l) => l.id === currentLocationId);
  const caption = current?.businessName ?? orgName;
  const initials = (
    <Avatar name={caption} tone="primary" size="sm" className="size-4.5 rounded-md text-body-sm" />
  );
  return (
    <Select
      value={currentLocationId ?? 'all'}
      disabled={locations.length <= 1}
      onValueChange={(value) => submit({ intent: 'location', locationId: value })}
    >
      {compact ? (
        <Tooltip side="right" label={`${caption} · ${current?.name ?? 'All locations'}`}>
          <SelectTrigger
            aria-label="Location"
            className="size-5 justify-center border-0 bg-transparent p-0 disabled:opacity-100 [&>svg]:hidden"
          >
            {initials}
            <span className="sr-only">
              <SelectValue />
            </span>
          </SelectTrigger>
        </Tooltip>
      ) : (
        <SelectTrigger
          aria-label="Location"
          className="h-7 gap-1.5 px-1.5 text-left disabled:opacity-100 [&>svg]:shrink-0"
        >
          {initials}
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="truncate text-caption text-muted-foreground">{caption}</span>
            <span className="truncate font-semibold">
              <SelectValue />
            </span>
          </span>
        </SelectTrigger>
      )}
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
  const [look, setLook] = useState(loaderData.look);
  const changeLook = (change: Partial<Look>) => {
    const next = { ...look, ...change };
    document.cookie = lookCookie(next, window.location.protocol === 'https:');
    setLook(next);
  };
  const collapsed = look.sidebar === 'collapsed';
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

  // Whose day the top bar shows: like the times on the pages, the selected location's, else the first venue's.
  const place = locations.find((l) => l.id === currentLocationId) ?? venue ?? locations[0];
  const syncLink = perms.includes('devices:manage') ? '/devices/sync' : null;
  const role = me.membership.role.replace('_', ' ');

  /** The sidebar's content: the same on the left of a wide screen and in the menu of a narrow one. */
  const sidebar = (inMenu: boolean) => (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-1 px-2 pb-1">
        <OrganisationSwitcher organisations={organisations} orgId={me.organisation.id} />
        <LocationSwitcher
          locations={locations}
          currentLocationId={currentLocationId}
          orgName={me.organisation.name}
        />
      </div>
      <AppNav modules={modules} favourites={favourites} search={inMenu} />
      <SidebarFooter className="border-t">
        {relayHere ? <RelayCard relay={relayHere} now={relayStatus.now} linkTo={syncLink} /> : null}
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
                {role}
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
        {collapsed ? (
          <SidebarRail aria-label="Sidebar" className="max-lg:hidden print:hidden">
            <div className="flex h-8 items-center">
              <BrandMark />
            </div>
            <LocationSwitcher
              compact
              locations={locations}
              currentLocationId={currentLocationId}
              orgName={me.organisation.name}
            />
            <RailNav modules={modules} favourites={favourites} />
            <div className="flex w-full flex-col items-center gap-1 border-t py-1.5">
              {relayHere ? (
                <RelayIcon relay={relayHere} now={relayStatus.now} linkTo={syncLink} />
              ) : null}
              <Tooltip side="right" label={`${me.user.displayName} · ${role}`}>
                <Link
                  to="/settings/profile"
                  aria-label={`${me.user.displayName}, your profile`}
                  className={sidebarRailItemClass}
                >
                  <Avatar name={me.user.displayName} size="sm" />
                </Link>
              </Tooltip>
            </div>
          </SidebarRail>
        ) : (
          <Sidebar aria-label="Sidebar" className="max-lg:hidden print:hidden">
            <SidebarHeader>
              <BrandMark />
              <span className="text-title-sm font-bold">Tably</span>
              <span className="text-caption font-semibold text-muted-foreground">HQ</span>
            </SidebarHeader>
            {sidebar(false)}
          </Sidebar>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar
            page={page}
            menu={
              <Sheet
                open={menuAt === visit}
                onOpenChange={(open) => setMenuAt(open ? visit : null)}
              >
                <SheetTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label="Open the menu"
                    className="lg:hidden"
                  >
                    <Menu aria-hidden />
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
                  // Esc first clears "Find a page"; the panel closes with the next one.
                  onEscapeKeyDown={(e) => {
                    if (e.target instanceof Element && e.target.closest('[data-finding]'))
                      e.preventDefault();
                  }}
                  className="w-[min(88%,320px)] gap-1.5 px-0 pb-0 pt-2 [&>div:first-child]:pl-3"
                >
                  <div className="flex h-full flex-col">{sidebar(true)}</div>
                </SheetContent>
              </Sheet>
            }
            sidebar={{
              collapsed,
              toggle: () => changeLook({ sidebar: collapsed ? 'expanded' : 'collapsed' }),
            }}
            modules={modules}
            mac={loaderData.mac}
            relays={relayStatus.relays}
            person={{
              name: me.user.displayName,
              role,
              permissions: perms,
              everywhere: me.membership.locationId === null,
            }}
            day={
              place
                ? {
                    // By the server's clock, kept fresh by the poll: the day turns on an open page too.
                    today: tradingDay(
                      new Date(relayStatus.now),
                      place.timezone,
                      place.dayRolloverHour,
                    ),
                    place: place.name,
                  }
                : null
            }
            bell={
              typeof counts?.notifications === 'number'
                ? { unread: counts.notifications, places: locations.length }
                : null
            }
            theme={<ThemeToggle />}
          />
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
