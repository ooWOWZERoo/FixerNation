// Is the server ready for REAL card payments? lib/stripe-mode-check.js and scripts/check-stripe-mode.js (docs/reference/stripe-go-live-runbook.md).
// Run:  cd server && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { assess, keyMode, REQUIRED_EVENTS } = require('../lib/stripe-mode-check');

// Key-shaped test values are put together here, never written out whole: GitHub push protection (rightly) refuses anything that looks like a Stripe key.
const pre = (a, b) => `${a}_${b}_`;
const LIVE = pre('sk', 'live'), TEST = pre('sk', 'test'), HOOK = 'whsec' + '_';
const live = { secretKey: `${LIVE}FAKEFAKEFAKE`, webhookSecret: `${HOOK}FAKEFAKEFAKE`, siteUrl: 'https://fixernationeducation.com' };
const goodAccount = { details_submitted: true, charges_enabled: true, payouts_enabled: true, country: 'US' };
const goodEndpoint = { url: 'https://fixernationeducation.com/api/checkout/webhook', status: 'enabled', livemode: true, enabled_events: [...REQUIRED_EVENTS] };

test('KEY MODE: live, restricted live, test and junk are told apart, and nothing else counts as live', () => {
  assert.equal(keyMode('sk_live_abc'), 'live'); assert.equal(keyMode('rk_live_abc'), 'live');
  assert.equal(keyMode('sk_test_abc'), 'test'); assert.equal(keyMode('rk_test_abc'), 'test');
  assert.equal(keyMode(''), 'missing'); assert.equal(keyMode(undefined), 'missing');
  for (const junk of ['pk_live_abc', 'live', 'whsec_x', 'sk_livex']) assert.equal(keyMode(junk), 'unknown', junk);
});

test('TEST KEY: today\'s production state (a test key) is NOT ready, and says why in plain words', () => {
  const r = assess({ ...live, secretKey: `${TEST}FAKE` });
  assert.equal(r.ready, false); assert.equal(r.mode, 'test');
  assert.match(r.problems.join(' '), /TEST key[\s\S]*real cards are declined/);
});

test('LIVE, KEYS ONLY: a live key with a signing secret and the real https address has no problems, and says Stripe itself was not asked', () => {
  const r = assess(live);
  assert.equal(r.ready, true); assert.equal(r.mode, 'live');
  assert.match(r.notes.join(' '), /run with --api/);
});

test('EACH MISSING PIECE IS A PROBLEM: no key, no signing secret, a wrong-shaped secret, a missing, insecure or path-carrying site address', () => {
  assert.equal(assess({ ...live, secretKey: '' }).ready, false);
  assert.match(assess({ ...live, webhookSecret: '' }).problems.join(' '), /STRIPE_WEBHOOK_SECRET is not set/);
  assert.match(assess({ ...live, webhookSecret: `${LIVE}oops` }).problems.join(' '), /should start whsec_/);
  assert.equal(assess({ ...live, siteUrl: '' }).ready, false);
  assert.match(assess({ ...live, siteUrl: 'http://fixernationeducation.com' }).problems.join(' '), /not https/);
  assert.match(assess({ ...live, siteUrl: 'https://fixernationeducation.com/app' }).problems.join(' '), /no path/);
  assert.equal(assess({ ...live, siteUrl: 'https://staging.example.test' }).ready, true, 'a different host is only a note: it is a valid test server');
  assert.match(assess({ ...live, siteUrl: 'https://staging.example.test' }).notes.join(' '), /not fixernationeducation\.com/);
});

test('STRIPE ACCOUNT: charges, payouts and activation must all be on', () => {
  assert.equal(assess({ ...live, account: goodAccount, endpoints: [goodEndpoint] }).ready, true);
  assert.match(assess({ ...live, account: { ...goodAccount, charges_enabled: false }, endpoints: [goodEndpoint] }).problems.join(' '), /cannot take charges/);
  assert.match(assess({ ...live, account: { ...goodAccount, payouts_enabled: false }, endpoints: [goodEndpoint] }).problems.join(' '), /not reach your bank/);
  assert.match(assess({ ...live, account: { ...goodAccount, details_submitted: false }, endpoints: [goodEndpoint] }).problems.join(' '), /activation details/);
});

test('WEBHOOK ENDPOINT: must exist for this site, be enabled, be a LIVE one, and carry all three events (naming the missing ones)', () => {
  const run = (endpoints) => assess({ ...live, account: goodAccount, endpoints });
  assert.equal(run([goodEndpoint]).ready, true);
  assert.equal(run([{ ...goodEndpoint, enabled_events: ['*'] }]).ready, true, 'all events counts');
  assert.match(run([]).problems.join(' '), /No webhook endpoint[\s\S]*checkout\.session\.completed/);
  assert.match(run([{ ...goodEndpoint, url: 'https://other.example/api/checkout/webhook' }]).problems.join(' '), /No webhook endpoint/);
  assert.match(run([{ ...goodEndpoint, status: 'disabled' }]).problems.join(' '), /disabled/);
  const partial = run([{ ...goodEndpoint, enabled_events: ['checkout.session.completed'] }]).problems.join(' ');
  assert.match(partial, /missing events: charge\.refunded, charge\.dispute\.created/);
  assert.doesNotMatch(partial, /missing events:[^.]*checkout\.session\.completed/);
  assert.match(run([{ ...goodEndpoint, livemode: false }]).problems.join(' '), /belongs to TEST mode/);
  assert.match(run([{ ...goodEndpoint, url: goodEndpoint.url + '/' }]).problems.length ? '' : 'trailing slash ok', /ok/, 'a trailing slash is the same endpoint');
  const two = run([goodEndpoint, { ...goodEndpoint }, { ...goodEndpoint, url: 'https://elsewhere.example/hook' }]);
  assert.equal(two.ready, true); assert.match(two.notes.join(' '), /2 endpoints point to this site/); assert.match(two.notes.join(' '), /1 other webhook/);
});

test('THE SCRIPT: prints a verdict from the environment, exits 1 when not ready and 0 when ready, and never prints a key or a secret', () => {
  const script = path.join(__dirname, '..', 'scripts', 'check-stripe-mode.js');
  const run = (env) => spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const SECRET = `${TEST}SuperSecretValue1234567890`, WH = `${HOOK}AnotherSecretValue0987654321`;
  const bad = run({ STRIPE_SECRET_KEY: SECRET, STRIPE_WEBHOOK_SECRET: WH, SITE_URL: 'https://fixernationeducation.com' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /Key mode:\s+TEST/); assert.match(bad.stdout, /NOT READY/);
  for (const out of [bad.stdout, bad.stderr]) { assert.ok(!out.includes('SuperSecretValue'), 'the key never appears'); assert.ok(!out.includes('AnotherSecretValue'), 'the signing secret never appears'); }
  const good = run({ STRIPE_SECRET_KEY: `${LIVE}AlsoSecretValue1234567890`, STRIPE_WEBHOOK_SECRET: WH, SITE_URL: 'https://fixernationeducation.com' });
  assert.equal(good.status, 0); assert.match(good.stdout, /READY/); assert.ok(!good.stdout.includes('AlsoSecretValue'));
});

test('THE SCRIPT WRITES NOTHING: it has no database call and no write call to Stripe', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'check-stripe-mode.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'lib', 'stripe-mode-check.js'), 'utf8');
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE)\b/);
  assert.doesNotMatch(src, /\.(create|update|del|cancel|refund|capture)\(/, 'only retrieve and list');
  assert.match(src, /accounts\.retrieve\(\)/); assert.match(src, /webhookEndpoints\.list\(/);
});
