import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import process from 'node:process';
import pg from 'pg';

/**
 * Removes what an e2e test created. Stock movements, bills, payments and journal entries are insert-only history
 * (triggers and missing grants), so this connects as the schema owner and switches triggers off for its own
 * transaction. It only ever deletes rows tied to the ids and names a test passes in, and it refuses to run against
 * anything but a local database.
 */
export function ownerUrl(): string {
  if (!process.env.DATABASE_OWNER_URL && existsSync('../../.env'))
    process.loadEnvFile('../../.env');
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL is not set: cannot clean up the e2e data');
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '::1'].includes(host))
    throw new Error(`Refusing to purge e2e data on ${host}`);
  return url;
}

async function inOwnerTransaction(work: (q: pg.Client['query']) => Promise<void>) {
  const client = new pg.Client({ connectionString: ownerUrl() });
  await client.connect();
  try {
    await client.query('begin');
    // Triggers and foreign keys are off for this transaction: the order of the deletes below is on purpose anyway.
    await client.query('set local session_replication_role = replica');
    await work(client.query.bind(client));
    await deleteOrphans(client.query.bind(client));
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

type Query = pg.Client['query'];

/**
 * With foreign keys off, deleting a location's rows leaves the rows below them that have no `location_id` (order lines,
 * refund lines, ticket items...) pointing at nothing; a backup of such a database cannot be restored. So after the
 * deletes, rows whose parent is gone are removed too, constraint by constraint, until none is left. They can only be
 * rows of what was just deleted (or of an earlier purge before this sweep existed): foreign keys forbid them otherwise.
 */
async function deleteOrphans(q: Query) {
  const { rows: fks } = await q<{ child: string; parent: string; cols: string[]; refs: string[] }>(
    `select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent,
       array(select a.attname::text from unnest(c.conkey) with ordinality k(n, i)
             join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.i) as cols,
       array(select a.attname::text from unnest(c.confkey) with ordinality k(n, i)
             join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.i) as refs
     from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`,
  );
  for (let pass = 0; pass < 20; pass++) {
    let removed = 0;
    for (const fk of fks) {
      const notNull = fk.cols.map((c) => `x."${c}" is not null`).join(' and ');
      const match = fk.cols.map((c, i) => `p."${fk.refs[i]}" = x."${c}"`).join(' and ');
      const res = await q(
        `delete from ${fk.child} x where ${notNull} and not exists (select 1 from ${fk.parent} p where ${match})`,
      );
      removed += res.rowCount ?? 0;
    }
    if (removed === 0) return;
  }
  throw new Error('e2e purge: rows without their parent kept appearing');
}

/** Everything at one location (stock, receipts, bills, journal entries, counts, orders ...), then the location. */
async function deleteLocation(q: Query, locationId: string) {
  const ids = [locationId];
  const byLocation = (table: string) => q(`delete from ${table} where location_id = $1`, ids);
  await q(
    `delete from journal_lines where entry_id in (select id from journal_entries where location_id = $1)`,
    ids,
  );
  await q(
    `delete from supplier_bill_lines where bill_id in (select id from supplier_bills where location_id = $1)`,
    ids,
  );
  await q(
    `delete from supplier_payments where bill_id in (select id from supplier_bills where location_id = $1)`,
    ids,
  );
  await q(
    `delete from goods_receipt_lines where receipt_id in (select id from goods_receipts where location_id = $1)`,
    ids,
  );
  await q(
    `delete from purchase_order_lines where order_id in (select id from purchase_orders where location_id = $1)`,
    ids,
  );
  await q(
    `delete from stock_count_lines where count_id in (select id from stock_counts where location_id = $1)`,
    ids,
  );
  await q(
    `delete from cash_movements where shift_id in (select id from shifts where location_id = $1)`,
    ids,
  );
  await q(`delete from stock_transfers where from_location_id = $1 or to_location_id = $1`, ids);
  // Every other table that points at the location.
  const { rows } = await q<{ table_name: string }>(
    `select table_name from information_schema.columns
     where table_schema = 'public' and column_name = 'location_id' order by table_name`,
  );
  for (const r of rows) await byLocation(r.table_name);
  await q('delete from locations where id = $1', ids);
}

/** Delete locations the test created, with all their stock, orders and books. */
export async function purgeLocations(locationIds: string[]) {
  if (locationIds.length === 0) return;
  await inOwnerTransaction(async (q) => {
    for (const id of locationIds) await deleteLocation(q, id);
  });
}

/** Delete stock items and suppliers the test created (by exact name), with their units and prices. */
export async function purgeCatalogue(names: {
  items?: string[];
  suppliers?: string[];
  categories?: string[];
}) {
  const items = names.items ?? [];
  const suppliers = names.suppliers ?? [];
  const categories = names.categories ?? [];
  if (items.length === 0 && suppliers.length === 0 && categories.length === 0) return;
  if (![...items, ...suppliers, ...categories].every((n) => n.startsWith('E2E ')))
    throw new Error('Only records named E2E ... can be purged');
  await inOwnerTransaction(async (q) => {
    const item = `(select id from stock_items where name = any($1))`;
    const supplier = `(select id from suppliers where name = any($2))`;
    const args = [items, suppliers];
    // recipes that use the items or make them (recipes are insert-only versions)
    const { rows: recipeRows } = await q<{ id: string }>(
      `select recipe_id as id from recipe_lines where stock_item_id in ${item}
       union select id from recipes where stock_item_id in ${item}`,
      [items],
    );
    const recipeIds = recipeRows.map((r) => r.id);
    await q(`delete from recipe_lines where recipe_id = any($1)`, [recipeIds]);
    await q(`delete from recipes where id = any($1)`, [recipeIds]);
    await q(`delete from purchase_order_lines where stock_item_id in ${item}`, [items]);
    await q(`delete from goods_receipt_lines where stock_item_id in ${item}`, [items]);
    await q(`delete from stock_count_lines where stock_item_id in ${item}`, [items]);
    await q(`delete from stock_waste where stock_item_id in ${item}`, [items]);
    await q(`delete from stock_transfers where stock_item_id in ${item}`, [items]);
    await q(`delete from stock_returns where stock_item_id in ${item}`, [items]);
    await q(`delete from supplier_credits where stock_item_id in ${item}`, [items]);
    // Stock on hand when an item was added has an entry of its own.
    const opened = `(select id from journal_entries where source_type = 'stock_item_opening'
      and source_id in (select id::text from stock_items where name = any($1)))`;
    await q(`delete from journal_lines where entry_id in ${opened}`, [items]);
    await q(`delete from journal_entries where id in ${opened}`, [items]);
    await q(`delete from stock_movements where stock_item_id in ${item}`, [items]);
    await q(`delete from stock_levels where stock_item_id in ${item}`, [items]);
    await q(`delete from stock_place_levels where stock_item_id in ${item}`, [items]);
    await q(`delete from stock_place_move_lines where stock_item_id in ${item}`, [items]);
    await q(
      `delete from supplier_items where stock_item_id in ${item} or supplier_id in ${supplier}`,
      args,
    );
    await q(`delete from stock_item_units where stock_item_id in ${item}`, [items]);
    await q(`delete from notification_events where kind = 'low_stock' and subject_id in ${item}`, [
      items,
    ]);
    await q(`delete from stock_items where name = any($1)`, [items]);
    await q(`delete from suppliers where name = any($1)`, [suppliers]);
    const category = `(select id from stock_categories where name = any($1))`;
    await q(
      `delete from stock_category_changes where category_id in ${category} or to_category_id in ${category}`,
      [categories],
    );
    await q(`delete from stock_categories where name = any($1)`, [categories]);
  });
}

/** Delete menu categories the test added (by exact name): nothing was ever put in them. */
export async function purgeMenuCategories(names: string[]) {
  if (!names.every((n) => n.startsWith('E2E ')))
    throw new Error('Only records named E2E ... can be purged');
  await inOwnerTransaction(async (q) => {
    await q(
      `delete from menu_categories c where name = any($1)
       and not exists (select 1 from menu_items i where i.category_id = c.id)`,
      [names],
    );
  });
}

/** Remove the month locks made since a test started (a lock is otherwise only ever unlocked, never deleted). */
export async function purgePeriodLocks(lockedByName: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(`delete from accounting_periods where locked_by_name = $1 and locked_at >= $2`, [
      lockedByName,
      since,
    ]);
  });
}

