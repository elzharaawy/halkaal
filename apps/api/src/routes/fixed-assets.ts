import { schema } from '@tably/db/pg';
import {
  ASSET_HOW_LABEL,
  ASSET_KIND_LABEL,
  assetDetailSchema,
  assetDisposalInputSchema,
  assetEditSchema,
  assetInputSchema,
  assetLinesQuerySchema,
  assetLinesSchema,
  assetRegisterSchema,
  assetsQuerySchema,
  assetUndoSchema,
  errorResponseSchema,
  formatMinor,
  monthLabel,
  monthLoss,
  uuidSchema,
  type AssetDetail,
  type AssetInput,
  type AssetKind,
  type AssetRegister,
  type AssetRow,
} from '@tably/domain';
import { assetAddedEntry, assetDisposalEntry, LedgerError, lossesUndoneEntry } from '@tably/ledger';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, notFound } from '../errors';
import {
  assetAccounts,
  assetsAgainstBooks,
  expenseAccountIds,
  freeLines,
  lineById,
  liveDisposal,
  loadAssets,
  lockAssets,
  lostOf,
  maybeBooked,
  monthOf,
  postDueMonths,
  rowOn,
  type AssetFacts,
} from '../finance/assets';
import { loadBusiness, lockBank, nameOf, placeIn, type LoadedBusiness } from '../finance/bank';
import { namedAccount } from '../finance/payables';
import type { LedgerService } from '../ledger/ledger-service';
import { lockedThrough } from '../ledger/periods';

const { assetChanges, assetDisposals, fixedAssets, journalEntries } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const idParam = z.object({ id: uuidSchema });
const created = z.object({ id: uuidSchema });

/**
 * Fixed assets (HQ > Finance > Fixed assets; docs/phase-9-plan.md §10): what the business owns and what is left of its
 * value. Whole business only. Nothing is ever deleted: a mistake is undone with the opposite entries.
 */
