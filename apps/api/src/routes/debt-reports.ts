import { schema } from '@tably/db/pg';
import {
  customerLedgerQuerySchema,
  customerLedgerSchema,
  customerStatementSchema,
  errorResponseSchema,
  staffCreditReportSchema,
  supplierAgingQuerySchema,
  supplierAgingSchema,
  supplierPaymentsQuerySchema,
  supplierPaymentsReportSchema,
  transferRegisterSchema,
  uuidSchema,
  writeOffRegisterSchema,
} from '@tably/domain';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide } from '../authz';
import { loadTransferRegister } from '../customers/transfers';
import { loadWriteOffRegister } from '../customers/write-offs';
import { withTenant, type Db } from '../db';
import { forbidden, notFound } from '../errors';
import {
  loadCustomerLedger,
  loadStaffCreditReport,
  loadStatement,
  loadSupplierAging,
  loadSupplierPayments,
} from '../finance/debts';
import { assertRange, placesOf, scopeOf } from './reports';

const { customers } = schema;
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });

/** What customers owe the business and what it owes its suppliers, on any day (docs/phase-9-plan.md §4). */
export const debtReportRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const customersOwe = app.requirePermission('reports:customer_ledger');
  const suppliersOwed = app.requirePermission('reports:supplier_aging');

  app.get(
    '/businesses/:businessId/customer-ledger',
    {
      preHandler: customersOwe,
      schema: {
        tags: ['reports'],
        summary:
          'Opening balance, charges, payments and closing balance of every customer, compared with account 1050',
        security: bearer,
        params: businessParam,
        querystring: customerLedgerQuerySchema,
        response: { 200: customerLedgerSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to } = req.query;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        assertRange(from, to);
        return loadCustomerLedger(tx, businessId, from, to);
      }),
  );

  app.get(
    '/customers/:id/statement',
    {
      preHandler: customersOwe,
      schema: {
        tags: ['reports'],
        summary: 'One customer’s account between two days, every movement with its balance',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        querystring: customerLedgerQuerySchema,
        response: { 200: customerStatementSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to } = req.query;
        const [c] = await tx
          .select()
          .from(customers)
          .where(
            and(
              eq(customers.id, req.params.id),
              isNull(customers.erasedAt),
              isNull(customers.membershipId),
            ),
          );
        if (!c) throw notFound('Customer not found');
        assertBusinessWide(req.user, c.businessId);
        assertRange(from, to);
        return loadStatement(tx, c, from, to);
      }),
  );

  app.get(
    '/businesses/:businessId/write-offs',
    {
      preHandler: app.requirePermission('reports:write_offs'),
      schema: {
        tags: ['reports'],
        summary:
          'Debts given up: who asked, who agreed, undone ones on their own day, and what waits; compared with account 6600',
        security: bearer,
        params: businessParam,
        querystring: customerLedgerQuerySchema,
        response: { 200: writeOffRegisterSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to } = req.query;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        assertRange(from, to);
        return loadWriteOffRegister(tx, req.user, businessId, from, to);
      }),
  );

  app.get(
    '/businesses/:businessId/staff-credit-report',
    {
      preHandler: app.requirePermission('reports:staff_credit'),
      schema: {
        tags: ['reports'],
        summary:
          'What each member of staff owed, had put on their account, paid back (from wages apart), moved and owes, compared with account 1060',
        security: bearer,
        params: businessParam,
        querystring: customerLedgerQuerySchema,
        response: { 200: staffCreditReportSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to } = req.query;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        assertRange(from, to);
        return loadStaffCreditReport(tx, businessId, from, to);
      }),
  );

  app.get(
    '/businesses/:businessId/credit-transfers',
    {
      // Whoever may agree to one sees them all, also without the report.
      preHandler: async (req) => {
        await app.requireUser(req);
        const { perms } = req.user;
        if (!perms.includes('reports:credit_transfers') && !perms.includes('credit:transfer'))
          throw forbidden('Missing permission reports:credit_transfers', 'MISSING_PERMISSION');
      },
      schema: {
        tags: ['reports'],
        summary:
          'Debts moved between two customers or two staff: who asked, who agreed, undone ones on their own day, and what waits; the total owed stays',
        security: bearer,
        params: businessParam,
        querystring: customerLedgerQuerySchema,
        response: { 200: transferRegisterSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to } = req.query;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        assertRange(from, to);
        return loadTransferRegister(tx, req.user, businessId, from, to);
      }),
  );

  app.get(
    '/businesses/:businessId/supplier-aging',
    {
      preHandler: suppliersOwed,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary:
          'Supplier bills unpaid on a day, by how late they were, compared with account 2300',
        security: bearer,
        params: businessParam,
        querystring: supplierAgingQuerySchema,
        response: { 200: supplierAgingSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { asOf, locationId } = req.query;
        const c = req.user;
        const places = await placesOf(tx, c, businessId, locationId);
        const withBooks = !locationId && c.lid === null && c.perms.includes('finance:view');
        return loadSupplierAging(tx, businessId, places, asOf, withBooks);
      }),
  );

  app.get(
    '/businesses/:businessId/supplier-payments',
    {
      preHandler: suppliersOwed,
      config: { feature: 'inventory' },
      schema: {
        tags: ['purchasing'],
        summary: 'Payments to suppliers over a range of days, and credit notes apart',
        security: bearer,
        params: businessParam,
        querystring: supplierPaymentsQuerySchema,
        response: { 200: supplierPaymentsReportSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const places = await scopeOf(tx, req.user, req.params.businessId, req.query);
        return loadSupplierPayments(tx, req.params.businessId, places, req.query);
      }),
  );
};
