import { node } from '@tably/config/eslint';

export default [
  ...node,
  {
    // Only the Stripe adapter knows Stripe (phase 7 §14.2): everything else uses the PaymentProcessor interface, so a
    // processor for a country Stripe does not serve can be added later. The factory picks the adapter.
    files: ['src/**/*.ts', 'scripts/**/*.ts'],
    ignores: ['src/billing/stripe.ts', 'src/billing/processors.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['stripe', '@stripe/*', '**/billing/stripe', './stripe'],
              message:
                'Only the Stripe adapter may know Stripe: use the PaymentProcessor interface.',
            },
          ],
        },
      ],
    },
  },
];
