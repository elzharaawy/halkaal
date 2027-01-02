import {
  addDays,
  addLedgers,
  ageGroup,
  agingOf,
  creditAging,
  creditNoteNo,
  daysLate,
  DELETED_CUSTOMER,
  invoiceNo,
  ledgerEffect,
  ledgerOf,
  settleCredit,
  tradingDay,
  type AgedBill,
  type CreditBill,
  type CreditEntryMethod,
  type CustomerLedger,
  type CustomerStatement,
  type LedgerKind,
  type StaffCreditReport,
  type SupplierAging,
  type SupplierPaymentsReport,
} from '@tably/domain';
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../db';
import { relaysBehind } from '../relay/behind';
import { balanceOf } from './bank';
import { CREDIT_NOTE_DAY, namedAccount, suppliersAgainstBooks } from './payables';

/*
 * Who owes what between two days, guests (1050) and suppliers (2300). Both only read. Amounts come from the records, days
 * from the books, so each equals its account on any day.
 */

const uuids = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

interface Movement {
  customerId: string;
  day: string;
  lateOf: string | null;
  kind: LedgerKind;
  undo: boolean;
  amountMinor: number;
  orderId: string | null;
  orderNumber: number | null;
  /** A debt moved here or away. */
  transferId: string | null;
  /** The typed invoice, also of a credit note, and the number of the record itself. */
  invoiceId: string | null;
  invoiceNumber: string | null;
  dueOn: string | null;
  at: string;
  locationName: string | null;
  method: CreditEntryMethod | null;
  reason: string | null;
  byName: string | null;
}

/** Customers (1050) or staff (1060). */
const kindOf = (staff: boolean) =>
  staff ? sql`and c.membership_id is not null` : sql`and c.membership_id is null`;

/**
 * Everything that moved what customers (or staff) owe up to a day, in the order of the books. **Whatever else comes to post
 * to 1050 or 1060 joins it.**
 */