/** Remove changes of the inventory method a test called off (they change nothing, but would stay in the history). */
export async function purgeMethodChanges(createdByName: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(
      `delete from inventory_method_changes
        where created_by_name = $1 and created_at >= $2 and status in ('scheduled', 'cancelled')`,
      [createdByName, since],
    );
  });
}

/** A business beside another one of the same organisation (nothing in HQ adds one): a test removes it with `purgeBusiness`. */
export async function insertBusiness(besideId: string, name: string) {
  const id = randomUUID();
  await inOwnerTransaction(async (q) => {
    const res = await q(
      'insert into businesses (id, org_id, name) select $1, org_id, $2 from businesses where id = $3',
      [id, name, besideId],
    );
    if (res.rowCount !== 1) throw new Error(`no business ${besideId}`);
  });
  return id;
}

/** Remove a business a test added, with its locations and everything else of it. */
export async function purgeBusiness(businessId: string, name: string) {
  await inOwnerTransaction(async (q) => {
    const { rows } = await q<{ id: string }>(
      'select l.id from locations l join businesses b on b.id = l.business_id where b.id = $1 and b.name = $2',
      [businessId, name],
    );
    for (const { id } of rows) await deleteLocation(q, id);
    await q('delete from businesses where id = $1 and name = $2', [businessId, name]);
  });
}

