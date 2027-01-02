import {
  errorResponseSchema,
  invoiceListSchema,
  invoiceOptionsSchema,
  invoiceSchema,
  invoiceSettingsInputSchema,
  invoiceSettingsSchema,
  invoicesQuerySchema,
  issueInvoiceSchema,
  newCreditNoteSchema,
  newInvoiceSchema,
  sendInvoiceSchema,
  uninvoicedBillsSchema,
  updateInvoiceSchema,
  uuidSchema,
  withdrawInvoiceSchema,
  type Invoice,
} from '@tably/domain';
import { schema } from '@tably/db/pg';
import { invoicePdf } from '@tably/report-files';
import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertBusinessExists, assertBusinessWide, conflict } from '../authz';
import { customerIn, keptId } from '../customers/accounts';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, notFound } from '../errors';
import { uninvoicedBills } from '../invoices/bills';
import { noteOf, sendInvoice } from '../invoices/send';
import { loadSettings, saveSettings } from '../invoices/settings';
import { loadInvoice, loadInvoiceOptions, loadInvoices } from '../invoices/view';
import {
  createDraft,
  discardDraft,
  giveCredit,
  issueInvoice,
  updateDraft,
  withdrawInvoice,
} from '../invoices/write';
import type { LedgerService } from '../ledger/ledger-service';
import type { Mailer } from '../mail';
import { placesOf } from './reports';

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
const tags = ['invoices'];

/**
 * Invoices (HQ > Customers > Invoices). `invoices:view` reads and `invoices:manage` makes them, both for the member's own
 * venues; `invoices:credit` (owners) gives back. How to pay and the numbers are the business's: `business:manage`.
 */
