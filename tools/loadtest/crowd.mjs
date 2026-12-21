/**
 * crowd.mjs — everyone in the court building, run in a container beside the
 * API (as Caddy is on the droplet), so the numbers are the API's and not the
 * Mac's port forwarding (measured: a trivial request's worst case was 1.3 s
 * through it and 115 ms beside the API). Started by court-morning.mjs, which
 * reads the @@ lines it prints; not meant to be run by hand.
 *
 *   phones   a court user watching their ticket (phone_polls). The default is
 *            the app in the stores in December 2026: /tickets/active every 5 s
 *            and every 8 s (ticket screen and tab bar), /tickets/:id every 5 s.
 *            The next release stops the ticket screen's 5 s one once it has the
 *            ticket: --phone-polls active:8,ticket:5
 *   clerks   one per courtroom: the sitting every 10 s, the week every 30 s,
 *            and calling then recording the next matter every call_every s
 *   managers the court floor every 15 s
 *   kiosks   services every 20 s and a check-in every checkin_every s
 *   screens  the lobby feed every 10 s
 * A share of the phones (shared_ip) leave through one address with the staff,
 * kiosks and screens, as everyone on a courthouse wifi does.
 */
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { loadSigner } from './lib/fakeSupabase.mjs';
import { ORG, connect, seedPeople, loadList, checkIn, jamaicaToday } from './lib/seed.mjs';

const opt = JSON.parse(process.env.CROWD || '{}');
const STEPS = opt.steps;
const MAX_PHONES = Math.max(...STEPS);
const ROOMS = opt.rooms;
const BASE = { host: 'api', port: 4000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (tag, value) => console.log(`@@${tag} ${JSON.stringify(value)}`);
const log = (msg) => console.log(`[crowd ${new Date().toISOString().slice(11, 19)}] ${msg}`);

const mint = loadSigner(fileURLToPath(new URL('./.run', import.meta.url)));
const tokens = new Map();
const tokenOf = (uid) => {
  if (!tokens.has(uid)) tokens.set(uid, mint(uid));
  return tokens.get(uid);
};

/* A keep-alive pool to the API, like the one Caddy holds. */
const agent = new http.Agent({ keepAlive: true, maxSockets: opt.sockets });
function request(method, urlPath, { uid, body, ip }) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { accept: 'application/json', 'x-forwarded-for': ip || '10.0.0.1' };
    if (payload) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(payload); }
    if (uid) headers.authorization = `Bearer ${tokenOf(uid)}`;
    const t0 = performance.now();
    const req = http.request({ ...BASE, agent, method, path: urlPath, headers, timeout: 15_000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body: parsed, ms: performance.now() - t0 });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => resolve({ status: err.message === 'timeout' ? 'timeout' : 'neterr', body: null, ms: performance.now() - t0 }));
    if (payload) req.write(payload);
    req.end();
  });
}
const api = (uid, method, urlPath, body) => request(method, urlPath, { uid, body });

let recording = false;
let book = new Map();
function note(group, r) {
  if (!recording) return;
  if (!book.has(group)) book.set(group, { ms: [], status: {} });
  const g = book.get(group);
  g.ms.push(r.ms);
  g.status[r.status] = (g.status[r.status] || 0) + 1;
}
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);
function summarise(seconds) {
  const groups = {};
  let total = 0; let ok = 0; let limited = 0; let failed = 0;
  for (const [group, g] of book) {
    const s = [...g.ms].sort((a, b) => a - b);
    const n = s.length;
    const okN = Object.entries(g.status).filter(([k]) => Number(k) < 400).reduce((a, [, v]) => a + v, 0);
    const lim = g.status[429] || 0;
    const bad = n - okN - lim;
    total += n; ok += okN; limited += lim; failed += bad;
    groups[group] = { n, rps: +(n / seconds).toFixed(1), ok: okN, limited: lim, failed: bad, status: g.status,
      p50: Math.round(pct(s, 50)), p95: Math.round(pct(s, 95)), p99: Math.round(pct(s, 99)), max: Math.round(s[n - 1] || 0) };
  }
  return { groups, total, rps: +(total / seconds).toFixed(1), ok, limited, failed };
}

const timers = new Set();
function every(seconds, fn) {
  const first = setTimeout(() => {
    fn();
    timers.add(setInterval(fn, seconds * 1000));
  }, Math.random() * seconds * 1000);
  timers.add(first);
}
function stopEveryone() {
  for (const t of timers) { clearTimeout(t); clearInterval(t); }
  timers.clear();
}
const WIFI = '203.0.113.10';
const phoneIp = (i) => (i % 100 < opt.shared_ip * 100 ? WIFI : `198.51.${100 + Math.floor(i / 250)}.${i % 250}`);

function startPhones(tickets, count) {
  for (const t of tickets.slice(0, count)) {
    const uid = `lt-user-${t.phone}`;
    const ip = phoneIp(t.phone);
    const poll = (group, p) => () => request('GET', p, { uid, ip }).then((r) => note(group, r));
    for (const [what, seconds] of opt.phone_polls) {
      if (what === 'active') every(seconds, poll('phone: active ticket', '/api/tickets/active'));
      if (what === 'ticket') every(seconds, poll('phone: ticket', `/api/tickets/${t.id}`));
    }
  }
}

