/**
 * connectorDoor.js — how a call from a court's connector is let in.
 *
 * There is no sign-in. The envelope is the credential (lib/listFeedEnvelope.js):
 * it opens only with the secret held for its key id, only for the purpose it
 * was sealed for, and only when its time is recent. Every refusal reads the
 * same, so nobody outside learns which part was wrong.
 */
const pool = require('../db/pool');
const { openEnvelope, freshEnough } = require('./listFeedEnvelope');

const REFUSED = 'This could not be accepted. Check the connection token in the connector settings, or ask the court administrator for a new one.';
const CLOCK = 'The sending computer’s clock is more than 15 minutes out. Correct its date and time, then send again.';

/**
 * Returns { key, payload } for an authentic envelope, or { status, error }.
 * `key` is { id, business_id, secret_sealed, publish_on_import }.
 */
async function openFromConnector(envelope, purpose) {
  if (!envelope || typeof envelope !== 'object' || typeof envelope.key_id !== 'string') {
    return { status: 401, error: REFUSED };
  }

  let key;
  try {
    const [rows] = await pool.query(
      'SELECT id, business_id, secret_sealed, publish_on_import, revoked_at FROM list_feed_keys WHERE id = ? LIMIT 1',
      [envelope.key_id.slice(0, 36)]
    );
    key = rows[0];
  } catch (err) {
    console.error('connector key lookup:', err);
    return { status: 500, error: 'This could not be received. Try again shortly.' };
  }
  if (!key || key.revoked_at) return { status: 401, error: REFUSED };

  let payload;
  try {
    payload = openEnvelope(envelope, key.secret_sealed, purpose);
  } catch {
    return { status: 401, error: REFUSED };
  }
  // Only now: the time is authentic, so a clock complaint cannot be provoked by a stranger.
  if (!freshEnough(envelope.ts)) return { status: 401, error: CLOCK };

  try {
    await pool.query('UPDATE list_feed_keys SET last_used_at = NOW() WHERE id = ?', [key.id]);
  } catch (err) {
    console.error('connector key touch:', err);
  }
  return { key, payload };
}

module.exports = { openFromConnector, REFUSED };
