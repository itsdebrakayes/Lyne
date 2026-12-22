/**
 * bookingCode.js — sends a person the check-in code for the place they booked.
 *
 * By text if they agreed to texts and the location has texting on, otherwise by
 * email. One or the other: a text costs money, and two messages with the same code
 * read as two bookings. A text that cannot go falls back to email.
 *
 * The message carries the code, the place, the day and the time, and nothing else:
 *   - not the session or service, which at a hospital says why someone is going;
 *   - not the name on the booking. Anyone can type anything there, along with
 *     someone else's address, and Lyne would be delivering their words.
 *
 * A court is left out: its kiosk asks for the case number, and the day before the
 * court date courtReminders.js writes to everyone on the list.
 */
const pool = require('../db/pool');
const { sendSms } = require('./smsSender');
const { sendEmail, escapeHtml, SUPPORT } = require('./emailSender');
const { agreedPhone, canTextAtBranch, fitPlace, stopCode, stopTail } = require('./smsAlerts');
const { clock12 } = require('./joinWindow');

/** How long a booking waits to be able to say "we texted you". Past this the
 *  person gets their answer, and the message still goes. */
const PATIENCE_MS = 5000;

const day = (iso, style) => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { ...style, timeZone: 'UTC' });
};

function codeText({ code, business, branch, date, time, stop }) {
  const when = `${day(date, { weekday: 'short', day: 'numeric', month: 'short' })}${time ? `, ${time}` : ''}`;
  const build = (place) => `Lyne: ${code} is your check-in code for ${place} on ${when}. Use it when you arrive. ${stopTail(stop)}`;
  const full = [business, branch].filter(Boolean).join(' ');
  return fitPlace(build, build(full).length <= 160 ? full : branch || business || 'your visit');
}

