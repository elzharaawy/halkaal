import type { Device, Location, StaffMember } from '@tably/domain';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatusPill,
} from '@tably/ui';
import { Link } from 'react-router';
import { PageHeader } from '../components/bits';
import { api } from '../lib/api.server';
import type { Route } from './+types/overview';

export const meta: Route.MetaFunction = () => [{ title: 'Overview · Tably HQ' }];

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
  const stats = [
    { label: 'Locations', value: loaderData.locations, to: '/locations' },
    { label: 'Active staff', value: loaderData.staff, to: '/staff' },
    { label: 'Paired devices', value: loaderData.devices, to: '/devices' },
  ];
  return (
    <>
      <PageHeader title="Overview" description="Your organisation at a glance." />
      <div className="grid gap-2 sm:grid-cols-3">
        {stats.map((s) => (
          <Card key={s.label}>
            <CardHeader>
              <CardDescription>{s.label}</CardDescription>
              <CardTitle className="text-2xl tabular-nums">{s.value ?? '–'}</CardTitle>
            </CardHeader>
            <CardContent>
              <Link to={s.to} className="text-sm text-primary hover:underline">
                Manage
              </Link>
            </CardContent>
          </Card>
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
          <StatusPill tone="success">Sign-in</StatusPill>
          <StatusPill tone="success">Locations</StatusPill>
          <StatusPill tone="success">Staff</StatusPill>
          <StatusPill tone="success">Devices</StatusPill>
          <Badge>Menu: next</Badge>
        </CardContent>
      </Card>
    </>
  );
}
