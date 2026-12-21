import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  journalRef,
  manualEntryInputSchema,
  manualEntryListSchema,
  manualEntryQuerySchema,
  manualEntrySchema,
  needsSecondApprover,
  rejectManualEntrySchema,
  reverseEntrySchema,
  uuidSchema,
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
  type PostedJournalEntry,
} from '@tably/ledger';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertBusinessWide, conflict, isUniqueViolation } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';

const { accounts, journalEntries, journalLines, locations, manualEntryRequests, users } = schema;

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
 * Manual journal entries and reversals (phase 5 slice 5). Typing, editing, submitting and withdrawing need
 * `finance:manage`; above $500 someone else with `finance:approve` approves or rejects (decision 11). Every step
 * stays on the request (who typed it, who decided, when), and the entry it posts points back at it (source
 * `manual`). All business-wide.
 */
export const manualEntryRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('finance:view');
  const manage = app.requirePermission('finance:manage');
  const approve = app.requirePermission('finance:approve');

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

  /** Posts an approved (or small) request in the caller's transaction; returns the entry ids. */
  async function postRequest(tx: Tx, row: Row) {
    const chart = await ledger.loadChart(tx, row.businessId);
    const lines = row.lines as StoredLine[];
    try {
      if (row.kind === 'reversal') {
        const original = await loadEntry(tx, row.reversesEntryId!);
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

  async function loadEntry(tx: Tx, id: string): Promise<PostedJournalEntry> {
    const [e] = await tx.select().from(journalEntries).where(eq(journalEntries.id, id));
    if (!e) throw notFound('Journal entry not found');
    const lines = await tx
      .select()
      .from(journalLines)
      .where(eq(journalLines.entryId, id))
      .orderBy(asc(journalLines.lineNo));
    return {
      id: e.id,
      orgId: e.orgId,
      businessId: e.businessId,
      locationId: e.locationId,
      entryDate: e.entryDate,
      description: e.description,
      currency: e.currency as PostedJournalEntry['currency'],
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      reversesEntryId: e.reversesEntryId,
      postedAt: e.postedAt.toISOString(),
      totalMinor: lines.reduce((s, l) => s + l.debitMinor, 0),
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        accountId: l.accountId,
        debitMinor: l.debitMinor,
        creditMinor: l.creditMinor,
        memo: l.memo,
      })),
    };
  }

  /** Submit: post now up to the limit, else wait for a second approver. */
  async function submit(tx: Tx, c: AccessClaims, row: Row, name: string): Promise<Partial<Row>> {
    const now = new Date();
    if (needsSecondApprover(Number(row.debitMinor))) return { status: 'pending', submittedAt: now };
    const posted = await postRequest(tx, row);
    return {
      status: 'posted',
      submittedAt: now,
      decidedByUserId: c.sub,
      decidedByName: name,
      decidedAt: now,
      entryId: posted.entryId,
      autoReversalEntryId: posted.autoReversalId,
    };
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
    const entryIds = [row.entryId, row.autoReversalEntryId, row.reversesEntryId].filter(
      (x): x is string => !!x,
    );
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
      needsApproval: needsSecondApprover(Number(row.debitMinor)),
      requestedByName: row.requestedByName,
      requestedAt: row.requestedAt.toISOString(),
      submittedAt: row.submittedAt?.toISOString() ?? null,
      decidedByName: row.decidedByName,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      rejectReason: row.rejectReason,
      entry: ref(row.entryId),
      autoReversal: ref(row.autoReversalEntryId),
      reverses: ref(row.reversesEntryId),
      canDecide:
        row.status === 'pending' &&
        c.perms.includes('finance:approve') &&
        c.sub !== row.requestedByUserId,
      canEdit: open && c.perms.includes('finance:manage'),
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
        summary:
          'Type a manual entry: keep it as a draft, post it, or send it for approval above $500',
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

  // ─── second approver ───────────────────────────────────────────────────────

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
      if (row.requestedByUserId === c.sub)
        throw forbidden(
          'Someone other than the person who typed it must approve it',
          'SAME_PERSON',
        );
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
        summary: 'Approve and post a request over $500 (not the person who typed it)',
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
        summary: 'Reject a request over $500, with a reason',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: rejectManualEntrySchema,
        response: { 200: manualEntrySchema, ...errors },
      },
    },
    async (req) => decide(req.user, req.params.id, 'reject', req.body.reason),
  );

  // ─── reverse ─────────────────────────────────────────────────────────────────

  app.post(
    '/journal-entries/:entryId/reverse',
    {
      preHandler: manage,
      schema: {
        tags: ['finance'],
        summary:
          'Reverse a manual entry: posts the opposite entry, or asks for approval above $500',
        security: bearer,
        params: z.object({ entryId: uuidSchema }),
        body: reverseEntrySchema,
        response: { 201: manualEntrySchema, ...errors },
      },
    },
    async (req, reply) => {
      const dto = await withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const original = await loadEntry(tx, req.params.entryId);
        assertBusinessWide(c, original.businessId);
        if (original.sourceType !== 'manual' || original.reversesEntryId)
          throw conflict(
            'Only manual entries are reversed here: Tably corrects its own postings through their source',
            'NOT_MANUAL',
          );
        if (req.body.entryDate < original.entryDate)
          throw new AppError(400, 'BAD_DATE', 'A reversal cannot be dated before the entry');
        const [taken] = await tx
          .select({ id: journalEntries.id })
          .from(journalEntries)
          .where(eq(journalEntries.reversesEntryId, original.id))
          .limit(1);
        if (taken) throw conflict('This entry is already reversed', 'ALREADY_REVERSED');
        const [no] = await tx
          .select({ no: journalEntries.entryNo })
          .from(journalEntries)
          .where(eq(journalEntries.id, original.id));
        const lines: StoredLine[] = original.lines.map((l) => ({
          accountId: l.accountId,
          debitMinor: l.creditMinor,
          creditMinor: l.debitMinor,
          memo: l.memo,
        }));
        const name = await nameOf(tx, c.sub);
        let row: Row;
        try {
          [row] = (await tx
            .insert(manualEntryRequests)
            .values({
              orgId: c.org,
              businessId: original.businessId,
              locationId: original.locationId,
              kind: 'reversal',
              status: 'draft',
              entryDate: req.body.entryDate,
              description: `Reversal of ${journalRef(no?.no ?? 0)}: ${req.body.reason}`,
              note: req.body.reason,
              lines,
              ...totals(lines),
              reversesEntryId: original.id,
              requestedByUserId: c.sub,
              requestedByName: name,
            })
            .returning()) as [Row];
        } catch (error) {
          // The partial unique index: a reversal of this entry is already waiting.
          if (isUniqueViolation(error))
            throw conflict(
              'A reversal of this entry is already waiting for approval',
              'ALREADY_REVERSED',
            );
          throw error;
        }
        const [next] = await tx
          .update(manualEntryRequests)
          .set(await submit(tx, c, row, name))
          .where(eq(manualEntryRequests.id, row.id))
          .returning();
        return toDto(tx, c, next!);
      });
      return reply.code(201).send(dto);
    },
  );
};