async function creditMovements(
  tx: Tx,
  businessId: string,
  upTo: string,
  staff: boolean,
  customerId?: string,
): Promise<Movement[]> {
  const only = customerId
    ? sql`and coalesce(c.merged_into_id, c.id) = ${customerId}::uuid`
    : kindOf(staff);
  const { rows } = await tx.execute<{
    customer_id: string;
    day: string;
    late_of: string | null;
    kind: LedgerKind;
    undo: boolean;
    amount: string;
    order_id: string | null;
    order_number: number | null;
    transfer_id: string | null;
    invoice_id: string | null;
    invoice_no: number | null;
    due_on: string | null;
    at: string;
    location_name: string | null;
    method: CreditEntryMethod | null;
    reason: string | null;
    by_name: string | null;
  }>(sql`
    select m.*, to_char(m.posted_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at from (
      select coalesce(c.merged_into_id, c.id) as customer_id, e.entry_date::text as day, e.late_of::text as late_of,
        case when p.kind = 'refund' then 'refund' else 'bill' end as kind, false as undo,
        p.amount_minor + p.tip_minor as amount, p.order_id, o.order_number,
        null::uuid as transfer_id, null::uuid as invoice_id, null::integer as invoice_no, p.due_on::text as due_on, e.posted_at,
        l.name as location_name, null as method, p.reason, null as by_name, p.id
      from payments p
      join customers c on c.id = p.customer_id
      join orders o on o.id = p.order_id
      join locations l on l.id = p.location_id
      join journal_entries e on e.business_id = p.business_id and e.reverses_entry_id is null
        and ((p.kind = 'payment' and e.source_type = 'order' and e.source_id = p.order_id::text)
          or (p.kind = 'refund' and e.source_type = 'refund' and e.source_id = p.id::text))
      where p.business_id = ${businessId} and p.method = 'account' and e.entry_date <= ${upTo}::date ${only}
      union all
      select coalesce(c.merged_into_id, c.id), e.entry_date::text, e.late_of::text, x.kind, false, x.amount,
        null, null, null, i.id, x.no, i.due_on::text, e.posted_at, l.name, null, x.reason, x.by_name, x.id
      from invoices i
      join lateral (
        select 'invoice' as kind, i.id, i.number as no, i.total_minor as amount, null as reason, i.issued_by_name as by_name
        union all
        select 'credit_note', n.id, n.number, n.total_minor, n.reason, n.by_name from credit_notes n where n.invoice_id = i.id
      ) x on true
      join customers c on c.id = i.customer_id
      join locations l on l.id = i.location_id
      join journal_entries e on e.business_id = i.business_id and e.source_type = x.kind and e.source_id = x.id::text
      where i.business_id = ${businessId} and i.kind = 'sale' and i.status = 'issued'
        and e.entry_date <= ${upTo}::date ${only}
      union all
      select coalesce(c.merged_into_id, c.id), e.entry_date::text, e.late_of::text, g.kind, e.reverses_entry_id is not null,
        case when e.reverses_entry_id is null then g.amount_minor else -g.amount_minor end,
        null, null, null, null, null, null, e.posted_at, l.name, g.method,
        case when e.reverses_entry_id is null then g.reason else g.undone_reason end,
        case when e.reverses_entry_id is null then g.by_name else g.undone_by_name end, g.id
      from guest_credit_entries g
      join customers c on c.id = g.customer_id
      left join locations l on l.id = g.location_id
      join journal_entries e on e.business_id = g.business_id and e.source_id = g.id::text
        and e.source_type = 'guest_credit_' || g.kind
      where g.business_id = ${businessId} and e.entry_date <= ${upTo}::date ${only}
      union all
      select coalesce(c.merged_into_id, c.id), e.entry_date::text, e.late_of::text, x.kind, e.reverses_entry_id is not null,
        case when e.reverses_entry_id is null then t.amount_minor else -t.amount_minor end,
        null, null, t.id, null, null, t.due_on::text, e.posted_at, null, null,
        case when e.reverses_entry_id is null then t.reason else t.undone_reason end,
        case when e.reverses_entry_id is null then t.decided_by_name else t.undone_by_name end, t.id
      from credit_transfers t
      join lateral (values ('moved_out', t.from_customer_id), ('moved_in', t.to_customer_id)) x(kind, who) on true
      join customers c on c.id = x.who
      join journal_entries e on e.business_id = t.business_id and e.source_type = 'credit_transfer'
        and e.source_id = t.id::text
      where t.business_id = ${businessId} and e.entry_date <= ${upTo}::date ${only}
    ) m
    order by m.day, m.posted_at, m.kind, m.id, m.undo`);
  return rows.map((r) => ({
    customerId: r.customer_id,
    day: r.day,
    lateOf: r.late_of,
    kind: r.kind,
    undo: r.undo,
    amountMinor: Number(r.amount),
    orderId: r.order_id,
    orderNumber: r.order_number,
    transferId: r.transfer_id,
    invoiceId: r.invoice_id,
    invoiceNumber:
      r.invoice_no === null
        ? null
        : (r.kind === 'credit_note' ? creditNoteNo : invoiceNo)(r.invoice_no),
    dueOn: r.due_on,
    at: r.at,
    locationName: r.location_name,
    method: r.method,
    reason: r.reason,
    byName: r.by_name,
  }));
}

/** Put on accounts for bills not closed yet (or of one customer): not in the books, nor in the ledger. */
async function onOpenBills(
  tx: Tx,
  businessId: string,
  staff: boolean,
  customerId?: string,
): Promise<number> {
  const { rows } = await tx.execute<{ amount: string }>(sql`
    select coalesce(sum(case when p.kind = 'refund' then -1 else 1 end * (p.amount_minor + p.tip_minor)), 0) as amount
    from payments p join orders o on o.id = p.order_id and o.status = 'open'
    join customers c on c.id = p.customer_id
    where p.business_id = ${businessId} and p.method = 'account'
      ${customerId ? sql`and coalesce(c.merged_into_id, c.id) = ${customerId}::uuid` : kindOf(staff)}`);
  return Number(rows[0]!.amount);
}

const groupBy = <T>(all: readonly T[], keyOf: (x: T) => string): Map<string, T[]> => {
  const map = new Map<string, T[]>();
  for (const x of all) {
    const list = map.get(keyOf(x));
    if (list) list.push(x);
    else map.set(keyOf(x), [x]);
  }
  return map;
};

const behindNames = async (tx: Tx, businessId: string) =>
  (await relaysBehind(tx, businessId)).map((r) => r.name);

