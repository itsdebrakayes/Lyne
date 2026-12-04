#!/usr/bin/env node
/**
 * seed-demo-judiciary.js — the court demo: Pearson Specter. DEMO ONLY.
 *
 *   ALLOW_DEMO_JUDICIARY_SEED=true MYSQL_PORT=3308 node scripts/seed-demo-judiciary.js [--create-logins] [--customer=email]
 *
 * Builds, relative to TODAY so it can be re-run the morning of a demo:
 *   - Pearson Specter, a fictional court, its Justice Row Courthouse, and one
 *     line per courtroom (Court No. 9, 11, 18, 20, Chambers, Video Conference);
 *   - a staff row for every job in the court, the pearson.*@uselyne.com
 *     sign-ins linked to them, and the courtroom clerks at their desks today;
 *   - six weeks of "List of Sittings", four back and one ahead, written in the
 *     Judiciary's printed layout and read in through the same import the
 *     registry's connector uses (routes/listFeed.js importList);
 *   - every past hearing's check-in, wait, call and outcome, so the Statistics
 *     view has a month to count, and matters adjourned in one week come back on
 *     a later list with their history joined up;
 *   - today, shaped for the walk-through: someone in court, people waiting,
 *     one stood down, priority matters, a restricted family matter, matters
 *     not yet arrived, and a video sitting with its link;
 *   - next week's list still in draft, partly checked, for the Week Check.
 *
 * Every matter, party, judge and the court itself are invented, and the people
 * who sign in are characters from the television series Suits, at the owner's
 * request. No name comes from a published list. The lists keep the Supreme Court's printed
 * layout, because reading that layout is the point of the demo. Re-running
 * replaces all of it (every id starts "jud-").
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
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'TH' : ({ 1: 'ST', 2: 'ND', 3: 'RD' }[n % 10] || 'TH')}`;
const printedDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${DAYS[dow(iso)]}, ${ordinal(d)} ${MONTHS[m - 1]}, ${y}`; };
const printedWeek = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${ordinal(d)} ${MONTHS[m - 1]} ${y}`; };
const hm = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
const printedTime = (min) => { const h = Math.floor(min / 60); return `${((h + 11) % 12) + 1}:${pad2(min % 60)} ${h < 12 ? 'A.M.' : 'P.M.'}`; };

/* ── the organisation ─────────────────────────────────────────────────── */
const BIZ = 'jud-biz-0001';
const BRANCH = 'jud-brn-king';
const KEY = 'jud-key-registry';

