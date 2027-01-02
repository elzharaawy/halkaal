import { schema } from '@tably/db/pg';
import {
  STAFF_LATE_GRACE_MINUTES,
  beyondAccess,
  formatMinor,
  orderPlace,
  ratesOn,
  tradingDay,
  type StaffActivityKind,
  type StaffDayStatus,
  type StaffDetails,
  type StaffOverview,
  type StaffOverviewRow,
  type StaffStatus,
} from '@tably/domain';
import {
  CHECK_LABEL,
  checks,
  plannedSeconds,
  roundEntry,
  workedSeconds,
  workweekOf,
} from '@tably/labour';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { and2, assertLocationAccess, locationScope, membershipScope } from '../authz';
import type { AccessClaims } from '../auth/claims';
import type { Tx } from '../db';
import { notFound } from '../errors';
import { balancesOf, policiesOf } from '../leave/requests';
import { relaysBehind } from '../relay/behind';
import { staffSalesForMember } from '../reports/sales';
import { addDays } from '../routes/rota';
import { labourSettingsOf } from '../routes/timesheets';

const {
  diningTables,
  jobRoles,
  leaveRequests,
  locations,
  memberships,
  orderMoves,
  orders,
  payments,
  roles,
  rotaShifts,
  shifts,
  staffProfiles,
  staffRates,
  timeBreaks,
  timeEntries,
  users,
} = schema;

type Place = typeof locations.$inferSelect;
type EntryRow = typeof timeEntries.$inferSelect;
type BreakRow = typeof timeBreaks.$inferSelect;
type ShiftRow = typeof rotaShifts.$inferSelect;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const LEAVE_KIND_LABEL = { pto: 'PTO', sick: 'sick', unpaid: 'unpaid' } as const;

const canSeeRota = (c: AccessClaims) =>
  ['staff:schedule', 'time:approve', 'payroll:run'].some((p) => c.perms.includes(p));

const canSeePayFor = (c: AccessClaims, businessId: string | null) =>
  c.perms.includes('payroll:run') &&
  !c.lid &&
  (!c.bid || (businessId !== null && c.bid === businessId));

const lateMinutesOf = (shiftStartsAt: Date, at: Date): number | null => {
  const diffMs = at.getTime() - shiftStartsAt.getTime();
  return diffMs > STAFF_LATE_GRACE_MINUTES * 60_000
    ? Math.max(STAFF_LATE_GRACE_MINUTES + 1, Math.floor(diffMs / 60_000))
    : null;
};

/** The job somebody does by default, then the others by name. */
const defaultJobFirst =
  (defaultId: string | null | undefined) =>
  (a: { id: string; name: string }, b: { id: string; name: string }): number =>
    Number(b.id === defaultId) - Number(a.id === defaultId) || a.name.localeCompare(b.name);

const toBreakList = (bs: BreakRow[]) =>
  bs.map((b) => ({
    startedAt: b.startedAt.toISOString(),
    endedAt: iso(b.endedAt),
    paid: b.paid,
  }));

const forLabour = (e: EntryRow, bs: BreakRow[]) => ({
  clockedInAt: e.clockedInAt.toISOString(),
  clockedOutAt: iso(e.clockedOutAt),
  breaks: toBreakList(bs),
});

/** Match each published shift to at most one time entry on the same day, closest in start time. */
function matchShiftsToEntries(shiftsOnDay: ShiftRow[], entriesOnDay: EntryRow[]) {
  const matched = new Map<string, EntryRow>();
  const used = new Set<string>();
  const sortedShifts = [...shiftsOnDay].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  for (const s of sortedShifts) {
    let best: EntryRow | null = null;
    let bestDiff = Infinity;
    for (const e of entriesOnDay) {
      if (used.has(e.id)) continue;
      const diff = Math.abs(e.clockedInAt.getTime() - s.startsAt.getTime());
      if (diff < bestDiff) {
        best = e;
        bestDiff = diff;
      }
    }
    if (best) {
      matched.set(s.id, best);
      used.add(best.id);
    }
  }
  return matched;
}

