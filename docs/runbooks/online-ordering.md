# Runbook: online ordering incidents

Online orders are pay at pickup and nothing is charged online, so the worst a fault can do is lose or delay an order.

**A restaurant is overwhelmed, or its kitchen is down.** Staff press Pause (15 / 30 / 60 minutes) on the terminal or in
HQ `/online-orders`, and the storefront says ordering is paused. To stop it for longer, unpublish the storefront in HQ.

**Spam orders.** What already stops them:

- checkout needs a passed Cloudflare Turnstile check;
- an address may check out 10 times in 10 minutes per storefront;
- a phone number may have 2 orders waiting and place 6 a day at one location;
- orders nobody accepts expire after 10 minutes.

Staff reject orders they don't recognise. If it continues, pause or unpublish the storefront, and switch the Turnstile
widget to "Interactive" in Cloudflare.

**Cloudflare Turnstile is down.** Checkout answers 503 `HUMAN_CHECK_UNAVAILABLE` ("try again in a moment"), while menus
and quotes keep working. Wait it out. Do **not** set `HUMAN_CHECK=fake` in production: the API then turns online
checkout off entirely.

**The storefront says "Online ordering isn't available here right now".** That is `closedReason: 'unavailable'`: the
API runs in production without a working human check (`TURNSTILE_SECRET_KEY` missing, or `HUMAN_CHECK=fake`), and it
logs "Online checkout is off" when it starts. Set the key and restart.

**A Relay venue's storefront says its system is offline.** Its Relay hasn't been seen for 2 minutes. Check the venue's
internet connection and the venue PC (docs/venue-pc-setup.md). The storefront reopens by itself.

**Guests get no e-mails.** E-mail is optional and never blocks an order. To find out why:

1. Check `RESEND_API_KEY` and `MAIL_FROM`. Without them the API only logs a masked address; nothing is sent.
2. Look at `online_order_mails` rows with `status = 'failed'`: `error` holds the provider's status code.

Failed mails are not retried.

**A guest asks for their details to be deleted.** They are deleted automatically 90 days after the order. To do it
sooner, as the schema owner, make the change the retention job makes, to that one order (`online/retention.ts`):

- the name becomes "Guest";
- the phone becomes '';
- the e-mail, the note and the line notes are cleared;
- `anonymised_at` is set (the trigger allows exactly that);
- the POS order's note and line notes are cleared too.