export async function loadCustomerLedger(
  tx: Tx,
  businessId: string,
  from: string,
  to: string,
): Promise<CustomerLedger> {
  const byCustomer = groupBy(await creditMovements(tx, businessId, to, false), (m) => m.customerId);
  const people = byCustomer.size
    ? (
        await tx.execute<{ id: string; name: string; is_company: boolean; erased: boolean }>(sql`
          select id, name, is_company, erased_at is not null as erased from customers
          where id in (${uuids([...byCustomer.keys()])})`)
      ).rows
    : [];
  const erased = people.filter((p) => p.erased);
  const of = (ids: readonly string[]) =>
    ledgerOf(
      ids.flatMap((id) => byCustomer.get(id) ?? []),
      from,
      to,
    );
  const rows = [
    ...people
      .filter((p) => !p.erased)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((p) => ({
        customerId: p.id,
        name: p.name,
        isCompany: p.is_company,
        ids: [p.id],
        sums: of([p.id]),
      })),
    ...(erased.length
      ? [
          {
            customerId: null,
            name: `${DELETED_CUSTOMER}s`,
            isCompany: false,
            ids: erased.map((p) => p.id),
            sums: of(erased.map((p) => p.id)),
          },
        ]
      : []),
  ]
    // Square before these days, and nothing on them.
    .filter(
      (r) =>
        r.sums.openingMinor !== 0 ||
        r.sums.closingMinor !== 0 ||
        r.ids.some((id) => byCustomer.get(id)!.some((m) => m.day >= from)),
    )
    .map(({ sums, customerId, name, isCompany }) => ({ customerId, name, isCompany, ...sums }));
  const totals = addLedgers(rows);
  const openingMinor = await balanceOf(tx, businessId, '1050', undefined, addDays(from, -1));
  const closingMinor = await balanceOf(tx, businessId, '1050', undefined, to);
  return {
    businessId,
    from,
    to,
    rows,
    totals,
    onOpenBillsMinor: await onOpenBills(tx, businessId, false),
    account: await namedAccount(tx, businessId, '1050'),
    books: {
      openingMinor,
      closingMinor,
      matches: openingMinor === totals.openingMinor && closingMinor === totals.closingMinor,
    },
    notInSync: await behindNames(tx, businessId),
  };
}

/** What was left of each bill after these movements: the oldest are paid first, as on the customer's page. */
function billsLeft(all: readonly Movement[]) {
  const bills = new Map<string, CreditBill>();
  let paidMinor = 0;
  for (const m of all) {
    const id = m.orderId ?? m.invoiceId ?? (m.kind === 'moved_in' ? m.transferId : null);
    if (id === null) {
      paidMinor -= ledgerEffect(m);
      continue;
    }
    const b = bills.get(id) ?? {
      orderId: id,
      at: m.at,
      dueOn: m.dueOn ?? m.day,
      chargedMinor: 0,
      refundedMinor: 0,
    };
    bills.set(
      id,
      m.kind === 'bill' || m.kind === 'invoice' || m.kind === 'moved_in'
        ? { ...b, chargedMinor: b.chargedMinor + m.amountMinor }
        : { ...b, refundedMinor: b.refundedMinor + m.amountMinor },
    );
  }
  return settleCredit([...bills.values()], paidMinor).bills;
}

export async function loadStatement(
  tx: Tx,
  customer: { id: string; businessId: string; name: string; isCompany: boolean },
  from: string,
  to: string,
): Promise<CustomerStatement> {
  const all = await creditMovements(tx, customer.businessId, to, false, customer.id);
  const { openingMinor, closingMinor } = ledgerOf(all, from, to);
  let balance = openingMinor;
  return {
    businessId: customer.businessId,
    customer: { id: customer.id, name: customer.name, isCompany: customer.isCompany },
    from,
    to,
    openingMinor,
    closingMinor,
    ...creditAging(billsLeft(all), to),
    movements: all
      .filter((m) => m.day >= from)
      .map((m) => {
        balance += ledgerEffect(m);
        return {
          day: m.day,
          lateOf: m.lateOf,
          kind: m.kind,
          undo: m.undo,
          orderId: m.orderId,
          orderNumber: m.orderNumber,
          invoiceId: m.invoiceId,
          invoiceNumber: m.invoiceNumber,
          locationName: m.locationName,
          method: m.method,
          reason: m.reason,
          byName: m.byName,
          amountMinor: m.amountMinor,
          balanceMinor: balance,
        };
      }),
    onOpenBillsMinor: await onOpenBills(tx, customer.businessId, false, customer.id),
    notInSync: await behindNames(tx, customer.businessId),
  };
}