/** Build the enriched /staff overview for the reader's scope and optional location filter. */
export async function loadStaffOverview(
  tx: Tx,
  c: AccessClaims,
  locationId: string | undefined,
): Promise<StaffOverview> {
  const now = new Date();
  const nowIso = now.toISOString();
  const rotaVisible = canSeeRota(c);

  const visibleLocs = await tx
    .select()
    .from(locations)
    .where(locationScope(c))
    .orderBy(asc(locations.name));
  const locById = new Map(visibleLocs.map((l) => [l.id, l]));

  let selectedLoc: Place | null = null;
  if (locationId) {
    const loc = locById.get(locationId);
    if (!loc) {
      const [anyLoc] = await tx.select().from(locations).where(eq(locations.id, locationId));
      if (!anyLoc) throw notFound('Location not found');
      assertLocationAccess(c, anyLoc);
    }
    selectedLoc = loc!;
  }

  const staffRows = await tx
    .select({
      membershipId: memberships.id,
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
      roleKey: roles.key,
      roleName: roles.name,
      rolePermissions: roles.permissions,
      businessId: memberships.businessId,
      locationId: memberships.locationId,
      locationName: locations.name,
      locationBusinessId: locations.businessId,
      hasPin: sql<boolean>`${memberships.pinHash} is not null`,
      hasPassword: sql<boolean>`${users.passwordHash} is not null`,
      isActive: sql<boolean>`${memberships.isActive} and ${users.isActive}`,
      pinLockedUntil: memberships.pinLockedUntil,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .leftJoin(locations, eq(locations.id, memberships.locationId))
    .where(
      and2(
        membershipScope(c),
        locationId
          ? or(
              eq(memberships.locationId, locationId),
              and2(
                isNull(memberships.locationId),
                sql`(${memberships.businessId} is null or ${memberships.businessId} = ${selectedLoc!.businessId})`,
              ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(users.displayName));

  const memberIds = staffRows.map((r) => r.membershipId);
  // The chosen location, else every one the reader has: somebody who came from another one keeps what is theirs there.
  const placeIds = selectedLoc ? [selectedLoc.id] : visibleLocs.map((l) => l.id);
  const businessIds = [
    ...new Set(
      (selectedLoc ? [selectedLoc] : visibleLocs)
        .map((l) => l.businessId)
        .filter((x): x is string => !!x),
    ),
  ];

  // Behind Relays for the locations in view.
  const behindLocs = new Map<
    string,
    { locationId: string; locationName: string; since: string | null }
  >();
  for (const bid of businessIds) {
    const behind = await relaysBehind(tx, bid, selectedLoc?.id);
    for (const b of behind) {
      behindLocs.set(b.locationId, {
        locationId: b.locationId,
        locationName: b.name,
        since: b.lastSeenAt,
      });
    }
  }

  // Profiles, job roles, rates.
  const profiles = memberIds.length
    ? await tx.select().from(staffProfiles).where(inArray(staffProfiles.membershipId, memberIds))
    : [];
  const profileByMember = new Map(profiles.map((p) => [p.membershipId, p]));

  const roleRows = businessIds.length
    ? await tx
        .select()
        .from(jobRoles)
        .where(inArray(jobRoles.businessId, businessIds))
        .orderBy(asc(jobRoles.name))
    : [];
  const jobRoleById = new Map(roleRows.map((r) => [r.id, r]));

  const rateRows = memberIds.length
    ? (await tx.select().from(staffRates).where(inArray(staffRates.membershipId, memberIds))).map(
        (r) => ({
          ...r,
          createdAt: r.createdAt.toISOString(),
        }),
      )
    : [];

  // Resolve each person's clock location and trading day.
  const firstVenueByBiz = new Map<string, Place>();
  for (const l of visibleLocs) {
    if (!firstVenueByBiz.has(l.businessId) || l.kind === 'venue') {
      if (
        !firstVenueByBiz.has(l.businessId) ||
        firstVenueByBiz.get(l.businessId)!.kind !== 'venue'
      ) {
        firstVenueByBiz.set(l.businessId, l);
      }
    }
  }

  const clockLocFor = (r: (typeof staffRows)[number]): Place | null => {
    if (r.locationId) return locById.get(r.locationId) ?? null;
    if (selectedLoc) return selectedLoc;
    const homeId = profileByMember.get(r.membershipId)?.homeLocationId ?? null;
    if (homeId && locById.has(homeId)) return locById.get(homeId)!;
    if (r.businessId && firstVenueByBiz.has(r.businessId))
      return firstVenueByBiz.get(r.businessId)!;
    return visibleLocs.find((l) => l.kind === 'venue') ?? visibleLocs[0] ?? null;
  };

  const todayForLoc = new Map<string, string>();
  const locToday = (loc: Place) => {
    let d = todayForLoc.get(loc.id);
    if (!d) {
      d = tradingDay(now, loc.timezone, loc.dayRolloverHour);
      todayForLoc.set(loc.id, d);
    }
    return d;
  };

  // Determine the date span across all visible locations so we query entries, shifts and leave in bulk.
  const allDays = visibleLocs.map((l) => locToday(l)).sort();
  const minDay = allDays[0] ?? nowIso.slice(0, 10);
  const maxDay = allDays.at(-1) ?? minDay;

  const entryRows = memberIds.length
    ? await tx
        .select()
        .from(timeEntries)
        .where(
          and(
            inArray(timeEntries.membershipId, memberIds),
            inArray(timeEntries.locationId, placeIds),
            or(
              isNull(timeEntries.clockedOutAt),
              and(gte(timeEntries.tradingDay, minDay), lte(timeEntries.tradingDay, maxDay)),
            ),
          ),
        )
        .orderBy(desc(timeEntries.clockedInAt))
    : [];

  const entryIds = entryRows.map((e) => e.id);
  const breakRows = entryIds.length
    ? await tx
        .select()
        .from(timeBreaks)
        .where(inArray(timeBreaks.entryId, entryIds))
        .orderBy(asc(timeBreaks.startedAt))
    : [];

  // Recent prior entries (2 days back) for overlap/rest checks on today's entries.
  const prevEntries = entryIds.length
    ? await tx
        .select()
        .from(timeEntries)
        .where(
          and(
            inArray(timeEntries.membershipId, memberIds),
            gte(timeEntries.tradingDay, addDays(minDay, -2)),
            lt(timeEntries.tradingDay, minDay),
          ),
        )
        .orderBy(desc(timeEntries.clockedInAt))
    : [];

  // Policies for break checks per location.
  const settingsLocs = selectedLoc ? [selectedLoc] : visibleLocs;
  const policyByLoc = new Map<
    string,
    { autoBreakMinutes: number | null; autoBreakAfterMinutes: number | null }
  >();
  const labSettingsRows = settingsLocs.length
    ? await tx
        .select()
        .from(schema.labourSettings)
        .where(
          inArray(
            schema.labourSettings.locationId,
            settingsLocs.map((l) => l.id),
          ),
        )
    : [];
  for (const s of labSettingsRows) {
    policyByLoc.set(s.locationId, {
      autoBreakMinutes: s.autoBreakMinutes ?? null,
      autoBreakAfterMinutes: s.autoBreakAfterMinutes ?? null,
    });
  }
  const policyOf = (locId: string) =>
    policyByLoc.get(locId) ?? { autoBreakMinutes: null, autoBreakAfterMinutes: null };

  // Approved leave covering today.
  const leaveRows = memberIds.length
    ? await tx
        .select({
          req: leaveRequests,
          policyName: schema.leavePolicies.name,
          kind: schema.leavePolicies.kind,
        })
        .from(leaveRequests)
        .innerJoin(schema.leavePolicies, eq(schema.leavePolicies.id, leaveRequests.policyId))
        .where(
          and(
            inArray(leaveRequests.membershipId, memberIds),
            inArray(leaveRequests.locationId, placeIds),
            eq(leaveRequests.status, 'approved'),
            lte(leaveRequests.startsOn, maxDay),
            gte(leaveRequests.endsOn, minDay),
          ),
        )
    : [];

  // Published shifts for today (only if rotaVisible).
  const shiftRows =
    rotaVisible && memberIds.length
      ? await tx
          .select()
          .from(rotaShifts)
          .where(
            and(
              inArray(rotaShifts.membershipId, memberIds),
              inArray(rotaShifts.locationId, placeIds),
              sql`${rotaShifts.publishedAt} is not null`,
              gte(rotaShifts.tradingDay, minDay),
              lte(rotaShifts.tradingDay, maxDay),
            ),
          )
          .orderBy(asc(rotaShifts.startsAt))
      : [];

  // Open shifts this week (only if rotaVisible).
  let openShiftsCount: number | null = null;
  const openShiftRolesSet = new Set<string>();
  if (rotaVisible) {
    openShiftsCount = 0;
    const scopeLocs = selectedLoc ? [selectedLoc] : visibleLocs.filter((l) => l.kind === 'venue');
    for (const loc of scopeLocs) {
      const today = locToday(loc);
      const lab = labSettingsRows.find((s) => s.locationId === loc.id);
      const weekStart = workweekOf(today, lab?.workweekStart ?? 1);
      const weekEnd = addDays(weekStart, 6);
      const openRows = await tx
        .select({ jobRoleId: rotaShifts.jobRoleId })
        .from(rotaShifts)
        .where(
          and(
            eq(rotaShifts.locationId, loc.id),
            isNull(rotaShifts.membershipId),
            gte(rotaShifts.tradingDay, weekStart),
            lte(rotaShifts.tradingDay, weekEnd),
          ),
        );
      openShiftsCount += openRows.length;
      for (const o of openRows) {
        if (o.jobRoleId) {
          const name = jobRoleById.get(o.jobRoleId)?.name;
          if (name) openShiftRolesSet.add(name);
        }
      }
    }
  }

  let anyPayVisible = false;
  const staff: StaffOverviewRow[] = staffRows.map((r) => {
    const clockLoc = clockLocFor(r);
    const today = clockLoc ? locToday(clockLoc) : nowIso.slice(0, 10);
    const personBusinessId = r.locationBusinessId ?? r.businessId ?? clockLoc?.businessId ?? null;
    const payVisible = canSeePayFor(c, personBusinessId);
    if (payVisible) anyPayVisible = true;

    const profile = profileByMember.get(r.membershipId);
    const myRates = personBusinessId
      ? ratesOn(
          rateRows.filter(
            (v) => v.membershipId === r.membershipId && v.businessId === personBusinessId,
          ),
          today,
        )
      : [];
    const personJobRoles = myRates
      .map((v) => {
        const jr = jobRoleById.get(v.jobRoleId);
        if (!jr) return null;
        return {
          id: jr.id,
          name: jr.name,
          rateMinor: payVisible ? v.rateMinor : null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort(defaultJobFirst(profile?.defaultJobRoleId));

    const myEntries = entryRows.filter(
      (e) => e.membershipId === r.membershipId && (!e.clockedOutAt || e.tradingDay === today),
    );
    const openEntry = myEntries.find((e) => !e.clockedOutAt) ?? null;
    const latestEntry = openEntry ?? myEntries[0] ?? null;

    const myLeave =
      leaveRows.find(
        (l) =>
          l.req.membershipId === r.membershipId &&
          l.req.startsOn <= today &&
          l.req.endsOn >= today &&
          (!clockLoc || r.locationId !== null || l.req.locationId === clockLoc.id),
      ) ?? null;

    const shiftScopeLocId = r.locationId ?? selectedLoc?.id ?? clockLoc?.id ?? null;
    const myShiftsToday =
      rotaVisible && shiftScopeLocId
        ? shiftRows.filter(
            (s) =>
              s.membershipId === r.membershipId &&
              s.tradingDay === today &&
              (r.locationId !== null || selectedLoc !== null
                ? s.locationId === shiftScopeLocId
                : true),
          )
        : [];
    const isBehind = shiftScopeLocId ? behindLocs.has(shiftScopeLocId) : false;

    const matched = rotaVisible
      ? matchShiftsToEntries(myShiftsToday, myEntries)
      : new Map<string, EntryRow>();
    const matchedShiftForLatest = latestEntry
      ? (myShiftsToday.find((s) => matched.get(s.id)?.id === latestEntry.id) ?? null)
      : null;
    const unclockedStartedShift = myShiftsToday.find(
      (s) => !matched.has(s.id) && s.startsAt.getTime() <= now.getTime(),
    );
    const shownShift =
      matchedShiftForLatest ??
      unclockedStartedShift ??
      myShiftsToday.find((s) => !matched.has(s.id)) ??
      myShiftsToday[0] ??
      null;

    let status: StaffStatus = 'off_duty';
    let lateMinutes: number | null = null;
    if (openEntry) {
      const openBreak = breakRows.find((b) => b.entryId === openEntry.id && !b.endedAt) ?? null;
      status = openBreak ? 'on_break' : 'on_shift';
      if (rotaVisible && matchedShiftForLatest) {
        lateMinutes = lateMinutesOf(matchedShiftForLatest.startsAt, openEntry.clockedInAt);
      }
    } else if (myLeave) {
      status = 'on_leave';
    } else if (rotaVisible && unclockedStartedShift && !isBehind) {
      status = 'not_in_yet';
      lateMinutes = lateMinutesOf(unclockedStartedShift.startsAt, now);
    } else if (rotaVisible && latestEntry && matchedShiftForLatest) {
      lateMinutes = lateMinutesOf(matchedShiftForLatest.startsAt, latestEntry.clockedInAt);
    }

    let clockedDto: StaffOverviewRow['clocked'] = null;
    if (latestEntry) {
      const bs = breakRows.filter((b) => b.entryId === latestEntry.id);
      const openBreak = bs.find((b) => !b.endedAt) ?? null;
      const prev =
        entryRows.find(
          (e) => e.membershipId === r.membershipId && e.clockedInAt < latestEntry.clockedInAt,
        ) ??
        prevEntries.find(
          (e) => e.membershipId === r.membershipId && e.clockedInAt < latestEntry.clockedInAt,
        ) ??
        null;
      const entryChecks = checks(forLabour(latestEntry, bs), nowIso, {
        previous: prev ? forLabour(prev, []) : null,
        policy: policyOf(latestEntry.locationId),
      }).map((k) => CHECK_LABEL[k]);
      clockedDto = {
        entryId: latestEntry.id,
        clockedInAt: latestEntry.clockedInAt.toISOString(),
        clockedOutAt: iso(latestEntry.clockedOutAt),
        onBreakSince: iso(openBreak?.startedAt ?? null),
        jobRoleName: latestEntry.jobRoleId
          ? (jobRoleById.get(latestEntry.jobRoleId)?.name ?? null)
          : null,
        checks: entryChecks,
      };
    }

    return {
      membershipId: r.membershipId,
      userId: r.userId,
      displayName: r.displayName,
      email: r.email,
      roleKey: r.roleKey,
      roleName: r.roleName,
      businessId: r.businessId,
      locationId: r.locationId,
      locationName: r.locationName,
      hasPin: r.hasPin,
      hasPassword: r.hasPassword,
      isActive: r.isActive,
      pinLockedUntil:
        r.pinLockedUntil && r.pinLockedUntil.getTime() > now.getTime()
          ? r.pinLockedUntil.toISOString()
          : null,
      canManage: beyondAccess(r.rolePermissions, c.perms).length === 0,
      clockLocationId: clockLoc?.id ?? null,
      clockLocationName: clockLoc?.name ?? null,
      today,
      status,
      jobRoles: personJobRoles,
      employmentType: payVisible
        ? ((profile?.employmentType as 'hourly' | 'salaried' | undefined) ?? 'hourly')
        : null,
      salaryMinor: payVisible ? (profile?.salaryMinor ?? null) : null,
      todayShift:
        rotaVisible && shownShift
          ? {
              startsAt: shownShift.startsAt.toISOString(),
              endsAt: shownShift.endsAt.toISOString(),
              jobRoleName: shownShift.jobRoleId
                ? (jobRoleById.get(shownShift.jobRoleId)?.name ?? null)
                : null,
            }
          : null,
      clocked: clockedDto,
      lateMinutes,
      leave: myLeave
        ? {
            kind: myLeave.kind as 'pto' | 'sick' | 'unpaid',
            policyName: myLeave.policyName,
            endsOn: myLeave.req.endsOn,
            backOn: addDays(myLeave.req.endsOn, 1),
          }
        : null,
    };
  });

  const activeStaff = staff.filter((s) => s.isActive);
  const roleCountMap = new Map<string, number>();
  for (const s of activeStaff) {
    if (s.roleKey !== 'staff') {
      roleCountMap.set(
        s.roleName.toLowerCase(),
        (roleCountMap.get(s.roleName.toLowerCase()) ?? 0) + 1,
      );
    }
  }
  const leaveCountMap = new Map<'pto' | 'sick' | 'unpaid', number>();
  for (const s of activeStaff) {
    if (s.status === 'on_leave' && s.leave) {
      leaveCountMap.set(s.leave.kind, (leaveCountMap.get(s.leave.kind) ?? 0) + 1);
    }
  }

  return {
    now: nowIso,
    canSeeRota: rotaVisible,
    canSeePay: anyPayVisible,
    behindRelays: [...behindLocs.values()],
    tiles: {
      totalStaff: activeStaff.length,
      roleBreakdown: [...roleCountMap.entries()].map(([roleName, count]) => ({ roleName, count })),
      onShiftNow: activeStaff.filter((s) => s.status === 'on_shift' || s.status === 'on_break')
        .length,
      onBreak: activeStaff.filter((s) => s.status === 'on_break').length,
      notInYet: rotaVisible ? activeStaff.filter((s) => s.status === 'not_in_yet').length : null,
      onLeaveToday: activeStaff.filter((s) => s.status === 'on_leave').length,
      leaveBreakdown: (['pto', 'sick', 'unpaid'] as const)
        .filter((k) => (leaveCountMap.get(k) ?? 0) > 0)
        .map((kind) => ({
          kind,
          label: LEAVE_KIND_LABEL[kind],
          count: leaveCountMap.get(kind)!,
        })),
      openShiftsThisWeek: openShiftsCount,
      openShiftRoles: [...openShiftRolesSet].sort((a, b) => a.localeCompare(b)),
    },
    jobRoles: roleRows.filter((r) => r.isActive).map((r) => ({ id: r.id, name: r.name })),
    staff,
  };
}

/** Build the full /staff/:membershipId details page payload. Out-of-scope memberships answer 404. */
export async function loadStaffDetails(
  tx: Tx,
  c: AccessClaims,
  membershipId: string,
  requestedLocationId: string | undefined,
): Promise<StaffDetails> {
  const now = new Date();
  const nowIso = now.toISOString();
  const rotaVisible = canSeeRota(c);

  const [row] = await tx
    .select({
      membershipId: memberships.id,
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
      roleKey: roles.key,
      roleName: roles.name,
      rolePermissions: roles.permissions,
      businessId: memberships.businessId,
      locationId: memberships.locationId,
      locationName: locations.name,
      locationBusinessId: locations.businessId,
      hasPin: sql<boolean>`${memberships.pinHash} is not null`,
      hasPassword: sql<boolean>`${users.passwordHash} is not null`,
      isActive: sql<boolean>`${memberships.isActive} and ${users.isActive}`,
      pinLockedUntil: memberships.pinLockedUntil,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .leftJoin(locations, eq(locations.id, memberships.locationId))
    .where(and2(eq(memberships.id, membershipId), membershipScope(c)));

  if (!row) throw notFound('Staff member not found');

  const canManage = beyondAccess(row.rolePermissions, c.perms).length === 0;
  const visibleLocs = await tx
    .select({ loc: locations, bizName: schema.businesses.name })
    .from(locations)
    .innerJoin(schema.businesses, eq(schema.businesses.id, locations.businessId))
    .where(
      and2(locationScope(c), row.businessId ? eq(locations.businessId, row.businessId) : undefined),
    )
    .orderBy(asc(locations.name));

  // Resolve the single location shown on the details page (Requirement 7).
  const profileRows = await tx
    .select()
    .from(staffProfiles)
    .where(eq(staffProfiles.membershipId, membershipId));
  const profile = profileRows[0] ?? null;

  let resolvedLoc: Place | null = null;
  if (row.locationId) {
    const found = visibleLocs.find((x) => x.loc.id === row.locationId);
    if (!found) throw notFound('Staff member not found');
    resolvedLoc = found.loc;
  } else if (requestedLocationId) {
    const found = visibleLocs.find((x) => x.loc.id === requestedLocationId);
    if (!found) {
      const [anyLoc] = await tx
        .select()
        .from(locations)
        .where(eq(locations.id, requestedLocationId));
      if (!anyLoc) throw notFound('Location not found');
      assertLocationAccess(c, anyLoc);
    }
    resolvedLoc = found!.loc;
  } else if (profile?.homeLocationId) {
    resolvedLoc = visibleLocs.find((x) => x.loc.id === profile.homeLocationId)?.loc ?? null;
  } else if (visibleLocs.length === 1) {
    resolvedLoc = visibleLocs[0]!.loc;
  }

  const businessId =
    resolvedLoc?.businessId ??
    row.locationBusinessId ??
    row.businessId ??
    profile?.businessId ??
    visibleLocs[0]?.loc.businessId ??
    null;
  const payVisible = canSeePayFor(c, businessId);

  const today = resolvedLoc
    ? tradingDay(now, resolvedLoc.timezone, resolvedLoc.dayRolloverHour)
    : nowIso.slice(0, 10);

  // Job roles & pay
  const roleList = businessId
    ? await tx
        .select()
        .from(jobRoles)
        .where(eq(jobRoles.businessId, businessId))
        .orderBy(asc(jobRoles.name))
    : [];
  const jobRoleById = new Map(roleList.map((r) => [r.id, r]));

  const rateVersions = businessId
    ? (
        await tx
          .select()
          .from(staffRates)
          .where(
            and(eq(staffRates.membershipId, membershipId), eq(staffRates.businessId, businessId)),
          )
      ).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))
    : [];
  const byDefault = defaultJobFirst(profile?.defaultJobRoleId);
  const jobOf = (r: { jobRoleId: string }) => ({
    id: r.jobRoleId,
    name: jobRoleById.get(r.jobRoleId)?.name ?? '',
  });
  const currentRates = ratesOn(rateVersions, today).sort((a, b) => byDefault(jobOf(a), jobOf(b)));

  const jobRoleNames = currentRates
    .map((r) => jobRoleById.get(r.jobRoleId)?.name)
    .filter((x): x is string => !!x);

  // Leave balances (staff:manage, time:approve, payroll:run) + next approved leave.
  const policies = businessId ? await policiesOf(tx, businessId) : [];
  const activePolicies = policies.filter((p) => p.isActive);
  const balanceFn = businessId
    ? await balancesOf(tx, businessId, [membershipId], policies, today)
    : null;
  const balances = balanceFn
    ? activePolicies.map((p) => ({
        policyId: p.id,
        name: p.name,
        kind: p.kind as 'pto' | 'sick' | 'unpaid',
        trackedBy: p.trackedBy as 'tably' | 'provider' | 'none',
        availableSeconds: balanceFn(membershipId, p).availableSeconds,
      }))
    : [];

  const approvedLeaves = await tx
    .select({
      req: leaveRequests,
      policyName: schema.leavePolicies.name,
      kind: schema.leavePolicies.kind,
    })
    .from(leaveRequests)
    .innerJoin(schema.leavePolicies, eq(schema.leavePolicies.id, leaveRequests.policyId))
    .where(
      and(
        eq(leaveRequests.membershipId, membershipId),
        resolvedLoc ? eq(leaveRequests.locationId, resolvedLoc.id) : undefined,
        eq(leaveRequests.status, 'approved'),
        gte(leaveRequests.endsOn, today),
      ),
    )
    .orderBy(asc(leaveRequests.startsOn));
  const nextLeaveRow =
    approvedLeaves.find((l) => l.req.startsOn >= today) ?? approvedLeaves[0] ?? null;

  // Relay behind status & week data when a single location is resolved.
  let relayBehind: { since: string | null } | null = null;
  let week: StaffDetails['week'] = null;
  let status: StaffStatus = 'off_duty';
  let lateMinutes: number | null = null;
  let entryChecks: string[] = [];

  if (resolvedLoc) {
    const behind = await relaysBehind(tx, resolvedLoc.businessId, resolvedLoc.id);
    if (behind.length > 0) relayBehind = { since: behind[0]!.lastSeenAt };

    const settings = await labourSettingsOf(tx, resolvedLoc.id);
    const weekStart = workweekOf(today, settings.workweekStart);
    const weekEnd = addDays(weekStart, 6);
    const days = [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(weekStart, n));

    const weekEntries = await tx
      .select()
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.locationId, resolvedLoc.id),
          eq(timeEntries.membershipId, membershipId),
          or(
            isNull(timeEntries.clockedOutAt),
            and(gte(timeEntries.tradingDay, weekStart), lte(timeEntries.tradingDay, weekEnd)),
          ),
        ),
      )
      .orderBy(asc(timeEntries.clockedInAt));

    const openAtLoc = weekEntries.find((e) => !e.clockedOutAt) ?? null;

    // Include entries from just before the week starts (across the business) so `previousOf` catches
    // short rest at the start of the week, and also check right before an older still-open entry.
    const priorEntries = await tx
      .select()
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.businessId, resolvedLoc.businessId),
          eq(timeEntries.membershipId, membershipId),
          gte(timeEntries.tradingDay, addDays(weekStart, -2)),
          lte(timeEntries.tradingDay, weekEnd),
        ),
      )
      .orderBy(asc(timeEntries.clockedInAt));

    const olderPrior =
      openAtLoc && openAtLoc.tradingDay < addDays(weekStart, -2)
        ? await tx
            .select()
            .from(timeEntries)
            .where(
              and(
                eq(timeEntries.businessId, resolvedLoc.businessId),
                eq(timeEntries.membershipId, membershipId),
                lt(timeEntries.clockedInAt, openAtLoc.clockedInAt),
              ),
            )
            .orderBy(desc(timeEntries.clockedInAt))
            .limit(1)
        : [];

    const byId = new Map<string, EntryRow>();
    for (const e of [...olderPrior, ...priorEntries, ...weekEntries]) byId.set(e.id, e);
    const allEntriesAsc = [...byId.values()].sort(
      (a, b) => a.clockedInAt.getTime() - b.clockedInAt.getTime() || a.id.localeCompare(b.id),
    );
    const previousOf = (entry: EntryRow) =>
      allEntriesAsc.filter((e) => e.clockedInAt < entry.clockedInAt).at(-1) ?? null;

    const entryIds = weekEntries.map((e) => e.id);
    const bs = entryIds.length
      ? await tx
          .select()
          .from(timeBreaks)
          .where(inArray(timeBreaks.entryId, entryIds))
          .orderBy(asc(timeBreaks.startedAt))
      : [];

    const weekShifts = rotaVisible
      ? await tx
          .select()
          .from(rotaShifts)
          .where(
            and(
              eq(rotaShifts.locationId, resolvedLoc.id),
              eq(rotaShifts.membershipId, membershipId),
              sql`${rotaShifts.publishedAt} is not null`,
              gte(rotaShifts.tradingDay, weekStart),
              lte(rotaShifts.tradingDay, weekEnd),
            ),
          )
          .orderBy(asc(rotaShifts.startsAt))
      : [];

    const weekLeave = await tx
      .select()
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.locationId, resolvedLoc.id),
          eq(leaveRequests.membershipId, membershipId),
          eq(leaveRequests.status, 'approved'),
          lte(leaveRequests.startsOn, weekEnd),
          gte(leaveRequests.endsOn, weekStart),
        ),
      );

    // Worked seconds per entry using the exact same formula as `timeSheetOf`.
    const entryWorked = new Map<string, number>();
    for (const e of weekEntries) {
      const snap = {
        clockedInAt: e.clockedInAt.toISOString(),
        clockedOutAt: iso(e.clockedOutAt),
        jobRoleId: e.jobRoleId,
        breaks: toBreakList(bs.filter((b) => b.entryId === e.id)),
      };
      entryWorked.set(
        e.id,
        workedSeconds(roundEntry(snap, settings.rounding), nowIso, settings.policy),
      );
    }

    const totalWorked = weekEntries
      .filter((e) => e.tradingDay >= weekStart && e.tradingDay <= weekEnd)
      .reduce((sum, e) => sum + (entryWorked.get(e.id) ?? 0), 0);

    const totalPlanned = rotaVisible
      ? weekShifts.reduce(
          (sum, s) =>
            sum +
            plannedSeconds({
              startsAt: s.startsAt.toISOString(),
              endsAt: s.endsAt.toISOString(),
              breakMinutes: s.breakMinutes,
            }),
          0,
        )
      : null;

    const checksFor = (entry: EntryRow) => {
      const entryBreaks = bs.filter((b) => b.entryId === entry.id);
      const prev = previousOf(entry);
      return checks(forLabour(entry, entryBreaks), nowIso, {
        previous: prev ? forLabour(prev, []) : null,
        policy: settings.policy,
      }).map((k) => CHECK_LABEL[k]);
    };

    let scheduledSoFar = 0;
    let attendedSoFar = 0;
    let lateSoFar = 0;

    const dayRows = days.map((d) => {
      const dShifts = weekShifts.filter((s) => s.tradingDay === d);
      const dEntries = weekEntries.filter((e) => e.tradingDay === d);
      const dLeave = weekLeave.find((l) => l.startsOn <= d && l.endsOn >= d) ?? null;
      const matched = rotaVisible
        ? matchShiftsToEntries(dShifts, dEntries)
        : new Map<string, EntryRow>();

      if (rotaVisible) {
        for (const s of dShifts) {
          if (d <= today && s.startsAt.getTime() <= now.getTime()) {
            scheduledSoFar += 1;
            const entry = matched.get(s.id);
            if (entry) {
              attendedSoFar += 1;
              if (lateMinutesOf(s.startsAt, entry.clockedInAt) !== null) lateSoFar += 1;
            }
          }
        }
      }

      const openEntry = dEntries.find((e) => !e.clockedOutAt) ?? null;
      const primaryEntry = openEntry ?? dEntries.at(-1) ?? null;
      const matchedShift = primaryEntry
        ? (dShifts.find((s) => matched.get(s.id)?.id === primaryEntry.id) ?? dShifts[0] ?? null)
        : (dShifts[0] ?? null);

      let dayLate: number | null = null;
      if (rotaVisible && matchedShift && primaryEntry) {
        dayLate = lateMinutesOf(matchedShift.startsAt, primaryEntry.clockedInAt);
      } else if (
        rotaVisible &&
        d === today &&
        !primaryEntry &&
        !dLeave &&
        !relayBehind &&
        matchedShift &&
        matchedShift.startsAt.getTime() <= now.getTime()
      ) {
        dayLate = lateMinutesOf(matchedShift.startsAt, now);
      }

      let dayStatus: StaffDayStatus = 'day_off';
      if (openEntry) {
        const openBreak = bs.find((b) => b.entryId === openEntry.id && !b.endedAt) ?? null;
        dayStatus = openBreak ? 'on_break' : 'on_shift';
      } else if (dEntries.length > 0) {
        dayStatus = dayLate !== null ? 'late' : 'worked';
      } else if (dLeave) {
        dayStatus = 'on_leave';
      } else if (rotaVisible && dShifts.length > 0) {
        if (d === today && dShifts.some((s) => s.startsAt.getTime() <= now.getTime())) {
          dayStatus = relayBehind ? 'planned' : 'not_in_yet';
        } else if (d < today) {
          dayStatus = relayBehind ? 'planned' : 'missed';
        } else {
          dayStatus = 'planned';
        }
      }

      let dayChecks: string[] = [];
      let openBreakStart: string | null = null;
      if (primaryEntry) {
        const entryBreaks = bs.filter((b) => b.entryId === primaryEntry.id);
        openBreakStart = iso(entryBreaks.find((b) => !b.endedAt)?.startedAt ?? null);
        dayChecks = checksFor(primaryEntry);
      }

      const dayWorked =
        dEntries.length > 0
          ? dEntries.reduce((sum, e) => sum + (entryWorked.get(e.id) ?? 0), 0)
          : null;

      return {
        day: d,
        isToday: d === today,
        shift:
          rotaVisible && matchedShift
            ? {
                startsAt: matchedShift.startsAt.toISOString(),
                endsAt: matchedShift.endsAt.toISOString(),
                jobRoleName: matchedShift.jobRoleId
                  ? (jobRoleById.get(matchedShift.jobRoleId)?.name ?? null)
                  : null,
              }
            : null,
        clocked: primaryEntry
          ? {
              clockedInAt: primaryEntry.clockedInAt.toISOString(),
              clockedOutAt: iso(primaryEntry.clockedOutAt),
              onBreakSince: openBreakStart,
              jobRoleName: primaryEntry.jobRoleId
                ? (jobRoleById.get(primaryEntry.jobRoleId)?.name ?? null)
                : null,
              checks: dayChecks,
            }
          : null,
        workedSeconds: dayWorked,
        status: dayStatus,
        lateMinutes: dayLate,
      };
    });

    // Overall member status for today at this location (includes any open entry from an earlier day).
    const todayRow = dayRows.find((d) => d.isToday);
    if (openAtLoc) {
      const openBreak = bs.find((b) => b.entryId === openAtLoc.id && !b.endedAt) ?? null;
      status = openBreak ? 'on_break' : 'on_shift';
      lateMinutes = openAtLoc.tradingDay === today ? (todayRow?.lateMinutes ?? null) : null;
      entryChecks = checksFor(openAtLoc);
    } else if (todayRow) {
      if (todayRow.status === 'on_leave') status = 'on_leave';
      else if (todayRow.status === 'not_in_yet') {
        status = 'not_in_yet';
        lateMinutes = todayRow.lateMinutes;
      } else {
        status = 'off_duty';
        lateMinutes = todayRow.lateMinutes;
        entryChecks = todayRow.clocked?.checks ?? [];
      }
    }

    // Orders & tips for the workweek (reports:read), by membershipId using salesByStaff rules.
    const salesVisible = c.perms.includes('reports:read');
    const salesData = salesVisible
      ? await staffSalesForMember(tx, {
          businessId: resolvedLoc.businessId,
          location: { id: resolvedLoc.id, timezone: resolvedLoc.timezone },
          membershipId,
          from: weekStart,
          to: weekEnd,
        })
      : null;

    week = {
      start: weekStart,
      end: weekEnd,
      canSeeRota: rotaVisible,
      canSeeSales: salesVisible,
      orders: salesData ? { count: salesData.orders, netMinor: salesData.netMinor } : null,
      tips: salesData
        ? { amountMinor: salesData.tipsMinor, paymentCount: salesData.paymentCount }
        : null,
      attendance: rotaVisible
        ? { attended: attendedSoFar, scheduled: scheduledSoFar, lateCount: lateSoFar }
        : null,
      hours: { workedSeconds: totalWorked, plannedSeconds: totalPlanned },
      days: dayRows,
    };
  }

  // Recent activity (strictly records with membershipId, never by name, never guest PII).
  const recentActivity = await loadRecentActivity(
    tx,
    c,
    membershipId,
    resolvedLoc?.id ?? null,
    jobRoleById,
  );

  return {
    now: nowIso,
    member: {
      membershipId: row.membershipId,
      userId: row.userId,
      displayName: row.displayName,
      email: row.email,
      roleKey: row.roleKey,
      roleName: row.roleName,
      businessId: row.businessId,
      locationId: row.locationId,
      locationName: row.locationName,
      hasPin: row.hasPin,
      hasPassword: row.hasPassword,
      isActive: row.isActive,
      pinLockedUntil:
        row.pinLockedUntil && row.pinLockedUntil.getTime() > now.getTime()
          ? row.pinLockedUntil.toISOString()
          : null,
      canManage,
      status,
      lateMinutes,
      checks: entryChecks,
    },
    location: resolvedLoc
      ? {
          id: resolvedLoc.id,
          name: resolvedLoc.name,
          timezone: resolvedLoc.timezone,
          dayRolloverHour: resolvedLoc.dayRolloverHour,
          today,
        }
      : null,
    locationChoices: visibleLocs.map((x) => ({
      id: x.loc.id,
      name: x.loc.name,
      businessName: x.bizName,
    })),
    relayBehind,
    jobRoleNames,
    profile: payVisible
      ? {
          employmentType:
            (profile?.employmentType as 'hourly' | 'salaried' | undefined) ?? 'hourly',
          salaryMinor: profile?.salaryMinor ?? null,
          startedOn: profile?.startedOn ?? null,
          payrollId: profile?.payrollId ?? null,
        }
      : null,
    pay: payVisible
      ? {
          employmentType:
            (profile?.employmentType as 'hourly' | 'salaried' | undefined) ?? 'hourly',
          salaryMinor: profile?.salaryMinor ?? null,
          roles: currentRates.map((r) => ({
            jobRoleId: r.jobRoleId,
            jobRoleName: jobRoleById.get(r.jobRoleId)?.name ?? '',
            tipped: jobRoleById.get(r.jobRoleId)?.tipped ?? false,
            isDefault: r.jobRoleId === profile?.defaultJobRoleId,
            rateMinor: r.rateMinor,
          })),
        }
      : null,
    leave: {
      balances,
      nextLeave: nextLeaveRow
        ? {
            startsOn: nextLeaveRow.req.startsOn,
            endsOn: nextLeaveRow.req.endsOn,
            policyName: nextLeaveRow.policyName,
            kind: nextLeaveRow.kind as 'pto' | 'sick' | 'unpaid',
          }
        : null,
    },
    week,
    recentActivity,
  };
}

