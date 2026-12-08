# Taking real card payments: Stripe go-live runbook

Written 2026-12-08. **Status: production was in Stripe TEST mode until the owner switched it live on 2026-12-08** (the check said READY and a session made through the live site had a `cs_live_` id). Parts A to C are done; **part D (one real payment and a full refund) is still to do.** This document stays as the record of how it was done and as the procedure for re-checking or rolling back. Before the switch, a session made on the live site had an id starting `cs_test_` and real cards were declined. The code needs no change to go live: it only reads two settings from `server/.env`. This runbook is what to do, in order, who does it, how to prove it worked, and how to undo it. Nothing in it can be done by Claude: it needs the Stripe account and the cPanel Terminal, and Claude never handles a Stripe key.

Who: **the person with access to the Stripe account** (the owner said on 2026-11-15 they had no Stripe access, so this may be someone else) for part A, and **the owner in the cPanel Terminal** for parts B to D.

## What the site does with Stripe (so you know what you are switching)

- Card only, US dollars. Prices come from the site's own price list at checkout time (`price_data`), so **nothing has to be created in Stripe's product catalogue**.
- Paths that charge a card: the cart, `licenses.html` (per-seat and trial products) and the **Card** tab on a quote's accept page. Purchase orders never touch Stripe.
- Stripe sends the site a **webhook** when a payment completes; only then does the site create the purchase, the seats and the set-up email. If the webhook fails, a customer can be charged and get nothing. That is the one thing to prove in part D.
- Two more events raise a staff "needs review" flag (Customer Hub > Review refunds): a refund and a dispute. **Nothing refunds, revokes a license or changes a label automatically**; staff decide.

## Decide first (these are yours, not code)

1. **The legal pages are drafts.** `terms.html`, `refund-policy.html` and `privacy-policy.html` have not been read by a lawyer (`docs/BACKLOG.md`, "Legal pages"). Taking real money under unreviewed terms is a business risk you may accept or not.
2. **Stripe's own checkout page has no "I agree to the Terms" box**; the Terms line shows on our cart only. Adding a Terms link on Stripe's page is a setting in the Stripe dashboard (part A, step 5).
3. **Fees and refunds.** Stripe keeps its fee on a refunded payment (about 2.9% plus 30 cents on a US card), so each refund costs a little.
4. **Sales tax** is not calculated by the site or by Stripe Tax. If you need to charge it, that is a separate piece of work.

## A. In Stripe (account owner), in LIVE mode

1. The account is **activated**: business details, the bank account for payouts, and identity checks done. (The check script in part B reads this back for you: "details submitted", "charges on", "payouts on".)
2. Switch the dashboard to **Live mode** (the toggle in the top bar) before every step below. Keys and webhooks made in Test mode do not work for real money.
3. **Secret key.** Developers, API keys, copy the live **Secret key** (starts `sk_live_`). Keep it out of email, chat and this repository. A restricted key is safer but must be tried in test mode first (the site calls Checkout Sessions create and list); use the standard secret key unless you have tested a restricted one.
4. **Webhook endpoint.** Developers, Webhooks, Add endpoint:
   - URL: `https://fixernationeducation.com/api/checkout/webhook`
   - Events: `checkout.session.completed`, `charge.refunded`, `charge.dispute.created` (all three; the last two are the ones open since 2026-11-16)
   - After saving, reveal the endpoint's **Signing secret** (starts `whsec_`). It belongs to THIS endpoint only. If an older live endpoint to the same URL exists, edit it to carry the three events instead of adding a second.
5. Settings worth setting now: public business name and support email, the statement descriptor customers see on their card, receipts ("email customers for successful payments"), your logo and colours, and, if you want a Terms link on Stripe's page, the terms of service URL under the checkout settings.

## B. On cPanel (owner), in the cPanel Terminal

**1. Back up the current settings OUTSIDE the repository** (the repository is public and only `server/.env` is ignored by git; a copy inside the project could be committed by mistake):

```bash
cd /home/fixernat/repositories/fixernation/server && mkdir -p /home/fixernat/backups && cp .env /home/fixernat/backups/env-before-stripe-live-$(date +%Y%m%d) && chmod 600 /home/fixernat/backups/env-before-stripe-live-$(date +%Y%m%d) && ls -l /home/fixernat/backups | grep env-before
```

**2. Put in the live key and the live signing secret.** This asks for each value without showing it, and never prints them:

