/**
 * Server plumbing shared by every DKS Technologies assessment function: CORS
 * and JSON replies, request bodies, hashing, the invitation name check, and
 * reviewer accounts. Reviewers are one set of people for all assessments, so
 * their accounts, sessions and sign-in audit live in the `assess` schema and a
 * reviewer token works on every assessment's dashboard.
 *
 * Nothing here knows about any one assessment's content or scoring.
 */
import postgres from "npm:postgres@3.4.9";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

export const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 4, idle_timeout: 20 });

const ORIGINS = new Set([
  "https://uselyne.com",
  "https://www.uselyne.com",
  "http://127.0.0.1:8080",
  "http://localhost:8080",
]);
export const REVIEWER_SESSION_HOURS = 12;

export function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : "https://uselyne.com",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

export function reply(req: Request, status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", ...extra },
  });
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
export async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}
export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function receiptCode(): string {
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const b = crypto.getRandomValues(new Uint8Array(8));
  const chars = Array.from(b, (x) => alphabet[x % alphabet.length]).join("");
  return `DKS-${chars.slice(0, 4)}-${chars.slice(4)}`;
}
export const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d === null || d === undefined ? null : String(d));
export const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
export const cleanText = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\u0000/g, "").slice(0, max) : "");
export const normalizeCode = (s: string) => s.replace(/\s+/g, " ").trim();

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  if (!h.startsWith("Bearer ")) return null;
  const t = h.slice(7).trim();
  return /^[A-Za-z0-9_-]{32,128}$/.test(t) ? t : null;
}

/**
 * The router reads every request body before dispatch (readBody). Replying
 * while a large upload is still unread makes the hosted proxy stall the
 * response, so no route may answer (a 401, a repeated submit) before the body
 * is consumed.
 */
const bodies = new WeakMap<Request, string>();

export async function readBody(req: Request) {
  bodies.set(req, req.body ? await req.text() : "");
}

export async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  const text = bodies.get(req) ?? "";
  if (text.length > 200_000) throw new HttpError(413, "Request is too large.");
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

export function background(p: Promise<unknown>) {
  const guarded = p.catch((e) => console.error("background task failed", e));
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(guarded);
}

/** Reviewer sign-in and anything not tied to one assessment is recorded here. */
export async function audit(actor: string, action: string, target: string | null, before: unknown, after: unknown, reason: string | null = null) {
  await sql`insert into assess.audit_log (actor, action, target, before, after, reason)
            values (${actor}, ${action}, ${target}, ${before === null ? null : sql.json(before as never)}, ${after === null ? null : sql.json(after as never)}, ${reason})`;
}

/* ───────────────────────── invitations ───────────────────────── */

export const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
export const NOT_INVITED = "That name and email do not match an invitation. Use the name and email your invitation was sent to.";
export const ENTRY_ATTEMPTS = 10;

const nameWords = (s: string) =>
  s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

/**
 * The typed name matches the invited one when the first names agree (or the
 * typed one is a 3+ letter start of it) and every other typed word starts one
 * of the invited words. "Debra", "Debra Smith" and "Debra-Kaye S" all match
 * "Debra-Kaye Smith"; "Debra Jones" does not. The email is the real key.
 */
export function sameName(typed: string, invited: string): boolean {
  const t = nameWords(typed);
  const i = nameWords(invited);
  if (!t.length || !i.length) return false;
  const first = t[0] === i[0] || (t[0].length >= 3 && i[0].startsWith(t[0]));
  return first && t.slice(1).every((w) => i.some((x) => x.startsWith(w)));
}

export const looksLikeTest = (name: string, email: string) => /^(synthetic|test|setup|demo)\b/i.test(name) || /\.(test|example)$|@example\.(com|org|net)$/i.test(email);

/** A typed name as stored: control characters and runs of spaces collapsed. */
export const cleanName = (s: unknown) => cleanText(s, 200).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

/* ───────────────────────── reviewer accounts ───────────────────────── */

