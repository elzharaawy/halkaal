# Loyalty plan

Written 2026-12-25 for the owner, and for whoever builds it. **Nothing here is built.** Pictures: `docs/design/10 loyalty/`. The questions
to answer first are in §15.

## 1. What it is

- Guests get **1 point for every $1** they pay for, before tax and tips.
- **100 points are $5 off** a later bill. Regulars get back at most 5% of what they spend.
- Points **expire after 12 months without a visit**. One paid bill keeps them all for another 12 months.
- Staff find a guest by **phone number**. There is no card or app.
- All of these numbers can be changed in HQ.

**Left out on purpose**: gift cards, buying points, points for money, levels (silver, gold), birthday gifts, and messages to guests.

## 2. Earning

1. Points count on what is **left to pay before tax**: after discounts and after a reward. Free items, tax and tips earn nothing.
2. **Whole points per bill**, rounded down: $20.99 is 20 points. Rounding is per bill, never per item.
3. Points are added when the **bill is paid in full**, not while it is open.
4. The guest must be on the bill **before it closes**. Later, a manager can correct points in HQ, with a reason.
5. A guest joins by agreeing at the till: name, phone, and their yes to keeping their details, as staff add customers today. Existing
   customers join the first time they agree, not by themselves. Earlier bills give no points.

## 3. Using a reward

1. A reward is **$5 off before tax**, like a discount, so tax is worked out on the lower price.
2. Only whole rewards: 140 points give one, and 40 stay.
3. It comes **after** any item and bill discount, and is divided over the items with `allocate`. It is kept apart from staff discounts: it
   does not use up the staff limit, and a bill may have both.
4. **Never down to $0.00**, the same rule as discounts. Rewards that no longer fit are taken off the bill, for example after an item is voided.
5. **Not on alcohol unless HQ allows it.** Some states limit discounts on alcohol.
6. It must be used **before the first payment** on the bill.
7. Points on an open bill are **reserved**, so the same points cannot be used on two bills. They are spent when the bill is paid, and free
   again if it is cancelled or given free.
8. Staff may do this without a manager. The screen shows the guest's name: staff should ask for it, because knowing a phone number
   proves little.

**The example used in every picture**

| Line      |       Menu |     Reward |     To pay |       Tax |
| --------- | ---------: | ---------: | ---------: | --------: |
| Lasagne   |     $18.00 |     −$3.60 |     $14.40 |     $1.28 |
| Tiramisu  |      $7.00 |     −$1.40 |      $5.60 |     $0.50 |
| **Total** | **$25.00** | **−$5.00** | **$20.00** | **$1.78** |

The guest pays **$21.78** and earns 20 points. They had 140: 140 − 100 + 20 = **60 left**.

## 4. Settings in HQ

| Setting                            | At the start   | When it changes                                                                               |
| ---------------------------------- | -------------- | --------------------------------------------------------------------------------------------- |
| On or off                          | Off            | Off stops earning at once. Points can still be used for 90 days, then the terminal hides them |
| Points per $1                      | 1              | New bills only                                                                                |
| Points for a reward, and its value | 100, $5.00     | Counts for points guests already have. HQ shows what those are worth before you save          |
| Expire after                       | 12 months      | A shorter time starts 30 days after saving, so nobody loses points overnight                  |
| Most rewards on one bill           | As many as fit | New bills only                                                                                |
| Rewards on alcohol                 | No             | New bills only                                                                                |
| Points on the receipt              | Yes            | From the next receipt                                                                         |

- Settings belong to the **business**. Points are earned and used at all its locations.
- Every change is kept with who made it and when. **A bill uses the settings of the moment it was paid**, also when a Relay sends it hours
  later.
- Changing settings and correcting points need a new permission, `loyalty:manage`, for the whole business. Owners and managers have it at
  the start. Roles made in HQ can include it or not.

## 5. Expiry

- A **visit** is a paid bill with the guest on it, also one that earned 0 points.
- 12 months are counted by date, in the business's time: last seen Jan 11, 2026 means points can be used through Jan 11, 2027.
- All of a guest's points expire together. A nightly job writes one line for it. The till checks the date itself, so a late job never lets
  someone use expired points.
- **A bill can arrive late** from a Relay that was offline. If it shows a visit before the expiry, the points come back with a line of their
  own.
- A refund counts as a visit, so points given back do not vanish the same night.

## 6. Refunds

A refund does two things to points, and shows both before staff confirm.

