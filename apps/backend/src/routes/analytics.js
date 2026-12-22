/**
 * analytics.js
 *
 * GET /api/analytics/summary?business_id=&branch_id=&from=&to=
 *     — daily summaries for dashboards (manager/executive)
 *
 * GET /api/analytics/heatmap?business_id=&branch_id=
 *     — hourly traffic heatmap (manager/executive)
 *
 * GET /api/analytics/services?business_id=&branch_id=
 *     — service performance ranking (manager/executive)
 *
 * GET /api/analytics/staff?business_id=&branch_id=
 *     — staff performance (manager/executive)
 *
 * GET /api/analytics/executive-kpis?business_id=&month=YYYY-MM
 *     — employee KPI cards for executive dashboards
 */

const { buildBranchReport } = require('../utils/branchReport');
const caseAlerts = require('../utils/caseAlerts');
const router = require('express').Router();
const pool = require('../db/pool');
const { sortRows } = require('../utils/sortRows');
const { waitBars } = require('../utils/waitBars');
const { notDemoVisitor } = require('../utils/demoVisitor');
const { csvRow } = require('../utils/csv');
const { requireAuth } = require('../middleware/auth');
const { auditLog } = require('../middleware/auditLog');
const { validate, schemas } = require('../middleware/validate');
const { maskEmail, maskPhone } = require('../utils/maskData');
const {
  requireStaffRole,
  requireBusinessAccess,
  requireBranchAccess,
  scopedBusinessId,
  scopedBranchId,
  pushSectionScope,
  sectionServiceIds,
} = require('../middleware/tenantAccess');

function periodRange(period, month) {
  if (period === 'this_week') {
    return {
      visitSql: 'w.visit_date >= DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)',
      ticketSql: 'DATE(COALESCE(t.completed_at, t.called_at, t.joined_at)) >= DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)',
      params: [],
    };
  }
  if (period === 'last_week') {
    return {
      visitSql: `w.visit_date >= DATE_SUB(DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY), INTERVAL 7 DAY)
                 AND w.visit_date < DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)`,
      ticketSql: `DATE(COALESCE(t.completed_at, t.called_at, t.joined_at)) >= DATE_SUB(DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY), INTERVAL 7 DAY)
                  AND DATE(COALESCE(t.completed_at, t.called_at, t.joined_at)) < DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)`,
      params: [],
    };
  }
  if (period === 'month') {
    const safeMonth = /^\d{4}-\d{2}$/.test(month || '') ? month : new Date().toISOString().slice(0, 7);
    return {
      visitSql: "DATE_FORMAT(w.visit_date, '%Y-%m') = ?",
      ticketSql: "DATE_FORMAT(COALESCE(t.completed_at, t.called_at, t.joined_at), '%Y-%m') = ?",
      params: [safeMonth],
    };
  }
  return {
    visitSql: 'w.visit_date = CURDATE()',
    ticketSql: 'DATE(COALESCE(t.completed_at, t.called_at, t.joined_at)) = CURDATE()',
    params: [],
  };
}

function monthBounds(month) {
  const safeMonth = /^\d{4}-\d{2}$/.test(month || '') ? month : new Date().toISOString().slice(0, 7);
  const [year, monthNumber] = safeMonth.split('-').map(Number);
  const current = new Date(Date.UTC(year, monthNumber - 1, 1));
  const next = new Date(Date.UTC(year, monthNumber, 1));
  const previous = new Date(Date.UTC(year, monthNumber - 2, 1));
  const format = (date) => date.toISOString().slice(0, 10);
  return {
    month: safeMonth,
    start: format(current),
    next: format(next),
    previousStart: format(previous),
  };
}

function safeServiceId(value) {
  const raw = String(value || '').trim();
  return /^[0-9a-zA-Z_-]{4,64}$/.test(raw) ? raw : null;
}

function normalizeScore(value, max, higherIsBetter = true) {
  const numeric = Number(value || 0);
  const limit = Number(max || 0);
  if (limit <= 0) return 50;
  const raw = Math.max(0, Math.min(100, (numeric / limit) * 100));
  return higherIsBetter ? raw : 100 - raw;
}

function utilizationScore(utilization) {
  const value = Number(utilization || 0);
  return Math.max(0, Math.min(100, 100 - Math.abs(value - 0.8) * 140));
}

/* Live per-day rows straight from wait_time_records, shaped like an
   analytics_summaries row. Two callers need it:
   - a service or a section view, because the rollup has no service dimension
     (its rows are branch-level, service_id NULL), and
   - TODAY, because the rollup is built by the 01:00 job. A manager opening
     "Today" at 11 a.m. was reading a row that would not exist until tomorrow,
     so every today card sat empty however busy the branch was. Visits are
     written to wait_time_records as they finish (tickets.js), so this is live. */
async function liveSummaryRows({ businessId, branchId, serviceIds, from, to }) {
  const conditions = ['w.business_id = ?'];
  const params = [businessId];
  if (branchId) { conditions.push('w.branch_id = ?'); params.push(branchId); }
  if (serviceIds) { conditions.push('w.service_id IN (?)'); params.push(serviceIds); }
  if (from) { conditions.push('w.visit_date >= ?'); params.push(from); }
  if (to)   { conditions.push('w.visit_date <= ?'); params.push(to); }
  // Only fall back to the 30-day window when NEITHER bound was given.
  if (!from && !to) { conditions.push('w.visit_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)'); }

  const [rows] = await pool.query(
    `SELECT w.visit_date AS summary_date,
            w.branch_id,
            b.name AS branch_name,
            COUNT(*)                              AS total_visitors,
            SUM(w.status = 'served')              AS completed_count,
            SUM(w.status = 'cancelled')           AS cancelled_count,
            SUM(w.status = 'no_show')             AS no_show_count,
            SUM(w.status = 'left')                AS left_count,
            ROUND(AVG(w.wait_time_minutes), 1)    AS avg_wait_time_minutes,
            ROUND(AVG(w.service_time_minutes), 1) AS avg_service_time_minutes,
            ROUND(SUM(w.status = 'served') / COUNT(*) * 100, 1) AS completion_rate,
            /* Served WITHIN target, as distinct from served at all. The average
               hides the tail: a branch averaging 19 minutes against a 20-minute
               target can still have a fifth of its visitors waiting over 40.
               Branch target, then business target, then 20 — the order the
               dashboards resolve targets in. */
            ROUND(
              SUM(w.status = 'served'
                  AND w.wait_time_minutes IS NOT NULL
                  AND w.wait_time_minutes <= COALESCE(bt.target_wait_minutes, bzt.target_wait_minutes, 20))
              / NULLIF(SUM(w.status = 'served' AND w.wait_time_minutes IS NOT NULL), 0) * 100, 1
            ) AS served_within_target_pct,
            COALESCE(bt.target_wait_minutes, bzt.target_wait_minutes, 20) AS target_wait_minutes
     FROM wait_time_records w
     LEFT JOIN branches b ON w.branch_id = b.id
     LEFT JOIN branch_targets   bt  ON bt.branch_id    = w.branch_id
     LEFT JOIN business_targets bzt ON bzt.business_id = w.business_id
     WHERE ${conditions.join(' AND ')}
     GROUP BY w.visit_date, w.branch_id, b.name, bt.target_wait_minutes, bzt.target_wait_minutes
     ORDER BY w.visit_date DESC`,
    params
  );
  return rows;
}

/* A DATE arrives as "YYYY-MM-DD" (db/pool.js); from and to may carry a time. */
const ymdOf = (v) => String(v ?? '').slice(0, 10);

// Daily summary
router.get('/summary', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id, from, to } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const businessId = scopedBusinessId(req, business_id);
    const branchId = scopedBranchId(req, branch_id);
    const serviceId = safeServiceId(req.query.service_id);
    const section = sectionServiceIds(req);
    // A supervisor with a section only ever sees its services; a service filter
    // from them is honoured only inside that section.
    const serviceIds = section
      ? (serviceId ? section.filter((id) => id === serviceId) : section)
      : (serviceId ? [serviceId] : null);
    if (serviceIds) {
      if (!serviceIds.length) return res.json([]);
      return res.json(await liveSummaryRows({ businessId, branchId, serviceIds, from, to }));
    }

    const conditions = ['a.business_id = ?', 'a.service_id IS NULL'];
    const params = [businessId];
    if (branchId) { conditions.push('a.branch_id = ?'); params.push(branchId); }
    if (from)      { conditions.push('a.summary_date >= ?'); params.push(from); }
    if (to)        { conditions.push('a.summary_date <= ?'); params.push(to); }
    if (!from && !to) { conditions.push('a.summary_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)'); }

    const [rows] = await pool.query(
      /* served_within_target_pct is computed here rather than stored in
         analytics_summaries: adding it there means a migration plus a backfill,
         where this reads the same wait_time_records the rollup was built from. */
      `SELECT a.*, b.name AS branch_name,
              COALESCE(bt.target_wait_minutes, bzt.target_wait_minutes, 20) AS target_wait_minutes,
              (SELECT ROUND(
                        SUM(w.wait_time_minutes <= COALESCE(bt.target_wait_minutes, bzt.target_wait_minutes, 20))
                        / NULLIF(COUNT(*), 0) * 100, 1)
                 FROM wait_time_records w
                WHERE w.branch_id  = a.branch_id
                  AND w.visit_date = a.summary_date
                  AND w.status     = 'served'
                  AND w.wait_time_minutes IS NOT NULL) AS served_within_target_pct
       FROM analytics_summaries a
       LEFT JOIN branches b ON a.branch_id = b.id
       LEFT JOIN branch_targets   bt  ON bt.branch_id    = a.branch_id
       LEFT JOIN business_targets bzt ON bzt.business_id = a.business_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY a.summary_date DESC`,
      params
    );

    // Today from the live records, replacing whatever the rollup has (nothing,
    // before the 01:00 job; a stale partial day if someone refreshed it by hand).
    const [[{ today }]] = await pool.query('SELECT CURDATE() AS today');
    const todayKey = ymdOf(today);
    const wantsToday = (!from || ymdOf(from) <= todayKey) && (!to || ymdOf(to) >= todayKey);
    if (!wantsToday) return res.json(rows);
    const live = await liveSummaryRows({ businessId, branchId, serviceIds: null, from: todayKey, to: todayKey });
    res.json([...live, ...rows.filter((r) => ymdOf(r.summary_date) !== todayKey)]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch analytics summary.' });
  }
});

