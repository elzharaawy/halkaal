import { formatMinor } from '@tably/domain';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { FakeProcessor } from '../billing/fake';

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** Plain pages, styled only enough to read: this stands in for the processor's own site. */
function page(reply: FastifyReply, title: string, body: string) {
  return reply.type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}
.test{display:inline-block;padding:.2rem .5rem;border:1px solid;border-radius:.4rem;font-size:.8rem}
button{font:inherit;padding:.5rem 1rem;margin:.25rem .25rem .25rem 0;cursor:pointer}</style></head>
<body><p class="test">Test mode: fake payment processor, no card is charged</p><h1>${esc(title)}</h1>${body}</body></html>`);
}

const idParam = z.object({ id: z.string().min(1).max(64) });

/**
 * The fake processor's hosted checkout and portal (development, tests and e2e only; never registered in production).
 * Pressing a button does what the real processor would: changes its subscription and sends Tably signed webhooks.
 */
export const fakeProcessorRoutes: FastifyPluginAsync<{ fake: FakeProcessor }> = async (
  app,
  { fake },
) => {
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => done(null, body),
  );

  app.get('/fake-processor/checkout/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const checkout = fake.checkout(id);
    if (!checkout) return reply.code(404).send('No such checkout');
    const { input } = checkout;
    const total = formatMinor(input.priceMinor * input.quantity);
    return page(
      reply,
      `Subscribe to Tably ${input.planKey === 'pro' ? 'Pro' : 'Core'}`,
      `<p>${esc(input.organisationName)}: ${input.quantity} location${input.quantity === 1 ? '' : 's'} × ${esc(
        formatMinor(input.priceMinor),
      )} = <strong>${esc(total)}</strong> per month.</p>
${input.trialEndsAt ? `<p>Nothing is charged until the trial ends on ${esc(input.trialEndsAt.toDateString())}.</p>` : ''}
<form method="post" action="${esc(id)}/pay"><button type="submit">Pay with the test card</button></form>
<p><a href="${esc(input.cancelUrl)}">Back to Tably</a></p>`,
    );
  });

  app.post('/fake-processor/checkout/:id/pay', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    if (!fake.checkout(id)) return reply.code(404).send('No such checkout');
    return reply.redirect(await fake.completeCheckout(id), 303);
  });

  app.get('/fake-processor/portal/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const session = fake.portal(id);
    if (!session) return reply.code(404).send('No such session');
    const sub = fake.subscriptionOfCustomer(session.customerId);
    const action = (name: string, label: string) =>
      `<form method="post" action="${esc(id)}/${name}" style="display:inline"><button type="submit">${esc(label)}</button></form>`;
    return page(
      reply,
      'Billing',
      `${
        sub
          ? `<p>Subscription: <strong>${esc(sub.planKey ?? '')}</strong>, status <strong data-testid="status">${esc(sub.status)}</strong>.</p>
<p>${action('fail', 'Simulate a failed payment')}${action('pay', 'Pay the open invoice')}${action('cancel', 'Cancel subscription')}</p>`
          : '<p>No subscription yet.</p>'
      }
<p><a href="${esc(session.returnUrl)}">Back to Tably</a></p>`,
    );
  });

  app.post('/fake-processor/portal/:id/:action', async (req, reply) => {
    const { id, action } = z
      .object({ id: z.string().min(1).max(64), action: z.enum(['fail', 'pay', 'cancel']) })
      .parse(req.params);
    const session = fake.portal(id);
    const sub = session ? fake.subscriptionOfCustomer(session.customerId) : null;
    if (!session || !sub) return reply.code(404).send('No such subscription');
    if (action === 'fail') await fake.failPayment(sub.id);
    if (action === 'pay') await fake.payOpenInvoices(sub.id);
    if (action === 'cancel') await fake.cancel(sub.id);
    return reply.redirect(`../${id}`, 303);
  });
};
