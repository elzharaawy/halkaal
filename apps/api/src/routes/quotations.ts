import {
  errorResponseSchema,
  lastSent,
  mailQuotationSchema,
  newQuotationSchema,
  quotationListSchema,
  quotationOptionsSchema,
  quotationSchema,
  quotationsQuerySchema,
  recordAnswerSchema,
  sendQuotationSchema,
  updateQuotationSchema,
  uuidSchema,
  withdrawQuotationSchema,
} from '@tably/domain';
import { quotationPdf } from '@tably/report-files';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import type { Mailer } from '../mail';
import { mailQuotation } from '../quotations/send';
import {
  loadQuotation,
  loadQuotationOptions,
  loadQuotations,
  type LinkKeys,
} from '../quotations/view';
import {
  answerQuotation,
  createQuotation,
  discardQuotation,
  reachQuotation,
  saveQuotation,
  sendQuotation,
  withdrawQuotation,
} from '../quotations/write';
import { placesOf } from './reports';

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const security = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const idParam = z.object({ id: uuidSchema });
const tags = ['quotations'];

/** Quotations (HQ > Customers > Quotations): `quotations:manage`, for the member's own venues. They book nothing. */
export const quotationRoutes: FastifyPluginAsyncZod<{
  db: Db;
  mailer: Mailer;
  links: LinkKeys;
}> = async (app, { db, mailer, links }) => {
  const manage = app.requirePermission('quotations:manage');
  const read = (req: FastifyRequest, id: string) =>
    withTenant(db, req.user.org, (tx) => loadQuotation(tx, req.user, id, links, mailer.delivers));
  const change = async (req: FastifyRequest, id: string, work: (tx: Tx) => Promise<unknown>) => {
    await withTenant(db, req.user.org, work);
    return read(req, id);
  };

  app.get(
    '/businesses/:businessId/quotations',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Quotations at my locations, newest first; the tiles are of all of them',
        security,
        params: businessParam,
        querystring: quotationsQuerySchema,
        response: { 200: quotationListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const places = await placesOf(tx, req.user, businessId, undefined);
        return loadQuotations(tx, businessId, places, req.query);
      }),
  );

  app.get(
    '/businesses/:businessId/quotation-options',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'What the form of a quotation needs: customers, venues, accounts, rates',
        security,
        params: businessParam,
        response: { 200: quotationOptionsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const places = await placesOf(tx, req.user, businessId, undefined);
        return loadQuotationOptions(tx, businessId, places);
      }),
  );

  app.post(
    '/businesses/:businessId/quotations',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Save a draft quotation; the same form makes one',
        security,
        params: businessParam,
        body: newQuotationSchema,
        response: { 200: quotationSchema, 201: quotationSchema, ...errors },
      },
    },
    async (req, reply) => {
      let isNew = false;
      const out = await change(req, req.body.id, async (tx) => {
        const { businessId } = req.params;
        await placesOf(tx, req.user, businessId, undefined);
        ({ isNew } = await createQuotation(tx, req.user, businessId, req.body));
      });
      return reply.code(isNew ? 201 : 200).send(out);
    },
  );

  app.get(
    '/quotations/:id',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'One quotation: its versions, the answer, and the draft invoice a yes made',
        security,
        params: idParam,
        response: { 200: quotationSchema, ...errors },
      },
    },
    async (req) => read(req, req.params.id),
  );

  app.put(
    '/quotations/:id',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Change what is not sent yet; after sending, this starts the next version',
        security,
        params: idParam,
        body: updateQuotationSchema,
        response: { 200: quotationSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, (tx) => saveQuotation(tx, req.user, req.params.id, req.body)),
  );

  app.post(
    '/quotations/:id/send',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Send it as it was seen: a number, a last day and a secret link. Books nothing',
        security,
        params: idParam,
        body: sendQuotationSchema,
        response: { 200: quotationSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, (tx) =>
        sendQuotation(tx, req.user, req.params.id, req.body, links.keys[0]!),
      ),
  );

  app.post(
    '/quotations/:id/mail',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'E-mail the link and the PDF of the last version sent; the same form sends once',
        security,
        params: idParam,
        body: mailQuotationSchema,
        response: { 200: quotationSchema, ...errors, 502: errorResponseSchema },
      },
    },
    async (req) => {
      await mailQuotation(db, mailer, req.user, await read(req, req.params.id), req.body);
      return read(req, req.params.id);
    },
  );

  app.post(
    '/quotations/:id/answer',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Write down an answer given by phone. A yes makes the draft invoice, once',
        security,
        params: idParam,
        body: recordAnswerSchema,
        response: { 200: quotationSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, async (tx) => {
        const { quotation } = await reachQuotation(tx, req.user, req.params.id);
        await answerQuotation(tx, quotation, { ...req.body, recordedBy: req.user });
      }),
  );

  app.post(
    '/quotations/:id/withdraw',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Take a sent quotation back, with a reason: its link stops working',
        security,
        params: idParam,
        body: withdrawQuotationSchema,
        response: { 200: quotationSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, (tx) =>
        withdrawQuotation(tx, req.user, req.params.id, req.body.reason),
      ),
  );

  app.post(
    '/quotations/:id/discard',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'Throw away what was not sent: the draft, or the change to a sent one',
        security,
        params: idParam,
        response: { 200: quotationSchema, ...errors },
      },
    },
    async (req) =>
      change(req, req.params.id, (tx) => discardQuotation(tx, req.user, req.params.id)),
  );

  app.get(
    '/quotations/:id/pdf',
    {
      preHandler: manage,
      schema: {
        tags,
        summary: 'The last version sent as a PDF',
        security,
        params: idParam,
      },
    },
    async (req, reply) => {
      const quotation = await read(req, req.params.id);
      const version = lastSent(quotation);
      if (!version) throw conflict('A draft has no paper: send it first', 'NOT_SENT');
      if (!version.printed) throw notFound('The customer was deleted, and the paper with them');
      return reply
        .type('application/pdf')
        .header('content-disposition', `attachment; filename="${quotation.number}.pdf"`)
        .send(Buffer.from(await quotationPdf(quotation, version)));
    },
  );
};
