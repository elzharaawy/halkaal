import type { Location } from '@tably/domain';
import {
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
  StatusPill,
} from '@tably/ui';
import {
  LayoutDashboard,
  LogOut,
  MapPin,
  Moon,
  Settings,
  Smartphone,
  Sun,
  UtensilsCrossed,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { Form, isRouteErrorResponse, NavLink, Outlet, useFetcher, useLocation } from 'react-router';
import { apiOrThrow, getAuth, requireSignIn } from '../lib/api.server';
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
  const [me, locs, saved] = await Promise.all([
    apiOrThrow<Me>(context, '/me'),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    readLocationId(request),
  ]);
  const locations = locs.locations;
  // A location-scoped user always works in their own location.
  const currentLocationId =
    locations.length === 1
      ? locations[0]!.id
      : locations.some((l) => l.id === saved)
        ? saved
        : null;
  return { me, locations, currentLocationId, organisations: getAuth(context).organisations };
}

const NAV = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, permission: null },
  { to: '/locations', label: 'Locations', icon: MapPin, permission: 'location:manage' },
  { to: '/staff', label: 'Staff', icon: Users, permission: 'staff:manage' },
  { to: '/menu', label: 'Menu', icon: UtensilsCrossed, permission: 'menu:manage' },
  { to: '/devices', label: 'Devices', icon: Smartphone, permission: 'devices:manage' },
  { to: '/settings', label: 'Settings', icon: Settings, permission: 'business:manage' },
] as const;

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
    <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle dark mode">
      {dark ? <Sun /> : <Moon />}
    </Button>
  );
}

function Switchers({
  locations,
  currentLocationId,
  organisations,
  orgId,
}: {
  locations: Location[];
  currentLocationId: string | null;
  organisations: { orgId: string; orgName: string }[];
  orgId: string;
}) {
  const fetcher = useFetcher();
  const { pathname, search } = useLocation();
  const redirectTo = pathname + search;
  return (
    <div className="flex items-center gap-1">
      {organisations.length > 1 ? (
        <Select
          value={orgId}
          onValueChange={(value) =>
            fetcher.submit(
              { intent: 'organisation', orgId: value },
              { method: 'post', action: '/switch' },
            )
          }
        >
          <SelectTrigger aria-label="Organisation" className="w-30">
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
      ) : null}
      <Select
        value={currentLocationId ?? 'all'}
        disabled={locations.length <= 1}
        onValueChange={(value) =>
          fetcher.submit(
            { intent: 'location', locationId: value, redirectTo },
            { method: 'post', action: '/switch' },
          )
        }
      >
        <SelectTrigger aria-label="Location" className="w-30">
          <SelectValue />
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
    </div>
  );
}

export default function AppLayout({ loaderData }: Route.ComponentProps) {
  const { me, locations, currentLocationId, organisations } = loaderData;
  const { pathname } = useLocation();
  const allowed = NAV.filter(
    (n) => n.permission === null || me.membership.permissions.includes(n.permission),
  );
  return (
    <div className="flex h-dvh">
      <Sidebar>
        <SidebarHeader>
          <div className="flex size-4 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <UtensilsCrossed className="size-2" aria-hidden />
          </div>
          <div className="flex min-w-0 flex-col leading-tight">
            <span className="text-sm font-semibold">Tably HQ</span>
            <span className="truncate text-xs text-muted-foreground">{me.organisation.name}</span>
          </div>
        </SidebarHeader>
        <SidebarNav>
          {allowed.map((n) => (
            <SidebarItem
              key={n.to}
              asChild
              active={n.to === '/' ? pathname === '/' : pathname.startsWith(n.to)}
            >
              <NavLink to={n.to}>
                <n.icon aria-hidden />
                <span className="truncate">{n.label}</span>
              </NavLink>
            </SidebarItem>
          ))}
        </SidebarNav>
        <SidebarFooter>
          <div className="flex items-center justify-between gap-1 px-1 py-0.5">
            <div className="min-w-0 leading-tight">
              <div className="truncate text-sm font-medium">{me.user.displayName}</div>
              <StatusPill tone="primary" className="mt-0.5">
                {me.membership.role}
              </StatusPill>
            </div>
            <Form method="post" action="/logout">
              <Button variant="ghost" size="icon" type="submit" aria-label="Sign out">
                <LogOut />
              </Button>
            </Form>
          </div>
        </SidebarFooter>
      </Sidebar>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-8 items-center justify-between gap-2 border-b px-3">
          <Switchers
            locations={locations}
            currentLocationId={currentLocationId}
            organisations={organisations}
            orgId={me.organisation.id}
          />
          <ThemeToggle />
        </header>
        <div className="flex flex-1 flex-col gap-3 overflow-auto p-3">
          <Outlet />
        </div>
      </main>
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
      <h1 className="text-2xl font-semibold">
        {status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'Something went wrong'}
      </h1>
      <p className="mt-1 text-muted-foreground">{detail}</p>
      <Button asChild className="mt-2">
        <a href="/">Back to overview</a>
      </Button>
    </main>
  );
}
