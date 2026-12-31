import {
  durationLabel,
  formatMinor,
  hourlyLabel,
  type Location,
  type RolesPage,
  type StaffActivityKind,
  type StaffDayStatus,
  type StaffDetails,
  type StaffStatus,
} from '@tably/domain';
import {
  Avatar,
  Button,
  Card,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTrigger,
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
  ArrowLeft,
  ArrowRightLeft,
  CalendarCheck,
  Clock,
  Coffee,
  CreditCard,
  HandCoins,
  Landmark,
  LogIn,
  LogOut,
  ReceiptText,
  RotateCcw,
  Settings2,
} from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { Link, useNavigate, useNavigation } from 'react-router';
import { PageHeader, type ActionResult } from '../components/bits';
import { useClockOf } from '../components/location-clock';
import { OrderLink } from '../components/order-panel';
import { ManageStaff } from '../components/staff-manage';
import { apiOrThrow } from '../lib/api.server';
import { handleStaffAction } from '../lib/staff-manage.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/staff-details';

export const meta: Route.MetaFunction = ({ data }) => [
  { title: `${data?.details?.member.displayName ?? 'Staff details'} · Tably HQ` },
];

export const handle: PageHandle = {
  section: 'Staff',
  title: 'Staff details',
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const queryLoc = url.searchParams.get('locationId');
  const savedLoc = await readLocationId(request);
  const requestedLoc = queryLoc || savedLoc;
  const [details, locs, { roles }] = await Promise.all([
    apiOrThrow<StaffDetails>(context, `/staff/${params.membershipId}`, {
      query: { locationId: requestedLoc },
    }),
    apiOrThrow<{ locations: Location[] }>(context, '/locations'),
    apiOrThrow<RolesPage>(context, '/roles'),
  ]);
  return {
    details,
    locations: locs.locations,
    roles,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  return handleStaffAction(request, context);
}

const formatUtc = (ymd: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(
    new Date(`${ymd}T12:00:00Z`),
  );

const formatWeekRange = (start: string, end: string) =>
  `${formatUtc(start, { month: 'short', day: 'numeric' })} – ${formatUtc(end, {
    month: 'short',
    day: 'numeric',
  })}`;

const formatLeaveDates = (startsOn: string, endsOn: string) => {
  if (startsOn === endsOn) return formatUtc(startsOn, { month: 'short', day: 'numeric' });
  const sameMonth = startsOn.slice(0, 7) === endsOn.slice(0, 7);
  if (sameMonth) {
    return `${formatUtc(startsOn, { month: 'short', day: 'numeric' })} – ${Number(endsOn.slice(8, 10))}`;
  }
  return `${formatUtc(startsOn, { month: 'short', day: 'numeric' })} – ${formatUtc(endsOn, {
    month: 'short',
    day: 'numeric',
  })}`;
};

function formatSalary(minor: number): string {
  return `${(minor / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  })} / yr`;
}

function MemberStatusPill({ status, isActive }: { status: StaffStatus; isActive: boolean }) {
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

function DayStatusPill({
  status,
  lateMinutes,
}: {
  status: StaffDayStatus;
  lateMinutes: number | null;
}) {
  switch (status) {
    case 'worked':
      return <StatusPill tone="success">Worked</StatusPill>;
    case 'late':
      return <StatusPill tone="warning">{lateMinutes ?? 6} min late</StatusPill>;
    case 'on_shift':
      return <StatusPill tone="success">On shift</StatusPill>;
    case 'on_break':
      return <StatusPill tone="info">On a break</StatusPill>;
    case 'not_in_yet':
      return <StatusPill tone="warning">Not in yet</StatusPill>;
    case 'missed':
      return <StatusPill tone="warning">Missed</StatusPill>;
    case 'planned':
      return <StatusPill tone="info">Planned</StatusPill>;
    case 'on_leave':
      return <StatusPill>On leave</StatusPill>;
    case 'day_off':
      return <StatusPill>Day off</StatusPill>;
  }
}

function activityIcon(kind: StaffActivityKind): ReactNode {
  switch (kind) {
    case 'clock_in':
      return <LogIn aria-hidden />;
    case 'clock_out':
      return <LogOut aria-hidden />;
    case 'break_start':
    case 'break_end':
      return <Coffee aria-hidden />;
    case 'order_opened':
      return <ReceiptText aria-hidden />;
    case 'payment':
      return <CreditCard aria-hidden />;
    case 'refund':
      return <RotateCcw aria-hidden />;
    case 'order_move':
      return <ArrowRightLeft aria-hidden />;
    case 'drawer_opened':
      return <Landmark aria-hidden />;
  }
}

function ActivityText({ text, orderId }: { text: string; orderId: string | null }) {
  if (!orderId) return <span>{text}</span>;
  const match = text.match(/#\d+/);
  if (!match || match.index === undefined) return <span>{text}</span>;
  const before = text.slice(0, match.index);
  const num = match[0];
  const after = text.slice(match.index + num.length);
  return (
    <span>
      {before}
      <OrderLink id={orderId}>{num}</OrderLink>
      {after}
    </span>
  );
}

function WeekTile({
  icon,
  label,
  value,
  detail,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <Card className="flex items-start gap-1.5 p-2">
      <span
        aria-hidden
        className="flex size-5.5 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary [&_svg]:size-2.5"
      >
        {icon}
      </span>
      <div className="min-w-0">
        <div className="text-body text-muted-foreground">{label}</div>
        <div className="text-title font-semibold tabular-nums">{value}</div>
        {detail ? <div className="text-body-sm text-muted-foreground">{detail}</div> : null}
      </div>
    </Card>
  );
}

export default function StaffDetailsPage({ loaderData }: Route.ComponentProps) {
  const { details, locations, roles } = loaderData;
  const {
    member,
    location,
    locationChoices,
    relayBehind,
    jobRoleNames,
    profile,
    pay,
    leave,
    week,
    recentActivity,
  } = details;
  const clockOf = useClockOf();
  const clock = clockOf(location?.id ?? locations[0]?.id);
  const navigate = useNavigate();
  const nav = useNavigation();

  const signInLabel =
    member.hasPin && member.hasPassword
      ? 'Terminal PIN & HQ login'
      : member.hasPin
        ? 'Terminal PIN'
        : member.hasPassword
          ? 'HQ login'
          : 'None';

  const todayRow = week?.days.find((d) => d.isToday) ?? null;

  const tileItems: ReactNode[] = [];
  if (week?.orders) {
    tileItems.push(
      <WeekTile
        key="orders"
        icon={<ReceiptText aria-hidden />}
        label="Orders"
        value={week.orders.count}
        detail={`${formatMinor(week.orders.netMinor)} net`}
      />,
    );
  }
  if (week?.tips) {
    tileItems.push(
      <WeekTile
        key="tips"
        icon={<HandCoins aria-hidden />}
        label="Tips"
        value={formatMinor(week.tips.amountMinor)}
        detail={`${week.tips.paymentCount} ${week.tips.paymentCount === 1 ? 'payment' : 'payments'}`}
      />,
    );
  }
  if (week?.attendance) {
    tileItems.push(
      <WeekTile
        key="attendance"
        icon={<CalendarCheck aria-hidden />}
        label="Attendance"
        value={`${week.attendance.attended} of ${week.attendance.scheduled}`}
        detail={
          relayBehind
            ? 'Relay behind · clock may be missing'
            : `${week.attendance.lateCount} ${week.attendance.lateCount === 1 ? 'time' : 'times'} late`
        }
      />,
    );
  }
  if (week) {
    tileItems.push(
      <WeekTile
        key="hours"
        icon={<Clock aria-hidden />}
        label="Hours"
        value={durationLabel(week.hours.workedSeconds)}
        detail={
          week.hours.plannedSeconds !== null
            ? `of ${durationLabel(week.hours.plannedSeconds)}`
            : undefined
        }
      />,
    );
  }

  const tileColsClass =
    tileItems.length >= 4
      ? 'xl:grid-cols-4'
      : tileItems.length === 3
        ? 'xl:grid-cols-3'
        : tileItems.length === 2
          ? 'xl:grid-cols-2'
          : 'xl:grid-cols-1';

  return (
    <div
      className={cn('grid gap-3', nav.state === 'loading' && 'opacity-70')}
      aria-busy={nav.state === 'loading'}
    >
      <PageHeader
        description="Profile, this week’s shifts and recent activity."
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/staff">
                <ArrowLeft aria-hidden /> Back to staff
              </Link>
            </Button>
            {member.canManage ? (
              <Sheet>
                <SheetTrigger asChild>
                  <Button>
                    <Settings2 aria-hidden /> Manage
                  </Button>
                </SheetTrigger>
                <SheetContent
                  title={member.displayName}
                  description={`${member.roleName} · ${member.locationName ?? 'All locations'}`}
                >
                  <ManageStaff member={member} roles={roles} locations={locations} />
                </SheetContent>
              </Sheet>
            ) : null}
          </>
        }
      />

      {relayBehind && location ? (
        <div
          role="status"
          className="flex items-start gap-1.5 rounded-lg border bg-warning-soft/50 px-2 py-1.5 text-body-sm text-foreground"
        >
          <AlertTriangle className="mt-0.25 size-2 shrink-0 text-warning" aria-hidden />
          <p>
            {location.name}’s Relay{' '}
            {relayBehind.since
              ? `has not synced since ${clock.dayTime(relayBehind.since)}`
              : 'has not synced yet'}
            , so clock-ins may be out of date.
          </p>
        </div>
      ) : null}

      {!location && locationChoices.length > 0 ? (
        <Card className="flex flex-wrap items-center justify-between gap-2 p-2.5">
          <div>
            <h2 className="text-body-lg font-semibold">Choose a location</h2>
            <p className="text-body-sm text-muted-foreground">
              {member.displayName} has access to all locations and no home location set. Choose one
              to view this week’s shifts and activity.
            </p>
          </div>
          <Select
            onValueChange={(id) => {
              void navigate(`/staff/${member.membershipId}?locationId=${encodeURIComponent(id)}`);
            }}
          >
            <SelectTrigger aria-label="Choose a location" className="w-28">
              <SelectValue placeholder="Select location" />
            </SelectTrigger>
            <SelectContent>
              {locationChoices.map((l) => (
                <SelectItem key={l.id} value={l.id}>
                  {l.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Card>
      ) : null}

      <div className="grid items-start gap-2 lg:grid-cols-[320px_minmax(0,1fr)]">
        <div className="grid gap-2">
          <Card className="overflow-hidden p-0">
            <div className="grid justify-items-center gap-0.5 px-2.5 pb-2.5 pt-3 text-center">
              <Avatar name={member.displayName} tone="soft" className="mb-1 size-9 text-title" />
              <h2 className="text-title-sm font-semibold">{member.displayName}</h2>
              {jobRoleNames.length > 0 ? (
                <p className="text-body text-muted-foreground">{jobRoleNames.join(' · ')}</p>
              ) : null}
              <div className="mt-1 flex flex-col items-center gap-0.5">
                <MemberStatusPill status={member.status} isActive={member.isActive} />
                {member.pinLockedUntil ? (
                  <span className="text-body-sm font-medium text-warning">
                    PIN locked until {clock.time(member.pinLockedUntil)}
                  </span>
                ) : null}
                {member.checks.length > 0 ? (
                  <div className="mt-0.5 flex flex-wrap justify-center gap-0.5">
                    {member.checks.map((c) => (
                      <StatusPill key={c} tone="warning">
                        {c}
                      </StatusPill>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            <dl className="divide-y border-t text-body">
              <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                <dt className="text-muted-foreground">Role</dt>
                <dd className="font-medium">{member.roleName}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                <dt className="text-muted-foreground">Location</dt>
                <dd className="text-right font-medium">
                  {location ? (
                    member.locationId === null && locationChoices.length > 1 ? (
                      <Select
                        value={location.id}
                        onValueChange={(id) => {
                          void navigate(
                            `/staff/${member.membershipId}?locationId=${encodeURIComponent(id)}`,
                          );
                        }}
                      >
                        <SelectTrigger
                          aria-label="Location"
                          className="h-4 w-auto border-0 px-1 font-medium shadow-none"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {locationChoices.map((l) => (
                            <SelectItem key={l.id} value={l.id}>
                              {l.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      location.name
                    )
                  ) : (
                    'All locations'
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                <dt className="text-muted-foreground">Sign-in</dt>
                <dd className="font-medium">{signInLabel}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                <dt className="text-muted-foreground">HQ email</dt>
                <dd className="truncate font-medium">{member.email ?? 'None'}</dd>
              </div>
              {profile ? (
                <Fragment>
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                    <dt className="text-muted-foreground">Employment</dt>
                    <dd className="font-medium">
                      {profile.employmentType === 'salaried' ? 'Salaried' : 'Hourly'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                    <dt className="text-muted-foreground">Started</dt>
                    <dd className="font-medium tabular-nums">
                      {profile.startedOn
                        ? formatUtc(profile.startedOn, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })
                        : '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                    <dt className="text-muted-foreground">Payroll id</dt>
                    <dd className="font-medium tabular-nums">{profile.payrollId ?? '—'}</dd>
                  </div>
                </Fragment>
              ) : null}
              {week?.canSeeRota ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                  <dt className="text-muted-foreground">Today’s shift</dt>
                  <dd className="font-medium tabular-nums">
                    {todayRow?.shift
                      ? `${clock.time(todayRow.shift.startsAt)} – ${clock.time(todayRow.shift.endsAt)}`
                      : 'No shift today'}
                  </dd>
                </div>
              ) : null}
            </dl>
          </Card>

          {pay ? (
            <Card className="overflow-hidden p-0">
              <div className="flex h-6.5 items-center justify-between gap-2 px-2.5">
                <h3 className="text-body-lg font-semibold">Job roles &amp; pay</h3>
                <Link
                  to={`/staff/${member.membershipId}/pay`}
                  className="text-body-sm font-medium text-primary hover:underline"
                >
                  Change
                </Link>
              </div>
              <dl className="divide-y border-t text-body">
                {pay.employmentType === 'salaried' ? (
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                    <dt>
                      <span className="block font-medium">Salary</span>
                      <span className="block text-body-sm text-muted-foreground">Salaried</span>
                    </dt>
                    <dd className="font-medium tabular-nums">
                      {pay.salaryMinor !== null ? formatSalary(pay.salaryMinor) : 'Not set'}
                    </dd>
                  </div>
                ) : null}
                {pay.roles.length === 0 ? (
                  <div className="px-2.5 py-1.5 text-body-sm text-muted-foreground">
                    No job roles set up yet.
                  </div>
                ) : (
                  pay.roles.map((r) => {
                    const sub = [r.isDefault ? 'Default' : null, r.tipped ? 'Tipped' : null]
                      .filter(Boolean)
                      .join(' · ')
                      .replace('Default · Tipped', 'Default · tipped');
                    return (
                      <div
                        key={r.jobRoleId}
                        className="flex items-center justify-between gap-2 px-2.5 py-1"
                      >
                        <dt>
                          <span className="block font-medium">{r.jobRoleName}</span>
                          {sub ? (
                            <span className="block text-body-sm text-muted-foreground">{sub}</span>
                          ) : null}
                        </dt>
                        <dd className="font-medium tabular-nums">{hourlyLabel(r.rateMinor)}</dd>
                      </div>
                    );
                  })
                )}
              </dl>
            </Card>
          ) : null}

          <Card className="overflow-hidden p-0">
            <div className="flex h-6.5 items-center justify-between gap-2 px-2.5">
              <h3 className="text-body-lg font-semibold">Leave</h3>
              <Link to="/leave" className="text-body-sm font-medium text-primary hover:underline">
                Open leave
              </Link>
            </div>
            <dl className="divide-y border-t text-body">
              {leave.balances.filter((b) => b.trackedBy !== 'none').length === 0 ? (
                <div className="px-2.5 py-1.5 text-body-sm text-muted-foreground">
                  No leave balances tracked.
                </div>
              ) : (
                leave.balances
                  .filter((b) => b.trackedBy !== 'none')
                  .map((b) => (
                    <div
                      key={b.policyId}
                      className="flex items-center justify-between gap-2 px-2.5 py-1"
                    >
                      <dt className="text-muted-foreground">{b.name} left</dt>
                      <dd className="font-medium tabular-nums">
                        {b.availableSeconds !== null
                          ? durationLabel(b.availableSeconds)
                          : 'Not reported'}
                      </dd>
                    </div>
                  ))
              )}
              <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                <dt className="text-muted-foreground">Next leave</dt>
                <dd className="font-medium tabular-nums">
                  {leave.nextLeave
                    ? `${formatLeaveDates(leave.nextLeave.startsOn, leave.nextLeave.endsOn)} · ${leave.nextLeave.policyName}`
                    : 'None'}
                </dd>
              </div>
            </dl>
          </Card>
        </div>

        <div className="grid min-w-0 gap-2">
          {week ? (
            <div className="grid gap-1.5">
              <div className="flex h-3 items-center justify-between gap-2">
                <h3 className="text-body-lg font-semibold">
                  This week
                  <span className="ml-1 text-body-sm font-normal text-muted-foreground">
                    {formatWeekRange(week.start, week.end)}
                  </span>
                </h3>
                {week.canSeeRota ? (
                  <Link
                    to="/rota"
                    className="text-body-sm font-medium text-primary hover:underline"
                  >
                    Open rota
                  </Link>
                ) : null}
              </div>
              <div className={cn('grid grid-cols-1 gap-1.5 sm:grid-cols-2', tileColsClass)}>
                {tileItems}
              </div>
            </div>
          ) : null}

          {week ? (
            <Card className="overflow-hidden p-0">
              <div className="flex h-6.5 items-center justify-between gap-2 px-2.5">
                <h3 className="text-body-lg font-semibold">Shifts</h3>
                <Link
                  to={location ? `/timesheets/${member.membershipId}` : '/timesheets'}
                  className="text-body-sm font-medium text-primary hover:underline"
                >
                  Open timesheet
                </Link>
              </div>
              <div className="overflow-x-auto border-t">
                <table
                  aria-label="This week's shifts"
                  className="w-full caption-bottom border-collapse text-body"
                >
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-2.5">Day</TableHead>
                      {week.canSeeRota ? <TableHead>Shift</TableHead> : null}
                      <TableHead>Job role</TableHead>
                      <TableHead>Clocked</TableHead>
                      <TableHead className="text-right">Worked</TableHead>
                      <TableHead className="pr-2.5">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {week.days.map((d) => {
                      const roleName = d.clocked?.jobRoleName ?? d.shift?.jobRoleName ?? null;
                      const clockedLabel = d.clocked
                        ? `${clock.time(d.clocked.clockedInAt)} – ${d.clocked.clockedOutAt ? clock.time(d.clocked.clockedOutAt) : 'now'}`
                        : null;
                      return (
                        <TableRow key={d.day} className={d.isToday ? 'bg-background' : undefined}>
                          <TableCell className="h-5.5 whitespace-nowrap pl-2.5 font-medium">
                            {formatUtc(d.day, {
                              weekday: 'short',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </TableCell>
                          {week.canSeeRota ? (
                            <TableCell className="h-5.5 whitespace-nowrap tabular-nums">
                              {d.shift ? (
                                `${clock.time(d.shift.startsAt)} – ${clock.time(d.shift.endsAt)}`
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                          ) : null}
                          <TableCell className="h-5.5 whitespace-nowrap">
                            {roleName ?? <span className="text-muted-foreground">—</span>}
                          </TableCell>
                          <TableCell className="h-5.5 whitespace-nowrap tabular-nums">
                            {clockedLabel ?? <span className="text-muted-foreground">—</span>}
                          </TableCell>
                          <TableCell className="h-5.5 whitespace-nowrap text-right tabular-nums">
                            {d.workedSeconds !== null ? (
                              durationLabel(d.workedSeconds)
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="h-5.5 pr-2.5">
                            <div className="flex flex-wrap items-center gap-0.5">
                              <DayStatusPill status={d.status} lateMinutes={d.lateMinutes} />
                              {d.clocked?.checks.map((c) => (
                                <StatusPill key={c} tone="warning">
                                  {c}
                                </StatusPill>
                              ))}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </table>
              </div>
            </Card>
          ) : null}

          <Card className="overflow-hidden p-0">
            <div className="flex h-6.5 items-center justify-between gap-2 px-2.5">
              <h3 className="text-body-lg font-semibold">Recent activity</h3>
            </div>
            {recentActivity.length === 0 ? (
              <div className="border-t px-2.5 py-2.5 text-body-sm text-muted-foreground">
                No recent activity recorded yet.
              </div>
            ) : (
              <ul className="divide-y border-t">
                {recentActivity.map((item) => (
                  <li key={item.id} className="flex items-center gap-1.5 px-2.5 py-1.25 text-body">
                    <span
                      aria-hidden
                      className="flex size-4.5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-2"
                    >
                      {activityIcon(item.kind)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <ActivityText text={item.text} orderId={item.orderId} />
                    </div>
                    <time
                      dateTime={item.at}
                      className="shrink-0 whitespace-nowrap text-body-sm text-muted-foreground tabular-nums"
                    >
                      {clock.recent(item.at, new Date(details.now))}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
