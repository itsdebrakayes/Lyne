/**
 * emailSender.js — email from the API, behind one interface.
 *
 * The twin of smsSender.js: callers use it AFTER their transaction commits, and it
 * never throws. Swapping provider means replacing the `resend` object below.
 *
 * Sign-up and password emails do not come through here; Supabase sends those. Both
 * use the same Resend account, whose free plan stops at 100 a day, so the daily cap
 * here leaves room: running out must never stop someone from signing in.
 */
const { randomUUID } = require('crypto');
const pool = require('../db/pool');
const { fingerprint } = require('../lib/fieldCrypto');

const num = (v, fallback) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : fallback; };
const PER_ADDRESS_PER_HOUR = () => num(process.env.EMAIL_PER_ADDRESS_PER_HOUR, 6);
const DAILY_CAP = () => num(process.env.EMAIL_DAILY_CAP, 80);
const FROM = () => process.env.EMAIL_FROM || 'Lyne <bookings@uselyne.com>';
const SUPPORT = 'customersupport@uselyne.com';

const emailAvailable = (env = process.env) => Boolean(env.RESEND_API_KEY);

/** The provider. `key` makes a repeat of the same message a no-op at Resend. */
const resend = {
  async send({ to, subject, html, text, key }) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'User-Agent': 'lyne-api',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify({ from: FROM(), to: [to], reply_to: SUPPORT, subject, html, text }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Resend ${res.status} ${body.name || ''}`.trim());
    return body.id || null;
  },
};

const record = (address, { purpose, status, providerId = null, detail = null }) => pool.query(
  'INSERT INTO email_log (id, address_hash, purpose, status, provider_id, detail) VALUES (?, ?, ?, ?, ?, ?)',
  [randomUUID(), fingerprint(address), purpose, status, providerId, detail ? String(detail).slice(0, 255) : null]);

async function refusal(address) {
  const [[{ recent }]] = await pool.query(
    `SELECT COUNT(*) AS recent FROM email_log WHERE address_hash = ? AND status = 'sent' AND created_at >= NOW() - INTERVAL 1 HOUR`, [fingerprint(address)]);
  if (Number(recent) >= PER_ADDRESS_PER_HOUR()) return 'throttled';
  const [[{ today }]] = await pool.query(
    `SELECT COUNT(*) AS today FROM email_log WHERE status = 'sent' AND created_at >= CURDATE()`);
  return Number(today) >= DAILY_CAP() ? 'daily_cap' : null;
}

/** @returns {Promise<{ sent: boolean, reason?: string }>} never rejects */
async function sendEmail({ to, subject, html, text, purpose, key }) {
  const address = String(to || '').trim();
  if (!address) return { sent: false, reason: 'no_address' };
  if (!emailAvailable()) return { sent: false, reason: 'disabled' };
  try {
    const no = await refusal(address);
    if (no) {
      console.error(`[EMAIL] ${purpose} refused: ${no}`);
      await record(address, { purpose, status: no });
      return { sent: false, reason: no };
    }
    const providerId = await resend.send({ to: address, subject, html, text, key });
    await record(address, { purpose, status: 'sent', providerId });
    return { sent: true };
  } catch (err) {
    console.error(`[EMAIL] ${purpose} failed:`, err.message);
    await record(address, { purpose, status: 'failed', detail: err.message }).catch(() => {});
    return { sent: false, reason: 'failed' };
  }
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

module.exports = { sendEmail, emailAvailable, escapeHtml, SUPPORT };
