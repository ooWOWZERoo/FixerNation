# A demo recipient gets Morning Boost while their demo is open: requirements

Written 2026-12-08. **Owner's answers (2026-12-08): automatic with no tick-box; create a contact when the person is not in the CRM; only when exactly one person was emailed on the invitation.** Builds on `demo-invitation-email-requirements.md` (emailing an invitation from Sales > Demo), `shared-demo-workspaces-requirements.md` (invitations that end or expire) and `morning-boost-recipient-group-requirements.md` (how a managed Morning Boost group works).

## 1. What the owner asked for

When a demo is issued to a single recipient from the Demo page (the invitation is emailed to one person), that person is added to the Morning Boost daily email for as long as the demo is open. When the demo ends or runs out, they receive no more Morning Boost emails.

## 2. The rule (one definition)

**There is no new group.** The existing **"Morning Boost Recipients"** group (`lib/morning-boost-group.js`) is used, and its managed sync is taught that a demo recipient belongs in it while the demo is open. This had to be done inside that sync, because it removes anyone it does not recognise: a person simply added to the group by hand would be removed again by the nightly run.

A person is added to **Morning Boost Recipients** because of a demo when all of these hold (a person who also holds a license stays for that reason, whatever happens to the demo):

1. An invitation is **open**: status `active` and its end time has not passed. (A pause is a temporary hold, not an end, so a paused demo keeps its person.)
2. **Exactly one distinct address** has been successfully emailed that invitation (`public_demo_invitation_recipients`, result `sent`). Two or more addresses means a group demo: nobody from that invitation is in the group. Failed attempts and repeats of the same address do not count.
3. The address is not a test address (anything at `example.com` or a subdomain).
4. The person has **not opted out**: their CRM status is not Unsubscribed, `morning_boost_unsubscribed_at` is empty, and the last campaign email to them did not bounce. **An opt-out always wins and is never changed by this feature.**

The group was already managed (it adds who qualifies and removes who does not), so a person staff add by hand is removed at the next sync, as before; use another group for hand-picked people. A demo recipient is now one more way to qualify.

## 3. What it changes and what it never changes

- A person with no CRM contact gets one: **Subscribed**, source `Demo invitation`, in no other group (only the one existing Morning Boost group). (A typed address otherwise creates no contact; this is the one place it does, and only for a person who qualifies above.)
- A person who is already a contact keeps everything they have: label (Suspect / Prospect / Customer), status, other groups. Only a row in the Morning Boost Recipients group is added and later removed.
- When the demo ends the row is removed. The contact stays, still Subscribed, and receives nothing from this feature. They still receive anything other groups or campaigns send them, as before.
- Campaigns are sent to chosen groups, so being in no other group means a demo recipient gets nothing else.
- The unsubscribe link in every Morning Boost email works as it does today: one click sets `morning_boost_unsubscribed_at` and the next sync leaves them out.

## 4. When it runs

`lib/demo-morning-boost.js` only works out who the demo people are; the existing `syncMorningBoostGroup` does the adding and removing (it is idempotent, and still runs nightly at the end of the license-expiry job). It is now also run:

- **Right after an invitation email is sent** (a person is added at once).
- **When an invitation ends** (staff press End, or the command line ends it) and **every sweep** of `scripts/demo-invitations.js` (cron, every 10 minutes), which also ends invitations whose time ran out.
- **At the start of every Morning Boost send**, before recipients are chosen, so a demo that ended a few minutes ago can never receive that day's email even if the sweep has not run yet. This also re-links the group to Morning Boost if staff saving the Morning Boost page dropped it.

A sync that fails is logged and never undoes the invitation email, the end of a demo or a Morning Boost send. Morning Boost itself is unchanged (`runMorningBoostSend` keeps its own Subscribed and unsubscribed filters).

## 5. Access matrix

No new route and no new permission. Who may email an invitation is unchanged (`requireCrmRole('email_demo')` as today); the sync runs on the server, not as a person. The only screen change is one read-only line on the invitation's "Sent to" list saying that person receives Morning Boost until the demo ends.

## 6. Limits, stated plainly

- A **resend** of an earlier Morning Boost send (the admin's "resend to failed") uses that send's own recipient list, so a demo person who failed that day and is resent to after their demo ended would still be included. Resends are same-day in practice; not changed here.
- A second person emailed on the same invitation makes it a group demo, and the first person is removed from the group at the next sync.
- The invitation email's text is editable on the Automations page and by staff per send. **It should say they will also get the daily Morning Boost email while the demo is open, and how to stop it.** Suggested sentence is in the release note below; the live template is data, not code, so the owner adds it there.

## 7. Tests

Exactly one recipient is added; two are not; a failed or repeated address does not count; an expired or ended invitation removes the person; a paused one keeps them; an unsubscribed (status or Morning Boost link) or bounced person is never added and never changed; an `example.com` address is never added; a new contact is made once, Subscribed, source `Demo invitation`, in no other group; an existing contact keeps label, status and other groups; the existing group is the only one (no second group is made) and is re-linked to Morning Boost when staff unlink it; the sync twice changes nothing; a licensed person stays when their demo ends; wired into send, end, sweep and the Morning Boost send; a sync failure never breaks any of them.
