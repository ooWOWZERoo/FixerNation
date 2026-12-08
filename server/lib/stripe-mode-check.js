// Is this server ready to take REAL card payments? (docs/reference/stripe-go-live-runbook.md)
// Pure rules over what the server is configured with and, optionally, what Stripe says about the account and its webhook endpoints, so they are tested without
// Stripe. scripts/check-stripe-mode.js gathers the facts and prints the answer. Nothing here ever returns, logs or prints a key, a signing secret or an id: only
// "live" or "test", yes or no, public URLs and event names.

const WEBHOOK_PATH = '/api/checkout/webhook';
// Without these the site cannot do its job: the first creates the purchase, the other two raise the staff "needs review" flag for a refund or a dispute.
const REQUIRED_EVENTS = ['checkout.session.completed', 'charge.refunded', 'charge.dispute.created'];
const PRODUCTION_HOST = 'fixernationeducation.com';

function keyMode(key) {
  const k = String(key || '').trim();
  if (!k) return 'missing';
  if (/^(sk|rk)_live_/.test(k)) return 'live';
  if (/^(sk|rk)_test_/.test(k)) return 'test';
  return 'unknown';
}

// input: { secretKey, webhookSecret, siteUrl, account?, endpoints? }
//   account   = { charges_enabled, payouts_enabled, details_submitted, country }  (from Stripe, when asked)
//   endpoints = [{ url, status, livemode, enabled_events: [...] }]                  (from Stripe, when asked)
// Returns { mode, ready, problems: [...], notes: [...] }. `ready` means no problems; it is not a promise that a payment will succeed.
function assess(input) {
  const i = input || {};
  const problems = [], notes = [];
  const mode = keyMode(i.secretKey);

  if (mode === 'missing') problems.push('STRIPE_SECRET_KEY is not set, so every card payment fails.');
  else if (mode === 'test') problems.push('STRIPE_SECRET_KEY is a TEST key (sk_test_...): real cards are declined and no money moves. It must be the live key (sk_live_... or rk_live_...).');
  else if (mode === 'unknown') problems.push('STRIPE_SECRET_KEY does not look like a Stripe secret key (it should start sk_live_ or rk_live_).');

  const ws = String(i.webhookSecret || '').trim();
  if (!ws) problems.push('STRIPE_WEBHOOK_SECRET is not set, so Stripe\'s payment confirmations are rejected and no purchase is created after a card payment.');
  else if (!/^whsec_/.test(ws)) problems.push('STRIPE_WEBHOOK_SECRET does not look like a webhook signing secret (it should start whsec_). Use the one for the LIVE endpoint.');

  let siteUrl = null;
  try { siteUrl = new URL(String(i.siteUrl || '')); } catch { /* handled below */ }
  if (!siteUrl) problems.push('SITE_URL is not set to a real address, so Stripe would send buyers back to the wrong page.');
  else {
    if (siteUrl.protocol !== 'https:') problems.push('SITE_URL is not https, so Stripe would send buyers back to an insecure or wrong address.');
    if (siteUrl.hostname !== PRODUCTION_HOST) notes.push(`SITE_URL is ${siteUrl.hostname}, not ${PRODUCTION_HOST}. Fine for a test server, wrong for the live site.`);
    if (siteUrl.pathname !== '/' && siteUrl.pathname !== '') problems.push('SITE_URL must be just the address, with no path (no trailing path after the host).');
  }

  if (i.account) {
    const a = i.account;
    if (!a.details_submitted) problems.push('The Stripe account has not finished its activation details (details_submitted is false).');
    if (!a.charges_enabled) problems.push('The Stripe account cannot take charges yet (charges_enabled is false). Finish activation in the Stripe dashboard.');
    if (!a.payouts_enabled) problems.push('The Stripe account cannot pay out yet (payouts_enabled is false): payments would be taken but not reach your bank. Add or verify the bank account in Stripe.');
    if (a.country) notes.push(`Stripe account country: ${a.country}.`);
  }

  if (Array.isArray(i.endpoints)) {
    const expected = siteUrl ? `${siteUrl.origin}${WEBHOOK_PATH}` : null;
    const mine = i.endpoints.filter((e) => expected && String(e.url || '').replace(/\/$/, '') === expected);
    if (!mine.length) problems.push(`No webhook endpoint in this Stripe mode points to ${expected || 'the site'}. Add one in Developers, Webhooks (in LIVE mode) with the three events: ${REQUIRED_EVENTS.join(', ')}.`);
    else {
      const good = mine.filter((e) => e.status === 'enabled');
      if (!good.length) problems.push('The webhook endpoint for this site exists but is disabled in Stripe. Enable it.');
      const withEvents = good.filter((e) => e.enabled_events && (e.enabled_events.includes('*') || REQUIRED_EVENTS.every((ev) => e.enabled_events.includes(ev))));
      if (good.length && !withEvents.length) {
        const have = new Set(good.flatMap((e) => e.enabled_events || []));
        const missing = have.has('*') ? [] : REQUIRED_EVENTS.filter((ev) => !have.has(ev));
        problems.push(`The webhook endpoint is missing events: ${missing.join(', ')}. Add them to the same endpoint.`);
      }
      if (mode === 'live' && good.some((e) => e.livemode === false)) problems.push('The webhook endpoint found belongs to TEST mode. The live key needs an endpoint created while Stripe is in LIVE mode.');
      if (mine.length > 1) notes.push(`${mine.length} endpoints point to this site. Each Stripe delivery goes to every one; keep one unless you know why there are more.`);
    }
    const others = i.endpoints.length - mine.length;
    if (others > 0) notes.push(`${others} other webhook endpoint(s) exist for different addresses (left alone).`);
  } else if (i.account === undefined) {
    notes.push('Stripe was not asked (run with --api) so the account and webhook endpoints are unchecked: only the keys and the site address were looked at.');
  }

  return { mode, ready: problems.length === 0, problems, notes };
}

module.exports = { assess, keyMode, REQUIRED_EVENTS, WEBHOOK_PATH, PRODUCTION_HOST };
