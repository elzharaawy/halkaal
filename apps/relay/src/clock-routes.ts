import { schema } from '@tably/db/sqlite';
import {
  breakInputSchema,
  clockInInputSchema,
  newId,
  tradingDay,
  type ClockState,
  type TimeEntryView,
} from '@tably/domain';
import { breakSeconds, workedSeconds, workweekOf, type BreakPolicy } from '@tably/labour';
import { type EventActor, type TimeEntryState, type TimeEvent } from '@tably/pos-core';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { RelayError, type RelayAuth, type StaffClaims } from './auth';
import type { RelayDb } from './db';
import { eventTime } from './event-time';
import { parse } from './parse';
import type { Store } from './store';

const { liveTimeEntries } = schema;

const later = (...times: string[]) => times.reduce((a, b) => (a > b ? a : b));

export async function openEntryOf(db: RelayDb, membershipId: string) {
  const [row] = await db
    .select()
    .from(liveTimeEntries)
    .where(and(eq(liveTimeEntries.membershipId, membershipId), eq(liveTimeEntries.status, 'open')));
  return row ? (row.data as TimeEntryState) : null;
}

async function saveEntry(db: RelayDb, entry: TimeEntryState) {
  await db
    .update(liveTimeEntries)
    .set({ status: entry.clockedOutAt ? 'closed' : 'open', data: entry, updatedAt: new Date() })
    .where(eq(liveTimeEntries.id, entry.id));
}

/**
 * Clock in and out on the Relay (phase 6 slice 3): the cloud's `/terminal/clock*` paths, rules and errors, on
 * SQLite, so staff clock in and out while the internet is down. Each change emits a `time.*` event with the whole
 * entry; the cloud writes it to `time_entries` at the times it happened here. Times come from the request
 * (`eventTime`): a change the tablet queued while it could not reach the Relay keeps the tablet's time.
 */