async function loadRecentActivity(
  tx: Tx,
  c: AccessClaims,
  membershipId: string,
  locationId: string | null,
  jobRoleById: Map<string, { name: string }>,
): Promise<StaffDetails['recentActivity']> {
  const items: {
    id: string;
    kind: StaffActivityKind;
    at: Date;
    text: string;
    orderId: string | null;
  }[] = [];
  const limitEach = 15;
  const canOrders = c.perms.includes('pos:use') || c.perms.includes('reports:read');
  const canPayments = canOrders || c.perms.includes('payments:take');
  const canAmounts = c.perms.includes('payments:take') || c.perms.includes('reports:read');
  const canDrawer = c.perms.includes('shifts:manage') || canOrders;
  const canDrawerAmount = c.perms.includes('shifts:manage') || canAmounts;

  // 1. Clock-ins / clock-outs / breaks (staff:manage already holds).
  const entries = await tx
    .select()
    .from(timeEntries)
    .where(
      and(
        eq(timeEntries.membershipId, membershipId),
        locationId ? eq(timeEntries.locationId, locationId) : undefined,
      ),
    )
    .orderBy(desc(timeEntries.clockedInAt))
    .limit(limitEach);

  for (const e of entries) {
    const roleName = e.jobRoleId ? jobRoleById.get(e.jobRoleId)?.name : null;
    items.push({
      id: `clock-in-${e.id}`,
      kind: 'clock_in',
      at: e.clockedInAt,
      text: roleName ? `Clocked in as ${roleName}` : 'Clocked in',
      orderId: null,
    });
    if (e.clockedOutAt) {
      items.push({
        id: `clock-out-${e.id}`,
        kind: 'clock_out',
        at: e.clockedOutAt,
        text: 'Clocked out',
        orderId: null,
      });
    }
  }

  if (entries.length) {
    const breaks = await tx
      .select()
      .from(timeBreaks)
      .where(
        inArray(
          timeBreaks.entryId,
          entries.map((e) => e.id),
        ),
      )
      .orderBy(desc(timeBreaks.startedAt))
      .limit(limitEach);
    for (const b of breaks) {
      items.push({
        id: `break-start-${b.id}`,
        kind: 'break_start',
        at: b.startedAt,
        text: b.paid ? 'Started a paid break' : 'Started a break',
        orderId: null,
      });
      if (b.endedAt) {
        items.push({
          id: `break-end-${b.id}`,
          kind: 'break_end',
          at: b.endedAt,
          text: 'Ended break',
          orderId: null,
        });
      }
    }
  }

  // 2. Orders opened (`orders.opened_by_membership_id`), never guest PII.
  if (canOrders) {
    const opened = await tx
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        type: orders.type,
        openedAt: orders.openedAt,
        tableName: diningTables.name,
      })
      .from(orders)
      .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
      .where(
        and(
          eq(orders.openedByMembershipId, membershipId),
          locationId ? eq(orders.locationId, locationId) : undefined,
        ),
      )
      .orderBy(desc(orders.openedAt))
      .limit(limitEach);
    for (const o of opened) {
      items.push({
        id: `order-${o.id}`,
        kind: 'order_opened',
        at: o.openedAt,
        text: `Opened #${o.orderNumber} · ${orderPlace(o)}`,
        orderId: o.id,
      });
    }
  }

  // 3. Payments & refunds (`payments.taken_by_membership_id`).
  if (canPayments) {
    const payRows = await tx
      .select({
        id: payments.id,
        orderId: payments.orderId,
        kind: payments.kind,
        method: payments.method,
        amountMinor: payments.amountMinor,
        createdAt: payments.createdAt,
        orderNumber: orders.orderNumber,
        type: orders.type,
        tableName: diningTables.name,
      })
      .from(payments)
      .innerJoin(orders, eq(orders.id, payments.orderId))
      .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
      .where(
        and(
          eq(payments.takenByMembershipId, membershipId),
          locationId ? eq(payments.locationId, locationId) : undefined,
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(limitEach);
    for (const p of payRows) {
      const where = ` · ${orderPlace(p)}`;
      const method =
        p.method === 'card' ? 'by card' : p.method === 'cash' ? 'in cash' : 'on account';
      if (p.kind === 'refund') {
        items.push({
          id: `refund-${p.id}`,
          kind: 'refund',
          at: p.createdAt,
          text: canAmounts
            ? `Refunded ${formatMinor(p.amountMinor)} ${method} on #${p.orderNumber}${where}`
            : `Issued a refund ${method} on #${p.orderNumber}${where}`,
          orderId: p.orderId,
        });
      } else {
        items.push({
          id: `payment-${p.id}`,
          kind: 'payment',
          at: p.createdAt,
          text: canAmounts
            ? `Took ${formatMinor(p.amountMinor)} ${method} on #${p.orderNumber}${where}`
            : `Took a payment ${method} on #${p.orderNumber}${where}`,
          orderId: p.orderId,
        });
      }
    }
  }

  // 4. Bills moved or handed over (`order_moves.by_membership_id`).
  if (canOrders) {
    const moves = await tx
      .select()
      .from(orderMoves)
      .where(
        and(
          eq(orderMoves.byMembershipId, membershipId),
          locationId ? eq(orderMoves.locationId, locationId) : undefined,
        ),
      )
      .orderBy(desc(orderMoves.happenedAt))
      .limit(limitEach);
    for (const m of moves) {
      let text = `Updated #${m.orderNumber}`;
      if (m.kind === 'table')
        text = `Moved #${m.orderNumber} ${m.fromTableName ? `from Table ${m.fromTableName} ` : ''}to ${m.toTableName ? `Table ${m.toTableName}` : 'a table'}`;
      else if (m.kind === 'merge') text = `Joined #${m.orderNumber} into #${m.toOrderNumber}`;
      else if (m.kind === 'items')
        text = `Moved items from #${m.orderNumber} to #${m.toOrderNumber}`;
      else if (m.kind === 'hand_over')
        text = `Handed over #${m.orderNumber} to ${m.toName ?? 'a colleague'}`;
      else if (m.kind === 'unlock') text = `Unlocked #${m.orderNumber}`;
      items.push({
        id: `move-${m.id}`,
        kind: 'order_move',
        at: m.happenedAt,
        text,
        orderId: m.orderId,
      });
    }
  }

  // 5. Drawer opened (`shifts.opened_by_membership_id`).
  if (canDrawer) {
    const openedShifts = await tx
      .select()
      .from(shifts)
      .where(
        and(
          eq(shifts.openedByMembershipId, membershipId),
          locationId ? eq(shifts.locationId, locationId) : undefined,
        ),
      )
      .orderBy(desc(shifts.openedAt))
      .limit(limitEach);
    for (const s of openedShifts) {
      items.push({
        id: `drawer-${s.id}`,
        kind: 'drawer_opened',
        at: s.openedAt,
        text: canDrawerAmount
          ? `Opened ${s.drawerName} with ${formatMinor(s.openingFloatMinor)}`
          : `Opened ${s.drawerName}`,
        orderId: null,
      });
    }
  }

  items.sort((a, b) => b.at.getTime() - a.at.getTime());
  return items.slice(0, 12).map((x) => ({
    id: x.id,
    kind: x.kind,
    at: x.at.toISOString(),
    text: x.text,
    orderId: x.orderId,
  }));
}
