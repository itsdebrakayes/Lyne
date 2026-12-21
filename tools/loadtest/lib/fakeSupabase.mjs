/**
 * A stand-in for Supabase sign-in, so a load test never sends a request to the
 * real project. The runner signs tokens the way Supabase does (ES256, with a
 * key id the API fetches from /auth/v1/.well-known/jwks.json); this server,
 * run as the `auth` container beside the API, publishes the key and answers
 * /auth/v1/user after the delay a real call takes from the droplet (measured
 * at 80–250 ms, 21 Dec 2026), so code that asks Supabase on every request is
 * charged what production pays.
 */
import http from 'node:http';
import fs from 'node:fs';
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

/** The runner's half: a key pair and its public JWKS, written for the crowd and the stand-in. */
export function makeSigner(dir) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = randomUUID();
  const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig', key_ops: ['verify'], ext: true }] };
  fs.writeFileSync(`${dir}/jwks.json`, JSON.stringify(jwks));
  fs.writeFileSync(`${dir}/signer.json`, JSON.stringify({ kid, pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
}

/** The crowd's half: tokens signed the way Supabase signs them. */
export function loadSigner(dir) {
  const { kid, pem } = JSON.parse(fs.readFileSync(`${dir}/signer.json`, 'utf8'));
  const privateKey = createPrivateKey(pem);
  return function mint(sub, { aal = 'aal1', hours = 3 } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: 'http://auth:54321/auth/v1', sub, aud: 'authenticated', role: 'authenticated', iat: now, exp: now + hours * 3600,
      email: `${sub}@loadtest.invalid`, phone: '', aal, amr: [{ method: 'password', timestamp: now }], session_id: randomUUID(),
      app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, is_anonymous: false,
    };
    const body = `${b64({ alg: 'ES256', kid, typ: 'JWT' })}.${b64(payload)}`;
    return `${body}.${sign('sha256', Buffer.from(body), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  };
}

/** The container's half. */
function serve({ port, jwksFile, userDelayMs }) {
  let userCalls = 0;
  let jwksCalls = 0;
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/auth/v1/.well-known/jwks.json') {
      jwksCalls += 1;
      return json(res, 200, JSON.parse(fs.readFileSync(jwksFile, 'utf8')));
    }
    if (path === '/auth/v1/user') {
      userCalls += 1;
      let claims = null;
      try { claims = JSON.parse(Buffer.from(String(req.headers.authorization).split('.')[1], 'base64url').toString('utf8')); } catch { /* answered below */ }
      return setTimeout(() => (!claims?.sub || claims.exp * 1000 < Date.now()
        ? json(res, 401, { code: 401, msg: 'invalid JWT' })
        : json(res, 200, { id: claims.sub, aud: 'authenticated', role: 'authenticated', email: claims.email,
          app_metadata: claims.app_metadata, user_metadata: claims.user_metadata, factors: [] })), userDelayMs);
    }
    if (path === '/stats') return json(res, 200, { userCalls, jwksCalls });
    if (path === '/stats/reset') { userCalls = 0; jwksCalls = 0; return json(res, 200, {}); }
    return json(res, 404, {});
  }).listen(port, '0.0.0.0', () => console.log(`fake Supabase on :${port}, user check ${userDelayMs} ms`));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  serve({ port: Number(process.env.PORT || 54321), jwksFile: process.env.JWKS_FILE, userDelayMs: Number(process.env.USER_DELAY_MS || 110) });
}