export const fixedAssetRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('assets:view');
  const manage = app.requirePermission('assets:manage');

  const monthsFor = (c: AccessClaims, b: LoadedBusiness) => ({
    orgId: c.org,
    businessId: b.biz.id,
    currency: b.currency,
    places: b.places,
  });

  /** One asset with its business, the register locked when it is about to change. */
  async function load(tx: Tx, c: AccessClaims, id: string, change = false) {
    const [row] = await tx
      .select({ businessId: fixedAssets.businessId })
      .from(fixedAssets)
      .where(eq(fixedAssets.id, id));
    if (!row) throw notFound('Asset not found');
    assertBusinessWide(c, row.businessId);
    if (change) await lockAssets(tx, row.businessId);
    const b = await loadBusiness(tx, c, row.businessId);
    const [facts] = await loadAssets(tx, row.businessId, [id]);
    return { b, facts: facts!, place: placeIn(b, facts!.asset.locationId) };
  }

  /** A posting that a person asked for: what the books refuse is an answer, not a failure. */
  async function posting<T>(what: () => Promise<T>): Promise<T> {
    try {
      return await what();
    } catch (error) {
      if (error instanceof LedgerError)
        throw conflict(`It cannot post now: ${error.message}`, error.code);
      throw error;
    }
  }

  // ─── The register ──────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/fixed-assets',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary:
          'The register of fixed assets on a day: cost, what was lost since and what is left, beside accounts 1500 and 1590',
        security: bearer,
        params: businessParam,
        querystring: assetsQuerySchema,
        response: { 200: assetRegisterSchema, ...errors },
      },
    },
    async (req): Promise<AssetRegister> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const b = await loadBusiness(tx, req.user, businessId);
        const { locationId } = req.query;
        const asOf = req.query.asOf ?? b.today;
        if (asOf > b.today) throw new AppError(400, 'BAD_DATE', 'Choose today or an earlier day');
        if (locationId) placeIn(b, locationId);
        const of = await assetAccounts(tx, businessId);
        const facts = await loadAssets(tx, businessId);
        const all = facts
          .filter((f) => !locationId || f.asset.locationId === locationId)
          .map((f) => rowOn(f, asOf))
          .filter((r): r is AssetRow => r !== null);
        const rows = all.filter((r) => r.status === 'in_use');
        const sum = (key: 'costMinor' | 'lostMinor' | 'leftMinor') =>
          rows.reduce((n, r) => n + r[key], 0);
        const books = locationId ? null : await assetsAgainstBooks(tx, businessId, of, facts, asOf);
        const waiting = await freeLines(tx, businessId, [of.cost.id]);
        return {
          businessId,
          asOf,
          today: b.today,
          lockedThrough: await lockedThrough(tx, businessId),
          accounts: of,
          bank: await namedAccount(tx, businessId, '1100'),
          equity: await namedAccount(tx, businessId, '3900'),
          places: b.places.map((p) => ({ id: p.id, name: p.name, today: p.today })),
          rows,
          closed: all.filter((r) => r.status !== 'in_use'),
          totals: {
            costMinor: sum('costMinor'),
            lostMinor: sum('lostMinor'),
            leftMinor: sum('leftMinor'),
          },
          month: monthOf(facts, asOf, locationId),
          waiting: waiting.filter(
            (l) => l.day <= asOf && (!locationId || l.locationId === locationId),
          ),
          books: books && {
            costMinor: books.costMinor,
            lostMinor: books.lostMinor,
            notInRegisterMinor: books.notInRegisterMinor,
            matches: books.matches,
          },
        };
      }),
  );

  app.get(
    '/businesses/:businessId/fixed-assets/lines',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary:
          'What is in the books that an asset can stand for: on 1500, or booked as an expense (bills, expenses, typed by hand)',
        security: bearer,
        params: businessParam,
        querystring: assetLinesQuerySchema,
        response: { 200: assetLinesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await loadBusiness(tx, req.user, businessId);
        const { on, q } = req.query;
        const ids =
          on === 'equipment'
            ? [(await assetAccounts(tx, businessId)).cost.id]
            : await expenseAccountIds(tx, businessId);
        return { lines: await freeLines(tx, businessId, ids, q) };
      }),
  );

  // ─── Adding ────────────────────────────────────────────────────────────────

  /** Whether a form sent again is the asset already added under its id. */
  const isSame = ({ asset: a }: AssetFacts, v: AssetInput) =>
    a.locationId === v.locationId &&
    a.how === v.how &&
    a.journalLineId === (v.lineId ?? null) &&
    a.costMinor === v.costMinor &&
    a.endValueMinor === v.endValueMinor &&
    a.lostBeforeMinor === v.lostBeforeMinor &&
    a.months === v.months &&
    a.firstMonth === v.firstMonth &&
    (v.how === 'booked' || a.onBooksFrom === v.entryDate);

  app.post(
    '/businesses/:businessId/fixed-assets',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary:
          'Add a fixed asset, once per id: what is on 1500 already posts nothing, the rest posts its purchase; then the months that have ended',
        security: bearer,
        params: businessParam,
        body: assetInputSchema,
        response: { 200: created, 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const v = req.body;
      const isNew = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const b = await loadBusiness(tx, req.user, businessId);
        const place = placeIn(b, v.locationId);
        await lockAssets(tx, businessId);
        const [taken] = await tx
          .select({ businessId: fixedAssets.businessId })
          .from(fixedAssets)
          .where(eq(fixedAssets.id, v.id));
        if (taken) {
          const [before] =
            taken.businessId === businessId ? await loadAssets(tx, businessId, [v.id]) : [];
          if (before && isSame(before, v)) return false;
          throw conflict('This form was already used for another asset', 'ASSET_EXISTS');
        }
        const of = await assetAccounts(tx, businessId);
        const line = v.lineId ? await lineById(tx, businessId, v.lineId) : null;
        if (v.lineId) {
          const wanted =
            v.how === 'booked' ? [of.cost.id] : await expenseAccountIds(tx, businessId);
          if (!line || !wanted.includes(line.account.id))
            throw new AppError(
              400,
              'NOT_IN_THE_BOOKS',
              'Choose a supplier bill, an expense or an entry typed by hand that is still in the books',
            );
          if (v.costMinor > line.leftMinor)
            throw conflict(
              line.leftMinor <= 0
                ? 'An asset stands for all of this already'
                : `Only ${formatMinor(line.leftMinor)} of this is left: the rest was credited, or another asset stands for it`,
              'ALREADY_REGISTERED',
            );
        }
        const day = v.how === 'booked' ? line!.day : v.entryDate!;
        if (day > place.today) throw new AppError(400, 'BAD_DATE', 'That day has not come yet');
        if (v.how === 'expense' && day < line!.day)
          throw new AppError(400, 'BAD_DATE', `Not before the expense itself (${line!.day})`);
        if (v.firstMonth < day.slice(0, 7))
          throw new AppError(
            400,
            'BAD_MONTH',
            `The first month cannot be before ${monthLabel(day.slice(0, 7))}: it was not in the books then`,
          );
        if (!line && !v.notBooked) {
          const found = await maybeBooked(tx, businessId, of.cost.id, v.costMinor, day);
          if (found.lines.length + found.assets.length > 0)
            throw new AppError(
              409,
              'MAYBE_BOOKED',
              'The books have the same amount near that day. Is it this one?',
              found,
            );
        }
        await tx.insert(fixedAssets).values({
          id: v.id,
          orgId: req.user.org,
          businessId,
          locationId: place.id,
          name: v.name,
          kind: v.kind,
          note: v.note,
          how: v.how,
          journalLineId: v.lineId ?? null,
          onBooksFrom: day,
          costMinor: v.costMinor,
          endValueMinor: v.months === 0 ? 0 : v.endValueMinor,
          lostBeforeMinor: v.lostBeforeMinor,
          months: v.months,
          firstMonth: v.firstMonth,
          createdByName: await nameOf(tx, req.user.sub),
          createdByMembershipId: req.user.mid,
        });
        await posting(async () => {
          if (v.how !== 'booked') {
            if (v.how === 'bank') await lockBank(tx, businessId);
            const account = await ledger.accountsByCode(tx, businessId);
            await ledger.postInTx(
              tx,
              assetAddedEntry({
                orgId: req.user.org,
                businessId,
                locationId: place.id,
                entryDate: day,
                currency: b.currency,
                assetId: v.id,
                name: v.name,
                costMinor: v.costMinor,
                costAccountId: of.cost.id,
                fromAccountId:
                  v.how === 'bank'
                    ? account('1100')
                    : v.how === 'expense'
                      ? line!.account.id
                      : await ledger.openingEquity(tx, businessId),
                lostBefore: { accountId: of.lost.id, amountMinor: v.lostBeforeMinor },
              }),
            );
          }
          await postDueMonths(tx, ledger, monthsFor(req.user, b));
        });
        return true;
      });
      return reply.code(isNew ? 201 : 200).send({ id: v.id });
    },
  );

  // ─── One asset ─────────────────────────────────────────────────────────────

  app.get(
    '/fixed-assets/:id',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'One fixed asset: its months, what it posted, and who did what',
        security: bearer,
        params: idParam,
        response: { 200: assetDetailSchema, ...errors },
      },
    },
    async (req): Promise<AssetDetail> =>
      withTenant(db, req.user.org, async (tx) => {
        const { b, facts, place } = await load(tx, req.user, req.params.id);
        const { asset, disposals, months, plan } = facts;
        const businessId = b.biz.id;
        const entryOf = async (type: string, id: string) =>
          tx
            .select({
              id: journalEntries.id,
              entryNo: journalEntries.entryNo,
              day: journalEntries.entryDate,
              reverses: journalEntries.reversesEntryId,
            })
            .from(journalEntries)
            .where(
              and(
                eq(journalEntries.businessId, businessId),
                eq(journalEntries.sourceType, type),
                eq(journalEntries.sourceId, id),
              ),
            )
            .orderBy(asc(journalEntries.entryNo));
        const line = asset.journalLineId
          ? await lineById(tx, businessId, asset.journalLineId)
          : null;
        const list: Omit<AssetDetail['entries'][number], 'leftMinor'>[] = [];
        const add = (
          e: { id: string; entryNo: number | null; day: string },
          what: string,
          amountMinor: number,
          lateOf: string | null = null,
        ) =>
          list.push({
            day: e.day,
            what,
            entryId: e.id,
            entryNo: e.entryNo ?? 0,
            amountMinor,
            lateOf,
          });
        const worth = asset.costMinor - asset.lostBeforeMinor;
        const lost = lostOf(facts);
        if (asset.how === 'booked' && line)
          add(
            { id: line.entryId, entryNo: line.entryNo, day: line.day },
            ASSET_HOW_LABEL.booked,
            worth,
          );
        for (const e of await entryOf('fixed_asset', asset.id))
          add(
            e,
            e.reverses ? 'Undone' : ASSET_HOW_LABEL[asset.how],
            e.reverses ? 0 - worth : worth,
          );
        for (const m of months)
          if (m.entryId)
            add(
              { id: m.entryId, entryNo: m.entryNo, day: m.day },
              monthLabel(m.month),
              0 - m.amountMinor,
              m.lateOf,
            );
        for (const d of disposals)
          for (const e of await entryOf('asset_disposal', d.id))
            add(
              e,
              e.reverses ? 'Sale undone' : d.kind === 'sold' ? 'Sold' : 'Scrapped',
              e.reverses ? d.costMinor - d.lostMinor : d.lostMinor - d.costMinor,
            );
        for (const e of await entryOf('fixed_asset_undo', asset.id))
          add(e, 'Its months taken back', lost - asset.lostBeforeMinor);
        list.sort((x, y) => x.day.localeCompare(y.day) || x.entryNo - y.entryNo);
        let left = 0;
        const entries = list.map((e) => ({ ...e, leftMinor: (left += e.amountMinor) }));
        const changes = await tx
          .select()
          .from(assetChanges)
          .where(eq(assetChanges.assetId, asset.id));
        const word = (field: string, v: string) =>
          field === 'kind' ? ASSET_KIND_LABEL[v as AssetKind] : v || 'none';
        const history = [
          {
            at: asset.createdAt.toISOString(),
            byName: asset.createdByName,
            what: `Added: ${ASSET_HOW_LABEL[asset.how].toLowerCase()}`,
          },
          ...changes.map((h) => ({
            at: h.createdAt.toISOString(),
            byName: h.byName,
            what: `${h.field[0]!.toUpperCase()}${h.field.slice(1)}: ${word(h.field, h.before)} → ${word(h.field, h.after)}`,
          })),
          ...disposals.flatMap((d) => [
            {
              at: d.createdAt.toISOString(),
              byName: d.byName,
              what: `${d.kind === 'sold' ? `Sold for ${formatMinor(d.paidMinor)}` : 'Scrapped'}: ${d.reason}`,
            },
            ...(d.undoneAt
              ? [
                  {
                    at: d.undoneAt.toISOString(),
                    byName: d.undoneByName ?? '',
                    what: `Sale undone: ${d.undoneReason ?? ''}`,
                  },
                ]
              : []),
          ]),
          ...(asset.undoneAt
            ? [
                {
                  at: asset.undoneAt.toISOString(),
                  byName: asset.undoneByName ?? '',
                  what: `Undone: ${asset.undoneReason ?? ''}`,
                },
              ]
            : []),
        ].sort((x, y) => y.at.localeCompare(x.at));
        const sale = liveDisposal(facts);
        return {
          businessId,
          today: place.today,
          asset: rowOn(facts, facts.lastDay > place.today ? facts.lastDay : place.today)!,
          endValueMinor: asset.endValueMinor,
          lostBeforeMinor: asset.lostBeforeMinor,
          lastLossMinor: monthLoss(plan, asset.months),
          addedByName: asset.createdByName,
          addedAt: asset.createdAt.toISOString(),
          line,
          entries,
          disposal: sale && {
            id: sale.id,
            kind: sale.kind,
            day: sale.entryDate,
            paidMinor: sale.paidMinor,
            resultMinor: sale.paidMinor - (sale.costMinor - sale.lostMinor),
            reason: sale.reason,
            byName: sale.byName,
            at: sale.createdAt.toISOString(),
          },
          undone: asset.undoneAt
            ? {
                byName: asset.undoneByName ?? '',
                at: asset.undoneAt.toISOString(),
                on: asset.undoneOn!,
                reason: asset.undoneReason ?? '',
              }
            : null,
          notBefore: facts.lastDay,
          lockedThrough: await lockedThrough(tx, businessId),
          accounts: await assetAccounts(tx, businessId),
          history,
        };
      }),
  );

  app.patch(
    '/fixed-assets/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: "Change an asset's name, kind or note; each change is kept, money never changes",
        security: bearer,
        params: idParam,
        body: assetEditSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { facts } = await load(tx, req.user, req.params.id, true);
        const { asset } = facts;
        if (asset.undoneAt) throw conflict('This asset was undone', 'ALREADY_UNDONE');
        const changed = (['name', 'kind', 'note'] as const).filter(
          (k) => req.body[k] !== undefined && req.body[k] !== asset[k],
        );
        if (changed.length === 0) return { id: asset.id };
        const byName = await nameOf(tx, req.user.sub);
        await tx.insert(assetChanges).values(
          changed.map((field) => ({
            orgId: asset.orgId,
            businessId: asset.businessId,
            assetId: asset.id,
            field,
            before: asset[field],
            after: req.body[field]!,
            byName,
            byMembershipId: req.user.mid,
          })),
        );
        await tx
          .update(fixedAssets)
          .set(Object.fromEntries(changed.map((k) => [k, req.body[k]])))
          .where(eq(fixedAssets.id, asset.id));
        return { id: asset.id };
      }),
  );

  // ─── Undoing, selling ──────────────────────────────────────────────────────

  /** The day of something done to an asset now: not in the future, and not before its last entry. */
  function dayFor(facts: AssetFacts, today: string, asked: string | undefined): string {
    const day = asked ?? (facts.lastDay > today ? facts.lastDay : today);
    if (day > today && day !== facts.lastDay)
      throw new AppError(400, 'BAD_DATE', 'That day has not come yet');
    if (day < facts.lastDay)
      throw conflict(
        `Its last entry is dated ${facts.lastDay}: choose that day or a later one`,
        'BEFORE_LAST_ENTRY',
      );
    return day;
  }

  app.post(
    '/fixed-assets/:id/undo',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary:
          'Undo an asset added by mistake: the opposite of what it posted, and of its months; the record stays',
        security: bearer,
        params: idParam,
        body: assetUndoSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { b, facts, place } = await load(tx, req.user, req.params.id, true);
        const { asset } = facts;
        if (asset.undoneAt) throw conflict('This is already undone', 'ALREADY_UNDONE');
        if (liveDisposal(facts))
          throw conflict('It was sold or scrapped: undo that first', 'ALREADY_SOLD');
        const entryDate = dayFor(facts, place.today, req.body.entryDate);
        const { reason } = req.body;
        await posting(async () => {
          if (asset.how !== 'booked') {
            if (asset.how === 'bank') await lockBank(tx, asset.businessId);
            await ledger.reverseSource(
              tx,
              asset.businessId,
              { type: 'fixed_asset', id: asset.id },
              entryDate,
              `Fixed asset undone: ${asset.name}: ${reason}`,
            );
          }
          const lost = lostOf(facts) - asset.lostBeforeMinor;
          if (lost > 0) {
            const of = await assetAccounts(tx, asset.businessId);
            await ledger.postInTx(
              tx,
              lossesUndoneEntry({
                orgId: asset.orgId,
                businessId: asset.businessId,
                locationId: asset.locationId,
                entryDate,
                currency: b.currency,
                assetId: asset.id,
                name: asset.name,
                amountMinor: lost,
                expenseAccountId: of.expense.id,
                lostAccountId: of.lost.id,
              }),
            );
          }
        });
        await tx
          .update(fixedAssets)
          .set({
            undoneAt: new Date(),
            undoneOn: entryDate,
            undoneByName: await nameOf(tx, req.user.sub),
            undoneByMembershipId: req.user.mid,
            undoneReason: reason,
          })
          .where(eq(fixedAssets.id, asset.id));
        return { id: asset.id };
      }),
  );

  app.post(
    '/fixed-assets/:id/disposals',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary:
          'Record an asset as sold or scrapped, once per id: it leaves 1500 and 1590, and the difference is the gain or loss',
        security: bearer,
        params: idParam,
        body: assetDisposalInputSchema,
        response: { 200: created, 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const v = req.body;
      const isNew = await withTenant(db, req.user.org, async (tx) => {
        const { b, facts, place } = await load(tx, req.user, req.params.id, true);
        const { asset } = facts;
        const [before] = await tx.select().from(assetDisposals).where(eq(assetDisposals.id, v.id));
        if (before) {
          if (
            before.assetId === asset.id &&
            before.kind === v.kind &&
            before.entryDate === v.entryDate &&
            before.paidMinor === v.paidMinor &&
            before.reason === v.reason
          )
            return false;
          throw conflict('This form was already used for something else', 'DISPOSAL_EXISTS');
        }
        if (asset.undoneAt) throw conflict('This asset was undone', 'ALREADY_UNDONE');
        if (liveDisposal(facts)) throw conflict('It was sold or scrapped already', 'ALREADY_SOLD');
        dayFor(facts, place.today, v.entryDate);
        await posting(async () => {
          // The months before the one it leaves in, when the job has not come by yet.
          await postDueMonths(tx, ledger, monthsFor(req.user, b), {
            assetId: asset.id,
            month: v.entryDate.slice(0, 7),
          });
          const [now] = await loadAssets(tx, asset.businessId, [asset.id]);
          const entryDate = dayFor(now!, place.today, v.entryDate);
          const lostMinor = lostOf(now!);
          if (v.paidMinor > 0) await lockBank(tx, asset.businessId);
          const of = await assetAccounts(tx, asset.businessId);
          const account = await ledger.accountsByCode(tx, asset.businessId);
          await tx.insert(assetDisposals).values({
            id: v.id,
            orgId: asset.orgId,
            businessId: asset.businessId,
            assetId: asset.id,
            kind: v.kind,
            entryDate,
            costMinor: asset.costMinor,
            lostMinor,
            paidMinor: v.paidMinor,
            reason: v.reason,
            byName: await nameOf(tx, req.user.sub),
            byMembershipId: req.user.mid,
          });
          await ledger.postInTx(
            tx,
            assetDisposalEntry({
              orgId: asset.orgId,
              businessId: asset.businessId,
              locationId: asset.locationId,
              entryDate,
              currency: b.currency,
              disposalId: v.id,
              kind: v.kind,
              name: asset.name,
              costMinor: asset.costMinor,
              lostMinor,
              paidMinor: v.paidMinor,
              costAccountId: of.cost.id,
              lostAccountId: of.lost.id,
              bankAccountId: account('1100'),
              resultAccountId: of.result.id,
            }),
          );
        });
        return true;
      });
      return reply.code(isNew ? 201 : 200).send({ id: v.id });
    },
  );

  app.post(
    '/asset-disposals/:id/undo',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Undo a sale (once): the opposite entry; the months missed since are posted',
        security: bearer,
        params: idParam,
        body: assetUndoSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [found] = await tx
          .select({ assetId: assetDisposals.assetId })
          .from(assetDisposals)
          .where(eq(assetDisposals.id, req.params.id));
        if (!found) throw notFound('Sale not found');
        const { b, facts, place } = await load(tx, req.user, found.assetId, true);
        const sale = facts.disposals.find((d) => d.id === req.params.id)!;
        if (sale.undoneAt) throw conflict('This is already undone', 'ALREADY_UNDONE');
        const entryDate = dayFor(facts, place.today, req.body.entryDate);
        const { reason } = req.body;
        await posting(async () => {
          if (sale.paidMinor > 0) await lockBank(tx, sale.businessId);
          await ledger.reverseSource(
            tx,
            sale.businessId,
            { type: 'asset_disposal', id: sale.id },
            entryDate,
            `Sale undone: ${facts.asset.name}: ${reason}`,
          );
          await tx
            .update(assetDisposals)
            .set({
              undoneAt: new Date(),
              undoneOn: entryDate,
              undoneByName: await nameOf(tx, req.user.sub),
              undoneByMembershipId: req.user.mid,
              undoneReason: reason,
            })
            .where(eq(assetDisposals.id, sale.id));
          await postDueMonths(tx, ledger, monthsFor(req.user, b));
        });
        return { id: found.assetId };
      }),
  );
};