/** What each member of staff owed, had put on their account and paid back, against account 1060. */
export async function loadStaffCreditReport(
  tx: Tx,
  businessId: string,
  from: string,
  to: string,
): Promise<StaffCreditReport> {
  const byPerson = groupBy(await creditMovements(tx, businessId, to, true), (m) => m.customerId);
  const people = (
    await tx.execute<{ id: string; name: string; limit_minor: string }>(sql`
      select c.id, c.name, g.limit_minor from customers c join guest_accounts g on g.customer_id = c.id
      where c.business_id = ${businessId} and c.membership_id is not null order by c.name, c.id`)
  ).rows;
  const rows = people
    .map((p) => {
      const all = byPerson.get(p.id) ?? [];
      const left = billsLeft(all).filter((b) => b.leftMinor > 0);
      return {
        id: p.id,
        name: p.name,
        ...ledgerOf(all, from, to),
        wagesMinor: all
          .filter((m) => m.method === 'wages' && m.day >= from)
          .reduce((n, m) => n + m.amountMinor, 0),
        lateMinor: left.filter((b) => b.dueOn < to).reduce((n, b) => n + b.leftMinor, 0),
        limitMinor: Number(p.limit_minor),
        oldestDueOn: left[0]?.dueOn ?? null,
        moved: all.some((m) => m.day >= from),
      };
    })
    // Square before these days, and nothing on them.
    .filter((r) => r.openingMinor !== 0 || r.closingMinor !== 0 || r.moved)
    .map(({ moved: _, ...r }) => r);
  const totals = {
    ...addLedgers(rows),
    wagesMinor: rows.reduce((n, r) => n + r.wagesMinor, 0),
    lateMinor: rows.reduce((n, r) => n + r.lateMinor, 0),
  };
  const openingMinor = await balanceOf(tx, businessId, '1060', undefined, addDays(from, -1));
  const closingMinor = await balanceOf(tx, businessId, '1060', undefined, to);
  return {
    businessId,
    from,
    to,
    rows,
    totals,
    onOpenBillsMinor: await onOpenBills(tx, businessId, true),
    account: await namedAccount(tx, businessId, '1060'),
    books: {
      openingMinor,
      closingMinor,
      matches: openingMinor === totals.openingMinor && closingMinor === totals.closingMinor,
    },
    notInSync: await behindNames(tx, businessId),
  };
}

interface Place {
  id: string;
  name: string;
  timezone: string;
  dayRolloverHour: number;
}

const billLabel = sql<string>`coalesce(nullif(b.invoice_number, ''), nullif(b.description, ''),
  case when b.kind = 'goods' then 'Goods' else 'Bill' end)`;