const SANS = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/* The look of supabase/templates, so every email from Lyne is one family. */
function codeEmail({ code, business, branch, address, date, time, opens }) {
  const place = [business, branch].filter(Boolean).join(', ') || 'your visit';
  const on = day(date, { weekday: 'long', day: 'numeric', month: 'long' });
  const at = !time && opens ? `Doors open at ${opens}. Your place in the line starts when you check in.` : '';
  const how = 'When you arrive, type this code at the kiosk, give it to staff, or check in from the Lyne app.';
  const row = (label, value) => (value ? `<tr><td style="padding:9px 0;border-top:1px solid #E6EBF4;${SANS};font-size:14px;line-height:21px;color:#6B7690;width:76px;vertical-align:top;">${label}</td><td style="padding:9px 0;border-top:1px solid #E6EBF4;${SANS};font-size:15px;line-height:21px;color:#0B1B3F;font-weight:600;">${escapeHtml(value)}</td></tr>` : '');
  return {
    subject: `Your check-in code: ${code}`,
    text: [`Your check-in code is ${code}.`, how, `Where: ${place}${address ? `, ${address}` : ''}`, `When: ${on}${time ? `, ${time}` : ''}`, at, `Questions? ${SUPPORT}`].filter(Boolean).join('\n\n'),
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>Lyne</title></head>
<body style="margin:0;padding:0;background:#F4F6FA;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(`${place}, ${on}${time ? `, ${time}` : ''}`)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F4F6FA" style="background:#F4F6FA;"><tr><td align="center" style="padding:40px 16px 44px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td height="3" bgcolor="#1A4BD8" style="height:3px;line-height:3px;font-size:0;border-radius:18px 18px 0 0;background:#1A4BD8;background:linear-gradient(90deg,#1237B3,#5CC4F8);">&nbsp;</td></tr>
<tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid #E6EBF4;border-top:0;border-radius:0 0 18px 18px;padding:40px 32px 40px;">
<img src="https://uselyne.com/lyne-logo-dark.png" width="132" alt="Lyne" style="display:block;width:132px;height:auto;border:0;font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:34px;color:#0B1B3F;">
<h1 style="margin:36px 0 14px;font-family:Georgia,'Times New Roman',serif;font-weight:600;font-size:32px;line-height:38px;color:#0B1B3F;">Your check-in code</h1>
<p style="margin:0 0 22px;${SANS};font-size:16px;line-height:26px;color:#3B4763;">${how}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td align="center" bgcolor="#EEF2F9" style="background:#EEF2F9;border-radius:14px;padding:20px 12px;">
<span style="font-family:'SF Mono',Menlo,Consolas,monospace;font-size:32px;line-height:40px;font-weight:700;letter-spacing:4px;color:#0B1B3F;white-space:nowrap;">${escapeHtml(code)}</span>
</td></tr></table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:26px;">${row('Where', place)}${row('Address', address)}${row('When', `${on}${time ? `, ${time}` : ''}`)}</table>
${at ? `<p style="margin:14px 0 0;${SANS};font-size:14px;line-height:21px;color:#3B4763;">${escapeHtml(at)}</p>` : ''}
</td></tr>
<tr><td align="center" style="padding:28px 24px 0;">
<p style="margin:0 0 10px;${SANS};font-size:12.5px;line-height:19px;color:#6B7690;">You're getting this because a place was booked with this email address. If that wasn't you, ignore this email.</p>
<p style="margin:0;${SANS};font-size:12.5px;line-height:19px;color:#6B7690;"><a href="mailto:${SUPPORT}" style="color:#1A4BD8;text-decoration:none;">${SUPPORT}</a> &nbsp;&middot;&nbsp; <a href="https://uselyne.com" style="color:#1A4BD8;text-decoration:none;">uselyne.com</a></p>
</td></tr></table></td></tr></table></body></html>`,
  };
}

async function deliver(registrationId) {
  const [[r]] = await pool.query(
    `SELECT r.id, r.user_id, r.registration_code, r.guest_phone, r.guest_email, r.sms_consent_at AS consent_at,
            TIME_FORMAT(r.appointment_time, '%H:%i') AS time, TIME_FORMAT(ss.starts_at, '%H:%i') AS opens,
            DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, ss.branch_id,
            b.name AS business, b.sector, COALESCE(ss.venue_name, br.name) AS branch, COALESCE(ss.venue_address, br.address) AS address,
            u.email AS user_email, u.phone AS user_phone, u.sms_opt_in, u.phone_verified_at
       FROM session_registrations r
       JOIN scheduled_sessions ss ON ss.id = r.session_id
       JOIN businesses b ON b.id = ss.business_id
       LEFT JOIN branches br ON br.id = ss.branch_id
       LEFT JOIN users u ON u.id = r.user_id
      WHERE r.id = ? AND r.status = 'registered'`, [registrationId]);
  if (!r || r.sector === 'judiciary') return null;
  const about = {
    code: r.registration_code, business: r.business, branch: r.branch, address: r.address, date: r.date,
    time: r.time ? clock12(r.time) : null, opens: r.opens ? clock12(r.opens) : null,
  };
  const phone = agreedPhone(r);
  if (phone && await canTextAtBranch(r.branch_id)) {
    /* An account stops texts in the app; anyone else needs the link. */
    const stop = r.user_id ? null : stopCode();
    if (stop) await pool.query('UPDATE session_registrations SET sms_stop_code = ? WHERE id = ?', [stop, r.id]);
    const { sent } = await sendSms({ to: phone, purpose: 'booking_code', userId: r.user_id, body: codeText({ ...about, stop }) });
    if (sent) return 'text';
  }
  const { sent } = await sendEmail({ to: r.guest_email || r.user_email, purpose: 'booking_code', key: `booking-code/${r.id}`, ...codeEmail(about) });
  return sent ? 'email' : null;
}

/** Call once the booking has committed. @returns {Promise<'text'|'email'|null>}
 *  how the code was sent, or null when it was not (or not yet). Never rejects. */
async function sendBookingCode(registrationId) {
  const sending = deliver(registrationId).catch((err) => {
    console.error('[BOOKING] code not sent:', err.message);
    return null;
  });
  let timer;
  const patience = new Promise((resolve) => { timer = setTimeout(resolve, PATIENCE_MS, null); });
  try { return await Promise.race([sending, patience]); } finally { clearTimeout(timer); }
}

module.exports = { sendBookingCode, codeText, codeEmail };
