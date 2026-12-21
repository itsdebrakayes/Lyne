/**
 * auth.js — who is calling, proven, and what they may do.
 *
 * Every protected route sends a credential in the Authorization header:
 *   Bearer <Supabase token>   a person. The token's signature is checked here,
 *                             against the project's published keys (cached by the
 *                             Supabase client), not by a call to Supabase: that
 *                             call cost 80–250 ms on every request and failed
 *                             whenever Supabase did. Staff still get the full
 *                             Supabase user when two-factor needs it (factors).
 *   Station <token>           a paired kiosk or lobby TV (lib/stations.js).
 * The matching MySQL record is attached as req.dbUser / req.dbStaff.
 */

const { createClient } = require('@supabase/supabase-js');
const pool = require('../db/pool');
const { sessionLimiter } = require('./sessionLimiter');
const { mfaState, openBeforeCode, refusal } = require('../lib/mfa');
const { stationByToken, kioskActor } = require('../lib/stations');

// JWT verification must use a publishable/anon key. Service-role keys are
// intentionally not accepted here because this middleware runs on every
// authenticated request, not narrow administrative jobs.
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY
  || process.env.SUPABASE_ANON_KEY
  || '';
const supabaseUrl = process.env.SUPABASE_URL || '';
const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

/* The Supabase user as the token itself states it. Everything a route reads
   from req.supabaseUser is in the token (id, email, metadata), except the
   two-factor factors, which withFactors() fetches when they matter. */
const userFromClaims = (c) => ({
  id: c.sub,
  email: c.email || null,
  phone: c.phone || null,
  user_metadata: c.user_metadata || {},
  app_metadata: c.app_metadata || {},
  aal: c.aal || 'aal1',
  is_anonymous: Boolean(c.is_anonymous),
});

const CALLER = Symbol('caller');

/**
 * Who is calling, proven, memoised on the request so the general limiter can
 * count by it (per person, not per address) and requireAuth reuses it.
 *   { kind: 'person', id, claims, token }  a Supabase token that verifies
 *   { kind: 'station', id, station }       a paired device
 *   { kind: 'invalid', reason }            a credential that proves nothing
 *   null                                   nobody signed in
 */
function identify(req) {
  if (!req[CALLER]) req[CALLER] = resolveCaller(String(req.headers.authorization || ''));
  return req[CALLER];
}

async function resolveCaller(header) {
  if (header.startsWith('Station ')) {
    const station = await stationByToken(header.slice(8).trim());
    return station ? { kind: 'station', id: station.id, station } : { kind: 'invalid', reason: 'station' };
  }
  if (!header.startsWith('Bearer ')) return null;
  if (!supabase) return { kind: 'invalid', reason: 'unconfigured' };
  const token = header.slice(7).trim();
  try {
    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims?.sub) return { kind: 'invalid', reason: 'token' };
    return { kind: 'person', id: data.claims.sub, claims: data.claims, token };
  } catch {
    return { kind: 'invalid', reason: 'token' };
  }
}

/** Never throws: a limiter key, and nothing more, is decided from this. */
async function callerKey(req) {
  try {
    const caller = await identify(req);
    if (caller?.kind === 'person' || caller?.kind === 'station') return `${caller.kind}:${caller.id}`;
  } catch { /* counted by address */ }
  return null;
}

async function lookupActorBySupabaseUid(supabaseUid, db = pool) {
  const [staffRows] = await db.query(
    'SELECT s.*, r.name AS role_name FROM staff s JOIN roles r ON s.role_id = r.id WHERE s.supabase_uid = ? AND s.is_active = TRUE LIMIT 1',
    [supabaseUid]
  );
  if (staffRows.length > 0) {
    const staff = staffRows[0];
    /* A supervisor runs one section of the branch (migration 043). Read only
       when the row names one, so a database without 043 never touches the new
       tables and nobody without a section pays for the lookup. */
    if (staff.role_name === 'supervisor' && staff.section_id) {
      const [svc] = await db.query(
        `SELECT bs.name, bss.service_id
           FROM branch_sections bs
           LEFT JOIN branch_section_services bss ON bss.section_id = bs.id
          WHERE bs.id = ?`,
        [staff.section_id]
      );
      staff.section_name = svc[0]?.name || null;
      staff.section_service_ids = svc.map((r) => r.service_id).filter(Boolean);
    }
    return { dbStaff: staff };
  }

  const [userRows] = await db.query(
    'SELECT * FROM users WHERE supabase_uid = ? LIMIT 1',
    [supabaseUid]
  );
  if (userRows.length > 0) {
    return { dbUser: userRows[0] };
  }

  return {};
}

