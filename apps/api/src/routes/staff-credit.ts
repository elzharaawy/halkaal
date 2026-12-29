import {
  creditAccountInputSchema,
  creditHoldInputSchema,
  creditPayoutInputSchema,
  creditTransferInputSchema,
  errorResponseSchema,
  rejectTransferSchema,
  staffAccountInputSchema,
  staffAccountSchema,
  staffCreditSchema,
  staffCreditSettingsSchema,
  staffPaymentInputSchema,
  transferAnswerSchema,
  undoInputSchema,
  uuidSchema,
  writeOffAnswerSchema,
  writeOffInputSchema,
  type StaffAccount,
} from '@tably/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessExists, assertBusinessWide } from '../authz';
import { businessDay, idsOf, loadAccounts } from '../customers/accounts';
import {
  accountOf,
  accountView,
  paymentPlaces,
  payOut,
  reach,
  setHold,
  takePayment,
  type Desk,
} from '../customers/desk';
import {
  accountPeople,
  changeTerms,
  loadStaffCredit,
  openStaffAccount,
  repayFromWages,
  saveStaffSettings,
  staffChanges,
  staffRow,
  wageDeductions,
  writeHold,
} from '../customers/staff-accounts';
import {
  agreeTransfer,
  askTransfer,
  holdTransfer,
  rejectTransfer,
  transfersOf,
  undoTransfer,
  withdrawTransfer,
} from '../customers/transfers';
import { giveUp, mayAgreeAlone, waitingFor } from '../customers/write-offs';
import { withTenant, type Db } from '../db';
import { namedAccount } from '../finance/payables';
import type { LedgerService } from '../ledger/ledger-service';
import { relaysBehind } from '../relay/behind';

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

const desk = (c: AccessClaims): Desk => ({ c, staff: true });

/**
 * Staff credit, and debts moved between two people (docs/phase-9-plan.md §9). Staff accounts are for the whole business:
 * `staff_credit:manage`, never one's own. A transfer is asked for by one person and agreed to by another (`credit:transfer`).
 */