export const invoiceRoutes: FastifyPluginAsyncZod<{
  db: Db;
  ledger: LedgerService;
  mailer: Mailer;
}> = async (app, { db, ledger, mailer }) => {
  const view = app.requirePermission('invoices:view');
  const manage = app.requirePermission('invoices:manage');
  const credit = app.requirePermission('invoices:credit');
  const settle = app.requirePermission('business:manage');

  const read = (req: FastifyRequest, id: string) =>
    withTenant(db, req.user.org, (tx) => loadInvoice(tx, req.user, id, mailer.delivers));
  /** The invoice as it stands after a change: read once that is saved, so nobody waits for a number meanwhile. */
  const change = async (req: FastifyRequest, id: string, work: (tx: Tx) => Promise<unknown>) => {
    await withTenant(db, req.user.org, work);
    return read(req, id);
  };

  const asPdf = (reply: FastifyReply, name: string, file: Uint8Array) =>
    reply
      .type('application/pdf')
      .header('content-disposition', `attachment; filename="${name}.pdf"`)
      .send(Buffer.from(file));

  app.get(
    '/businesses/:businessId/invoices',
    {
      preHandler: view,
      schema: {
        tags,
        summary:
          'Invoices issued on these days, and every draft; the tiles are of all of them, whatever the days',
        security: bearer,
        params: businessParam,
        querystring: invoicesQuerySchema,
        response: { 200: invoiceListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        if (req.query.from > req.query.to)
          throw new AppError(400, 'BAD_RANGE', 'The range ends before it starts');
        const places = await placesOf(tx, req.user, businessId, undefined);
        return loadInvoices(tx, businessId, places, req.query);
      }),
  );

  app.get(
    '/businesses/:businessId/invoice-options',
    {
      preHandler: manage,
      schema: {
        tags,
        summary:
          'What the form of an invoice needs: customers with an account, venues, accounts, rates',
        security: bearer,
        params: businessParam,
        response: { 200: invoiceOptionsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const places = await placesOf(tx, req.user, businessId, undefined);
        return loadInvoiceOptions(tx, businessId, places);
      }),
  );

  app.get(
    '/customers/:id/uninvoiced-bills',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: "Closed bills on a customer's account that no invoice lists yet",
        security: bearer,
        params: idParam,
        response: { 200: uninvoicedBillsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const id = await keptId(tx, req.params.id);
        const [row] = await tx
          .select({ businessId: schema.customers.businessId })
          .from(schema.customers)
          .where(eq(schema.customers.id, id));
        if (!row) throw notFound('Customer not found');
        await placesOf(tx, req.user, row.businessId, undefined);
        await customerIn(tx, row.businessId, id);
        return uninvoicedBills(tx, row.businessId, id);
      }),
  );

  app.post(
    '/businesses/:businessId/invoices',
    {
      preHandler: manage,
      schema: {
        tags,
        summary:
          'Save a draft: typed lines for work outside the till, or bills already on the account. Nothing is posted',
        security: bearer,
        params: businessParam,
        body: newInvoiceSchema,
        response: { 200: invoiceSchema, 201: invoiceSchema, ...errors },
      },
    },
    async (req, reply) => {
      let isNew = false;
      const out = await change(req, req.body.id, async (tx) => {
        const { businessId } = req.params;
        await placesOf(tx, req.user, businessId, undefined);
        ({ isNew } = await createDraft(tx, req.user, businessId, req.body));
      });
      return reply.code(isNew ? 201 : 200).send(out);
    },
  );

  app.get(
    '/invoices/:id',
    {
      preHandler: view,
      schema: {
        tags,
        summary:
          'One invoice: what it says, its credit notes, what was paid of it and where it went',
        security: bearer,
        params: idParam,
        response: { 200: invoiceSchema, ...errors },
      },
    },
    async (req) => read(req, req.params.id),
  );

  app.put(
    '/invoices/:id',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Change a draft, as a whole; an issued invoice never changes',
        security: bearer,
        params: idParam,
        body: updateInvoiceSchema,
        response: { 200: invoiceSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, (tx) => updateDraft(tx, req.user, req.params.id, req.body)),
  );

  app.post(
    '/invoices/:id/discard',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Throw a draft away',
        security: bearer,
        params: idParam,
        response: { 200: invoiceSchema, ...errors },
      },
    },
    async (req) => change(req, req.params.id, (tx) => discardDraft(tx, req.user, req.params.id)),
  );

  app.post(
    '/invoices/:id/issue',
    {
      preHandler: manage,
      schema: {
        tags,
        summary:
          'Issue a draft: it gets the next number, and a typed one posts its sale once. One for bills posts nothing',
        security: bearer,
        params: idParam,
        body: issueInvoiceSchema,
        response: { 200: invoiceSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, (tx) =>
        issueInvoice(tx, ledger, req.user, req.params.id, req.body),
      ),
  );

  app.post(
    '/invoices/:id/withdraw',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Take back an invoice for bills, with a reason: its bills can go on another one',
        security: bearer,
        params: idParam,
        body: withdrawInvoiceSchema,
        response: { 200: invoiceSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, (tx) =>
        withdrawInvoice(tx, req.user, req.params.id, req.body.reason),
      ),
  );

  app.post(
    '/invoices/:id/credit-notes',
    {
      preHandler: credit,
      schema: {
        tags,
        summary: 'Give back all or part of a typed invoice, never more than it (owners)',
        security: bearer,
        params: idParam,
        body: newCreditNoteSchema,
        response: { 200: invoiceSchema, 201: invoiceSchema, ...errors },
      },
    },
    async (req, reply) => {
      let isNew = false;
      const out = await change(req, req.params.id, async (tx) => {
        ({ isNew } = await giveCredit(tx, ledger, req.user, req.params.id, req.body));
      });
      return reply.code(isNew ? 201 : 200).send(out);
    },
  );

  app.post(
    '/invoices/:id/send',
    {
      preHandler: manage,
      schema: {
        tags,
        summary:
          'E-mail an issued invoice, or a credit note of it, as a PDF; the same form sends once',
        security: bearer,
        params: idParam,
        body: sendInvoiceSchema,
        response: { 200: invoiceSchema, ...errors, 502: errorResponseSchema },
      },
    },
    async (req): Promise<Invoice> => {
      const invoice = await read(req, req.params.id);
      await sendInvoice(db, mailer, req.user, invoice, req.body);
      return read(req, req.params.id);
    },
  );

  app.get(
    '/invoices/:id/pdf',
    {
      preHandler: view,
      schema: {
        tags,
        summary: 'An issued invoice as a PDF, made from what was kept when it was issued',
        security: bearer,
        params: idParam,
      },
    },
    async (req, reply) => {
      const invoice = await read(req, req.params.id);
      if (!invoice.number) throw conflict('A draft has no paper: issue it first', 'NOT_ISSUED');
      return asPdf(reply, invoice.number, await invoicePdf(invoice));
    },
  );

  app.get(
    '/credit-notes/:id/pdf',
    {
      preHandler: view,
      schema: {
        tags,
        summary: 'A credit note as a PDF',
        security: bearer,
        params: idParam,
      },
    },
    async (req, reply) => {
      const { id } = req.params;
      const invoice = await withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx
          .select({ invoiceId: schema.creditNotes.invoiceId })
          .from(schema.creditNotes)
          .where(eq(schema.creditNotes.id, id));
        if (!row) throw notFound('Credit note not found');
        return loadInvoice(tx, req.user, row.invoiceId, mailer.delivers);
      });
      const creditNote = noteOf(invoice, id)!;
      return asPdf(reply, creditNote.number, await invoicePdf(invoice, { creditNote }));
    },
  );

  app.get(
    '/businesses/:businessId/invoice-settings',
    {
      preHandler: settle,
      schema: {
        tags,
        summary: 'How to pay, terms, the account and the numbers of invoices, and who changed them',
        security: bearer,
        params: businessParam,
        response: { 200: invoiceSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        assertBusinessWide(req.user, req.params.businessId);
        await assertBusinessExists(tx, req.params.businessId);
        return loadSettings(tx, req.params.businessId);
      }),
  );

  app.put(
    '/businesses/:businessId/invoice-settings',
    {
      preHandler: settle,
      schema: {
        tags,
        summary: 'Change them; the first number only until the first invoice is issued',
        security: bearer,
        params: businessParam,
        body: invoiceSettingsInputSchema,
        response: { 200: invoiceSettingsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        assertBusinessWide(req.user, businessId);
        await assertBusinessExists(tx, businessId);
        await saveSettings(tx, req.user, businessId, req.body);
        return loadSettings(tx, businessId);
      }),
  );
};
