# Tably customers and discounts: mockups for approval

**Approved 2026-12-24 and built 2026-12-25.** Eight pictures of staff discounts, customers and guest credit, drawn like the other boards (same tokens, HQ
shell and terminal). Every person and amount is made up. Money is US dollars, with tax added on top.

## Boards

| PNG                          | Screen                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `terminal-discount`          | Terminal: a discount from the list, on the whole bill or one item, with the bill after it         |
| `terminal-discount-approval` | Terminal: more than staff may give asks for a reason and a manager's PIN                          |
| `terminal-discount-applied`  | Terminal: the bill with its discount, who gave it, and Remove                                     |
| `terminal-guest-credit`      | Terminal: a bill put on a customer's account, with the limit checked first                        |
| `customers`                  | HQ › CRM › Customers: search, filters, visits, spent, what each owes                              |
| `customer-profile`           | HQ: one customer's bills, contact, note and guest credit                                          |
| `guest-credit`               | HQ › CRM › Guest credit: who owes what, and how late                                              |
| `guest-credit-payment`       | HQ: record a payment; it pays the oldest bills first                                              |

## What the pictures assume

- **Discounts** follow `docs/promotions-plan.md`: off before tax, never down to $0.00 (that is Complimentary), staff may give up to
  10% and at most $10.00. Discounts a manager approved also show in the order audit inbox.
- **Guest credit is money a guest owes you**, not a gift card or money paid in advance. The sale and its tax count on the day of
  the bill, against a new account "Owed by guests"; a later payment only moves money, with no new sale or tax.
- **A limit per account.** A bill over it, or an account on hold, needs a manager's PIN; so does any bill where the location is offline, as its balance may be old.
- **Bills are due after 30 days**, set per account.
- **A customer is added by staff, with the person's consent.** Guests of online orders are not copied in: their details are still
  deleted after 90 days. A customer's details can be deleted on request once nothing is owed.
- **Offline**: guest credit needs the Relay, like every payment, so one account cannot be used past its limit on two tablets.

## The owner's answers (2026-12-24)

1. Staff may put a bill on guest credit themselves, within the limit.
2. One account is valid at every location of the business.
3. A late account goes on hold by itself at 30 days late; HQ settings change it. On hold means a manager's PIN, everywhere.
4. No staff credit taken off wages.
5. Monthly statements by e-mail: later.
6. Staff discounts: 10%, at most $10.00, changeable in HQ.

## Files

- `screens/`: one PNG per board at 2x. `source/`: its static HTML, generated.
- `tools/`: change a board in `boards.mjs`, then run `node "docs/design/09 customers and discounts/tools/render.mjs"` (needs
  `pnpm --filter @tably/hq exec playwright install chromium` once).