/** Remove the rates of the second currency typed since a test started, with what was printed at them. */
export async function purgeRates(businessId: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(`delete from currency_rates where business_id = $1 and created_at >= $2`, [
      businessId,
      since,
    ]);
    await q(
      `delete from receipt_rates where created_at >= $2
         and location_id in (select id from locations where business_id = $1)`,
      [businessId, since],
    );
  });
}

/** Remove the report schedules made since a test started, so a failed test leaves nothing that would be sent. */
export async function purgeSchedules(createdByName: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(`delete from report_schedules where created_by_name = $1 and created_at >= $2`, [
      createdByName,
      since,
    ]);
  });
}

/** Remove job roles a test made (by exact `E2E ` name), with the rates given for them. */
export async function purgeJobRoles(names: string[]) {
  if (!names.every((n) => n.startsWith('E2E ')))
    throw new Error('Only job roles named E2E ... can be purged');
  await inOwnerTransaction(async (q) => {
    const role = `(select id from job_roles where name = any($1))`;
    await q(`delete from staff_rates where job_role_id in ${role}`, [names]);
    await q(
      `update staff_profiles set default_job_role_id = null where default_job_role_id in ${role}`,
      [names],
    );
    await q(`delete from job_roles where name = any($1)`, [names]);
  });
}

/** Remove the time a test clocked for one person since it started (entries are otherwise only ever clocked out). */
export async function purgeTime(membershipId: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    const mine = `(select id from time_entries where membership_id = $1 and created_at >= $2)`;
    await q(`delete from time_entry_changes where entry_id in ${mine}`, [membershipId, since]);
    await q(`delete from timesheet_approvals where membership_id = $1 and created_at >= $2`, [
      membershipId,
      since,
    ]);
    await q(`delete from time_breaks where entry_id in ${mine}`, [membershipId, since]);
    await q(`delete from time_entries where membership_id = $1 and created_at >= $2`, [
      membershipId,
      since,
    ]);
  });
}

/** A pay period a test added (by id, and only one made since the test started). */
export async function purgePayPeriod(periodId: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(`delete from timesheet_approvals where pay_period_id = $1`, [periodId]);
    await q(`delete from pay_periods where id = $1 and created_at >= $2`, [periodId, since]);
  });
}

/**
 * Moves a clock-in the test just made back by some hours, so it can be closed at a time in the past (a forgotten
 * clock-in from earlier in the day). Only an entry made since the test started, never closed.
 */
export async function backdateClockIn(entryId: string, hours: number, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(
      `update time_entries set clocked_in_at = clocked_in_at - make_interval(hours => $2)
        where id = $1 and created_at >= $3 and clocked_out_at is null`,
      [entryId, hours, since],
    );
  });
}

/** Make a drawer a test opened one from the day before (nobody can wait a day in a test). Only an open one, made since it started. */
export async function backdateDrawer(shiftId: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(
      `update shifts set opened_at = opened_at - interval '1 day'
        where id = $1 and opened_at >= $2 and status = 'open'`,
      [shiftId, since],
    );
  });
}

/** Make a kitchen ticket a test sent some minutes older than it is. Only one made since it started, not finished yet. */
export async function backdateTicket(ticketId: string, minutes: number, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(
      `update kitchen_tickets set sent_at = sent_at - make_interval(mins => $2)
        where id = $1 and sent_at >= $3 and status = 'new'`,
      [ticketId, minutes, since],
    );
  });
}

