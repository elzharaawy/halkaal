import {
  hourlyLabel,
  type Location,
  type RolesPage,
  type StaffOverview,
  type StaffOverviewRow,
  type StaffStatus,
} from '@tably/domain';
import {
  Avatar,
  Badge,
  Button,
  Card,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusPill,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '@tably/ui';
import {
  AlertTriangle,
  CalendarPlus,
  CalendarX2,
  Eye,
  Search,
  UserCheck,
  Users,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigation } from 'react-router';
import { PageHeader, StaffTabs, usePermissions, type ActionResult } from '../components/bits';
import { useClock, useClockOf } from '../components/location-clock';
import { AddStaffModal } from '../components/staff-manage';
import { apiOrThrow } from '../lib/api.server';
import { handleStaffAction } from '../lib/staff-manage.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff';

export const meta: Route.MetaFunction = () => [{ title: 'Staff · Tably HQ' }];

export const handle: PageHandle = { section: 'Staff', title: 'Staff' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const locs = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const currentLocationId =
    locs.locations.length === 1
      ? locs.locations[0]!.id
      : locs.locations.some((l) => l.id === saved)
        ? saved
        : null;
  const [overview, { roles }] = await Promise.all([
    apiOrThrow<StaffOverview>(context, '/staff/overview', {
      query: { locationId: currentLocationId },
    }),
    apiOrThrow<RolesPage>(context, '/roles'),
  ]);
  return {
    overview,
    roles,
    locations: locs.locations,
    currentLocationId,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  return handleStaffAction(request, context);
}

type StatusFilter = 'all' | 'on_shift' | 'not_in_yet' | 'off_duty' | 'on_leave' | 'inactive';

const formatUtcDay = (ymd: string) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${ymd}T12:00:00Z`));

function formatSalary(minor: number): string {
  return `${(minor / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  })} / yr`;
}

function StatusBadge({ status, isActive }: { status: StaffStatus; isActive: boolean }) {
  if (!isActive) return <StatusPill>Inactive</StatusPill>;
  switch (status) {
    case 'on_shift':
      return <StatusPill tone="success">On shift</StatusPill>;
    case 'on_break':
      return <StatusPill tone="info">On a break</StatusPill>;
    case 'not_in_yet':
      return <StatusPill tone="warning">Not in yet</StatusPill>;
    case 'on_leave':
      return <StatusPill>On leave</StatusPill>;
    case 'off_duty':
      return <StatusPill>Off duty</StatusPill>;
  }
}

function SummaryTile({
  icon,
  label,
  value,
  detail,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  detail: string;
}) {
  return (
    <Card className="flex items-center gap-2 p-2.5">
      <span
        aria-hidden
        className="flex size-5.5 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary [&_svg]:size-2.5"
      >
        {icon}
      </span>
      <div className="min-w-0">
        <div className="text-body text-muted-foreground">{label}</div>
        <div className="text-display font-semibold tabular-nums">{value}</div>
        <div className="truncate text-body-sm text-muted-foreground">{detail}</div>
      </div>
    </Card>
  );
}

function StaffRow({
  m,
  canSeePay,
  canSeeRota,
  showLocation,
  fallbackLocationId,
}: {
  m: StaffOverviewRow;
  canSeePay: boolean;
  canSeeRota: boolean;
  showLocation: boolean;
  fallbackLocationId: string | undefined;
}) {
  const clockOf = useClockOf();
  const clock = clockOf(m.clockLocationId ?? fallbackLocationId);
  const subLogin = m.email ?? (m.hasPin ? 'Terminal PIN' : 'No login');
  const roleNames = m.jobRoles.map((r) => r.name).join(' · ');
  const payRates = m.jobRoles
    .filter((r) => r.rateMinor !== null)
    .map((r) => hourlyLabel(r.rateMinor!))
    .join(' · ');

  let todayTop = '—';
  if (m.status === 'on_leave' && m.leave) todayTop = m.leave.policyName;
  else if (canSeeRota && m.todayShift)
    todayTop = `${clock.time(m.todayShift.startsAt)} – ${clock.time(m.todayShift.endsAt)}`;
  else if (canSeeRota) todayTop = 'No shift today';

  let todaySub: ReactNode = null;
  if (m.status === 'on_leave' && m.leave) {
    todaySub = (
      <span className="text-body-sm text-muted-foreground">
        Back {formatUtcDay(m.leave.backOn)}
      </span>
    );
  } else if (m.clocked?.onBreakSince) {
    todaySub = (
      <span className="text-body-sm text-muted-foreground">
        Break since {clock.time(m.clocked.onBreakSince)}
      </span>
    );
  } else if (m.clocked && !m.clocked.clockedOutAt) {
    todaySub = (
      <span className="text-body-sm text-muted-foreground">
        In at {clock.time(m.clocked.clockedInAt)}
        {m.lateMinutes ? (
          <span className="font-medium text-warning"> · {m.lateMinutes} min late</span>
        ) : null}
      </span>
    );
  } else if (m.clocked?.clockedOutAt) {
    todaySub = (
      <span className="text-body-sm text-muted-foreground">
        Out at {clock.time(m.clocked.clockedOutAt)}
        {m.lateMinutes ? (
          <span className="font-medium text-warning"> · {m.lateMinutes} min late</span>
        ) : null}
      </span>
    );
  } else if (m.status === 'not_in_yet' && m.lateMinutes) {
    todaySub = (
      <span className="text-body-sm font-medium text-warning">{m.lateMinutes} min late</span>
    );
  }

  return (
    <TableRow className={!m.isActive ? 'opacity-70' : undefined}>
      <TableCell>
        <div className="flex items-center gap-1.5">
          <Avatar name={m.displayName} tone="soft" size="md" />
          <div className="min-w-0">
            <div className="truncate font-medium">{m.displayName}</div>
            <div className="truncate text-body-sm text-muted-foreground">{subLogin}</div>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <Badge tone={m.roleKey === 'owner' ? 'primary' : 'neutral'}>{m.roleName}</Badge>
      </TableCell>
      {showLocation ? <TableCell>{m.locationName ?? 'All locations'}</TableCell> : null}
      <TableCell>
        {canSeePay ? (
          m.employmentType === 'salaried' && m.salaryMinor !== null ? (
            <div>
              <div>{roleNames || m.roleName}</div>
              <div className="text-body-sm text-muted-foreground tabular-nums">
                {formatSalary(m.salaryMinor)}
              </div>
            </div>
          ) : m.jobRoles.length > 0 ? (
            <div>
              <div>{roleNames}</div>
              <div className="text-body-sm text-muted-foreground tabular-nums">
                {payRates || 'Set up pay'}
              </div>
            </div>
          ) : (
            <div>
              <div>No job role</div>
              <div className="text-body-sm text-muted-foreground">Set up pay</div>
            </div>
          )
        ) : (
          <div>{roleNames || 'No job role'}</div>
        )}
      </TableCell>
      <TableCell className="whitespace-nowrap tabular-nums">
        <div>{todayTop}</div>
        {todaySub}
      </TableCell>
      <TableCell>
        <div className="flex flex-col items-start gap-0.5">
          <StatusBadge status={m.status} isActive={m.isActive} />
          {m.pinLockedUntil ? (
            <span className="text-body-sm font-medium text-warning">
              PIN locked until {clock.time(m.pinLockedUntil)}
            </span>
          ) : null}
          {m.clocked?.checks.length ? (
            <div className="flex flex-wrap gap-0.5">
              {m.clocked.checks.map((c) => (
                <StatusPill key={c} tone="warning">
                  {c}
                </StatusPill>
              ))}
            </div>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="text-right">
        <Button asChild variant="outline" size="icon" aria-label={`View ${m.displayName}`}>
          <Link to={`/staff/${m.membershipId}`}>
            <Eye aria-hidden />
          </Link>
        </Button>
      </TableCell>
    </TableRow>
  );
}

const ALL_ROLES = '__all__';

export default function Staff({ loaderData }: Route.ComponentProps) {
  const { overview, roles, locations, currentLocationId } = loaderData;
  const perms = usePermissions();
  const clock = useClock();
  const clockOf = useClockOf();
  const nav = useNavigation();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState(ALL_ROLES);

  const current = locations.find((l) => l.id === currentLocationId);
  const showLocationCol = currentLocationId === null;
  const activePeople = overview.staff.filter((m) => m.isActive);
  const inactiveCount = overview.staff.length - activePeople.length;
  const { tiles } = overview;

  const counts = {
    all: activePeople.length,
    on_shift: tiles.onShiftNow,
    not_in_yet: tiles.notInYet ?? 0,
    off_duty: activePeople.filter((m) => m.status === 'off_duty').length,
    on_leave: tiles.onLeaveToday,
    inactive: inactiveCount,
  };

  const query = search.trim().toLowerCase();
  const filtered = overview.staff.filter((m) => {
    if (statusFilter === 'inactive') {
      if (m.isActive) return false;
    } else {
      if (!m.isActive) return false;
      if (statusFilter === 'on_shift') {
        if (m.status !== 'on_shift' && m.status !== 'on_break') return false;
      } else if (statusFilter !== 'all' && m.status !== statusFilter) {
        return false;
      }
    }
    if (roleFilter !== ALL_ROLES && !m.jobRoles.some((r) => r.id === roleFilter)) return false;
    if (query) {
      const hay =
        `${m.displayName} ${m.email ?? ''} ${m.roleName} ${m.jobRoles.map((r) => r.name).join(' ')}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const roleDetail =
    tiles.roleBreakdown.length > 0
      ? tiles.roleBreakdown.map((r) => `${r.count} ${r.roleName}`).join(' · ')
      : `${tiles.totalStaff} active`;

  const onShiftParts = [`${tiles.onBreak} on a break`];
  if (overview.canSeeRota && tiles.notInYet !== null)
    onShiftParts.push(`${tiles.notInYet} not in yet`);

  const leaveDetail =
    tiles.leaveBreakdown.length > 0
      ? tiles.leaveBreakdown.map((l) => `${l.count} ${l.label}`).join(' · ')
      : 'None today';

  const openShiftsDetail =
    tiles.openShiftRoles.length > 0 ? tiles.openShiftRoles.join(' · ') : 'All covered';

  const filterTabs: { key: StatusFilter; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'on_shift', label: 'On shift', count: counts.on_shift },
    ...(overview.canSeeRota
      ? [{ key: 'not_in_yet' as const, label: 'Not in yet', count: counts.not_in_yet }]
      : []),
    { key: 'off_duty', label: 'Off duty', count: counts.off_duty },
    { key: 'on_leave', label: 'On leave', count: counts.on_leave },
    ...(inactiveCount > 0
      ? [{ key: 'inactive' as const, label: 'Inactive', count: counts.inactive }]
      : []),
  ];

  const colCount = 5 + (showLocationCol ? 1 : 0);

  return (
    <div
      className={cn('grid gap-3', nav.state === 'loading' && 'opacity-70')}
      aria-busy={nav.state === 'loading'}
    >
      <PageHeader
        description={
          current
            ? `Your team at ${current.name}: who is working, their shifts and their access.`
            : 'Everyone you manage, across all locations.'
        }
        actions={
          <>
            {perms.includes('payroll:run') ||
            perms.includes('location:manage') ||
            perms.includes('staff:manage') ? (
              <Button asChild variant="outline">
                <Link to="/staff/job-roles">Job roles</Link>
              </Button>
            ) : null}
            <AddStaffModal
              locations={locations}
              currentLocationId={currentLocationId}
              roles={roles}
            />
          </>
        }
      />
      <StaffTabs />

      {overview.behindRelays.length > 0 ? (
        <div
          role="status"
          className="flex items-start gap-1.5 rounded-lg border bg-warning-soft/50 px-2 py-1.5 text-body-sm text-foreground"
        >
          <AlertTriangle className="mt-0.25 size-2 shrink-0 text-warning" aria-hidden />
          <div className="grid gap-0.25">
            {overview.behindRelays.map((r) => {
              const rClock = clockOf(r.locationId);
              return (
                <p key={r.locationId}>
                  {r.locationName}’s Relay{' '}
                  {r.since
                    ? `has not synced since ${rClock.dayTime(r.since)}`
                    : 'has not synced yet'}
                  , so clock-ins may be out of date.
                </p>
              );
            })}
          </div>
        </div>
      ) : null}

      <div
        className={cn(
          'grid gap-2 md:grid-cols-2',
          overview.canSeeRota ? 'xl:grid-cols-4' : 'xl:grid-cols-3',
        )}
      >
        <SummaryTile
          icon={<Users aria-hidden />}
          label="Total staff"
          value={tiles.totalStaff}
          detail={roleDetail}
        />
        <SummaryTile
          icon={<UserCheck aria-hidden />}
          label="On shift now"
          value={tiles.onShiftNow}
          detail={onShiftParts.join(' · ')}
        />
        <SummaryTile
          icon={<CalendarX2 aria-hidden />}
          label="On leave today"
          value={tiles.onLeaveToday}
          detail={leaveDetail}
        />
        {overview.canSeeRota && tiles.openShiftsThisWeek !== null ? (
          <SummaryTile
            icon={<CalendarPlus aria-hidden />}
            label="Open shifts this week"
            value={tiles.openShiftsThisWeek}
            detail={openShiftsDetail}
          />
        ) : null}
      </div>

      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-2 py-1.5">
          <div
            role="tablist"
            aria-label="Filter by status"
            className="inline-flex flex-wrap gap-0.5 rounded-lg bg-muted p-0.5"
          >
            {filterTabs.map((t) => {
              const selected = statusFilter === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setStatusFilter(t.key)}
                  className={cn(
                    'inline-flex h-4 items-center gap-0.75 rounded-md px-1.5 text-body-sm whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                    selected
                      ? 'bg-surface font-medium text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span>{t.label}</span>
                  <span className="tabular-nums opacity-75">{t.count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1 max-sm:w-full">
            <div className="relative w-25 max-sm:flex-1">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-1.5 top-1/2 size-2 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Search staff"
                placeholder="Search staff"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-4.5 pl-4"
              />
            </div>
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger aria-label="Filter by job role" className="h-4.5 w-auto min-w-20">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_ROLES}>All job roles</SelectItem>
                {overview.jobRoles.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table aria-label="Staff" className="w-full caption-bottom border-collapse text-body">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                {showLocationCol ? <TableHead>Location</TableHead> : null}
                <TableHead>{overview.canSeePay ? 'Job role & pay' : 'Job role'}</TableHead>
                <TableHead>Today</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={colCount + 1}
                    className="py-4 text-center text-muted-foreground"
                  >
                    {overview.staff.length === 0
                      ? 'No staff here yet.'
                      : 'No staff match the current filters.'}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((m) => (
                  <StaffRow
                    key={m.membershipId}
                    m={m}
                    canSeePay={overview.canSeePay}
                    canSeeRota={overview.canSeeRota}
                    showLocation={showLocationCol}
                    fallbackLocationId={locations[0]?.id}
                  />
                ))
              )}
            </TableBody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-2 py-1.5 text-body-sm text-muted-foreground">
          <span>
            {statusFilter === 'all' && !query && roleFilter === ALL_ROLES
              ? inactiveCount > 0
                ? `Showing ${activePeople.length} active people (${inactiveCount} inactive in tab)`
                : `Showing all ${activePeople.length} people`
              : statusFilter === 'inactive'
                ? `Showing ${filtered.length} inactive people`
                : `Showing ${filtered.length} of ${activePeople.length} active people`}
          </span>
          <span className="tabular-nums">
            {clock.day(overview.now)} · updated {clock.time(overview.now)}
          </span>
        </div>
      </Card>
    </div>
  );
}
