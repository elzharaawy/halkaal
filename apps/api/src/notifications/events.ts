import { schema } from '@tably/db/pg';
import {
  NOTIFY_OFFLINE_AFTER_MS,
  NOTIFY_PRINTER_EVERY_MS,
  printerNeedsAttention,
  type RelayPrinter,
} from '@tably/domain';
import { and, eq, gt, sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '../db';

/*
 * What nothing else keeps a record of is written down once as it happens (`notification_events`). Stock below par is noted by
 * a trigger on `stock_levels`; here are the devices, which a job watches, and the printers, which their Relay reports.
 */

const { notificationEvents } = schema;

/** Devices of one organisation that went silent, and those heard of again after we said they were silent. */
async function noteDevices(tx: Tx, now: Date): Promise<number> {
  const at = now.toISOString();
  const silentSince = new Date(now.getTime() - NOTIFY_OFFLINE_AFTER_MS).toISOString();
  const seen = sql`to_char(d.last_seen_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const last = (kind: 'device_offline' | 'device_online') => sql`exists (
    select 1 from (select e.kind from notification_events e
      where e.subject_id = d.id and e.kind in ('device_offline', 'device_online')
      order by e.at desc, e.id desc limit 1) l where l.kind = ${kind})`;
  // Keyed by when it was last heard of: two runs at once, or the next one, note the same silence once.
  const gone = await tx.execute(sql`
    insert into notification_events (org_id, business_id, location_id, kind, subject_id, subject, data, dedupe_key, at)
    select d.org_id, d.business_id, d.location_id, 'device_offline', d.id, d.name,
      jsonb_build_object('device', d.kind, 'lastSeenAt', ${seen}), ${seen}, ${at}::timestamptz
    from devices d join organisations o on o.id = d.org_id
    where d.revoked_at is null and d.last_seen_at < ${silentSince}::timestamptz
      and d.last_seen_at >= o.notifications_from and not ${last('device_offline')}
      and (d.kind = 'relay' or not exists (select 1 from devices r
        where r.location_id = d.location_id and r.kind = 'relay' and r.revoked_at is null))
    on conflict do nothing`);
  const back = await tx.execute(sql`
    insert into notification_events (org_id, business_id, location_id, kind, subject_id, subject, data, dedupe_key, at)
    select d.org_id, d.business_id, d.location_id, 'device_online', d.id, d.name,
      jsonb_build_object('device', d.kind, 'offlineMs',
        round(extract(epoch from d.last_seen_at - (e.data->>'lastSeenAt')::timestamptz) * 1000)::bigint),
      e.id::text, ${at}::timestamptz
    from devices d
    join lateral (select * from notification_events e where e.subject_id = d.id
      and e.kind in ('device_offline', 'device_online') order by e.at desc, e.id desc limit 1) e
      on e.kind = 'device_offline'
    where d.revoked_at is null and d.last_seen_at >= ${silentSince}::timestamptz
    on conflict do nothing`);
  return (gone.rowCount ?? 0) + (back.rowCount ?? 0);
}

/** The job (every minute): only organisations with something to note. */
export async function noteEveryDevice(db: Db, now = new Date()): Promise<{ noted: number }> {
  const silentSince = new Date(now.getTime() - NOTIFY_OFFLINE_AFTER_MS);
  const targets = await db.execute<{ org_id: string }>(
    sql`select org_id from device_notice_targets(${silentSince.toISOString()}::timestamptz)`,
  );
  let noted = 0;
  for (const { org_id } of targets.rows)
    noted += await withTenant(db, org_id, (tx) => noteDevices(tx, now));
  return { noted };
}

/** The Relay's report of its printers against its last one: whichever needs somebody now and did not before. */
export async function notePrinters(
  tx: Tx,
  at: { orgId: string; businessId: string; locationId: string },
  before: readonly RelayPrinter[] | null,
  printers: readonly RelayPrinter[],
  now: Date,
): Promise<void> {
  const fine = (p: RelayPrinter) => {
    const was = before?.find((b) => b.id === p.id);
    return !was || !printerNeedsAttention(was);
  };
  for (const p of printers.filter((p) => printerNeedsAttention(p) && fine(p))) {
    const [told] = await tx
      .select({ id: notificationEvents.id })
      .from(notificationEvents)
      .where(
        and(
          eq(notificationEvents.kind, 'printer_problem'),
          eq(notificationEvents.subjectId, p.id),
          gt(notificationEvents.at, new Date(now.getTime() - NOTIFY_PRINTER_EVERY_MS)),
        ),
      )
      .limit(1);
    if (told) continue;
    await tx
      .insert(notificationEvents)
      .values({
        ...at,
        kind: 'printer_problem',
        subjectId: p.id,
        subject: p.name,
        data: { state: p.state, failed: p.failed },
        dedupeKey: now.toISOString(),
        at: now,
      })
      .onConflictDoNothing();
  }
}