/** Make an order a test sent one of the day before: nobody can wait a day in a test. Only one made since it started. */
export async function backdateOrder(orderId: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(
      `update orders set trading_day = trading_day - 1, opened_at = opened_at - interval '1 day'
        where id = $1 and opened_at >= $2`,
      [orderId, since],
    );
    await q(
      `update kitchen_tickets set sent_at = sent_at - interval '1 day' where order_id = $1 and sent_at >= $2`,
      [orderId, since],
    );
  });
}

/** The Relay of a location a test made was last heard from some minutes ago (nobody waits for that in a test). */
export async function backdateRelay(locationId: string, minutes: number, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(
      `update devices set last_seen_at = now() - make_interval(mins => $2)
        where location_id = $1 and kind = 'relay' and created_at >= $3`,
      [locationId, minutes, since],
    );
  });
}

/** Rota shifts a test planned at a location (only ones made since it started). */
export async function purgeRota(locationId: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(`delete from rota_shifts where location_id = $1 and created_at >= $2`, [
      locationId,
      since,
    ]);
  });
}

/** Leave a test asked for and balance adjustments it made for one person (only ones made since it started). */
export async function purgeLeave(membershipId: string, since: Date) {
  await inOwnerTransaction(async (q) => {
    await q(`delete from leave_requests where membership_id = $1 and created_at >= $2`, [
      membershipId,
      since,
    ]);
    await q(`delete from leave_adjustments where membership_id = $1 and created_at >= $2`, [
      membershipId,
      since,
    ]);
  });
}

/** A finished shift for one person, written straight into the time table (a test's own hours in a past period). */
export async function insertTimeEntry(e: {
  locationId: string;
  membershipId: string;
  tradingDay: string;
  clockedInAt: string;
  hours: number;
}): Promise<string> {
  let id = '';
  await inOwnerTransaction(async (q) => {
    const res = await q<{ id: string }>(
      `insert into time_entries (org_id, business_id, location_id, membership_id, trading_day, clocked_in_at,
         clocked_out_at, source)
       select l.org_id, l.business_id, l.id, $2, $3, $4::timestamptz,
         $4::timestamptz + make_interval(hours => $5), 'terminal'
       from locations l where l.id = $1
       returning id`,
      [e.locationId, e.membershipId, e.tradingDay, e.clockedInAt, e.hours],
    );
    id = res.rows[0]!.id;
  });
  return id;
}

/** A pay period a test made, with its pay run, entries, approvals and the time entries it wrote (by id). */
export async function purgePayroll(periodId: string, timeEntryIds: string[], since: Date) {
  await inOwnerTransaction(async (q) => {
    const runs = `(select id from pay_runs where pay_period_id = $1)`;
    const entries = `(select id from journal_entries where source_type = 'pay_run'
      and split_part(source_id, ':', 1)::uuid in ${runs})`;
    await q(`delete from journal_lines where entry_id in ${entries}`, [periodId]);
    await q(`delete from journal_entries where id in ${entries}`, [periodId]);
    await q(`delete from tip_payouts where pay_run_id in ${runs}`, [periodId]);
    await q(
      `delete from pay_run_results where import_id in (select id from pay_run_imports where pay_run_id in ${runs})`,
      [periodId],
    );
    await q(`delete from pay_run_imports where pay_run_id in ${runs}`, [periodId]);
    await q(`delete from pay_run_lines where pay_run_id in ${runs}`, [periodId]);
    await q(`delete from pay_runs where pay_period_id = $1`, [periodId]);
    await q(`delete from timesheet_approvals where pay_period_id = $1`, [periodId]);
    await q(`delete from time_entries where id = any($1::uuid[])`, [timeEntryIds]);
    await q(`delete from pay_periods where id = $1 and created_at >= $2`, [periodId, since]);
  });
}

/** Delete recipe versions saved with a note of the test's own. */
export async function purgeRecipes(note: string) {
  if (!note.startsWith('E2E ')) throw new Error('Only recipes noted "E2E ..." can be purged');
  await inOwnerTransaction(async (q) => {
    await q(
      'delete from recipe_lines where recipe_id in (select id from recipes where note = $1)',
      [note],
    );
    await q('delete from recipes where note = $1', [note]);
  });
}
