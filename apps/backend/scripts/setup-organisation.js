#!/usr/bin/env node
/**
 * setup-organisation.js — sets up a whole organisation from one file: its
 * locations, their lines and desks (a court's courtrooms), and its people.
 *
 *   bash deploy/setup-organisation.sh <file.json>            practise: checks everything, saves nothing
 *   bash deploy/setup-organisation.sh <file.json> --apply    saves it, all or nothing
 *   ... --apply --show-links                                 also prints each person's set-up link
 *   ... --apply --open                                       shows the organisation to the public
 *
 * docs/setup/organisation-example.json is the shape. A real organisation's file
 * holds names and email addresses: keep it out of the repository.
 *
 * Safe to run again. What is already there is left as it is and said so, so a
 * corrected file adds only what was missing. A new organisation stays out of the
 * public app until --open. On production this writes to the live database: ask the
 * owner first (CLAUDE.md).
 */
const fs = require('fs');
const { randomUUID } = require('crypto');
const { z } = require('zod');
const { LineError, addLine } = require('../src/utils/locationLines');
const { addressTaken, createInvite, emailInvite, describeInvite, inviteLink } = require('../src/utils/staffInvites');

const text = z.string().trim().min(1);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'write times as 08:30');
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const person = z.object({
  name: text, email: z.string().trim().toLowerCase().email(), role: z.enum(['executive', 'manager', 'supervisor', 'line_staff']),
  location: text.optional(), line: text.optional(),
}).strict();
const sheet = z.object({
  organisation: z.object({
    name: text.max(255), short_name: text.max(12).optional(), slug: z.string().regex(/^[a-z0-9-]{3,60}$/, 'use small letters, numbers and dashes'),
    sector: text, description: text.max(1000).optional(), website: z.string().url().optional(), phone: text.optional(),
  }).strict(),
  locations: z.array(z.object({
    name: text.max(255), address: text.max(500).optional(), parish: text.max(100).optional(), city: text.max(100).optional(), phone: text.max(50).optional(),
    latitude: z.number().optional(), longitude: z.number().optional(), opens: time, closes: time,
    days: z.array(z.string().trim().toLowerCase().pipe(z.enum(DAYS))).min(1).optional(),
    lines: z.array(z.object({ name: text.max(80), rooms: z.array(text.max(80)).min(1).optional(), desks: z.number().int().min(1).max(40).optional(), minutes: z.number().int().min(1).max(480).optional() }).strict()).min(1),
  }).strict()).min(1),
  people: z.array(person).default([]),
}).strict();

/** What is wrong with the file, in words, or []. Everything at once, not one a run. */
function check(raw) {
  const parsed = sheet.safeParse(raw);
  if (!parsed.success) return { problems: parsed.error.issues.map((i) => `${i.path.join(' → ') || 'the file'}: ${i.message}`) };
  const data = parsed.data;
  const problems = [];
  const twice = (list, what) => list.forEach((v, i) => { if (list.indexOf(v) !== i) problems.push(`${what} "${v}" is in the file twice`); });
  twice(data.locations.map((l) => l.name.toLowerCase()), 'location');
  twice(data.people.map((p) => p.email), 'email');
  for (const l of data.locations) if (l.closes <= l.opens) problems.push(`${l.name} closes before it opens`);
  for (const p of data.people) {
    const at = data.locations.find((l) => l.name === p.location);
    if (p.role === 'executive' ? p.location : !at) problems.push(p.role === 'executive' ? `${p.name} is an executive, who works across every location: leave location out` : `${p.name}: no location called "${p.location || ''}"`);
    if (p.line && p.role !== 'line_staff') problems.push(`${p.name}: only line_staff have a line`);
    else if (p.line && at && !at.lines.some((x) => x.name === p.line)) problems.push(`${p.name}: ${at.name} has no line called "${p.line}"`);
  }
  if (!data.people.some((p) => p.role === 'executive')) problems.push('nobody is an executive, so nobody could run the organisation');
  return { data, problems };
}