/* Two-factor needs the person's enrolled factors only to say which prompt to
   show (a code, or set-up) and on the two-factor screens. Those few requests
   fetch the full Supabase user; every other staff request does without. */
const NEEDS_FACTORS = /^\/api\/auth\/(me|mfa)(\/|$)/;

async function requireAuth(req, res, next) {
  let caller;
  try {
    caller = await identify(req);
  } catch (err) {
    console.error('[Auth] identify:', err.message);
    return res.status(503).json({ error: 'Could not check your account. Try again in a moment.' });
  }
  if (!caller) return res.status(401).json({ error: 'Missing or invalid Authorization header.' });
  if (caller.kind === 'invalid') {
    if (caller.reason === 'unconfigured') return res.status(503).json({ error: 'Authentication service is not configured.' });
    if (caller.reason === 'station') {
      return res.status(401).json({ error: 'This device is no longer paired. A manager can pair it again.', code: 'station_unpaired' });
    }
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }

  if (caller.kind === 'station') {
    if (caller.station.kind !== 'kiosk') return res.status(403).json({ error: 'A lobby screen only shows the calls.' });
    req.station = caller.station;
    req.dbStaff = kioskActor(caller.station);
    return next();
  }

  const user = userFromClaims(caller.claims);
  req.supabaseUser = user;

  try {
    Object.assign(req, await lookupActorBySupabaseUid(user.id));
    /* Two-factor (lib/mfa.js, migration 053). Enforced here, on every request,
       so a stolen password cannot reach a single staff route: the app's code
       prompt is a convenience on top of this, not the protection. */
    if (req.dbStaff) {
      req.mfa = await mfaState(req.dbStaff, user, caller.token);
      if (!req.mfa.satisfied || NEEDS_FACTORS.test(String(req.originalUrl || '').split('?')[0])) {
        const { data, error } = await supabase.auth.getUser(caller.token);
        if (error || !data?.user) return res.status(401).json({ error: 'Invalid or expired token.' });
        req.supabaseUser = { ...user, ...data.user };
        req.mfa = await mfaState(req.dbStaff, req.supabaseUser, caller.token);
      }
      if (!req.mfa.satisfied && !openBeforeCode(req)) {
        const { status, body } = refusal(req.mfa);
        return res.status(status).json(body);
      }
    }
  } catch (err) {
    console.error('[Auth] lookup:', err.message);
    return res.status(503).json({ error: 'Could not check your account. Try again in a moment.' });
  }

  return sessionLimiter(req, res, next);
}

/**
 * optionalAuth — identify the caller if they happen to be signed in, and let
 * them through regardless if they are not.
 *
 * The session portal needs exactly this. A motorist with a court deadline must
 * be able to register from a browser with no account at all (see rule 2 in
 * routes/sessions.js), but a mobile user who IS signed in should have that
 * registration attached to their account so it appears under "my registrations"
 * rather than becoming an orphan guest row on their own phone.
 *
 * Every failure mode here is a pass-through, deliberately: no header, a bad
 * token, an expired token, Supabase being unreachable. This middleware must
 * never be the reason an anonymous person cannot register — it only ever ADDS
 * identity, and no route behind it may grant anything on the strength of it
 * that an anonymous caller could not also have.
 */
async function optionalAuth(req, _res, next) {
  try {
    const caller = await identify(req);
    if (caller?.kind !== 'person') return next();
    const user = userFromClaims(caller.claims);
    const actor = await lookupActorBySupabaseUid(user.id);
    /* A staff session still waiting for its two-factor code is not a staff
       identity yet: attach nothing rather than a half-proven one. */
    if (actor.dbStaff && !(await mfaState(actor.dbStaff, user, caller.token)).satisfied) return next();
    req.supabaseUser = user;
    Object.assign(req, actor);
  } catch {
    /* Identification is a bonus here, never a gate. */
  }
  return next();
}

/**
 * requireRole — restrict to specific staff roles.
 * Usage: router.get('/path', requireAuth, requireRole('manager', 'executive'), handler)
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.dbStaff) {
      return res.status(403).json({ error: 'Staff account required.' });
    }
    if (!roles.includes(req.dbStaff.role_name)) {
      return res.status(403).json({ error: `Requires one of: ${roles.join(', ')}.` });
    }
    next();
  };
}

module.exports = { requireAuth, optionalAuth, requireRole, lookupActorBySupabaseUid, identify, callerKey };
