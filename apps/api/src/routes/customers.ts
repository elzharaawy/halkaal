import { schema } from '@tably/db/pg';
import {
  addDays,
  CREDIT_PAID_BACK_REASON,
  CREDIT_PAID_REASON,
  creditAccountInputSchema,
  creditHoldInputSchema,
  creditPaymentInputSchema,
  creditPayoutInputSchema,
  creditQuerySchema,
  creditSettingsSchema,
  customerDetailSchema,
  customerInputSchema,
  customerMergeInputSchema,
  customerMergePreviewSchema,
  customerMergeQuerySchema,
  customersQuerySchema,
  customersSchema,
  CUSTOMERS_SHOWN,
  daysLate,
  DELETED_CUSTOMER,
  errorResponseSchema,
  formatMinor,
  guestCreditSchema,
  matchesCustomer,
  METHOD_LABEL,
  newCustomerSchema,
  phoneEndOf,
  phoneKey,
  POS_CUSTOMERS_SHOWN,
  posCustomerQuerySchema,
  posCustomersSchema,
  tillCustomerInputSchema,
  tillCustomerSchema,
  tradingDay,
  undoInputSchema,
  uuidSchema,
  rejectWriteOffSchema,
  writeOffAnswerSchema,
  writeOffInputSchema,
  type CreditAccountRow,
  type CurrencyCode,
  type CustomerDetail,
  type CustomerInput,
  type CustomerRow,
  type Customers,
  type GuestCredit,
  type PosCustomer,
} from '@tably/domain';
import {
  countedDrawerReversal,
  guestCreditPaymentEntry,
  guestCreditPayoutEntry,
  LedgerError,
} from '@tably/ledger';
import { checkCreditPayout, checkDebtPayment } from '@tably/pos-core';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, assertLocationAccess, conflict } from '../authz';
import {
  businessDay,
  creditAgainstBooks,
  creditSettings,
  customerIn,
  idsOf,
  keptCustomers,
  keptId,
  loadAccounts,
  lockAccount,
  lockCustomers,
  posCreditOf,
  summaryOf,
  type Account,
} from '../customers/accounts';
import {
  exemptionOf,
  mergeCustomers,
  NO_INVOICE_DETAILS,
  previewMerge,
  type CustomerDb,
} from '../customers/merge';
import {
  agree,
  askWriteOff,
  holdRequest,
  isAlone,
  mayAgreeAlone,
  refuseRequest,
  waitingFor,
} from '../customers/write-offs';
import { addTillCustomer, customerWithPhone } from '../customers/till';
import { withTenant, type Db, type Tx } from '../db';
import { relaysBehind } from '../relay/behind';
import {
  drawerStillCounting,
  payFromDrawer,
  payIntoDrawer,
  returnToDrawer,
  takeBackFromDrawer,
} from '../drawer';
import { AppError, forbidden, notFound } from '../errors';
import { namedAccount } from '../finance/payables';
import { balanceOf, lockBank, nameOf } from '../finance/bank';
import { assertVenue } from '../head-office';
import { billsOnInvoices, forgetOnInvoices } from '../invoices/customer';
import type { LedgerService } from '../ledger/ledger-service';
import { forgetOnQuotations } from '../quotations/write';
import { loadOrders } from './orders';
import { placesOf } from './reports';

