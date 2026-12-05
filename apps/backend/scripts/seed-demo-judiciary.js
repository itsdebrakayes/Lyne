#!/usr/bin/env node
/**
 * seed-demo-judiciary.js — the court demo: Pearson Specter, a traffic court. DEMO ONLY.
 *
 *   ALLOW_DEMO_JUDICIARY_SEED=true MYSQL_PORT=3308 node scripts/seed-demo-judiciary.js [--create-logins] [--customer=email]
 *
 * A traffic court gives a motorist a day, not a time: the court date is printed
 * on the ticket, everyone comes when the court opens, and each waits from
 * arrival until their matter is called. So nothing here has a listed time: a
 * motorist checks in on arrival and joins that courtroom's line in the order
 * they came.
 *
 * Builds, relative to TODAY so it can be re-run the morning of a demo:
 *   - Pearson Specter, a fictional court, its Justice Row Traffic Court with one
 *     line for its courtrooms (Court No. 1 to 6), and the Justice Row Registry,
 *     a separate office down the road with its own walk-in line;
 *   - a staff row for every job in the court, the pearson.*@uselyne.com
 *     sign-ins linked to them, and the courtroom clerks at their desks today;
 *   - six weeks of the court's list, four back and one ahead, one row per
 *     motorist with their lead ticket number, as the spreadsheet export a
 *     registry sends, read in through the same import the connector uses
 *     (routes/listFeed.js importList);
 *   - every past day's check-ins, waits, calls and outcomes (pleas and fines,
 *     time to pay, trial dates, adjournments, warrants), so the Statistics view
 *     has a month to count, and matters that come back do so on a later list
 *     with their history joined up;
 *   - today, shaped for the walk-through: someone in court, a long line
 *     waiting, one stood down, priority matters, and motorists not yet arrived;
 *   - next week's list still in draft, partly checked, for the Week Check.
 *
 * Every motorist, ticket number, judge and the court itself are invented, and
 * the people who sign in are characters from the television series Suits, at
 * the owner's request. No name or number comes from a published list.
 * Re-running replaces all of it (every id starts "jud-").
 *
 * --create-logins gives every pearson.* sign-in a password of its own, the way
 * the server step scripts do: made here, written only to secrets/staff-logins.txt
 * (one already there is kept), never printed. It creates the sign-in in Supabase,
 * or sets an existing one to the file's password, and links it.
 *
 * The court user's phone holds one of today's waiting matters and one adjourned
 * last week. That is pearson.courtuser@uselyne.com unless --customer=email
 * names another app account.
 */
const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env'), override: false });

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo court data while NODE_ENV=production.');
  process.exit(1);
}
if (process.env.ALLOW_DEMO_JUDICIARY_SEED !== 'true') {
  console.error('Set ALLOW_DEMO_JUDICIARY_SEED=true to confirm this demo-only step.');
  process.exit(1);
}

const pool = require('../src/db/pool');
const { seal, fingerprint } = require('../src/lib/fieldCrypto');
const { importList } = require('../src/routes/listFeed').__internals;
const { refreshAnalyticsSummaries } = require('../src/jobs/refreshAnalytics');
const { reminderNote } = require('../src/utils/courtReminders');
const { NOT_APPEARING } = require('../src/utils/hearingTerms');
const {
  adminClient, loginIds, passwordsFor, ensureLogins, LOGINS_FILE,
} = require('./lib/supabaseLogins');

/* ── deterministic randomness ─────────────────────────────────────────── */
function mulberry32(seed) {
  return function rand() {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261204);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const chance = (p) => rand() < p;
const weighted = (pairs) => {
  const total = pairs.reduce((a, [, w]) => a + w, 0);
  let r = rand() * total;
  for (const [v, w] of pairs) { r -= w; if (r <= 0) return v; }
  return pairs[pairs.length - 1][0];
};
const hid = (...parts) => crypto.createHash('md5').update(parts.join(':')).digest('hex');
const uuidFor = (...parts) => {
  const h = hid(...parts);
  return `jud-${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 28)}`.slice(0, 36);
};

/* ── dates (strings, never Date objects, so no timezone can move a day) ─ */
const pad2 = (n) => String(n).padStart(2, '0');
const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
};
const dow = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const mondayOf = (iso) => addDays(iso, -((dow(iso) + 6) % 7));
const hm = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

/* ── the organisation ─────────────────────────────────────────────────── */
const BIZ = 'jud-biz-0001';
const BRANCH = 'jud-brn-king';
/* The registry is its own office, not a desk inside the traffic court, so the
   court's kiosk and lobby screen show the court's line and nothing else. */
const REGISTRY_BRANCH = 'jud-brn-registry';
const COURT_NAME = 'Justice Row Traffic Court';
const KEY = 'jud-key-registry';

/* One line for the whole court, the way a tax office runs one line for a
   service with several counters: each courtroom is a counter on it, and the
   next courtroom free calls the next motorist in the order they checked in.
   The counter ids are the ones earlier runs wrote, so a re-run renames the
   same rows instead of leaving old courtrooms behind. */
const LINE = { service: 'jud-svc-traffic', name: 'Traffic Court', prefix: 'T' };
const ROOMS = [
  { key: 'c9', counter: 'jud-ctr-c9', name: 'Court No. 1' },
  { key: 'c11', counter: 'jud-ctr-c11', name: 'Court No. 2' },
  { key: 'c18', counter: 'jud-ctr-c18', name: 'Court No. 3' },
  { key: 'c20', counter: 'jud-ctr-c20', name: 'Court No. 4' },
  { key: 'ch', counter: 'jud-ctr-ch', name: 'Court No. 5' },
  { key: 'vc', counter: 'jud-ctr-vc', name: 'Court No. 6' },
];
const REGISTRY = { service: 'jud-svc-reg', counter: 'jud-ctr-reg', name: 'Registry', prefix: 'R' };

/* One row per job in the court. `login` is the sign-in for the people a demo
   signs in as; the other clerks have history but no sign-in. Titles on screen
   come from the judiciary role names (src/utils/sectorTerms.js). */
const CLERK_LOGINS = { c9: 'pearson.clerk@uselyne.com', c11: 'pearson.clerk2@uselyne.com', vc: 'pearson.clerk3@uselyne.com' };
/* Relief clerks: no courtroom of their own, in today and free to cover one (one
   is on a break). They are who the Registry Supervisor places on Clerk Assignment. */
