require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

// Is this server ready to take REAL card payments? Read only. Run it on cPanel before and after the Stripe live switch (docs/reference/stripe-go-live-runbook.md).
//
//   node scripts/check-stripe-mode.js          looks at the server's settings only (key type, signing secret, site address). Calls nothing.
//   node scripts/check-stripe-mode.js --api    also asks Stripe, read only, whether the account can take charges and pay out, and which webhook endpoints it has
//
// It never prints a key, a signing secret or an id, and it never creates, changes or deletes anything in Stripe or in the database. Exit code 0 = no problems found,
// 1 = problems found (listed), 2 = the check itself could not run.
const { assess, keyMode } = require('../lib/stripe-mode-check');

async function main() {
  const askStripe = process.argv.includes('--api');
  const input = { secretKey: process.env.STRIPE_SECRET_KEY, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET, siteUrl: process.env.SITE_URL };

  if (askStripe && keyMode(input.secretKey) !== 'missing') {
    const Stripe = require('stripe');
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    try {
      const a = await stripe.accounts.retrieve();
      input.account = { charges_enabled: !!a.charges_enabled, payouts_enabled: !!a.payouts_enabled, details_submitted: !!a.details_submitted, country: a.country || null };
    } catch (err) {
      console.log(`Could not read the Stripe account (${err.type || 'error'}). A restricted key may not be allowed to; the other checks still ran.`);
    }
    try {
      const list = await stripe.webhookEndpoints.list({ limit: 100 });
      input.endpoints = list.data.map((e) => ({ url: e.url, status: e.status, livemode: !!e.livemode, enabled_events: e.enabled_events || [] }));
    } catch (err) {
      console.log(`Could not list the webhook endpoints (${err.type || 'error'}). Check them by hand in Stripe, Developers, Webhooks.`);
    }
  }

  const r = assess(input);
  console.log('Stripe go-live check (read only)');
  console.log(`  Key mode:        ${r.mode.toUpperCase()}`);
  console.log(`  Signing secret:  ${/^whsec_/.test(String(input.webhookSecret || '').trim()) ? 'set' : 'NOT set or wrong shape'}`);
  console.log(`  Site address:    ${input.siteUrl || 'NOT set'}`);
  if (input.account) console.log(`  Account:         details ${input.account.details_submitted ? 'submitted' : 'NOT submitted'}, charges ${input.account.charges_enabled ? 'on' : 'OFF'}, payouts ${input.account.payouts_enabled ? 'on' : 'OFF'}`);
  if (input.endpoints) input.endpoints.forEach((e) => console.log(`  Webhook:         ${e.url} (${e.status}, ${e.livemode ? 'live' : 'test'}) events: ${e.enabled_events.includes('*') ? 'all' : e.enabled_events.length}`));
  r.notes.forEach((n) => console.log(`  Note: ${n}`));
  if (r.ready) console.log('\nREADY: nothing found that stops real card payments.' + (askStripe ? '' : ' (Run with --api to also check the Stripe account and webhook.)'));
  else { console.log('\nNOT READY:'); r.problems.forEach((p) => console.log(`  - ${p}`)); }
  process.exit(r.ready ? 0 : 1);
}

main().catch((err) => { console.error('The check could not run:', err.message); process.exit(2); });
