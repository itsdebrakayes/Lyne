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
 * DESTRUCTIVE BY DESIGN. Two safeguards:
 *   • It runs in dry-run unless RETENTION_ENABLED=true, so a new deployment
 *     reports what it *would* remove before it removes anything.
 *   • Every pass logs per-table counts, so there is a record of what went.
 */
const pool = require('../db/pool');
const { DEFAULT_KEEP_DAYS: COURT_KEEP_DAYS } = require('../routes/courtRecord');

const months = (name, fallback) => {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
};

const CONFIG = {
  // "no longer than 24 months after last use" — identity documents and scans
  documents: months('RETENTION_DOCUMENTS_MONTHS', 24),
  // "24 months, then anonymised" — tickets and visit history
  visits: months('RETENTION_VISITS_MONTHS', 24),
  // "12 months" — security logs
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
                      AND w.erased_at IS NULL AND w.outcome <> 'stood_down')`;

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
      count: 'SELECT COUNT(*) AS n FROM intake_forms WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH)',
      run: 'DELETE FROM intake_forms WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH)',
      params: [CONFIG.documents],
    },

    // ── The court record ──────────────────────────────────────────────────
    // The court's own case system is the record (routes/courtRecord.js). Once
    // it has confirmed an outcome, and the court's chosen number of days after
    // the hearing has passed, the case details here go: the case number, the
    // clerk's note, the sitting's list, and the case number people registered
    // with. What stays is counts. Nothing is touched while any outcome of that
    // sitting is still waiting for the court's system. Stood down is never
    // sent, so it only waits for the days.
    {
      label: 'hearing_outcomes (case details, back with the court)',
      count: `SELECT COUNT(*) AS n FROM hearing_outcomes o
                LEFT JOIN court_record_settings s ON s.business_id = o.business_id
               WHERE o.erased_at IS NULL AND (o.delivered_at IS NOT NULL OR o.outcome = 'stood_down')
                 AND DATE(o.recorded_at) <= CURDATE() - INTERVAL COALESCE(s.keep_days, ?) DAY`,
      run: `UPDATE hearing_outcomes o
              LEFT JOIN court_record_settings s ON s.business_id = o.business_id
               SET o.reference = NULL, o.reference_key = NULL, o.note = NULL, o.erased_at = NOW()
             WHERE o.erased_at IS NULL AND (o.delivered_at IS NOT NULL OR o.outcome = 'stood_down')
               AND DATE(o.recorded_at) <= CURDATE() - INTERVAL COALESCE(s.keep_days, ?) DAY`,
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
    // row to a human. The verification code goes too — it is a credential, and
    // a two-year-old one has no reason to exist.
    {
      label: 'queue_tickets (anonymised)',
      count: `SELECT COUNT(*) AS n FROM queue_tickets
              WHERE joined_at < DATE_SUB(NOW(), INTERVAL ? MONTH)
                AND (user_id IS NOT NULL OR guest_name IS NOT NULL OR guest_phone IS NOT NULL)`,
      run: `UPDATE queue_tickets
            SET user_id = NULL, guest_name = NULL, guest_phone = NULL, verification_code = NULL
            WHERE joined_at < DATE_SUB(NOW(), INTERVAL ? MONTH)
              AND (user_id IS NOT NULL OR guest_name IS NOT NULL OR guest_phone IS NOT NULL)`,
      params: [CONFIG.visits],
    },
    {
      label: 'visit_history',
      count: 'SELECT COUNT(*) AS n FROM visit_history WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH)',
      run: 'DELETE FROM visit_history WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH)',
      params: [CONFIG.visits],
    },

    // ── Capacity ──────────────────────────────────────────────────────────
    /* Batched, unlike every other step. This table is two orders of magnitude
       larger than the rest, and visit_date is only ever a secondary column in
       the composite indexes — so one unbounded DELETE means a full scan holding
       locks the whole way, on a managed node with a gigabyte or two of RAM. A
       batch is a bounded amount of work that can be retried. */
    {
      label: 'wait_time_records (raw measurements)',
      count: 'SELECT COUNT(*) AS n FROM wait_time_records WHERE visit_date < DATE_SUB(CURDATE(), INTERVAL ? MONTH)',
      run: 'DELETE FROM wait_time_records WHERE visit_date < DATE_SUB(CURDATE(), INTERVAL ? MONTH) LIMIT ?',
      params: [CONFIG.measurements],
      batch: 10000,
    },

    // ── Security and housekeeping ─────────────────────────────────────────
    {
      label: 'audit_logs',
      count: 'SELECT COUNT(*) AS n FROM audit_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH)',
      run: 'DELETE FROM audit_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL ? MONTH)',
      params: [CONFIG.audit],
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
