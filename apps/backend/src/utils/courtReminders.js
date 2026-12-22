/**
 * courtReminders.js — the afternoon before a court date, everyone on the list
 * Lyne can reach is reminded: in the app with a push for an account, and by
 * text for anyone who agreed to texts at a court that has texting switched on.
 *
 * A Supreme Court list gives each matter a time and a courtroom, so the reminder
 * does too. A traffic court gives only the day, so it says when the court opens
 * and that people are called in the order they check in. The text carries no case
 * number: it shows on a locked screen.
 */
const { randomUUID } = require('crypto');
const pool = require('../db/pool');
const { sendPushToUser } = require('./pushSender');
const { sendSms, smsAvailable } = require('./smsSender');
const { reminderMessage, agreedPhone } = require('./smsAlerts');
const { dayLabel, clock } = require('./courtTicket');

/** Reminders go out from this hour the day before. */
const REMIND_FROM_HOUR = 16;

function shortDay(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** What the app shows. */
function reminderNote({ reference, date, court, opens, time, room }) {
  const when = time
    ? ` Your matter is listed for ${clock(time)}, ${room}. Come early and check in when you arrive.`
    : `${opens ? ` The court opens at ${clock(opens)}` : ''} There is no set time for your matter: come any time after it opens and check in when you arrive, and you are called in the order you check in.`;
  return `Your court date is tomorrow, ${dayLabel(date)}, at ${court}.${when}${reference ? ` Your case number is ${reference}.` : ''}`;
}

async function runCourtReminders(now = new Date()) {
  if (now.getHours() < REMIND_FROM_HOUR) return { reminded: 0 };
  const [rows] = await pool.query(
    `SELECT r.id, r.user_id, r.reference, r.guest_phone, r.sms_consent_at AS consent_at,
            DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, TIME_FORMAT(ss.starts_at, '%H:%i') AS opens,
            br.name AS court, ss.name AS room, TIME_FORMAT(COALESCE(cl.appointment_time, r.appointment_time), '%H:%i') AS time,
            r.sms_stop_code AS own_stop_code, bs.text_when_called, u.phone AS user_phone, u.sms_opt_in, u.phone_verified_at,
            ft.sms_stop_code
       FROM session_registrations r
       JOIN scheduled_sessions ss ON ss.id = r.session_id
       JOIN businesses b ON b.id = ss.business_id
       LEFT JOIN branches br ON br.id = ss.branch_id
       LEFT JOIN branch_settings bs ON bs.branch_id = br.id
       LEFT JOIN users u ON u.id = r.user_id
       LEFT JOIN queue_tickets ft ON ft.id = r.adjourned_from_ticket_id
       LEFT JOIN session_cause_list cl ON cl.session_id = ss.id AND cl.reference_key = r.reference_key
      WHERE ss.session_date = CURDATE() + INTERVAL 1 DAY
        AND ss.status NOT IN ('draft', 'cancelled')
        AND b.sector = 'judiciary'
        AND r.status = 'registered' AND r.reminded_at IS NULL
      LIMIT 500`
  );
  let reminded = 0;
  for (const r of rows) {
    const [mark] = await pool.query('UPDATE session_registrations SET reminded_at = NOW() WHERE id = ? AND reminded_at IS NULL', [r.id]);
    if (!mark.affectedRows) continue;
    reminded += 1;
    const court = r.court || 'the court';
    if (r.user_id) {
      await pool.query(
        `INSERT INTO notifications (id, user_id, ticket_id, notification_type, channel, message)
         VALUES (?, ?, NULL, 'court_reminder', 'push', ?)`,
        [randomUUID(), r.user_id, reminderNote({ reference: r.reference, date: r.date, court, opens: r.opens, time: r.time, room: r.room })]
      );
      sendPushToUser(r.user_id, {
        title: 'Your court date', body: 'Your court date is tomorrow. Open Lyne for the details.', data: { type: 'court_reminder' },
      }).catch(() => {});
    }
    /* A guest can only be texted with a way to stop: the code from when they
       booked, or from the ticket of their last appearance. */
    const stop = r.user_id ? null : r.own_stop_code || r.sms_stop_code;
    const to = Number(r.text_when_called) && smsAvailable() && (r.user_id || stop) ? agreedPhone(r) : null;
    if (to) {
      sendSms({
        to, purpose: 'court_reminder', userId: r.user_id || null,
        body: reminderMessage({ day: shortDay(r.date), branch: court, time: r.time ? clock(r.time) : null, opens: r.opens ? clock(r.opens) : null, stop }),
      }).catch(() => {});
    }
  }
  return { reminded };
}

module.exports = { runCourtReminders, reminderNote, REMIND_FROM_HOUR };
