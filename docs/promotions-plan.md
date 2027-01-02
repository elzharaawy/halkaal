# Promotions plan

Written 2026-12-24 for the owner, and for whoever builds it. **Built: staff discounts (slices 1 to 3), 2026-12-25.** Happy hour,
promo codes, buy one get one and set menus are not. How it was built is at the end of §9.

## 1. What to build, in order

| #   | Promotion                                                                           | Why in this place                                                                          |
| --- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | **Staff discount**: % or $ off an item or the bill, chosen from a list made in HQ   | Everyday need (regulars, staff meals, a complaint). Builds the money rules the others need |
| 2   | **Happy hour**: a lower price at set days and hours, for chosen items or categories | Common in bars; nobody has to remember it. Only changes a price                            |
| 3   | **Online promo code**: "WELCOME10" on the storefront                                | Brings online orders. Reuses the money rules of 1; needs limits against abuse              |
| 4   | **Buy one get one, and set menus**                                                  | Hardest: which item is the cheap one, and what if half is refunded? Reuses the rules of 1  |

**Left out on purpose**: loyalty points and gift cards (money owed to guests, which needs accounts of its own); coupons
paid back by a supplier or delivery app (taxed differently, §3); an automatic "best deal" between many promotions.

## 2. Rules for every type

1. **A discount comes off before tax**, because menu prices are before tax.
2. **Order of work**: item price (happy hour included) × what the guest pays for (free items first, `chargedQuantity`) →
   item discount → bill discount → tax per line.
3. **A bill discount is divided over the lines** by their amount, with `allocate`, so it adds up to the cent. Each line
   carries its own discount, so tax, revenue accounts, splits and refunds keep working per line.
4. **One item discount per line and one bill discount per bill.**
5. **Never $0.00.** 100% off is refused: that is Complimentary, which has its own stock account and report.
6. **It is a snapshot.** The bill keeps the name, kind, value, amount, reason, who gave it and who approved. Changing or
   ending a promotion in HQ never changes a bill.
7. **A % follows the bill** as items are added or voided; a $ amount stays, and is lowered if it would leave nothing to pay.
   No change may take the total below what is paid (`BELOW_PAID`), and no new bill discount once there is a payment.
8. **Permission**: a new `orders:discount`. Staff use the list up to a limit set in HQ; above it, or for an amount typed by
   hand, a manager or their PIN is needed.
9. The rules go in `@tably/pos-core`, used alike by the API, the Relay, the offline tablet and the storefront quote.

## 3. Sales tax

| Type                                | Tax                                                                                    |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| Staff discount, promo code          | On the price after the discount                                                        |
| Happy hour                          | On the happy hour price                                                                |
| Buy one get one, set menus          | On what the guest pays, divided over the items, because items can have different rates |
| Paid back by a supplier (not built) | Usually on the **full** price                                                          |

- This matches New York: a store's own discount lowers the taxable amount, one that a third party pays back does not
  ([coupons][ny1], [taxable receipt][ny2]). So HQ should say "Only for discounts you pay for yourself".
- **States differ.** Washington, for one, taxes a two-for-one on what the seller receives ([source][wa]). **An accountant
  should confirm the rules for each state you sell in** before this goes live.
- **Check Complimentary at the same time.** Tably charges no tax on free items. California says free food is generally not
  taxed but free alcoholic and carbonated drinks are ([source][ca]), so a venue there could owe tax Tably does not work out.

Example: 8.875% tax, 10% off the bill.

| Line      |       Menu |   Discount |        Net |       Tax |
| --------- | ---------: | ---------: | ---------: | --------: |
| Lasagne   |     $18.00 |     −$1.80 |     $16.20 |     $1.44 |
| Beer      |      $7.00 |     −$0.70 |      $6.30 |     $0.56 |
| **Total** | **$25.00** | **−$2.50** | **$22.50** | **$2.00** |

The guest pays **$24.50**.

## 4. Ledger

New account **4900 Discounts given**: a revenue account that carries a debit, so it lowers sales. The bill above:

| Account                           |  Debit | Credit |
| --------------------------------- | -----: | -----: |
| 1000 Cash (or 1010 Card clearing) | $24.50 |        |
| 4900 Discounts given              |  $2.50 |        |
| 4000 Food sales                   |        | $18.00 |
| 4010 Beverage sales               |        |  $7.00 |
| 2100 Sales tax payable            |        |  $2.00 |

- **Why not only post less sales?** Net sales would be the same, but the profit and loss would not show what discounts
  cost. 4900 counts as revenue, so net sales still equal the sales report.
- **Happy hour is different**: it is the price at that hour, so the sale is posted at that price and nothing goes to 4900. A
  report can still compare it with the normal price.
- **Set menus**: food and drinks share one price, so revenue is divided over the items by menu price.
- **Stock** leaves in full at full cost, so the margin falls by the discount, as it should.
- `saleEntry()` gets a discount per line; existing charts get 4900 by migration. Sales reports, X / Z reports and CSVs show
  gross, discounts and net, and the stored daily totals are rebuilt.

## 5. Refunds

