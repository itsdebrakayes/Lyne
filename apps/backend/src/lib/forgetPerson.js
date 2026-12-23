/**
 * forgetPerson.js — what makes a visit a particular person's, in one place.
 *
 * Two things take a person out of a visit and leave the visit: deleting an
 * account (routes/auth.js) and the 24-month sweep (jobs/retention.js). They
 * must clear the same columns, so both build their SQL from this list. A new
 * column that holds anything a person said, or that says who they are, goes
 * here; test/db/retention.db.test.js fails until every such column is covered.
 */
const PERSONAL = {
  queue_tickets: {
    guest_name: 'NULL', guest_name_hash: 'NULL', guest_phone: 'NULL', guest_dob: 'NULL', guest_access_token: 'NULL',
    triage_answers: 'NULL', triage_flag: "'none'", visit_reason: 'NULL', readiness_note: 'NULL', transfer_note: 'NULL',
    notify_consent_at: 'NULL', sms_stop_code: 'NULL',
  },
  session_registrations: {
    guest_name: 'NULL', guest_phone: 'NULL', guest_email: 'NULL', sms_consent_at: 'NULL', sms_stop_code: 'NULL',
  },
  // The score stays; the comment is the person's own words.
  ticket_ratings: { comment: 'NULL' },
};

const columnsOf = (table) => {
  if (!PERSONAL[table]) throw new Error(`forgetPerson: no list of personal columns for "${table}".`);
  return Object.entries(PERSONAL[table]);
};
const at = (alias, column) => (alias ? `${alias}.${column}` : column);

/** The SET list that clears a row: "guest_name = NULL, guest_phone = NULL, …". */
const clearing = (table, alias) => columnsOf(table).map(([c, empty]) => `${at(alias, c)} = ${empty}`).join(', ');

/** True for a row that still holds any of it. */
const holding = (table, alias) => `(${columnsOf(table)
  .map(([c, empty]) => (empty === 'NULL' ? `${at(alias, c)} IS NOT NULL` : `${at(alias, c)} <> ${empty}`)).join(' OR ')})`;

/**
 * Clears it from every row `where` finds. Code can reach a server before its
 * migration does, and a person must be able to delete their account that day
 * too: a column that does not exist yet holds nothing, so the rest are cleared
 * without it. Any other error stops the deletion.
 */
async function forget(conn, table, where, params) {
  const missing = (err) => { if (err.code !== 'ER_BAD_FIELD_ERROR') throw err; };
  try {
    await conn.query(`UPDATE ${table} SET ${clearing(table)} WHERE ${where}`, params);
  } catch (err) {
    missing(err);
    for (const [column, empty] of columnsOf(table)) {
      await conn.query(`UPDATE ${table} SET ${column} = ${empty} WHERE ${where}`, params).catch(missing);
    }
  }
}

module.exports = { PERSONAL, clearing, holding, forget };
