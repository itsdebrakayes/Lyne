/**
 * watchAlerts.js — telling a watch list's watcher what happened to its matters.
 *
 * When a clerk records how a matter ended, whoever watches a list holding that
 * matter hears it on the staff bell. On each sitting day, once it is 8:00 AM,
 * the watcher of a list with the morning note on is told which of its matters
 * are on that day's lists. Staff bell only, best-effort and after the commit,
 * like caseAlerts.js: an alert can never cost a clerk their outcome.
 */
const { randomUUID: uuidv4 } = require('crypto');
const pool = require('../db/pool');

const MORNING = '08:00:00';

async function tell(staffId, by, message) {
  if (!staffId || staffId === by) return;
  await pool.query(
    `INSERT INTO notifications (id, user_id, staff_id, sent_by_staff_id, ticket_id, notification_type, channel, message, is_read, sent_at)
     VALUES (?, NULL, ?, ?, NULL, 'case_update', 'in_app', ?, FALSE, NOW())`,
    [uuidv4(), staffId, by || null, message]);
}

const quietly = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (err) {
    console.error('[WatchAlerts]', err.message);
    return null;
  }
};

/** The sentence a watcher reads when one of their matters is dealt with. */
function dealtWithMessage({ reference, room, outcomeLabel, reasonLabel, nextLabel, list }) {
  const how = [outcomeLabel, reasonLabel].filter(Boolean).join(': ');
  return `${reference} in ${room}: ${how}${nextLabel ? `, next ${nextLabel}` : ''}. On your watch list “${list}”.`;
}

/** A matter was dealt with: tell the watcher of every list holding it. */
const matterDealtWith = quietly(async ({ businessId, referenceKey, reference, room, outcomeLabel, reasonLabel, nextLabel, by }) => {
  if (!referenceKey) return;
  const [lists] = await pool.query(
    `SELECT w.name, w.watcher_id
       FROM watch_list_matters m JOIN watch_lists w ON w.id = m.watch_list_id
      WHERE w.business_id = ? AND m.reference_key = ? AND w.watcher_id IS NOT NULL`,
    [businessId, referenceKey]);
  for (const l of lists) {
    await tell(l.watcher_id, by, dealtWithMessage({ reference, room, outcomeLabel, reasonLabel, nextLabel, list: l.name }));
  }
});

function morningMessage(list, rows) {
  const named = rows.slice(0, 6).map((r) => `${r.reference || r.reference_key} (${r.room})`).join(', ');
  const more = rows.length > 6 ? ` and ${rows.length - 6} more` : '';
  return `${rows.length} ${rows.length === 1 ? 'matter' : 'matters'} on your watch list “${list}” ${rows.length === 1 ? 'is' : 'are'} on today's lists: ${named}${more}.`;
}

/** Once a day per list, after 8:00 AM: which of its matters sit today. */
const runMorningNotes = quietly(async () => {
  const [lists] = await pool.query(
    `SELECT id, business_id, name, watcher_id FROM watch_lists
      WHERE morning_note = 1 AND watcher_id IS NOT NULL
        AND (last_note_on IS NULL OR last_note_on < CURDATE()) AND CURTIME() >= ?`,
    [MORNING]);
  for (const l of lists) {
    const [rows] = await pool.query(
      `SELECT DISTINCT m.reference_key, m.reference, ss.name AS room
         FROM watch_list_matters m
         JOIN session_cause_list cl ON cl.reference_key = m.reference_key
         JOIN scheduled_sessions ss ON ss.id = cl.session_id AND ss.business_id = ? AND ss.session_date = CURDATE()
        WHERE m.watch_list_id = ?
        ORDER BY ss.name, m.reference`,
      [l.business_id, l.id]);
    if (rows.length) await tell(l.watcher_id, null, morningMessage(l.name, rows));
    await pool.query('UPDATE watch_lists SET last_note_on = CURDATE() WHERE id = ?', [l.id]);
  }
  return lists.length;
});

module.exports = { matterDealtWith, runMorningNotes, dealtWithMessage, morningMessage };