function startStaff(ctx) {
  const { iso } = jamaicaToday();
  for (let i = 1; i <= ROOMS; i += 1) {
    const uid = `lt-clerk-${i}`;
    const sitting = ctx.sittings[(i - 1) % ctx.sittings.length];
    every(10, () => request('GET', `/api/hearings/sittings/${sitting}`, { uid, ip: WIFI }).then((r) => note('clerk: sitting', r)));
    every(30, () => request('GET', `/api/sessions?business_id=${ORG}&from=${iso}&to=${iso}`, { uid, ip: WIFI }).then((r) => note('clerk: week', r)));
    every(opt.call_every, async () => {
      const ticket = ctx.byRoom[i]?.shift();
      if (!ticket) return;
      const called = await request('PUT', `/api/tickets/${ticket}/status`, { uid, ip: WIFI, body: { new_status: 'called' } });
      note('clerk: call', called);
      if (called.status >= 300) return;
      note('clerk: record', await request('POST', `/api/hearings/tickets/${ticket}/outcome`, { uid, ip: WIFI, body: { outcome: 'disposed' } }));
    });
  }
  for (let i = 1; i <= opt.managers; i += 1) {
    every(15, () => request('GET', `/api/hearings/floor?business_id=${ORG}`, { uid: `lt-manager-${i}`, ip: WIFI }).then((r) => note('manager: floor', r)));
  }
  for (let i = 1; i <= opt.kiosks; i += 1) {
    const uid = `lt-kiosk-${i}`;
    every(20, () => request('GET', `/api/services?branch_id=${ctx.branchId}`, { uid, ip: WIFI }).then((r) => note('kiosk: services', r)));
    every(opt.checkin_every, () => {
      const m = ctx.walkUps.shift();
      if (!m) return;
      request('POST', '/api/sessions/check-in-by-reference', { uid, ip: WIFI, body: { reference: `LT-${String(m).padStart(5, '0')}`, surname: `Surname${m}` } })
        .then((r) => note('kiosk: check-in', r));
    });
  }
  for (const token of ctx.displays.slice(0, opt.screens)) {
    every(10, () => request('GET', `/api/display/${token}`, { ip: WIFI }).then((r) => note('screen: feed', r)));
  }
}

async function main() {
  for (let i = 0; i < 120; i += 1) {
    if ((await request('GET', '/health', {})).status === 200) break;
    await sleep(2000);
  }
  const db = await connect({ host: 'db', port: 3306, password: 'loadtest-root' });
  const walkUpCount = 400;
  log(`seeding: ${ROOMS} courtrooms, ${MAX_PHONES} court users with the app, ${walkUpCount} more for the kiosks`);
  const people = await seedPeople(db, { rooms: ROOMS, clerks: ROOMS, kiosks: opt.kiosks, phones: MAX_PHONES + walkUpCount, managers: opt.managers });
  const startsAt = new Date(Date.now() - 30 * 60_000).toLocaleTimeString('en-GB', { timeZone: 'America/Jamaica', hour: '2-digit', minute: '2-digit' });
  const sittings = await loadList(api, { rooms: ROOMS, matters: MAX_PHONES + walkUpCount, startsAt });
  log(`list loaded and published: ${sittings.length} sittings`);
  const t0 = Date.now();
  const { tickets, errors } = await checkIn(api, db, { phones: MAX_PHONES, kiosks: opt.kiosks });
  const seed = { checked_in: tickets.length, seconds: Math.round((Date.now() - t0) / 1000), errors };
  log(`checked in ${tickets.length} at the kiosks in ${seed.seconds} s${Object.keys(errors).length ? `; ${JSON.stringify(errors)}` : ''}`);
  say('seed', seed);
  if (!tickets.length) throw new Error('nobody could be checked in; the seed needs fixing before a run means anything');

  const byRoom = {};
  for (const t of tickets) (byRoom[((t.phone - 1) % ROOMS) + 1] ||= []).push(t.id);
  const ctx = { ...people, sittings, byRoom, walkUps: Array.from({ length: walkUpCount }, (_, k) => MAX_PHONES + k + 1) };

  for (const phones of STEPS) {
    book = new Map();
    startStaff(ctx);
    startPhones(tickets, phones);
    /* The runner slows both containers to production's speed 15 s into the first step. */
    const warmup = opt.warmup + (phones === STEPS[0] ? 20 : 0);
    log(`step: ${phones} phones; warming for ${warmup} s`);
    await sleep(warmup * 1000);
    say('record-start', { phones });
    recording = true;
    const seconds = opt.minutes * 60;
    await sleep(seconds * 1000);
    recording = false;
    stopEveryone();
    say('step', { phones, ...summarise(seconds) });
    await sleep(5000);
  }
  await db.end();
  agent.destroy();
}

main().then(() => process.exit(0), (err) => { console.error(`[crowd] ${err.stack || err.message}`); process.exit(1); });
