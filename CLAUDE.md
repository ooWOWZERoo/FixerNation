# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Fixer Nation Education (fixernationeducation.com) — Node/Express + MariaDB backend, plain HTML/CSS/vanilla JS frontend, deployed on Hosting.com/cPanel. See `PROJECT.md` for architecture/feature overview and `CHANGELOG.md` for release history.

## Commands

```bash
# Development (from server/)
npm start          # node app.js
npm run dev        # node --watch app.js (auto-restart on file change)

# Database (from server/)
npm run db:migrate # node scripts/migrate.js  — CREATE TABLE IF NOT EXISTS for all tables
npm run db:seed    # node scripts/seed.js     — seed reference data (run after migrate)
```

On **cPanel Terminal** (production) `node`/`npm` are not on PATH — activate the nodevenv first (see Deploy workflow). The MariaDB database `fixernat_fixernation` (~66 MB) lives on the same cPanel account as the site (`DB_HOST=127.0.0.1` means the server itself); a dev machine has no copy, so verify against production with `curl` and a cookie jar, using `@example.com` emails and fake school domains, and clean up. `SCHEMA.md` documents the schema.
## Architecture

### Server (`server/`)

`app.js` loads all route modules and mounts them at `/api/*`. The two body-parser rules are load-order sensitive: `express.raw()` for `/api/checkout/webhook` must be registered before `express.json()` (Stripe signature check needs the raw body).

`server/lib/` holds shared utilities — extract there when two route files would otherwise need to require each other (circular requires bite). Key ones: `mailer.js` (all transactional email), `access.js` (`getSiteUser`, `hasActiveLicense`, `isLinkedParent`), `settings.js` (`getSetting`), `automations.js` (`fireAutomation` — single call site for auto-emails), `session-tokens.js` (all JWT signing), `site-tokens.js` (verify/reset tokens), `campaign-tracking.js` (open pixel, link clicks, bounce classification), `rate-limit.js`, `upload-safety.js`, `standards.js`.

`server/db/pool.js` exports a `mysql2/promise` pool (connectionLimit 10, `dateStrings: true`). Queries follow this pattern everywhere:
```js
const [rows] = await pool.query('SELECT ...', [params]);
const [[row]] = await pool.query('SELECT ... LIMIT 1', [id]);
```

### Two separate auth systems — never mix them

| | Admin auth | Site-user auth |
|---|---|---|
| Cookie name | `fn_session` | `fn_user_session` |
| Middleware | `requireAuth` (`middleware/auth.js`) | `requireSiteAuth` (`routes/site-auth.js`) |
| Identity | Several `admin_users` accounts, all with full access (no roles yet; CRM roles are planned: `docs/reference/sales-crm-update-requirements.md`) | Teachers / consumers who sign up on the site |
| Used in | All `admin-*.html` pages, all `requireAuth` routes | Public-facing `/api/site-auth/*`, membership, curriculum access |