router.get('/line-staff', requireAuth, requireStaffRole('line_staff', 'manager', 'executive'), async (req, res) => {
  try {
    const period = ['today', 'this_week', 'last_week', 'month'].includes(req.query.period) ? req.query.period : 'today';
    const range = periodRange(period, req.query.month);
    const conditions = ['b.business_id = ?', "t.status IN ('served', 'no_show')", range.ticketSql];
    const params = [req.dbStaff.business_id, ...range.params];

    if (req.dbStaff.role_name === 'line_staff') {
      conditions.push('t.served_by_staff_id = ?');
      params.push(req.dbStaff.id);
    } else if (req.query.staff_id) {
      conditions.push('t.served_by_staff_id = ?');
      params.push(req.query.staff_id);
    } else if (req.dbStaff.role_name === 'manager' && req.dbStaff.branch_id) {
      conditions.push('q.branch_id = ?');
      params.push(req.dbStaff.branch_id);
    }

    const [rows] = await pool.query(
      `SELECT
         COUNT(*) AS total_handled,
         SUM(t.status = 'served') AS served_count,
         SUM(t.status = 'no_show') AS no_show_count,
         ROUND(AVG(TIMESTAMPDIFF(SECOND, t.joined_at, COALESCE(t.started_serving_at, t.called_at, t.completed_at)) / 60), 1) AS avg_wait_minutes,
         ROUND(AVG(CASE WHEN t.status = 'served' THEN TIMESTAMPDIFF(SECOND, t.started_serving_at, t.completed_at) / 60 END), 1) AS avg_service_minutes,
         ROUND(AVG(TIMESTAMPDIFF(SECOND, t.called_at, t.started_serving_at) / 60), 1) AS avg_call_response_minutes
       FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id
       JOIN branches b ON b.id = q.branch_id
       WHERE ${conditions.join(' AND ')}`,
      params
    );

    res.json({
      period,
      total_handled: Number(rows[0]?.total_handled || 0),
      served_count: Number(rows[0]?.served_count || 0),
      no_show_count: Number(rows[0]?.no_show_count || 0),
      avg_wait_minutes: Number(rows[0]?.avg_wait_minutes || 0),
      avg_service_minutes: Number(rows[0]?.avg_service_minutes || 0),
      avg_call_response_minutes: Number(rows[0]?.avg_call_response_minutes || 0),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch line staff analytics.' });
  }
});

router.get('/executive-kpis', requireAuth, requireStaffRole('executive'), requireBusinessAccess(), async (req, res) => {
  try {
    const businessId = scopedBusinessId(req, req.query.business_id);
    if (!businessId) return res.status(400).json({ error: 'business_id is required.' });
    const bounds = monthBounds(req.query.month);

    const [rows] = await pool.query(
      `SELECT
         COUNT(DISTINCT s.id) AS total_employees,
         COUNT(DISTINCT CASE WHEN s.availability_status = 'active' AND current_active.staff_id IS NOT NULL THEN s.id END) AS active_employees,
         COUNT(DISTINCT CASE WHEN s.availability_status = 'active' AND previous_active.staff_id IS NOT NULL THEN s.id END) AS previous_active_employees,
         SUM(s.availability_status = 'on_leave') AS leave_employees,
         SUM(s.created_at >= ? AND s.created_at < ?) AS new_employees
       FROM staff s
       JOIN roles r ON r.id = s.role_id AND r.name IN ('line_staff', 'manager', 'executive')
       LEFT JOIN (
         SELECT staff_id
         FROM user_sessions
         WHERE session_type = 'staff' AND last_seen_at >= ? AND last_seen_at < ?
         UNION
         SELECT staff_id
         FROM staff_assignments
         WHERE assignment_date >= ? AND assignment_date < ?
       ) current_active ON current_active.staff_id = s.id
       LEFT JOIN (
         SELECT staff_id
         FROM user_sessions
         WHERE session_type = 'staff' AND last_seen_at >= ? AND last_seen_at < ?
         UNION
         SELECT staff_id
         FROM staff_assignments
         WHERE assignment_date >= ? AND assignment_date < ?
       ) previous_active ON previous_active.staff_id = s.id
       WHERE s.business_id = ?
         AND s.is_active = TRUE
         AND s.availability_status <> 'inactive'`,
      [
        bounds.start, bounds.next,
        bounds.start, bounds.next,
        bounds.start, bounds.next,
        bounds.previousStart, bounds.start,
        bounds.previousStart, bounds.start,
        businessId,
      ]
    );

    const [newStaff] = await pool.query(
      `SELECT s.id, s.full_name, s.staff_code, s.created_at, b.name AS branch_name
       FROM staff s
       JOIN roles r ON r.id = s.role_id AND r.name IN ('line_staff', 'manager', 'executive')
       LEFT JOIN branches b ON b.id = s.branch_id
       WHERE s.business_id = ?
         AND s.is_active = TRUE
         AND s.availability_status <> 'inactive'
         AND s.created_at >= ? AND s.created_at < ?
       ORDER BY s.created_at DESC
       LIMIT 6`,
      [businessId, bounds.start, bounds.next]
    );

    const row = rows[0] || {};
    const activeEmployees = Number(row.active_employees || 0);
    const previousActiveEmployees = Number(row.previous_active_employees || 0);
    const activeChangePct = previousActiveEmployees
      ? ((activeEmployees - previousActiveEmployees) / previousActiveEmployees) * 100
      : activeEmployees ? 100 : 0;

    res.json({
      month: bounds.month,
      total_employees: Number(row.total_employees || 0),
      active_employees: activeEmployees,
      previous_active_employees: previousActiveEmployees,
      active_change_pct: Math.round(activeChangePct * 10) / 10,
      leave_employees: Number(row.leave_employees || 0),
      new_employees: Number(row.new_employees || 0),
      new_staff: newStaff,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch executive employee KPIs.' });
  }
});

router.get('/managers', requireAuth, requireStaffRole('executive'), requireBusinessAccess(), async (req, res) => {
  try {
    const period = ['today', 'this_week', 'last_week', 'month'].includes(req.query.period) ? req.query.period : 'month';
    const range = periodRange(period, req.query.month);
    const businessId = scopedBusinessId(req, req.query.business_id);
    if (!businessId) return res.status(400).json({ error: 'business_id is required.' });

    const [rows] = await pool.query(
      `SELECT
         mgr.id AS manager_id,
         mgr.full_name AS manager_name,
         mgr.staff_code,
         br.id AS branch_id,
         br.name AS branch_name,
         COUNT(w.id) AS total_visits,
         SUM(w.status = 'served') AS completed_count,
         SUM(w.status = 'no_show') AS no_show_count,
         ROUND(AVG(w.wait_time_minutes), 1) AS avg_wait_minutes,
         ROUND(AVG(w.service_time_minutes), 1) AS avg_service_minutes,
         COALESCE(assignments.assigned_staff, 0) AS assigned_staff,
         COALESCE(counters.counter_count, 0) AS counter_count
       FROM staff mgr
       JOIN roles r ON r.id = mgr.role_id AND r.name = 'manager' AND mgr.is_active = TRUE
       LEFT JOIN branches br ON br.id = mgr.branch_id
       LEFT JOIN wait_time_records w ON w.branch_id = br.id AND w.business_id = mgr.business_id AND ${range.visitSql}
       LEFT JOIN (
         SELECT c.branch_id, COUNT(DISTINCT sa.staff_id) AS assigned_staff
         FROM staff_assignments sa
         JOIN counters c ON c.id = sa.counter_id
         WHERE sa.assignment_date = CURDATE()
         GROUP BY c.branch_id
       ) assignments ON assignments.branch_id = br.id
       LEFT JOIN (
         SELECT branch_id, COUNT(*) AS counter_count
         FROM counters
         WHERE is_active = TRUE
         GROUP BY branch_id
       ) counters ON counters.branch_id = br.id
       WHERE mgr.business_id = ? AND mgr.is_active = TRUE
       GROUP BY mgr.id, mgr.full_name, mgr.staff_code, br.id, br.name, assignments.assigned_staff, counters.counter_count`,
      [...range.params, businessId]
    );
    sortRows(rows, 'full_name');

    const maxVisits = Math.max(...rows.map(row => Number(row.total_visits || 0)), 0);
    const maxWait = Math.max(...rows.map(row => Number(row.avg_wait_minutes || 0)), 0);
    const scored = rows.map(row => {
      const totalVisits = Number(row.total_visits || 0);
      const completed = Number(row.completed_count || 0);
      const noShows = Number(row.no_show_count || 0);
      const completionRate = totalVisits ? completed / totalVisits : 0;
      const noShowRate = totalVisits ? noShows / totalVisits : 0;
      const utilization = Number(row.counter_count || 0) ? Number(row.assigned_staff || 0) / Number(row.counter_count || 1) : 0;
      const waitScore = normalizeScore(row.avg_wait_minutes, maxWait, false);
      const completionScore = completionRate * 100;
      const noShowScore = (1 - noShowRate) * 100;
      const throughputScore = normalizeScore(totalVisits, maxVisits, true);
      const staffUtilizationScore = utilizationScore(utilization);
      const managerScore = (
        waitScore * 0.30 +
        completionScore * 0.25 +
        noShowScore * 0.20 +
        throughputScore * 0.15 +
        staffUtilizationScore * 0.10
      );
      return {
        ...row,
        total_visits: totalVisits,
        completed_count: completed,
        no_show_count: noShows,
        completion_rate: Math.round(completionRate * 1000) / 10,
        no_show_rate: Math.round(noShowRate * 1000) / 10,
        staff_utilization: Math.round(utilization * 1000) / 10,
        manager_score: Math.round(managerScore * 10) / 10,
      };
    }).sort((a, b) => b.manager_score - a.manager_score)
      .map((row, index) => ({ ...row, rank: index + 1 }));

    res.json(scored);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch manager performance.' });
  }
});

// Hourly heatmap
router.get('/heatmap', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const conditions = ['w.business_id = ?', 'w.visit_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)'];
    const params = [scopedBusinessId(req, business_id)];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('w.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'w.service_id');
    const heatmapService = safeServiceId(req.query.service_id);
    if (heatmapService) { conditions.push('w.service_id = ?'); params.push(heatmapService); }

    const [rows] = await pool.query(
      `SELECT w.day_of_week AS dow,
              w.hour_of_day AS hour,
              COUNT(*)                              AS visit_count,
              ROUND(AVG(w.wait_time_minutes), 1)   AS avg_wait,
              SUM(w.status = 'served')              AS completed,
              SUM(w.status = 'no_show')             AS no_shows
       FROM wait_time_records w
       WHERE ${conditions.join(' AND ')}
       GROUP BY w.day_of_week, w.hour_of_day
       ORDER BY w.day_of_week, w.hour_of_day`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch heatmap.' });
  }
});

// Service performance
router.get('/services', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id, from, to } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const conditions = ['w.business_id = ?'];
    const params = [scopedBusinessId(req, business_id)];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('w.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'w.service_id');
    const serviceFilter = safeServiceId(req.query.service_id);
    if (serviceFilter) { conditions.push('w.service_id = ?'); params.push(serviceFilter); }
    // Date window so per-service totals can be scoped to the same period the
    // dashboards report (previously this aggregated ALL history, which made the
    // Services tab wildly disagree with the "this week" numbers elsewhere).
    if (from) { conditions.push('w.visit_date >= ?'); params.push(from); }
    if (to)   { conditions.push('w.visit_date <= ?'); params.push(to); }

    const [rows] = await pool.query(
      `SELECT s.id AS service_id, s.name AS service_name,
              COUNT(*)                              AS total_visits,
              SUM(w.status = 'served')              AS completed,
              SUM(w.status = 'cancelled')           AS cancelled,
              SUM(w.status = 'no_show')             AS no_shows,
              ROUND(AVG(w.wait_time_minutes), 1)    AS avg_wait_minutes,
              ROUND(AVG(w.service_time_minutes), 1) AS avg_service_minutes,
              ROUND(SUM(w.status != 'served') / COUNT(*) * 100, 1) AS dropoff_pct
       FROM wait_time_records w
       JOIN services s ON w.service_id = s.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY s.id, s.name
       ORDER BY total_visits DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch service performance.' });
  }
});

// Demand breakdown — dot-matrix heatmap. Rows are services (manager) or
// branches (executive); columns are hour-of-day or day-of-week.
router.get('/demand', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });
    const rowsBy = req.query.rows === 'branch' ? 'branch' : 'service';
    const bucket = req.query.by === 'dow' ? 'w.day_of_week' : 'w.hour_of_day';

    /* ?day=YYYY-MM-DD narrows it to one day's SERVED visits — "Customers Served
       Today, by hour, against yesterday" on the manager overview. Without it,
       the 90-day demand pattern that drives Busy Times. */
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || '')) ? String(req.query.day) : null;
    /* ?from=&to= is any chosen period (Busy Times), every visit that joined. */
    const range = safeDateRange(req.query);
    const conditions = day
      ? ['w.business_id = ?', 'w.visit_date = ?', "w.status = 'served'"]
      : range
        ? ['w.business_id = ?', 'w.visit_date BETWEEN ? AND ?']
        : ['w.business_id = ?', 'w.visit_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)'];
    const params = day ? [scopedBusinessId(req, business_id), day]
      : range ? [scopedBusinessId(req, business_id), range.from, range.to]
        : [scopedBusinessId(req, business_id)];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('w.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'w.service_id');
    const serviceFilter = safeServiceId(req.query.service_id);
    if (serviceFilter) { conditions.push('w.service_id = ?'); params.push(serviceFilter); }

    const rowJoin = rowsBy === 'branch'
      ? 'JOIN branches rw ON w.branch_id = rw.id'
      : 'JOIN services rw ON w.service_id = rw.id';

    const [rows] = await pool.query(
      `SELECT rw.id AS row_id, rw.name AS row_name,
              ${bucket} AS bucket,
              COUNT(*)                           AS visit_count,
              ROUND(AVG(w.wait_time_minutes), 1) AS avg_wait
       FROM wait_time_records w
       ${rowJoin}
       WHERE ${conditions.join(' AND ')}
       GROUP BY rw.id, rw.name, ${bucket}
       ORDER BY rw.name, bucket`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch demand breakdown.' });
  }
});

/**
 * GET /analytics/branch-report — the evidence for one branch's report.
 * docs/reports/BRANCH_REPORT_REQUIREMENTS.md sets what it has to say. One row per
 * visit goes through utils/branchReport.js; only figures leave, never a customer.
 * Made-up simulator visitors are not visits and are left out.
 */
router.get('/branch-report', requireAuth, requireStaffRole('manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const businessId = scopedBusinessId(req, req.query.business_id);
    const branchId = scopedBranchId(req, req.query.branch_id);
    const range = safeDateRange(req.query);
    if (!businessId || !branchId || !range) return res.status(400).json({ error: 'business_id, branch_id, from and to are required.' });

    const [[bounds]] = await pool.query(
      `SELECT DATEDIFF(?, ?) + 1 AS days,
              DATE_FORMAT(DATE_SUB(?, INTERVAL DATEDIFF(?, ?) + 1 DAY), '%Y-%m-%d') AS prev_from,
              DATE_FORMAT(DATE_SUB(?, INTERVAL 1 DAY), '%Y-%m-%d') AS prev_to,
              ? < CURDATE() AS complete_days`,
      [range.to, range.from, range.from, range.to, range.from, range.from, range.to]);
    if (!(Number(bounds.days) >= 1 && Number(bounds.days) <= 120)) return res.status(400).json({ error: 'A report covers 1 to 120 days.' });
    const previous = { from: bounds.prev_from, to: bounds.prev_to };

    const [[branch]] = await pool.query(
      `SELECT br.name, br.opening_time, br.closing_time, br.open_days, br.parish, br.address,
              TIMESTAMPDIFF(MINUTE, br.opening_time, br.closing_time) AS open_minutes,
              b.name AS org, b.sector
         FROM branches br JOIN businesses b ON b.id = br.business_id
        WHERE br.id = ? AND br.business_id = ?`, [branchId, businessId]);
    if (!branch) return res.status(404).json({ error: 'Branch not found.' });

    const [rows] = await pool.query(
      `SELECT t.id, t.transferred_from_ticket_id, t.transferred_to_ticket_id,
              DATE_FORMAT(q.queue_date, '%Y-%m-%d') AS day, q.service_id, t.user_id, t.status, t.closed_reason, t.channel,
              t.served_by_staff_id AS served_by, t.served_at_counter_id AS counter_id, t.appointment_at IS NOT NULL AS is_appointment,
              HOUR(t.joined_at) AS join_hour, HOUR(t.started_serving_at) AS start_hour,
              TIMESTAMPDIFF(SECOND, t.joined_at, t.called_at) / 60 AS wait_min,
              TIMESTAMPDIFF(SECOND, t.started_serving_at, t.completed_at) / 60 AS service_min,
              TIMESTAMPDIFF(SECOND, t.joined_at, t.completed_at) / 60 AS elapsed_min
         FROM queue_tickets t JOIN queues q ON q.id = t.queue_id
        WHERE q.branch_id = ? AND q.queue_date BETWEEN ? AND ?
          AND ${notDemoVisitor('t')}`,
      [branchId, previous.from, range.to]);

    const [services] = await pool.query('SELECT id, name FROM services WHERE business_id = ?', [businessId]);
    const [staff] = await pool.query(
      `SELECT st.id, st.full_name, r.name AS role FROM staff st LEFT JOIN roles r ON r.id = st.role_id WHERE st.business_id = ?`, [businessId]);
    const [counters] = await pool.query('SELECT id, label, service_id, is_active FROM counters WHERE branch_id = ?', [branchId]);
    const [assignments] = await pool.query(
      `SELECT DATE_FORMAT(sa.assignment_date, '%Y-%m-%d') AS day, sa.staff_id, sa.counter_id
         FROM staff_assignments sa JOIN counters c ON c.id = sa.counter_id
        WHERE c.branch_id = ? AND sa.assignment_date BETWEEN ? AND ?`, [branchId, range.from, range.to]);
    const [shifts] = await pool.query(
      `SELECT sh.staff_id, DATE_FORMAT(sh.clocked_in_at, '%Y-%m-%d') AS day,
              (TIMESTAMPDIFF(SECOND, sh.clocked_in_at, sh.clocked_out_at) - COALESCE(sh.break_seconds, 0)) / 3600 AS hours,
              sh.auto_closed,
              TIMESTAMPDIFF(SECOND, sh.clocked_in_at, sh.clocked_out_at) / 3600 AS shift_hours,
              COALESCE(sh.break_seconds, 0) / 3600 AS break_hours
         FROM staff_shifts sh
        WHERE sh.branch_id = ? AND sh.clocked_out_at IS NOT NULL AND DATE(sh.clocked_in_at) BETWEEN ? AND ?`, [branchId, range.from, range.to]);
    const [holidays] = await pool.query(
      `SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS day, name FROM public_holidays
        WHERE holiday_date BETWEEN ? AND DATE_ADD(?, INTERVAL 14 DAY)`, [range.from, range.to]);
    const [[companyTarget]] = await pool.query('SELECT target_wait_minutes, target_completion_rate, target_no_show_rate FROM business_targets WHERE business_id = ?', [businessId]);
    const [[branchTarget]] = await pool.query('SELECT target_wait_minutes, target_completion_rate, target_no_show_rate FROM branch_targets WHERE branch_id = ?', [branchId]);
    const [targetChanges] = await pool.query(
      `SELECT tc.metric, tc.branch_id, tc.old_value, tc.new_value, tc.reason,
              DATE_FORMAT(tc.changed_at, '%Y-%m-%d') AS day, st.full_name AS changed_by_name
         FROM target_changes tc LEFT JOIN staff st ON st.id = tc.changed_by
        WHERE tc.business_id = ? AND (tc.branch_id IS NULL OR tc.branch_id = ?)
        ORDER BY tc.changed_at`, [businessId, branchId]);
    const [sessions] = await pool.query(
      `SELECT ss.id, ss.name, DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS day, ss.capacity, ss.status,
              DATE_FORMAT(ss.starts_at, '%H:%i') AS planned_start, DATE_FORMAT(ss.ends_at, '%H:%i') AS planned_end,
              DATE_FORMAT(ss.started_at, '%H:%i') AS actual_start, DATE_FORMAT(ss.ended_at, '%H:%i') AS actual_end,
              TIMESTAMPDIFF(MINUTE, ss.starts_at, ss.started_at) AS start_late_min,
              TIMESTAMPDIFF(MINUTE, ss.ended_at, ss.ends_at) AS ended_early_min,
              ss.end_reason, ender.full_name AS ended_by_name,
              COUNT(r.id) AS registered, SUM(r.status = 'cancelled') AS cancelled,
              SUM(r.checked_in_at IS NOT NULL) AS checked_in
         FROM scheduled_sessions ss LEFT JOIN session_registrations r ON r.session_id = ss.id
         LEFT JOIN staff ender ON ender.id = ss.ended_by
        WHERE ss.branch_id = ? AND ss.session_date BETWEEN ? AND ? AND ss.status <> 'draft'
        GROUP BY ss.id ORDER BY ss.session_date`, [branchId, range.from, range.to]);
    const [appointments] = await pool.query(
      `SELECT r.status, r.checked_in_at, ss.appointment_late_minutes AS late_allowed,
              EXISTS (SELECT 1 FROM session_registrations n WHERE n.rescheduled_from_id = r.id) AS moved,
              TIMESTAMPDIFF(MINUTE, TIMESTAMP(ss.session_date, r.appointment_time), r.checked_in_at) AS late_min
         FROM session_registrations r JOIN scheduled_sessions ss ON ss.id = r.session_id
        WHERE ss.branch_id = ? AND ss.session_date BETWEEN ? AND ? AND r.appointment_time IS NOT NULL`, [branchId, range.from, range.to]);
    const [flags] = await pool.query(
      `SELECT pf.flag, DATE_FORMAT(pf.created_at, '%Y-%m-%d') AS created_day, DATE_FORMAT(pf.cleared_at, '%Y-%m-%d') AS cleared_day,
              DATEDIFF(COALESCE(pf.cleared_at, ?), pf.created_at) AS age_days, DATEDIFF(pf.cleared_at, pf.created_at) AS resolve_days
         FROM patient_flags pf
        WHERE pf.business_id = ?
          AND EXISTS (SELECT 1 FROM queue_tickets t JOIN queues q ON q.id = t.queue_id WHERE t.user_id = pf.user_id AND q.branch_id = ?)`,
      [range.to, businessId, branchId]);
    const [[ratings]] = await pool.query(
      `SELECT COUNT(*) AS n, ROUND(AVG(tr.rating), 1) AS average, ROUND(AVG(tr.wait_ok) * 100, 1) AS wait_ok_pct
         FROM ticket_ratings tr WHERE tr.branch_id = ? AND DATE(tr.created_at) BETWEEN ? AND ?`, [branchId, range.from, range.to]);

    const [closures] = await pool.query(
      `SELECT c.kind, c.reason, c.branch_id, DATE_FORMAT(c.starts_on, '%Y-%m-%d') AS starts_on, DATE_FORMAT(c.ends_on, '%Y-%m-%d') AS ends_on,
              DATE_FORMAT(c.lifted_at, '%Y-%m-%d') AS lifted_on, st.full_name AS created_by_name
         FROM branch_closures c LEFT JOIN staff st ON st.id = c.created_by
        WHERE c.business_id = ? AND (c.branch_id IS NULL OR c.branch_id = ?) AND c.starts_on <= ? AND c.ends_on >= ?`,
      [businessId, branchId, range.to, range.from]);
    const [sittings] = await pool.query(
      `SELECT cs.counter_id, cs.staff_id, DATE_FORMAT(cs.opened_at, '%Y-%m-%d') AS day,
              HOUR(cs.opened_at) * 60 + MINUTE(cs.opened_at) AS from_min,
              HOUR(cs.closed_at) * 60 + MINUTE(cs.closed_at) AS to_min, cs.end_reason
         FROM counter_sittings cs JOIN counters c ON c.id = cs.counter_id
        WHERE c.branch_id = ? AND cs.closed_at IS NOT NULL AND DATE(cs.opened_at) BETWEEN ? AND ?`, [branchId, range.from, range.to]);

    const [watches] = await pool.query(
      `SELECT cw.user_id, st.full_name AS supervisor_name, DATE_FORMAT(cw.started_at, '%Y-%m-%d') AS started_day,
              DATE_FORMAT(cw.ended_at, '%Y-%m-%d') AS ended_day, cw.end_reason
         FROM case_watches cw JOIN staff st ON st.id = cw.supervisor_id
        WHERE cw.business_id = ? AND st.branch_id = ?`, [businessId, branchId]);

    const report = buildBranchReport({
      watches, rows, period: range, previous, branch, services, staff, counters, assignments, shifts, closures, sittings,
      holidays, companyTarget, branchTarget, targetChanges, sessions, appointments, flags, ratings,
    });
    res.json({
      ...report,
      org: branch.org, sector: branch.sector, completeDays: Boolean(Number(bounds.complete_days)),
      timezone: process.env.TZ || 'server time', generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to build the branch report.' });
  }
});

// Weekly busyness per service — day-of-week traffic for each service
router.get('/service-weekly', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const conditions = ['w.business_id = ?', 'w.visit_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)'];
    const params = [scopedBusinessId(req, business_id)];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('w.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'w.service_id');
    const serviceFilter = safeServiceId(req.query.service_id);
    if (serviceFilter) { conditions.push('w.service_id = ?'); params.push(serviceFilter); }

    const [rows] = await pool.query(
      `SELECT s.id AS service_id, s.name AS service_name,
              w.day_of_week AS dow,
              COUNT(*)                              AS visit_count,
              ROUND(AVG(w.wait_time_minutes), 1)    AS avg_wait,
              SUM(w.status = 'served')              AS completed,
              SUM(w.status = 'no_show')             AS no_shows
       FROM wait_time_records w
       JOIN services s ON w.service_id = s.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY s.id, s.name, w.day_of_week
       ORDER BY s.name, w.day_of_week`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch weekly service busyness.' });
  }
});

// Channel mix — walk-in vs online (app) vs kiosk. Shows how much of the branch's
// intake now self-serves through the app (the value the online side delivers),
// plus a weekly trend and the wait each channel experiences.
router.get('/channels', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });
    const days = Math.min(365, Math.max(7, parseInt(req.query.days, 10) || 90));

    const conditions = ['w.business_id = ?', 'w.visit_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)'];
    const params = [scopedBusinessId(req, business_id), days];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('w.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'w.service_id');
    const where = conditions.join(' AND ');

    // A ticket can only be created two ways in this product: the customer app
    // (POST /tickets) or the branch kiosk (POST /tickets/walk-in). There is no
    // "walk-in desk" flow. Rows with a NULL channel are historical, from before
    // channel tracking existed — they are reported as 'unknown' rather than
    // being relabelled into a channel the product does not have.
    const [mix] = await pool.query(
      `SELECT COALESCE(w.channel, 'unknown') AS channel,
              COUNT(*)                        AS count,
              ROUND(AVG(w.wait_time_minutes), 1) AS avg_wait,
              ROUND(100 * AVG(w.status IN ('no_show','left','cancelled')), 1) AS abandon_pct
       FROM wait_time_records w
       WHERE ${where}
       GROUP BY COALESCE(w.channel, 'unknown')`,
      params
    );
    const total = mix.reduce((sum, r) => sum + Number(r.count), 0) || 1;
    const channels = ['app', 'kiosk', 'unknown'].map((ch) => {
      const row = mix.find((m) => m.channel === ch);
      return {
        channel: ch,
        count: row ? Number(row.count) : 0,
        pct: row ? Math.round((Number(row.count) / total) * 1000) / 10 : 0,
        avg_wait: row ? Number(row.avg_wait) : null,
        abandon_pct: row ? Number(row.abandon_pct) : null,
      };
    });

    // Weekly self-service share over the window.
    const [trend] = await pool.query(
      `SELECT YEARWEEK(w.visit_date, 3) AS yw,
              MIN(w.visit_date)         AS week_start,
              COUNT(*)                  AS total,
              SUM(w.channel = 'app')    AS app,
              SUM(w.channel = 'kiosk')  AS kiosk,
              SUM(w.channel IS NULL)    AS unknown
       FROM wait_time_records w
       WHERE ${where}
       GROUP BY YEARWEEK(w.visit_date, 3)
       ORDER BY yw`,
      params
    );
    const trendRows = trend.map((r) => ({
      week_start: r.week_start,
      total: Number(r.total),
      app_pct: r.total ? Math.round((Number(r.app) / Number(r.total)) * 1000) / 10 : 0,
    }));

    const appRow = channels.find((c) => c.channel === 'app');
    const selfServicePct = appRow ? appRow.pct : 0;
    res.json({
      total,
      channels,
      trend: trendRows,
      self_service_pct: selfServicePct,
      // Walk-ins a clerk had to key in by hand — the counterfactual the app saves.
      staffed_intake: channels.filter((c) => c.channel !== 'app').reduce((s, c) => s + c.count, 0),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch channel mix.' });
  }
});

// Productivity pauses — LIVE, for the ops board. Two signals a manager can act
// on right now: (A) a window serving much slower than the service normally takes,
// and (B) a staffed window that has served nobody for a while WHILE people are
// waiting (the "with demand" clause is what stops it flagging a legitimate lull).
router.get('/productivity', requireAuth, requireStaffRole('line_staff', 'supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });
    const IDLE_MIN = 45;       // minutes with no customer before a staffed window is "idle"
    const WAITING_MIN = 3;     // …but only if at least this many people are waiting for it
    const WINDOW_MIN = 120;    // look-back for the slowdown baseline
    const SLOW_RATIO = 1.75;   // current avg service time vs the service norm
    const SLOW_ABS = 10;       // …and at least this many extra minutes
    const MIN_SAMPLE = 3;      // …over at least this many recent customers

    const scopedBiz = scopedBusinessId(req, business_id);
    const scopedBranch = scopedBranchId(req, branch_id);
    // A supervisor with a section sees only that section's counters.
    const sectionIds = sectionServiceIds(req);
    const branchClause = (scopedBranch ? 'AND c.branch_id = ?' : '') + (sectionIds ? ' AND c.service_id IN (?)' : '');
    const branchParam = [...(scopedBranch ? [scopedBranch] : []), ...(sectionIds ? [sectionIds] : [])];

    // (A) Slowdowns — a counter serving well above the service's typical time.
    const [slowRows] = await pool.query(
      `SELECT c.id AS counter_id, c.label AS counter_label, s.name AS service_name,
              s.base_avg_time_minutes AS baseline,
              COUNT(*) AS sample,
              ROUND(AVG(TIMESTAMPDIFF(MINUTE, t.started_serving_at, t.completed_at)), 1) AS current_avg,
              MAX(st.full_name) AS staff_name
       FROM queue_tickets t
       JOIN queues q   ON q.id = t.queue_id AND q.queue_date = CURDATE()
       JOIN counters c ON c.id = t.served_at_counter_id
       JOIN services s ON s.id = c.service_id
       LEFT JOIN staff st ON st.id = t.served_by_staff_id
       WHERE t.status = 'served' AND t.started_serving_at IS NOT NULL AND t.completed_at IS NOT NULL
         AND t.completed_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND s.business_id = ? ${branchClause}
       GROUP BY c.id, c.label, s.name, s.base_avg_time_minutes
       HAVING sample >= ? AND current_avg >= ? * baseline AND current_avg >= baseline + ?`,
      [WINDOW_MIN, scopedBiz, ...branchParam, MIN_SAMPLE, SLOW_RATIO, SLOW_ABS]
    );
    const slowdowns = slowRows.map((r) => ({
      counter_label: r.counter_label, service_name: r.service_name, staff_name: r.staff_name,
      current_avg: Number(r.current_avg), baseline: Number(r.baseline), sample: Number(r.sample),
      // Same reasoning as the idle message below: person first, and the counter
      // label already carries the service, so it is not repeated.
      message: `${r.staff_name || r.counter_label} is taking ~${Math.round(r.current_avg)} min per customer at ${r.counter_label}, against a usual ~${Math.round(r.baseline)}.`,
    }));

    // (B) Idle-with-demand — staffed window, nobody served lately, people waiting.
    const [idleRows] = await pool.query(
      `SELECT st.id AS staff_id, st.full_name AS staff_name, c.label AS counter_label, s.name AS service_name,
              sa.shift_start,
              (SELECT MAX(COALESCE(t.completed_at, t.started_serving_at, t.called_at))
                 FROM queue_tickets t WHERE t.served_by_staff_id = st.id) AS last_activity,
              (SELECT COUNT(*) FROM queue_tickets b JOIN queues bq ON bq.id = b.queue_id
                WHERE b.served_by_staff_id = st.id AND bq.queue_date = CURDATE()
                  AND b.status IN ('called', 'in_service')) AS serving_now,
              (SELECT COUNT(*) FROM queue_tickets w
                 JOIN queues q ON q.id = w.queue_id
                WHERE q.branch_id = c.branch_id AND q.service_id = c.service_id
                  AND q.queue_date = CURDATE() AND w.status = 'waiting') AS waiting
       FROM staff_assignments sa
       JOIN staff st  ON st.id = sa.staff_id
       JOIN counters c ON c.id = sa.counter_id
       JOIN services s ON s.id = c.service_id
       WHERE sa.assignment_date = CURDATE()
         AND (sa.shift_start IS NULL OR sa.shift_start <= CURTIME())
         AND (sa.shift_end   IS NULL OR sa.shift_end   >= CURTIME())
         AND s.business_id = ? ${branchClause}`,
      [scopedBiz, ...branchParam]
    );
    const now = Date.now();
    const idle = idleRows
      .map((r) => {
        const since = r.last_activity ? new Date(r.last_activity).getTime() : (r.shift_start ? null : now);
        const idleMin = since != null ? Math.round((now - since) / 60000) : IDLE_MIN; // never active this shift
        return { ...r, waiting: Number(r.waiting), idle_minutes: idleMin };
      })
      /* Someone with a person called or in front of them is working, however
         long that visit has run: a trial, or a long transaction at a counter.
         Last activity is when that visit started, so without this a long one
         would read as idle. */
      .filter((r) => Number(r.serving_now) === 0 && r.waiting >= WAITING_MIN && r.idle_minutes >= IDLE_MIN)
      .map((r) => ({
        staff_name: r.staff_name, counter_label: r.counter_label, service_name: r.service_name,
        idle_minutes: r.idle_minutes, waiting: r.waiting,
        /* The name goes first because the manager's next action is to speak to
           a person, not to a window. The counter label already contains the
           service ("Window 17 - TRN Registration"), so naming the service again
           produced "Window TRN Registration - 3 (Demo Line Staff, TRN
           Registration)" — the same words three times in one sentence. The
           closing clause was also identical on every card, which made eight
           genuinely different alerts look like one repeated one. */
        message: `${r.staff_name} has called nobody at ${r.counter_label} for ${r.idle_minutes} min, with ${r.waiting} waiting.`,
      }))
      .sort((a, b) => (b.waiting * b.idle_minutes) - (a.waiting * a.idle_minutes));

    res.json({ generated_at: new Date().toISOString(), slowdowns, idle, thresholds: { IDLE_MIN, WAITING_MIN, SLOW_RATIO } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to compute productivity signals.' });
  }
});

// Staff performance
router.get('/staff', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const conditions = ['st.business_id = ?', "t.status = 'served'"];
    const params = [scopedBusinessId(req, business_id)];
    const range = safeDateRange(req.query);
    if (range) { conditions.push('q.queue_date BETWEEN ? AND ?'); params.push(range.from, range.to); }
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('st.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'q.service_id');
    const staffServiceFilter = safeServiceId(req.query.service_id);
    if (staffServiceFilter) { conditions.push('q.service_id = ?'); params.push(staffServiceFilter); }

    const [rows] = await pool.query(
      `SELECT st.id AS staff_id, st.full_name, st.staff_code,
              COUNT(t.id)                                                   AS tickets_handled,
              ROUND(AVG(TIMESTAMPDIFF(MINUTE, t.started_serving_at, t.completed_at)), 1) AS avg_handle_minutes,
              /* When this person actually started work today, for the "on since"
                 column that has been showing a hardcoded em-dash.
                 Their sign-in is the honest answer — user_sessions.created_at is
                 written when they authenticate — and it beats the roster, which
                 says when they were SUPPOSED to be there. Falls back to their
                 first ticket of the day for anyone whose session predates this
                 column being read, so the field is never blank for someone who
                 is demonstrably working. */
              (SELECT MIN(us.created_at) FROM user_sessions us
                WHERE us.staff_id = st.id AND us.session_type = 'staff'
                  AND DATE(us.created_at) = CURDATE())                      AS signed_in_at,
              MIN(CASE WHEN q.queue_date = CURDATE() THEN COALESCE(t.called_at, t.started_serving_at) END) AS first_activity_at,
              /* Presence, from the shift record rather than inferred.
                 The manager board decided somebody was "on break" because they
                 had handled a ticket today but were not at a desk this second —
                 which is also what going home looks like, and what being moved
                 to another window looks like. Now it is what they told us:
                 clocked in, on a break, or not on shift. */
              (SELECT sh.clocked_in_at FROM staff_shifts sh
                WHERE sh.staff_id = st.id AND sh.clocked_out_at IS NULL
                LIMIT 1)                                                    AS clocked_in_at,
              (SELECT sh.on_break_since FROM staff_shifts sh
                WHERE sh.staff_id = st.id AND sh.clocked_out_at IS NULL
                LIMIT 1)                                                    AS on_break_since
       FROM queue_tickets t
       JOIN staff st ON t.served_by_staff_id = st.id
       JOIN queues q ON q.id = t.queue_id
       WHERE ${conditions.join(' AND ')}
         AND t.started_serving_at IS NOT NULL AND t.completed_at IS NOT NULL
       GROUP BY st.id, st.full_name, st.staff_code
       ORDER BY tickets_handled DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch staff performance.' });
  }
});

/**
 * GET /analytics/presence — who is on shift and who is on a break, right now.
 * Light enough to poll, so a supervisor sees a break within seconds rather than
 * at the next analytics refresh.
 */
router.get('/presence', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const scopedBranch = scopedBranchId(req, req.query.branch_id);
    const [rows] = await pool.query(
      `SELECT sh.staff_id, sh.counter_id, sh.on_break_since IS NOT NULL AS on_break
         FROM staff_shifts sh JOIN staff st ON st.id = sh.staff_id
        WHERE st.business_id = ? AND sh.clocked_out_at IS NULL ${scopedBranch ? 'AND sh.branch_id = ?' : ''}`,
      scopedBranch ? [scopedBusinessId(req, req.query.business_id), scopedBranch] : [scopedBusinessId(req, req.query.business_id)]);
    res.json(rows.map((r) => ({ ...r, on_break: Boolean(Number(r.on_break)) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch who is on shift.' });
  }
});

// Branch performance trends — daily aggregates for line charts
router.get('/branch-trends', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id, days = 90 } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });
    const safeDays = Math.min(Math.max(parseInt(days) || 90, 7), 365);
    const conditions = ['w.business_id = ?', `w.visit_date >= DATE_SUB(CURDATE(), INTERVAL ${safeDays} DAY)`];
    const params = [scopedBusinessId(req, business_id)];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('w.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'w.service_id');
    const trendServiceFilter = safeServiceId(req.query.service_id);
    if (trendServiceFilter) { conditions.push('w.service_id = ?'); params.push(trendServiceFilter); }
    const [rows] = await pool.query(
      `SELECT b.id AS branch_id, b.name AS branch_name, biz.name AS business_name,
              w.visit_date,
              COUNT(*)                              AS total_visits,
              ROUND(AVG(w.wait_time_minutes), 1)   AS avg_wait_minutes,
              SUM(w.status = 'served')              AS completed,
              SUM(w.status = 'no_show')             AS no_shows,
              ROUND(SUM(w.status = 'served') / COUNT(*) * 100, 1) AS completion_rate
       FROM wait_time_records w
       JOIN branches b     ON w.branch_id   = b.id
       JOIN businesses biz ON w.business_id = biz.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY b.id, b.name, biz.name, w.visit_date
       ORDER BY w.visit_date ASC, b.name ASC`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch branch trends.' });
  }
});

// CSV export — returns wait_time_records as CSV for the Jupyter model
router.get('/export-csv', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), async (req, res) => {
  try {
    const { business_id, from, to } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });
    const conditions = ['w.business_id = ?'];
    const params = [scopedBusinessId(req, business_id)];
    if (from) { conditions.push('w.visit_date >= ?'); params.push(from); }
    if (to)   { conditions.push('w.visit_date <= ?'); params.push(to); }
    const [rows] = await pool.query(
      `SELECT w.id AS visit_id, w.ticket_id, t.ticket_number,
              w.business_id, biz.name AS business_name,
              w.branch_id,  b.name   AS branch_name, b.parish,
              w.service_id, s.name   AS service_name,
              w.visit_date, w.day_of_week AS dow, w.hour_of_day AS hour,
              w.month_of_year AS month,
              WEEKOFYEAR(w.visit_date) AS week_of_year,
              DAYOFMONTH(w.visit_date) AS day_of_month,
              CASE WHEN DAYOFWEEK(w.visit_date) IN (1,7) THEN 1 ELSE 0 END AS is_weekend,
              CASE WHEN h.holiday_date IS NOT NULL THEN 1 ELSE 0 END AS is_holiday,
              CASE WHEN DAYOFMONTH(w.visit_date) >= 26 THEN 1 ELSE 0 END AS is_month_end,
              w.wait_time_minutes, w.service_time_minutes, w.status,
              w.queue_length_at_time AS queue_length_at_join,
              w.staff_count_at_time,
              COALESCE(w.active_counters_at_time, 1) AS active_counters
       FROM wait_time_records w
       JOIN businesses biz ON w.business_id = biz.id
       JOIN branches b     ON w.branch_id   = b.id
       JOIN services s     ON w.service_id  = s.id
       LEFT JOIN queue_tickets t ON w.ticket_id = t.id
       LEFT JOIN public_holidays h ON h.holiday_date = w.visit_date
       WHERE ${conditions.join(' AND ')}
       ORDER BY w.visit_date, w.hour_of_day`,
      params
    );
    if (!rows.length) return res.status(404).json({ error: 'No data found for the given filters.' });
    const headers = Object.keys(rows[0]);
    /* csvRow quotes line breaks as well as commas, and stops a cell that starts
       with = + - @ from running as a formula in a spreadsheet (utils/csv.js).
       visit_date is the day as "YYYY-MM-DD", which pandas reads as a date. */
    const csvLines = [
      csvRow(headers),
      ...rows.map(r => csvRow(headers.map(h => r[h])))
    ];
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="queue_history_${business_id}.csv"`);
    res.send(csvLines.join('\n'));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to export CSV.' });
  }
});

// POST /api/analytics/refresh — manually trigger analytics summary rebuild (executive only)
router.post('/refresh', requireAuth, requireStaffRole('executive'), auditLog('refresh_figures', 'analytics'), validate(schemas.refreshAnalytics), async (req, res) => {
  try {
    const { lookback_days = 7 } = req.body;
    const safeDays = Math.min(Math.max(parseInt(lookback_days) || 7, 1), 365);
    const { refreshAnalyticsSummaries } = require('../jobs/refreshAnalytics');
    const rowsAffected = await refreshAnalyticsSummaries(safeDays);
    res.json({ message: 'Analytics summaries refreshed.', rows_affected: rowsAffected, lookback_days: safeDays });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to refresh analytics.' });
  }
});

// ── GET /api/analytics/balking ────────────────────────────────
// The demand you lose to long lines. We can't see people who never joined, so
// we infer the balk point from the wait each customer *faced at the moment they
// joined*: join volume collapses once the quoted wait crosses a threshold.
// Also returns reneging (people who joined then left) for the full picture.
router.get('/balking', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const conditions = ['b.business_id = ?', 't.joined_at >= DATE_SUB(NOW(), INTERVAL 90 DAY)', 't.estimated_wait_minutes IS NOT NULL'];
    const params = [scopedBusinessId(req, business_id)];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('q.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'q.service_id');
    const serviceFilter = safeServiceId(req.query.service_id);
    if (serviceFilter) { conditions.push('q.service_id = ?'); params.push(serviceFilter); }

    const [rows] = await pool.query(
      `SELECT
         CASE
           WHEN t.estimated_wait_minutes < 5  THEN '0-5'
           WHEN t.estimated_wait_minutes < 10 THEN '5-10'
           WHEN t.estimated_wait_minutes < 15 THEN '10-15'
           WHEN t.estimated_wait_minutes < 20 THEN '15-20'
           WHEN t.estimated_wait_minutes < 30 THEN '20-30'
           WHEN t.estimated_wait_minutes < 45 THEN '30-45'
           WHEN t.estimated_wait_minutes < 60 THEN '45-60'
           ELSE '60+'
         END AS wait_bucket,
         COUNT(*)               AS joins,
         SUM(t.status = 'left') AS reneged
       FROM queue_tickets t
       JOIN queues q ON t.queue_id = q.id
       JOIN branches b ON q.branch_id = b.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY wait_bucket`,
      params
    );

    // Reneging duration — how long people wait before giving up and leaving.
    // The leave moment is recorded as a queue_event ('left'); fall back to
    // completed_at when present. AVG skips tickets with neither timestamp.
    const [renegeRows] = await pool.query(
      `SELECT ROUND(AVG(TIMESTAMPDIFF(MINUTE, t.joined_at, COALESCE(e.event_timestamp, t.completed_at))), 1) AS avg_renege_minutes
       FROM queue_tickets t
       JOIN queues q ON t.queue_id = q.id
       JOIN branches b ON q.branch_id = b.id
       LEFT JOIN queue_events e ON e.ticket_id = t.id AND e.new_status = 'left'
       WHERE ${conditions.join(' AND ')} AND t.status = 'left'`,
      params
    );
    const avgRenegeMinutes = renegeRows[0]?.avg_renege_minutes != null ? Number(renegeRows[0].avg_renege_minutes) : null;

    const ORDER = ['0-5', '5-10', '10-15', '15-20', '20-30', '30-45', '45-60', '60+'];
    const UPPER = { '0-5': 5, '5-10': 10, '10-15': 15, '15-20': 20, '20-30': 30, '30-45': 45, '45-60': 60, '60+': 90 };
    const byBucket = Object.fromEntries(rows.map(r => [r.wait_bucket, r]));
    const histogram = ORDER.map(bucket => ({
      wait_bucket: bucket,
      joins: Number(byBucket[bucket]?.joins || 0),
      reneged: Number(byBucket[bucket]?.reneged || 0),
    }));

    const totalJoins = histogram.reduce((s, h) => s + h.joins, 0);
    const totalReneged = histogram.reduce((s, h) => s + h.reneged, 0);

    // Balk threshold = the quoted-wait beyond which the last ~10% of joins sit;
    // i.e. where cumulative joins reach 90%. Below this you capture demand;
    // above it, join volume falls off a cliff.
    let cumulative = 0;
    let balkWaitMinutes = null;
    for (const h of histogram) {
      cumulative += h.joins;
      if (totalJoins > 0 && cumulative >= totalJoins * 0.9) { balkWaitMinutes = UPPER[h.wait_bucket]; break; }
    }

    res.json({
      total_joins: totalJoins,
      total_reneged: totalReneged,
      renege_rate_pct: totalJoins > 0 ? Math.round((totalReneged / totalJoins) * 1000) / 10 : 0,
      avg_renege_minutes: avgRenegeMinutes,
      balk_wait_minutes: balkWaitMinutes,
      histogram,
      insight: balkWaitMinutes
        ? `Join volume drops off sharply once the quoted wait passes about ${balkWaitMinutes} minutes — keep lines under that to capture demand.`
        : 'Not enough data yet to estimate a balk point.',
    });
  } catch (err) {
    console.error('balking:', err);
    res.status(500).json({ error: 'Failed to compute balking analytics.' });
  }
});

/**
 * GET /analytics/counters — the desks in a branch, and who is on them.
 *
 * The supervisor's desk board needs this and nothing served it: counters exist
 * in the schema but no endpoint returned them, so the board could only ever
 * render its empty state.
 *
 * There is no counters.staff_id column — a counter is a place, not an
 * assignment — so occupancy is inferred from who has actually served at that
 * counter today. Where nobody has, the desk is reported as unoccupied rather
 * than guessed at.
 */
router.get('/counters', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });
    const conditions = ['b.business_id = ?'];
    const params = [scopedBusinessId(req, business_id)];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('c.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'c.service_id');

    const [rows] = await pool.query(
      `SELECT c.id            AS counter_id,
              c.label         AS counter_label,
              c.counter_number,
              c.is_active,
              c.branch_id,
              b.name          AS branch_name,
              s.id            AS service_id,
              s.name          AS service_name,
              -- who last served at this counter today, if anyone
              -- staff_assignments is the SOURCE OF TRUTH for who is on a desk.
              -- This used to infer it from whoever last served a ticket there,
              -- which meant a supervisor's assignment was invisible until that
              -- person had served somebody, and two screens could disagree.
              -- Ticket history is only a fallback for a desk with no assignment.
              COALESCE(
                (SELECT st.full_name FROM staff_assignments sa
                   JOIN staff st ON st.id = sa.staff_id
                  WHERE sa.counter_id = c.id AND sa.assignment_date = CURDATE()
                  ORDER BY sa.created_at DESC LIMIT 1),
                (SELECT st.full_name
                   FROM queue_tickets t
                   JOIN queues q  ON q.id = t.queue_id AND q.queue_date = CURDATE()
                   JOIN staff  st ON st.id = t.served_by_staff_id
                  WHERE t.served_at_counter_id = c.id AND t.served_by_staff_id IS NOT NULL
                  ORDER BY t.completed_at DESC, t.started_serving_at DESC
                  LIMIT 1)
              )               AS staff_name,
              COALESCE(
                (SELECT sa.staff_id FROM staff_assignments sa
                  WHERE sa.counter_id = c.id AND sa.assignment_date = CURDATE()
                  ORDER BY sa.created_at DESC LIMIT 1),
                (SELECT t.served_by_staff_id
                   FROM queue_tickets t
                   JOIN queues q ON q.id = t.queue_id AND q.queue_date = CURDATE()
                  WHERE t.served_at_counter_id = c.id AND t.served_by_staff_id IS NOT NULL
                  ORDER BY t.completed_at DESC, t.started_serving_at DESC
                  LIMIT 1)
              )               AS staff_id,
              -- needed so the board can CLEAR a desk, not only fill one
              (SELECT sa.id FROM staff_assignments sa
                WHERE sa.counter_id = c.id AND sa.assignment_date = CURDATE()
                ORDER BY sa.created_at DESC LIMIT 1) AS assignment_id,
              (SELECT COUNT(*)
                 FROM queue_tickets t
                 JOIN queues q ON q.id = t.queue_id AND q.queue_date = CURDATE()
                WHERE t.served_at_counter_id = c.id AND t.status = 'served') AS served_today,
              (SELECT COUNT(*)
                 FROM queue_tickets t
                 JOIN queues q ON q.id = t.queue_id AND q.queue_date = CURDATE()
                WHERE q.service_id = c.service_id AND t.status = 'waiting')  AS service_waiting,
              (SELECT t.ticket_number
                 FROM queue_tickets t
                 JOIN queues q ON q.id = t.queue_id AND q.queue_date = CURDATE()
                WHERE t.served_at_counter_id = c.id AND t.status IN ('called', 'in_service')
                ORDER BY t.called_at DESC LIMIT 1) AS now_serving,
              (SELECT DATE_FORMAT(MAX(t.called_at), '%l:%i')
                 FROM queue_tickets t
                 JOIN queues q ON q.id = t.queue_id AND q.queue_date = CURDATE()
                WHERE t.served_at_counter_id = c.id) AS last_called_at
       FROM counters c
       JOIN branches b  ON b.id = c.branch_id
       LEFT JOIN services s ON s.id = c.service_id
       WHERE ${conditions.join(' AND ')} AND c.is_active = 1
       ORDER BY s.name ASC, c.counter_number ASC`,
      params
    );
    /* The longest wait to be called each half hour today, per line. A line is
       the service, so every desk on it shares its bars. */
    const lines = [...new Set(rows.map((r) => r.service_id).filter(Boolean))];
    let bars = new Map();
    if (lines.length) {
      const [[{ now_s: nowS }]] = await pool.query('SELECT TIME_TO_SEC(CURTIME()) AS now_s');
      const [tickets] = await pool.query(
        `SELECT q.service_id AS line, TIME_TO_SEC(TIME(t.joined_at)) AS joined_s,
                CASE WHEN t.called_at IS NULL THEN NULL ELSE TIME_TO_SEC(TIME(t.called_at)) END AS called_s,
                t.status
           FROM queue_tickets t
           JOIN queues q ON q.id = t.queue_id AND q.queue_date = CURDATE()
          WHERE q.service_id IN (?) AND t.joined_at IS NOT NULL`,
        [lines]
      );
      bars = waitBars(tickets, Number(nowS));
    }
    res.json(rows.map((r) => ({ ...r, wait_bars: bars.get(r.service_id) || [] })));
  } catch (err) {
    console.error('GET /analytics/counters failed:', err);
    res.status(500).json({ error: 'Could not load counters.' });
  }
});

/**
 * GET /analytics/readiness — whether the pre-visit prompt translated into a
 * complete visit at the desk. The member's ticks are deliberately not treated
 * as verification: readiness_outcome is recorded by staff when service ends.
 */
router.get('/readiness', requireAuth, requireStaffRole('manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const businessId = scopedBusinessId(req, req.query.business_id);
    if (!businessId) return res.status(400).json({ error: 'business_id is required.' });

    const period = ['today', 'this_week', 'last_week', 'month'].includes(req.query.period)
      ? req.query.period
      : 'this_week';
    const range = periodRange(period, req.query.month);
    const branchId = scopedBranchId(req, req.query.branch_id);
    const serviceId = safeServiceId(req.query.service_id);
    const conditions = [
      'b.business_id = ?',
      "t.status = 'served'",
      range.ticketSql,
    ];
    const params = [businessId, ...range.params];
    if (branchId) { conditions.push('q.branch_id = ?'); params.push(branchId); }
    pushSectionScope(req, conditions, params, 'q.service_id');
    if (serviceId) { conditions.push('q.service_id = ?'); params.push(serviceId); }
    const where = conditions.join(' AND ');

    const [summaryRows] = await pool.query(
      `SELECT COUNT(*) AS served_visits,
              SUM(t.readiness_shown_at IS NOT NULL) AS checklist_shown,
              SUM(t.readiness_outcome IN ('ready', 'incomplete')) AS assessed_visits,
              SUM(t.readiness_outcome = 'ready') AS ready_visits,
              SUM(t.readiness_outcome = 'incomplete') AS incomplete_visits,
              SUM(t.readiness_shown_at IS NOT NULL AND t.readiness_outcome = 'not_checked') AS awaiting_outcome
       FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id
       JOIN branches b ON b.id = q.branch_id
       WHERE ${where}`,
      params
    );

    const [services] = await pool.query(
      `SELECT s.id AS service_id, s.name AS service_name,
              (SELECT COUNT(*) FROM service_readiness sr
                WHERE sr.service_id = s.id AND sr.is_active = TRUE) AS checklist_items,
              SUM(t.readiness_shown_at IS NOT NULL) AS checklist_shown,
              SUM(t.readiness_outcome IN ('ready', 'incomplete')) AS assessed_visits,
              SUM(t.readiness_outcome = 'ready') AS ready_visits,
              SUM(t.readiness_outcome = 'incomplete') AS incomplete_visits,
              ROUND(100 * SUM(t.readiness_outcome = 'incomplete') /
                NULLIF(SUM(t.readiness_outcome IN ('ready', 'incomplete')), 0), 1) AS incomplete_rate
       FROM services s
       JOIN businesses biz ON biz.id = s.business_id
       LEFT JOIN queues q ON q.service_id = s.id
         ${branchId ? 'AND q.branch_id = ?' : ''}
       LEFT JOIN queue_tickets t ON t.queue_id = q.id
         AND t.status = 'served'
         AND ${range.ticketSql}
       WHERE s.business_id = ? AND s.is_active = TRUE
         ${serviceId ? 'AND s.id = ?' : ''}
       GROUP BY s.id, s.name
       ORDER BY incomplete_visits DESC, s.name`,
      [
        ...(branchId ? [branchId] : []),
        ...range.params,
        businessId,
        ...(serviceId ? [serviceId] : []),
      ]
    );

    const [recentIncomplete] = await pool.query(
      `SELECT t.id, t.ticket_number, t.completed_at, t.readiness_note,
              s.id AS service_id, s.name AS service_name,
              b.id AS branch_id, b.name AS branch_name,
              st.full_name AS staff_name
       FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id
       JOIN branches b ON b.id = q.branch_id
       JOIN services s ON s.id = q.service_id
       LEFT JOIN staff st ON st.id = t.served_by_staff_id
       WHERE ${where} AND t.readiness_outcome = 'incomplete'
       ORDER BY t.completed_at DESC
       LIMIT 50`,
      params
    );

    const row = summaryRows[0] || {};
    const assessed = Number(row.assessed_visits || 0);
    const incomplete = Number(row.incomplete_visits || 0);
    const shown = Number(row.checklist_shown || 0);
    res.json({
      period,
      summary: {
        served_visits: Number(row.served_visits || 0),
        checklist_shown: shown,
        assessed_visits: assessed,
        ready_visits: Number(row.ready_visits || 0),
        incomplete_visits: incomplete,
        awaiting_outcome: Number(row.awaiting_outcome || 0),
        /* Assessed visits are NOT a subset of shown checklists: staff can record
           an outcome for a walk-in or kiosk ticket that never saw the prompt. So
           a branch could legitimately report 1 assessed against 0 shown, and the
           screen then read as arithmetically impossible. The rate is only
           meaningful where a checklist was actually shown; null means "not
           applicable", which the UI states rather than printing a false 0%. */
        assessed_rate: shown ? Math.round((assessed / shown) * 1000) / 10 : null,
        incomplete_rate: assessed ? Math.round((incomplete / assessed) * 1000) / 10 : 0,
      },
      services: services.map((service) => ({
        ...service,
        checklist_items: Number(service.checklist_items || 0),
        checklist_shown: Number(service.checklist_shown || 0),
        assessed_visits: Number(service.assessed_visits || 0),
        ready_visits: Number(service.ready_visits || 0),
        incomplete_visits: Number(service.incomplete_visits || 0),
        incomplete_rate: Number(service.incomplete_rate || 0),
      })),
      recent_incomplete: recentIncomplete,
    });
  } catch (err) {
    console.error('GET /analytics/readiness failed:', err);
    res.status(500).json({ error: 'Could not load readiness outcomes.' });
  }
});

/* ── Customer cases ────────────────────────────────────────────────────────
 *
 * "This person has been here five times and still has not got what they came
 * for." Everything else in this file measures the branch — how fast a line
 * moved, how many a clerk served. That is the operational view, and it is
 * blind to the one failure customers actually feel: coming back, repeatedly,
 * and leaving without the thing.
 *
 * A visit is COUNTED once it has ended. Somebody standing in the line right
 * now is not yet evidence of anything, and counting them makes today's queue
 * look like a caseload.
 *
 * A visit is RESOLVED only if it was served AND carries no closed_reason.
 * A clerk who marks "wrong documents" has ended the visit, not the errand —
 * that distinction is the whole point of the incomplete reasons, and it is
 * what makes this query possible at all.
 *
 * Guests are absent by construction: a walk-in with no account cannot be
 * recognised across visits, so the join to users drops them. Worth knowing
 * before somebody reads a low number as good news.
 */
const ENDED_STATUSES = "('served','left','cancelled','no_show')";
const RESOLVED = "(t.status = 'served' AND (t.closed_reason IS NULL OR t.closed_reason = 'transferred'))";

/** Days of history to consider. Clamped — this drives a GROUP BY over tickets. */
/** An explicit ?from=&to= window of calendar dates, or null if none was given.
 *  The dashboards' period control sends these so a past week can be looked at,
 *  not only the days ending today. */
function safeDateRange({ from, to }) {
  const ok = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  return ok(from) && ok(to) ? { from: String(from), to: String(to) } : null;
}

function safeWindowDays(value, fallback = 30) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 && n <= 365 ? n : fallback;
}

/** Ended visits in the last seven days that make someone a frequent visitor. */
const FREQUENT_WEEK = 3;

/* How many clients a search reads before matching (most recent first). */
const SEARCH_SCAN = 5000;

/** Case-insensitive match on name or email; phone by digits, so "876 555" finds 8765550123. */
function matchClients(rows, needle) {
  const text = needle.toLowerCase();
  const digits = needle.replace(/\D/g, '');
  return rows.filter((r) => String(r.full_name || '').toLowerCase().includes(text)
    || String(r.email || '').toLowerCase().includes(text)
    || (digits.length >= 3 && String(r.phone || '').replace(/\D/g, '').includes(digits)));
}

/** How many unresolved visits before somebody is a case. */
function safeMinVisits(value, fallback = 3) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 2 && n <= 50 ? n : fallback;
}

// ── GET /api/analytics/customer-cases ─────────────────────────
// ?business_id=&branch_id=&days=30&min_visits=3
router.get('/customer-cases', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const days = safeWindowDays(req.query.days);
    const minVisits = safeMinVisits(req.query.min_visits);

    const range = safeDateRange(req.query);
    const conditions = [`b.business_id = ?`, `t.status IN ${ENDED_STATUSES}`,
                        range ? 'q.queue_date BETWEEN ? AND ?' : `q.queue_date >= CURDATE() - INTERVAL ? DAY`];
    const params = [scopedBusinessId(req, business_id), ...(range ? [range.from, range.to] : [days])];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('q.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'q.service_id');

    const [rows] = await pool.query(
      `SELECT u.id                                            AS user_id,
              u.full_name,
              u.email,
              u.phone,
              COUNT(*)                                        AS visits,
              SUM(${RESOLVED})                                AS resolved,
              SUM(NOT ${RESOLVED})                            AS unresolved,
              COUNT(DISTINCT q.service_id)                    AS services_tried,
              MIN(q.queue_date)                               AS first_visit,
              MAX(q.queue_date)                               AS last_visit,
              GROUP_CONCAT(DISTINCT s.name ORDER BY s.name SEPARATOR '|')            AS service_names,
              GROUP_CONCAT(DISTINCT COALESCE(t.closed_reason, t.status)
                           ORDER BY 1 SEPARATOR '|')                                AS outcomes,
              /* Frequent visitors: someone in several times in a week is a
                 case whether or not each visit was resolved. In a hospital
                 that is the patient whose condition is not being managed, as
                 often as it is a process failure. */
              SUM(q.queue_date >= CURDATE() - INTERVAL 7 DAY)                       AS visits_7d,
              (SELECT GROUP_CONCAT(DISTINCT pf.flag ORDER BY pf.flag)
                 FROM patient_flags pf
                WHERE pf.user_id = u.id AND pf.business_id = b.business_id AND pf.cleared_at IS NULL) AS flags,
              (SELECT st.full_name FROM case_watches cw JOIN staff st ON st.id = cw.supervisor_id
                WHERE cw.user_id = u.id AND cw.business_id = b.business_id AND cw.ended_at IS NULL LIMIT 1) AS watched_by
         FROM queue_tickets t
         JOIN queues   q ON q.id = t.queue_id
         JOIN branches b ON b.id = q.branch_id
         JOIN services s ON s.id = q.service_id
         JOIN users    u ON u.id = t.user_id
        WHERE ${conditions.join(' AND ')}
        GROUP BY u.id, u.full_name, u.email, u.phone, b.business_id
       HAVING unresolved >= ? OR visits_7d >= ? OR flags IS NOT NULL
        ORDER BY (flags IS NOT NULL) DESC, unresolved DESC, visits_7d DESC, last_visit DESC
        LIMIT 100`,
      [...params, minVisits, FREQUENT_WEEK]
    );

    res.json({
      window_days: days,
      min_visits: minVisits,
      cases: rows.map((r) => {
        const services = String(r.service_names || '').split('|').filter(Boolean);
        return {
          user_id: r.user_id,
          full_name: r.full_name,
          /* Contact is masked in the list and unmasked in the detail view. A
             caseload is skim-read by whoever has the screen open; the person
             who actually needs to phone somebody opens their record. */
          email: maskEmail(r.email),
          phone: maskPhone(r.phone),
          visits: Number(r.visits),
          resolved: Number(r.resolved),
          unresolved: Number(r.unresolved),
          services_tried: Number(r.services_tried),
          services,
          /* Same errand or several? Coming back four times for one service is a
             process that is failing that person; four different services is a
             person with a lot to do. They need different conversations. */
          pattern: Number(r.services_tried) === 1 ? 'same_service' : 'multiple_services',
          visits_7d: Number(r.visits_7d || 0),
          /* Why this person is on the list. More than one can apply. */
          reasons: [
            ...(Number(r.unresolved) >= minVisits ? ['repeat_unresolved'] : []),
            ...(Number(r.visits_7d) >= FREQUENT_WEEK ? ['frequent_this_week'] : []),
          ],
          flags: r.flags ? String(r.flags).split(',') : [],
          outcomes: String(r.outcomes || '').split('|').filter(Boolean),
          first_visit: r.first_visit,
          last_visit: r.last_visit,
        };
      }),
    });
  } catch (error) {
    console.error('customer-cases error:', error);
    res.status(500).json({ error: 'Failed to load customer cases.' });
  }
});

/* ── Patient flags ───────────────────────────────────────────────────────
 *
 * A flag a member of staff puts on a person, at this organisation only:
 *   priority — their condition means they should be seen sooner; shown on
 *              their row in every line they join here.
 *   watch    — the team wants to notice when they arrive.
 * Setting and clearing are both recorded with who did it. Flags are never set
 * by the software itself.
 */
const PATIENT_FLAGS = new Set(['priority', 'watch']);

router.get('/customers/:user_id/flags', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), async (req, res) => {
  try {
    const businessId = scopedBusinessId(req, req.query.business_id);
    if (!businessId) return res.status(400).json({ error: 'business_id is required.' });
    const [rows] = await pool.query(
      `SELECT pf.id, pf.flag, pf.note, pf.created_at, pf.cleared_at,
              sb.full_name AS set_by, cb.full_name AS cleared_by
         FROM patient_flags pf
         LEFT JOIN staff sb ON sb.id = pf.set_by_staff_id
         LEFT JOIN staff cb ON cb.id = pf.cleared_by_staff_id
        WHERE pf.user_id = ? AND pf.business_id = ?
        ORDER BY pf.cleared_at IS NULL DESC, pf.created_at DESC
        LIMIT 50`,
      [req.params.user_id, businessId]);
    res.json({ flags: rows });
  } catch (error) {
    console.error('patient flags error:', error);
    res.status(500).json({ error: 'Failed to load flags.' });
  }
});

router.post('/customers/:user_id/flags', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess('body'), auditLog('add_customer_flag', 'customer', (req) => req.params.user_id), async (req, res) => {
  try {
    const { flag, note } = req.body || {};
    const businessId = scopedBusinessId(req, req.body?.business_id);
    if (!businessId) return res.status(400).json({ error: 'business_id is required.' });
    if (!PATIENT_FLAGS.has(flag)) return res.status(400).json({ error: "flag must be 'priority' or 'watch'." });
    const [[seen]] = await pool.query(
      `SELECT 1 AS ok FROM queue_tickets t JOIN queues q ON q.id = t.queue_id JOIN branches b ON b.id = q.branch_id
        WHERE t.user_id = ? AND b.business_id = ? LIMIT 1`, [req.params.user_id, businessId]);
    if (!seen) return res.status(404).json({ error: 'This person has no visits here.' });
    await pool.query(
      `UPDATE patient_flags SET cleared_at = NOW(), cleared_by_staff_id = ?
        WHERE user_id = ? AND business_id = ? AND flag = ? AND cleared_at IS NULL`,
      [req.dbStaff?.id || null, req.params.user_id, businessId, flag]);
    const id = require('crypto').randomUUID();
    await pool.query(
      `INSERT INTO patient_flags (id, business_id, user_id, flag, note, set_by_staff_id) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, businessId, req.params.user_id, flag, note ? String(note).slice(0, 255) : null, req.dbStaff?.id || null]);
    caseAlerts.flagChanged(businessId, req.params.user_id, flag, 'set', req.dbStaff);
    res.status(201).json({ id, flag });
  } catch (error) {
    console.error('set patient flag error:', error);
    res.status(500).json({ error: 'Failed to set the flag.' });
  }
});

