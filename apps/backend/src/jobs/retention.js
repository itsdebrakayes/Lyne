/**
 * retention.js — enforces the retention periods the Privacy Policy promises.
 *
 * The policy states how long we keep each category of data. Until this existed
 * nothing expired anything, so the policy described a system we did not have —
 * and the gap between a published retention promise and actual behaviour is
 * exactly what a regulator looks for. This closes it.
 *
 * Periods are configurable so legal review can move them without a code change,
 * but the defaults are the numbers written in the policy. If you change one
 * here, change it there.
 *
 * DESTRUCTIVE BY DESIGN. Three safeguards:
 *   • It runs in dry-run unless RETENTION_ENABLED=true, so a new deployment
 *     reports what it *would* remove before it removes anything.
 *   • Every pass logs per-table counts, so there is a record of what went.
 *   • An organisation can pause it for some days at a location while a
 *     complaint or a case about them is open (lib/recordKeeping.js). Every step
 *     that erases an organisation's records asks; test/db/retention.db.test.js
 *     fails on a new one that does not.
 */
const pool = require('../db/pool');
const { DEFAULT_KEEP_DAYS: COURT_KEEP_DAYS, UNCONFIRMED_KEEP_DAYS } = require('../routes/courtRecord');
const { clearing, holding } = require('../lib/forgetPerson');
const { paused, ticketPaused, anyPause, pastAuditRecord } = require('../lib/recordKeeping');

const months = (name, fallback) => {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
};

const CONFIG = {
  // "no longer than 24 months after last use" — identity documents and scans
  documents: months('RETENTION_DOCUMENTS_MONTHS', 24),
  // "24 months, then anonymised" — tickets, bookings and everything else about a visit
  visits: months('RETENTION_VISITS_MONTHS', 24),
  // "12 months" — the address and device behind an action, customers' own actions,
  // the logs of texts and emails sent, and invitations. What staff did stays for
  // the organisation's audit years (lib/recordKeeping.js).
  audit: months('RETENTION_AUDIT_MONTHS', 12),
  /* Raw timing measurements. NOT a privacy period — wait_time_records holds no
     personal data, only durations and counts. This is a capacity limit, and it
     is here because without one the table grows forever: it was 793 MB of an
     806 MB database after 35 days across 32 branches, and nothing ever removed
     a row.

     12 months is chosen against what actually reads the table:
       • the wait-time model trains on MODEL_HISTORY_DAYS, default 150
       • no analytics route looks back further than 90 days
       • the long view lives in analytics_summaries, which is already rolled up
         per branch per day and is roughly 700x smaller

     So a year keeps more than twice what anything reads. Do not set this below
     the model's window — around 6 months is the floor before the ETA starts
     training on less data than it was tuned for. */
  measurements: months('RETENTION_MEASUREMENTS_MONTHS', 12),
};

/**
 * The codes a person shows are NOT NULL and unique, so they are replaced, not
 * emptied: a code nobody was ever given. It reads `id`, so it differs per row.
 */
const deadCode = (id) => `LEFT(SHA2(CONCAT(${id}, RAND()), 256), 12)`;

/** Longest an outcome the court's system never confirmed is kept (routes/courtRecord.js). */
const NEVER_CONFIRMED = `INTERVAL ${UNCONFIRMED_KEEP_DAYS} DAY`;

/**
 * The rows (as `alias`) of a court sitting that is past the court's keep
 * window, with nothing of it still waiting to go back. `set` makes it an UPDATE.
 */
const courtSittingDone = (alias, set = '') => `
  JOIN scheduled_sessions ss ON ss.id = ${alias}.session_id
  JOIN businesses b ON b.id = ss.business_id AND b.sector = 'judiciary'
  LEFT JOIN court_record_settings s ON s.business_id = ss.business_id
  ${set}
 WHERE ss.session_date <= CURDATE() - INTERVAL COALESCE(s.keep_days, ?) DAY
   AND NOT EXISTS (SELECT 1 FROM hearing_outcomes w
                    WHERE w.session_id = ss.id AND w.delivered_at IS NULL
                      AND w.erased_at IS NULL AND w.outcome <> 'stood_down'
                      AND DATE(w.recorded_at) > CURDATE() - ${NEVER_CONFIRMED})
   AND NOT ${paused('ss.business_id', 'ss.branch_id', 'ss.session_date')}`;