1. **Points earned are taken back.** Tably works out what the bill earns on what is still paid for, and takes the difference. Several small
   refunds therefore never take too much.
2. **Points used come back**, in proportion to the reward's share of the refunded items. A full refund gives them all back, to the point.

The guest gets the money they paid, never the value of the reward in cash.

Refunding the lasagne above: **$14.40 + $1.28 = $15.68**. The reward's share was $3.60 of $5.00, so 72 of the 100 points come back. $5.60 is
still paid for, which is worth 5 points, so 15 of the 20 are taken back. 60 + 72 − 15 = **117 points**.

- **The balance can go below zero** when the points were spent already. The guest owes no money; the next points fill it up.
- Refunding only a tip changes no points.

## 7. Split bills

- **Each part earns for the guest who pays it.** At payment, staff give a phone number per part. A part without one earns nothing.
- The bill's own customer is suggested for the first part only, so they do not get everybody's points by accident.
- One guest who pays in two ways (some cash, some card) is counted once, so nothing is lost by rounding.
- What a part is worth before tax comes from the split itself (`splitBill`, `splitBySeat`, `splitEvenly`), so the parts add up to the bill.
- **A reward is used before splitting and lowers every part.** To give it to one guest only, put their items on a bill of their own.
- A refund takes points from each guest in the same proportion as they earned them.
- Points are added when the whole bill is paid, not after the first part.

## 8. Guest credit

- A bill put on guest credit closes and counts as a visit. **Its points wait** until the bill is paid, and show as "waiting".
- Payments cover the oldest bill first, as today. A bill's points count once nothing is owed on it.
- **Written off**: waiting points are cancelled.
- Part cash, part credit: the cash part counts at once, the credit part waits.
- Paying a debt earns nothing by itself, or the same meal would count twice.
- A reward may be used on a bill that goes on credit. An account on hold can still use points on a bill paid in money.
- A refund that lowers the debt takes back waiting points first.

## 9. Offline

| What                                | Internet down, Relay works                                                      | Tablet cannot reach the Relay                            |
| ----------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Find a guest by phone               | Works, from the Relay's copy                                                    | Works for customers saved on the tablet                  |
| Put a guest on the bill, or add one | Works                                                                           | Works, sent later (as today)                             |
| Earn points                         | Works. The cloud adds them when the bill arrives, dated when it was paid        | No payments there, so nothing is earned until it is back |
| Use a reward                        | Works. A manager's PIN is needed once the Relay has not heard from HQ for 2 min | Does not work: the balance cannot be reserved            |

- The PIN rule is the one guest credit has. The balance may be old, because the guest could have used points at another location.
- **The cloud never refuses a paid bill.** If the same points were used at two places, the balance goes below zero, and HQ lists the member.
- The Relay's balance is the cloud's, plus its own later bills, minus points on its own open bills. This is how guest credit works on it now.
- **A new Relay version is needed to use rewards.** Older Relays can still earn: they already send who the customer is, and the cloud does the
  sum. They earn for the bill's customer only, not per part of a split bill.
- As always, the cloud is updated before the Relays.

## 10. Merged and deleted customers

- **Merge**: no line is rewritten. The kept customer's balance simply counts the lines of both, like their bills do now. The preview shows both
  balances and the sum.
- The later of the two last visits counts for expiry. Points that expired before the merge stay expired.
- Being a member on either copy is enough. The earlier joining date is kept.
- A late bill for the merged copy adds its points to the kept customer.
- As now, a merge cannot be undone.
- **Deleting a customer** cancels their points. **Leaving loyalty** does too, and keeps the customer. Both warn first.
- A changed phone number is edited in HQ. The number identifies one customer per business, so two people who share a phone share points.

## 11. Ledger

New account **4910 Loyalty rewards**. Like 4900 Discounts given, it is a revenue account that carries a debit, so it lowers sales. The bill
above, paid in cash:

| Account                |  Debit | Credit |
| ---------------------- | -----: | -----: |
| 1000 Cash              | $21.78 |        |
| 4910 Loyalty rewards   |  $5.00 |        |
| 4000 Food sales        |        | $25.00 |
| 2100 Sales tax payable |        |  $1.78 |

Its refund is the mirror: the lasagne debits 4000 $18.00 and 2100 $1.28, and credits 4910 $3.60 and 1000 $15.68.

