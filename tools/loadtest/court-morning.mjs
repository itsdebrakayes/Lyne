#!/usr/bin/env node
/**
 * court-morning.mjs — replays a court morning against a copy of Lyne held to
 * production's size, and reports where it stops keeping up. What it found and
 * how production is sized from it: docs/HOSTING.md, "Court traffic".
 *
 *   node tools/loadtest/court-morning.mjs                         this checkout, shipped limits
 *   node tools/loadtest/court-morning.mjs --api-from HEAD          the API as committed
 *   node tools/loadtest/court-morning.mjs --rate-limit 1000000000 --steps 300,800,1500
 *   node tools/loadtest/court-morning.mjs --workers 4 --api-cpus 4 --db-cpus 2
 *   node tools/loadtest/court-morning.mjs --cpu-speed 1            this machine's own CPU speed
 *   node tools/loadtest/court-morning.mjs --phone-polls active:8,ticket:5      the phone app after its next release
 *
 * This process builds the stack (docker-compose.yml), writes the sign-in keys,
 * starts the crowd (crowd.mjs) in a container beside the API, samples the API's
 * and the database's CPU while each step records, and prints and saves the
 * result. Once everyone is checked in, both are held to production's CPU count
 * and speed (lib/cpuSpeed.js). Local only: everything runs in its own Docker project and is removed
 * at the end (unless --keep).
 */
import { parseArgs } from 'node:util';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeSigner } from './lib/fakeSupabase.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..');
const { values: opt } = parseArgs({
  options: {
    steps: { type: 'string', default: '150,400,800' },
    minutes: { type: 'string', default: '2' },
    warmup: { type: 'string', default: '20' },
    rooms: { type: 'string', default: '16' },
    managers: { type: 'string', default: '3' },
    kiosks: { type: 'string', default: '4' },
    screens: { type: 'string', default: '6' },
    'shared-ip': { type: 'string', default: '0.4' },
    'call-every': { type: 'string', default: '45' },
    'checkin-every': { type: 'string', default: '15' },
    'supabase-ms': { type: 'string', default: '110' },
    'phone-polls': { type: 'string', default: 'active:5,active:8,ticket:5' },
    workers: { type: 'string', default: '1' },
    'db-pool': { type: 'string', default: '' },
    'api-cpus': { type: 'string', default: '2' },
    'db-cpus': { type: 'string', default: '1' },
    'cpu-speed': { type: 'string', default: '' },
    'rate-limit': { type: 'string', default: '' },
    sockets: { type: 'string', default: '256' },
    'api-from': { type: 'string', default: '' },
    label: { type: 'string', default: '' },
    keep: { type: 'boolean', default: false },
  },
});

const RUN = path.join(here, '.run');
const RESULTS = path.join(here, 'results');
const COMPOSE = ['compose', '-p', 'lyne-loadtest', '-f', path.join(here, 'docker-compose.yml')];
const fieldKey = randomBytes(32).toString('base64');
const env = {
  ...process.env,
  FIELD_ENCRYPTION_KEY: fieldKey,
  LT_API_CPUS: opt['api-cpus'],
  LT_DB_CPUS: opt['db-cpus'],
  LT_SUPABASE_MS: opt['supabase-ms'],
  WEB_CONCURRENCY: opt.workers,
  DB_POOL_SIZE: opt['db-pool'],
  RATE_LIMIT_MAX: opt['rate-limit'],
};
/* What lib/cpuSpeed.js takes on the production droplet (DO-Regular), 21 Dec 2026.
   The managed database is assumed to be the same class of CPU. */