const RELIEF = [
  { key: 'r1', name: 'Katrina Bennett' },
  { key: 'r2', name: 'Alex Williams' },
  { key: 'r3', name: 'Gretchen Bodinski', onBreak: true },
];
/* The court's own wait target, check-in to called, in minutes. */
const WAIT_TARGET_MINUTES = 60;
const STAFF = [
  ...ROOMS.map((r, i) => ({ id: `jud-stf-clerk-${r.key}`, code: `JUD-CLK-${pad2(i + 1)}`, name: [
    'Harvey Specter', 'Jessica Pearson', 'Kerry-Ann Dunmore', 'Jermaine Kilbride', 'Sophia Everleigh', 'Louis Litt',
  ][i], role: 'role-staff-001', room: r.key, login: CLERK_LOGINS[r.key] })),
  ...RELIEF.map((r, i) => ({ id: `jud-stf-relief-${r.key}`, code: `JUD-CLK-${pad2(ROOMS.length + i + 1)}`, name: r.name,
    role: 'role-staff-001', service: LINE.service, relief: true, onBreak: Boolean(r.onBreak) })),
  { id: 'jud-stf-registrar', code: 'JUD-REG-01', name: 'Mike Ross', role: 'role-supervisor-001', service: LINE.service,
    login: 'pearson.supervisor@uselyne.com' },
  { id: 'jud-stf-admin', code: 'JUD-ADM-01', name: 'Rachel Zane', role: 'role-mgr-001', login: 'pearson.administrator@uselyne.com' },
  { id: 'jud-stf-admin2', code: 'JUD-ADM-02', name: 'Harold Gunderson', role: 'role-mgr-001', login: 'pearson.administrator2@uselyne.com' },
  { id: 'jud-stf-division', code: 'JUD-CAD-01', name: 'Daniel Hardman', role: 'role-exec-001', branch: null,
    login: 'pearson.executive@uselyne.com' },
  { id: 'jud-stf-desk', code: 'JUD-DESK-01', name: 'Donna Paulsen', role: 'role-kiosk-001', login: 'pearson.kiosk@uselyne.com' },
];
/* The court user on the phone. */
const COURT_USER = { id: 'jud-usr-courtuser', email: 'pearson.courtuser@uselyne.com', name: 'Daniel Smith' };

/* What each sign-in is for, as the third column of secrets/staff-logins.txt. */
const TITLES = {
  'role-staff-001': 'Courtroom Clerk', 'role-supervisor-001': 'Registry Supervisor', 'role-mgr-001': 'Court Administrator',
  'role-exec-001': 'Court Administration Division', 'role-kiosk-001': 'Information Desk',
};
const ROOM_NAME = Object.fromEntries(ROOMS.map((r) => [r.key, r.name]));

async function createLogins(supabase) {
  const people = [
    ...STAFF.filter((st) => st.login).map((st) => ({
      email: st.login, name: st.name,
      what: `Pearson Specter - ${TITLES[st.role]}${st.room ? `, ${ROOM_NAME[st.room]}` : ''} (${st.name}, demo)`,
    })),
    { email: COURT_USER.email, name: COURT_USER.name, what: `Pearson Specter - court user on the phone (${COURT_USER.name}, demo)` },
  ];
  const { created, updated } = await ensureLogins(supabase, people, passwordsFor(people));
  console.log(`Pearson Specter sign-ins: ${created.length} created, ${updated.length} set to the password in the file. Passwords are in ${path.relative(process.cwd(), LOGINS_FILE)}, never printed.`);
}

/* ── invented motorists and tickets ───────────────────────────────────── */
const SURNAMES = ['Ashenden', 'Bramwell', 'Corriveau', 'Delisle', 'Ellerby', 'Fennimore', 'Galloway', 'Hartwell', 'Ingleby',
  'Jessamy', 'Kinloch', 'Lattimore', 'Maddison', 'Northcott', 'Oakhurst', 'Pennycook', 'Quarrie', 'Ravensworth', 'Seabright',
  'Tolliver', 'Underhill', 'Vassell', 'Whitlock', 'Yardley', 'Ambersley', 'Blakemore', 'Cardwell', 'Dovecote', 'Fairlie',
  'Glenister', 'Holloway', 'Ironside', 'Kettering', 'Lockwood', 'Marchbank', 'Netherby', 'Pemberley', 'Rothwell', 'Stanhope'];
const FIRST = ['Andre', 'Beverley', 'Courtney', 'Delroy', 'Everton', 'Fiona', 'Garfield', 'Hyacinth', 'Kemar', 'Lorna', 'Marlon',
  'Natalie', 'Orville', 'Paulette', 'Romaine', 'Shericka', 'Tyrone', 'Yanique', 'Donovan', 'Simone'];

/* What a motorist is listed for: a first appearance to plead, a mention, or the
   trial of a ticket they contested. */
const HEARINGS = [['Plea', 6], ['Mention', 2], ['Trial', 1]];
/* Tickets per motorist on one court date: most bring a handful, a few bring
   dozens. About seven on average. */
const TICKET_COUNTS = [[1, 10], [2, 10], [3, 9], [4, 8], [5, 7], [6, 6], [8, 8], [10, 6], [12, 5], [15, 4], [20, 3], [30, 2]];

let serial = 0;
function newMatter() {
  serial += 1;
  const year = chance(0.5) ? 25 : 26;
  const n = String(10000 + ((serial * 7919) % 89999)).padStart(6, '0');
  const tickets = weighted(TICKET_COUNTS);
  const motorist = `${pick(FIRST)} ${pick(SURNAMES)}`;
  return { ref: `PS${year}-T${n}`, motorist, title: `R v ${motorist} (${tickets} ticket${tickets === 1 ? '' : 's'})`, stage: null };
}

/* What happened, in the Statistics Unit's categories (utils/hearingTerms.js). */
const ADJOURN = [['officer_absent', 14], ['dna_warrant', 10], ['not_reached', 12], ['file_not_found', 6], ['attorney_absent', 5],
  ['party_request', 4], ['judge_unavailable', 2]];