/** Does the work on `conn`, inside the caller's transaction. Returns what it did and the invites made. */
async function build(conn, data) {
  const log = [];
  const org = data.organisation;
  const [[sector]] = await conn.query('SELECT sector FROM sector_profiles WHERE sector = ?', [org.sector]);
  if (!sector) {
    const [known] = await conn.query('SELECT sector FROM sector_profiles ORDER BY sector');
    throw new Error(`There is no sector called "${org.sector}". Use one of: ${known.map((k) => k.sector).join(', ')}.`);
  }
  let [[business]] = await conn.query('SELECT id, name, sector FROM businesses WHERE slug = ? FOR UPDATE', [org.slug]);
  if (business) {
    if (business.name !== org.name || business.sector !== org.sector) throw new Error(`The short web name "${org.slug}" already belongs to ${business.name} (${business.sector}). Choose another.`);
    log.push(`= ${org.name} (already there)`);
  } else {
    business = { id: randomUUID() };
    await conn.query(
      `INSERT INTO businesses (id, name, short_name, slug, sector, description, website_url, phone, subscription_tier_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'tier-exec-001', FALSE)`,
      [business.id, org.name, org.short_name || null, org.slug, org.sector, org.description || null, org.website || null, org.phone || null]);
    log.push(`+ ${org.name}, ${org.sector}`);
  }

  const places = new Map();
  for (const [i, l] of data.locations.entries()) {
    const [[there]] = await conn.query('SELECT id FROM branches WHERE business_id = ? AND name = ?', [business.id, l.name]);
    const id = there?.id || randomUUID();
    places.set(l.name, id);
    if (!there) {
      await conn.query(
        `INSERT INTO branches (id, business_id, name, address, city, parish, phone, latitude, longitude, opening_time, closing_time, open_days, is_main_branch)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, business.id, l.name, l.address || null, l.city || null, l.parish || null, l.phone || null, l.latitude ?? null, l.longitude ?? null, l.opens, l.closes,
          (l.days || ['monday', 'tuesday', 'wednesday', 'thursday', 'friday']).map((d) => DAYS.indexOf(d)).sort().join(','), i === 0]);
    }
    log.push(`${there ? '=' : '+'} ${l.name}${there ? ' (already there)' : `, ${l.opens} to ${l.closes}`}`);
    for (const line of l.lines) {
      try {
        await addLine(conn, { branchId: id, name: line.name, rooms: line.rooms || null, desks: line.desks || 1, minutes: line.minutes || 15 });
        log.push(`  + ${line.name}${line.rooms ? `: ${line.rooms.join(', ')}` : line.desks > 1 ? `, ${line.desks} desks` : ''}`);
      } catch (err) {
        if (!(err instanceof LineError) || err.status !== 409) throw err;
        log.push(`  = ${line.name} (${err.message})`);
      }
    }
  }

  const invites = [];
  for (const p of data.people) {
    const taken = await addressTaken(conn, p.email, business.id);
    if (taken) { log.push(`= ${p.name} (${taken})`); continue; }
    const branchId = p.location ? places.get(p.location) : null;
    const [[line]] = p.line ? await conn.query(
      'SELECT s.id FROM services s JOIN counters c ON c.service_id = s.id WHERE c.branch_id = ? AND s.name = ? LIMIT 1', [branchId, p.line]) : [[]];
    const invite = await createInvite(conn, { businessId: business.id, branchId, email: p.email, fullName: p.name, role: p.role, serviceId: line?.id || null, approved: true, approvedBy: 'DKS Technologies (set-up)' });
    invites.push({ ...invite, name: p.name });
    log.push(`+ ${p.name}, ${p.role}${p.location ? ` at ${p.location}` : ''}${p.line ? `, ${p.line}` : ''}`);
  }
  return { businessId: business.id, log, invites };
}

async function setUp(pool, data, { apply = false, open = false } = {}) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const made = await build(conn, data);
    if (open) await conn.query('UPDATE businesses SET is_active = TRUE WHERE id = ?', [made.businessId]);
    if (apply) await conn.commit(); else await conn.rollback();
    return made;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

async function main(argv) {
  const file = argv.find((a) => !a.startsWith('--'));
  if (!file) throw new Error('Name the file: setup-organisation.js <file.json> [--apply] [--show-links] [--open]');
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8')); } catch (err) { throw new Error(`The file could not be read: ${err.message}`, { cause: err }); }
  const { data, problems } = check(raw);
  if (problems.length) throw new Error(`Nothing was saved. Fix these first:\n${problems.map((p) => `  - ${p}`).join('\n')}`);

  const pool = require('../src/db/pool');
  try {
    const apply = argv.includes('--apply');
    const { log, invites } = await setUp(pool, data, { apply, open: argv.includes('--open') });
    console.log(log.join('\n'));
    if (!apply) { console.log('\nPractice run: nothing was saved. Add --apply to save it.'); return; }
    let sent = 0;
    for (const invite of invites) {
      if (await emailInvite(pool, invite.id)) sent += 1;
      if (argv.includes('--show-links')) console.log(`\n${invite.name}\n  ${inviteLink((await describeInvite(pool, { id: invite.id })).code) || 'FRONTEND_URL is not set, so there is no link'}`);
    }
    console.log(`\nSaved. ${invites.length} invited, ${sent} emailed.${argv.includes('--open') ? ' The public can see it.' : ' The public cannot see it until you run this with --open.'}`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch((err) => { console.error(err.message); process.exitCode = 1; });

module.exports = { check, setUp };