/** A court outcome whose case details go now: confirmed and past the court's days, or never confirmed in time. */
const COURT_OUTCOME_DONE = `o.erased_at IS NULL AND (
      ((o.delivered_at IS NOT NULL OR o.outcome = 'stood_down')
        AND DATE(o.recorded_at) <= CURDATE() - INTERVAL COALESCE(s.keep_days, ?) DAY)
      OR DATE(o.recorded_at) <= CURDATE() - ${NEVER_CONFIRMED})
    AND NOT ${paused('o.business_id', 'os.branch_id', 'COALESCE(os.session_date, DATE(o.recorded_at))')}`;

const COURT_OUTCOMES = `hearing_outcomes o
              LEFT JOIN scheduled_sessions os ON os.id = o.session_id
              LEFT JOIN court_record_settings s ON s.business_id = o.business_id`;

const INTAKE_PAUSED = paused('(SELECT sv.business_id FROM services sv WHERE sv.id = intake_forms.service_id)', 'NULL', 'intake_forms.created_at');
const MEASUREMENT_PAUSED = paused('wait_time_records.business_id', 'wait_time_records.branch_id', 'wait_time_records.visit_date');
const AUDIT_PAUSED = paused('audit_logs.business_id', 'NULL', 'audit_logs.created_at');
const AUDIT_TO_STRIP = `audit_logs.created_at < DATE_SUB(NOW(), INTERVAL ? MONTH)
              AND (ip_address IS NOT NULL OR user_agent IS NOT NULL OR u.id IS NOT NULL) AND NOT ${AUDIT_PAUSED}`;
/** A member of staff whose account was switched off, at an organisation with nothing paused. */
const STAFF_LEFT = `staff.is_active = 0 AND NOT ${anyPause('staff.business_id')}`;
const STAFF_DONE = `${pastAuditRecord('staff.business_id', 'staff.updated_at')}
              AND NOT EXISTS (SELECT 1 FROM audit_logs al WHERE al.actor_id = staff.id)
              AND NOT EXISTS (SELECT 1 FROM staff_shifts sh WHERE sh.staff_id = staff.id)`;
/** A visit past its 24 months, or one whose person deleted their account during a pause that has since ended. */
const FORGET_TICKET = `(t.joined_at < DATE_SUB(NOW(), INTERVAL ? MONTH) OR t.forget_asked_at IS NOT NULL)
              AND (t.user_id IS NOT NULL OR ${holding('queue_tickets', 't')})
              AND NOT ${paused('br.business_id', 'br.id', 't.joined_at')}`;
const TICKETS = 'queue_tickets t JOIN queues q ON q.id = t.queue_id JOIN branches br ON br.id = q.branch_id';
const FORGET_BOOKING = `(ss.session_date < DATE_SUB(CURDATE(), INTERVAL ? MONTH) OR r.forget_asked_at IS NOT NULL)
              AND (r.user_id IS NOT NULL OR r.reference IS NOT NULL OR ${holding('session_registrations', 'r')})
              AND NOT ${paused('ss.business_id', 'ss.branch_id', 'ss.session_date')}`;
const FORGET_RATING = `(created_at < DATE_SUB(NOW(), INTERVAL ? MONTH) OR forget_asked_at IS NOT NULL)
              AND (user_id IS NOT NULL OR ${holding('ticket_ratings')}) AND NOT ${ticketPaused('ticket_id')}`;

/* A customer's own actions, which are no part of an organisation's audit record.
   That an account was deleted is: it names nobody, and it is the proof. */
const CUSTOMER_ACTION = `((actor_type = 'user' AND action <> 'delete_account') OR (actor_type = 'anonymous' AND business_id IS NULL))`;