const ROOMS = [
  { key: 'c9', service: 'jud-svc-c9', name: 'Court No. 9', prefix: 'C9', kind: 'civil',
    heading: 'COURT NO. 9 (2ND FLOOR) (EAST WING)', judge: 'MR. JUSTICE D. ASHBOURNE', clerk: 'MR. H. SPECTER' },
  { key: 'c11', service: 'jud-svc-c11', name: 'Court No. 11', prefix: 'C11', kind: 'civil',
    heading: 'COURT NO. 11 (3RD FLOOR) (EAST WING)', judge: 'MRS. JUSTICE A. MERRIDEW', clerk: 'MS. J. PEARSON' },
  { key: 'c18', service: 'jud-svc-c18', name: 'Court No. 18', prefix: 'C18', kind: 'commercial',
    heading: 'HYBRID HEARING: COURT NO. 18 (1ST FLOOR) (WEST WING)', judge: 'MISS JUSTICE T. FAIRWEATHER', clerk: 'MS. K. DUNMORE' },
  { key: 'c20', service: 'jud-svc-c20', name: 'Court No. 20', prefix: 'C20', kind: 'criminal',
    heading: 'COURT NO. 20 (GROUND FLOOR) (WEST WING)', judge: 'MR. JUSTICE K. OKAFOR-GRANT', clerk: 'MR. J. KILBRIDE' },
  { key: 'ch', service: 'jud-svc-ch', name: 'Chambers', prefix: 'CH', kind: 'chambers',
    section: 'CHAMBERS MATTERS', judge: 'MASTER P. LINDHURST (AG.)', clerk: 'MS. S. EVERLEIGH' },
  { key: 'vc', service: 'jud-svc-vc', name: 'Video Conference', prefix: 'VC', kind: 'video',
    section: 'VIDEO CONFERENCES', judge: 'MRS. JUSTICE S. THISTLEWOOD', clerk: 'MR. L. LITT' },
];
const REGISTRY = { service: 'jud-svc-reg', name: 'Registry', prefix: 'R' };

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
const WAIT_TARGET_MINUTES = 45;
const STAFF = [
  ...ROOMS.map((r, i) => ({ id: `jud-stf-clerk-${r.key}`, code: `JUD-CLK-${pad2(i + 1)}`, name: [
    'Harvey Specter', 'Jessica Pearson', 'Kerry-Ann Dunmore', 'Jermaine Kilbride', 'Sophia Everleigh', 'Louis Litt',
  ][i], role: 'role-staff-001', room: r.key, login: CLERK_LOGINS[r.key] })),
  ...RELIEF.map((r, i) => ({ id: `jud-stf-relief-${r.key}`, code: `JUD-CLK-${pad2(ROOMS.length + i + 1)}`, name: r.name,
    role: 'role-staff-001', service: 'jud-svc-reg', relief: true, onBreak: Boolean(r.onBreak) })),
  { id: 'jud-stf-registrar', code: 'JUD-REG-01', name: 'Mike Ross', role: 'role-supervisor-001', service: 'jud-svc-reg',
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

/* ── invented matters ─────────────────────────────────────────────────── */
const SURNAMES = ['Ashenden', 'Bramwell', 'Corriveau', 'Delisle', 'Ellerby', 'Fennimore', 'Galloway', 'Hartwell', 'Ingleby',
  'Jessamy', 'Kinloch', 'Lattimore', 'Maddison', 'Northcott', 'Oakhurst', 'Pennycook', 'Quarrie', 'Ravensworth', 'Seabright',
  'Tolliver', 'Underhill', 'Vassell', 'Whitlock', 'Yardley', 'Ambersley', 'Blakemore', 'Cardwell', 'Dovecote', 'Fairlie',
  'Glenister', 'Holloway', 'Ironside', 'Kettering', 'Lockwood', 'Marchbank', 'Netherby', 'Pemberley', 'Rothwell', 'Stanhope'];
const FIRST = ['Andre', 'Beverley', 'Courtney', 'Delroy', 'Everton', 'Fiona', 'Garfield', 'Hyacinth', 'Kemar', 'Lorna', 'Marlon',
  'Natalie', 'Orville', 'Paulette', 'Romaine', 'Shericka', 'Tyrone', 'Yanique', 'Donovan', 'Simone'];
const COMPANIES = ['Seagrape Holdings Limited', 'Blue Mahoe Insurance Company Limited', 'Portland Ridge Hardware Limited',
  'Harbour View Motors Limited', 'Pimento Walk Properties Limited', 'Rio Nuevo Shipping Limited', 'Ackee Tree Foods Limited',
  'Long Mountain Developers Limited', 'Coral Gardens Hotel Limited', 'Fern Gully Logistics Limited', 'Mahogany Bay Estates Limited',
  'Golden Spring Finance Limited'];

const HEARINGS = {
  civil: [['Case Management Conference', 3], ['Pre-Trial Review', 2], ['Trial', 2], ['Assessment of Damages', 2],
    ['Application for Court Orders', 2], ['Further Case Management Conference', 1]],
  commercial: [['Case Management Conference', 3], ['Application for Summary Judgment', 2], ['Trial', 1], ['Pre-Trial Review', 2]],
  criminal: [['Mention', 3], ['Plea and Case Management', 2], ['Trial', 2], ['Sentencing', 1], ['Bail Application', 1]],
  chambers: [['Application for Court Orders', 3], ['Fixed Date Claim Form', 2], ['Application to Extend Time', 1],
    ['Judgment Summons', 1], ['Taxation', 1]],
  video: [['Case Management Conference', 3], ['Application for Court Orders', 2], ['Pre-Trial Review', 2],
    ['Further Case Management Conference', 1]],
};

/* The two sides of a matter are never the same party. */
function pickOther(list, not) {
  let v = pick(list);
  while (v === not) v = pick(list);
  return v;
}

let serial = 0;
function newMatter(kind, { restricted = false } = {}) {
  serial += 1;
  const year = chance(0.55) ? 2025 : 2026;
  const n = String(1000 + ((serial * 37) % 8999)).padStart(5, '0');
  const person = () => `${pick(FIRST)} ${pick(SURNAMES)}`;
  if (restricted) {
    const initials = `${pick('ABCDEGJKLMNPRST'.split(''))}.${pick('ABCDEGJKLMNPRST'.split(''))}.`;
    return { ref: `SU${year}FD${n}`, title: `Re: A Child (${initials})`, kind, restricted: true, custody: false };
  }
  if (kind === 'criminal') {
    return { ref: `HCC${year}CR${n.slice(1)}`, title: `R v ${person()}`, kind, restricted: false, custody: chance(0.3) };
  }
  if (kind === 'commercial') {
    const claimant = pick(COMPANIES);
    return { ref: `SU${year}CD${n}`, title: `${claimant} v ${pickOther(COMPANIES, claimant)}`, kind, restricted: false, custody: false };
  }
  const claimant = chance(0.75) ? pick(SURNAMES) : pick(COMPANIES);
  const defendant = chance(0.5) ? pickOther(COMPANIES, claimant) : pickOther(SURNAMES, claimant);
  return { ref: `SU${year}CV${n}`, title: `${claimant} v ${defendant}`, kind, restricted: false, custody: false };
}

/* What happened at a past hearing, in the Statistics Unit's categories. */
const ADJOURN = {
  civil: [['attorney_absent', 18], ['witness_absent', 10], ['claimant_absent', 8], ['defendant_absent', 7], ['file_to_be_completed', 12],
    ['not_reached', 14], ['discussions', 6], ['party_request', 5], ['report_awaited', 3], ['judge_unavailable', 2], ['mediation', 3]],
  criminal: [['attorney_absent', 14], ['witness_absent', 14], ['officer_absent', 10], ['defendant_absent', 9], ['disclosure', 12],
    ['report_awaited', 8], ['not_reached', 10], ['file_not_found', 3], ['judge_unavailable', 2]],
};
const CONTINUE = {
  civil: ['case_management', 'case_management', 'for_trial', 'for_mention', 'part_heard'],
  criminal: ['for_plea', 'for_sentencing', 'for_trial', 'for_mention', 'part_heard', 'committal'],
};
const DISPOSE = { civil: ['judgment', 'settled', 'settled', 'withdrawn', 'struck_out'], criminal: ['plea_fine', 'judgment', 'dismissed', 'withdrawn'] };
const family = (kind) => (kind === 'criminal' ? 'criminal' : 'civil');

/* Today, room by room: what each listed matter is doing right now. */
const TODAY_PLAN = {
  c9: ['disposed', 'adjourned', 'continued', 'called', 'wait:98:aged_70_plus', 'wait:76:restricted', 'stood:112', 'wait:34:customer', 'none', 'none'],
  c11: ['continued', 'disposed', 'wait:84', 'wait:61:minor', 'wait:40', 'wait:22', 'none', 'none', 'none'],
  c18: ['disposed', 'serving', 'wait:55', 'wait:31', 'none', 'none', 'none'],
  c20: ['continued', 'adjourned', 'serving', 'wait:126:custody_plea', 'wait:94', 'stood:70', 'none', 'none'],
  ch: ['disposed', 'disposed', 'continued', 'adjourned', 'called', 'wait:45', 'wait:38', 'wait:12', 'none', 'none'],
  vc: ['continued', 'disposed', 'serving', 'wait:28', 'wait:14', 'none', 'none', 'none'],
};

function timesFor(room, count) {
  // Courts list in blocks (10:00, 11:30, 2:00); chambers and video every 15–20 minutes.
  if (['chambers', 'video'].includes(room.kind)) {
    const step = room.kind === 'video' ? 20 : 15;
    return Array.from({ length: count }, (_, i) => 9 * 60 + 30 + i * step);
  }
  const blocks = [600, 690, 840];
  return Array.from({ length: count }, (_, i) => blocks[Math.min(blocks.length - 1, Math.floor((i * blocks.length) / count))]);
}

/* ── the simulation: who is listed when, and what happened ────────────── */
function simulate(today, { firstMonday, lastFriday }) {
  const due = new Map();
  const schedule = [];
  for (let day = firstMonday; day <= lastFriday; day = addDays(day, 1)) {
    if ([0, 6].includes(dow(day))) continue;
    for (const room of ROOMS) {
      const k = `${day}|${room.key}`;
      const plan = day === today ? TODAY_PLAN[room.key] : null;
      const target = plan ? plan.length : int(room.kind === 'chambers' ? 8 : 6, room.kind === 'chambers' ? 11 : 9);
      const list = (due.get(k) || []).slice(0, target);
      while (list.length < target) list.push(newMatter(room.kind));
      if (plan) {
        plan.forEach((p, i) => { if (p.includes('restricted')) list[i] = newMatter(room.kind, { restricted: true }); });
      }
      const times = timesFor(room, list.length);
      const entries = list.map((matter, i) => ({
        matter, time: times[i], plan: plan?.[i] || null,
        hearing: matter.restricted ? 'Application for Custody and Access' : weighted(HEARINGS[room.kind]),
      }));
      schedule.push({ day, room, entries });

      if (day >= today) continue;
      for (const e of entries) {
        const fam = family(room.kind);
        e.attended = chance(room.kind === 'criminal' ? 0.8 : 0.85);
        if (!e.attended) {
          if (chance(0.6)) relist(due, e.matter, room, addDays(day, int(10, 21)), lastFriday);
          continue;
        }
        const trial = /trial|sentenc/i.test(e.hearing);
        e.outcome = weighted([['disposed', trial ? 4 : 2], ['continued', 4], ['adjourned', 3]]);
        e.reason = e.outcome === 'adjourned' ? weighted(ADJOURN[fam]) : pick(e.outcome === 'continued' ? CONTINUE[fam] : DISPOSE[fam]);
        e.stoodDown = chance(0.14);
        e.waitMin = int(18, 150);
        if (e.outcome !== 'disposed') {
          e.nextDate = nextWeekday(addDays(day, int(7, 28)));
          relist(due, e.matter, room, e.nextDate, lastFriday);
        }
      }
    }
  }
  return schedule;
}
function nextWeekday(iso) { let d = iso; while ([0, 6].includes(dow(d))) d = addDays(d, 1); return d; }
function relist(due, matter, room, date, lastFriday) {
  const d = nextWeekday(date);
  if (d > lastFriday) return;
  const k = `${d}|${room.key}`;
  if (!due.has(k)) due.set(k, []);
  due.get(k).push(matter);
}

/* ── the printed list ─────────────────────────────────────────────────── */
function listText(monday, schedule) {
  const lines = [
    'JUSTICE ROW COURTHOUSE',
    'CIVIL AND CRIMINAL DIVISIONS',
    `LIST OF SITTINGS FOR THE WEEK COMMENCING THE ${printedWeek(monday)}`,
    '',
  ];
  for (const room of ROOMS) {
    lines.push(`COR: THE HONOURABLE ${room.judge}`, `CLERK: ${room.clerk}`, room.section || room.heading, '');
    for (let i = 0; i < 5; i += 1) {
      const day = addDays(monday, i);
      const block = schedule.find((s) => s.day === day && s.room.key === room.key);
      if (!block) continue;
      lines.push(printedDay(day));
      let lastTime = null;
      for (const e of block.entries) {
        if (e.time !== lastTime) { lines.push(printedTime(e.time)); lastTime = e.time; }
        const cells = [e.matter.ref, e.matter.kind === 'criminal' ? `R v | ${e.matter.title.replace(/^R v /, '')}` : e.matter.title];
        if (e.matter.custody) cells.push('Custody');
        lines.push(cells.join(' | '));
        lines.push(`Event: ${e.hearing}`);
      }
      lines.push('');
    }
  }
  lines.push('Page 1 of 1');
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
    await conn.query("DELETE FROM queues WHERE branch_id = ?", [BRANCH]);
    await conn.query('DELETE FROM hearing_outcomes WHERE business_id = ?', [BIZ]);
    await conn.query('DELETE FROM scheduled_sessions WHERE business_id = ?', [BIZ]);
    await conn.query('DELETE FROM list_feed_imports WHERE business_id = ?', [BIZ]);

    const [[tier]] = await conn.query("SELECT subscription_tier_id AS id FROM businesses WHERE subscription_tier_id IS NOT NULL ORDER BY id = 'biz-court-001' DESC LIMIT 1");
    await conn.query(
      `INSERT INTO businesses (id, name, short_name, slug, sector, description, phone, website_url, subscription_tier_id,
         is_active, default_opening_time, default_closing_time)
       VALUES (?, 'Pearson Specter', 'PS', 'pearson-specter-demo', 'judiciary', ?, '(876) 555-0190', NULL, ?, TRUE, '09:00:00', '16:00:00')
       ON DUPLICATE KEY UPDATE name = VALUES(name), short_name = VALUES(short_name), slug = VALUES(slug), sector = 'judiciary',
         description = VALUES(description), is_active = TRUE`,
      [BIZ, 'A fictional court, for demonstrations. Check in for your hearing with the number on your summons or notice, and be told which courtroom to go to. Every matter shown is invented.', tier.id]
    );
    await conn.query(
      `INSERT INTO branches (id, business_id, name, address, city, parish, country_code, phone, latitude, longitude,
         opening_time, closing_time, open_days, is_main_branch, is_active)
       VALUES (?, ?, 'Justice Row Courthouse', '12 Justice Row', 'Kingston', 'Kingston', 'JM', '(876) 555-0190',
         17.968300, -76.792500, '09:00:00', '16:00:00', '1,2,3,4,5', TRUE, TRUE)
       ON DUPLICATE KEY UPDATE name = VALUES(name), address = VALUES(address), is_active = TRUE`,
      [BRANCH, BIZ]
    );
    for (const [i, s] of [...ROOMS, REGISTRY].entries()) {
      await conn.query(
        `INSERT INTO services (id, business_id, name, description, ticket_prefix, base_avg_time_minutes, is_active)
         VALUES (?, ?, ?, ?, ?, ?, TRUE)
         ON DUPLICATE KEY UPDATE name = VALUES(name), ticket_prefix = VALUES(ticket_prefix), is_active = TRUE`,
        [s.service, BIZ, s.name, s.kind ? `Matters listed in ${s.name}.` : 'Filing, payments and questions for the registry.',
          s.prefix, s.kind === 'chambers' ? 10 : 20]
      );
      await conn.query(
        `INSERT INTO counters (id, branch_id, service_id, counter_number, label, is_active)
         VALUES (?, ?, ?, ?, ?, TRUE)
         ON DUPLICATE KEY UPDATE service_id = VALUES(service_id), label = VALUES(label), is_active = TRUE`,
        [`jud-ctr-${s.service.slice(8)}`, BRANCH, s.service, i + 1, s.name]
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
          st.room ? ROOMS.find((r) => r.key === st.room).service : st.service || null]
      );
    }
    /* The courtroom clerks at their desks today, on shift since the morning,
       so the floor reads them as working. */
    for (const st of STAFF.filter((x) => x.room)) {
      const room = ROOMS.find((r) => r.key === st.room);
      const counter = `jud-ctr-${room.service.slice(8)}`;
      await conn.query('INSERT IGNORE INTO staff_services (staff_id, service_id, proficiency) VALUES (?, ?, \'primary\')', [st.id, room.service]);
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
      await conn.query('INSERT IGNORE INTO staff_services (staff_id, service_id, proficiency) VALUES (?, ?, \'primary\')', [st.id, REGISTRY.service]);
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
    const text = listText(monday, schedule);
    const result = await importList({
      businessId: BIZ, keyId: KEY, publish: monday !== nextMonday,
      file: { file_name: `List of Sittings, week commencing ${monday}.pdf`, content: text },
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
  const idOf = (day, room) => sittingFor.get(`${day}|${room.service}`);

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
  await pool.query(
    `UPDATE scheduled_sessions SET status = 'in_progress', started_at = DATE_SUB(NOW(), INTERVAL 200 MINUTE)
      WHERE business_id = ? AND session_date = CURDATE()`,
    [BIZ]
  );
  const vc = ROOMS.find((r) => r.key === 'vc');
  await pool.query(
    `UPDATE scheduled_sessions SET meeting_url = ? WHERE business_id = ? AND service_id = ? AND session_date >= CURDATE()`,
    [seal('https://meet.court-demo.example/pearson-video-conference'), BIZ, vc.service]
  );
  await pool.query(
    `UPDATE scheduled_sessions SET meeting_url = ? WHERE business_id = ? AND service_id = ? AND session_date >= CURDATE()`,
    [seal('https://meet.court-demo.example/pearson-court-18'), BIZ, ROOMS.find((r) => r.key === 'c18').service]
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
  const servedBy = (block, ticketId) => {
    if (block.day >= today) return clerkFor(block.room);
    const h = parseInt(hid('relief', ticketId).slice(0, 4), 16);
    return h % 8 === 0 ? `jud-stf-relief-${RELIEF[h % RELIEF.length].key}` : clerkFor(block.room);
  };
  const queueIds = new Map();
  const positions = new Map();
  let tickets = 0;
  let outcomes = 0;
  let customerPastDone = false;

  for (const block of schedule) {
    if (block.day > today) continue;
    const sessionId = idOf(block.day, block.room);
    if (!sessionId) throw new Error(`No sitting was made for ${block.room.name} on ${block.day}.`);
    const qk = `${block.day}|${block.room.service}`;
    if (!queueIds.has(qk)) {
      /* The running API opens today's queues by itself, so one may already be
         there by the time this reaches it: use that one. */
      await pool.query(
        `INSERT INTO queues (id, branch_id, service_id, queue_date, max_capacity, is_active) VALUES (?, ?, ?, ?, 60, ?)
         ON DUPLICATE KEY UPDATE max_capacity = VALUES(max_capacity), is_active = VALUES(is_active)`,
        [uuidFor('queue', qk), BRANCH, block.room.service, block.day, block.day === today]
      );
      const [[{ id }]] = await pool.query(
        'SELECT id FROM queues WHERE branch_id = ? AND service_id = ? AND queue_date = ?',
        [BRANCH, block.room.service, block.day]
      );
      await pool.query('UPDATE scheduled_sessions SET queue_id = ? WHERE id = ?', [id, sessionId]);
      queueIds.set(qk, id);
      positions.set(qk, 0);
    }
    const queueId = queueIds.get(qk);

    // Arrival order decides the place in line, as it does on the day.
    const arrivals = block.entries
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => (block.day === today ? e.plan && e.plan !== 'none' : e.attended));
    const todayArrival = ({ e, i }) => {
      const [kind, mins] = e.plan.split(':');
      if (kind === 'wait' || kind === 'stood') return Number(mins);
      if (kind === 'called') return 50;
      if (kind === 'serving') return 46;
      return 200 - i * 12; // dealt with: arrived early
    };
    arrivals.sort((a, b) => (block.day === today ? todayArrival(b) - todayArrival(a) : a.e.time - b.e.time + (rand() - 0.5) * 40));

    for (const { e, i } of arrivals) {
      positions.set(qk, positions.get(qk) + 1);
      const position = positions.get(qk);
      const ticketId = uuidFor('ticket', block.day, block.room.key, i);
      const regId = uuidFor('reg', block.day, block.room.key, i);
      const refKey = e.matter.ref.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const number = `${block.room.prefix}-${String(position).padStart(3, '0')}`;
      const code = hid('code', ticketId).slice(0, 6).toUpperCase();
      const channel = block.room.kind === 'video' ? 'web' : pick(['kiosk', 'kiosk', 'kiosk', 'web']);

      let status;
      let at;
      if (block.day === today) {
        const [kind, mins, flag] = e.plan.split(':');
        const ago = todayArrival({ e, i });
        const dealt = ['disposed', 'adjourned', 'continued'].includes(kind);
        status = dealt ? 'served' : kind === 'called' ? 'called' : kind === 'serving' ? 'in_service' : 'waiting';
        at = {
          joined: `DATE_SUB(NOW(), INTERVAL ${ago} MINUTE)`,
          called: dealt ? `DATE_SUB(NOW(), INTERVAL ${ago - 40 - i * 6} MINUTE)` : ['called', 'serving'].includes(kind) ? `DATE_SUB(NOW(), INTERVAL ${kind === 'called' ? 2 : 9} MINUTE)` : 'NULL',
          serving: dealt ? `DATE_SUB(NOW(), INTERVAL ${ago - 42 - i * 6} MINUTE)` : kind === 'serving' ? 'DATE_SUB(NOW(), INTERVAL 8 MINUTE)' : 'NULL',
          done: dealt ? `DATE_SUB(NOW(), INTERVAL ${ago - 55 - i * 6} MINUTE)` : 'NULL',
        };
        e.todayKind = kind;
        e.flag = flag || null;
        void mins;
      } else {
        status = 'served';
        const joined = Math.max(8 * 60 + 40, e.time - int(15, 50));
        const called = Math.min(15 * 60 + 30, joined + e.waitMin);
        const lit = (min) => `'${block.day} ${hm(min)}:${pad2(int(0, 59))}'`;
        at = { joined: lit(joined), called: lit(called), serving: lit(called + 1), done: lit(called + int(6, 35)) };
      }

      const owner = customerId && ((block.day === today && e.flag === 'customer')
        || (!customerPastDone && block.day < today && block.day >= addDays(today, -7) && block.room.key === 'c9' && e.outcome === 'adjourned'))
        ? customerId : null;
      if (owner && block.day < today) customerPastDone = true;

      await pool.query(
        `INSERT INTO queue_tickets (id, queue_id, user_id, channel, ticket_number, verification_code, position, status,
           estimated_wait_minutes, joined_at, called_at, started_serving_at, completed_at, served_by_staff_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${at.joined}, ${at.called}, ${at.serving}, ${at.done}, ?)`,
        [ticketId, queueId, owner, channel, number, code, position, status, 20, status === 'waiting' ? null : servedBy(block, ticketId)]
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
        ? (outcome === 'adjourned' ? (block.room.kind === 'criminal' ? 'witness_absent' : 'attorney_absent') : pick(outcome === 'continued' ? CONTINUE[family(block.room.kind)] : DISPOSE[family(block.room.kind)]))
        : e.reason;
      const nextDate = outcome && outcome !== 'disposed'
        ? (block.day === today ? nextWeekday(addDays(today, int(14, 35))) : e.nextDate)
        : null;

      if (block.day === today ? e.todayKind === 'stood' : e.stoodDown) {
        await pool.query(
          `INSERT INTO hearing_outcomes (id, business_id, ticket_id, registration_id, session_id, reference, reference_key, outcome, reason, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'stood_down', ?, ?, ${block.day === today ? 'DATE_SUB(NOW(), INTERVAL 25 MINUTE)' : at.called})`,
          [uuidFor('stood', ticketId), BIZ, ticketId, regId, sessionId, e.matter.ref, refKey, pick(['waiting_attorney', 'waiting_party', 'court_busy']), clerkFor(block.room)]
        );
        outcomes += 1;
      }
      if (outcome) {
        const nextSession = nextDate ? idOf(nextDate, block.room) || null : null;
        await pool.query(
          `INSERT INTO hearing_outcomes (id, business_id, ticket_id, registration_id, session_id, reference, reference_key, outcome, reason,
             next_date, next_session_id, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${at.done})`,
          [uuidFor('outcome', ticketId), BIZ, ticketId, regId, sessionId, e.matter.ref, refKey, outcome, reason,
            nextDate, nextSession, clerkFor(block.room)]
        );
        outcomes += 1;
      }
    }

    // Priority flags the clerk set this morning.
    if (block.day === today) {
      for (const e of block.entries) {
        const flag = e.plan?.split(':')[2];
        if (flag && ['aged_70_plus', 'minor', 'custody_plea'].includes(flag)) {
          await pool.query(
            'UPDATE session_cause_list SET priority_flags = ? WHERE session_id = ? AND reference_key = ?',
            [flag, sessionId, e.matter.ref.toUpperCase().replace(/[^A-Z0-9]/g, '')]
          );
        }
      }
    }
  }

  /* The registry connector collects each evening, so every day before today is
     already in the court's own system and only today's outcomes are waiting. */
  await pool.query(
    `UPDATE hearing_outcomes
        SET delivered_at = TIMESTAMP(DATE(recorded_at), '23:30:00'), delivery_ref = CONCAT('JEMS-', UPPER(LEFT(REPLACE(id, '-', ''), 8)))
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

  console.log(`Seeded ${schedule.length} sittings' worth of lists, ${tickets} check-ins and ${outcomes} recorded outcomes.`);
  console.log(`Today (${today}): ${ROOMS.map((r) => r.name).join(', ')} are sitting. Next week (from ${nextMonday}) is in draft.`);
  if (customerId) console.log(`${customerEmail} holds a waiting matter in Court No. 9 today and one adjourned last week.`);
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
