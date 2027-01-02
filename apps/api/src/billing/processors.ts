import type { Config } from '../config';
import { FakeProcessor } from './fake';
import type { PaymentProcessor } from './processor';
import { StripeProcessor } from './stripe';

/**
 * Picks the payment processor from the environment (phase 7 §14.2). The only place besides the adapter itself that
 * names Stripe. Production never runs the fake; Stripe runs with test-mode keys only (the adapter refuses others).
 * `none` (plan §0, the production default for now): no processor; plans are kept by hand and HQ shows how to pay.
 */
export function createProcessor(config: Config, apiUrl: string): PaymentProcessor | null {
  if (config.PAYMENT_PROCESSOR === 'none') return null;
  if (config.PAYMENT_PROCESSOR === 'stripe') {
    if (!config.STRIPE_SECRET_KEY || !config.STRIPE_WEBHOOK_SECRET)
      throw new Error(
        'PAYMENT_PROCESSOR=stripe needs STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (test-mode keys)',
      );
    if (config.STRIPE_PUBLISHABLE_KEY && !/^pk_test_/.test(config.STRIPE_PUBLISHABLE_KEY))
      throw new Error('STRIPE_PUBLISHABLE_KEY must be a Stripe test-mode key (pk_test_...)');
    return new StripeProcessor(config.STRIPE_SECRET_KEY, config.STRIPE_WEBHOOK_SECRET);
  }
  if (config.NODE_ENV === 'production')
    throw new Error(
      'The fake payment processor is for development and tests: set PAYMENT_PROCESSOR=none (or stripe)',
    );
  return new FakeProcessor(config.FAKE_PROCESSOR_SECRET, `${apiUrl}/api/v1/fake-processor`);
}
