import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError } from 'fastify';
import { redactStatusLinks } from '@tably/domain';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { AuthService } from './auth/service';
import type { Config } from './config';
import { createDb, type Db } from './db';
import { AppError } from './errors';
import { HealthChecker } from './health';
import { LedgerService } from './ledger/ledger-service';
import { PosError } from '@tably/pos-core';
import { StockError } from '@tably/stock';
import authPlugin from './plugins/auth';
import { startQueues, type Queues } from './queues';
import { stockReportRoutes } from './routes/stock-reports';
import { dashboardRoutes } from './routes/dashboard';
import { reportRoutes } from './routes/reports';
import { operationsReportRoutes } from './routes/operations-reports';
import { financeRoutes } from './routes/finance';
import { manualEntryRoutes } from './routes/manual-entries';
import { statementRoutes } from './routes/statements';
import { bankRoutes } from './routes/bank';
import { labourRoutes } from './routes/labour';
import { clockRoutes } from './routes/clock';
import { timesheetRoutes } from './routes/timesheets';
import { leaveRoutes } from './routes/leave';
import { payrollRoutes } from './routes/payroll';
import { labourReportRoutes } from './routes/labour-report';
import { billingRoutes } from './routes/billing';
import { storefrontRoutes } from './routes/storefront';
import { publicRoutes } from './routes/public';
import { publicQuotationRoutes } from './routes/public-quotations';
import { quotationRoutes } from './routes/quotations';
import { secondCurrencyRoutes } from './routes/second-currency';
import { tableRequestRoutes } from './routes/table-requests';
import { onlineOrderRoutes } from './routes/online-orders';
import { assertPricesSet } from './billing/plans';
import { FakeProcessor } from './billing/fake';
import type { PaymentProcessor } from './billing/processor';
import { createProcessor } from './billing/processors';
import { GuestMail } from './online/guest-mail';
import { createHumanCheck } from './online/human-check';
import { planGuard } from './billing/plan-guard';
import { readOnlyGuard } from './billing/read-only';
import { fakeProcessorRoutes } from './routes/fake-processor';
import { rotaRoutes } from './routes/rota';
import { monthEndRoutes } from './routes/month-end';
import { reportScheduleRoutes } from './routes/report-schedules';
import { LogMailer, ResendMailer, type Mailer } from './mail';
import type { AccessClaims } from './auth/claims';
import { sendDueReports, type FetchAs } from './reports/schedules';
import { authRoutes } from './routes/auth';
import { deviceRoutes } from './routes/devices';
import { locationRoutes } from './routes/locations';
import { roleRoutes } from './routes/roles';
import { staffRoutes } from './routes/staff';
import { terminalLeaveRoutes } from './routes/terminal-leave';
import { healthRoutes } from './routes/health';
import { meRoutes } from './routes/me';
import { menuRoutes } from './routes/menu';
import { stockRoutes } from './routes/stock';
import { stockCategoryRoutes } from './routes/stock-categories';
import { inventoryDashboardRoutes } from './routes/inventory-dashboard';
import { inventoryMethodRoutes } from './routes/inventory-method';
import { stockClosingRoutes } from './routes/stock-closings';
import { storagePlaceRoutes } from './routes/storage-places';
import { purchasingRoutes } from './routes/purchasing';
import { stockCountRoutes } from './routes/stock-counts';
import { recipeRoutes } from './routes/recipes';
import { stockAttentionRoutes } from './routes/stock-attention';
import { stockListRoutes } from './routes/stock-lists';
import { stockWasteRoutes } from './routes/stock-waste';
import { stockCorrectionRoutes } from './routes/stock-corrections';
import { approvalAlertRoutes } from './routes/approval-alerts';
import { hqSearchRoutes } from './routes/hq-search';
import { notificationRoutes } from './routes/notifications';
import { hqShellRoutes } from './routes/hq-shell';
import { hqKitchenRoutes } from './routes/hq-kitchen';
import { kitchenRoutes } from './routes/kitchen';
import { kitchenWaiterRoutes } from './routes/kitchen-waiter';
import { expenseRoutes } from './routes/expenses';
import { liveFloorRoutes } from './routes/live-floor';
import { cashControlRoutes } from './routes/cash-control';
import { liveShiftRoutes } from './routes/live-shifts';
import { orderListRoutes } from './routes/order-lists';
import { paymentListRoutes } from './routes/payment-list';
import { shiftRoutes } from './routes/shifts';
import { caIssuer } from './relay/certificates';
import { relayRoutes } from './routes/relays';
import { orderDetailRoutes } from './routes/order-details';
import { photoRoutes } from './routes/photos';
import { printerRoutes } from './routes/printers';
import { orderMoveRoutes } from './routes/order-moves';
import { orderRoutes } from './routes/orders';
import { tableRoutes } from './routes/tables';
import { availabilityRoutes } from './routes/availability';
import { customerSegmentRoutes } from './routes/customer-segments';
import { customerRoutes } from './routes/customers';
import { staffCreditRoutes } from './routes/staff-credit';
import { invoiceRoutes } from './routes/invoices';
import { cashFlowRoutes } from './routes/cash-flow';
import { fixedAssetRoutes } from './routes/fixed-assets';
import { debtReportRoutes } from './routes/debt-reports';
import { discountRoutes } from './routes/discounts';