router.delete('/customers/:user_id/flags/:flag_id', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), auditLog('remove_customer_flag', 'customer', (req) => req.params.user_id), async (req, res) => {
  try {
    const businessId = scopedBusinessId(req, req.query.business_id);
    if (!businessId) return res.status(400).json({ error: 'business_id is required.' });
    const [[cleared]] = await pool.query('SELECT flag FROM patient_flags WHERE id = ?', [req.params.flag_id]);
    const [r] = await pool.query(
      `UPDATE patient_flags SET cleared_at = NOW(), cleared_by_staff_id = ?
        WHERE id = ? AND user_id = ? AND business_id = ? AND cleared_at IS NULL`,
      [req.dbStaff?.id || null, req.params.flag_id, req.params.user_id, businessId]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Flag not found.' });
    caseAlerts.flagChanged(businessId, req.params.user_id, cleared?.flag, 'cleared', req.dbStaff);
    res.json({ cleared: true });
  } catch (error) {
    console.error('clear patient flag error:', error);
    res.status(500).json({ error: 'Failed to clear the flag.' });
  }
});

/* ── Customer directory ────────────────────────────────────────────────────
 *
 * Everyone who has visited, not only the people the branch is failing.
 *
 * /customer-cases answers one question well — "who keeps coming back without
 * getting what they came for" — and it is the only way into a customer record
 * in the whole admin app. So looking up an ordinary customer meant going
 * through a screen titled "the people the branch keeps failing", and anybody
 * who is NOT a case is unreachable: served first time, every time, invisible.
 *
 * Same tenant scoping, same masking, same definition of a visit — it differs
 * from customer-cases in exactly two ways: no HAVING clause on unresolved
 * visits, and a name/email/phone search.
 */
