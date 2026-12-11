// Read-only. Why does one person get a "license" error?
// Usage: node scripts/diagnose-user-license.js someone@school.org
//
// Prints, for that email:
//   1. the sign-in account (role, verified, closed)
//   2. every license seat tied to the account or the invited email, with the
//      purchase behind it and whether hasActiveLicense() (lib/access.js) would pass
//   3. every group license for the email's domain (status, payment, dates, seats)
// Writes nothing.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const pool = require('../db/pool');

async function main() {
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!email || !email.includes('@')) { console.log('Usage: node scripts/diagnose-user-license.js someone@school.org'); return; }
  const domain = email.slice(email.lastIndexOf('@') + 1);

  const [users] = await pool.query(
    'SELECT id, email, role, email_verified, closed_at, created_at FROM site_users WHERE email = ?', [email]);
  console.log('\n== 1. Sign-in account ==');
  console.log(users.length ? users : 'NO site_users row for this email.');

  const ids = users.map(u => u.id);
  const [seats] = await pool.query(
    `SELECT ls.id AS seat_id, ls.status AS seat_status, ls.inactive_reason, ls.invited_email,
            ls.registered_site_user_id, ls.registered_at,
            p.id AS purchase_id, p.product_type, p.payment_status, p.payment_method,
            p.license_status, p.expiration_date, p.school_domain,
            (ls.status = 'registered'
              AND p.license_status NOT IN ('pending','expired','cancelled','suspended')
              AND (p.expiration_date IS NULL OR p.expiration_date >= CURDATE())) AS would_pass_hasActiveLicense
     FROM license_seats ls JOIN purchases p ON p.id = ls.purchase_id
     WHERE ls.invited_email = ? ${ids.length ? 'OR ls.registered_site_user_id IN (?)' : ''}
     ORDER BY ls.id`,
    ids.length ? [email, ids] : [email]);
  console.log('\n== 2. Seats for this person ==');
  console.log(seats.length ? seats : 'NO license seat names this email or account.');

  const [purchases] = await pool.query(
    `SELECT id, product_type, seat_count, payment_status, payment_method, license_status,
            expiration_date, purchased_at
     FROM purchases WHERE product_type = 'group_license' AND school_domain = ?
     ORDER BY purchased_at DESC`, [domain]);
  console.log(`\n== 3. Group licenses for domain ${domain} ==`);
  if (!purchases.length) console.log('NONE: no group license has school_domain = ' + domain);
  for (const p of purchases) {
    const [[c]] = await pool.query(
      `SELECT SUM(status='registered') AS registered, SUM(status='pending') AS pending,
              SUM(status='available') AS available, SUM(status IN ('revoked','inactive')) AS released
       FROM license_seats WHERE purchase_id = ?`, [p.id]);
    console.log(p, 'seats:', c);
  }
  console.log('\nCURDATE() on the database:', (await pool.query('SELECT CURDATE() AS d'))[0][0].d);
}

main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => pool.end());
