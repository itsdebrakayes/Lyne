/**
 * supabaseLogins.js — the project's Supabase sign-ins, for the demo scripts.
 *
 * The API matches a staff row or an app user to a sign-in by its Supabase id
 * only, never by email, so every script that hands logins to people needs the
 * email → id map. Reads SUPABASE_URL and the service key from the environment.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

/** A service-role client, or null when the environment has no Supabase keys. */
function adminClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Every sign-in, as lower-case email → Supabase user id. */
async function loginIds(supabase) {
  const ids = new Map();
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    for (const u of data.users) ids.set(String(u.email || '').toLowerCase(), u.id);
    if (data.users.length < 1000) break;
  }
  return ids;
}

/**
 * Where sign-in passwords live: secrets/staff-logins.txt at the top of the
 * repo, one line per sign-in, "email<TAB>password<TAB>what it is for". The
 * folder is never committed. The same file the server step scripts write.
 */
const LOGINS_FILE = path.resolve(__dirname, '../../../../secrets/staff-logins.txt');

/** Sixteen characters, the same shape as the step scripts' openssl passwords. */
function newPassword() {
  return crypto.randomBytes(24).toString('base64').replace(/[/+=]/g, '').slice(0, 16);
}

/**
 * Each person's password from the file. Anyone not in it gets a new one,
 * appended. The file stays readable by its owner only. Nothing is printed.
 * `people` is [{ email, name, what }].
 */
function passwordsFor(people, file = LOGINS_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const known = new Map();
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const [email, password] = line.split('\t');
      if (email && password) known.set(email.trim().toLowerCase(), password);
    }
  }
  const added = [];
  for (const p of people) {
    if (known.has(p.email)) continue;
    const password = newPassword();
    known.set(p.email, password);
    added.push(`${p.email}\t${password}\t${p.what || p.name}\n`);
  }
  if (added.length) fs.appendFileSync(file, added.join(''), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return new Map(people.map((p) => [p.email, known.get(p.email)]));
}

/**
 * Gives every person a confirmed sign-in with the password in the file:
 * created when missing, and set to the file's password when it exists, so
 * the file is always the one place to look. Returns the emails of each.
 */
async function ensureLogins(supabase, people, passwords) {
  const ids = await loginIds(supabase);
  const created = [];
  const updated = [];
  for (const p of people) {
    const password = passwords.get(p.email);
    if (!password) throw new Error(`${p.email}: no password in the logins file.`);
    const id = ids.get(p.email);
    const { error } = id
      ? await supabase.auth.admin.updateUserById(id, { password, user_metadata: { full_name: p.name } })
      : await supabase.auth.admin.createUser({ email: p.email, password, email_confirm: true, user_metadata: { full_name: p.name } });
    if (error) throw new Error(`${p.email}: ${error.message}`);
    (id ? updated : created).push(p.email);
  }
  return { created, updated };
}

module.exports = {
  adminClient, loginIds, passwordsFor, ensureLogins, LOGINS_FILE,
};
