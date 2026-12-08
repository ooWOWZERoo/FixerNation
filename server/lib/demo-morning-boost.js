// A demo recipient gets Morning Boost while their demo is open (docs/reference/demo-morning-boost-requirements.md, owner's answers 2026-12-08).
//
// There is NO new group. The person goes in the existing "Morning Boost Recipients" group (lib/morning-boost-group.js), and that group's managed sync keeps them
// there exactly as long as their demo is open: this file only works out WHO those people are (demoRecipients) and gives the invitation code a safe way to ask the
// sync to run now (syncDemoMorningBoostSafely). The group's sync is what adds and removes them, in one place, together with the licensed educators.
//
// Who counts: an invitation that is open (status 'active', end time ahead; a pause is a temporary hold, not an end) and was emailed successfully to exactly ONE
// distinct address. The address must not be a test address, and the person must not have opted out (CRM status other than Subscribed, the Morning Boost
// unsubscribe link, or a bounced campaign email). An opt-out always wins and is never changed here.
//
// Plain portable SQL (no NOW(), no ON DUPLICATE KEY, no array parameters) so it runs in the node:sqlite tests as well as MariaDB.

const CONTACT_SOURCE = 'Demo invitation';

const toDb = (d) => d.toISOString().slice(0, 19).replace('T', ' '); // invitations keep UTC text, so strings compare in time order
// A database without these tables or columns yet (an install not fully migrated, or a test) is not an error worth shouting about.
const isMissing = (err) => !!err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR' || /no such (table|column)/i.test(String(err.message)));
const isTestAddress = (email) => { const host = String(email || '').split('@')[1] || ''; return host === 'example.com' || host.endsWith('.example.com'); };

// The address of the one person an invitation was emailed to, or null when it went to nobody, to several people, or only failed.
async function soleRecipient(conn, invitationId) {
  const [rows] = await conn.query(
    "SELECT DISTINCT LOWER(TRIM(email)) AS e FROM public_demo_invitation_recipients WHERE invitation_id = ? AND result = 'sent'", [invitationId]);
  return rows.length === 1 ? rows[0].e : null;
}

// Decides whether one address may be in the group. Returns { ok, reason, contactId }.
async function judge(conn, email) {
  if (isTestAddress(email)) return { ok: false, reason: 'test_address' };
  const [rows] = await conn.query('SELECT id, status, morning_boost_unsubscribed_at AS mb FROM newsletter_contacts WHERE LOWER(TRIM(email)) = ? ORDER BY id LIMIT 1', [email]);
  const c = rows[0] || null;
  if (c) {
    if (String(c.status || '').toLowerCase() !== 'subscribed') return { ok: false, reason: 'not_subscribed' };
    if (c.mb) return { ok: false, reason: 'morning_boost_unsubscribed' };
  }
  let bounced = null;
  try { [[bounced]] = await conn.query('SELECT status FROM campaign_sends WHERE LOWER(email) = ? ORDER BY id DESC LIMIT 1', [email]); } catch (err) { if (!isMissing(err)) throw err; }
  if (bounced && bounced.status === 'bounced') return { ok: false, reason: 'bounced' };
  return { ok: true, contactId: c ? Number(c.id) : null };
}

// Everyone who should be in the group because of a demo right now: { wanted: [{ email, contactId | null }], left: [{ email, reason }] }.
// contactId is null when the person is not in the CRM yet; the group's sync makes the contact (createDemoContact) when it applies.
async function demoRecipients(conn, { now = new Date() } = {}) {
  const wanted = [], left = [];
  let open;
  try { [open] = await conn.query("SELECT id FROM public_demo_invitations WHERE status = 'active' AND ends_at > ?", [toDb(now)]); } catch (err) { if (isMissing(err)) return { wanted, left }; throw err; }
  const seen = new Set();
  for (const inv of open) {
    let email;
    try { email = await soleRecipient(conn, inv.id); } catch (err) { if (isMissing(err)) return { wanted, left }; throw err; }
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const j = await judge(conn, email);
    if (j.ok) wanted.push({ email, contactId: j.contactId }); else left.push({ email, reason: j.reason });
  }
  return { wanted, left };
}

// One contact for a person who qualifies and is not in the CRM yet: Subscribed, source 'Demo invitation', in no other group.
async function createDemoContact(conn, email) {
  try {
    const [r] = await conn.query("INSERT INTO newsletter_contacts (name, email, source, status) VALUES ('', ?, ?, 'Subscribed')", [email, CONTACT_SOURCE]);
    return Number(r.insertId);
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') throw err; // another request made the same contact a moment ago: use theirs
    const [[again]] = await conn.query('SELECT id FROM newsletter_contacts WHERE LOWER(TRIM(email)) = ? ORDER BY id LIMIT 1', [email]);
    return again ? Number(again.id) : null;
  }
}

// For the places that send an invitation, end one, sweep, or send Morning Boost: runs the group's own sync now. A problem here must never undo the thing that was
// happening, and the log line carries no address. (The group library is loaded here, not at the top, because it needs this file.)
async function syncDemoMorningBoostSafely(conn, { now = new Date() } = {}) {
  try {
    return await require('./morning-boost-group').syncMorningBoostGroup(conn, { apply: true, now });
  } catch (err) {
    if (!isMissing(err)) console.error('Morning Boost group sync (demo recipients) failed:', err.message);
    return null;
  }
}

// What the Demo page shows beside an invitation's "Sent to" list: does the one person receive Morning Boost until the demo ends?
async function statusForInvitation(conn, invitationId, { now = new Date() } = {}) {
  try {
    const [[row]] = await conn.query("SELECT id FROM public_demo_invitations WHERE id = ? AND status = 'active' AND ends_at > ?", [invitationId, toDb(now)]);
    if (!row) return { active: false };
    const email = await soleRecipient(conn, invitationId);
    if (!email) return { active: false };
    const groupId = await require('./morning-boost-group').findGroup(conn);
    if (!groupId) return { active: false };
    const [[m]] = await conn.query('SELECT 1 AS yes FROM contact_group_members cgm JOIN newsletter_contacts nc ON nc.id = cgm.contact_id WHERE cgm.group_id = ? AND LOWER(TRIM(nc.email)) = ?', [groupId, email]);
    return { active: !!m, email: m ? email : undefined };
  } catch (err) {
    if (isMissing(err)) return { active: false };
    throw err;
  }
}

module.exports = { demoRecipients, createDemoContact, syncDemoMorningBoostSafely, statusForInvitation, soleRecipient, CONTACT_SOURCE };