const PBKDF2_ITERATIONS = 210_000;

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${hex(salt.buffer)}$${await pbkdf2(password, salt, PBKDF2_ITERATIONS)}`;
}
async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const parts = (stored ?? "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") {
    await pbkdf2(password, new Uint8Array(16), PBKDF2_ITERATIONS);
    return false;
  }
  const salt = new Uint8Array(parts[2].match(/../g)!.map((h) => parseInt(h, 16)));
  const got = await pbkdf2(password, salt, Number(parts[1]));
  let diff = got.length ^ parts[3].length;
  for (let i = 0; i < Math.min(got.length, parts[3].length); i++) diff |= got.charCodeAt(i) ^ parts[3].charCodeAt(i);
  return diff === 0;
}

export async function login(req: Request) {
  const b = await body<{ email?: string; password?: string }>(req);
  const email = cleanText(b.email, 200).trim().toLowerCase();
  const password = typeof b.password === "string" ? b.password : "";
  if (!email || !password) throw new HttpError(400, "Enter your email and password.");
  const [{ fails }] = await sql`select count(*)::int as fails from assess.audit_log where action = 'reviewer.login_failed' and target = ${email} and at > now() - interval '15 minutes'`;
  if (fails >= 8) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");
  const [r] = await sql`select * from assess.reviewers where email = ${email} and not disabled`;
  const ok = await verifyPassword(password, r?.password_hash ?? null);
  if (!r || !ok) {
    await audit("anonymous", "reviewer.login_failed", email, null, null);
    throw new HttpError(401, "That email and password do not match a reviewer account.");
  }
  const token = randomToken();
  const [sess] = await sql`insert into assess.reviewer_sessions (token_hash, reviewer_id, expires_at)
                           values (${await sha256(`rev:${token}`)}, ${r.id}, now() + make_interval(hours => ${REVIEWER_SESSION_HOURS}))
                           returning expires_at`;
  await audit(r.email, "reviewer.login", r.email, null, null);
  return reply(req, 200, { token, reviewer: { email: r.email, displayName: r.display_name }, expiresAt: iso(sess.expires_at) });
}

export async function setupPassword(req: Request) {
  const b = await body<{ setupToken?: string; password?: string }>(req);
  const token = typeof b.setupToken === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(b.setupToken) ? b.setupToken : null;
  const password = typeof b.password === "string" ? b.password : "";
  if (!token) throw new HttpError(400, "This setup link is not valid.");
  if (password.length < 12) throw new HttpError(400, "Use at least 12 characters.");
  const [r] = await sql`select * from assess.reviewers where setup_token_hash = ${await sha256(`setup:${token}`)} and setup_expires_at > now() and not disabled`;
  if (!r) throw new HttpError(400, "This setup link has expired or was already used.");
  await sql`update assess.reviewers set password_hash = ${await hashPassword(password)}, setup_token_hash = null, setup_expires_at = null where id = ${r.id}`;
  await sql`delete from assess.reviewer_sessions where reviewer_id = ${r.id}`;
  await audit(r.email, "reviewer.password_set", r.email, null, null);
  return reply(req, 200, { ok: true, email: r.email });
}

export async function logout(req: Request) {
  const t = bearer(req);
  if (t) await sql`delete from assess.reviewer_sessions where token_hash = ${await sha256(`rev:${t}`)}`;
  return reply(req, 200, { ok: true });
}

export type Reviewer = { id: string; email: string; display_name: string };

export async function reviewerFor(req: Request): Promise<Reviewer> {
  const token = bearer(req);
  if (!token) throw new HttpError(401, "Sign in to continue.");
  const [r] = await sql`
    select r.id, r.email, r.display_name from assess.reviewer_sessions s
    join assess.reviewers r on r.id = s.reviewer_id
    where s.token_hash = ${await sha256(`rev:${token}`)} and s.expires_at > now() and not r.disabled`;
  if (!r) throw new HttpError(401, "Your reviewer session has ended. Sign in again.");
  return r as Reviewer;
}

export async function me(req: Request) {
  const who = await reviewerFor(req);
  return reply(req, 200, { email: who.email, displayName: who.display_name });
}

/** The reviewer with this email, if any: a reviewer's name and email on an entry form lead to the password step. */
export async function reviewerByEmail(email: string): Promise<{ display_name: string } | undefined> {
  const [r] = await sql`select display_name from assess.reviewers where email = ${email} and not disabled`;
  return r as { display_name: string } | undefined;
}

/** Wraps a router so OPTIONS, body reading and error replies are handled the same way everywhere. */
export function serve(route: (req: Request, path: string) => Promise<Response | null>, prefix: RegExp) {
  Deno.serve(async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    const path = new URL(req.url).pathname.replace(prefix, "") || "/";
    try {
      await readBody(req);
      return (await route(req, path)) ?? reply(req, 404, { error: "Not found." });
    } catch (e) {
      if (e instanceof HttpError) return reply(req, e.status, { error: e.message, ...e.extra });
      console.error(e);
      return reply(req, 500, { error: "Something went wrong on our side. Your work is saved; please try again." });
    }
  });
}