const DROPLET_MS = 1045;
const caps = { api: Number(opt['api-cpus']), db: Number(opt['db-cpus']), speed: 1 };
const log = (...a) => console.log(`[loadtest ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (args, extra = {}) => String(execFileSync('docker', args, { env, stdio: ['ignore', 'pipe', 'pipe'], ...extra }) ?? '');
const down = () => { try { docker([...COMPOSE, 'down', '-v'], { stdio: 'ignore' }); } catch { /* already gone */ } };

/** The API as it was at a commit, so before and after are built the same way. */
function apiFrom(ref) {
  const dir = path.join(RUN, `api-${ref.replace(/[^\w.-]/g, '_')}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['archive', ref, 'apps/backend'], { cwd: ROOT, maxBuffer: 256 << 20 }) });
  return path.join(dir, 'apps', 'backend');
}

/** One of this machine's CPUs against one of production's, timed in a container of its own before the stack starts. */
function measureSpeed() {
  const ms = Number(docker(['run', '--rm', '-i', 'node:20-alpine', 'node', '-'], {
    input: fs.readFileSync(path.join(here, 'lib', 'cpuSpeed.js')), stdio: ['pipe', 'pipe', 'pipe'],
  }));
  return Math.min(1, ms / DROPLET_MS);
}

/** Hold both containers to production's CPUs, count and speed. Done after the seeding, which would take an hour at that speed. */
function holdToProduction() {
  /* One Node process uses one CPU, however many the droplet has. */
  caps.api = Math.min(Number(opt['api-cpus']), Number(opt.workers)) * caps.speed;
  caps.db = Number(opt['db-cpus']) * caps.speed;
  docker(['update', '--cpus', caps.api.toFixed(3), 'lyne-loadtest-api-1']);
  docker(['update', '--cpus', caps.db.toFixed(3), 'lyne-loadtest-db-1']);
  log(`one CPU here = ${(1 / caps.speed).toFixed(1)} of production's; held to ${caps.api.toFixed(2)} (API) and ${caps.db.toFixed(2)} (database) of this machine's`);
}

function sampler() {
  const samples = [];
  let on = true;
  (async () => {
    while (on) {
      try {
        const at = {};
        for (const l of docker(['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}', 'lyne-loadtest-api-1', 'lyne-loadtest-db-1']).trim().split('\n')) {
          const [name, cpu, mem] = l.split('|');
          at[name.includes('api') ? 'api' : 'db'] = { cpu: parseFloat(cpu), mem: mem.split('/')[0].trim() };
        }
        if (on) samples.push(at);
      } catch { /* a missed sample is not a failed run */ }
      await sleep(2500);
    }
  })();
  return () => {
    on = false;
    const agg = (k) => {
      const v = samples.map((s) => s[k]?.cpu).filter(Number.isFinite);
      return { cpuAvg: v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null, cpuPeak: v.length ? Math.round(Math.max(...v)) : null, mem: samples.at(-1)?.[k]?.mem || null };
    };
    return { api: agg('api'), db: agg('db'), samples: samples.length };
  };
}

function printStep(s, load) {
  console.log(`\n  ${s.phones} phones · ${s.rps} req/s · ok ${s.ok} · rate-limited ${s.limited} · failed ${s.failed}`);
  const share = (cpu, cap) => `${Math.round(cpu / cap)}%`;
  if (load) console.log(`  CPU, of what each is allowed: API avg ${share(load.api.cpuAvg, caps.api)} peak ${share(load.api.cpuPeak, caps.api)}, mem ${load.api.mem} · database avg ${share(load.db.cpuAvg, caps.db)} peak ${share(load.db.cpuPeak, caps.db)}`);
  console.log('  ' + ['group'.padEnd(22), 'req/s', '  p50', '  p95', '  p99', '   max', ' 429', 'fail'].join(' '));
  for (const [g, v] of Object.entries(s.groups).sort(([a], [b]) => a.localeCompare(b))) {
    console.log('  ' + [g.padEnd(22), String(v.rps).padStart(5), String(v.p50).padStart(5), String(v.p95).padStart(5), String(v.p99).padStart(5), String(v.max).padStart(6), String(v.limited).padStart(4), String(v.failed).padStart(4)].join(' '));
    const odd = Object.entries(v.status).filter(([k]) => !(Number(k) < 400) && k !== '429');
    if (odd.length) console.log(`  ${''.padEnd(22)} ${odd.map(([k, n]) => `${k}×${n}`).join(' ')}`);
  }
}