const ofQueue = (column) => `(SELECT br.${column} FROM queues q JOIN branches br ON br.id = q.branch_id WHERE q.id = queue_tickets.queue_id)`;
const ofTicket = (column) => `(SELECT br.${column} FROM queue_tickets t JOIN queues q ON q.id = t.queue_id JOIN branches br ON br.id = q.branch_id
                WHERE t.id = queue_events.ticket_id)`;
const employer = (table) => `(SELECT st.business_id FROM staff st WHERE st.id = ${table}.staff_id)`;

/**
 * Where a member of staff's own work is written. When the audit record ends,
 * their name comes off it (`clear`) and the visit, sitting or change stays as
 * a count; a row that is only about them goes (`drop`).
 */
const STAFF_WORK = [
  { table: 'queue_tickets', clear: ['served_by_staff_id'], day: 'joined_at', business: ofQueue('business_id'), branch: ofQueue('id') },
  { table: 'queue_events', clear: ['triggered_by_staff_id'], day: 'event_timestamp', business: ofTicket('business_id'), branch: ofTicket('id') },
  { table: 'hearing_outcomes', clear: ['recorded_by'], day: 'recorded_at' }, // no location, so any pause that day keeps it
  { table: 'scheduled_sessions', clear: ['ended_by', 'checked_by'], day: 'session_date', branch: 'scheduled_sessions.branch_id' },
  { table: 'target_changes', clear: ['changed_by'], day: 'changed_at', branch: 'target_changes.branch_id' },
  { table: 'branch_closures', clear: ['created_by', 'lifted_by'], day: 'starts_on', branch: 'branch_closures.branch_id' },
  { table: 'list_feed_imports', clear: ['uploaded_by'], day: 'received_at' },
  { table: 'staff_shifts', drop: true, day: 'clocked_in_at', business: employer('staff_shifts'), branch: 'staff_shifts.branch_id' },
  { table: 'counter_sittings', drop: true, day: 'opened_at', business: employer('counter_sittings') },
  { table: 'staff_assignments', drop: true, day: 'assignment_date', business: employer('staff_assignments') },
];

/**
 * Each step is (label, sql, params). Ordered so the most sensitive data goes
 * first: if a later step fails, the documents are already gone rather than
 * still sitting there because an unrelated table errored.
 */