export const staffCreditRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const manage = app.requirePermission('staff_credit:manage');
  const move = app.requirePermission('credit:transfer');

  app.get(
    '/businesses/:businessId/staff-credit',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Staff accounts: what each owes, their limits, and what the books say on 1060',
        security: bearer,
        params: businessParam,
        response: { 200: staffCreditSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        return loadStaffCredit(tx, req.user, businessId);
      }),
  );

  app.put(
    '/businesses/:businessId/staff-credit/settings',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Turn staff credit on or off, and what a new account starts with',
        security: bearer,
        params: businessParam,
        body: staffCreditSettingsSchema,
        response: { 200: staffCreditSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        return saveStaffSettings(tx, req.user, businessId, req.body);
      }),
  );

  app.post(
    '/businesses/:businessId/staff-credit/accounts',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Open an account for somebody who works here, never for oneself',
        security: bearer,
        params: businessParam,
        body: staffAccountInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        return openStaffAccount(tx, req.user, businessId, req.body);
      });
      return reply.code(201).send(out);
    },
  );

  app.get(
    '/staff-accounts/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'One staff account: bills, repayments, transfers, pay runs to repay it from',
        security: bearer,
        params: idParam,
        response: { 200: staffAccountSchema, ...errors },
      },
    },
    async (req): Promise<StaffAccount> =>
      withTenant(db, req.user.org, async (tx) => {
        const { customer: c, places } = await reach(tx, desk(req.user), req.params.id);
        const { businessId } = c;
        const today = await businessDay(tx, businessId);
        const accounts = await loadAccounts(tx, businessId, undefined, 'staff');
        const account = accounts.get(c.id)!;
        const people = await accountPeople(tx, businessId);
        const debtor = account.staff!.userId;
        const ids = await idsOf(tx, c.id);
        return {
          ...staffRow(account, people.of.get(c.id)!, req.user.sub, people.worksHere(account)),
          businessId,
          today,
          enabled: account.staff!.state !== 'off',
          owedOn: await namedAccount(tx, businessId, '1060'),
          account: await accountView(tx, c, account, today),
          transfers: await transfersOf(tx, req.user, businessId, ids),
          others: [...people.of].flatMap(([id, person]) => {
            const a = accounts.get(id);
            return !a || id === c.id || a.staff!.state !== 'open'
              ? []
              : [{ id, name: person.name, owedMinor: a.owedMinor, limitMinor: a.limitMinor }];
          }),
          writeOff: {
            waiting: await waitingFor(tx, req.user, businessId, ids),
            alone: await mayAgreeAlone(tx, req.user, businessId, debtor),
          },
          wages: await wageDeductions(tx, c.id),
          changes: await staffChanges(tx, businessId, c.id),
          notInSync: (await relaysBehind(tx, businessId)).map((r) => r.name),
          locations: await paymentPlaces(tx, places),
        };
      }),
  );

  app.put(
    '/staff-accounts/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Change the limit and terms (bills already on it keep their due day)',
        security: bearer,
        params: idParam,
        body: creditAccountInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, (tx) =>
        changeTerms(tx, desk(req.user), req.params.id, req.body),
      ),
  );

  app.post(
    '/staff-accounts/:id/hold',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Put a staff account on hold with a reason, or take it off (`reason: null`)',
        security: bearer,
        params: idParam,
        body: creditHoldInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const held = await setHold(tx, desk(req.user), req.params.id, req.body.reason);
        await writeHold(tx, req.user, held, req.body.reason);
        return { id: held.customer.id };
      }),
  );

  app.post(
    '/staff-accounts/:id/payments',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary:
          'Record a repayment: by bank, card or cash, or from wages (what a posted pay run’s results took off their pay)',
        security: bearer,
        params: idParam,
        body: staffPaymentInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const b = req.body;
      const out = await withTenant(db, req.user.org, (tx) =>
        b.method === 'wages'
          ? repayFromWages(tx, ledger, desk(req.user), req.params.id, b)
          : takePayment(tx, ledger, desk(req.user), req.params.id, b),
      );
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/staff-accounts/:id/payouts',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary: 'Pay back what somebody on the staff has in credit, never more',
        security: bearer,
        params: idParam,
        body: creditPayoutInputSchema,
        response: { 201: created, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, (tx) =>
        payOut(tx, ledger, desk(req.user), req.params.id, req.body),
      );
      return reply.code(201).send(out);
    },
  );

  app.post(
    '/staff-accounts/:id/write-offs',
    {
      preHandler: manage,
      schema: {
        tags: ['staff'],
        summary:
          'Ask to give up what somebody on the staff owes, or part of it: posts nothing until somebody else agrees',
        security: bearer,
        params: idParam,
        body: writeOffInputSchema,
        response: { 201: writeOffAnswerSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const { customer, account } = await accountOf(tx, desk(req.user), req.params.id);
        return giveUp(tx, ledger, req.user, customer, account, req.body);
      });
      return reply.code(201).send(out);
    },
  );

  // ─── debts moved ───────────────────────────────────────────────────────────

  const askRoute = (
    url: '/customers/:id/credit/transfers' | '/staff-accounts/:id/transfers',
    staff: boolean,
  ) =>
    app.post(
      url,
      {
        preHandler: staff ? manage : app.requirePermission('customers:manage'),
        schema: {
          tags: [staff ? 'staff' : 'customers'],
          summary: staff
            ? 'Ask to move a debt to another member of staff: posts nothing until somebody else agrees'
            : 'Ask to move a debt to another customer: posts nothing until somebody else agrees',
          security: bearer,
          params: idParam,
          body: creditTransferInputSchema,
          response: { 201: transferAnswerSchema, ...errors },
        },
      },
      async (req, reply) => {
        const out = await withTenant(db, req.user.org, async (tx) => {
          const { customer } = await reach(tx, { c: req.user, staff }, req.params.id);
          return askTransfer(tx, req.user, customer, req.body);
        });
        return reply.code(201).send({ id: out.id, status: out.status });
      },
    );
  askRoute('/customers/:id/credit/transfers', false);
  askRoute('/staff-accounts/:id/transfers', true);

  /** Held, and of a business the caller looks after as a whole. */
  const decide = <T>(
    req: FastifyRequest,
    id: string,
    what: (
      tx: Parameters<Parameters<typeof withTenant>[2]>[0],
      held: Awaited<ReturnType<typeof holdTransfer>>,
    ) => Promise<T>,
  ) =>
    withTenant(db, req.user.org, async (tx) => {
      const held = await holdTransfer(tx, id);
      assertBusinessWide(req.user, held.transfer.businessId);
      return what(tx, held);
    });

  app.post(
    '/credit-transfers/:id/approve',
    {
      preHandler: move,
      schema: {
        tags: ['customers'],
        summary:
          'Agree to move a debt somebody else asked to move, as nobody of the two: both lines on the same account, so the total stays',
        security: bearer,
        params: idParam,
        response: { 200: transferAnswerSchema, ...errors },
      },
    },
    async (req) =>
      decide(req, req.params.id, async (tx, held) => {
        await agreeTransfer(tx, ledger, req.user, held);
        return { id: held.transfer.id, status: 'approved' as const };
      }),
  );

  app.post(
    '/credit-transfers/:id/reject',
    {
      preHandler: move,
      schema: {
        tags: ['customers'],
        summary: 'Turn down moving a debt, with a reason: nothing posts',
        security: bearer,
        params: idParam,
        body: rejectTransferSchema,
        response: { 200: transferAnswerSchema, ...errors },
      },
    },
    async (req) =>
      decide(req, req.params.id, async (tx, held) => {
        await rejectTransfer(tx, req.user, held, req.body.reason);
        return { id: held.transfer.id, status: 'rejected' as const };
      }),
  );

  app.post(
    '/credit-transfers/:id/withdraw',
    {
      // Whoever asked, whatever they may do by now.
      preHandler: app.requireUser,
      schema: {
        tags: ['customers'],
        summary: 'Take back a transfer I asked for: nothing posts',
        security: bearer,
        params: idParam,
        response: { 200: transferAnswerSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const held = await holdTransfer(tx, req.params.id);
        await withdrawTransfer(tx, req.user, held);
        return { id: held.transfer.id, status: 'withdrawn' as const };
      }),
  );

  app.post(
    '/credit-transfers/:id/undo',
    {
      preHandler: move,
      schema: {
        tags: ['customers'],
        summary:
          'Move a debt back that was moved by mistake, with the opposite entry, unless it was paid since',
        security: bearer,
        params: idParam,
        body: undoInputSchema,
        response: { 200: created, ...errors },
      },
    },
    async (req) =>
      decide(req, req.params.id, async (tx, held) => {
        await undoTransfer(tx, ledger, req.user, held, req.body.reason);
        return { id: held.transfer.id };
      }),
  );
};
