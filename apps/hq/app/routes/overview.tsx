import type { Device, Location, StaffMember } from '@tably/domain';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatTile,
  StatusPill,
} from '@tably/ui';
import { Link } from 'react-router';
import { PageHeader, usePermissions } from '../components/bits';
import { api } from '../lib/api.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/overview';

export const meta: Route.MetaFunction = () => [{ title: 'Overview · Tably HQ' }];

export const handle: PageHandle = { section: 'Operations', title: 'Overview' };

export async function loader({ context }: Route.LoaderArgs) {
  const [locations, staff, devices] = await Promise.all([
    api<{ locations: Location[] }>(context, '/locations'),
    api<{ staff: StaffMember[] }>(context, '/staff'),
    api<{ devices: Device[] }>(context, '/devices'),
  ]);
  // Staff and devices need permissions the user may lack: show "–" instead of failing the page.
  return {
    locations: locations.ok ? locations.data.locations.length : null,
    staff: staff.ok ? staff.data.staff.filter((s) => s.isActive).length : null,
    devices: devices.ok ? devices.data.devices.filter((d) => !d.revokedAt).length : null,
  };
}

export default function Overview({ loaderData }: Route.ComponentProps) {
  const perms = usePermissions();
  const stats = [
    { label: 'Locations', value: loaderData.locations, to: '/locations', needs: 'location:manage' },
    { label: 'Active staff', value: loaderData.staff, to: '/staff', needs: 'staff:manage' },
    { label: 'Paired devices', value: loaderData.devices, to: '/devices', needs: 'devices:manage' },
  ];
  return (
    <>
      <PageHeader description="Your organisation at a glance." />
      <div className="grid gap-2 sm:grid-cols-3">
        {stats.map((s) => (
          <StatTile
            key={s.label}
            label={s.label}
            value={s.value ?? '–'}
            detail={
              perms.includes(s.needs) ? (
                <Link to={s.to} className="font-medium text-primary hover:underline">
                  Manage
                </Link>
              ) : undefined
            }
          />
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Getting started</CardTitle>
          <CardDescription>
            Phase 1 builds the POS in slices; here is where things stand.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-1">
          {['Sign-in', 'Locations', 'Staff', 'Devices', 'Menu', 'Terminal', 'Kitchen display'].map(
            (s) => (
              <StatusPill key={s} tone="success">
                {s}
              </StatusPill>
            ),
          )}
          <StatusPill tone="primary">Payments</StatusPill>
          <StatusPill>Shifts: next</StatusPill>
        </CardContent>
      </Card>
    </>
  );
}