function buildSteps() {
  return [
    // Identity documents: none are held on the server. ocr_results was dropped
    // by migration 050 (11 Nov 2026); TRN and national ID stay on the phone.
    {
      label: 'intake_forms (submitted form data)',
      count: `SELECT COUNT(*) AS n FROM intake_forms WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH) AND NOT ${INTAKE_PAUSED}`,
      run: `DELETE FROM intake_forms WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH) AND NOT ${INTAKE_PAUSED}`,
      params: [CONFIG.documents],
    },

    // ── The court record ──────────────────────────────────────────────────
    // The court's own case system is the record (routes/courtRecord.js). Once
    // it has confirmed an outcome, and the court's chosen number of days after
    // the hearing has passed, the case details here go: the case number, the
    // clerk's note, the sitting's list, and the case number people registered
    // with. What stays is counts. A sitting waits while any outcome of it is
    // still waiting for the court's system, but not for ever: an outcome that
    // system never confirms is erased UNCONFIRMED_KEEP_DAYS after it was
    // recorded, and the court is warned on its own screens for the last week.
    // Stood down is never sent, so it only waits for the days.
    {
      label: 'hearing_outcomes (case details, back with the court)',
      count: `SELECT COUNT(*) AS n FROM ${COURT_OUTCOMES} WHERE ${COURT_OUTCOME_DONE}`,
      run: `UPDATE ${COURT_OUTCOMES}
               SET o.reference = NULL, o.reference_key = NULL, o.note = NULL, o.erased_at = NOW()
             WHERE ${COURT_OUTCOME_DONE}`,
      params: [COURT_KEEP_DAYS],
    },
    {
      label: 'session_cause_list (a court sitting\'s list, back with the court)',
      count: `SELECT COUNT(*) AS n FROM session_cause_list cl ${courtSittingDone('cl')}`,
      run: `DELETE cl FROM session_cause_list cl ${courtSittingDone('cl')}`,
      params: [COURT_KEEP_DAYS],
    },
    {
      label: 'session_registrations (case numbers, back with the court)',
      count: `SELECT COUNT(*) AS n FROM session_registrations r ${courtSittingDone('r')} AND r.reference IS NOT NULL`,
      run: `UPDATE session_registrations r ${courtSittingDone('r', 'SET r.reference = NULL')} AND r.reference IS NOT NULL`,
      params: [COURT_KEEP_DAYS],
    },

    // A matter still waiting for its next list is held only as a fingerprint
    // (utils/nextDates.js). A month after the date it was given, no list is
    // coming, so that goes too.
    {
      label: 'hearing_outcomes (waiting for a next list that never came)',
      count: 'SELECT COUNT(*) AS n FROM hearing_outcomes WHERE next_match IS NOT NULL AND COALESCE(next_date, DATE(recorded_at)) < CURDATE() - INTERVAL 30 DAY',
      run: 'UPDATE hearing_outcomes SET next_match = NULL WHERE next_match IS NOT NULL AND COALESCE(next_date, DATE(recorded_at)) < CURDATE() - INTERVAL 30 DAY',
      params: [],
    },

    // A watch list holds a case number only while Lyne holds that matter
    // anywhere else: once its outcomes and list entries above are gone, it
    // leaves every watch list too (migration 060).
    {
      label: 'watch_list_matters (case numbers no longer held elsewhere)',
      count: `SELECT COUNT(*) AS n FROM watch_list_matters m JOIN watch_lists w ON w.id = m.watch_list_id
               WHERE NOT EXISTS (SELECT 1 FROM hearing_outcomes o WHERE o.business_id = w.business_id AND o.reference_key = m.reference_key)
                 AND NOT EXISTS (SELECT 1 FROM session_cause_list cl JOIN scheduled_sessions ss ON ss.id = cl.session_id
                                  WHERE ss.business_id = w.business_id AND cl.reference_key = m.reference_key)`,
      run: `DELETE m FROM watch_list_matters m JOIN watch_lists w ON w.id = m.watch_list_id
             WHERE NOT EXISTS (SELECT 1 FROM hearing_outcomes o WHERE o.business_id = w.business_id AND o.reference_key = m.reference_key)
               AND NOT EXISTS (SELECT 1 FROM session_cause_list cl JOIN scheduled_sessions ss ON ss.id = cl.session_id
                                WHERE ss.business_id = w.business_id AND cl.reference_key = m.reference_key)`,
      params: [],
    },

    // ── Visits ────────────────────────────────────────────────────────────
    // Tickets are ANONYMISED rather than deleted: the agency keeps its
    // operational record that a person was served at a given time, which is
    // what its service statistics are built from, with nothing left tying the
    // row to a human. What counts as the person's is lib/forgetPerson.js, the
    // same list account deletion uses.
    {
      label: 'queue_tickets (anonymised)',
      count: `SELECT COUNT(*) AS n FROM ${TICKETS} WHERE ${FORGET_TICKET}`,
      run: `UPDATE ${TICKETS}
            SET ${clearing('queue_tickets', 't')}, t.user_id = NULL, t.verification_code = ${deadCode('t.id')}, t.forget_asked_at = NULL
            WHERE ${FORGET_TICKET}`,
      params: [CONFIG.visits],
    },
    {
      label: 'session_registrations (anonymised)',
      count: `SELECT COUNT(*) AS n FROM session_registrations r JOIN scheduled_sessions ss ON ss.id = r.session_id WHERE ${FORGET_BOOKING}`,
      run: `UPDATE session_registrations r JOIN scheduled_sessions ss ON ss.id = r.session_id
            SET ${clearing('session_registrations', 'r')}, r.user_id = NULL, r.reference = NULL, r.registration_code = ${deadCode('r.id')}, r.forget_asked_at = NULL
            WHERE ${FORGET_BOOKING}`,
      params: [CONFIG.visits],
    },
    {
      // Any organisation's appointment list; a court's has gone long before.
      label: 'session_cause_list (old lists)',
      count: `SELECT COUNT(*) AS n FROM session_cause_list cl JOIN scheduled_sessions ss ON ss.id = cl.session_id
              WHERE ss.session_date < DATE_SUB(CURDATE(), INTERVAL ? MONTH) AND NOT ${paused('ss.business_id', 'ss.branch_id', 'ss.session_date')}`,
      run: `DELETE cl FROM session_cause_list cl JOIN scheduled_sessions ss ON ss.id = cl.session_id
            WHERE ss.session_date < DATE_SUB(CURDATE(), INTERVAL ? MONTH) AND NOT ${paused('ss.business_id', 'ss.branch_id', 'ss.session_date')}`,
      params: [CONFIG.visits],
    },
    {
      label: 'ticket_ratings (anonymised)',
      count: `SELECT COUNT(*) AS n FROM ticket_ratings WHERE ${FORGET_RATING}`,
      run: `UPDATE ticket_ratings SET ${clearing('ticket_ratings')}, user_id = NULL, forget_asked_at = NULL WHERE ${FORGET_RATING}`,
      params: [CONFIG.visits],
    },
    {
      // What staff wrote against a ticket. The event itself, and its times, stay.
      label: 'queue_events (notes)',
      count: `SELECT COUNT(*) AS n FROM queue_events WHERE notes IS NOT NULL AND event_timestamp < DATE_SUB(NOW(), INTERVAL ? MONTH) AND NOT ${ticketPaused('queue_events.ticket_id')}`,
      run: `UPDATE queue_events SET notes = NULL WHERE notes IS NOT NULL AND event_timestamp < DATE_SUB(NOW(), INTERVAL ? MONTH) AND NOT ${ticketPaused('queue_events.ticket_id')} LIMIT ?`,
      params: [CONFIG.visits],
      batch: 10000,
    },
    ...[
      ['notifications', 'sent_at', ticketPaused('notifications.ticket_id')],
      ['line_helper_requests', 'created_at', paused('line_helper_requests.business_id', 'line_helper_requests.branch_id', 'line_helper_requests.created_at')],
      // A flag or a watch in use stays as long as the organisation keeps it.
      ['patient_flags', 'cleared_at', anyPause('patient_flags.business_id')],
      ['case_watches', 'ended_at', anyPause('case_watches.business_id')],
      ['visit_history', 'created_at', paused('visit_history.business_id', 'visit_history.branch_id', 'visit_history.visit_date')],
    ].map(([table, when, keep]) => ({
      label: `${table} (old)`,
      count: `SELECT COUNT(*) AS n FROM ${table} WHERE ${when} < DATE_SUB(NOW(), INTERVAL ? MONTH) AND NOT ${keep}`,
      run: `DELETE FROM ${table} WHERE ${when} < DATE_SUB(NOW(), INTERVAL ? MONTH) AND NOT ${keep}`,
      params: [CONFIG.visits],
    })),

    // ── Capacity ──────────────────────────────────────────────────────────
    /* Batched, unlike every other step. This table is two orders of magnitude
       larger than the rest, and visit_date is only ever a secondary column in
       the composite indexes — so one unbounded DELETE means a full scan holding
       locks the whole way, on a managed node with a gigabyte or two of RAM. A
       batch is a bounded amount of work that can be retried. */
    {
      label: 'wait_time_records (raw measurements)',
      count: `SELECT COUNT(*) AS n FROM wait_time_records WHERE visit_date < DATE_SUB(CURDATE(), INTERVAL ? MONTH) AND NOT ${MEASUREMENT_PAUSED}`,
      run: `DELETE FROM wait_time_records WHERE visit_date < DATE_SUB(CURDATE(), INTERVAL ? MONTH) AND NOT ${MEASUREMENT_PAUSED} LIMIT ?`,
      params: [CONFIG.measurements],
      batch: 10000,
    },

    // ── Security and housekeeping ─────────────────────────────────────────
    {
      label: 'audit_logs (customers\' own actions)',
      count: `SELECT COUNT(*) AS n FROM audit_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH) AND ${CUSTOMER_ACTION} AND NOT ${AUDIT_PAUSED}`,
      run: `DELETE FROM audit_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH) AND ${CUSTOMER_ACTION} AND NOT ${AUDIT_PAUSED}`,
      params: [CONFIG.audit],
    },
    {
      // What makes the rest a record of staff and of nobody else.
      label: 'audit_logs (address, device, and which customer)',
      count: `SELECT COUNT(*) AS n FROM audit_logs LEFT JOIN users u ON u.id = audit_logs.resource_id WHERE ${AUDIT_TO_STRIP}`,
      run: `UPDATE audit_logs LEFT JOIN users u ON u.id = audit_logs.resource_id
               SET ip_address = NULL, user_agent = NULL, resource_id = IF(u.id IS NULL, resource_id, NULL)
             WHERE ${AUDIT_TO_STRIP}`,
      params: [CONFIG.audit],
    },
    ...[
      ['sms_log', 'created_at', `AND NOT ${ticketPaused('sms_log.ticket_id')}`],
      ['email_log', 'created_at', ''],
      ['staff_invites', 'expires_at', ''],
    ].map(([table, when, keep]) => ({
      label: `${table} (old)`,
      count: `SELECT COUNT(*) AS n FROM ${table} WHERE ${when} < DATE_SUB(NOW(), INTERVAL ? MONTH) ${keep}`,
      run: `DELETE FROM ${table} WHERE ${when} < DATE_SUB(NOW(), INTERVAL ? MONTH) ${keep}`,
      params: [CONFIG.audit],
    })),

    // ── The end of the audit record ───────────────────────────────────────
    {
      label: 'audit_logs (past the organisation\'s audit years)',
      count: `SELECT COUNT(*) AS n FROM audit_logs WHERE ${pastAuditRecord('audit_logs.business_id', 'audit_logs.created_at')} AND NOT ${AUDIT_PAUSED}`,
      run: `DELETE FROM audit_logs WHERE ${pastAuditRecord('audit_logs.business_id', 'audit_logs.created_at')} AND NOT ${AUDIT_PAUSED} LIMIT ?`,
      params: [],
      batch: 10000,
    },
    ...STAFF_WORK.map(({ table, clear, drop, day, business = `${table}.business_id`, branch = 'NULL' }) => {
      const at = `${table}.${day}`;
      const named = drop ? '' : `(${clear.map((c) => `${table}.${c} IS NOT NULL`).join(' OR ')}) AND `;
      const where = `${named}${pastAuditRecord(business, at)} AND NOT ${paused(business, branch, at)}`;
      return {
        label: `${table} (${drop ? 'staff' : 'who on the staff it was'}, past the audit years)`,
        count: `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`,
        run: drop
          ? `DELETE FROM ${table} WHERE ${where} LIMIT ?`
          : `UPDATE ${table} SET ${clear.map((c) => `${c} = NULL`).join(', ')} WHERE ${where} LIMIT ?`,
        params: [],
        batch: 10000,
      };
    }),
    {
      label: 'erasure_pauses (lifted, past the audit years)',
      count: `SELECT COUNT(*) AS n FROM erasure_pauses WHERE ${pastAuditRecord('erasure_pauses.business_id', 'erasure_pauses.lifted_at')}`,
      run: `DELETE FROM erasure_pauses WHERE ${pastAuditRecord('erasure_pauses.business_id', 'erasure_pauses.lifted_at')}`,
      params: [],
    },
    {
      // Somebody who left: the audit record needs their name, not how to reach them.
      label: 'staff (contact details of people who left)',
      count: `SELECT COUNT(*) AS n FROM staff WHERE ${STAFF_LEFT} AND updated_at < DATE_SUB(NOW(), INTERVAL ? MONTH) AND (phone IS NOT NULL OR date_of_birth IS NOT NULL OR address IS NOT NULL)`,
      run: `UPDATE staff SET phone = NULL, date_of_birth = NULL, address = NULL, updated_at = updated_at
             WHERE ${STAFF_LEFT} AND updated_at < DATE_SUB(NOW(), INTERVAL ? MONTH) AND (phone IS NOT NULL OR date_of_birth IS NOT NULL OR address IS NOT NULL)`,
      params: [CONFIG.visits],
    },
    {
      // Their name goes with the last thing they did.
      label: 'staff (people who left, past the audit years)',
      count: `SELECT COUNT(*) AS n FROM staff WHERE ${STAFF_LEFT} AND ${STAFF_DONE}`,
      run: `DELETE FROM staff WHERE ${STAFF_LEFT} AND ${STAFF_DONE}`,
      params: [],
    },
    {
      // Not a retention promise — a revocation past its expiry can never match
      // a live token again, so keeping it only grows the table.
      label: 'token_revocations (expired)',
      count: 'SELECT COUNT(*) AS n FROM token_revocations WHERE expires_at < NOW()',
      run: 'DELETE FROM token_revocations WHERE expires_at < NOW()',
      params: [],
    },
    {
      label: 'user_sessions (expired)',
      count: 'SELECT COUNT(*) AS n FROM user_sessions WHERE expires_at IS NOT NULL AND expires_at < NOW()',
      run: 'DELETE FROM user_sessions WHERE expires_at IS NOT NULL AND expires_at < NOW()',
      params: [],
    },
  ];
}

