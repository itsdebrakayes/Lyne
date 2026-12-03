/**
 * listFeed.js — the court's list, arriving by itself (migration 056).
 *
 *   POST /api/list-feed/lists          the connector sends an encrypted export
 *   POST /api/list-feed/upload         a registrar drops the list in by hand
 *   GET  /api/list-feed/imports        what arrived, and what needs fixing
 *   POST /api/list-feed/publish        publish a range of imported draft sittings
 *   GET  /api/list-feed/keys           the computers allowed to send
 *   POST /api/list-feed/keys           allow another one (the token is shown once)
 *   DELETE /api/list-feed/keys/:id     stop one, for good
 *
 * THE SHAPE OF AN IMPORT
 *
 *   envelope ─▶ open (proves the sender) ─▶ read the file ─▶ group into sittings
 *            ─▶ create or update each sitting ─▶ replace its list ─▶ log it
 *
 * "Read the file" accepts what a registry actually has: a CSV export
 * (utils/courtList.js) or the printed weekly "List of Sittings", as the PDF or
 * as text (utils/sittingsList.js). Either way the rows come out the same shape.
 *
 * One sitting is one court, one date, one courtroom. It is found again by its
 * external_ref, so the registry can send the week on Sunday and a corrected
 * file on Wednesday without anybody ending up with two sittings or two places.
 *
 * The file itself is never stored: only the fields a sitting needs are kept,
 * and the matter title (it names people) is sealed. A row we cannot place is
 * reported with its row number and the reason, never dropped silently, and
 * never guessed: an unknown courtroom would send people to the wrong room.
 */
const express = require('express');

const router = express.Router();
const crypto = require('crypto');
const { randomUUID: uuidv4 } = require('crypto');
const { z } = require('zod');
const pool = require('../db/pool');
const { seal } = require('../lib/fieldCrypto');
const { createToken } = require('../lib/listFeedEnvelope');
const { openFromConnector, REFUSED } = require('../lib/connectorDoor');
const { readCourtList, groupSittings } = require('../utils/courtList');
const { readSittingsList, looksLikeSittingsList } = require('../utils/sittingsList');
const { pdfLines, isPdf } = require('../lib/pdfText');
const { requireAuth } = require('../middleware/auth');
const {
  requireStaffRole, assertBusinessAccess, scopedBusinessId, scopedBranchId,
} = require('../middleware/tenantAccess');
const { auditLog } = require('../middleware/auditLog');

const MAX_PROBLEMS_KEPT = 200;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Turn whatever arrived into rows. `file` is { content } (text) or
 * { content_base64 } (a PDF, or text the connector did not decode).
 * Returns { format, sha, read }, where read is { error, rows, problems }.
 */
async function readAnyList(file) {
  let text = typeof file?.content === 'string' ? file.content : null;
  let bytes = null;
  if (text === null && typeof file?.content_base64 === 'string') bytes = Buffer.from(file.content_base64, 'base64');
  if (text === null && !bytes) return { format: null, sha: sha256(''), read: { error: 'The file is empty.', rows: [], problems: [] } };

  if (bytes && isPdf(bytes)) {
    const sha = sha256(bytes);
    try {
      return { format: 'list_of_sittings', sha, read: readSittingsList(await pdfLines(bytes)) };
    } catch (err) {
      return { format: 'list_of_sittings', sha, read: { error: err.message.slice(0, 250), rows: [], problems: [] } };
    }
  }
  if (bytes) text = bytes.toString('utf8');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (looksLikeSittingsList(lines)) return { format: 'list_of_sittings', sha: sha256(text), read: readSittingsList(lines) };
  return { format: 'csv', sha: sha256(text), read: readCourtList(text) };
}

/* What a sitting looked like to the person who checked it: if a later file
   changes any of this, the check no longer holds. */