router.get('/customers', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id, branch_id, q: search } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });

    const days = safeWindowDays(req.query.days, 90);
    const range = safeDateRange(req.query);
    const conditions = ['b.business_id = ?', `t.status IN ${ENDED_STATUSES}`,
                        range ? 'q.queue_date BETWEEN ? AND ?' : 'q.queue_date >= CURDATE() - INTERVAL ? DAY'];
    const params = [scopedBusinessId(req, business_id), ...(range ? [range.from, range.to] : [days])];
    const scopedBranch = scopedBranchId(req, branch_id);
    if (scopedBranch) { conditions.push('q.branch_id = ?'); params.push(scopedBranch); }
    pushSectionScope(req, conditions, params, 'q.service_id');

    /* Names, emails and phones are sealed (src/lib/fieldCrypto.js), so SQL
       cannot search them: a search reads every client in the window and
       matches here, after the pool has opened the values. */
    const needle = String(search || '').trim();

    const [rows] = await pool.query(
      `SELECT u.id                         AS user_id,
              u.full_name,
              u.email,
              u.phone,
              COUNT(*)                     AS visits,
              SUM(${RESOLVED})             AS resolved,
              SUM(NOT ${RESOLVED})         AS unresolved,
              COUNT(DISTINCT q.service_id) AS services_tried,
              MIN(q.queue_date)            AS first_visit,
              MAX(q.queue_date)            AS last_visit
         FROM queue_tickets t
         JOIN queues   q ON q.id = t.queue_id
         JOIN branches b ON b.id = q.branch_id
         JOIN users    u ON u.id = t.user_id
        WHERE ${conditions.join(' AND ')}
        GROUP BY u.id, u.full_name, u.email, u.phone
        ORDER BY last_visit DESC, visits DESC
        LIMIT ${needle ? SEARCH_SCAN : 200}`,
      params
    );
    const matched = needle ? matchClients(rows, needle).slice(0, 200) : rows;

    res.json({
      window_days: days,
      query: needle,
      /* Masked in the list, unmasked in the record — the same rule the caseload
         follows. A directory is skim-read by whoever has the screen open. */
      customers: matched.map((r) => ({
        user_id: r.user_id,
        full_name: r.full_name,
        email: maskEmail(r.email),
        phone: maskPhone(r.phone),
        visits: Number(r.visits),
        resolved: Number(r.resolved),
        unresolved: Number(r.unresolved),
        services_tried: Number(r.services_tried),
        first_visit: r.first_visit,
        last_visit: r.last_visit,
      })),
    });
  } catch (error) {
    console.error('customers directory error:', error);
    res.status(500).json({ error: 'Failed to load customers.' });
  }
});

