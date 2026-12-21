/**
 * The Supabase client every API test signs in through.
 *
 * The API reads a person from their token's claims on every request
 * (supabase.auth.getClaims) and asks Supabase for the whole user only when
 * two-factor needs their factors (getUser). A test says who a token is, once,
 * with userFor(token) → user or null, and both answer from it, so a test can
 * never stub one and forget the other.
 *
 *   stubSupabase(module)                                    every token is a user whose id is the token
 *   stubSupabase(module, { userFor: (t) => ACTORS[t] ? { id: t } : null })
 *   stubSupabase(module, { userFor, admin: { ... } })        with the service-role admin calls
 */
const Module = require('module');

function stubSupabase(parent, { userFor = (token) => ({ id: token }), admin } = {}) {
  const claimsOf = (user) => ({
    sub: user.id,
    email: user.email || null,
    aal: user.aal || 'aal1',
    user_metadata: user.user_metadata || {},
    app_metadata: user.app_metadata || {},
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const who = async (token) => {
    try { return (await userFor(token)) || null; } catch { return null; }
  };
  const client = {
    auth: {
      getClaims: async (token) => {
        const user = await who(token);
        return user ? { data: { claims: claimsOf(user) }, error: null } : { data: null, error: new Error('bad token') };
      },
      getUser: async (token) => {
        const user = await who(token);
        return user ? { data: { user }, error: null } : { data: { user: null }, error: new Error('bad token') };
      },
      ...(admin ? { admin } : {}),
    },
  };
  const resolved = Module._resolveFilename('@supabase/supabase-js', parent);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { createClient: () => client }, children: [], paths: [] };
  return client;
}

module.exports = { stubSupabase };