- **Earning posts nothing.** Points are a promise, not money received. They are kept in their own records.
- **For books kept to US GAAP that is not enough.** There, points usually count as part of each sale that is earned later, when they are used or
  expire ([BDO on restaurants][bdo]). Tably would help with this at month end: HQ shows the points not used yet, their highest value,
  and an estimate with the share you expect to be used. One button prepares a manual entry (Dr 4910, Cr **2250 Points owed to guests**) that
  reverses itself on the first day of the next month. 18,240 points × 5¢ × 80% = $729.60. This is a simple estimate; your accountant
  decides whether it is needed, and the share.
- Net sales in the reports stay equal to the books, as 4910 is part of net sales.
- **Stock** leaves at full cost, so the margin falls by the reward.

**Sales tax**: New York works tax out on the lower price when the store pays for the loyalty discount itself, also for points saved up for
later ([loyalty cards, ST-145][ny]). Other states can differ: **an accountant should confirm yours** before this goes live.

## 12. Records and safety

- `loyalty_settings`: versions, never changed, each with its start.
- `loyalty_entries`: **insert-only**. Kinds: earned, taken back, used, given back, expired, expiry undone, corrected, cancelled. Each names its
  customer and its bill or refund, and can exist only once per source, so a repeated sync adds nothing twice.
- **The balance is always worked out from the lines**, never stored, as with guest credit.
- `orders.reward` keeps the reward as a snapshot: points, amount, customer. `payments.loyalty_customer_id` says who each part earns for.
- Everything about one guest's points queues on one lock, so two tills cannot use the same points.
- The rules go in `@tably/pos-core` (earning, reward, refund), used alike by the API and the Relay.
- Phone numbers never go into a journal entry, a log or a receipt. Points on the receipt carry no name.

**Against misuse**

- A staff member could put their own number on guests' bills. HQ lists members with **more than 3 earning bills in a day**, and whose bills
  they were, in the order audit inbox. Nothing is refused.
- Corrections need a reason and show who made them.
- Rewards are listed by staff member in the report.

## 13. Reports

- **Loyalty** (HQ › Customers): members, points earned, used, expired and not used yet, rewards by location and staff member. The rewards total
  equals 4910, and the hourly check compares them.
- Sales summary, X and Z reports show rewards on a line of their own, beside discounts. The stored daily totals need the new figure.
- The customer list gets points in its Excel and PDF files. The CSV keeps its columns.
- Later: points as a rule in customer segments.

## 14. Building it in slices

1. **Rules and ledger**: pos-core functions, account 4910, `saleEntry`, refunds, splits. Property tests: points of a bill never go below zero
   after its refunds, a full refund restores the reward exactly, entries balance. `money-agrees.test.ts` gets rewards. No screens.
2. **HQ**: settings, members, a customer's points, corrections, leaving. Earning in the cloud, also for bills from today's Relays. Expiry job.
3. **Terminal**: find by phone, use a reward, receipt, refund screen, on cloud locations.
4. **Relay**: balance in its copy, reserved points, the PIN rule, split parts, printing. Needs a new Relay version.
5. **Guest credit and merging**: waiting points, write-offs, the merge preview.
6. **Reports and month end**, and the audit inbox list.

Do not turn it on at a venue before slice 5: until then, points on credit bills and merges would be wrong.

## 15. Questions for the owner

1. **Points on guest credit**: wait until the bill is paid (suggested), or count at once?
2. **Alcohol**: may it earn points (suggested: yes), and may rewards be used on it (suggested: no)?
3. **Split bills**: points for each guest who pays (suggested), or all to one guest?
4. **Is the reward the same for companies** with an account, such as a dental office with weekly lunches? (Suggested: yes.)
5. **Staff's own meals**: may staff earn points? (Suggested: no points on a bill with a staff meal discount.)
6. **Online orders**: they are paid at pickup, so points can be earned at the till then. Is that enough for now? (Suggested: yes.)
7. **Should using points need more than a phone number**, such as a PIN the guest chooses? (Suggested: no, ask for the name.)
8. **Do your books follow GAAP?** Your accountant can say. It decides whether the month-end entry in §11 is needed.

## Sources

[New York: customer loyalty cards (ST-145)][ny] · [BDO: loyalty programs under ASC 606][bdo]. Read as search summaries on 2026-12-25, not
checked with an accountant.

[ny]: https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/customer_loyalty_cards.htm
[bdo]: https://www.bdo.com/insights/industries/restaurants/asc-606s-impact-on-loyalty-programs-redemption-is-key
