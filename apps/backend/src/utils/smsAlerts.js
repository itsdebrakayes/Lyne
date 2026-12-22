/**
 * smsAlerts.js — the texts Lyne sends a person about their place in a line.
 *
 * Only to someone who said yes, and only where the branch has switched texting on.
 * Every alert names Lyne and says how to stop, in one 160-character segment.
 */
const crypto = require('crypto');
const pool = require('../db/pool');
const { sendSms, smsAvailable } = require('./smsSender');

/* Unmistakable when typed from a phone screen: no 0/O or 1/I. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const stopCode = () => Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');

const plain = (text, max) => String(text || '').replace(/[^\x20-\x7E]/g, '').slice(0, max).trim();
const stopTail = (stop) => (stop ? `Stop texts: uselyne.com/stop/${stop}` : 'Stop texts in the Lyne app.');

/** One segment whatever the place is called: `build` is the text around the
 *  place, and the place's name is what gives way. */
function fitPlace(build, place) {
  const room = 160 - build('').length;
  return build(plain(place, Math.max(0, room)));
}

/** The branch name gives way first, so where to go is never cut. */
function calledMessage({ ticket, branch, counter, stop }) {
  const to = plain(counter, 40) || 'the counter';
  return fitPlace((place) => `Lyne: ${ticket} is called at ${place}. Go to ${to}. ${stopTail(stop)}`, branch || 'the branch');
}

/** Sent to the next person in a line several courtrooms call from. */
function nextMessage({ ticket, branch, stop }) {
  return fitPlace((place) => `Lyne: ${ticket}, you are next at ${place}. Stay close: a text will say which courtroom to go to. ${stopTail(stop)}`, branch || 'the court');
}

/** The day before a court date. No case number: it shows on a locked screen. */
function reminderMessage({ day, branch, opens, time, stop }) {
  const ended = (s) => (s.endsWith('.') ? s : `${s}.`);
  return fitPlace((place) => `Lyne: ${ended(`your court date is tomorrow, ${day}, at ${place}${time ? `, listed for ${time}` : opens ? `, from ${opens}` : ''}`)} Check in when you arrive. ${stopTail(stop)}`, branch || 'the court');
}

/** The number a person agreed to be texted on, or null. A member agrees in
 *  the app with a verified number; a guest agrees at the kiosk or on the form. */
function agreedPhone({ user_id, user_phone, sms_opt_in, phone_verified_at, guest_phone, consent_at }) {
  if (user_id) return user_phone && Number(sms_opt_in) === 1 && phone_verified_at ? user_phone : null;
  return guest_phone && consent_at ? guest_phone : null;
}

async function textAboutTicket(ticketId, purpose, body) {
  try {
    const [[v]] = await pool.query(
      `SELECT t.id, t.user_id, t.ticket_number, t.guest_phone, t.notify_consent_at AS consent_at, t.sms_stop_code,
              br.name AS branch, c.label AS counter, bs.text_when_called, u.phone AS user_phone, u.sms_opt_in, u.phone_verified_at
         FROM queue_tickets t JOIN queues q ON q.id = t.queue_id JOIN branches br ON br.id = q.branch_id
         LEFT JOIN counters c ON c.id = t.served_at_counter_id
         LEFT JOIN branch_settings bs ON bs.branch_id = br.id
         LEFT JOIN users u ON u.id = t.user_id
        WHERE t.id = ?`, [ticketId]);
    if (!v || !Number(v.text_when_called)) return { sent: false, reason: 'branch_off' };
    const to = agreedPhone(v);
    if (!to) return { sent: false, reason: 'no_consent' };
    return await sendSms({ to, purpose, ticketId: v.id, userId: v.user_id, body: body({ ...v, stop: v.user_id ? null : v.sms_stop_code }) });
  } catch (err) {
    console.error(`[SMS] ${purpose} alert failed:`, err.message);
    return { sent: false, reason: 'failed' };
  }
}

const textWhenCalled = (ticketId) => textAboutTicket(ticketId, 'called',
  (v) => calledMessage({ ticket: v.ticket_number, branch: v.branch, counter: v.counter, stop: v.stop }));

const textNearlyUp = (ticketId) => textAboutTicket(ticketId, 'nearly_up',
  (v) => nextMessage({ ticket: v.ticket_number, branch: v.branch, stop: v.stop }));

/** Whether a kiosk at this branch should offer "Text Me". */
async function canTextAtBranch(branchId) {
  if (!smsAvailable() || !branchId) return false;
  const [rows] = await pool.query('SELECT text_when_called FROM branch_settings WHERE branch_id = ?', [branchId]);
  return Number(rows?.[0]?.text_when_called) === 1;
}

module.exports = {
  textWhenCalled, textNearlyUp, canTextAtBranch, calledMessage, nextMessage, reminderMessage, agreedPhone, stopCode, stopTail, fitPlace,
};