- **A guest gets back what they paid**, never the menu price. The lasagne above: $16.20 + $1.44 = $17.64.
- **One change is needed**: for part of a line, `planRefund` gives back `unit price × quantity`. It must use the line's
  discounted amount, divided per unit with `allocate`; the last unit still gives back exactly what is left.
- The entry is the mirror of the sale: 4900 is credited. The discount on the rest of the bill is not worked out again.
- **Buy one get one**: the saving is divided over both items, so refunding one gives back its share of what the pair cost.
  The refund screen should say so, because guests may expect something else.
- A refund does not make a promo code usable again. A rejected or expired online order does.

## 6. Offline orders

| Type           | Relay works, internet down                      | Tablet cannot reach the Relay                                                          |
| -------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------- |
| Staff discount | Works: the list is in the Relay's copy from HQ  | Within the staff limit: works. Above it: the manager's PIN is sealed and checked later |
| Happy hour     | Works, on the Relay's clock                     | Works; the Relay corrects the tablet's time (`eventTime`)                              |
| Promo code     | Storefront only: not on the till in version one | Not available                                                                          |

- **A refused PIN** works as for Complimentary: the discount is not given, the bill stays open at the full price, and a
  manager gets the alert on the terminals and in HQ (`approval.refused`, with a new kind). Payments need the Relay anyway,
  so no bill can be paid at a discount whose PIN was not checked.
- **Happy hour is fixed when the item is added**, not when the bill is paid. Around the changeover, a tablet with a wrong
  clock may show another price than the Relay settles on: the Relay's counts, and the tablet says the price changed.
- **A promotion ended in HQ while the venue was offline** still counts on bills made before the Relay heard of it.
- Order events already carry the whole order, so discounts travel with them. The cloud must be updated **before** the
  Relays.

## 7. Online menu

- **Happy hour**: shown online only if the promotion is switched on for online orders (off by default), with the normal price
  struck through. The **time of ordering** counts, not of pickup, and the page says so.
- **Promo code**: a box in "Your order". The quote answers with the discount, or with one plain message for every code that
  cannot be used, so codes cannot be guessed. Attempts are limited per guest.
- **Limits on a code**: start and end, minimum order, total uses, once per phone number. Uses are counted inside the
  checkout's lock, so the last one cannot be taken twice. A phone number is weak proof, so always set a total.
- **The agreed price holds**: the checkout keeps the discount, and accepting the order later, also at a Relay, uses it as it
  is.
- **A gap to close first**: checkout prices the basket again but does not compare the total with the one the guest saw. When
  happy hour ends at 6 pm that matters. Checkout must send the total shown, and answer "your price changed" when it differs.
- The public menu is cached for up to 60 seconds, so its price can be a minute old; the quote is always right. New public
  fields go in the strict schema and its key-list test, and never tell a code's limits or how often it was used.

## 8. Reports and control

- A **Discounts** report beside Complimentary: by promotion, by item, by who gave it and who approved. Its total equals 4900.
- Every discount given by hand keeps its reason. One given after the bill was printed is marked, because that is a known way
  to take cash.

## 9. Building it in slices

1. **Money rules**: discount per line in pos-core, `saleEntry`, refunds, splits, receipts, account 4900. Property tests:
   lines add up to the cent, the entry balances, refunds never exceed what was paid. No screens yet.
2. **Staff discount**: list in HQ, terminal, manager PIN, report; on the cloud and the Relay.
3. **Staff discount offline**: sealed PIN, refusal alerts, browser drill.
4. **Happy hour**: schedule in HQ, prices on the terminal.
5. **Online**: the price-changed check, happy hour on the storefront, promo codes.
6. **Buy one get one and set menus**, only if 1 to 5 show the need.

A venue can use it after slice 3.

**Slices 1 to 3 as built**

- The staff limit is 10% and at most $10.00 a bill, changed in HQ › Menus › Discounts. Each discount stays within the % of what it is
  given on, and all of a bill's staff discounts together stay within both. If the bill grows, a staff discount stops at the limit.
- Above the limit, or typed by hand: a manager (`orders:discount`) or their PIN, and a reason.
- Alcohol is known by its **category**: mark it under Categories & tax. Until one is marked, discounts count for everything.
- Suggested tips are worked out before the discount.
- Discounts a manager gave or approved, and any given after the bill was asked for, are in the order audit inbox.
- Stored daily totals from before need no rebuild: they had no discounts.

## 10. Questions for you

1. How much may staff give without a manager? Suggested: **10%, at most $10**.
2. May discounts apply to alcohol? Some states restrict drink promotions, so suggested: a switch per promotion, with alcohol
   **off** until the owner turns it on.
3. Are happy hour items left out of bill discounts? Suggested: **yes**.
4. Are suggested tips worked out before or after the discount? Suggested: **before**.
5. Which states come first, so an accountant can confirm §3?

## Sources

[New York: coupons (ST-140)][ny1] · [New York: taxable receipt (ST-860)][ny2] · [Washington: two-for-one and free meals][wa] ·
[California: restaurants (publication 281G)][ca]

[ny1]: https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/coupons_and_food_stamps.htm
[ny2]: https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/taxable_receipt.htm
[wa]: https://dor.wa.gov/node/1151
[ca]: https://www.cdtfa.ca.gov/formspubs/pub281g.pdf