**All three session types are signed with the same `SESSION_SECRET`, so they are separated by a JWT `aud` claim, not just by cookie name** (an attacker controls their own cookie jar — without `aud`, a free site-user's token pasted into `fn_session` passed `requireAuth` as admin). Every sign/verify goes through `server/lib/session-tokens.js` (`signSession(kind, …)` / `verifySession(kind, …)`, kinds `admin` / `site` / `student` / `msLink`). **Never call `jwt.sign`/`jwt.verify` directly.** `requireAuth` additionally confirms the admin row still exists. `getAuthUser(req)` returns the admin user if the `fn_session` cookie is valid. `getSiteUser(req)` returns the site user from `fn_user_session`. A licensed teacher accessing curriculum uses `getSiteUser` + `hasActiveLicense` — never `getAuthUser`.

### Database schema changes

`server/db/schema.sql` is the source of truth for fresh installs (all `CREATE TABLE IF NOT EXISTS`). `scripts/migrate.js` runs it.

For changes to **existing** tables: write a one-off idempotent script following the `server/scripts/alter-*.js` pattern — check `information_schema.COLUMNS` or `TABLES` before altering, catch and skip `ER_DUP_FIELDNAME`. The growing `seed-user-groups.js` script now consolidates many of these migrations and is safe to re-run. Always update `schema.sql` too so it stays current for fresh installs.

### Cron scripts (`server/scripts/`)

`send-membership-reminders.js` and `send-morning-boost-email.js` run via cPanel Cron Jobs every 5 minutes. Each script is fully self-contained: it loads `.env`, creates its own DB pool, does work, and closes the pool. Scripts check conditions (time window, already-sent guards) so running every 5 minutes is idempotent.

`backup-nightly.js` (cron 2:30 AM, see `setup-cron-jobs.sh`) is the nightly backup: database dump plus uploads except `.mp4`, written to `/home/fixernat/backups/` (never inside `public_html`). It prints a status to `last-success.json`; see PROJECT.md. Don't add the videos to it: the plan has about 5 GB of free disk.

### Frontend

No build step. All public pages are flat HTML files with inline `<style>` and `<script>` blocks. Shared JS files loaded via `<script src="...">`:

- `admin-common.js` / `admin-common.css` — shared by all `admin-*.html` pages. **Cache-busted as `?v=N`** — bump `N` in every admin HTML file whenever either one changes (grep `admin-common.js?v=` to find all references).
- `site-auth.js` — login/signup modal, auth-state nav rendering, used on every public page.
- `cart.js` — localStorage cart helper used on every public page with a shopping element.
- `fonts.css` — the only font source (self-hosted in `assets/fonts/`, `?v=1`); **never link Google Fonts or a CDN script** on any page (student IPs would leak to a third party; `server/test/self-hosted-assets.test.js` fails). PDF.js lives in `vendor/pdfjs/`.

**Escaping rule (admin pages especially):** anything that originated outside the admin's own keyboard — public form fields, newsletter signups, analytics beacons, signup names/emails, student display names — must go through `fnEscape()` (`admin-common.js`) before it's interpolated into `innerHTML` or an attribute. Never put such data inside an inline `onclick="fn('${...}')"` string: HTML-escaping doesn't help there (`&#39;` decodes back to `'` before the JS runs). Put it in a `data-` attribute (`data-v="${fnEscape(x)}" onclick="fn(this.dataset.v)"`).

Public pages write `credentials: 'include'` on every `fetch()` to send the `fn_user_session` cookie. Admin pages rely on the `fn_session` cookie the same way.

CSS variables are defined in `admin-common.css` for admin pages. Public pages define their own `:root` variables inline. The brand palette: `--teal: #164F4A`, `--teal-dark: #0E3733`, `--coral: #F26B4D`, `--coral-dark: #D9502F`, `--gold: #EBA657`, `--cream: #FBF5EC`, `--ink: #2A2420`, `--ink-soft: #6B5F55`. Note: `--muted` and `--border-light` are **not** defined in public pages — never use them there.

## Environment variables

Required in `server/.env`:

```
PORT=3001
SESSION_SECRET=          # long random string, required at startup

DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=
DB_PASSWORD=
DB_NAME=

SMTP_HOST=               # cPanel mailbox relay
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=               # full email address of the mailbox
SMTP_PASSWORD=

SITE_URL=https://fixernationeducation.com
UPLOADS_DIR=./uploads                    # dev; production uses absolute path
UPLOADS_URL_PREFIX=/uploads/

SERVE_STATIC=true        # dev only — production has Apache serve static files

STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

ELEVENLABS_API_KEY=      # not yet live; blocks Morning Boost voice-over

MS_OAUTH_CLIENT_ID=      # not yet live; blocks "Continue with Microsoft" site-user sign-in
MS_OAUTH_CLIENT_SECRET=
MS_OAUTH_REDIRECT_URI=   # must exactly match the redirect URI registered in Azure, e.g. https://fixernationeducation.com/api/site-auth/microsoft/callback
```

## Microsoft sign-in (Entra ID / Azure AD)

"Continue with Microsoft" for any `site_users` account (`/microsoft/start|callback|confirm` in `routes/site-auth.js`, `lib/microsoft-oauth.js`). **Live in production** since mid-Oct 2026; `isConfigured()` guards the routes. Hard rules: match returning users by `microsoft_oid` only and **never trust the email Microsoft reports** (tenant admins set `mail`); a first-time sign-in emails a confirm link to `microsoft-confirm.html`, whose **button** POSTs (never a GET that acts — mail scanners prefetch links); `password_hash` is nullable, so guard `bcrypt.compare`; the Entra app registration must stay multi-tenant. Detail: `docs/reference/microsoft-signin.md`.
## Admin navigation and Mission Control visual system

`admin-nav.js` renders the sidebar for the admin workspace pages from one `SECTIONS` array (groups: Sales, Support, Schools & Partners, Content, Marketing & CRM, Community, Reports; Mission Control pinned; Settings/View Site/Log Out in the footer). `admin-shell.js` renders the page header, page finder, mobile drawer and page intros (it moves heading nodes, never clones them; don't put shell code in `admin-common.js`, which public pages also load). Visual direction: `.interface-design/system.md`. Bump the `?v=N` cache version on every exact admin HTML reference when a shared asset changes. Current: admin-common.css v23, admin-nav.js v41, admin-shell.js v13, crm-common.js v5, crm-common.css v3, crm-panels.js v7, admin-common.js v18, site-auth.js v12, footer.js v18, nav.js v23, school-admin-nav.js v29, district-admin-nav.js v16 (don't match school-admin/district-admin assets by accident).
**Admin pages that show student names must use the idle lock** (`admin-privacy-lock.js`, setting `admin_privacy_lock_minutes`, default 5): wipe the names from the page after the idle time and reload them on "Show them again". The Classrooms & Parents page (`admin-support-classrooms.html`, the only admin page with student names) does this; Account Lookup shows none. All support tools sit in the **Support** sidebar group (Inbox, Account Lookup, Classrooms & Parents, Errors, Help Content) with one tab strip from `admin-shell.js`; design and matrix: `docs/reference/support-consolidation-requirements.md`. Staff lookups of student data are written to `school_audit_log` by id. Student PIN lockouts live in `lib/pin-lockout.js` (in memory).

**Error capture** (`error-capture.js`, `lib/client-errors.js`, table `client_errors`, 30-day retention, staff read it on the Support Inbox Errors tab): never add an IP address, a query string or `#` fragment, a request or response body, a cookie, a full email address or any student identifier to a report; a browser may write only `js_error`, `promise_rejection` and `failed_request`, and who is reporting comes from cookies, never from the body. New pages students use must load `error-capture.js` (the shared nav scripts already do for everything else).

## Deploy workflow

Commit → push to GitHub (`github.com/ooWOWZERoo/FixerNation` — **public repo, never commit real PII or secrets**) → user runs the following in cPanel's browser Terminal.

**Every command block given to the user for manual execution must start with an explicit `cd /full/absolute/path` — never a bare relative command, never `~` shorthand, never an assumption that the shell is already in the right directory.** The user has asked for this repeatedly. This applies to every step below, including `rsync` (both the source and destination paths) — write out `/home/fixernat/...` in full, not `~/...`, even though `~` happens to resolve the same way on this account.

**Git credentials:** since 2026-11-03 the `origin` remote is **SSH** (`git@github.com:ooWOWZERoo/FixerNation.git`), using the key `/Users/john.shaw/.ssh/id_ed25519_fixernation` (loaded into the macOS keychain; config in `/Users/john.shaw/.ssh/config`). Earlier, HTTPS with a personal access token kept expiring and gave `403` on `git push` four times, so don't go back to tokens. If a push ever fails, run `ssh -T git@github.com` from the user's terminal first (it should say "Hi ooWOWZERoo!"). **Claude's Bash tool cannot push to GitHub directly** (no keys or prompts in its shell) — always commit from the Bash tool, then instruct the user to complete step 1 below before any cPanel step.

1. **Push to GitHub** (run on your local Mac terminal — not cPanel):
   ```bash
   git push
   ```
   Do not proceed to cPanel until this succeeds. A cPanel `git pull` will return "Already up to date" if this step is skipped.

2. **Pull:**
   ```bash
   cd /home/fixernat/repositories/fixernation && git pull
   ```

3. **Sync static files to `public_html`:**
   ```bash
   cd /home/fixernat/repositories/fixernation && \
   rsync -av --delete \
     --exclude='.git' \
     --exclude='.gitignore' \
     --exclude='*.md' \
     --exclude='server' \
     --exclude='api' \
     --exclude='uploads' \
     --exclude='tests' \
     --exclude='docs' \
     --exclude='deploy.sh' \
     --exclude='.interface-design' \
     --exclude='mission-control-static-files.txt' \
     /home/fixernat/repositories/fixernation/ /home/fixernat/public_html/
   ```
   `api/` is cPanel-generated proxy glue (not in git). `uploads/` holds real uploaded files (not in git). Excluding both from `--delete` is intentional — they must never be wiped. `tests`, `docs`, `deploy.sh`, `.interface-design` and `mission-control-static-files.txt` are repo internals that used to be copied into the web root and served publicly (test code with a hard-coded test password, internal scripts); they're excluded now, and `.htaccess` also blocks those paths. **`--exclude` only protects a path from `--delete` — it does not remove copies already sitting in `public_html`.** Those need a one-time manual cleanup (delete `public_html/tests`, `docs`, `deploy.sh`, `ads.db`, `.interface-design`, and the stale `public_html/server` tree if it is not the live Node app root — check cPanel → Setup Node.js App first). **Never add `--delete-excluded`** — it deletes every excluded path found on the destination, including `api/` and `uploads/`. This has happened once and took down all API routes until the Node app was restarted to regenerate `api/`.

4. **Activate nodevenv before any Node command — every single time:**
   ```bash
   source /home/fixernat/nodevenv/repositories/fixernation/server/24/bin/activate && \
     cd /home/fixernat/repositories/fixernation/server
   ```
   Activating in one command does **not** carry over to the next shell instruction. Always chain with `&&`. When giving deploy instructions, always include this prefix — a bare `node scripts/whatever.js` causes `bash: node: command not found`.

5. `npm install` (with prefix) if `server/package.json` changed.

6. **Restart the Node app** (cPanel → Setup Node.js App panel) if any `server/` code changed. `git pull` alone leaves old code running in memory — new routes 404 with Express's own page, not a server crash. **pm2 is not installed** on this host.

7. For schema changes to existing tables: run the one-off alter script with the nodevenv prefix (**run it before restarting the Node app** when the new code reads the column — `middleware/auth.js` and `routes/auth.js` tolerate the missing `admin_users.session_invalidated_at` column, but don't rely on that):
   ```bash
   source /home/fixernat/nodevenv/repositories/fixernation/server/24/bin/activate && \
     cd /home/fixernat/repositories/fixernation/server && \
     node scripts/alter-whatever.js
   ```
   `migrate.js` silently no-ops on existing tables.

**Every release comes with its push and deploy steps, unasked.** In the same message that says work is committed, give the full steps and the exact command blocks (push from the Mac; cPanel pull; the rsync; Node restart yes/no; alter/seed script yes/no, with its full text; `npm install` yes/no), worked out from the real delta (`git diff --name-only origin/main..HEAD`), not from habit. There is no push script: pushing is `git push` from the user's Mac. `deploy.sh` in the repo is a one-command server-side alternative (pull, rsync, and, if `server/` changed, npm install, migrate and restart), but give the explicit steps by default. Then, once the user says "deployed", check production with curl.

When giving deploy instructions after a push, always specify:
- Which HTML files to include in the `rsync` (or use the broad `rsync` above for large changes)
- Whether a seed/alter script needs to be run
- Whether a restart is needed

## Access control design rules

Write the access matrix (role × action) before building any gating endpoint, confirm it, then implement once. Never block an old access path until its replacement is proven live in production. After any security or access migration, grep the whole codebase for the old pattern (a fourth page was missed once). Server-side protection is not browser-side protection: show PDFs with PDF.js canvas rendering (`pdf-modal.js`), never iframes (they fail on iOS and with `Content-Disposition: attachment`). Example matrix and history: `docs/reference/security-and-access-rules.md`.
## Security rules (from the 2026-10-15 audit — each one closed a real hole)

- **Never call `jwt.sign`/`jwt.verify` directly** — use `server/lib/session-tokens.js` (per-type `aud`).
- **Rate limiting:** `lib/rate-limit.js` — `limiter()` for spam-prone forms, `FailureTracker` for logins; rightmost `X-Forwarded-For`; student PIN lockout (5 failures/15 min per username) is the real protection, don't loosen it.
- **Uploads:** type comes from the file's bytes (`lib/upload-safety.js`), never `Content-Type` or filename; non-admin images are re-encoded to WebP; no SVG uploads.
- **Randomness** for anything guessable (PINs, codes, tokens): `crypto.randomInt`/`randomBytes`, never `Math.random()`.
- **Public endpoints that write CRM rows** take only the fields the public form has.
- **Escaping:** `fnEscape()` in admin pages, `data-` attributes instead of data inside inline handlers; `esc()`/`safeUrl()` from `lib/mailer.js` in email HTML.
- **Second-level IDs** (`:studentId`, `:postId`) need their own scope check against the verified parent.
- **`.htaccess`:** no `<Directory>`/`<LocationMatch>`; use `RewriteRule`/`SetEnvIf`+`Header … env=`. CSP is report-only until the console is quiet. `LimitRequestBody` is a global 256 MB cap.
- **Never commit credentials**, including QA ones (public repo; QA accounts are real prod accounts) — scripts read `QA_PASSWORD`/`TEST_QA_PASSWORD` from the environment.
- **`RegExp.test()` coerces:** `typeof` check request input first (`undefined` matches `^[a-z]{8,}$`).

Why each rule exists: `docs/reference/security-and-access-rules.md`.
## Staff "view as"

A CRM Admin (action `view_as`) can open a read-only view of a teacher's, school administrator's or district administrator's screens from Account Lookup (`lib/view-as.js`, requirements and matrix: `docs/reference/help-support-tools-requirements.md` section C). Hard rules: it is a token in ONE tab's `sessionStorage` sent as `X-View-As`, never a cookie (a browser shares cookies across tabs); the gate runs before every route and also needs the same admin's live `fn_session`; GET only; **closed by default**: a route is readable in a view only if it is on the list in `lib/view-as-routes.js`, and a route is added there only after reading its handler (no student names or writing, no write even as housekeeping, nothing that records usage); the person's identity is supplied and the staff member's own cookies are removed for that request; no `Set-Cookie` ever reaches the staff browser; student-looking and credential-looking keys are scrubbed from every response; never parents, students, staff, demo or closed accounts; the reason lives in `view_as_sessions`, never in the audit log. Never add a student route to the list, and never let a view write.

## Prospect demo

One **invitation** per group (private workspace, own code, password, PIN, end time, staff-only label), started and ended by FNE staff on **Sales > Demo** (`admin-demo.html`, routes in `routes/admin-public-demo.js`) or `server/scripts/demo-invitations.js`; behind an unlisted page (`demo-welcome.html`) and the group's access code. The single shared demo it replaced was **retired in phase 5**: no on/off switch, one code or shared password exists any more, and `scripts/retire-original-demo.js` (dry run by default) removes its leftover rows and settings. Requirements, rules and phases: `docs/reference/shared-demo-workspaces-requirements.md` (the earlier design, now superseded: `shared-demo-environment-requirements.md`); staff steps: `docs/reference/shared-demo-how-to.md`. Hard rules: the server decides when the logins work (`lib/public-demo.js`: a login is open only while its workspace's invitation is open and demos are not paused, and a demo login with no workspace is never open; demo sessions carry a signed `demo` claim and `ws`, and end the moment the invitation does; lookups are cached 5 seconds and fail closed); **all email goes through `lib/mailer.js`** (a demo session can only reach staff addresses, and a test fails if any other file sends mail); demo sessions cannot download, upload, or change the shared password or PIN; invitations in a demo session may only name example.com addresses; demo logins are flagged `is_shared_demo` and `is_sales_demo`, and `lib/sales-demo.js` confines each to its own workspace's fake district and school. Confinement compares **demo kinds** (`demoKindOfDistrict` / `demoKindOfSchool` / `demoKindOfAccountId`: `sales`, `public`, `public:NN`), never one named demo district or school; a test scans for the old pattern. A workspace NN is `FNE Demo District NN`, school `wNN.public-demo.example.com`, logins `demo-<role>-NN@public-demo.example.com`, student `demo-student-NN`, `site_users.demo_workspace_id`; `scripts/seed-demo-workspaces.js` and `scripts/reset-demo-workspace.js` build and reset the pool (dry run by default); `seed-public-demo.js` and `reset-public-demo.js` are libraries that need a workspace. An invitation is in `public_demo_invitations` (`lib/public-demo-invitations.js`): ending one closes it first, then wipes and frees its workspace; a session's `ws` claim and the gate cookie's `inv` make the server ask THAT invitation on every request, failing closed; `public_demo_paused` closes all of them (`set-public-demo.js --pause|--resume`), and ending the last open invitation lifts a pause. A cron sweep runs every 10 minutes. Tickets and quotes from a group's demo carry `demo_invitation_id` (chosen by `demoOrigin()` from the server's own cookies, never from a form field), and its events and counts are per invitation (`invitationCounts`). The group's name is staff-only: never put it on a visitor-facing page, in the repository, or in a count. Account Lookup names the group behind a demo login (`groupForLogin`). `tests/e2e/shared-demo.spec.ts` runs two overlapping groups on the local stack.

## Sales demo accounts

One account per salesperson, **demo data only**, made by `server/scripts/seed-sales-demo-account.js` (dry run by default; `--apply`, `--no-email`, `--allow-existing`; run `alter-add-sales-demo-flag.js` first). It is a normal `site_users` row holding every customer role against a fake school/district — NOT an FNE admin. Confined server-side by `site_users.is_sales_demo` (`lib/sales-demo.js`): refused by community routes; school/district portals filtered to the demo school/district; teacher invitations limited to example.com, the inviter's own company domain, or (consumer providers like yahoo/gmail) only their own mailbox and `+` variants. Never point a salesperson at a real school or district. Parent access is `isLinkedParent()` (parent links), never `site_users.role`. Detail: `docs/reference/sales-demo-accounts.md`.
## State standards & Portrait of a Graduate crosswalk

Design, rules, access matrix, phases: `docs/standards-crosswalk/DESIGN.md` — read before touching. Admin page `admin-standards.html`; public page `state-standards.html`; code `lib/standards.js`, `routes/standards.js`, `routes/admin-standards.js`, `scripts/import-standards.js` (research JSON in `server/data/standards/<STATE>.json` → draft rows); tables from `alter-create-standards-crosswalk.js`. `cd server && npm test` runs the real routes on a real SQL engine (`node:sqlite`) — keep SQL portable (no `NOW()`, `ON DUPLICATE KEY`, array params). Rules that must not erode: every record has an https source and the date checked; public SQL filters `review_status = 'verified'`; editing a verified record re-drafts it; an alignment verifies only once its framework does; the public API strips reviewer `notes` (`forPublic()`); alignment is FNE's thematic mapping, never a state or CASEL endorsement; short summaries and links out, not whole documents. Claude researches and drafts but **cannot verify**. One-page sales summary: `state-onepager.html?state=XX` (public "Print a one-page summary" button on the state page; same public/preview data, shows gaps inline, auto-fits one letter page, contact page only — no public email/phone exists on the site). Admin-only preview: `state-standards.html?state=XX&preview=1` (data from `/api/admin/standards/preview/*`, drafts marked, noindex) — `buildState(code, true)` is reachable ONLY from those requireAuth routes; the public path always passes false. Lesson connections apply to every grade version of a lesson (K-5/6-8/9-12; higher-ed never shown) — see "Grade levels" in DESIGN.md. **Per-district frameworks** (district admins record their own; `lib/district-standards.js`, `routes/district-admin-standards.js`, `district-admin-standards.html`; requirements and matrix in `docs/standards-crosswalk/DISTRICT-FRAMEWORKS-REQUIREMENTS.md`): reuse the same tables via `standards_frameworks.district_id`, so **every state query must filter `district_id IS NULL`** and every district query resolves ids through the framework's `district_id` (404, never 403, for someone else's record); districts only *suggest* connections (blank rationale, private `district_note`, unverifiable until FNE writes the rationale); the sales-demo district is excluded from every public query.
## Sales CRM (Customer Hub)

Plan, access matrix, decisions D1-D14 and phases: `docs/reference/sales-crm-update-requirements.md` (read before touching anything CRM). Hard rules: the contact label is **Suspect / Prospect / Customer only** (never hot, warm or cold; a test fails if they appear), and it is separate from the email subscription `status`, a deal's stage and any score. A Customer is derived in ONE place, `lib/crm-classification.js` (paid, amount over 0, not a trial); never mark someone a Customer from an accepted quote, an invoice or a PO. The CRM never writes purchases, invoices or licenses itself (it calls the existing code, from phase 4). Older admin routes that move access or money use `requireCrmRole('<action>')` from `lib/crm-permissions.js` (works with the Hub off): admin accounts, quote edit/send, accept-for-customer; a new admin starts Read-only; `accept_token` is never returned to a browser. Open review items: `docs/reference/sales-crm-punch-list.md`. An ACCOUNT can also be marked a Customer by hand (F13: `crm_accounts.label_override`, CRM Admin only, reason and evidence required, audited, releasable, shown as "set by hand"); it never changes a purchase or the Customer rule for people and reports. Every `/api/crm/*` route is `requireAuth` plus `requireCrm('<action>')` and answers 404 while the setting `crm_v2_enabled` is not `true`; roles are `admin_users.crm_role`, never `site_users.is_fne_staff`. CRM audit rows use `CRM_ENTITY_TYPES` in `lib/audit.js` and never set `purchase_id`. Hooks into payment, invoice and quote code go through `lib/crm-hooks.js` (after the work commits, never throw). Test and QA contacts use `@example.com`, which the backfill and the counts leave out. Phase 3 rules (tasks, notes, files, meetings, checklists, Needs Attention, timeline; matrix in the requirements doc): an item belongs to exactly one subject (`lib/crm-subjects.js`) and Read-only never writes or opens a file; **CRM files are never at a public URL** (`UPLOADS_DIR/crm-private/`, blocked in `app.js` and `.htaccess`, served only by the authenticated download route, type from the bytes); meetings invite only staff with an email and contacts on that deal, account or contact, and every `.ics` goes through `mailer.js`; the timeline never reads a student table and never calls a quote "viewed"; the daily job (`crm-daily-attention.js`) must stay idempotent. **Phase 6 (growth):** the engagement card (`lib/crm-engagement.js`: every metric is a number or an unknown with a reason, never both, never zero for unknown; no person, no student, no demo group name), the renewal generator (`lib/crm-growth.js`, `scripts/crm-renewals.js`: report only unless `--apply`, off until `crm_renewal_generator` is `true`, deals only, `crm_opportunities.generated_key` is unique so a source purchase gets one) and attribution (`lib/attribution.js`, cookie `fn_attr` from `referral.js`: advisory, never an IP, first touch written once). Spec: requirements doc, "Phase 6 spec". **Reports** (Customer Hub > Reports, `lib/crm-reports.js`): six read-only reports, each figure one row per distinct deal or purchase, money only from qualifying paid purchases, test addresses left out; CSV export is CRM Admin only, summary numbers only, audited (`crm_report_exported`). Every CRM route is declared `(path, requireAuth, requireCrm('action'), ...)` and a test (`crm-hardening.test.js`) fails on any that is not. Operations, cron jobs and rollback: `docs/reference/crm-operations-runbook.md`. **Contact screens merge** (the older CRM page `admin-newsletter.html` into the Customer Hub contact pages; decisions D1-D10, phases, access table: `docs/reference/contact-pages-merge-requirements.md`; the checked list of everything on the older page: `docs/reference/contact-pages-feature-map.json`, guarded by `server/test/contact-pages-feature-map.test.js`): never add a function, route, caller or link to the older page or `routes/newsletter.js` without adding it to the map, and the older page is retired now (a redirect stub), and its routes in `routes/newsletter.js` stay until their last caller moves. **All six phases are built and the older page is retired** (`admin-newsletter.html` is a redirect stub; the map, the Edit details pop-up, the Contacts list, the whole person card, purchases and seats, one importer; the person page and list work with the Hub off, and the form is `contact-form.js`): the merged screen's routes are `server/routes/contact-screens.js` at `/api/admin/contacts` and use `requireCrmRole`, so they keep working with the Hub off (decision D7); that file is deliberately NOT named `crm-*.js` (the hardening test forces every crm-* route onto `requireCrm`, which 404s with the Hub off). The list's filters and sort are one builder in `lib/contact-list.js` (the Hub list uses it too); the delete and resend-verification rules are one copy in `lib/contact-actions.js`, the edit/create rules in `lib/contact-edit.js`, the card's reads in `lib/contact-records.js` and `lib/contact-roles.js`, the sign-in account actions in `lib/contact-account.js`, and purchases and license seats in `lib/purchases.js` (which also holds `createPurchase` and `attachPurchaseDetails`; `routes/newsletter.js` re-exports them until phase 6). The older routes call all of these too. The people importer is one thing: rules in `lib/crm-import.js` (consent: nobody imported is ever subscribed, whatever the file says), handlers in `lib/crm-import-http.js` shared by `routes/crm-import.js` (Hub on) and `routes/contact-screens.js` `/import/*` (works with the Hub off; `withCrm` false skips accounts, labels and owner). Changing a purchase or a seat from a person's page needs the CRM Admin-only action `manage_purchases`, and every purchase and seat id is checked against the person in the URL.

## Help videos

`help-videos.js` is the single list of how-to videos (plan: `docs/training-videos/VIDEO-PLAN.md`). Videos are made by storyboards in `tests/howto/storyboards/<ID>.ts` (Playwright records a local throwaway copy of the site from `tests/howto/stack.sh up`, never production; macOS Ava (Premium) narrates at 165 wpm; ffmpeg-static assembles; captions come out too). `tests/howto/record.sh <ID>` records, `npm run howto:publish -- <ID>` (in `tests/`) uploads to Cloudinary and fills in `help-videos.js`. Never commit `tests/howto/.env.*.local`. A video appears only once its `url` is set; each video's `pages` get a "How-to video" button, and `help-videos.html` (`?preview=1` shows unrecorded ones) lists them all. Any page named in a video's `pages` must load `<script src="help-videos.js?v=1" defer>`; bump that `?v=N` everywhere when the file changes. Record against the sales-demo account only, never a real school or district.

**Video check on every commit.** Before committing anything, stage it and run `node server/scripts/videos-to-review.js`. It lists the help videos whose files changed (map: `docs/training-videos/video-watch.json`; which are recorded: the `url` fields in `help-videos.js`). For each **recorded** video listed, read what changed and say plainly whether the video is still correct or needs re-recording and why; record that in `docs/training-videos/VIDEO-STATUS.md` in the same commit and tell the user. For planned videos, just update the notes. A new page or feature that a video should cover (or a change to a flow a video walks through) means adding or editing a video entry and its `video-watch.json` files too. The script only reports; the decision is a person's.

## Infra gotchas (all previously bitten in this project)

- **The Node app's error log is `/home/fixernat/repositories/fixernation/server/stderr.log`** (not `~/logs`, which only holds cron/PHP logs). It has **no timestamps** and keeps old entries, so judge recency from the file's modified time (`ls -l --time-style=long-iso`) and from stack-trace line numbers vs. the deployed file. To test whether it is still being written, send one deliberately malformed request tagged with a unique `User-Agent` and `grep` for it (done 2026-10-26 — the log is alive and was simply quiet).
- **`dotenv.config()` needs an explicit path.** Under this host's Passenger/LiteSpeed Node integration, `process.cwd()` isn't the app root — `require('dotenv').config()` with no path silently loads nothing. Use `require('dotenv').config({ path: path.join(__dirname, '.env') })` (or `path.join(__dirname, '..', '.env')` in scripts one level deeper).
- **Don't use `cookie-session` or any library relying on Express's deferred `on-headers` write hook** — it silently fails to attach `Set-Cookie` on this host. Sign a JWT and attach it via a direct `res.cookie()` call in the route handler itself.
- **The reverse proxy rejects POST/PUT/DELETE with no body/Content-Type** — returns a bare 400 before Express ever sees it. Every mutating `fetch()` must send `headers: {'Content-Type': 'application/json'}` and a body (`'{}'` if nothing to send), even for actions like logout.
- **A route file with a bare `GET /:id` must be declared after any more-specific `GET /literal-path` route**, or Express treats the literal path as an `:id` value (e.g. `campaigns.js`'s public `GET /track-open` pixel endpoint is declared before any `/:id` route).
- **Deleting a CRM contact cascades.** `purchases`, `invoices` and `contact_group_members` have `ON DELETE CASCADE` to `newsletter_contacts`, and a purchase takes its `license_seats` with it. `DELETE /api/newsletter/contacts/:id` therefore refuses a contact that owns a purchase or invoice (Release 110). Deleting a contact that has a sign-in account now closes it (`lib/account-closing.js`, Release 114: `site_users.closed_at`, refused at every session check and sign-in path; Account Lookup reopens). Community follows the CRM (`lib/community-members.js`): no CRM contact (matched by email) or no working license, no Community.
- **Stripe is LIVE since 2026-12-08** (real cards are charged; `docs/reference/stripe-go-live-runbook.md`). Never run the Playwright end-to-end suite against the live site, never put a Stripe key in a chat, ticket or the repository, and never copy `server/.env` into the project folder (only `server/.env` itself is git-ignored). `node scripts/check-stripe-mode.js --api` (cPanel) is the read-only check. The one real payment and refund proving the webhooks end to end is still to do. The same Stripe account also serves the separate Fixer Nation Org site; each site's webhook ignores the other's sessions.
- **Watch for circular `require()`s** between route files that both need something from each other — extract the shared function into `server/lib/` instead.
- **`admin-common.js`/`admin-common.css` are cache-busted as `?v=N`** — bump `N` in every HTML file referencing them whenever either file changes (grep `admin-common.js?v=`).
- Don't let a new commit assume an intentionally undeployed prior commit's schema is already live — `git pull` always catches the server up to HEAD, so if two commits land together, code written against commit B's schema can break if B ships before A's migration runs.
- **`brain-games.js`'s `getPrincipal()` (dual site-user/PIN-student resolver) tries a site-user (`fn_user_session`) cookie before a student (`fn_student_session`) one.** If a browser context (or Playwright test) has signed in as both a teacher and a PIN student, `GET /api/brain-games/me/*` silently returns the teacher's own progress/badges, not the student's — no error, just the wrong identity. When a test needs to check a PIN-student's brain-games state, drive that part from an isolated `browser.newContext()`, not the same context/page used for teacher setup calls.

## Working with this codebase in an AI-assisted session

Real constraints are on the host: Hosting.com/cPanel shared hosting, no SSH (browser Terminal only), no pm2, and MariaDB lives on that server (Docker exists on the dev machine and can run a throwaway mariadb). **Requirements before code** for anything touching access control, billing, or auth: write them, get them confirmed, then build. **Grep the codebase** after any cross-cutting change. **Save learnings to memory** during the session. Keep prompts specific (file + line), batch edits, and end sessions at clean boundaries.
## Game voice

Every game that speaks plays recorded clips of one voice, Kokoro "Heart" (Release 167), made offline by `server/scripts/build-discover-audio.js` and `build-sound-safari.js` (`lib/kokoro-render.js`, `lib/voice-text.js`). **Never add a browser voice (`speechSynthesis`) or any text-to-speech call at runtime** (a test fails): a line with no clip is silent, and a test fails if a game can speak a line that has no clip. After changing a line in a game, run the build script with `--audio`; when the voice or its settings change, change `VOICE_TAG` / `CLIP_VERSION` so every clip gets a new address. Letters and isolated sounds are said from phonemes and approved by ear. Setup and rules: `docs/tune-your-brain/VOICE.md`. The how-to videos still use the macOS Ava voice.

## Customer release notes

Paying customers read **`release-notes.html`** (public, linked from every footer). For every change a customer can see on the site, add a note at the top of `release-notes.js` in the same release (what changed, the value for each audience, where to find it, honest limits), as a draft (`published: false`) if it touches privacy, data, prices, legal wording or promises, and run its wording through the humanize skill. New or changed features also get a how-to video. Details and the field list: `docs/release-notes/README.md`. Never change a note's `id`. Publishing a note automatically shows a thin, dismissible banner ("New Features Are Released", linking to the release notes page, not to one note; `release-banner.js`, loaded by `nav.js` and the school and district portal navs) for 30 days; bump the `release-banner.js?v=N` in those three navs when the banner script itself changes; nothing else to update, but keep `release-notes.js?v=N` in `release-banner.js` equal to the one in `release-notes.html` (a test checks).

## Maintain the changelog

Every time a feature or fix is completed and deployed, add a new release entry to the top of `CHANGELOG.md` (below the `Unreleased / Known pending work` section). Keep entries short and business-facing — what changed and why it matters, not a line-by-line code diff. Format: `## Release N — YYYY-MM-DD — Title` with short bullets. Increment `N` from the previous release. If a feature is coded and pushed but not yet deployed (e.g. blocked on a credential), note it under `Unreleased / Known pending work` instead.

Also update `PROJECT.md` if the change affects architecture, the page list, or known limitations — it describes the current state, not history.