/**
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<{ dryRun: boolean, config: object, results: Array<{label: string, rows: number, error?: string}> }>}
 */
async function runRetentionSweep(options = {}) {
  const dryRun = options.dryRun ?? process.env.RETENTION_ENABLED !== 'true';
  const results = [];

  for (const step of buildSteps()) {
    try {
      if (dryRun) {
        const [rows] = await pool.query(step.count, step.params);
        results.push({ label: step.label, rows: Number(rows[0]?.n || 0) });
      } else if (step.batch) {
        /* Delete in bounded passes until a pass removes nothing. The iteration
           cap is a guard against a malformed predicate turning this into an
           endless loop against production — it stops, and the next scheduled
           sweep picks up whatever is left rather than the job running away. */
        let removed = 0;
        for (let pass = 0; pass < 200; pass += 1) {
          const [outcome] = await pool.query(step.run, [...step.params, step.batch]);
          const n = Number(outcome.affectedRows || 0);
          removed += n;
          if (n < step.batch) break;
        }
        results.push({ label: step.label, rows: removed });
      } else {
        const [outcome] = await pool.query(step.run, step.params);
        results.push({ label: step.label, rows: Number(outcome.affectedRows || 0) });
      }
    } catch (err) {
      // One bad table must not stop the rest — the sensitive steps run first
      // precisely so a failure later still leaves the important work done.
      console.error(`[Retention] ${step.label} failed:`, err.message);
      results.push({ label: step.label, rows: 0, error: err.message });
    }
  }

  const total = results.reduce((sum, r) => sum + r.rows, 0);
  const verb = dryRun ? 'would affect' : 'affected';
  console.log(`[Retention] Sweep ${verb} ${total} rows.`);
  for (const r of results) {
    if (r.error) console.log(`[Retention]   ${r.label}: ERROR — ${r.error}`);
    else if (r.rows > 0) console.log(`[Retention]   ${r.label}: ${r.rows}`);
  }
  if (dryRun) {
    console.log('[Retention] DRY RUN — nothing was deleted. Set RETENTION_ENABLED=true to enforce.');
  }

  return { dryRun, config: CONFIG, results };
}

module.exports = { runRetentionSweep, RETENTION_CONFIG: CONFIG, __internals: { buildSteps } };