/* Someone who checked in and was heard was there: never "not appearing". */
const ADJOURN_PRESENT = ADJOURN.filter(([reason]) => !NOT_APPEARING.includes(reason));
/* Today, matters nobody checked in for that their courtroom's clerk recorded
   as not appearing, with the warrant (POST /hearings/sittings/:id/not-appeared). */
const WARRANTS_TODAY = 2;
const CONTINUE = [['time_to_pay', 6], ['for_trial', 3], ['for_mention', 1]];
const DISPOSE = [['plea_fine', 8], ['judgment', 1], ['dismissed', 1], ['withdrawn', 1]];
const OUTCOME_MIX = [['disposed', 6], ['continued', 3], ['adjourned', 2]];
/* The stage a matter comes back for. */
const comesBackFor = (e) => (e.reason === 'for_trial' ? 'Trial' : e.reason === 'time_to_pay' || e.reason === 'for_mention' ? 'Mention' : e.hearing);

/* Today, for the one line: those dealt with (each in the courtroom that heard
   them), whoever each courtroom has in front of it now (Court No. 6 is free),
   the line in the order they came (minutes since they checked in), and the
   motorists who have not arrived. */
const NOW_IN = { c9: 'serving', c11: 'serving', c18: 'serving', c20: 'serving', ch: 'called' };
const WAITING_FLAGS = { 3: 'custody_plea', 9: 'customer', 14: 'aged_70_plus' };
function todayPlan() {
  const plan = [];
  const dealt = int(48, 60);
  for (let j = 0; j < dealt; j += 1) plan.push(`${weighted(OUTCOME_MIX)}:${ROOMS[j % ROOMS.length].key}`);
  for (const [room, kind] of Object.entries(NOW_IN)) plan.push(`${kind}:${room}`);
  const waiting = int(38, 46);
  for (let j = 0; j < waiting; j += 1) {
    const flag = WAITING_FLAGS[j];
    plan.push(`wait:${Math.round(150 - (j * 145) / waiting)}${flag ? `:${flag}` : ''}`);
  }
  plan.push(`stood:${int(95, 120)}`, `stood:${int(60, 90)}`);
  const listed = plan.length + int(30, 40);
  while (plan.length < listed) plan.push('none');
  return plan;
}

/* ── the simulation: who is listed when, and what happened ────────────── */
function simulate(today, { firstMonday, lastFriday }) {
  const due = new Map();
  const schedule = [];
  for (let day = firstMonday; day <= lastFriday; day = addDays(day, 1)) {
    if ([0, 6].includes(dow(day))) continue;
    const plan = day === today ? todayPlan() : null;
    const target = plan ? plan.length : int(130, 170);
    const list = (due.get(day) || []).slice(0, target);
    while (list.length < target) list.push(newMatter());
    const entries = list.map((matter, i) => ({ matter, plan: plan?.[i] || null, hearing: matter.stage || weighted(HEARINGS) }));
    schedule.push({ day, entries });

    if (day >= today) continue;
    for (const e of entries) {
      e.attended = chance(0.68);
      e.arrive = int(9 * 60 + 30, 12 * 60);
      e.room = pick(ROOMS);
      if (!e.attended) {
        if (chance(0.5)) relist(due, e.matter, addDays(day, int(14, 35)), lastFriday);
        continue;
      }
      e.outcome = weighted(OUTCOME_MIX);
      e.reason = weighted(e.outcome === 'adjourned' ? ADJOURN_PRESENT : e.outcome === 'continued' ? CONTINUE : DISPOSE);
      e.stoodDown = chance(0.1);
      e.waitMin = int(35, 210);
      if (e.outcome !== 'disposed') {
        e.nextDate = nextWeekday(addDays(day, int(14, 42)));
        e.matter.stage = comesBackFor(e);
        relist(due, e.matter, e.nextDate, lastFriday);
      }
    }
  }
  return schedule;
}
function nextWeekday(iso) { let d = iso; while ([0, 6].includes(dow(d))) d = addDays(d, 1); return d; }
function relist(due, matter, date, lastFriday) {
  const d = nextWeekday(date);
  if (d > lastFriday) return;
  if (!due.has(d)) due.set(d, []);
  due.get(d).push(matter);
}

/* ── the list, as the registry's spreadsheet export ───────────────────── */
function listCsv(monday, schedule) {
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = ['Court Date,Court,Courtroom,Ticket Number,Motorist,Matter,Stage'];
  for (let i = 0; i < 5; i += 1) {
    const day = addDays(monday, i);
    const block = schedule.find((s) => s.day === day);
    if (!block) continue;
    for (const e of block.entries) {
      lines.push([day, COURT_NAME, LINE.name, e.matter.ref, e.matter.motorist, e.matter.title, e.hearing].map(q).join(','));
    }
  }
  return lines.join('\n');
}

