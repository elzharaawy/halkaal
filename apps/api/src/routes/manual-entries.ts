import { schema } from '@tably/db/pg';
import {
  cancelledEntrySchema,
  changeEntrySchema,
  deleteEntrySchema,
  errorResponseSchema,
  journalRef,
  manualEntryInputSchema,
  manualEntryListSchema,
  manualEntryQuerySchema,
  manualEntrySchema,
  rejectManualEntrySchema,
  uuidSchema,
  type CancelKind,
  type ChangeEntry,
  type ManualEntry,
  type ManualEntryInput,
  type ManualEntryList,
} from '@tably/domain';
import {
  LedgerError,
  manualEntry,
  manualEntryProblem,
  manualTotal,
  reversalOf,
} from '@tably/ledger';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertBusinessExists, assertBusinessWide, conflict } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';
import { assertNoAssetOn } from '../finance/assets';
import { lockedThrough } from '../ledger/periods';

const { accounts, journalEntries, locations, manualEntryRequests, users } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];

type Row = typeof manualEntryRequests.$inferSelect;
type StoredLine = {
  accountId: string;
  debitMinor: number;
  creditMinor: number;
  memo: string | null;
};

/** A ledger rule broken by typed lines, answered as 400 with the rule's code. */
const ledgerProblem = (e: LedgerError) => new AppError(400, e.code, e.message);

/**
 * Manual journal entries, and changing or deleting posted ones (phase 5 slice 5). Typing, editing, submitting and
 * withdrawing need `finance:manage`; an entry posts at once, whatever the amount. Requests still waiting from the old
 * $500 rule are approved or rejected with `finance:approve`, also by whoever typed them. A posted entry is never touched:
 * `finance:edit_posted` changes one and `finance:delete_posted` deletes one by posting its opposite. Every step stays on
 * the request (who typed it, who decided, when), and the entries it posts point back at it (source `manual`). All
 * business-wide.
 */