const {
  businesses,
  customerMerges,
  customers,
  guestAccounts,
  guestCreditEntries,
  locations,
  orders,
  shifts,
  writeOffRequests,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const locationParam = z.object({ locationId: uuidSchema });
const idParam = z.object({ id: uuidSchema });
const created = z.object({ id: uuidSchema });
const all = z.object({ all: z.literal('1').optional() });

type Places = Awaited<ReturnType<typeof placesOf>>;

const blank = (s: string | null | undefined) => s?.trim() || null;
const uuids = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/**
 * Visits, what they spent (from the books: before tax, discounts and refunds taken off) and the last visit. With `from`,
 * visits and spending count bills opened from that day on (with whatever was refunded of them); the last visit is ever.
 */
export async function visitsOf(
  tx: Tx,
  businessId: string,
  places: Places,
  { customerId, from }: { customerId?: string; from?: string } = {},
) {
  const counted = from ? sql`b.trading_day >= ${from}::date` : sql`true`;
  const rows = await tx.execute<{ id: string; visits: string; spent: string; last: string }>(sql`
    with bills as (
      select o.id, coalesce(c.merged_into_id, c.id) as customer_id, o.trading_day from orders o
      join customers c on c.id = o.customer_id
      where o.business_id = ${businessId} and o.status = 'paid'
        and o.location_id in (${uuids(places.map((p) => p.id))})
        ${customerId ? sql`and ${customerId}::uuid in (c.id, c.merged_into_id)` : sql``}
    ), entries as (
      select b.customer_id, e.id from bills b
      join journal_entries e on e.business_id = ${businessId} and e.source_type = 'order' and e.source_id = b.id::text
      where ${counted}
      union all
      select b.customer_id, e.id from bills b
      join payments p on p.order_id = b.id and p.kind = 'refund'
      join journal_entries e on e.business_id = ${businessId} and e.source_type = 'refund' and e.source_id = p.id::text
      where ${counted}
    ), spent as (
      select x.customer_id, sum(l.credit_minor - l.debit_minor) as spent from entries x
      join journal_lines l on l.entry_id = x.id
      join accounts a on a.id = l.account_id and a.type = 'revenue'
      group by 1
    )
    select b.customer_id as id, count(*) filter (where ${counted}) as visits, coalesce(max(s.spent), 0) as spent, max(b.trading_day)::text as last
    from bills b left join spent s on s.customer_id = b.customer_id group by 1`);
  return new Map(
    rows.rows.map((r) => [
      r.id,
      { visits: Number(r.visits), spentMinor: Number(r.spent), lastVisitOn: r.last },
    ]),
  );
}

/** Locations whose Relay is away, or has events queued or set aside. */
const notInSync = async (tx: Tx, businessId: string): Promise<string[]> =>
  (await relaysBehind(tx, businessId)).map((r) => r.name);

const rowDto = (
  c: CustomerDb,
  seen: { visits: number; spentMinor: number; lastVisitOn: string } | undefined,
  account: Account | undefined,
): CustomerRow => ({
  id: c.id,
  name: c.name,
  isCompany: c.isCompany,
  phone: c.phone,
  email: c.email,
  since: c.consentOn,
  visits: seen?.visits ?? 0,
  spentMinor: seen?.spentMinor ?? 0,
  lastVisitOn: seen?.lastVisitOn ?? null,
  credit: account ? summaryOf(account) : null,
});

/** What invoices need, as the form gave it: what it left out stays. Who said that no sales tax is due is kept. */
async function invoiceDetails(tx: Tx, c: AccessClaims, b: CustomerInput, now?: CustomerDb) {
  const given = b.exemptReason !== undefined || b.exemptCertificate !== undefined;
  const [reason, certificate] = [blank(b.exemptReason), blank(b.exemptCertificate)];
  const same =
    reason === (now?.exemptReason ?? null) && certificate === (now?.exemptCertificate ?? null);
  return {
    ...(b.billingAddress !== undefined ? { billingAddress: blank(b.billingAddress) } : {}),
    ...(b.taxNumber !== undefined ? { taxNumber: blank(b.taxNumber) } : {}),
    ...(given && !same
      ? {
          exemptReason: reason,
          exemptCertificate: certificate,
          exemptByName: reason ? await nameOf(tx, c.sub) : null,
          exemptAt: reason ? new Date() : null,
        }
      : {}),
  };
}

const CREDIT_RECORDS = {
  payment: { noun: 'payment', sourceType: 'guest_credit_payment' },
  write_off: { noun: 'write-off', sourceType: 'guest_credit_write_off' },
  payout: { noun: 'payout', sourceType: 'guest_credit_payout' },
} as const;

/** Changes that touch every location (limits, holds, a debt given up) need someone who looks after all of them. */
const wide = (c: AccessClaims, businessId: string) => assertBusinessWide(c, businessId);

/**
 * Customers and guest credit (HQ > Customers). `customers:manage` follows the member's scope: a location manager sees
 * every customer of the business, with the visits at their own location; the account and its balance are one for all of
 * them. Settings, limits and holds are business-wide; only an owner writes a debt off.
 */
export const customerRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const manage = app.requirePermission('customers:manage');
  const writeOff = app.requirePermission('customers:write_off');

  const owedBy = async (tx: Tx, c: CustomerDb) =>
    (await loadAccounts(tx, c.businessId, [c.id])).get(c.id)?.owedMinor ?? 0;

  /** The customer, their business checked against the caller. */
  async function reach(tx: Tx, c: AccessClaims, id: string, settling = false) {
    const [row] = await tx.select().from(customers).where(eq(customers.id, id));
    if (!row) throw notFound('Customer not found');
    if (row.mergedIntoId) {
      const kept = (await keptCustomers(tx, [row.id])).get(row.id)!;
      throw conflict(
        `${row.name} was merged into ${kept.name}: change it there`,
        'CUSTOMER_MERGED',
      );
    }
    // Deleted, and a Relay's late bill or a refund moved their account since: it can still be seen and settled.
    if (row.erasedAt && !(settling && (await owedBy(tx, row)) !== 0))
      throw notFound('Customer not found');
    const places = await placesOf(tx, c, row.businessId, undefined);
    return { customer: row, places };
  }

  // ─── the till ──────────────────────────────────────────────────────────────

  /** Somebody signed in with a PIN on a tablet, or in HQ. */
  const usePos = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('pos:use'))
      throw forbidden('Missing permission pos:use', 'MISSING_PERMISSION');
  };

  app.post(
    '/locations/:locationId/customers',
    {
      preHandler: usePos,
      schema: {
        tags: ['terminal'],
        summary:
          'Add a customer at the till: a name and a phone number they agreed to give. No guest credit: accounts are opened in HQ',
        security: bearer,
        params: locationParam,
        body: tillCustomerInputSchema,
        response: { 200: tillCustomerSchema, 201: tillCustomerSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const b = req.body;
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(req.user, loc);
        const { businessId } = loc;
        const had = await customerWithPhone(tx, businessId, b.phone);
        if (!had) {
          const [taken] = await tx.select().from(customers).where(eq(customers.id, b.id));
          if (taken) throw conflict('That id belongs to another record', 'ID_TAKEN');
          await addTillCustomer(tx, {
            id: b.id,
            orgId: req.user.org,
            businessId,
            name: b.name,
            phone: b.phone,
            consentOn: tradingDay(new Date(), loc.timezone, loc.dayRolloverHour),
            addedByName: await nameOf(tx, req.user.sub),
          });
        }
        const c = had ?? { id: b.id, name: b.name, isCompany: false, phone: b.phone };
        return {
          existing: had !== null && had.id !== b.id,
          customer: {
            id: c.id,
            name: c.name,
            isCompany: c.isCompany,
            phoneEnd: phoneEndOf(c.phone),
            credit: posCreditOf((await loadAccounts(tx, businessId, [c.id])).get(c.id)),
          },
        };
      });
      return reply.code(out.existing ? 200 : 201).send(out);
    },
  );

  app.get(
    '/locations/:locationId/customers',
    {
      preHandler: usePos,
      schema: {
        tags: ['terminal'],
        summary:
          'Customers for the till, by name or phone: the last digits of the phone and their guest credit',
        security: bearer,
        params: locationParam,
        querystring: posCustomerQuerySchema,
        response: { 200: posCustomersSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(req.user, loc);
        const accounts = await loadAccounts(tx, loc.businessId);
        const rows = await tx
          .select()
          .from(customers)
          .where(and(eq(customers.businessId, loc.businessId), isNull(customers.erasedAt)))
          .orderBy(asc(customers.name), asc(customers.id));
        return {
          customers: rows
            .filter(
              (c) =>
                (req.query.credit === 'false' || accounts.has(c.id)) &&
                // Never by e-mail: the till does not show it, so it must not confirm one either.
                matchesCustomer({ name: c.name, phone: c.phone }, req.query.q),
            )
            .slice(0, POS_CUSTOMERS_SHOWN)
            .map((c): PosCustomer => ({
              id: c.id,
              name: c.name,
              isCompany: c.isCompany,
              phoneEnd: phoneEndOf(c.phone),
              credit: posCreditOf(accounts.get(c.id)),
            })),
        };
      }),
  );

  // ─── customers ─────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/customers',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Customers with their visits, what they spent and what they owe',
        security: bearer,
        params: businessParam,
        querystring: customersQuerySchema.extend(all.shape),
        response: { 200: customersSchema, ...errors },
      },
    },
    async (req): Promise<Customers> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const places = await placesOf(tx, req.user, businessId, undefined);
        const today = await businessDay(tx, businessId);
        const accounts = await loadAccounts(tx, businessId);
        const seen = await visitsOf(tx, businessId, places);
        const people = await tx
          .select()
          .from(customers)
          .where(and(eq(customers.businessId, businessId), isNull(customers.erasedAt)))
          .orderBy(asc(customers.name), asc(customers.id));
        const [recentFrom, lapsedBefore] = [addDays(today, -30), addDays(today, -90)];
        const rows = people.map((c) => rowDto(c, seen.get(c.id), accounts.get(c.id)));
        const found = rows.filter(
          (r) =>
            matchesCustomer(r, req.query.q ?? '') &&
            {
              all: true,
              recent: r.lastVisitOn !== null && r.lastVisitOn > recentFrom,
              // Never seen counts from the day they were added.
              lapsed: (r.lastVisitOn ?? r.since) <= lapsedBefore,
              credit: r.credit !== null,
            }[req.query.filter],
        );
        const owing = [...accounts.values()].filter((a) => a.owedMinor > 0);
        return {
          businessId,
          today,
          tiles: {
            customers: rows.length,
            addedThisMonth: rows.filter((r) => r.since.slice(0, 7) === today.slice(0, 7)).length,
            recent: rows.filter((r) => r.lastVisitOn !== null && r.lastVisitOn > recentFrom).length,
            owedMinor: [...accounts.values()].reduce((n, a) => n + a.owedMinor, 0),
            accountsOwing: owing.length,
            offersOk: people.filter((c) => c.offersOkOn && c.email).length,
          },
          found: found.length,
          rows: req.query.all ? found : found.slice(0, CUSTOMERS_SHOWN),
        };
      }),
  );

  /** The same phone or e-mail twice is nearly always the same person. */
  async function refuseDouble(
    tx: Tx,
    businessId: string,
    input: { phone?: string | null; email?: string | null },
    except?: string,
  ) {
    const digits = phoneKey(input.phone ?? '');
    const email = input.email?.toLowerCase() ?? '';
    if (!digits && !email) return;
    const rows = await tx
      .select({
        id: customers.id,
        name: customers.name,
        phone: customers.phone,
        email: customers.email,
      })
      .from(customers)
      .where(and(eq(customers.businessId, businessId), isNull(customers.erasedAt)));
    const same = rows.find(
      (r) =>
        r.id !== except &&
        ((digits && phoneKey(r.phone ?? '') === digits) || (email && r.email === email)),
    );
    if (same)
      throw conflict(`${same.name} already has that phone number or e-mail`, 'CUSTOMER_EXISTS');
  }

  app.post(
    '/businesses/:businessId/customers',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Add a customer who agreed that their details are kept',
        security: bearer,
        params: businessParam,
        body: newCustomerSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await placesOf(tx, req.user, businessId, undefined);
        const b = req.body;
        const [phone, email] = [blank(b.phone), blank(b.email)?.toLowerCase() ?? null];
        await refuseDouble(tx, businessId, { phone, email });
        const today = await businessDay(tx, businessId);
        const [row] = await tx
          .insert(customers)
          .values({
            orgId: req.user.org,
            businessId,
            name: b.name,
            isCompany: b.isCompany,
            phone,
            email,
            note: blank(b.note),
            consentOn: today,
            offersOkOn: b.offersOk && email ? today : null,
            addedByName: await nameOf(tx, req.user.sub),
            ...(await invoiceDetails(tx, req.user, b)),
          })
          .returning({ id: customers.id });
        return row!;
      });
      return reply.code(201).send(out);
    },
  );

  app.get(
    '/customers/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'One customer: bills, favorites, contact and guest credit (a merged copy answers with the customer it was merged into)',
        security: bearer,
        params: idParam,
        response: { 200: customerDetailSchema, ...errors },
      },
    },
    async (req): Promise<CustomerDetail> =>
      withTenant(db, req.user.org, async (tx) => {
        const id = await keptId(tx, req.params.id);
        const { customer: c, places } = await reach(tx, req.user, id, true);
        const ids = await idsOf(tx, c.id);
        const today = await businessDay(tx, c.businessId);
        const account = (await loadAccounts(tx, c.businessId, [c.id])).get(c.id);
        const seen = (await visitsOf(tx, c.businessId, places, { customerId: c.id })).get(c.id);
        const placeName = new Map(places.map((p) => [p.id, p.name]));
        const mine = and(
          inArray(orders.customerId, ids),
          eq(orders.status, 'paid'),
          inArray(orders.locationId, [...placeName.keys()]),
        );
        const latest = await tx
          .select()
          .from(orders)
          .where(mine)
          .orderBy(desc(orders.closedAt), desc(orders.id))
          .limit(50);
        const bills = await loadOrders(tx, latest);
        const favorites = await tx.execute<{ name: string; quantity: string; bills: string }>(sql`
          select l.name, sum(l.quantity) as quantity, count(distinct l.order_id) as bills
          from order_lines l join orders o on o.id = l.order_id
          where o.customer_id in (${uuids(ids)}) and o.status = 'paid' and l.status <> 'void'
            and o.location_id in (${uuids([...placeName.keys()])})
          group by l.name order by 2 desc, 1 limit 10`);
        const entries = await tx
          .select()
          .from(guestCreditEntries)
          .where(inArray(guestCreditEntries.customerId, ids))
          .orderBy(desc(guestCreditEntries.entryDate), desc(guestCreditEntries.createdAt));
        const onInvoice = await billsOnInvoices(tx, ids);
        const names = await tx
          .select({ id: locations.id, name: locations.name })
          .from(locations)
          .where(eq(locations.businessId, c.businessId));
        const merges = await tx
          .select({
            name: customers.name,
            byName: customerMerges.byName,
            at: customerMerges.createdAt,
          })
          .from(customerMerges)
          .innerJoin(customers, eq(customers.id, customerMerges.mergedCustomerId))
          .where(eq(customers.mergedIntoId, c.id))
          .orderBy(desc(customerMerges.createdAt), desc(customerMerges.id));
        const drawers = await tx
          .select({ locationId: shifts.locationId })
          .from(shifts)
          .where(
            and(
              inArray(shifts.locationId, [...placeName.keys()]),
              eq(shifts.status, 'open'),
              isNull(shifts.countedAt),
            ),
          );
        return {
          owedOn: await namedAccount(tx, c.businessId, '1050'),
          ...rowDto(c, seen, account),
          businessId: c.businessId,
          today,
          note: c.note,
          offersOkOn: c.offersOkOn,
          billingAddress: c.billingAddress,
          taxNumber: c.taxNumber,
          exempt: c.exemptAt
            ? {
                ...exemptionOf(c)!,
                byName: c.exemptByName ?? '',
                at: c.exemptAt.toISOString(),
              }
            : null,
          addedByName: c.addedByName,
          bills: bills.map((o) => ({
            orderId: o.id,
            orderNumber: o.orderNumber,
            day: o.tradingDay,
            locationName: placeName.get(o.locationId) ?? '',
            discountMinor: o.discountMinor ?? 0,
            totalMinor: o.totalMinor,
            paidWith: [
              ...new Set(
                o.payments.filter((p) => p.kind === 'payment').map((p) => METHOD_LABEL[p.method]),
              ),
            ],
            refundedMinor: o.refundedMinor,
          })),
          favorites: favorites.rows.map((f) => ({
            name: f.name,
            quantity: Number(f.quantity),
            bills: Number(f.bills),
          })),
          account: account
            ? {
                openedOn: account.openedAt.toISOString().slice(0, 10),
                openedByName: account.openedByName,
                held: account.held ? { ...account.held, at: account.held.at.toISOString() } : null,
                bills: account.bills.map((b) => ({
                  orderId: b.invoice ? null : b.orderId,
                  orderNumber: b.orderNumber,
                  invoice: b.invoice ?? onInvoice.get(b.orderId) ?? null,
                  day: b.day,
                  locationName: b.locationName,
                  dueOn: b.dueOn,
                  daysLate: b.leftMinor > 0 ? daysLate(b.dueOn, today) : 0,
                  chargedMinor: b.chargedMinor,
                  refundedMinor: b.refundedMinor,
                  leftMinor: b.leftMinor,
                  approvedByName: b.approvedByName,
                })),
                entries: entries.map((e) => ({
                  id: e.id,
                  kind: e.kind,
                  entryDate: e.entryDate,
                  method: e.method,
                  amountMinor: e.amountMinor,
                  reference: e.reference,
                  reason: e.reason,
                  locationName: names.find((n) => n.id === e.locationId)?.name ?? null,
                  byName: e.byName,
                  undone: e.undoneAt
                    ? {
                        byName: e.undoneByName ?? '',
                        reason: e.undoneReason ?? '',
                        at: e.undoneAt.toISOString(),
                      }
                    : null,
                })),
              }
            : null,
          writeOff: {
            waiting: await waitingFor(tx, req.user, c.businessId, ids),
            alone: await mayAgreeAlone(tx, req.user, c.businessId),
          },
          mergedFrom: merges.map((m) => ({ ...m, at: m.at.toISOString() })),
          notInSync: account ? await notInSync(tx, c.businessId) : [],
          locations: places
            .filter((p) => p.kind === 'venue')
            .map((p) => ({
              id: p.id,
              name: p.name,
              today: tradingDay(new Date(), p.timezone, p.dayRolloverHour),
              drawerOpen: drawers.some((d) => d.locationId === p.id),
            })),
        };
      }),
  );

  app.put(
    '/customers/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: "Change a customer's details, and whether they may be e-mailed offers",
        security: bearer,
        params: idParam,
        body: customerInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { customer: c } = await reach(tx, req.user, req.params.id);
        const b = req.body;
        const [phone, email] = [blank(b.phone), blank(b.email)?.toLowerCase() ?? null];
        await refuseDouble(tx, c.businessId, { phone, email }, c.id);
        await tx
          .update(customers)
          .set({
            name: b.name,
            isCompany: b.isCompany,
            phone,
            email,
            note: blank(b.note),
            // The day they first said yes stays; another address is another yes.
            offersOkOn:
              b.offersOk && email
                ? c.offersOkOn && c.email === email
                  ? c.offersOkOn
                  : await businessDay(tx, c.businessId)
                : null,
            ...(await invoiceDetails(tx, req.user, b, c)),
          })
          .where(eq(customers.id, c.id));
        return { id: c.id };
      }),
  );

  app.delete(
    '/customers/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          "Delete a customer's name and contact details on request, once nothing is owed; bills and amounts stay",
        security: bearer,
        params: idParam,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { customer: c } = await reach(tx, req.user, req.params.id);
        wide(req.user, c.businessId);
        await lockCustomers(tx, c.businessId);
        await lockAccount(tx, c.id);
        // Copies merged into them go with them, also the name kept for the record.
        const ids = await idsOf(tx, c.id);
        const account = (await loadAccounts(tx, c.businessId, [c.id])).get(c.id);
        if (account && account.owedMinor !== 0)
          throw conflict(
            account.owedMinor > 0
              ? `${c.name} still owes ${formatMinor(account.owedMinor)}: take the payment first`
              : `${c.name} has ${formatMinor(-account.owedMinor)} left to use: settle it first`,
            'STILL_OWED',
          );
        await tx
          .update(orders)
          .set({ customerId: null })
          .where(and(inArray(orders.customerId, ids), eq(orders.status, 'open')));
        // Nobody can agree to a write-off of nothing.
        const asked = await tx
          .select()
          .from(writeOffRequests)
          .where(
            and(inArray(writeOffRequests.customerId, ids), eq(writeOffRequests.status, 'waiting')),
          )
          .for('update');
        for (const r of asked)
          await refuseRequest(tx, req.user, r, 'withdrawn', 'The customer was deleted');
        // Held first: a quotation made for them meanwhile is there to see, or refused.
        await tx
          .select({ id: customers.id })
          .from(customers)
          .where(inArray(customers.id, ids))
          .orderBy(customers.id)
          .for('update');
        await forgetOnQuotations(tx, req.user, ids);
        await forgetOnInvoices(tx, req.user, ids);
        // Nothing more goes on the account.
        await tx
          .update(guestAccounts)
          .set({ limitMinor: 0, heldAt: null, heldByName: null, holdReason: null })
          .where(eq(guestAccounts.customerId, c.id));
        await tx
          .update(customers)
          .set({
            name: DELETED_CUSTOMER,
            isCompany: false,
            phone: null,
            email: null,
            note: null,
            offersOkOn: null,
            ...NO_INVOICE_DETAILS,
            erasedAt: new Date(),
          })
          .where(inArray(customers.id, ids));
        return { id: c.id };
      }),
  );

  // ─── guest credit ──────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/guest-credit',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Who owes what, and how late: the accounts, their limits and what the books say',
        security: bearer,
        params: businessParam,
        querystring: creditQuerySchema,
        response: { 200: guestCreditSchema, ...errors },
      },
    },
    async (req): Promise<GuestCredit> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await placesOf(tx, req.user, businessId, undefined);
        const today = await businessDay(tx, businessId);
        const settings = await creditSettings(tx, businessId);
        const accounts = await loadAccounts(tx, businessId);
        const people = new Map(
          (await tx.select().from(customers).where(eq(customers.businessId, businessId))).map(
            (c) => [c.id, c],
          ),
        );
        const month = `${today.slice(0, 7)}-01`;
        const [paid] = await tx
          .select({
            total: sql<string>`coalesce(sum(${guestCreditEntries.amountMinor}), 0)`,
          })
          .from(guestCreditEntries)
          .where(
            and(
              eq(guestCreditEntries.businessId, businessId),
              eq(guestCreditEntries.kind, 'payment'),
              isNull(guestCreditEntries.undoneAt),
              sql`${guestCreditEntries.entryDate} >= ${month}`,
            ),
          );
        const list = [...accounts.values()];
        const rows = list
          .flatMap((a): CreditAccountRow[] => {
            const c = people.get(a.customerId);
            // Deleted on request, and square: nothing to show. Not square (a late bill): the money still counts.
            if (!c || (c.erasedAt && a.owedMinor === 0)) return [];
            return [
              {
                ...summaryOf(a),
                ...a.aging,
                customerId: a.customerId,
                name: c.name,
                isCompany: c.isCompany,
                openBills: a.bills.filter((b) => b.leftMinor > 0).length,
                lastPaymentOn: a.lastPaymentOn,
              },
            ];
          })
          .filter(
            (r) =>
              matchesCustomer(people.get(r.customerId)!, req.query.q ?? '') &&
              {
                all: true,
                owing: r.owedMinor !== 0,
                late: r.lateMinor + r.veryLateMinor > 0,
                hold: r.hold !== null,
                over: r.overLimit,
              }[req.query.filter],
          )
          .sort((a, b) => b.owedMinor - a.owedMinor || a.name.localeCompare(b.name));
        const sum = (of: (a: Account) => number) => list.reduce((n, a) => n + of(a), 0);
        const late = (a: Account) => a.aging.lateMinor + a.aging.veryLateMinor;
        const { owedMinor, ...books } = creditAgainstBooks(
          list,
          await balanceOf(tx, businessId, '1050'),
        );
        return {
          businessId,
          today,
          settings,
          tiles: {
            owedMinor,
            accountsOwing: list.filter((a) => a.owedMinor > 0).length,
            lateMinor: sum(late),
            accountsLate: list.filter((a) => late(a) > 0).length,
            paidThisMonthMinor: Number(paid?.total ?? 0),
            chargedThisMonthMinor: sum((a) =>
              a.bills
                .filter((b) => b.day >= month)
                .reduce((n, b) => n + b.chargedMinor - b.refundedMinor, 0),
            ),
            overLimit: list.filter((a) => a.overLimit).length,
          },
          ...books,
          owedOn: await namedAccount(tx, businessId, '1050'),
          rows,
        };
      }),
  );

  app.put(
    '/businesses/:businessId/guest-credit/settings',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'What new accounts start with, and after how many days late an account goes on hold',
        security: bearer,
        params: businessParam,
        body: creditSettingsSchema,
        response: { 200: creditSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        wide(req.user, req.params.businessId);
        await creditSettings(tx, req.params.businessId);
        await tx
          .update(businesses)
          .set({
            creditLimitMinor: req.body.limitMinor,
            creditDueDays: req.body.dueDays,
            creditHoldDays: req.body.holdDays,
          })
          .where(eq(businesses.id, req.params.businessId));
        return creditSettings(tx, req.params.businessId);
      }),
  );

  app.put(
    '/customers/:id/credit',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'Open a guest credit account, or change its limit and terms (bills already on it keep their due day)',
        security: bearer,
        params: idParam,
        body: creditAccountInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = (await reach(tx, req.user, req.params.id)).customer;
        wide(req.user, businessId);
        // Not while they are being merged into somebody else.
        await lockCustomers(tx, businessId);
        const { customer: c } = await reach(tx, req.user, req.params.id);
        await tx
          .insert(guestAccounts)
          .values({
            ...req.body,
            customerId: c.id,
            orgId: req.user.org,
            businessId: c.businessId,
            openedByName: await nameOf(tx, req.user.sub),
          })
          .onConflictDoUpdate({ target: guestAccounts.customerId, set: req.body });
        return { id: c.id };
      }),
  );

  /** The customer and their account, locked against another change of the balance. */
  async function accountOf(tx: Tx, c: AccessClaims, id: string, settling = false) {
    const { customer } = await reach(tx, c, id, settling);
    await lockAccount(tx, customer.id);
    const account = (await loadAccounts(tx, customer.businessId, [customer.id])).get(customer.id);
    if (!account) throw conflict('This customer has no guest credit account', 'NO_CREDIT_ACCOUNT');
    return { customer, account };
  }

  app.post(
    '/customers/:id/credit/hold',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Put an account on hold with a reason, or take it off (`reason: null`)',
        security: bearer,
        params: idParam,
        body: creditHoldInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { customer: c } = await accountOf(tx, req.user, req.params.id);
        wide(req.user, c.businessId);
        const { reason } = req.body;
        await tx
          .update(guestAccounts)
          .set(
            reason
              ? {
                  heldAt: new Date(),
                  heldByName: await nameOf(tx, req.user.sub),
                  holdReason: reason,
                }
              : { heldAt: null, heldByName: null, holdReason: null },
          )
          .where(eq(guestAccounts.customerId, c.id));
        return { id: c.id };
      }),
  );

  /** A form sent twice records once: the first one's row, or null when there is none yet. */
  async function sentBefore(
    tx: Tx,
    id: string,
    customerId: string,
    kind: 'payment' | 'payout',
    amountMinor: number,
  ) {
    const [row] = await tx.select().from(guestCreditEntries).where(eq(guestCreditEntries.id, id));
    if (row?.undoneAt) throw conflict('That record was undone: start again', 'ALREADY_UNDONE');
    if (
      row &&
      ((await keptId(tx, row.customerId)) !== customerId ||
        row.kind !== kind ||
        row.amountMinor !== amountMinor)
    )
      throw conflict('That id belongs to another record', 'ID_TAKEN');
    return row ?? null;
  }
  async function currencyOf(tx: Tx, businessId: string) {
    const [b] = await tx
      .select({ currency: businesses.currency })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    return b!.currency as CurrencyCode;
  }

  /** Where money of a credit payment or payout moves, and that its day can be. */
  async function placeAndDay(
    tx: Tx,
    c: AccessClaims,
    businessId: string,
    b: { locationId: string; paidOn: string; method: string },
  ) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, b.locationId));
    if (!loc || loc.businessId !== businessId) throw notFound('Location not found');
    assertLocationAccess(c, loc);
    await assertVenue(tx, loc.id);
    const today = tradingDay(new Date(), loc.timezone, loc.dayRolloverHour);
    if (b.paidOn > today)
      throw new AppError(400, 'BAD_DATE', 'A payment cannot be dated in the future');
    if (b.method === 'cash' && b.paidOn !== today)
      throw new AppError(400, 'BAD_DATE', 'Cash moves through the drawer that is open today');
    return { loc };
  }

  app.post(
    '/customers/:id/credit/payments',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'Record a payment of guest credit: it pays the oldest bills first and only moves money (no sale, no tax)',
        security: bearer,
        params: idParam,
        body: creditPaymentInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const b = req.body;
        const { customer: c } = await reach(tx, req.user, req.params.id, true);
        // Bank, then account: the same order as every other posting that takes both.
        await lockBank(tx, c.businessId);
        const { account } = await accountOf(tx, req.user, c.id, true);
        const before = await sentBefore(tx, b.id, c.id, 'payment', b.amountMinor);
        if (before) return { id: before.id };
        const { loc } = await placeAndDay(tx, req.user, c.businessId, b);
        checkDebtPayment(b.amountMinor, account.owedMinor, c.name);
        const byName = await nameOf(tx, req.user.sub);
        const cashMovementId =
          b.method === 'cash'
            ? await payIntoDrawer(tx, {
                orgId: req.user.org,
                locationId: loc.id,
                amountMinor: b.amountMinor,
                reason: CREDIT_PAID_REASON,
                byName,
              })
            : null;
        await tx.insert(guestCreditEntries).values({
          id: b.id,
          orgId: req.user.org,
          businessId: c.businessId,
          customerId: c.id,
          kind: 'payment',
          entryDate: b.paidOn,
          method: b.method,
          locationId: loc.id,
          amountMinor: b.amountMinor,
          reference: blank(b.reference),
          cashMovementId,
          byName,
        });
        const code = await ledger.accountsByCode(tx, c.businessId);
        await ledger.postInTx(
          tx,
          guestCreditPaymentEntry({
            orgId: req.user.org,
            businessId: c.businessId,
            locationId: loc.id,
            entryDate: b.paidOn,
            currency: await currencyOf(tx, c.businessId),
            id: b.id,
            amountMinor: b.amountMinor,
            owedAccountId: code('1050'),
            paidIntoAccountId: code({ cash: '1000', card: '1010', bank: '1100' }[b.method]),
          }),
        );
        return { id: b.id };
      });
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/customers/:id/credit/write-offs',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'Ask to give up what a guest owes, or part of it: posts nothing until somebody else agrees (`own`: the only person who may write off debts asks and agrees at once)',
        security: bearer,
        params: idParam,
        body: writeOffInputSchema,
        response: { 201: writeOffAnswerSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const b = req.body;
        const { customer: c, account } = await accountOf(tx, req.user, req.params.id, true);
        if (b.own) {
          if (!req.user.perms.includes('customers:write_off'))
            throw forbidden('Only an owner can write off a debt', 'MISSING_PERMISSION');
          wide(req.user, c.businessId);
        }
        const { request, isNew } = await askWriteOff(tx, req.user, c, account.owedMinor, b);
        if (!b.own || !isNew) return { id: request.id, status: request.status };
        if (!(await isAlone(tx, req.user.sub, c.businessId)))
          throw forbidden(
            'Somebody else may write off debts too: ask, and they agree',
            'SECOND_PERSON_NEEDED',
          );
        await agree(tx, ledger, req.user, request, c.id);
        return { id: request.id, status: 'approved' as const };
      });
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/write-off-requests/:id/approve',
    {
      preHandler: writeOff,
      schema: {
        tags: ['customers'],
        summary:
          'Agree to a write-off somebody else asked for: an expense, dated today, never more than is owed now',
        security: bearer,
        params: idParam,
        response: { 200: writeOffAnswerSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { request, customerId } = await holdRequest(tx, req.params.id);
        wide(req.user, request.businessId);
        await agree(tx, ledger, req.user, request, customerId);
        return { id: request.id, status: 'approved' as const };
      }),
  );

  app.post(
    '/write-off-requests/:id/reject',
    {
      preHandler: writeOff,
      schema: {
        tags: ['customers'],
        summary: 'Turn down a write-off somebody asked for, with a reason: nothing posts',
        security: bearer,
        params: idParam,
        body: rejectWriteOffSchema,
        response: { 200: writeOffAnswerSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { request } = await holdRequest(tx, req.params.id);
        wide(req.user, request.businessId);
        await refuseRequest(tx, req.user, request, 'rejected', req.body.reason);
        return { id: request.id, status: 'rejected' as const };
      }),
  );

  app.post(
    '/write-off-requests/:id/withdraw',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'Take back a write-off I asked for: nothing posts',
        security: bearer,
        params: idParam,
        response: { 200: writeOffAnswerSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { request } = await holdRequest(tx, req.params.id);
        await placesOf(tx, req.user, request.businessId, undefined);
        if (request.askedByUserId !== req.user.sub)
          throw forbidden(
            `${request.askedByName} asked for this: only they can take it back`,
            'NOT_YOUR_REQUEST',
          );
        await refuseRequest(tx, req.user, request, 'withdrawn', null);
        return { id: request.id, status: 'withdrawn' as const };
      }),
  );

  app.post(
    '/customers/:id/credit/payouts',
    {
      preHandler: writeOff,
      schema: {
        tags: ['customers'],
        summary:
          'Pay a guest in credit their money back (owners only), by bank or from the open cloud drawer; never more than the credit',
        security: bearer,
        params: idParam,
        body: creditPayoutInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const b = req.body;
        const { customer: c } = await reach(tx, req.user, req.params.id, true);
        wide(req.user, c.businessId);
        // Bank, account, then drawer: the same order as a payment.
        await lockBank(tx, c.businessId);
        const { account } = await accountOf(tx, req.user, c.id, true);
        const before = await sentBefore(tx, b.id, c.id, 'payout', b.amountMinor);
        if (before) return { id: before.id };
        const { loc } = await placeAndDay(tx, req.user, c.businessId, b);
        checkCreditPayout(b.amountMinor, account.owedMinor, c.name);
        const byName = await nameOf(tx, req.user.sub);
        const cashMovementId =
          b.method === 'cash'
            ? await payFromDrawer(tx, {
                orgId: req.user.org,
                locationId: loc.id,
                amountMinor: b.amountMinor,
                reason: CREDIT_PAID_BACK_REASON,
                byName,
              })
            : null;
        await tx.insert(guestCreditEntries).values({
          id: b.id,
          orgId: req.user.org,
          businessId: c.businessId,
          customerId: c.id,
          kind: 'payout',
          entryDate: b.paidOn,
          method: b.method,
          locationId: loc.id,
          amountMinor: b.amountMinor,
          reference: blank(b.reference),
          cashMovementId,
          byName,
        });
        const code = await ledger.accountsByCode(tx, c.businessId);
        await ledger.postInTx(
          tx,
          guestCreditPayoutEntry({
            orgId: req.user.org,
            businessId: c.businessId,
            locationId: loc.id,
            entryDate: b.paidOn,
            currency: await currencyOf(tx, c.businessId),
            id: b.id,
            amountMinor: b.amountMinor,
            owedAccountId: code('1050'),
            paidFromAccountId: code({ cash: '1000', bank: '1100' }[b.method]),
          }),
        );
        return { id: b.id };
      });
      return reply.code(201).send(out);
    },
  );

  // ─── two copies of one customer ────────────────────────────────────────────

  /** Both of a merge, for somebody who looks after every location: bills of all of them move. */
  async function pair(tx: Tx, c: AccessClaims, keepId: string, otherId: string) {
    if (keepId === otherId)
      throw new AppError(400, 'SAME_CUSTOMER', 'Choose the other copy, not the same one');
    const { customer: keep, places } = await reach(tx, c, keepId);
    wide(c, keep.businessId);
    const [other] = await tx.select().from(customers).where(eq(customers.id, otherId));
    if (other?.businessId !== keep.businessId) throw notFound('Customer not found');
    const seen = async (id: string) =>
      (await visitsOf(tx, keep.businessId, places, { customerId: id })).get(id);
    return { keep, other, seen };
  }

  app.get(
    '/customers/:id/merge',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary: 'What merging another copy (`otherId`) into this customer would do',
        security: bearer,
        params: idParam,
        querystring: customerMergeQuerySchema,
        response: { 200: customerMergePreviewSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { keep, other, seen } = await pair(tx, req.user, req.params.id, req.query.otherId);
        await reach(tx, req.user, other.id);
        return previewMerge(tx, keep, other, seen);
      }),
  );

  app.post(
    '/customers/:id/merge',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'Merge another copy into this customer: its bills, payments and balance become theirs, also those a Relay sends later. `version` is the preview’s; it cannot be undone',
        security: bearer,
        params: idParam,
        body: customerMergeInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { otherId, version } = req.body;
        const { keep, seen } = await pair(tx, req.user, req.params.id, otherId);
        await mergeCustomers(
          tx,
          {
            keepId: keep.id,
            otherId,
            version,
            userId: req.user.sub,
            byName: await nameOf(tx, req.user.sub),
          },
          keep.businessId,
          seen,
        );
        return { id: keep.id };
      }),
  );

  app.post(
    '/guest-credit-entries/:id/undo',
    {
      preHandler: manage,
      schema: {
        tags: ['customers'],
        summary:
          'Undo a payment or (owners only) a write-off or credit paid back, recorded by mistake: the balance is as before, its entry is reversed today',
        security: bearer,
        params: idParam,
        body: undoInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const read = async () => {
          const [row] = await tx
            .select()
            .from(guestCreditEntries)
            .where(eq(guestCreditEntries.id, req.params.id));
          if (!row) throw notFound('Record not found');
          return row;
        };
        const { customerId: writtenFor, businessId } = await read();
        await placesOf(tx, req.user, businessId, undefined);
        await lockBank(tx, businessId);
        const customerId = await keptId(tx, writtenFor);
        await lockAccount(tx, customerId);
        const row = await read();
        if (row.undoneAt) throw conflict('This is already undone', 'ALREADY_UNDONE');
        // A customer deleted on request owes nothing, and nothing may make them owe again.
        await customerIn(tx, businessId, customerId);
        const byName = await nameOf(tx, req.user.sub);
        let today = await businessDay(tx, businessId);
        let counted = false;
        const { noun, sourceType } = CREDIT_RECORDS[row.kind];
        if (row.kind !== 'payment') {
          wide(req.user, businessId);
          if (!req.user.perms.includes('customers:write_off'))
            throw forbidden(`Only an owner can undo a ${noun}`, 'MISSING_PERMISSION');
        }
        if (row.kind !== 'write_off') {
          const [loc] = await tx.select().from(locations).where(eq(locations.id, row.locationId!));
          assertLocationAccess(req.user, loc!);
          today = tradingDay(new Date(), loc!.timezone, loc!.dayRolloverHour);
          if (row.cashMovementId) counted = !(await drawerStillCounting(tx, row.cashMovementId));
          if (row.cashMovementId && !counted)
            await (row.kind === 'payout' ? returnToDrawer : takeBackFromDrawer)(
              tx,
              row.cashMovementId,
              {
                orgId: row.orgId,
                locationId: row.locationId!,
                amountMinor: row.amountMinor,
                reason: `Guest credit ${noun} undone`,
                byName,
              },
            );
        }
        const source = { type: sourceType, id: row.id };
        const entryDate = today > row.entryDate ? today : row.entryDate;
        const description = `Undone guest credit ${noun}: ${req.body.reason}`;
        if (counted) {
          // The drawer's count took the cash as received: what was missing showed as short then, and is taken back there.
          const code = await ledger.accountsByCode(tx, businessId);
          try {
            await ledger.postInTx(
              tx,
              countedDrawerReversal(
                await ledger.entryOfSource(tx, businessId, source),
                entryDate,
                description,
                { cashAccountId: code('1000'), overShortAccountId: code('6100') },
              ),
            );
          } catch (error) {
            if (error instanceof LedgerError)
              throw conflict(`It cannot be undone now: ${error.message}`, error.code);
            throw error;
          }
        } else await ledger.reverseSource(tx, businessId, source, entryDate, description);
        await tx
          .update(guestCreditEntries)
          .set({
            undoneAt: new Date(),
            undoneByName: byName,
            undoneByMembershipId: req.user.mid,
            undoneReason: req.body.reason,
          })
          .where(eq(guestCreditEntries.id, row.id));
        return { id: row.id };
      }),
  );
};