```bash
cd /home/fixernat/repositories/fixernation/server && read -r -s -p "Live secret key (sk_live_...): " K && echo && read -r -s -p "Live webhook signing secret (whsec_...): " W && echo && sed -i "s|^STRIPE_SECRET_KEY=.*|STRIPE_SECRET_KEY=$K|; s|^STRIPE_WEBHOOK_SECRET=.*|STRIPE_WEBHOOK_SECRET=$W|" .env ; unset K W ; grep -c "^STRIPE_SECRET_KEY=sk_live_\|^STRIPE_SECRET_KEY=rk_live_" .env ; grep -c "^STRIPE_WEBHOOK_SECRET=whsec_" .env
```

Both numbers at the end should be `1`. If either is `0`, the line was missing from `.env` or the value was mistyped; stop, restore from the backup (part E) and tell Claude what you saw (the numbers only, never the values).

**3. Restart the Node app** (cPanel, Setup Node.js App, Restart). The old keys stay in memory until you do.

**4. Run the read-only check** (it asks Stripe, read only, whether the account can take charges and pay out and which webhook endpoints it has, and prints no keys or ids):

```bash
source /home/fixernat/nodevenv/repositories/fixernation/server/24/bin/activate && cd /home/fixernat/repositories/fixernation/server && node scripts/check-stripe-mode.js --api
```

You want `Key mode: LIVE`, `charges on`, `payouts on`, one webhook line for the site with `live` and 3 or more events, and the last line `READY`. Anything under `NOT READY` is written in plain words; fix it and run it again. Paste the output to Claude (it holds no secrets).

## C. Prove it with Claude (no money moves)

Tell Claude "check Stripe". Claude makes **one** unpaid Checkout Session through the live site with a fake `@example.com` address (the same probe as 2026-12-08; nothing is saved in the database and the session expires by itself in 24 hours) and reads its id prefix: `cs_live_` means live. It needs your yes first, because it creates an object in your Stripe account.

## D. Prove it with one real payment (about 15 minutes)

1. On the live site buy the **lowest-priced item you sell** (for example the single-seat product on `licenses.html`) with **your own card**, using the email `stripe-live-test@example.com` (a test address: the CRM, counts and reports already leave `@example.com` out, and no email reaches anyone).
2. **Expect:** the site's success page; in Stripe, Payments shows it as **Succeeded**; in Stripe, Developers, Webhooks, your endpoint shows the delivery with a **200**; in the site's admin, Orders shows a **paid** purchase with its seat(s).
3. **If the payment succeeded but there is no purchase,** the webhook failed. In Stripe open the delivery, read the response (a `400 Webhook Error` means the signing secret is the wrong one: it must be the LIVE endpoint's), fix the secret as in B2, restart, and press **Resend** on the delivery in Stripe. Stripe also retries on its own for up to three days.
4. **Now refund it in full** in the Stripe dashboard. Within a minute the Customer Hub, Review refunds, shows a flag for that purchase, and the sales alert email arrives. That proves the refund event works. (You lose Stripe's fee on this payment; that is the cost of the test.)
5. **Tell Claude it is done.** The test purchase stays in the database and in the admin lists as a paid order, so Claude cleans it up with you (a purchase that owns seats cannot just be deleted from a contact page). Do not buy anything else under that address until then.

## E. Undo

If anything goes wrong and you want test mode back: restore the settings and restart the Node app.

```bash
cd /home/fixernat/repositories/fixernation/server && ls /home/fixernat/backups | grep env-before-stripe-live
```

Copy the newest name that lists, then:

```bash
cd /home/fixernat/repositories/fixernation/server && cp /home/fixernat/backups/env-before-stripe-live-YYYYMMDD .env
```

(use the real name from the list), restart the Node app, and run the check script again: it must say `Key mode: TEST`. Payments already taken in live mode stay in Stripe and are refunded there.

## After go-live

- **Never run the Playwright end-to-end suite against the live site** once live keys are in. It makes real checkout sessions and pending purchases with test cards that live mode declines. It runs on the local throwaway stack with test keys only (`tests/howto/stack.sh`).
- **Never put a Stripe key in a chat, an email, a ticket or the repository.** The key is only in `server/.env` on the host.
- Turn on Stripe's own email for failed webhook deliveries (Developers, Webhooks, your endpoint), so a stuck confirmation reaches you before a customer writes in.
- A refund or dispute does not take anything away from the customer on its own. The staff flag exists so a person decides; see the punch list item G21.
- Re-run `node scripts/check-stripe-mode.js --api` after any change to keys, the site address or the webhook, and any time card payments look wrong.

## What this runbook does not cover

Sales tax; a Terms agreement box on Stripe's page beyond the dashboard setting in A5; automatic refunds or revocation; the lawyer review of the legal pages; the membership checkout (a separate, effectively unused path that also uses Stripe when keys exist).
