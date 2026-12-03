/**
 * listFeedEnvelope.js — how a court's list travels from its registry computer
 * to this server (migration 056).
 *
 * The connector (apps/backend/connector/lyne-list-connector.js) and the API
 * both use this file, so the two ends cannot drift apart. It needs nothing but
 * Node itself, because the connector runs on the court's own computer.
 *
 * THE KEY. Made once in the admin app and shown once, as a connection token:
 *
 *     lyne1.<key id>.<32 random bytes, base64url>
 *
 * The registry pastes it into the connector's settings. From the random part,
 * HKDF derives the AES-256 key, salted with the key id.
 *
 * THE ENVELOPE. AES-256-GCM over the whole file, with the key id and the send
 * time bound in as additional data. GCM's tag proves three things at once: the
 * sender holds the key, nothing was changed on the way, and the time was not
 * edited, so an old envelope cannot be passed off as new. TLS protects the
 * connection as well; this protects the file itself, end to end.
 *
 * THE PURPOSE. The same key also carries the court record back (routes/
 * courtRecord.js): the connector asks for outcomes, the server answers with
 * them, the connector says which ones the court's system took. Each of those
 * is sealed for its own purpose, bound into the additional data, so an
 * envelope made for one can never be opened as another. A list keeps the
 * original binding, so connectors already installed carry on working.
 */
const crypto = require('node:crypto');

const TOKEN_PREFIX = 'lyne1';
const VERSION = 1;
/** How far the sender's clock may be from ours. Registry computers drift. */
const MAX_SKEW_SECONDS = 15 * 60;

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }

/** A new connection token for a key id. The secret part is returned separately so it can be sealed. */
function createToken(keyId) {
  const secret = b64url(crypto.randomBytes(32));
  return { token: `${TOKEN_PREFIX}.${keyId}.${secret}`, secret };
}

/** Split a token into its key id and secret, or null when it is not one of ours. */
function parseToken(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX || !parts[1] || !parts[2]) return null;
  const secret = Buffer.from(parts[2], 'base64url');
  if (secret.length !== 32) return null;
  return { keyId: parts[1], secret: parts[2] };
}

function deriveKey(secret, keyId) {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'base64url'), Buffer.from(String(keyId)), 'lyne-list-feed v1', 32));
}

const PURPOSES = Object.freeze(['list', 'collect', 'records', 'received']);

function aad(keyId, ts, purpose) {
  if (!PURPOSES.includes(purpose)) throw new Error(`unknown envelope purpose: ${purpose}`);
  const base = `lyne-list-feed|${VERSION}|${keyId}|${ts}`;
  return Buffer.from(purpose === 'list' ? base : `${base}|${purpose}`);
}

/** Seal `payload` with a key id and its secret. The server uses this to answer. */
function sealForKey(keyId, secret, payload, purpose = 'list', now = Date.now()) {
  const ts = Math.floor(now / 1000);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret, keyId), iv);
  cipher.setAAD(aad(keyId, ts, purpose));
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return {
    v: VERSION,
    key_id: keyId,
    ts,
    iv: iv.toString('base64'),
    data: data.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/**
 * Seal a file for sending. `payload` is { file_name, exported_at, content }.
 * `now` is for tests.
 */
function sealEnvelope(token, payload, now = Date.now(), purpose = 'list') {
  const parsed = parseToken(token);
  if (!parsed) throw new Error('That is not a Lyne connection token. It starts with lyne1.');
  return sealForKey(parsed.keyId, parsed.secret, payload, purpose, now);
}

/** Is the envelope's time close enough to ours? */
function freshEnough(ts, now = Date.now()) {
  const n = Number(ts);
  return Number.isFinite(n) && Math.abs(Math.floor(now / 1000) - n) <= MAX_SKEW_SECONDS;
}

/**
 * Open an envelope with the secret held for its key id. Throws on any failure;
 * the caller answers every failure the same way, so nobody outside learns which
 * part was wrong.
 */
function openEnvelope(envelope, secret, purpose = 'list') {
  if (!envelope || envelope.v !== VERSION) throw new Error('unsupported envelope');
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret, envelope.key_id), Buffer.from(String(envelope.iv), 'base64'));
  decipher.setAAD(aad(envelope.key_id, envelope.ts, purpose));
  decipher.setAuthTag(Buffer.from(String(envelope.tag), 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(String(envelope.data), 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

module.exports = {
  createToken, parseToken, sealEnvelope, sealForKey, openEnvelope, freshEnough, MAX_SKEW_SECONDS, VERSION,
};