// ── GET /api/analytics/customers/:user_id ─────────────────────
// ?business_id=&days=180 — every visit this person has made to THIS business.
router.get('/customers/:user_id', requireAuth, requireStaffRole('supervisor', 'manager', 'executive'), requireBusinessAccess(), requireBranchAccess, async (req, res) => {
  try {
    const { business_id } = req.query;
    if (!business_id) return res.status(400).json({ error: 'business_id is required.' });
    const days = safeWindowDays(req.query.days, 180);

    const businessId = scopedBusinessId(req, business_id);
    const [[person]] = await pool.query(
      'SELECT id, full_name, email, phone, created_at FROM users WHERE id = ?',
      [req.params.user_id]
    );
    if (!person) return res.status(404).json({ error: 'Customer not found.' });

    /* Scoped to the business the caller belongs to, never the whole person.
       A TAJ manager gets this customer's history AT TAJ. What they did at a
       credit union is not theirs to read, and the join is what enforces it. */
    const [visits] = await pool.query(
      `SELECT t.id, q.queue_date, b.name AS branch_name, s.name AS service_name,
              t.ticket_number, t.status, t.closed_reason, t.channel,
              /* What the desk wrote: "proof of address older than three
                 months". The reason says the visit failed; this says why. */
              t.readiness_note AS note,
              t.estimated_wait_minutes, t.joined_at, t.called_at, t.completed_at,
              TIMESTAMPDIFF(MINUTE, t.joined_at, COALESCE(t.called_at, t.completed_at)) AS waited_minutes,
              st.full_name AS served_by, cn.label AS counter_label
         FROM queue_tickets t
         JOIN queues   q  ON q.id = t.queue_id
         JOIN branches b  ON b.id = q.branch_id
         JOIN services s  ON s.id = q.service_id
         LEFT JOIN staff st ON st.id = t.served_by_staff_id
         LEFT JOIN counters cn ON cn.id = t.served_at_counter_id
        WHERE t.user_id = ? AND b.business_id = ?
          AND q.queue_date >= CURDATE() - INTERVAL ? DAY
        ORDER BY q.queue_date DESC, t.joined_at DESC
        LIMIT 200`,
      [req.params.user_id, businessId, days]
    );

    const ended = visits.filter(v => ['served', 'left', 'cancelled', 'no_show'].includes(v.status));
    const resolved = ended.filter(v => v.status === 'served' && (!v.closed_reason || v.closed_reason === 'transferred'));

    res.json({
      window_days: days,
      customer: {
        id: person.id,
        full_name: person.full_name,
        /* Unmasked here, and only here. Somebody opened this record to deal
           with a specific person's problem; a phone number they cannot read is
           not privacy, it is an obstacle with a privacy-shaped excuse. */
        email: person.email,
        phone: person.phone,
        member_since: person.created_at,
      },
      summary: {
        visits: ended.length,
        resolved: resolved.length,
        unresolved: ended.length - resolved.length,
        services_tried: new Set(visits.map(v => v.service_name)).size,
        branches: new Set(visits.map(v => v.branch_name)).size,
      },
      visits,
    });
  } catch (error) {
    console.error('customer detail error:', error);
    res.status(500).json({ error: 'Failed to load this customer.' });
  }
});

module.exports = router;