export const API_PREFIX = '/api/v1';

export interface AppServices {
  db: Db;
  ledger: LedgerService;
  queues: Queues | null;
  mailer: Mailer;
  /** Guests' "accepted" and "ready" e-mails (slice 9). */
  guestMail: GuestMail;
  /** Who bills Tably's subscriptions (the fake one outside production). */
  /** Null when Tably runs without a payment processor (plan §0). */
  processor: PaymentProcessor | null;
  /** Send the scheduled reports that are due (the queue does this every minute). */
  sendReports: (now?: Date) => Promise<{ sent: number; problems: number }>;
}

/**
 * What the logs show of a request and an error: never an order's status link (phase 7 slice 9, `redactStatusLinks`),
 * so a log line or an error report cannot open a guest's order page.
 */
export const logSerializers = {
  req: (req: { method: string; url: string; host: string; ip: string }) => ({
    method: req.method,
    url: redactStatusLinks(req.url),
    hostname: req.host,
    remoteAddress: req.ip,
  }),
  err: (e: {
    name: string;
    message: string;
    stack?: string;
    code?: string;
    statusCode?: number;
  }) => ({
    type: e.name,
    message: redactStatusLinks(e.message ?? ''),
    stack: redactStatusLinks(e.stack ?? ''),
    code: e.code,
    statusCode: e.statusCode,
  }),
};

export interface BuildOptions {
  /** Where the log goes (tests read it); default stdout. */
  logStream?: { write: (line: string) => void };
  /** The checkout's human check (tests pass their own); default `createHumanCheck(config)`. */
  human?: ReturnType<typeof createHumanCheck>;
}