export function registerClockRoutes(
  app: FastifyInstance,
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  const staffOf = (mid: string) => auth.venue().snapshot.staff.find((m) => m.membershipId === mid);
  const actor = (c: StaffClaims): EventActor => ({
    membershipId: c.mid,
    name: staffOf(c.mid)?.displayName ?? 'Staff',
    deviceId: c.did,
    hqAt: c.hq ?? null,
  });
  const policy = (): BreakPolicy =>
    auth.venue().snapshot.breakPolicy ?? { autoBreakMinutes: null, autoBreakAfterMinutes: null };
  const today = (at = new Date()) => {
    const { location } = auth.venue().snapshot;
    return tradingDay(at, location.timezone, location.dayRolloverHour);
  };
  /** Job role names from every person's roles in the HQ copy (an entry taken over may name a role no longer theirs). */
  const roleName = (id: string | null) => {
    if (!id) return null;
    for (const m of auth.venue().snapshot.staff)
      for (const r of m.jobRoles ?? []) if (r.id === id) return r.name;
    return null;
  };

  /** Their published shifts this workweek, from the HQ copy (the cloud sends this week and the next). */
  const myWeek = (membershipId: string, day: string) => {
    const start = workweekOf(day, auth.venue().snapshot.workweekStart ?? 1);
    const end = new Date(Date.parse(`${start}T00:00:00Z`) + 6 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    return (staffOf(membershipId)?.rota ?? []).filter(
      (s) => s.tradingDay >= start && s.tradingDay <= end,
    );
  };

  function view(e: TimeEntryState, now: string): TimeEntryView {
    const forLabour = {
      clockedInAt: e.clockedInAt,
      clockedOutAt: e.clockedOutAt,
      breaks: e.breaks,
    };
    return {
      entryId: e.id,
      jobRoleId: e.jobRoleId,
      jobRoleName: roleName(e.jobRoleId),
      clockedInAt: e.clockedInAt,
      clockedOutAt: e.clockedOutAt,
      onBreakSince: e.breaks.find((b) => !b.endedAt)?.startedAt ?? null,
      workedSeconds: workedSeconds(forLabour, now, policy()),
      breakSeconds: breakSeconds(forLabour, now),
    };
  }

  async function stateOf(db: RelayDb, membershipId: string): Promise<ClockState> {
    const day = today();
    const now = new Date().toISOString();
    const open = await openEntryOf(db, membershipId);
    const rows = await db
      .select({ data: liveTimeEntries.data })
      .from(liveTimeEntries)
      .where(
        and(eq(liveTimeEntries.membershipId, membershipId), eq(liveTimeEntries.tradingDay, day)),
      )
      .orderBy(asc(liveTimeEntries.clockedInAt), asc(liveTimeEntries.id));
    return {
      membershipId,
      jobRoles: staffOf(membershipId)?.jobRoles ?? [],
      open: open ? view(open, now) : null,
      today: rows.map((r) => view(r.data as TimeEntryState, now)),
      tradingDay: day,
      week: myWeek(membershipId, day),
    };
  }

  const notClockedIn = () => new RelayError(409, 'NOT_CLOCKED_IN', 'You are not clocked in');

  /** A change to the signed-in person's open entry, written with its event. */
  async function change(
    req: FastifyRequest,
    type: TimeEvent['type'],
    fn: (entry: TimeEntryState, at: string) => void,
  ): Promise<ClockState> {
    const claims = await auth.pos(req);
    const { at, receivedAt } = eventTime(req);
    return store.write(auth.venue().identity, async (w) => {
      const entry = await openEntryOf(w.db, claims.mid);
      if (!entry) throw notClockedIn();
      // Never before what is already recorded (a tablet clock corrected the wrong way).
      const time = later(
        at.toISOString(),
        entry.clockedInAt,
        ...entry.breaks.map((b) => b.endedAt ?? b.startedAt),
      );
      fn(entry, time);
      await saveEntry(w.db, entry);
      w.emit({
        type,
        occurredAt: time,
        receivedAt: receivedAt.toISOString(),
        by: actor(claims),
        entry,
      });
      return stateOf(w.db, claims.mid);
    });
  }

  app.get('/api/v1/terminal/clock', async (req) => {
    const claims = await auth.pos(req);
    return store.read((db) => stateOf(db, claims.mid));
  });

  app.post('/api/v1/terminal/clock-in', async (req, reply) => {
    const claims = await auth.pos(req);
    const b = parse(clockInInputSchema, req.body);
    const roles = staffOf(claims.mid)?.jobRoles ?? [];
    if (b.jobRoleId ? !roles.some((r) => r.id === b.jobRoleId) : roles.length > 0)
      throw new RelayError(
        409,
        'NOT_YOUR_JOB_ROLE',
        roles.length ? 'Choose one of your job roles' : 'That is not one of your job roles',
      );
    const { identity } = auth.venue();
    const { at, receivedAt } = eventTime(req);
    const state = await store.write(identity, async (w) => {
      if (await openEntryOf(w.db, claims.mid))
        throw new RelayError(409, 'ALREADY_CLOCKED_IN', 'You are already clocked in');
      const id = b.id ?? newId();
      const [taken] = await w.db
        .select({ id: liveTimeEntries.id })
        .from(liveTimeEntries)
        .where(eq(liveTimeEntries.id, id));
      if (taken)
        throw new RelayError(409, 'ENTRY_EXISTS', 'A time entry with that id already exists');
      const entry: TimeEntryState = {
        id,
        locationId: identity.locationId,
        membershipId: claims.mid,
        jobRoleId: b.jobRoleId,
        tradingDay: today(at),
        clockedInAt: at.toISOString(),
        clockedOutAt: null,
        breaks: [],
      };
      await w.db.insert(liveTimeEntries).values({
        id,
        membershipId: claims.mid,
        status: 'open',
        tradingDay: entry.tradingDay,
        data: entry,
        clockedInAt: at,
        updatedAt: new Date(),
      });
      w.emit({
        type: 'time.clocked_in',
        occurredAt: entry.clockedInAt,
        receivedAt: receivedAt.toISOString(),
        by: actor(claims),
        entry,
      });
      return stateOf(w.db, claims.mid);
    });
    return reply.code(201).send(state);
  });

  app.post('/api/v1/terminal/clock-out', async (req) =>
    change(req, 'time.clocked_out', (entry, at) => {
      for (const b of entry.breaks) b.endedAt ??= at;
      entry.clockedOutAt = at;
    }),
  );

  app.post('/api/v1/terminal/break-start', async (req) => {
    const b = parse(breakInputSchema, req.body ?? {});
    return change(req, 'time.break_started', (entry, at) => {
      if (entry.breaks.some((x) => !x.endedAt))
        throw new RelayError(409, 'ON_BREAK', 'You are already on a break');
      entry.breaks.push({ id: newId(), startedAt: at, endedAt: null, paid: b.paid });
    });
  });

  app.post('/api/v1/terminal/break-end', async (req) =>
    change(req, 'time.break_ended', (entry, at) => {
      const open = entry.breaks.find((x) => !x.endedAt);
      if (!open) throw new RelayError(409, 'NOT_ON_BREAK', 'You are not on a break');
      open.endedAt = at;
    }),
  );
}