const listPrint = (s) => [s.presiding || '', s.starts_at || '', s.room || '',
  ...s.entries.map((e) => `${e.reference_key}@${e.time || ''}:${e.hearingType || ''}`).sort()].join('|');

function shapeImport(row) {
  if (!row) return null;
  let problems = row.problems;
  if (typeof problems === 'string') { try { problems = JSON.parse(problems); } catch { problems = []; } }
  return {
    id: row.id,
    received_at: row.received_at,
    file_name: row.file_name,
    status: row.status,
    rows_read: Number(row.rows_read) || 0,
    rows_loaded: Number(row.rows_loaded) || 0,
    sittings_created: Number(row.sittings_created) || 0,
    sittings_updated: Number(row.sittings_updated) || 0,
    first_date: row.first_date,
    last_date: row.last_date,
    problems: Array.isArray(problems) ? problems : [],
    error: row.error || null,
    format: row.format || 'csv',
    key_label: row.key_label || null,
    uploaded_by_name: row.uploaded_by_name || null,
  };
}

/* An import as staff see it, with the key's label and who dropped it in. */
const IMPORT_QUERY = `
  SELECT i.id, i.received_at, i.file_name, i.status, i.rows_read, i.rows_loaded,
         i.sittings_created, i.sittings_updated,
         DATE_FORMAT(i.first_date, '%Y-%m-%d') AS first_date,
         DATE_FORMAT(i.last_date, '%Y-%m-%d') AS last_date,
         i.problems, i.error, i.format, k.label AS key_label, st.full_name AS uploaded_by_name
    FROM list_feed_imports i
    LEFT JOIN list_feed_keys k ON k.id = i.key_id
    LEFT JOIN staff st ON st.id = i.uploaded_by
`;

