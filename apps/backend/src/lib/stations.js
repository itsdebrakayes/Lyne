/**
 * stations.js — Lyne Station: a kiosk or lobby TV paired by a code (migration 064).
 *
 * A device shows a short code; a manager types it into Admin and says what the
 * device is (a location's kiosk, or one of its lobby screens). The device then
 * collects a token of its own, once, with a secret only it holds. No staff
 * password ever sits on a machine the public can touch, and unpairing in Admin
 * stops the device within STATION_CACHE_MS.
 *
 * A paired kiosk signs in as its location's kiosk (role kiosk_clerk, no staff
 * row: what it records is recorded with no staff id, like a check-in from a
 * phone). A paired screen can only ask what to show (GET /api/stations/me).
 */
const { createHash, randomBytes, randomInt } = require('crypto');
const pool = require('../db/pool');
const { SECTOR_JOIN, SECTOR_COLUMNS, withTerms } = require('../utils/sectorTerms');

/* No 0/O and no 1/I/L: a manager reads this off a screen across a room. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const PAIRING_MINUTES = 15;
const COLLECT_HOURS = 24;
const STATION_CACHE_MS = 30_000;
const TOUCH_MS = 60_000;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

function newCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}
/** As the device shows it, and as Admin shows it back: ABC-DEF. */
const showCode = (code) => `${code.slice(0, 3)}-${code.slice(3)}`;
/** What a manager typed, in the stored form, or null if it cannot be a code. */
function readCode(input) {
  const code = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

const cache = new Map();
const touched = new Map();

/** The paired device a Station token belongs to, or null. Cached briefly, misses too. */
async function stationByToken(token) {
  if (!TOKEN_SHAPE.test(String(token || ''))) return null;
  const key = sha256(token);
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.station;
  const [rows] = await pool.query(
    `SELECT st.id, st.kind, st.business_id, st.branch_id, st.display_id, st.name,
            b.name AS business_name, b.sector AS sector, ${SECTOR_COLUMNS}, br.name AS branch_name
       FROM stations st
       JOIN businesses b ON b.id = st.business_id
       ${SECTOR_JOIN}
       LEFT JOIN branches br ON br.id = st.branch_id
      WHERE st.token_hash = ? AND st.revoked_at IS NULL AND st.claimed_at IS NOT NULL
      LIMIT 1`,
    [key]
  );
  const station = rows[0] ? withTerms(rows[0]) : null;
  if (cache.size > 5000) cache.clear();
  cache.set(key, { station, until: Date.now() + STATION_CACHE_MS, id: station?.id });
  if (station) touch(station.id);
  return station;
}

/** Last seen, written at most once a minute per device. Never fails a request. */
function touch(id) {
  const last = touched.get(id) || 0;
  if (Date.now() - last < TOUCH_MS) return;
  touched.set(id, Date.now());
  pool.query('UPDATE stations SET last_seen_at = NOW() WHERE id = ?', [id]).catch(() => {});
}

/** Drop a device from this process's cache the moment it is unpaired here. */
function forgetStation(id) {
  for (const [key, entry] of cache) if (entry.id === id) cache.delete(key);
}

/** A paired kiosk as the staff identity the kiosk routes already serve. */
function kioskActor(station) {
  return {
    id: null,
    station_id: station.id,
    business_id: station.business_id,
    branch_id: station.branch_id,
    role_name: 'kiosk_clerk',
    role_label: 'Kiosk',
    full_name: station.name,
    is_active: 1,
    business_name: station.business_name,
    branch_name: station.branch_name,
    sector: station.sector,
    terms: station.terms,
  };
}

module.exports = {
  CODE_LENGTH, PAIRING_MINUTES, COLLECT_HOURS, STATION_CACHE_MS, TOKEN_SHAPE,
  sha256, newToken, newCode, showCode, readCode, stationByToken, forgetStation, kioskActor,
};