/* ── writing it ───────────────────────────────────────────────────────── */
async function main() {
  const customerArg = process.argv.find((a) => a.startsWith('--customer='));
  const customerEmail = String(customerArg ? customerArg.slice('--customer='.length) : (process.env.DEMO_CUSTOMER_EMAIL || COURT_USER.email)).trim().toLowerCase();

  /* Sign-ins first, so a missing key stops the run before anything is written. */
  const supabase = adminClient();
  if (process.argv.includes('--create-logins')) {
    if (!supabase) throw new Error('--create-logins needs SUPABASE_URL and the service key in .env.');
    await createLogins(supabase);
  }
  const logins = supabase ? await loginIds(supabase) : new Map();
  if (!supabase) console.warn('No Supabase keys in .env: the staff rows are written without sign-ins.');

  const [[{ today }]] = await pool.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
  const thisMonday = mondayOf([0, 6].includes(dow(today)) ? addDays(today, 2) : today);
  const firstMonday = addDays(thisMonday, -28);
  const nextMonday = addDays(thisMonday, 7);
  const lastFriday = addDays(nextMonday, 4);
  const schedule = simulate(today, { firstMonday, lastFriday });

  const conn = await pool.getConnection();
  try {
    /* Start clean. Queues take their tickets (and outcomes) with them; sittings
       take their lists and registrations. */
    await conn.query('DELETE FROM queues WHERE branch_id IN (?)', [[BRANCH, REGISTRY_BRANCH]]);
    await conn.query('DELETE FROM hearing_outcomes WHERE business_id = ?', [BIZ]);
    await conn.query('DELETE FROM scheduled_sessions WHERE business_id = ?', [BIZ]);
    await conn.query('DELETE FROM list_feed_imports WHERE business_id = ?', [BIZ]);
    await conn.query('DELETE FROM analytics_summaries WHERE business_id = ?', [BIZ]);

    const [[tier]] = await conn.query("SELECT subscription_tier_id AS id FROM businesses WHERE subscription_tier_id IS NOT NULL ORDER BY id = 'biz-court-001' DESC LIMIT 1");
    await conn.query(
      `INSERT INTO businesses (id, name, short_name, slug, sector, description, phone, website_url, subscription_tier_id,
         is_active, default_opening_time, default_closing_time)
       VALUES (?, 'Pearson Specter', 'PS', 'pearson-specter-demo', 'judiciary', ?, '(876) 555-0190', NULL, ?, TRUE, '09:00:00', '16:00:00')
       ON DUPLICATE KEY UPDATE name = VALUES(name), short_name = VALUES(short_name), slug = VALUES(slug), sector = 'judiciary',
         description = VALUES(description), is_active = TRUE`,
      [BIZ, 'A fictional traffic court, for demonstrations. Come on the court date printed on your ticket, check in with the ticket number when you arrive, and wait in your courtroom\'s line: Lyne shows your place and tells you when you are nearly up. Every motorist and ticket shown is invented.', tier.id]
    );
    await conn.query(
      `INSERT INTO branches (id, business_id, name, address, city, parish, country_code, phone, latitude, longitude,
         opening_time, closing_time, open_days, is_main_branch, is_active)
       VALUES (?, ?, ?, '12 Justice Row', 'Kingston', 'Kingston', 'JM', '(876) 555-0190',
         17.968300, -76.792500, '09:00:00', '16:00:00', '1,2,3,4,5', TRUE, TRUE)
       ON DUPLICATE KEY UPDATE name = VALUES(name), address = VALUES(address), is_active = TRUE`,
      [BRANCH, BIZ, COURT_NAME]
    );
    await conn.query(
      `INSERT INTO branches (id, business_id, name, address, city, parish, country_code, phone, latitude, longitude,
         opening_time, closing_time, open_days, is_main_branch, is_active)
       VALUES (?, ?, 'Justice Row Registry', '40 Justice Row', 'Kingston', 'Kingston', 'JM', '(876) 555-0191',
         17.970100, -76.790900, '08:30:00', '16:00:00', '1,2,3,4,5', FALSE, TRUE)
       ON DUPLICATE KEY UPDATE name = VALUES(name), address = VALUES(address), is_active = TRUE`,
      [REGISTRY_BRANCH, BIZ]
    );
    for (const s of [LINE, REGISTRY]) {
      await conn.query(
        `INSERT INTO services (id, business_id, name, description, ticket_prefix, base_avg_time_minutes, is_active)
         VALUES (?, ?, ?, ?, ?, ?, TRUE)
         ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), ticket_prefix = VALUES(ticket_prefix),
           base_avg_time_minutes = VALUES(base_avg_time_minutes), is_active = TRUE`,
        [s.service, BIZ, s.name, s === LINE
          ? 'Traffic tickets listed for the day. One line for every courtroom: the next courtroom free calls the next motorist.'
          : 'Filing, payments and questions for the registry.', s.prefix, s === LINE ? 8 : 10]
      );
    }
    await conn.query('DELETE FROM services WHERE business_id = ? AND id NOT IN (?)', [BIZ, [LINE.service, REGISTRY.service]]);
    for (const [i, c] of [...ROOMS.map((r) => ({ ...r, line: LINE, at: BRANCH })), { ...REGISTRY, line: REGISTRY, at: REGISTRY_BRANCH }].entries()) {
      await conn.query(
        `INSERT INTO counters (id, branch_id, service_id, counter_number, label, is_active)
         VALUES (?, ?, ?, ?, ?, TRUE)
         ON DUPLICATE KEY UPDATE branch_id = VALUES(branch_id), service_id = VALUES(service_id),
           counter_number = VALUES(counter_number), label = VALUES(label), is_active = TRUE`,
        [c.counter, c.at, c.line.service, i + 1, c.name]
      );
    }
    /* A sign-in belongs to one staff row only: free these from any other row
       (an older demo profile, a hand edit) before handing them out. */
    const uids = STAFF.map((st) => st.login && logins.get(st.login)).filter(Boolean);
    if (uids.length) {
      await conn.query('UPDATE staff SET supabase_uid = NULL WHERE supabase_uid IN (?) AND id NOT IN (?)',
        [uids, STAFF.map((st) => st.id)]);
    }
    for (const st of STAFF) {
      const email = st.login || `${st.code.toLowerCase()}@court-demo.example`;
      await conn.query(
        `INSERT INTO staff (id, business_id, branch_id, role_id, supabase_uid, staff_code, full_name, email, email_hash,
           assigned_service_id, availability_status, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', TRUE)
         ON DUPLICATE KEY UPDATE business_id = VALUES(business_id), branch_id = VALUES(branch_id), role_id = VALUES(role_id),
           supabase_uid = VALUES(supabase_uid), full_name = VALUES(full_name), email = VALUES(email), email_hash = VALUES(email_hash),
           assigned_service_id = VALUES(assigned_service_id), is_active = TRUE`,
        [st.id, BIZ, st.branch === null ? null : BRANCH, st.role, (st.login && logins.get(st.login)) || null, st.code,
          seal(st.name), seal(email), fingerprint(email),
          st.room ? LINE.service : st.service || null]
      );
    }
    /* The courtroom clerks at their desks today, on shift since the morning,
       so the floor reads them as working. */
    await conn.query('DELETE FROM staff_services WHERE staff_id IN (?) AND service_id NOT IN (?)',
      [STAFF.map((st) => st.id), [LINE.service, REGISTRY.service]]);
    for (const st of STAFF.filter((x) => x.room)) {
      const { counter } = ROOMS.find((r) => r.key === st.room);
      await conn.query('INSERT IGNORE INTO staff_services (staff_id, service_id, proficiency) VALUES (?, ?, \'primary\')', [st.id, LINE.service]);
      await conn.query('DELETE FROM staff_assignments WHERE (counter_id = ? AND assignment_date = CURDATE()) OR id = ?', [counter, `asgn-${st.id}`]);
      await conn.query(
        `INSERT INTO staff_assignments (id, staff_id, counter_id, assignment_date, shift_start, shift_end)
         VALUES (?, ?, ?, CURDATE(), '08:30:00', '16:30:00')`,
        [`asgn-${st.id}`, st.id, counter]
      );
      await conn.query('UPDATE staff_shifts SET clocked_out_at = NOW(), on_break_since = NULL WHERE staff_id = ? AND clocked_out_at IS NULL', [st.id]);
      await conn.query(
        `INSERT INTO staff_shifts (id, staff_id, branch_id, counter_id, clocked_in_at)
         VALUES (?, ?, ?, ?, TIMESTAMP(CURDATE(), '08:40:00'))`,
        [crypto.randomUUID(), st.id, BRANCH, counter]
      );
    }
    for (const st of STAFF.filter((x) => x.relief)) {
      await conn.query('INSERT IGNORE INTO staff_services (staff_id, service_id, proficiency) VALUES (?, ?, \'primary\')', [st.id, LINE.service]);
      await conn.query('UPDATE staff_shifts SET clocked_out_at = NOW(), on_break_since = NULL WHERE staff_id = ? AND clocked_out_at IS NULL', [st.id]);
      await conn.query(
        `INSERT INTO staff_shifts (id, staff_id, branch_id, counter_id, clocked_in_at, on_break_since)
         VALUES (?, ?, ?, NULL, TIMESTAMP(CURDATE(), '08:40:00'), ${st.onBreak ? 'DATE_SUB(NOW(), INTERVAL 12 MINUTE)' : 'NULL'})`,
        [crypto.randomUUID(), st.id, BRANCH]
      );
    }
    await conn.query(
      `INSERT INTO business_targets (business_id, target_wait_minutes, target_completion_rate, target_no_show_rate, horizon_months)
       VALUES (?, ?, 80, 10, 6) ON DUPLICATE KEY UPDATE target_wait_minutes = VALUES(target_wait_minutes)`,
      [BIZ, WAIT_TARGET_MINUTES]
    );
    /* The court user's app account, linked to their sign-in when it exists. */
    const courtUserUid = logins.get(COURT_USER.email);
    if (courtUserUid && customerEmail === COURT_USER.email) {
      await conn.query(
        `INSERT INTO users (id, supabase_uid, email, email_hash, full_name) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE supabase_uid = VALUES(supabase_uid), full_name = VALUES(full_name)`,
        [COURT_USER.id, courtUserUid, seal(COURT_USER.email), fingerprint(COURT_USER.email), seal(COURT_USER.name)]
      );
    }
    await conn.query(
      `INSERT INTO list_feed_keys (id, business_id, label, secret_sealed, publish_on_import, created_by)
       VALUES (?, ?, 'Registry Connector, Justice Row', ?, 0, 'jud-stf-registrar')
       ON DUPLICATE KEY UPDATE revoked_at = NULL, label = VALUES(label)`,
      [KEY, BIZ, seal(crypto.randomBytes(32).toString('base64url'))]
    );
  } finally {
    conn.release();
  }

  /* The lists, oldest first, through the registry's own import. */
  const fakeReq = { ip: '127.0.0.1', headers: { 'user-agent': 'seed-demo-judiciary' } };
  for (let monday = firstMonday; monday <= nextMonday; monday = addDays(monday, 7)) {
    const text = listCsv(monday, schedule);
    const result = await importList({
      businessId: BIZ, keyId: KEY, publish: monday !== nextMonday,
      file: { file_name: `Traffic Court list, week commencing ${monday}.csv`, content: text },
      actor: null, req: fakeReq,
    });
    const imp = result.body.import;
    if (result.status >= 300 || !imp || imp.status !== 'applied') {
      throw new Error(`The list for ${monday} was not applied: ${result.body.error || JSON.stringify(result.body)}`);
    }
    if (imp.problems?.length) console.warn(`  ${monday}: ${imp.problems.length} lines need a person, e.g. ${JSON.stringify(imp.problems[0])}`);
    console.log(`List w/c ${monday}: ${imp.rows_loaded} matters into ${imp.sittings_created} sittings${monday === nextMonday ? ' (draft)' : ''}`);
  }
  await pool.query(
    `UPDATE list_feed_imports SET received_at = TIMESTAMP(DATE_SUB(first_date, INTERVAL 3 DAY), '18:02:00')
      WHERE business_id = ? AND first_date < CURDATE()`,
    [BIZ]
  );

  /* Find each sitting the import made. */
  const [sittings] = await pool.query(
    `SELECT id, service_id, DATE_FORMAT(session_date, '%Y-%m-%d') AS d FROM scheduled_sessions WHERE business_id = ?`, [BIZ]
  );
  const sittingFor = new Map(sittings.map((s) => [`${s.d}|${s.service_id}`, s.id]));
  const idOf = (day) => sittingFor.get(`${day}|${LINE.service}`);

  /* The registry checked everything up to this week; next week is part-done. */
  await pool.query(
    `UPDATE scheduled_sessions SET checked_at = TIMESTAMP(DATE_SUB(session_date, INTERVAL 4 DAY), '15:20:00'), checked_by = 'jud-stf-registrar'
      WHERE business_id = ? AND session_date < ?`,
    [BIZ, nextMonday]
  );
  const drafts = sittings.filter((s) => s.d >= nextMonday).sort((a, b) => (a.d + a.service_id).localeCompare(b.d + b.service_id));
  for (const s of drafts.slice(0, Math.round(drafts.length * 0.6))) {
    await pool.query("UPDATE scheduled_sessions SET checked_at = DATE_SUB(NOW(), INTERVAL 2 HOUR), checked_by = 'jud-stf-registrar' WHERE id = ?", [s.id]);
  }
  await pool.query(
    `UPDATE scheduled_sessions SET status = 'completed', started_at = TIMESTAMP(session_date, '09:52:00'),
       ended_at = TIMESTAMP(session_date, '15:40:00')
      WHERE business_id = ? AND session_date < CURDATE()`,
    [BIZ]
  );
  /* Today is written in minutes before now, for a court that has sat about
     four hours: the dealt-with were heard one after another in each courtroom,
     after waits of 30 to 80 minutes. Seeded earlier in the court's day, all of
     it is pressed into the time since the court opened (today's `starts_at`),
     so nobody checks in before the doors open and every wait keeps its share. */
  const calledAgo = (i) => 195 - Math.floor(i / ROOMS.length) * 17;
  const roomOf = (key) => ROOMS.find((r) => r.key === key);
  const todayArrival = ({ e, i }) => {
    const [kind, a] = e.plan.split(':');
    if (kind === 'wait' || kind === 'stood') return Number(a);
    if (kind === 'called') return 152;
    if (kind === 'serving') return 160 - ROOMS.indexOf(roomOf(a)) * 2;
    return calledAgo(i) + 30 + (i % 5) * 12;
  };
  const SAT_FOR = 200;
  /* A weekend has no sitting: the history is written and today is left empty. */
  const todayEntries = schedule.find((b) => b.day === today)?.entries || [];
  const longest = Math.max(SAT_FOR, ...todayEntries.map((e, i) => (e.plan && e.plan !== 'none' ? todayArrival({ e, i }) : 0)));
  const [[opened]] = await pool.query(
    'SELECT TIMESTAMPDIFF(MINUTE, TIMESTAMP(session_date, starts_at), NOW()) AS since FROM scheduled_sessions WHERE id = ?',
    [idOf(today)]
  );
  const since = opened?.since ?? longest;
  if (since < 30) console.warn(`The court opened ${since} minutes ago: today's check-ins are spread over the last 30 minutes, some before it opened.`);
  const squeeze = Math.min(1, Math.max(30, since - 2) / longest);
  const ago = (minutes) => Math.max(1, Math.round(minutes * squeeze));
  console.log(`Today: the court opened ${since} minutes ago; the day's times are ${Math.round(squeeze * 100)}% of a four-hour sitting.`);
  await pool.query(
    `UPDATE scheduled_sessions SET status = 'in_progress', started_at = DATE_SUB(NOW(), INTERVAL ? MINUTE)
      WHERE business_id = ? AND session_date = CURDATE()`,
    [ago(SAT_FOR), BIZ]
  );
  /* Who came, how long they waited, and what happened. */
  let customerId = null;
  if (customerEmail) {
    const [[u]] = await pool.query('SELECT id FROM users WHERE email_hash = ? LIMIT 1', [fingerprint(customerEmail)]);
    if (u) customerId = u.id;
    else console.warn(`No app account for ${customerEmail}; the phone walk-through will use a kiosk check-in instead.`);
  }
  const clerkFor = (room) => `jud-stf-clerk-${room.key}`;
  /* On past days a relief clerk sat in for about one matter in eight. */
  const servedBy = (block, ticketId, room) => {
    if (block.day >= today) return clerkFor(room);
    const h = parseInt(hid('relief', ticketId).slice(0, 4), 16);
    return h % 8 === 0 ? `jud-stf-relief-${RELIEF[h % RELIEF.length].key}` : clerkFor(room);
  };
  const queueIds = new Map();
  let tickets = 0;
  let outcomes = 0;
  let customerPastDone = false;

  for (const block of schedule) {
    if (block.day > today) continue;
    const sessionId = idOf(block.day);
    if (!sessionId) throw new Error(`No sitting was made for ${LINE.name} on ${block.day}.`);
    if (!queueIds.has(block.day)) {
      /* The running API opens today's queues by itself, so one may already be
         there by the time this reaches it: use that one. */
      await pool.query(
        `INSERT INTO queues (id, branch_id, service_id, queue_date, max_capacity, is_active) VALUES (?, ?, ?, ?, 400, ?)
         ON DUPLICATE KEY UPDATE max_capacity = VALUES(max_capacity), is_active = VALUES(is_active)`,
        [uuidFor('queue', block.day, LINE.service), BRANCH, LINE.service, block.day, block.day === today]
      );
      const [[{ id }]] = await pool.query(
        'SELECT id FROM queues WHERE branch_id = ? AND service_id = ? AND queue_date = ?',
        [BRANCH, LINE.service, block.day]
      );
      await pool.query('UPDATE scheduled_sessions SET queue_id = ? WHERE id = ?', [id, sessionId]);
      queueIds.set(block.day, id);
    }
    const queueId = queueIds.get(block.day);

    // Arrival order decides the place in line, as it does on the day.
    const arrivals = block.entries
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => (block.day === today ? e.plan && e.plan !== 'none' : e.attended));
    arrivals.sort((a, b) => (block.day === today ? todayArrival(b) - todayArrival(a) : a.e.arrive - b.e.arrive));

    let position = 0;
    for (const { e, i } of arrivals) {
      position += 1;
      const ticketId = uuidFor('ticket', block.day, i);
      const regId = uuidFor('reg', block.day, i);
      const refKey = e.matter.ref.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const number = `${LINE.prefix}-${String(position).padStart(3, '0')}`;
      const code = hid('code', ticketId).slice(0, 6).toUpperCase();
      const channel = pick(['kiosk', 'kiosk', 'kiosk', 'web']);

      let status;
      let at;
      let room = null;
      if (block.day === today) {
        const [kind, a, b] = e.plan.split(':');
        const joinedAgo = ago(todayArrival({ e, i }));
        const dealt = ['disposed', 'adjourned', 'continued'].includes(kind);
        if (dealt || kind === 'serving' || kind === 'called') room = roomOf(a);
        if (kind === 'stood') room = ROOMS[i % ROOMS.length];
        status = dealt ? 'served' : kind === 'called' ? 'called' : kind === 'serving' ? 'in_service' : 'waiting';
        at = {
          joined: `DATE_SUB(NOW(), INTERVAL ${joinedAgo} MINUTE)`,
          called: dealt ? `DATE_SUB(NOW(), INTERVAL ${ago(calledAgo(i))} MINUTE)` : ['called', 'serving'].includes(kind) ? `DATE_SUB(NOW(), INTERVAL ${kind === 'called' ? 2 : 9} MINUTE)` : 'NULL',
          serving: dealt ? `DATE_SUB(NOW(), INTERVAL ${ago(calledAgo(i) - 1)} MINUTE)` : kind === 'serving' ? 'DATE_SUB(NOW(), INTERVAL 8 MINUTE)' : 'NULL',
          done: dealt ? `DATE_SUB(NOW(), INTERVAL ${ago(calledAgo(i) - 9)} MINUTE)` : 'NULL',
        };
        e.todayKind = kind;
        e.flag = kind === 'wait' ? b || null : null;
      } else {
        status = 'served';
        room = e.room;
        const joined = e.arrive;
        const called = Math.min(15 * 60 + 30, joined + e.waitMin);
        const lit = (min) => `'${block.day} ${hm(min)}:${pad2(int(0, 59))}'`;
        at = { joined: lit(joined), called: lit(called), serving: lit(called + 1), done: lit(called + int(3, 12)) };
      }

      const owner = customerId && ((block.day === today && e.flag === 'customer')
        || (!customerPastDone && block.day < today && block.day >= addDays(today, -7) && e.outcome === 'adjourned'))
        ? customerId : null;
      if (owner && block.day < today) customerPastDone = true;
      const heardIn = status === 'waiting' ? null : room;

      await pool.query(
        `INSERT INTO queue_tickets (id, queue_id, user_id, channel, ticket_number, verification_code, position, status,
           estimated_wait_minutes, joined_at, called_at, started_serving_at, completed_at, served_by_staff_id, served_at_counter_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${at.joined}, ${at.called}, ${at.serving}, ${at.done}, ?, ?)`,
        [ticketId, queueId, owner, channel, number, code, position, status, 20,
          heardIn ? servedBy(block, ticketId, heardIn) : null, heardIn ? heardIn.counter : null]
      );
      await pool.query(
        `INSERT INTO session_registrations (id, session_id, user_id, reference, verified, registration_code,
           registered_at, checked_in_at, queue_ticket_id, status)
         VALUES (?, ?, ?, ?, 1, ?, ${at.joined}, ${at.joined}, ?, 'checked_in')`,
        [regId, sessionId, owner, e.matter.ref, code, ticketId]
      );
      tickets += 1;

      const outcome = block.day === today
        ? (['disposed', 'adjourned', 'continued'].includes(e.todayKind) ? e.todayKind : null)
        : e.outcome;
      const reason = block.day === today && outcome
        ? weighted(outcome === 'adjourned' ? ADJOURN_PRESENT : outcome === 'continued' ? CONTINUE : DISPOSE)
        : e.reason;
      const nextDate = outcome && outcome !== 'disposed'
        ? (block.day === today ? nextWeekday(addDays(today, int(14, 35))) : e.nextDate)
        : null;

      if (block.day === today ? e.todayKind === 'stood' : e.stoodDown) {
        await pool.query(
          `INSERT INTO hearing_outcomes (id, business_id, ticket_id, registration_id, session_id, reference, reference_key, outcome, reason, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'stood_down', ?, ?, ${block.day === today ? `DATE_SUB(NOW(), INTERVAL ${ago(25)} MINUTE)` : at.called})`,
          [uuidFor('stood', ticketId), BIZ, ticketId, regId, sessionId, e.matter.ref, refKey, pick(['waiting_attorney', 'waiting_party', 'court_busy']), clerkFor(room)]
        );
        outcomes += 1;
      }
      if (outcome) {
        const nextSession = nextDate ? idOf(nextDate) || null : null;
        await pool.query(
          `INSERT INTO hearing_outcomes (id, business_id, ticket_id, registration_id, session_id, reference, reference_key, outcome, reason,
             next_date, next_session_id, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${at.done})`,
          [uuidFor('outcome', ticketId), BIZ, ticketId, regId, sessionId, e.matter.ref, refKey, outcome, reason,
            nextDate, nextSession, clerkFor(room)]
        );
        outcomes += 1;
      }
    }

    if (block.day === today) {
      const absent = block.entries.filter((e) => e.plan === 'none').slice(0, WARRANTS_TODAY);
      for (const [k, e] of absent.entries()) {
        const nextDate = nextWeekday(addDays(today, int(14, 35)));
        await pool.query(
          `INSERT INTO hearing_outcomes (id, business_id, ticket_id, registration_id, session_id, reference, reference_key, outcome, reason,
             next_date, next_session_id, recorded_by, recorded_at)
           VALUES (?, ?, NULL, NULL, ?, ?, ?, 'adjourned', 'dna_warrant', ?, ?, ?, DATE_SUB(NOW(), INTERVAL ? MINUTE))`,
          [uuidFor('warrant', sessionId, e.matter.ref), BIZ, sessionId, e.matter.ref, e.matter.ref.toUpperCase().replace(/[^A-Z0-9]/g, ''),
            nextDate, idOf(nextDate) || null, clerkFor(ROOMS[(k * 3) % ROOMS.length]), ago(150 - k * 45)]
        );
        outcomes += 1;
      }
    }

    // Priority flags the information desk set this morning.
    if (block.day === today) {
      for (const e of block.entries) {
        const [kind, , flag] = String(e.plan || '').split(':');
        if (kind === 'wait' && ['aged_70_plus', 'custody_plea'].includes(flag)) {
          await pool.query(
            'UPDATE session_cause_list SET priority_flags = ? WHERE session_id = ? AND reference_key = ?',
            [flag, sessionId, e.matter.ref.toUpperCase().replace(/[^A-Z0-9]/g, '')]
          );
        }
      }
    }
  }

  /* The court user's notifications start from yesterday's: the reminder their
     phone got at four in the afternoon for today, in the words the reminder
     job writes (utils/courtReminders.js). */
  /* The court user's matters are in their own name, on every list they are on,
     so the phone's court date lookup finds them by their own surname. */
  if (customerId && customerEmail === COURT_USER.email) {
    const surname = COURT_USER.name.split(' ').pop();
    const [listings] = await pool.query(
      `SELECT cl.id, cl.matter_title FROM session_cause_list cl JOIN scheduled_sessions ss ON ss.id = cl.session_id
        WHERE ss.business_id = ? AND cl.reference_key IN (SELECT r.reference_key FROM session_registrations r WHERE r.user_id = ?)`,
      [BIZ, customerId]
    );
    for (const l of listings) {
      const tickets = String(l.matter_title || '').match(/ \(\d+ tickets?\)$/)?.[0] || '';
      await pool.query('UPDATE session_cause_list SET party_surname = ?, matter_title = ? WHERE id = ?',
        [surname, seal(`R v ${COURT_USER.name}${tickets}`), l.id]);
    }
  }
  if (customerId) {
    await pool.query('DELETE FROM notifications WHERE user_id = ?', [customerId]);
    const [[mine]] = await pool.query(
      `SELECT r.id, r.reference, DATE_FORMAT(ss.session_date, '%Y-%m-%d') AS date, TIME_FORMAT(ss.starts_at, '%H:%i') AS opens, br.name AS court
         FROM session_registrations r JOIN scheduled_sessions ss ON ss.id = r.session_id JOIN branches br ON br.id = ss.branch_id
        WHERE r.user_id = ? AND ss.session_date = ? LIMIT 1`, [customerId, today]);
    if (mine) {
      await pool.query(
        `INSERT INTO notifications (id, user_id, ticket_id, notification_type, channel, message, is_read, sent_at)
         VALUES (?, ?, NULL, 'court_reminder', 'push', ?, 1, CONCAT(CURDATE() - INTERVAL 1 DAY, ' 16:00:00'))`,
        [uuidFor('reminder', mine.id), customerId, reminderNote(mine)]);
      await pool.query(`UPDATE session_registrations SET reminded_at = CONCAT(CURDATE() - INTERVAL 1 DAY, ' 16:00:00') WHERE id = ?`, [mine.id]);
    }
  }

  /* The registry connector collects each evening, so every day before today is
     already in the court's own system and only today's outcomes are waiting. */
  await pool.query(
    `UPDATE hearing_outcomes
        SET delivered_at = TIMESTAMP(DATE(recorded_at), '23:30:00'), delivery_ref = CONCAT('TIMS-', UPPER(LEFT(REPLACE(id, '-', ''), 8)))
      WHERE business_id = ? AND outcome <> 'stood_down' AND DATE(recorded_at) < CURDATE() AND delivered_at IS NULL`,
    [BIZ]
  );
  await pool.query('UPDATE list_feed_keys SET last_used_at = DATE_SUB(NOW(), INTERVAL 4 MINUTE) WHERE id = ?', [KEY]);

  /* Busy Times and the served counts read one record per finished visit, which
     the API writes when a ticket closes (tickets.js, applyStatusChange). These
     tickets were closed here, so write the same record the same way: dated and
     houred by when the visit ended. */
  await pool.query(
    `INSERT INTO wait_time_records
       (id, ticket_id, business_id, branch_id, service_id, visit_date, day_of_week, hour_of_day, month_of_year,
        wait_time_minutes, service_time_minutes, status, channel)
     SELECT UUID(), t.id, b.business_id, b.id, q.service_id, DATE(t.completed_at),
            DAYOFWEEK(t.completed_at) - 1, HOUR(t.completed_at), MONTH(t.completed_at),
            TIMESTAMPDIFF(SECOND, t.joined_at, COALESCE(t.started_serving_at, t.called_at, t.completed_at)) / 60,
            CASE WHEN t.status = 'served' AND t.started_serving_at IS NOT NULL
                 THEN TIMESTAMPDIFF(SECOND, t.started_serving_at, t.completed_at) / 60 END,
            t.status, t.channel
       FROM queue_tickets t
       JOIN queues q ON q.id = t.queue_id
       JOIN branches b ON b.id = q.branch_id
      WHERE b.business_id = ? AND t.status IN ('served', 'left', 'cancelled', 'no_show') AND t.completed_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM wait_time_records w WHERE w.ticket_id = t.id)`,
    [BIZ]
  );
  await refreshAnalyticsSummaries(35, { businessId: BIZ });

  /* The court's lobby screen. Kept across runs, so a TV left on its link keeps
     working; a court calls people by name, so it shows full names and says
     each call twice. It is the hall's one voice: any other screen there that
     shows every line is set to a chime (routes/display.js keeps it so). */
  const [[hall]] = await pool.query(
    "SELECT id, token FROM lobby_displays WHERE branch_id = ? AND name = 'Waiting Hall' AND revoked_at IS NULL LIMIT 1", [BRANCH]);
  const hallToken = hall?.token || crypto.randomBytes(32).toString('base64url');
  const hallId = hall?.id || crypto.randomUUID();
  if (hall) {
    await pool.query("UPDATE lobby_displays SET names = 'full', say_times = 2 WHERE id = ?", [hallId]);
  } else {
    await pool.query(
      `INSERT INTO lobby_displays (id, business_id, branch_id, names, say_times, name, token)
       VALUES (?, ?, ?, 'full', 2, 'Waiting Hall', ?)`,
      [hallId, BIZ, BRANCH, hallToken]);
  }
  await pool.query('UPDATE lobby_displays SET say_times = 0 WHERE branch_id = ? AND id <> ? AND revoked_at IS NULL', [BRANCH, hallId]);

  console.log(`Lobby screen (Waiting Hall): /display/${hallToken}`);
  console.log(`Seeded ${schedule.length} sittings' worth of lists, ${tickets} check-ins and ${outcomes} recorded outcomes.`);
  console.log(`Today (${today}): one ${LINE.name} line, called by ${ROOMS.map((r) => r.name).join(', ')}. Next week (from ${nextMonday}) is in draft.`);
  if (customerId) console.log(`${customerEmail} holds a place in the ${LINE.name} line today and a matter adjourned last week.`);
  const missing = [...STAFF.filter((st) => st.login).map((st) => st.login), COURT_USER.email].filter((e) => !logins.has(e));
  console.log('Pearson Specter sign-ins:');
  for (const st of STAFF.filter((x) => x.login)) console.log(`  ${st.login.padEnd(36)} ${st.name}${logins.has(st.login) ? '' : '  (no sign-in yet)'}`);
  console.log(`  ${COURT_USER.email.padEnd(36)} ${COURT_USER.name}, court user on the phone${logins.has(COURT_USER.email) ? '' : '  (no sign-in yet)'}`);
  if (missing.length) console.log('Run again with --create-logins to create the missing sign-ins.');
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  try { await pool.end(); } catch { /* already closed */ }
  process.exit(1);
});