export const manualEntryRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('finance:view');
  const manage = app.requirePermission('finance:manage');
  const approve = app.requirePermission('finance:approve');
  const edit = app.requirePermission('finance:edit_posted');
  const remove = app.requirePermission('finance:delete_posted');

  async function nameOf(tx: Tx, userId: string) {
    const [u] = await tx
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    return u?.name ?? 'Someone';
  }

  async function requireLocation(
    tx: Tx,
    businessId: string,
    locationId: string | null | undefined,
  ) {
    if (!locationId) return null;
    const [row] = await tx
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.id, locationId), eq(locations.businessId, businessId)));
    if (!row) throw notFound('Location not found');
    return row.id;
  }

  async function load(tx: Tx, c: AccessClaims, id: string, lock = false) {
    const q = tx.select().from(manualEntryRequests).where(eq(manualEntryRequests.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw notFound('Manual entry not found');
    assertBusinessWide(c, row.businessId);
    return row;
  }

  /** Lines as typed, checked against the chart; `strict` = everything a posting needs. */
  async function checkLines(
    tx: Tx,
    businessId: string,
    lines: ManualEntryInput['lines'],
    strict: boolean,
  ) {
    const chart = await ledger.loadChart(tx, businessId);
    const stored: StoredLine[] = lines.map((l) => ({
      accountId: l.accountId,
      debitMinor: l.debitMinor,
      creditMinor: l.creditMinor,
      memo: l.memo ?? null,
    }));
    const problem = manualEntryProblem(businessId, stored, chart);
    if (problem) {
      // A draft may be unbalanced or half typed, but never name another business's account or a system one.
      if (strict || problem.code === 'UNKNOWN_ACCOUNT' || problem.code === 'SYSTEM_ACCOUNT')
        throw ledgerProblem(problem);
    }
    return stored;
  }

  /** Posts a submitted or approved request in the caller's transaction; returns the entry ids. */
  async function postRequest(tx: Tx, row: Row) {
    const chart = await ledger.loadChart(tx, row.businessId);
    const lines = row.lines as StoredLine[];
    try {
      if (row.kind === 'reversal') {
        const original = await ledger.loadEntry(tx, row.reversesEntryId!);
        const entry = await ledger.postInTx(tx, {
          ...reversalOf(original, row.entryDate, row.description),
          sourceType: 'manual',
          sourceId: row.id,
        });
        return { entryId: entry.id, autoReversalId: null };
      }
      const entry = await ledger.postInTx(
        tx,
        manualEntry(
          {
            orgId: row.orgId,
            businessId: row.businessId,
            locationId: row.locationId,
            entryDate: row.entryDate,
            description: row.description,
            // The business's currency: every account of a chart carries it.
            currency: chart.find((a) => a.id === lines[0]?.accountId)?.currency ?? 'USD',
            requestId: row.id,
            lines,
          },
          chart,
        ),
      );
      const autoReversal = row.autoReverseOn
        ? await ledger.postInTx(
            tx,
            reversalOf(entry, row.autoReverseOn, `Reversal of ${row.description} (automatic)`),
          )
        : null;
      return { entryId: entry.id, autoReversalId: autoReversal?.id ?? null };
    } catch (error) {
      if (error instanceof LedgerError)
        throw new AppError(409, error.code, `It can no longer post: ${error.message}`);
      throw error;
    }
  }

  /** A request closed at once, with the entries it posted. */
  const closed = (c: AccessClaims, name: string, entryId: string, autoId: string | null) => {
    const now = new Date();
    return {
      status: 'posted',
      submittedAt: now,
      decidedByUserId: c.sub,
      decidedByName: name,
      decidedAt: now,
      entryId,
      autoReversalEntryId: autoId,
    };
  };

  /** Submit: post now. */
  async function submit(tx: Tx, c: AccessClaims, row: Row, name: string): Promise<Partial<Row>> {
    const posted = await postRequest(tx, row);
    return closed(c, name, posted.entryId, posted.autoReversalId);
  }

  async function toDto(tx: Tx, c: AccessClaims, row: Row): Promise<ManualEntry> {
    const lines = row.lines as StoredLine[];
    const ids = [...new Set(lines.map((l) => l.accountId))];
    const chart = ids.length
      ? await tx
          .select({
            id: accounts.id,
            code: accounts.code,
            name: accounts.name,
            isSystem: accounts.isSystem,
          })
          .from(accounts)
          .where(inArray(accounts.id, ids))
      : [];
    const byId = new Map(chart.map((a) => [a.id, a]));
    const entryIds = [
      row.entryId,
      row.autoReversalEntryId,
      row.reversesEntryId,
      row.correctsEntryId,
    ].filter((x): x is string => !!x);
    const numbers = entryIds.length
      ? await tx
          .select({ id: journalEntries.id, no: journalEntries.entryNo })
          .from(journalEntries)
          .where(inArray(journalEntries.id, entryIds))
      : [];
    const ref = (id: string | null) => {
      if (!id) return null;
      const n = numbers.find((x) => x.id === id);
      return { id, ref: journalRef(n?.no ?? 0) };
    };
    const [loc] = row.locationId
      ? await tx
          .select({ name: locations.name })
          .from(locations)
          .where(eq(locations.id, row.locationId))
      : [];
    const open = row.status === 'draft' || row.status === 'pending';
    return {
      id: row.id,
      businessId: row.businessId,
      kind: row.kind as ManualEntry['kind'],
      form: row.form as ManualEntry['form'],
      status: row.status as ManualEntry['status'],
      entryDate: row.entryDate,
      description: row.description,
      note: row.note,
      locationId: row.locationId,
      locationName: loc?.name ?? null,
      autoReverseOn: row.autoReverseOn,
      lines: lines.map((l) => {
        const a = byId.get(l.accountId);
        return {
          ...l,
          code: a?.code ?? '?',
          name: a?.name ?? 'Unknown account',
          isSystem: a?.isSystem ?? false,
        };
      }),
      debitMinor: Number(row.debitMinor),
      creditMinor: Number(row.creditMinor),
      requestedByName: row.requestedByName,
      requestedAt: row.requestedAt.toISOString(),
      submittedAt: row.submittedAt?.toISOString() ?? null,
      decidedByName: row.decidedByName,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      rejectReason: row.rejectReason,
      entry: ref(row.entryId),
      autoReversal: ref(row.autoReversalEntryId),
      reverses: ref(row.reversesEntryId),
      cancels: row.cancels as ManualEntry['cancels'],
      corrects: ref(row.correctsEntryId),
      canDecide: row.status === 'pending' && c.perms.includes('finance:approve'),
      canEdit: open && c.perms.includes('finance:manage'),
      lockedThrough: await lockedThrough(tx, row.businessId),
    };
  }

  const totals = (lines: StoredLine[]) => ({
    debitMinor: manualTotal(lines),
    creditMinor: lines.reduce((s, l) => s + l.creditMinor, 0),
  });

  // ─── read ────────────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/manual-entries',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'Manual entries and reversals typed in HQ, newest first',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: manualEntryQuerySchema,
        response: { 200: manualEntryListSchema, ...errors },
      },
    },
    async (req): Promise<ManualEntryList> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        const rows = await tx
          .select()
          .from(manualEntryRequests)
          .where(
            and2(
              eq(manualEntryRequests.businessId, businessId),
              req.query.status ? eq(manualEntryRequests.status, req.query.status) : undefined,
            ),
          )
          .orderBy(desc(manualEntryRequests.requestedAt))
          .limit(200);
        const entries: ManualEntry[] = [];
        for (const r of rows) entries.push(await toDto(tx, req.user, r));
        return { businessId, entries };
      }),
  );

  app.get(
    '/manual-entries/:id',
    {
      preHandler: view,
      schema: {
        tags: ['finance'],
        summary: 'One manual entry or reversal',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: manualEntrySchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) =>
        toDto(tx, req.user, await load(tx, req.user, req.params.id)),
      ),
  );

  // ─── type, edit, submit, withdraw ──────────────────────────────────────────

  app.post(
    '/businesses/:businessId/manual-entries',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Type a manual entry: keep it as a draft, or post it',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        body: manualEntryInputSchema,
        response: { 201: manualEntrySchema, ...errors },
      },
    },
    async (req, reply) => {
      const dto = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const { businessId } = req.params;
        assertBusinessWide(c, businessId);
        const body = req.body;
        const locationId = await requireLocation(tx, businessId, body.locationId);
        const lines = await checkLines(tx, businessId, body.lines, body.submit);
        const name = await nameOf(tx, c.sub);
        const [row] = await tx
          .insert(manualEntryRequests)
          .values({
            orgId: c.org,
            businessId,
            locationId,
            kind: 'entry',
            status: 'draft',
            entryDate: body.entryDate,
            description: body.description,
            note: body.note ?? null,
            autoReverseOn: body.autoReverseOn ?? null,
            lines,
            ...totals(lines),
            requestedByUserId: c.sub,
            requestedByName: name,
          })
          .returning();
        let current = row!;
        if (body.submit) {
          const [next] = await tx
            .update(manualEntryRequests)
            .set(await submit(tx, c, current, name))
            .where(eq(manualEntryRequests.id, current.id))
            .returning();
          current = next!;
        }
        return toDto(tx, c, current);
      });
      return reply.code(201).send(dto);
    },
  );

  app.put(
    '/manual-entries/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Change a draft (and optionally submit it)',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: manualEntryInputSchema,
        response: { 200: manualEntrySchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const row = await load(tx, c, req.params.id, true);
        if (row.status !== 'draft' || row.kind !== 'entry')
          throw conflict('Only a draft can be changed', 'NOT_A_DRAFT');
        const body = req.body;
        const locationId = await requireLocation(tx, row.businessId, body.locationId);
        const lines = await checkLines(tx, row.businessId, body.lines, body.submit);
        const [edited] = await tx
          .update(manualEntryRequests)
          .set({
            locationId,
            entryDate: body.entryDate,
            description: body.description,
            note: body.note ?? null,
            autoReverseOn: body.autoReverseOn ?? null,
            lines,
            ...totals(lines),
            updatedAt: new Date(),
          })
          .where(eq(manualEntryRequests.id, row.id))
          .returning();
        let current = edited!;
        if (body.submit) {
          const [next] = await tx
            .update(manualEntryRequests)
            .set(await submit(tx, c, current, await nameOf(tx, c.sub)))
            .where(eq(manualEntryRequests.id, current.id))
            .returning();
          current = next!;
        }
        return toDto(tx, c, current);
      }),
  );

  app.post(
    '/manual-entries/:id/withdraw',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary: 'Withdraw a draft or a request waiting for approval',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: manualEntrySchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const row = await load(tx, c, req.params.id, true);
        if (row.status !== 'draft' && row.status !== 'pending')
          throw conflict('Only a draft or a waiting request can be withdrawn', 'NOT_OPEN');
        const [next] = await tx
          .update(manualEntryRequests)
          .set({
            status: 'withdrawn',
            decidedByUserId: c.sub,
            decidedByName: await nameOf(tx, c.sub),
            decidedAt: new Date(),
          })
          .where(eq(manualEntryRequests.id, row.id))
          .returning();
        return toDto(tx, c, next!);
      }),
  );

  // ─── requests left waiting by the old $500 rule ─────────────────────────────

  const decide = async (
    c: AccessClaims,
    id: string,
    decision: 'approve' | 'reject',
    reason?: string,
  ) =>
    withTenant(db, c.org, async (tx) => {
      const row = await load(tx, c, id, true);
      if (row.status !== 'pending')
        throw conflict('Only a request waiting for approval can be decided', 'NOT_PENDING');
      const name = await nameOf(tx, c.sub);
      const now = new Date();
      const set: Partial<Row> =
        decision === 'approve'
          ? await postRequest(tx, row).then((p) => ({
              status: 'posted',
              entryId: p.entryId,
              autoReversalEntryId: p.autoReversalId,
            }))
          : { status: 'rejected', rejectReason: reason ?? null };
      const [next] = await tx
        .update(manualEntryRequests)
        .set({ ...set, decidedByUserId: c.sub, decidedByName: name, decidedAt: now })
        .where(eq(manualEntryRequests.id, row.id))
        .returning();
      return toDto(tx, c, next!);
    });

  app.post(
    '/manual-entries/:id/approve',
    {
      preHandler: approve,
      schema: {
        tags: ['finance'],
        summary: 'Approve and post a request that is still waiting',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: { 200: manualEntrySchema, ...errors },
      },
    },
    async (req) => decide(req.user, req.params.id, 'approve'),
  );

  app.post(
    '/manual-entries/:id/reject',
    {
      preHandler: approve,
      schema: {
        tags: ['finance'],
        summary: 'Reject a request that is still waiting, with a reason',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: rejectManualEntrySchema,
        response: { 200: manualEntrySchema, ...errors },
      },
    },
    async (req) => decide(req.user, req.params.id, 'reject', req.body.reason),
  );

  // ─── change or delete a posted entry ─────────────────────────────────────────

  /** The entry somebody may change or delete: typed by hand, posted, and not cancelled yet. */
  async function loadToCancel(tx: Tx, c: AccessClaims, entryId: string) {
    const original = await ledger.loadEntry(tx, entryId);
    assertBusinessWide(c, original.businessId);
    if (!c.perms.includes('finance:view'))
      throw forbidden('Missing permission finance:view', 'MISSING_PERMISSION');
    const [request] =
      original.sourceType === 'manual' && !original.reversesEntryId
        ? await tx
            .select()
            .from(manualEntryRequests)
            .where(
              and(
                eq(manualEntryRequests.entryId, original.id),
                eq(manualEntryRequests.kind, 'entry'),
              ),
            )
            // Two people at once: the second waits, then finds it cancelled.
            .for('update')
        : [];
    if (!request)
      throw conflict(
        'Only entries typed by hand are changed or deleted here: Tably corrects its own postings through their source',
        'NOT_MANUAL',
      );
    await assertNoAssetOn(tx, original.businessId, original.id);
    const [reversal] = await tx
      .select({ status: manualEntryRequests.status })
      .from(manualEntryRequests)
      .where(
        and(
          eq(manualEntryRequests.reversesEntryId, original.id),
          inArray(manualEntryRequests.status, ['pending', 'posted']),
        ),
      );
    if (reversal?.status === 'pending')
      throw conflict(
        'A reversal of this entry is waiting for approval: approve, reject or withdraw it first',
        'REVERSAL_WAITING',
      );
    if (reversal)
      throw conflict('This entry was already changed, deleted or reversed', 'ALREADY_CANCELLED');
    const [no] = await tx
      .select({ no: journalEntries.entryNo })
      .from(journalEntries)
      .where(eq(journalEntries.id, original.id));
    return { original, request, ref: journalRef(no?.no ?? 0) };
  }

  /**
   * Takes a posted entry out of the books: its opposite on `asked` (default its own day), and the opposite of its
   * automatic reversal on that one's day, or on `asked` when that is later, so that nothing is left over in between.
   */
  async function cancelEntry(
    tx: Tx,
    c: AccessClaims,
    { original, request, ref }: Awaited<ReturnType<typeof loadToCancel>>,
    how: CancelKind,
    reason: string,
    asked: string | undefined,
    name: string,
  ) {
    const entryDate = asked ?? original.entryDate;
    if (entryDate < original.entryDate)
      throw new AppError(
        400,
        'BAD_DATE',
        `The opposite entry cannot be dated before the entry (${original.entryDate})`,
      );
    const what = how === 'change' ? 'Change' : 'Deletion';
    const description = `${what} of ${ref}: ${reason}`;
    const lines: StoredLine[] = original.lines.map((l) => ({
      accountId: l.accountId,
      debitMinor: l.creditMinor,
      creditMinor: l.debitMinor,
      memo: l.memo,
    }));
    const [row] = await tx
      .insert(manualEntryRequests)
      .values({
        orgId: c.org,
        businessId: original.businessId,
        locationId: original.locationId,
        kind: 'reversal',
        cancels: how,
        status: 'draft',
        entryDate,
        description,
        note: reason,
        lines,
        ...totals(lines),
        reversesEntryId: original.id,
        requestedByUserId: c.sub,
        requestedByName: name,
      })
      .returning();
    const source = { sourceType: 'manual', sourceId: row!.id };
    try {
      const opposite = await ledger.postInTx(tx, {
        ...reversalOf(original, entryDate, description),
        ...source,
      });
      let autoOppositeId: string | null = null;
      if (request.autoReversalEntryId) {
        const auto = await ledger.loadEntry(tx, request.autoReversalEntryId);
        const day = auto.entryDate > entryDate ? auto.entryDate : entryDate;
        const posted = await ledger.postInTx(tx, {
          ...reversalOf(auto, day, `${what} of ${ref} (its automatic reversal): ${reason}`),
          ...source,
        });
        autoOppositeId = posted.id;
      }
      await tx
        .update(manualEntryRequests)
        .set(closed(c, name, opposite.id, autoOppositeId))
        .where(eq(manualEntryRequests.id, row!.id));
      return { entryId: original.id, oppositeId: opposite.id, autoOppositeId };
    } catch (error) {
      if (error instanceof LedgerError)
        throw new AppError(409, error.code, `The opposite cannot post: ${error.message}`);
      throw error;
    }
  }

  /** The corrected entry of a change: a manual entry like any other, that says what it was posted in place of. */
  async function postCorrected(
    tx: Tx,
    c: AccessClaims,
    businessId: string,
    correctsEntryId: string,
    entry: ChangeEntry['entry'],
    name: string,
  ) {
    const locationId = await requireLocation(tx, businessId, entry.locationId);
    const lines = await checkLines(tx, businessId, entry.lines, true);
    const [row] = await tx
      .insert(manualEntryRequests)
      .values({
        orgId: c.org,
        businessId,
        locationId,
        kind: 'entry',
        correctsEntryId,
        status: 'draft',
        entryDate: entry.entryDate,
        description: entry.description,
        note: entry.note ?? null,
        autoReverseOn: entry.autoReverseOn ?? null,
        lines,
        ...totals(lines),
        requestedByUserId: c.sub,
        requestedByName: name,
      })
      .returning();
    const posted = await postRequest(tx, row!);
    await tx
      .update(manualEntryRequests)
      .set(closed(c, name, posted.entryId, posted.autoReversalId))
      .where(eq(manualEntryRequests.id, row!.id));
    return posted.entryId;
  }

  app.post(
    '/journal-entries/:entryId/change',
    {
      preHandler: edit,
      schema: {
        tags: ['finance'],
        summary:
          'Change a posted manual entry: posts its opposite and a corrected entry, together (once)',
        security: bearer,
        params: z.object({ entryId: uuidSchema }),
        body: changeEntrySchema,
        response: { 201: cancelledEntrySchema, ...errors },
      },
    },
    async (req, reply) => {
      const done = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const { reason, reverseOn, entry } = req.body;
        const old = await loadToCancel(tx, c, req.params.entryId);
        const name = await nameOf(tx, c.sub);
        const cancelled = await cancelEntry(tx, c, old, 'change', reason, reverseOn, name);
        const correctedId = await postCorrected(
          tx,
          c,
          old.original.businessId,
          old.original.id,
          entry,
          name,
        );
        return { ...cancelled, correctedId };
      });
      return reply.code(201).send(done);
    },
  );

  app.post(
    '/journal-entries/:entryId/delete',
    {
      preHandler: remove,
      schema: {
        tags: ['finance'],
        summary: 'Delete a posted manual entry: posts its opposite (once); nothing is removed',
        security: bearer,
        params: z.object({ entryId: uuidSchema }),
        body: deleteEntrySchema,
        response: { 201: cancelledEntrySchema, ...errors },
      },
    },
    async (req, reply) => {
      const done = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const { reason, entryDate } = req.body;
        const old = await loadToCancel(tx, c, req.params.entryId);
        const name = await nameOf(tx, c.sub);
        return {
          ...(await cancelEntry(tx, c, old, 'delete', reason, entryDate, name)),
          correctedId: null,
        };
      });
      return reply.code(201).send(done);
    },
  );
};