export async function buildApp(config: Config, options: BuildOptions = {}) {
  const app = Fastify({
    // A union confuses Fastify's overloads (http vs http2); each member is a valid `trustProxy` value.
    trustProxy: config.TRUST_PROXY as boolean,
    logger:
      config.LOG_LEVEL === 'silent'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: ['req.headers.authorization', 'req.headers["x-device-token"]'],
            serializers: logSerializers,
            ...(options.logStream ? { stream: options.logStream } : {}),
          },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const { db, pool } = createDb(config.DATABASE_URL);
  const health = new HealthChecker(db, config.REDIS_URL);
  const ledger = new LedgerService(db);
  const queues = config.QUEUES_ENABLED
    ? startQueues(
        config.REDIS_URL,
        {
          ledger,
          db,
          sendReports: (now?: Date) => sendReports(now),
          mailGuests: () => guestMail.everyOrg(),
        },
        app.log,
      )
    : null;
  const mailer = config.RESEND_API_KEY
    ? new ResendMailer(config.RESEND_API_KEY, config.MAIL_FROM!)
    : new LogMailer(app.log);
  const guestMail = new GuestMail({
    db,
    mailer,
    statusKeys: config.STATUS_LINK_KEYS,
    storefrontUrl: config.STOREFRONT_URL,
    log: app.log,
  });
  /** A report through its own route, with one person's own rights: 4xx = they may not see it. */
  const fetchAs: FetchAs = async <T>(claims: AccessClaims, path: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `${API_PREFIX}${path}`,
      headers: { authorization: `Bearer ${app.jwt.sign(claims, { expiresIn: 60 })}` },
    });
    if (res.statusCode === 200) return res.json<T>();
    if (res.statusCode === 403 || res.statusCode === 404) return null;
    throw new Error(`The report answered ${res.statusCode}`);
  };
  const processor = createProcessor(
    config,
    config.API_PUBLIC_URL ?? `http://localhost:${config.API_PORT}`,
  );
  const sendReports = (now?: Date) =>
    sendDueReports(db, { mailer, fetchAs, hqUrl: config.HQ_URL }, now);

  // Every answer (slice 9 audit): no MIME sniffing, and nothing kept by a browser or a shared cache unless a route says
  // so (the public menu and storefront); errors never.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    if (reply.statusCode >= 400 || !reply.getHeader('cache-control'))
      reply.header('cache-control', 'no-store');
    return payload;
  });

  app.setErrorHandler((error: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request is invalid',
          details: error.validation,
        },
      });
    }
    // AppError from the API, PosError / StockError from the shared rules (@tably/pos-core, @tably/stock).
    if (error instanceof AppError || error instanceof PosError || error instanceof StockError) {
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          details:
            error instanceof AppError || error instanceof PosError ? error.details : undefined,
        },
      });
    }
    if (error.statusCode === 429) {
      return reply.code(429).send({ error: { code: 'RATE_LIMITED', message: error.message } });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code ?? 'BAD_REQUEST', message: error.message } });
    }
    req.log.error({ err: error }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  });

  app.setNotFoundHandler((req, reply) =>
    reply
      .code(404)
      .send({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.url} not found` } }),
  );

  await app.register(cors, { origin: config.CORS_ORIGINS, credentials: true });
  await app.register(rateLimit, { global: false, allowList: () => !config.RATE_LIMIT_ENABLED });
  await app.register(swagger, {
    openapi: {
      info: { title: 'Tably API', version: '0.0.0', description: 'Tably cloud API (phase 0)' },
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          deviceToken: { type: 'apiKey', in: 'header', name: 'x-device-token' },
        },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: `${API_PREFIX}/docs` });
  await app.register(authPlugin, { db, jwtSecret: config.JWT_SECRET });

  const auth = new AuthService(app, db, config);
  await app.register(
    async (api) => {
      // HQ goes read-only for an unpaid subscription (phase 7 §14.6); the venue's devices never do.
      api.addHook('preValidation', planGuard(db));
      api.addHook('preHandler', readOnlyGuard(db));
      await api.register(healthRoutes, { health });
      await api.register(authRoutes, { auth });
      await api.register(meRoutes, { db, auth });
      await api.register(hqShellRoutes, { db });
      await api.register(hqSearchRoutes, { db });
      await api.register(approvalAlertRoutes, { db });
      await api.register(notificationRoutes, { db });
      await api.register(locationRoutes, { db });
      await api.register(staffRoutes, { db });
      await api.register(roleRoutes, { db });
      await api.register(deviceRoutes, { db });
      await api.register(menuRoutes, { db });
      await api.register(photoRoutes, { db });
      await api.register(printerRoutes, { db });
      await api.register(stockRoutes, { db, ledger });
      await api.register(stockCategoryRoutes, { db });
      await api.register(storagePlaceRoutes, { db, ledger });
      await api.register(inventoryDashboardRoutes, { db });
      await api.register(stockClosingRoutes, { db });
      await api.register(inventoryMethodRoutes, { db });
      await api.register(stockCountRoutes, { db, ledger, auth });
      await api.register(purchasingRoutes, { db, ledger });
      await api.register(recipeRoutes, { db });
      await api.register(stockAttentionRoutes, { db });
      await api.register(stockWasteRoutes, { db, ledger });
      await api.register(stockCorrectionRoutes, { db, ledger });
      await api.register(stockReportRoutes, { db });
      await api.register(stockListRoutes, { db });
      await api.register(dashboardRoutes, { db });
      await api.register(reportRoutes, { db });
      await api.register(operationsReportRoutes, { db });
      await api.register(paymentListRoutes, { db });
      await api.register(orderListRoutes, { db });
      await api.register(liveShiftRoutes, { db });
      await api.register(liveFloorRoutes, { db });
      await api.register(expenseRoutes, { db, ledger });
      await api.register(financeRoutes, { db });
      await api.register(manualEntryRoutes, { db, ledger });
      await api.register(statementRoutes, { db });
      await api.register(bankRoutes, { db, ledger });
      await api.register(monthEndRoutes, { db });
      await api.register(reportScheduleRoutes, { db, emailConfigured: mailer.delivers });
      await api.register(labourRoutes, { db });
      await api.register(clockRoutes, { db });
      await api.register(timesheetRoutes, { db, ledger });
      await api.register(rotaRoutes, { db });
      await api.register(leaveRoutes, { db });
      await api.register(terminalLeaveRoutes, { db });
      await api.register(payrollRoutes, { db, ledger });
      await api.register(labourReportRoutes, { db });
      const human = options.human ?? createHumanCheck(config);
      await api.register(storefrontRoutes, { db, guestsCannotOrder: human.check === null });
      await api.register(tableRequestRoutes, { db });
      await api.register(onlineOrderRoutes, { db, ledger, auth, guestMail });
      await api.register(publicQuotationRoutes, { db });
      await api.register(publicRoutes, {
        db,
        statusKeys: config.STATUS_LINK_KEYS,
        human,
      });
      await api.register(billingRoutes, {
        db,
        processor,
        mailer,
        hqUrl: config.HQ_URL,
        production: config.NODE_ENV === 'production',
        billingContact: config.BILLING_CONTACT ?? null,
      });
      if (processor instanceof FakeProcessor) {
        await api.register(fakeProcessorRoutes, { fake: processor });
        // The fake "sends" its webhooks straight to our own webhook route.
        processor.deliver = async (payload, headers) => {
          const res = await app.inject({
            method: 'POST',
            url: `${API_PREFIX}/billing/webhook`,
            payload,
            headers,
          });
          if (res.statusCode !== 200)
            throw new Error(`webhook answered ${res.statusCode}: ${res.body}`);
        };
      }
      await api.register(orderRoutes, { db, ledger, auth });
      await api.register(orderMoveRoutes, { db, auth });
      await api.register(orderDetailRoutes, { db });
      await api.register(tableRoutes, { db });
      await api.register(availabilityRoutes, { db });
      await api.register(discountRoutes, { db });
      await api.register(customerRoutes, { db, ledger });
      await api.register(staffCreditRoutes, { db, ledger });
      await api.register(invoiceRoutes, { db, ledger, mailer });
      await api.register(secondCurrencyRoutes, { db });
      await api.register(quotationRoutes, {
        db,
        mailer,
        links: { keys: config.STATUS_LINK_KEYS, site: config.STOREFRONT_URL },
      });
      await api.register(customerSegmentRoutes, { db });
      await api.register(debtReportRoutes, { db });
      await api.register(cashFlowRoutes, { db, ledger });
      await api.register(fixedAssetRoutes, { db, ledger });
      await api.register(hqKitchenRoutes, { db, guestMail });
      await api.register(kitchenRoutes, { db, guestMail });
      await api.register(kitchenWaiterRoutes, { db });
      await api.register(shiftRoutes, { db, auth, ledger });
      await api.register(cashControlRoutes, { db, ledger });
      await api.register(relayRoutes, {
        db,
        ledger,
        certificates: relayIssuer(config),
        updatesDir: config.RELAY_UPDATES_DIR ?? null,
      });
    },
    { prefix: API_PREFIX },
  );

  // Going live is blocked until Tably's operator has set every plan's real price (phase 7 §14.5).
  if (config.NODE_ENV === 'production') app.addHook('onReady', () => assertPricesSet(db));

  app.addHook('onClose', async () => {
    await queues?.close();
    await health.close();
    await pool.end();
  });

  const services: AppServices = {
    db,
    ledger,
    queues,
    mailer,
    guestMail,
    processor,
    sendReports,
  };
  return { app, services };
}

/** The Relay certificate issuer, when a CA is configured (checked at start-up, so a bad key fails fast). */
function relayIssuer(config: Config) {
  if (!config.RELAY_CA_CERT || !config.RELAY_CA_KEY) return null;
  const pem = (v: string) => v.replaceAll('\\n', '\n');
  return caIssuer({
    cert: pem(config.RELAY_CA_CERT),
    key: pem(config.RELAY_CA_KEY),
    domain: config.RELAY_DOMAIN,
  });
}
