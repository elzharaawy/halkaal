import type { SubscriptionView } from '@tably/domain';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PayByContact } from '../routes/settings-plan';
import { BillingBanner } from './billing-banner';

const base = {
  access: 'grace',
  status: 'active',
  pastDueSince: null,
  graceEndsAt: '2027-04-14T23:59:59.999Z',
  trialEndsAt: null,
  processor: null,
  manual: true,
  currentPeriodEnd: '2027-03-31T12:00:00.000Z',
  billingContact: 'billing@tably.example',
} as const;

const html = (node: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

describe('billing without a payment processor (plan §0)', () => {
  it('the banner says the paid period ended and points to how to pay, not to a card page', () => {
    const out = html(<BillingBanner subscription={base} canPay canExport />);
    expect(out).toContain('The paid Tably period has ended');
    expect(out).toContain('How to pay');
    expect(out).not.toContain('Pay the bill');
    const ro = html(
      <BillingBanner subscription={{ ...base, access: 'read_only' }} canPay canExport />,
    );
    expect(ro).toContain('past due since Mar 31');
    expect(
      html(<BillingBanner subscription={{ ...base, processor: 'fake' }} canPay canExport />),
    ).toContain('Pay the bill');
  });

  it('the plan page says how to contact Tably and until when the plan is paid', () => {
    const out = html(<PayByContact view={base as unknown as SubscriptionView} />);
    expect(out).toContain('does not take card payments here yet');
    expect(out).toContain('billing@tably.example');
    expect(out).toContain('paid until');
    expect(
      html(
        <PayByContact view={{ ...base, billingContact: null } as unknown as SubscriptionView} />,
      ),
    ).toContain('Tably support');
  });
});