/** Bills unpaid at the end of a day, by supplier and by how late they were then. */
export async function loadSupplierAging(
  tx: Tx,
  businessId: string,
  places: readonly Place[],
  asked: string | undefined,
  /** Compare with account 2300: only over every location of the business. */
  withBooks: boolean,
): Promise<SupplierAging> {
  const now = new Date();
  const todays = new Map(
    places.map((p) => [p.id, tradingDay(now, p.timezone, p.dayRolloverHour)] as const),
  );
  const today = [...todays.values()].sort().at(-1)!;
  const asOf = asked ?? today;
  const { rows } = await tx.execute<{
    id: string;
    label: string;
    location_id: string;
    supplier_id: string;
    supplier: string;
    bill_date: string;
    due_date: string;
    unpaid: string;
  }>(sql`
    select * from (
      select b.id, ${billLabel} as label, b.location_id, b.supplier_id, s.name as supplier, b.bill_date::text as bill_date,
        b.due_date::text as due_date, b.total_minor
          - coalesce((select sum(p.amount_minor) from supplier_payments p
              where p.bill_id = b.id and p.entry_date <= ${asOf}::date), 0)
          - coalesce((select sum(c.amount_minor) from supplier_credits c
              where c.bill_id = b.id and ${CREDIT_NOTE_DAY} <= ${asOf}::date), 0) as unpaid
      from supplier_bills b join suppliers s on s.id = b.supplier_id
      where b.business_id = ${businessId} and b.bill_date <= ${asOf}::date
        and b.location_id in (${uuids(places.map((p) => p.id))})
    ) x where unpaid <> 0 order by due_date, bill_date, id`);
  const nameOf = new Map(places.map((p) => [p.id, p.name]));
  const suppliers = [...groupBy(rows, (r) => r.supplier_id)]
    .map(([supplierId, list]) => {
      const bills = list.map((r): AgedBill => {
        // Where the day has not come yet, a bill due today is not late.
        const day = asOf === today ? todays.get(r.location_id)! : asOf;
        return {
          id: r.id,
          label: r.label,
          locationId: r.location_id,
          locationName: nameOf.get(r.location_id)!,
          billDate: r.bill_date,
          dueDate: r.due_date,
          group: ageGroup(r.due_date, day),
          daysLate: daysLate(r.due_date, day),
          unpaidMinor: Number(r.unpaid),
        };
      });
      return { supplierId, name: list[0]!.supplier, ...agingOf(bills), bills };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.supplierId.localeCompare(b.supplierId));
  const totals = agingOf(suppliers.flatMap((s) => s.bills));
  const books = withBooks ? await suppliersAgainstBooks(tx, businessId, asOf) : null;
  return {
    businessId,
    locations: places.map((p) => ({ id: p.id, name: p.name })),
    asOf,
    today,
    suppliers,
    totals,
    account: await namedAccount(tx, businessId, '2300'),
    books: books && {
      ...books,
      matches: books.matches && books.billsMinor === totals.totalMinor,
    },
  };
}

export async function loadSupplierPayments(
  tx: Tx,
  businessId: string,
  places: readonly Place[],
  q: { from: string; to: string; supplierId?: string | undefined },
): Promise<SupplierPaymentsReport> {
  const where = (day: SQL) => sql`b.business_id = ${businessId}
    and b.location_id in (${uuids(places.map((p) => p.id))})
    and ${day} between ${q.from}::date and ${q.to}::date`;
  const shared = sql`b.supplier_id, s.name as supplier, b.id as bill_id, ${billLabel} as label, l.name as location_name`;
  const joins = sql`join suppliers s on s.id = b.supplier_id join locations l on l.id = b.location_id`;
  interface Shared extends Record<string, unknown> {
    id: string;
    day: string;
    supplier_id: string;
    supplier: string;
    bill_id: string;
    label: string;
    location_name: string;
    by_name: string | null;
    amount: string;
  }
  const paid = await tx.execute<Shared & { method: 'bank' | 'cash'; reference: string | null }>(sql`
    select p.id, p.entry_date::text as day, ${shared}, p.by_name, p.amount_minor as amount, p.method, p.reference
    from supplier_payments p join supplier_bills b on b.id = p.bill_id ${joins}
    where ${where(sql`p.entry_date`)} order by p.entry_date desc, p.paid_at desc, p.id`);
  const credited = await tx.execute<Shared & { credit_number: string | null; reason: string }>(sql`
    select c.id, ${CREDIT_NOTE_DAY}::text as day, ${shared}, c.created_by_name as by_name, c.amount_minor as amount,
      c.credit_number, c.reason
    from supplier_credits c join supplier_bills b on b.id = c.bill_id ${joins}
    where ${where(CREDIT_NOTE_DAY)} order by c.created_at desc, c.id`);
  const row = (r: Shared) => ({
    id: r.id,
    day: r.day,
    supplierId: r.supplier_id,
    supplierName: r.supplier,
    billId: r.bill_id,
    billLabel: r.label,
    locationName: r.location_name,
    byName: r.by_name,
    amountMinor: Number(r.amount),
  });
  const chosen = (r: { supplier_id: string }) => !q.supplierId || r.supplier_id === q.supplierId;
  const payments = paid.rows
    .filter(chosen)
    .map((r) => ({ ...row(r), method: r.method, reference: r.reference }));
  const credits = credited.rows
    .filter(chosen)
    .map((r) => ({ ...row(r), creditNumber: r.credit_number, reason: r.reason }));
  const sum = (list: readonly { amountMinor: number }[]) =>
    list.reduce((n, x) => n + x.amountMinor, 0);
  return {
    businessId,
    locations: places.map((p) => ({ id: p.id, name: p.name })),
    from: q.from,
    to: q.to,
    payments,
    credits,
    totals: {
      bankMinor: sum(payments.filter((p) => p.method === 'bank')),
      cashMinor: sum(payments.filter((p) => p.method === 'cash')),
      creditsMinor: sum(credits),
    },
    choices: [
      ...new Map([...paid.rows, ...credited.rows].map((r) => [r.supplier_id, r.supplier] as const)),
    ]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