async function recordImport(conn, fields) {
  const id = uuidv4();
  await conn.query(
    `INSERT INTO list_feed_imports
       (id, business_id, key_id, file_name, content_sha256, status, rows_read, rows_loaded,
        sittings_created, sittings_updated, first_date, last_date, problems, error, format, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fields.id || id, fields.business_id, fields.key_id || null, fields.file_name, fields.sha, fields.status,
      fields.rows_read || 0, fields.rows_loaded || 0, fields.created || 0, fields.updated || 0,
      fields.first_date || null, fields.last_date || null,
      JSON.stringify((fields.problems || []).slice(0, MAX_PROBLEMS_KEPT)), fields.error || null,
      fields.format || null, fields.uploaded_by || null,
    ]
  );
  return loadImport(conn, fields.id || id);
}

async function loadImport(conn, id) {
  const [[row]] = await conn.query(
    `${IMPORT_QUERY} WHERE i.id = ?`, [id]
  );
  return shapeImport(row);
}

/**
 * Write the sittings. Runs inside the caller's transaction. A sitting that has
 * already finished or been cancelled is left exactly as it is: the day happened,
 * and a late file must not rewrite it.
 */
async function applySittings(conn, { businessId, importId, publish, sittings }) {
  let created = 0;
  let updated = 0;
  let loaded = 0;
  const problems = [];

  for (const s of sittings) {
    const secondFactor = s.entries.some((e) => e.surname) ? 'surname' : 'none';
    const where = s.venue ? `${s.room}, ${s.venue}`.slice(0, 160) : null;
    const [found] = await conn.query(
      `SELECT ss.id, ss.status, ss.checked_at, ss.presiding, ss.name AS room,
              TIME_FORMAT(ss.starts_at, '%H:%i') AS starts_at
         FROM scheduled_sessions ss WHERE ss.business_id = ? AND ss.external_ref = ? LIMIT 1 FOR UPDATE`,
      [businessId, s.external_ref]
    );
    let sessionId;
    if (found.length) {
      if (['completed', 'cancelled'].includes(found[0].status)) {
        for (const e of s.entries) {
          problems.push({ row: e.row, reference: e.reference, reason: `${s.room} on ${s.date} has already ${found[0].status === 'completed' ? 'sat' : 'been cancelled'}; not changed` });
        }
        continue;
      }
      sessionId = found[0].id;
      let stillChecked = Boolean(found[0].checked_at);
      if (stillChecked) {
        const [was] = await conn.query(
          `SELECT reference_key, TIME_FORMAT(appointment_time, '%H:%i') AS time, hearing_type AS hearingType
             FROM session_cause_list WHERE session_id = ?`, [sessionId]
        );
        stillChecked = listPrint({ ...found[0], entries: was }) === listPrint(s);
      }
      await conn.query(
        `UPDATE scheduled_sessions
            SET name = ?, presiding = ?, service_id = ?, starts_at = ?,
                capacity = GREATEST(capacity, ?), requires_eligibility = 1, second_factor = ?,
                hearing_mode = ?, venue_name = COALESCE(?, venue_name), feed_import_id = ?,
                checked_at = IF(?, checked_at, NULL), checked_by = IF(?, checked_by, NULL)
          WHERE id = ?`,
        [s.room, s.presiding, s.service_id, s.starts_at, s.entries.length, secondFactor,
          s.mode || 'in_person', where, importId, stillChecked, stillChecked, sessionId]
      );
      updated += 1;
    } else {
      sessionId = uuidv4();
      await conn.query(
        `INSERT INTO scheduled_sessions
           (id, business_id, branch_id, service_id, external_ref, feed_import_id, name, presiding,
            venue_name, hearing_mode, session_date, starts_at, capacity, requires_eligibility, second_factor,
            arrive_minutes_before, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 30, ?)`,
        [
          sessionId, businessId, s.branch_id, s.service_id, s.external_ref, importId, s.room, s.presiding,
          where, s.mode || 'in_person', s.date, s.starts_at, s.entries.length, secondFactor, publish ? 'open' : 'draft',
        ]
      );
      created += 1;
    }

    /* The file is the court's word on who is listed in this room that day, so
       anything no longer in it comes off. Registrations already made are
       untouched: a person who registered is still somebody to see at the door. */
    const keys = s.entries.map((e) => e.reference_key);
    await conn.query('DELETE FROM session_cause_list WHERE session_id = ? AND reference_key NOT IN (?)', [sessionId, keys]);
    /* Once a case number has been listed as naming nobody, it stays that way on
       every later list, even one whose wording no longer shows why. */
    const [held] = await conn.query(
      `SELECT DISTINCT cl.reference_key FROM session_cause_list cl
         JOIN scheduled_sessions ss ON ss.id = cl.session_id
        WHERE ss.business_id = ? AND cl.reference_key IN (?) AND FIND_IN_SET('restricted', cl.list_flags)`,
      [businessId, keys]
    );
    const restricted = new Set(held.map((h) => h.reference_key));
    const values = s.entries.map((e) => {
      const hide = restricted.has(e.reference_key);
      const flags = [...new Set([...(e.flags || []), ...(hide ? ['restricted'] : [])])];
      return [
        uuidv4(), sessionId, e.reference, e.reference_key, hide ? null : e.surname || null, s.room,
        e.hearingType || null, seal(hide ? null : e.title || null), e.time || null, flags.join(',') || null,
      ];
    });
    for (let i = 0; i < values.length; i += 500) {
      await conn.query(
        `INSERT INTO session_cause_list
           (id, session_id, reference, reference_key, party_surname, division, hearing_type, matter_title, appointment_time, list_flags)
         VALUES ?
         ON DUPLICATE KEY UPDATE
           reference = VALUES(reference), party_surname = VALUES(party_surname), division = VALUES(division),
           hearing_type = VALUES(hearing_type), matter_title = VALUES(matter_title),
           appointment_time = VALUES(appointment_time), list_flags = VALUES(list_flags), imported_at = CURRENT_TIMESTAMP`,
        [values.slice(i, i + 500)]
      );
    }
    loaded += values.length;
  }
  return { created, updated, loaded, problems };
}

/**
 * Read, place and apply one file for one organisation. Shared by the connector
 * and the registrar's upload, so both behave identically. Returns the HTTP
 * status and body to send.
 */
async function importList({ businessId, keyId = null, staffId = null, publish = false, file, actor, req }) {
  const fileName = String(file?.file_name || '').slice(0, 200) || null;
  const { format, sha, read } = await readAnyList(file);

  const conn = await pool.getConnection();
  try {
    const [same] = await conn.query(
      `SELECT i.id FROM list_feed_imports i
        WHERE i.business_id = ? AND i.content_sha256 = ? AND i.status = 'applied'
        ORDER BY i.received_at DESC LIMIT 1`,
      [businessId, sha]
    );
    if (same.length) return { status: 200, body: { duplicate: true, import: await loadImport(conn, same[0].id) } };

    const base = {
      business_id: businessId, key_id: keyId, uploaded_by: staffId, file_name: fileName, sha, format,
      rows_read: read.rows.length + read.problems.length,
    };
    if (read.error) {
      const imp = await recordImport(conn, { ...base, status: 'rejected', error: read.error, problems: read.problems });
      return { status: 422, body: { error: read.error, import: imp } };
    }

    const [branches] = await conn.query('SELECT id, name, closing_time FROM branches WHERE business_id = ? AND is_active = TRUE', [businessId]);
    const [services] = await conn.query('SELECT id, name FROM services WHERE business_id = ? AND is_active = TRUE', [businessId]);
    const [counters] = await conn.query(
      `SELECT c.branch_id, c.service_id, c.label FROM counters c JOIN branches b ON b.id = c.branch_id
        WHERE b.business_id = ? AND c.is_active = TRUE`,
      [businessId]
    );
    const grouped = groupSittings(read.rows, { branches, services, counters });
    const dates = grouped.sittings.map((x) => x.date).sort();
    const where = format === 'csv' ? 'Row' : 'Line';

    if (!grouped.sittings.length) {
      const first = [...read.problems, ...grouped.problems][0];
      const error = first ? `Nothing in the file could be placed. ${where} ${first.row}: ${first.reason}.` : 'The file has no rows.';
      const imp = await recordImport(conn, { ...base, status: 'rejected', error, problems: [...read.problems, ...grouped.problems] });
      return { status: 422, body: { error, import: imp } };
    }

    await conn.beginTransaction();
    const importId = uuidv4();
    const applied = await applySittings(conn, { businessId, importId, publish, sittings: grouped.sittings });
    const problems = [...read.problems, ...grouped.problems, ...applied.problems].sort((a, b) => a.row - b.row);
    await recordImport(conn, {
      ...base, id: importId, status: 'applied', rows_loaded: applied.loaded, created: applied.created, updated: applied.updated,
      first_date: dates[0], last_date: dates[dates.length - 1], problems,
    });
    await conn.query(
      `INSERT INTO audit_logs (id, actor_id, actor_type, business_id, action, resource_type, resource_id, ip_address, user_agent)
       VALUES (?, ?, ?, ?, 'list_feed_import', 'list_feed_import', ?, ?, ?)`,
      [uuidv4(), actor?.id || null, actor?.type || 'anonymous', businessId, importId, req.ip || null,
        String(req.headers['user-agent'] || '').slice(0, 255) || null]
    );
    await conn.commit();
    return { status: 201, body: { duplicate: false, import: await loadImport(conn, importId) } };
  } catch (err) {
    try { await conn.rollback(); } catch { /* not in a transaction */ }
    console.error('list-feed import:', err);
    return { status: 500, body: { error: 'The list could not be applied. Nothing was changed; send it again shortly.' } };
  } finally {
    conn.release();
  }
}

// POST /api/list-feed/lists — the connector's door. No sign-in: the envelope is
// the credential. Mounted in index.js with its own body limit, ahead of the
// general parser, because a week's list is bigger than an ordinary request.
async function receive(req, res) {
  const door = await openFromConnector(req.body, 'list');
  if (door.error) return res.status(door.status).json({ error: door.error });
  const { key, payload } = door;
  const result = await importList({
    businessId: key.business_id, keyId: key.id, publish: Boolean(key.publish_on_import),
    file: payload, actor: null, req,
  });
  res.status(result.status).json(result.body);
}

const uploadSchema = z.object({
  business_id: z.string().max(64).optional(),
  file_name: z.string().trim().max(200).optional(),
  content_base64: z.string().min(8, 'The file is empty.').max(22 * 1024 * 1024, 'The file is larger than 15 MB.'),
});

// POST /api/list-feed/upload — a registrar drops the week's list in by hand.
// Everything it makes arrives as drafts: it is published from the week check.
// Mounted in index.js ahead of the general parser, like the connector's door.
// The body is parsed only after sign-in is proven, so a stranger cannot make
// the server read a large file.
const upload = [
  requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), express.json({ limit: '22mb' }),
  async (req, res) => {
    const parsed = uploadSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request.' });
    const businessId = businessFrom(req, res, parsed.data.business_id);
    if (!businessId) return;
    const result = await importList({
      businessId, staffId: req.dbStaff?.id || null, publish: false,
      file: { file_name: parsed.data.file_name, content_base64: parsed.data.content_base64 },
      actor: { id: req.dbStaff?.id || null, type: 'staff' }, req,
    });
    res.status(result.status).json(result.body);
  },
];

// ═════════════════════════════════════════════════════════════
// STAFF
// ═════════════════════════════════════════════════════════════

function businessFrom(req, res, value) {
  const businessId = scopedBusinessId(req, value);
  if (!businessId || !assertBusinessAccess(req, businessId)) {
    res.status(403).json({ error: 'You do not have access to this organisation.' });
    return null;
  }
  return businessId;
}

// GET /api/list-feed/imports?business_id= — the last thirty files received
router.get('/imports', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), async (req, res) => {
  const businessId = businessFrom(req, res, req.query.business_id);
  if (!businessId) return;
  try {
    const [rows] = await pool.query(
      `${IMPORT_QUERY} WHERE i.business_id = ? ORDER BY i.received_at DESC LIMIT 30`,
      [businessId]
    );
    const [[drafts]] = await pool.query(
      `SELECT COUNT(*) AS cnt, DATE_FORMAT(MIN(session_date), '%Y-%m-%d') AS first_date, DATE_FORMAT(MAX(session_date), '%Y-%m-%d') AS last_date
         FROM scheduled_sessions
        WHERE business_id = ? AND status = 'draft' AND external_ref IS NOT NULL AND session_date >= CURDATE()`,
      [businessId]
    );
    res.json({
      imports: rows.map(shapeImport),
      drafts_waiting: { count: Number(drafts.cnt) || 0, first_date: drafts.first_date, last_date: drafts.last_date },
    });
  } catch (err) {
    console.error('list-feed imports:', err);
    res.status(500).json({ error: 'Failed to load the lists received.' });
  }
});

const publishSchema = z.object({
  business_id: z.string().max(64).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD.'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD.'),
});

// POST /api/list-feed/publish — the registry has checked the week; open it.
// Only imported drafts a person has ticked as checked move: nothing a machine
// read reaches the public until somebody has compared it with the court's own
// list. A sitting somebody set up by hand is theirs to publish.
router.post('/publish', requireAuth, requireStaffRole('manager', 'executive'),
  auditLog('list_feed_publish', 'scheduled_session', () => null), async (req, res) => {
    const parsed = publishSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request.' });
    const businessId = businessFrom(req, res, parsed.data.business_id);
    if (!businessId) return;
    try {
      const where = ["business_id = ?", "status = 'draft'", 'external_ref IS NOT NULL', 'session_date BETWEEN ? AND ?'];
      const params = [businessId, parsed.data.from, parsed.data.to];
      const branch = scopedBranchId(req, null);
      if (branch) { where.push('branch_id = ?'); params.push(branch); }
      const [result] = await pool.query(
        `UPDATE scheduled_sessions SET status = 'open' WHERE ${where.join(' AND ')} AND checked_at IS NOT NULL`, params
      );
      const [[left]] = await pool.query(`SELECT COUNT(*) AS cnt FROM scheduled_sessions WHERE ${where.join(' AND ')}`, params);
      res.json({ published: result.affectedRows, still_to_check: Number(left.cnt) || 0 });
    } catch (err) {
      console.error('list-feed publish:', err);
      res.status(500).json({ error: 'Failed to publish the sittings.' });
    }
  });

// GET /api/list-feed/keys?business_id= — never returns a secret
router.get('/keys', requireAuth, requireStaffRole('executive'), async (req, res) => {
  const businessId = businessFrom(req, res, req.query.business_id);
  if (!businessId) return;
  try {
    const [rows] = await pool.query(
      `SELECT k.id, k.label, k.publish_on_import, k.created_at, k.last_used_at, k.revoked_at
         FROM list_feed_keys k WHERE k.business_id = ? ORDER BY k.revoked_at IS NULL DESC, k.created_at DESC`,
      [businessId]
    );
    res.json(rows.map((r) => ({ ...r, publish_on_import: Boolean(r.publish_on_import), active: !r.revoked_at })));
  } catch (err) {
    console.error('list-feed keys:', err);
    res.status(500).json({ error: 'Failed to load the connections.' });
  }
});

const keySchema = z.object({
  business_id: z.string().max(64).optional(),
  label: z.string().trim().min(2, 'Name the computer that will send the list.').max(120),
  publish_on_import: z.boolean().optional(),
});

// POST /api/list-feed/keys — the token is in this response and nowhere else, ever
router.post('/keys', requireAuth, requireStaffRole('executive'),
  auditLog('list_feed_key_create', 'list_feed_key', () => null), async (req, res) => {
    const parsed = keySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request.' });
    const businessId = businessFrom(req, res, parsed.data.business_id);
    if (!businessId) return;
    try {
      const id = uuidv4();
      const { token, secret } = createToken(id);
      await pool.query(
        `INSERT INTO list_feed_keys (id, business_id, label, secret_sealed, publish_on_import, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, businessId, parsed.data.label, seal(secret), parsed.data.publish_on_import ? 1 : 0, req.dbStaff?.id || null]
      );
      res.status(201).json({ id, label: parsed.data.label, publish_on_import: Boolean(parsed.data.publish_on_import), token });
    } catch (err) {
      console.error('list-feed key create:', err);
      res.status(500).json({ error: 'Failed to create the connection.' });
    }
  });

// DELETE /api/list-feed/keys/:id — revoked keys stay listed, so the history still names them
router.delete('/keys/:id', requireAuth, requireStaffRole('executive'),
  auditLog('list_feed_key_revoke', 'list_feed_key'), async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT id, business_id, revoked_at FROM list_feed_keys WHERE id = ? LIMIT 1', [req.params.id]);
      if (!rows.length || !assertBusinessAccess(req, rows[0].business_id)) return res.status(404).json({ error: 'Connection not found.' });
      if (!rows[0].revoked_at) {
        await pool.query('UPDATE list_feed_keys SET revoked_at = NOW(), revoked_by = ? WHERE id = ?', [req.dbStaff?.id || null, req.params.id]);
      }
      res.json({ id: req.params.id, revoked: true });
    } catch (err) {
      console.error('list-feed key revoke:', err);
      res.status(500).json({ error: 'Failed to stop the connection.' });
    }
  });

router.receive = receive;
router.upload = upload;
router.__internals = { applySittings, importList, shapeImport, readAnyList, listPrint, REFUSED };

module.exports = router;