async function main() {
  fs.mkdirSync(RUN, { recursive: true });
  makeSigner(RUN);
  down();
  caps.speed = Number(opt['cpu-speed']) || measureSpeed();
  if (opt['api-from']) { env.LT_API_CONTEXT = apiFrom(opt['api-from']); log(`API built from ${opt['api-from']}`); }
  log(`building the stack: database from schema + migrations, API image, ${opt.workers} worker(s); Supabase user check ${opt['supabase-ms']} ms`);
  docker([...COMPOSE, 'up', '-d', '--build', '--wait'], { stdio: ['ignore', 'inherit', 'inherit'] });

  const crowd = {
    steps: opt.steps.split(',').map(Number).filter(Boolean), minutes: Number(opt.minutes), warmup: Number(opt.warmup),
    rooms: Number(opt.rooms), managers: Number(opt.managers), kiosks: Number(opt.kiosks), screens: Number(opt.screens),
    shared_ip: Number(opt['shared-ip']), call_every: Number(opt['call-every']), checkin_every: Number(opt['checkin-every']), sockets: Number(opt.sockets),
    phone_polls: opt['phone-polls'].split(',').filter(Boolean).map((p) => { const [what, s] = p.split(':'); return [what, Number(s)]; }),
  };
  const child = spawn('docker', ['run', '--rm', '--name', 'lyne-loadtest-crowd', '--network', 'lyne-loadtest_default',
    '-e', `CROWD=${JSON.stringify(crowd)}`, '-e', `FIELD_ENCRYPTION_KEY=${fieldKey}`,
    '-v', `${ROOT}:/repo:ro`, 'node:20-alpine', 'node', '/repo/tools/loadtest/crowd.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((r) => child.on('exit', r));

  const results = [];
  let seed = null;
  let stopSampling = null;
  for await (const line of readline.createInterface({ input: child.stdout })) {
    const m = line.match(/^@@(\S+) (.*)$/);
    if (!m) { console.log(line); continue; }
    const value = JSON.parse(m[2]);
    if (m[1] === 'seed') {
      seed = value;
      /* The first step's extra warm-up (crowd.mjs) runs at full speed, so the code is compiled before the brake goes on. */
      setTimeout(holdToProduction, 15_000);
    }
    if (m[1] === 'record-start') stopSampling = sampler();
    if (m[1] === 'step') {
      const load = stopSampling ? stopSampling() : null;
      stopSampling = null;
      results.push({ ...value, load });
      printStep(value, load);
    }
  }
  const code = await exited;
  if (code !== 0) throw new Error(`the crowd stopped with code ${code}`);

  let supabase = {};
  try { supabase = JSON.parse(execFileSync('curl', ['-s', 'http://127.0.0.1:54999/stats']).toString()); } catch { /* not essential */ }
  fs.mkdirSync(RESULTS, { recursive: true });
  const file = path.join(RESULTS, `${new Date().toISOString().replace(/[:.]/g, '-')}${opt.label ? `-${opt.label}` : ''}.json`);
  fs.writeFileSync(file, JSON.stringify({ options: opt, caps, seed, supabase, results }, null, 2));
  log(`results: ${path.relative(process.cwd(), file)}; Supabase user checks in the whole run: ${supabase.userCalls ?? 'unknown'}`);
  if (!opt.keep) down();
}

const stop = () => {
  try { execFileSync('docker', ['rm', '-f', 'lyne-loadtest-crowd'], { stdio: 'ignore' }); } catch { /* not running */ }
  if (!opt.keep) down();
  process.exit(130);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

main().catch((err) => {
  console.error(`[loadtest] ${err.message}`);
  if (!opt.keep) down();
  process.exit(1);
});
