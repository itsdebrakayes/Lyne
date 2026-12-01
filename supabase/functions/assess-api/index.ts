/**
 * assess-api: the DKS Technologies hiring assessment backend.
 *
 * Candidate routes are scoped to one session by a bearer token the browser
 * generated (only its SHA-256 is stored). Reviewer routes require a reviewer
 * session token on EVERY request; nothing reviewer-only is reachable by knowing
 * a URL. Candidate responses are built by candidate* functions below, which
 * whitelist fields: no weights, grades, curve, cohort or other candidates.
 *
 * Storage is the private `assess` schema, reached directly over Postgres.
 */
import postgres from "npm:postgres@3.4.9";
import { ASSESSMENT_VERSION, LEVELS, ROLE, STARTER_L1, STARTER_L2, WRITTEN_LIMITS, publicContent } from "../_shared/assess/content.ts";
import { internalHeaderValue } from "../_shared/assess/internal.ts";
import { RUBRIC_VERSION, WRITTEN_CRITERIA, rubricDefinition } from "./private/rubric.ts";
import { applyCurve, round1, technicalScore, timingSummary, type RunRow } from "./private/scoring.ts";
import { GRADING_MODEL, gradeWithModel, validateManualGrade } from "./private/written.ts";
import { ANSWER_KEY } from "./private/answer-key.ts";
import { INTEGRITY_GUIDE, assessIntegrity, charsAdded, mergeIntegrity, sanitizeIntegrity } from "./private/integrity.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 4, idle_timeout: 20 });

const ORIGINS = new Set([
  "https://uselyne.com",
  "https://www.uselyne.com",
  "http://127.0.0.1:8080",
  "http://localhost:8080",
]);
const RESPONSES = ["qa_notes", "runbook"] as const;
type ResponseKey = (typeof RESPONSES)[number];
const REVIEWER_SESSION_HOURS = 12;
const MAX_RUNS_PER_SESSION = 400;

/* ───────────────────────────── helpers ───────────────────────────── */

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : "https://uselyne.com",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

function reply(req: Request, status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", ...extra },
  });
}

class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}
function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function receiptCode(): string {
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const b = crypto.getRandomValues(new Uint8Array(8));
  const chars = Array.from(b, (x) => alphabet[x % alphabet.length]).join("");
  return `DKT-${chars.slice(0, 4)}-${chars.slice(4)}`;
}
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d === null || d === undefined ? null : String(d));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const cleanText = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\u0000/g, "").slice(0, max) : "");
const normalizeCode = (s: string) => s.replace(/\s+/g, " ").trim();
const cohortKeyOf = (role: string, version: string, round: string) => `${role}|${version}|${round}`;

function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  if (!h.startsWith("Bearer ")) return null;
  const t = h.slice(7).trim();
  return /^[A-Za-z0-9_-]{32,128}$/.test(t) ? t : null;
}

/**
 * The router reads every request body before dispatch. Replying while a large
 * upload is still unread makes the hosted proxy stall the response, so no route
 * may answer (a 401, a repeated submit) before the body is consumed.
 */
const bodies = new WeakMap<Request, string>();

async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  const text = bodies.get(req) ?? "";
  if (text.length > 200_000) throw new HttpError(413, "Request is too large.");
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

function background(p: Promise<unknown>) {
  const guarded = p.catch((e) => console.error("background task failed", e));
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(guarded);
}

let rubricReady: Promise<unknown> | null = null;
function ensureRubric() {
  rubricReady ??= sql`
    insert into assess.rubric_versions (version, assessment_version, definition)
    values (${RUBRIC_VERSION}, ${ASSESSMENT_VERSION}, ${sql.json(rubricDefinition())})
    on conflict (version) do nothing`.catch((e) => {
    rubricReady = null;
    throw e;
  });
  return rubricReady;
}

async function audit(actor: string, action: string, target: string | null, before: unknown, after: unknown, reason: string | null = null) {
  await sql`insert into assess.audit_log (actor, action, target, before, after, reason)
            values (${actor}, ${action}, ${target}, ${before === null ? null : sql.json(before as never)}, ${after === null ? null : sql.json(after as never)}, ${reason})`;
}

/* ───────────────────────────── runner ───────────────────────────── */

type HarnessCheck = { id: string; title: string; passed: boolean; expected: string; actual: string; notes: string[]; logs: string[]; probes?: Record<string, unknown> };
type HarnessRun = { level: 1 | 2; checks: HarnessCheck[]; passed: number; total: number; compileError: string | null };

async function runTests(level: 1 | 2, code: string): Promise<HarnessRun> {
  const header = await internalHeaderValue();
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/assess-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-assess-internal": header ?? "" },
    body: JSON.stringify({ level, code }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new HttpError(503, "The test runner is unavailable. Your work is saved; please try again in a moment.");
  return (await res.json()) as HarnessRun;
}

/* ───────────────────────────── candidate views (whitelists) ───────────────────────────── */

type Row = Record<string, any>;

function candidateRun(r: Row) {
  const checks = (r.checks ?? []) as HarnessCheck[];
  return {
    runId: r.client_run_id,
    level: r.level,
    status: r.status,
    passed: r.passed,
    total: r.total,
    ranAt: iso(r.completed_at ?? r.requested_at),
    error: r.status === "error" ? "The test runner could not finish this run. Please run again." : null,
    checks: checks.map((c) => ({
      id: c.id,
      title: c.title,
      passed: c.passed,
      expected: c.expected,
      actual: c.actual,
      notes: c.notes ?? [],
      logs: c.logs ?? [],
      probes: c.probes ?? null,
    })),
  };
}

function candidateReceipt(sub: Row, label: string) {
  return {
    receiptCode: sub.receipt_code,
    submittedAt: iso(sub.submitted_at),
    candidateLabel: label,
    organisation: "DKS Technologies",
    assessment: "QA & Reliability Specialist",
    message: "DKS Technologies received your assessment. You do not need to download or email anything.",
    received: [
      { item: "Level 1 repair (handleSubmit)", detail: `${sub.code_level1.split("\n").length} lines`, fingerprint: sub.fp1 },
      { item: "Level 2 repair (recordAudit, findAudit)", detail: `${sub.code_level2.split("\n").length} lines`, fingerprint: sub.fp2 },
      { item: "QA notes", detail: `${words(sub.qa_notes)} words`, fingerprint: sub.fp3 },
      { item: "Launch recommendation and runbook", detail: `${words(sub.runbook)} words`, fingerprint: sub.fp4 },
    ],
  };
}

async function withFingerprints(sub: Row) {
  const [fp1, fp2, fp3, fp4] = await Promise.all([sub.code_level1, sub.code_level2, sub.qa_notes, sub.runbook].map(async (t: string) => (await sha256(t)).slice(0, 12)));
  return { ...sub, fp1, fp2, fp3, fp4 };
}

async function candidateSession(s: Row) {
  const [sub] = await sql`select * from assess.submissions where session_id = ${s.id}`;
  const lastRuns = await sql`
    select distinct on (level) * from assess.run_events
    where session_id = ${s.id} and status <> 'running'
    order by level, requested_at desc`;
  const counts = await sql`select level, count(*)::int as n from assess.run_events where session_id = ${s.id} group by level`;
  return {
    candidateLabel: s.candidate_label,
    startedAt: iso(s.started_at),
    serverNow: new Date().toISOString(),
    submitted: !!sub,
    receipt: sub ? candidateReceipt(await withFingerprints(sub), s.candidate_label) : null,
    draft: s.draft ?? {},
    draftSeq: Number(s.draft_seq ?? 0),
    draftSavedAt: iso(s.draft_saved_at),
    lastRuns: Object.fromEntries(lastRuns.map((r) => [r.level, candidateRun(r)])),
    runCounts: Object.fromEntries(counts.map((c) => [c.level, c.n])),
    integrity: sanitizeIntegrity(s.integrity),
  };
}

const SESSION_GONE = "This browser is no longer signed in to your assessment. Enter your name and email again to continue where you left off.";

async function sessionFor(req: Request): Promise<Row> {
  const token = bearer(req);
  if (!token) throw new HttpError(401, SESSION_GONE);
  const [s] = await sql`
    select s.* from assess.session_keys k join assess.sessions s on s.id = k.session_id
    where k.token_hash = ${await sha256(`cand:${token}`)}`;
  if (!s) throw new HttpError(401, SESSION_GONE);
  return s;
}

/* ───────────────────────────── invitations ───────────────────────────── */

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const NOT_INVITED = "That name and email do not match an invitation. Use the name and email your invitation was sent to.";
const ENTRY_ATTEMPTS = 10;

const nameWords = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

/**
 * The typed name matches the invited one when the first names agree (or the
 * typed one is a 3+ letter start of it) and every other typed word starts one
 * of the invited words. "Debra", "Debra Smith" and "Debra-Kaye S" all match
 * "Debra-Kaye Smith"; "Debra Jones" does not. The email is the real key.
 */
function sameName(typed: string, invited: string): boolean {
  const t = nameWords(typed);
  const i = nameWords(invited);
  if (!t.length || !i.length) return false;
  const first = t[0] === i[0] || (t[0].length >= 3 && i[0].startsWith(t[0]));
  return first && t.slice(1).every((w) => i.some((x) => x.startsWith(w)));
}

const looksLikeTest = (name: string, email: string) => /^(synthetic|test|setup|demo)\b/i.test(name) || /\.(test|example)$|@example\.(com|org|net)$/i.test(email);

async function refuseEntry(email: string, reason: string): Promise<never> {
  await audit("anonymous", "candidate.entry_refused", email, null, null, reason);
  throw new HttpError(403, NOT_INVITED);
}

/* ───────────────────────────── candidate routes ───────────────────────────── */

/**
 * The single entry point. A reviewer's name and email get a request for their
 * password (the page then signs in through /review/login); an invited
 * candidate's name and email start their session, or continue it from any
 * browser with the original start time.
 */
async function startSession(req: Request) {
  const b = await body<{ token?: string; name?: string; email?: string }>(req);
  const token = typeof b.token === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(b.token) ? b.token : null;
  const name = cleanText(b.name, 200).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const email = cleanText(b.email, 254).trim().toLowerCase();
  if (!token) throw new HttpError(400, "Missing session key. Reload the page and try again.");
  if (name.length < 2 || name.length > 80) throw new HttpError(400, "Enter your name as it appears on your invitation.");
  if (!EMAIL.test(email)) throw new HttpError(400, "Enter the email address your invitation was sent to.");
  const [{ fails }] = await sql`select count(*)::int as fails from assess.audit_log where action in ('candidate.entry_refused', 'reviewer.login_failed') and target = ${email} and at > now() - interval '15 minutes'`;
  if (fails >= ENTRY_ATTEMPTS) throw new HttpError(429, "Too many attempts with that email. Wait 15 minutes and try again.");

  const [reviewer] = await sql`select display_name from assess.reviewers where email = ${email} and not disabled`;
  if (reviewer) {
    if (!sameName(name, reviewer.display_name)) await refuseEntry(email, "reviewer email with a different name");
    return reply(req, 200, { next: "password" });
  }
  const [invite] = await sql`select * from assess.invites where email = ${email} and not disabled`;
  if (!invite) await refuseEntry(email, "no invitation for this email");
  if (!sameName(name, invite.name)) await refuseEntry(email, "name does not match the invitation");

  const hash = await sha256(`cand:${token}`);
  await sql`
    insert into assess.sessions (token_hash, candidate_label, role, assessment_version, is_test, user_agent, last_seen_at, invite_id)
    values (${hash}, ${invite.name}, ${ROLE}, ${ASSESSMENT_VERSION}, ${invite.is_test}, ${cleanText(req.headers.get("user-agent"), 300)}, now(), ${invite.id})
    on conflict do nothing`;
  const [s] = await sql`select * from assess.sessions where invite_id = ${invite.id}`;
  if (!s) throw new HttpError(409, "This browser key is already in use. Reload the page and try again.");
  await sql`insert into assess.session_keys (token_hash, session_id) values (${hash}, ${s.id}) on conflict (token_hash) do nothing`;
  const [key] = await sql`select session_id from assess.session_keys where token_hash = ${hash}`;
  if (key.session_id !== s.id) throw new HttpError(409, "This browser key is already in use. Reload the page and try again.");
  await sql`update assess.sessions set last_seen_at = now() where id = ${s.id}`;
  if (s.token_hash !== hash) await audit(`candidate:${s.id}`, "session.continued", s.id, null, { userAgent: cleanText(req.headers.get("user-agent"), 300) });
  else await audit(`candidate:${s.id}`, "session.started", s.id, null, { invite: invite.email });
  return reply(req, 200, await candidateSession(s));
}

async function getSession(req: Request) {
  const s = await sessionFor(req);
  await sql`update assess.sessions set last_seen_at = now() where id = ${s.id}`;
  return reply(req, 200, await candidateSession(s));
}

async function saveDraft(req: Request) {
  const s = await sessionFor(req);
  const b = await body<{ seq?: number; draft?: Record<string, unknown> }>(req);
  const [sub] = await sql`select 1 from assess.submissions where session_id = ${s.id}`;
  if (sub) throw new HttpError(409, "This assessment has already been submitted.");
  const seq = Number(b.seq);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new HttpError(400, "Bad draft sequence.");
  const d = b.draft ?? {};
  const draft = {
    level: d.level === 2 ? 2 : 1,
    view: typeof d.view === "string" ? d.view.slice(0, 20) : "brief",
    code1: cleanText(d.code1, 20_000),
    code2: cleanText(d.code2, 20_000),
    qaNotes: cleanText(d.qaNotes, WRITTEN_LIMITS.maxChars),
    runbook: cleanText(d.runbook, WRITTEN_LIMITS.maxChars),
  };
  const rows = await sql`
    update assess.sessions set draft = ${sql.json(draft)}, draft_seq = ${seq}, draft_saved_at = now(), last_seen_at = now()
    where id = ${s.id} and draft_seq < ${seq}
    returning draft_saved_at`;
  return reply(req, 200, { saved: rows.length === 1, savedAt: iso(rows[0]?.draft_saved_at ?? s.draft_saved_at) });
}

/** The browser's running integrity counts. Merged by maximum, so a late or stale copy never lowers them. */
async function saveIntegrity(req: Request) {
  const s = await sessionFor(req);
  const b = await body<{ counts?: unknown }>(req);
  const incoming = sanitizeIntegrity(b.counts);
  if (!incoming) throw new HttpError(400, "Integrity counts are not in the expected shape.");
  const saved = await sql.begin(async (tx) => {
    const [row] = await tx`select integrity, exists(select 1 from assess.submissions where session_id = ${s.id}) as submitted from assess.sessions where id = ${s.id} for update`;
    if (row.submitted) return false;
    const merged = mergeIntegrity(sanitizeIntegrity(row.integrity), incoming)!;
    await tx`update assess.sessions set integrity = ${sql.json(merged as never)}, last_seen_at = now() where id = ${s.id}`;
    return true;
  });
  return reply(req, 200, { saved });
}

async function runRoute(req: Request) {
  const s = await sessionFor(req);
  const b = await body<{ level?: number; code?: string; clientRunId?: string }>(req);
  const level = b.level === 1 || b.level === 2 ? b.level : null;
  const runId = typeof b.clientRunId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(b.clientRunId) ? b.clientRunId : null;
  if (!level || !runId || typeof b.code !== "string") throw new HttpError(400, "A run needs a level, code and run id.");
  if (b.code.length > 20_000) throw new HttpError(400, "Code is longer than 20,000 characters.");

  const [existing] = await sql`select * from assess.run_events where session_id = ${s.id} and client_run_id = ${runId}`;
  if (existing) return reply(req, 200, candidateRun(await settle(existing)));

  const [sub] = await sql`select 1 from assess.submissions where session_id = ${s.id}`;
  if (sub) throw new HttpError(409, "This assessment has already been submitted, so practice runs are closed.");
  const [{ n }] = await sql`select count(*)::int as n from assess.run_events where session_id = ${s.id}`;
  if (n >= MAX_RUNS_PER_SESSION) throw new HttpError(429, "Run limit reached for this session.");
  const [busy] = await sql`select 1 from assess.run_events where session_id = ${s.id} and status = 'running' and requested_at > now() - interval '30 seconds'`;
  if (busy) throw new HttpError(429, "A test run is already in progress. Wait for it to finish.");

  const starter = level === 1 ? STARTER_L1 : STARTER_L2;
  const inserted = await sql`
    insert into assess.run_events (session_id, level, client_run_id, code, code_sha256, is_starter)
    values (${s.id}, ${level}, ${runId}, ${b.code}, ${await sha256(b.code)}, ${normalizeCode(b.code) === normalizeCode(starter)})
    on conflict (session_id, client_run_id) do nothing
    returning *`;
  if (!inserted.length) {
    const [again] = await sql`select * from assess.run_events where session_id = ${s.id} and client_run_id = ${runId}`;
    return reply(req, 200, candidateRun(await settle(again)));
  }
  const row = inserted[0];
  try {
    const result = await runTests(level, b.code);
    const failed = result.checks.filter((c) => !c.passed).map((c) => c.id);
    const [done] = await sql`
      update assess.run_events set status = 'done', checks = ${sql.json(result.checks as never)}, passed = ${result.passed},
        total = ${result.total}, failed_check_ids = ${failed}, completed_at = now()
      where id = ${row.id} returning *`;
    return reply(req, 200, candidateRun(done));
  } catch (e) {
    await sql`update assess.run_events set status = 'error', error = ${String((e as Error).message).slice(0, 500)}, completed_at = now() where id = ${row.id}`;
    throw e instanceof HttpError ? e : new HttpError(503, "The test runner is unavailable. Your work is saved; please try again.");
  }
}

/** A repeated run request waits for the original attempt instead of starting another. */
async function settle(row: Row): Promise<Row> {
  let r = row;
  for (let i = 0; i < 40 && r.status === "running"; i++) {
    await new Promise((res) => setTimeout(res, 500));
    [r] = await sql`select * from assess.run_events where id = ${row.id}`;
  }
  return r;
}

async function submitRoute(req: Request) {
  await ensureRubric();
  const s = await sessionFor(req);
  const [prior] = await sql`select * from assess.submissions where session_id = ${s.id}`;
  if (prior) return reply(req, 200, { repeated: true, receipt: candidateReceipt(await withFingerprints(prior), s.candidate_label) });

  const b = await body<{ code1?: string; code2?: string; qaNotes?: string; runbook?: string; clientSubmitId?: string; integrity?: unknown }>(req);
  const code1 = typeof b.code1 === "string" ? b.code1 : "";
  const code2 = typeof b.code2 === "string" ? b.code2 : "";
  const qa = cleanText(b.qaNotes, WRITTEN_LIMITS.maxChars + 1);
  const rb = cleanText(b.runbook, WRITTEN_LIMITS.maxChars + 1);
  const problems: string[] = [];
  if (!code1.trim() || code1.length > 20_000) problems.push("Level 1 code is empty or too long.");
  if (!code2.trim() || code2.length > 20_000) problems.push("Level 2 code is empty or too long.");
  if (qa.trim().length < WRITTEN_LIMITS.minChars) problems.push(`QA notes need at least ${WRITTEN_LIMITS.minChars} characters.`);
  if (rb.trim().length < WRITTEN_LIMITS.minChars) problems.push(`The launch recommendation and runbook need at least ${WRITTEN_LIMITS.minChars} characters.`);
  if (qa.length > WRITTEN_LIMITS.maxChars || rb.length > WRITTEN_LIMITS.maxChars) problems.push(`Each written response can be at most ${WRITTEN_LIMITS.maxChars.toLocaleString("en-US")} characters.`);
  if (problems.length) throw new HttpError(400, problems.join(" "), { problems });

  const [r1, r2] = await Promise.all([runTests(1, code1), runTests(2, code2)]);
  const tech = technicalScore(r1, r2);
  const technical = {
    ...tech,
    level1: { ...tech.level1, results: r1.checks },
    level2: { ...tech.level2, results: r2.checks },
  };
  const [{ now }] = await sql`select now() as now`;
  const runs = (await sql`select level, status, passed, total, failed_check_ids, is_starter, requested_at, completed_at from assess.run_events where session_id = ${s.id}`).map(toRunRow);
  const timing = timingSummary(iso(s.started_at)!, iso(now)!, runs);
  const cid = typeof b.clientSubmitId === "string" ? b.clientSubmitId.slice(0, 64) : null;
  const integrity = mergeIntegrity(sanitizeIntegrity(s.integrity), sanitizeIntegrity(b.integrity));

  const created = await sql`
    insert into assess.submissions (session_id, receipt_code, client_submit_id, role, assessment_version, rubric_version,
      code_level1, code_level2, qa_notes, runbook, technical, technical_points, started_at, submitted_at, timing, integrity)
    values (${s.id}, ${receiptCode()}, ${cid}, ${s.role}, ${s.assessment_version}, ${RUBRIC_VERSION},
      ${code1}, ${code2}, ${qa}, ${rb}, ${sql.json(technical as never)}, ${tech.points}, ${s.started_at}, ${now}, ${sql.json(timing as never)},
      ${integrity ? sql.json(integrity as never) : null})
    on conflict (session_id) do nothing
    returning *`;
  if (!created.length) {
    const [orig] = await sql`select * from assess.submissions where session_id = ${s.id}`;
    return reply(req, 200, { repeated: true, receipt: candidateReceipt(await withFingerprints(orig), s.candidate_label) });
  }
  const sub = created[0];
  await sql`insert into assess.submission_meta (submission_id, excluded, exclusion_reason, round, updated_by)
            values (${sub.id}, ${s.is_test}, ${s.is_test ? "Labelled as a setup or test session when it started" : null}, ${s.round}, 'system')
            on conflict (submission_id) do nothing`;
  await sql`insert into assess.cohorts (cohort_key, role, assessment_version, round)
            values (${cohortKeyOf(s.role, s.assessment_version, s.round)}, ${s.role}, ${s.assessment_version}, ${s.round})
            on conflict (cohort_key) do nothing`;
  for (const r of RESPONSES) {
    await sql`insert into assess.written_reviews (submission_id, response, source, status, rubric_version, model)
              values (${sub.id}, ${r}, 'model', 'pending', ${RUBRIC_VERSION}, ${GRADING_MODEL})`;
  }
  await audit(`candidate:${s.id}`, "submission.created", sub.id, null, { receipt: sub.receipt_code, technicalPoints: tech.points }, null);
  background(gradeWritten(sub.id, [...RESPONSES], "system"));
  return reply(req, 200, { repeated: false, receipt: candidateReceipt(await withFingerprints(sub), s.candidate_label) });
}

const toRunRow = (r: Row): RunRow => ({
  level: Number(r.level),
  status: r.status,
  passed: r.passed,
  total: r.total,
  failed_check_ids: r.failed_check_ids ?? [],
  is_starter: !!r.is_starter,
  requested_at: iso(r.requested_at)!,
  completed_at: iso(r.completed_at),
});

/* ───────────────────────────── written grading ───────────────────────────── */

function factsFor(sub: Row) {
  const t = sub.technical;
  const brief = (lvl: Row) => (lvl.results as HarnessCheck[]).map((c) => ({ id: c.id, title: c.title, passed: c.passed, actual: c.actual }));
  const hist = (lvl: Row) => (lvl.history as Row[]).map((h) => ({ minute: Math.round(h.offsetSeconds / 60), passed: h.passed, total: h.total, starterCode: h.starter }));
  return {
    note: "These are the server's own results for the code the candidate submitted, and their recorded practice runs. Treat them as ground truth.",
    starterBaseline: { level1: "3 of 6 checks", level2: "1 of 4 checks; late lookup 256 probes at 256 records, 2,048 probes at 2,048 records" },
    submittedLevel1: { passed: t.level1.passed, total: t.level1.total, checks: brief(t.level1) },
    submittedLevel2: { passed: t.level2.passed, total: t.level2.total, checks: brief(t.level2) },
    practiceRuns: { level1: hist(sub.timing.level1), level2: hist(sub.timing.level2) },
    submittedCode: { level1: sub.code_level1, level2: sub.code_level2 },
  };
}

async function gradeWritten(submissionId: string, which: ResponseKey[], actor: string) {
  const [sub] = await sql`select * from assess.submissions where id = ${submissionId}`;
  if (!sub) return;
  const facts = factsFor(sub);
  await Promise.all(
    which.map(async (response) => {
      const text = response === "qa_notes" ? sub.qa_notes : sub.runbook;
      try {
        const { grade, model } = await gradeWithModel({ response, text, facts });
        await sql`insert into assess.written_reviews (submission_id, response, source, status, rubric_version, criteria, points, model, reviewer)
                  values (${submissionId}, ${response}, 'model', 'complete', ${sub.rubric_version}, ${sql.json(grade as never)}, ${grade.points}, ${model}, ${actor})`;
      } catch (e) {
        await sql`insert into assess.written_reviews (submission_id, response, source, status, rubric_version, model, error, reviewer)
                  values (${submissionId}, ${response}, 'model', 'failed', ${sub.rubric_version}, ${GRADING_MODEL}, ${String((e as Error).message).slice(0, 500)}, ${actor})`;
      }
    }),
  );
}

/* ───────────────────────────── reviewer auth ───────────────────────────── */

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

async function login(req: Request) {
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

async function setupPassword(req: Request) {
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

type Reviewer = { id: string; email: string; display_name: string };

async function reviewerFor(req: Request): Promise<Reviewer> {
  const token = bearer(req);
  if (!token) throw new HttpError(401, "Sign in to continue.");
  const [r] = await sql`
    select r.id, r.email, r.display_name from assess.reviewer_sessions s
    join assess.reviewers r on r.id = s.reviewer_id
    where s.token_hash = ${await sha256(`rev:${token}`)} and s.expires_at > now() and not r.disabled`;
  if (!r) throw new HttpError(401, "Your reviewer session has ended. Sign in again.");
  return r as Reviewer;
}

/* ───────────────────────────── reviewer data ───────────────────────────── */

async function loadAll() {
  const subs = await sql`
    select s.*, ses.candidate_label, ses.is_test, coalesce(m.round, ses.round) as cohort_round,
           coalesce(m.excluded, false) as excluded, m.exclusion_reason, m.updated_by as meta_updated_by, m.updated_at as meta_updated_at
    from assess.submissions s
    join assess.sessions ses on ses.id = s.session_id
    left join assess.submission_meta m on m.submission_id = s.id
    order by s.submitted_at`;
  const reviews = await sql`select distinct on (submission_id, response) * from assess.written_reviews order by submission_id, response, id desc`;
  const cohorts = await sql`select * from assess.cohorts`;
  const latest = new Map<string, Row>();
  for (const r of reviews) latest.set(`${r.submission_id}:${r.response}`, r);
  const cohortRows = new Map(cohorts.map((c) => [c.cohort_key, c]));

  const rows = subs.map((s) => {
    const written = Object.fromEntries(
      RESPONSES.map((resp) => {
        const w = latest.get(`${s.id}:${resp}`);
        const complete = w?.status === "complete";
        return [resp, {
          status: complete ? "complete" : "pending",
          detail: w?.status === "failed" ? `Automatic grading failed: ${w.error}` : w?.status === "pending" ? "Automatic grading in progress or queued." : null,
          points: complete ? num(w!.points) : null,
          source: w?.source ?? null,
          reviewer: w?.reviewer ?? null,
          at: iso(w?.created_at),
        }];
      }),
    ) as unknown as Record<ResponseKey, { status: string; detail: string | null; points: number | null; source: string | null; reviewer: string | null; at: string | null }>;
    const technical = num(s.technical_points)!;
    const raw = written.qa_notes.points !== null && written.runbook.points !== null ? round1(technical + written.qa_notes.points + written.runbook.points) : null;
    return { s, written, technical, raw, cohortKey: cohortKeyOf(s.role, s.assessment_version, s.cohort_round) };
  });

  const byCohort = new Map<string, typeof rows>();
  for (const r of rows) byCohort.set(r.cohortKey, [...(byCohort.get(r.cohortKey) ?? []), r]);
  const curveById = new Map<string, ReturnType<typeof applyCurve>["rows"][number]>();
  const cohortSummaries = [...byCohort.entries()].map(([key, members]) => {
    const curve = applyCurve(members.map((m) => ({ id: m.s.id, raw: m.raw, included: !m.s.excluded })));
    for (const c of curve.rows) curveById.set(c.id, c);
    const c = cohortRows.get(key);
    const [role, version, round] = key.split("|");
    return {
      key, role, assessmentVersion: version, round,
      finalizedAt: iso(c?.finalized_at), finalizedBy: c?.finalized_by ?? null,
      included: members.filter((m) => !m.s.excluded).length,
      graded: curve.size,
      pending: members.filter((m) => !m.s.excluded && m.raw === null).map((m) => m.s.candidate_label),
      excluded: members.filter((m) => m.s.excluded).length,
      mean: curve.mean,
    };
  });
  const cohortByKey = new Map(cohortSummaries.map((c) => [c.key, c]));
  return { rows, curveById, cohortSummaries, cohortByKey };
}

/** Characters each submission added to the starter code. Submissions never change, so the answer is kept. */
const addedBySubmission = new Map<string, number>();
function integrityOf(s: Row) {
  let added = addedBySubmission.get(s.id);
  if (added === undefined) {
    added = charsAdded(STARTER_L1, s.code_level1) + charsAdded(STARTER_L2, s.code_level2);
    addedBySubmission.set(s.id, added);
  }
  return assessIntegrity(sanitizeIntegrity(s.integrity), added);
}

function summaryRow(r: Awaited<ReturnType<typeof loadAll>>["rows"][number], curve: Row | undefined, cohort: Row | undefined) {
  const s = r.s;
  const finalized = !!cohort?.finalizedAt;
  const integrity = integrityOf(s);
  return {
    id: s.id,
    candidateLabel: s.candidate_label,
    receiptCode: s.receipt_code,
    submittedAt: iso(s.submitted_at),
    role: s.role,
    assessmentVersion: s.assessment_version,
    rubricVersion: s.rubric_version,
    round: s.cohort_round,
    cohortKey: r.cohortKey,
    isTest: s.is_test,
    excluded: s.excluded,
    exclusionReason: s.exclusion_reason,
    technical: {
      points: r.technical,
      level1: { points: s.technical.level1.points, max: s.technical.level1.max, passed: s.technical.level1.passed, total: s.technical.level1.total },
      level2: { points: s.technical.level2.points, max: s.technical.level2.max, passed: s.technical.level2.passed, total: s.technical.level2.total },
    },
    written: r.written,
    raw: r.raw,
    status: s.excluded ? "excluded" : r.raw === null ? "written review pending" : finalized ? "final" : "provisional",
    curve: curve ? { ...curve, provisional: !finalized } : null,
    cohortFinalized: finalized,
    timing: {
      elapsedSeconds: s.timing.elapsedSeconds,
      level1: { practiceRuns: s.timing.level1.practiceRuns, runsWithAFailedCheck: s.timing.level1.runsWithAFailedCheck, firstFullPassSeconds: s.timing.level1.firstFullPassSeconds },
      level2: { practiceRuns: s.timing.level2.practiceRuns, runsWithAFailedCheck: s.timing.level2.runsWithAFailedCheck, firstFullPassSeconds: s.timing.level2.firstFullPassSeconds },
    },
    integrity: { level: integrity.level, flags: integrity.flags.filter((f) => f.strength !== "info").length },
  };
}

async function overview(req: Request) {
  await reviewerFor(req);
  const all = await loadAll();
  const inProgress = await sql`
    select ses.id, ses.candidate_label, ses.is_test, ses.started_at, ses.last_seen_at, ses.draft_saved_at,
      (select count(*)::int from assess.run_events r where r.session_id = ses.id) as runs
    from assess.sessions ses
    where not exists (select 1 from assess.submissions s where s.session_id = ses.id)
    order by ses.started_at desc limit 200`;
  return reply(req, 200, {
    rubricVersion: RUBRIC_VERSION,
    curve: rubricDefinition().curve,
    submissions: all.rows.map((r) => summaryRow(r, all.curveById.get(r.s.id), all.cohortByKey.get(r.cohortKey))),
    cohorts: all.cohortSummaries,
    invites: await inviteList(),
    inProgress: inProgress.map((p) => ({ id: p.id, candidateLabel: p.candidate_label, isTest: p.is_test, startedAt: iso(p.started_at), lastSeenAt: iso(p.last_seen_at), draftSavedAt: iso(p.draft_saved_at), runs: p.runs })),
  });
}

async function submissionDetail(req: Request, id: string) {
  await reviewerFor(req);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, "Submission not found.");
  const all = await loadAll();
  const r = all.rows.find((x) => x.s.id === id);
  if (!r) throw new HttpError(404, "Submission not found.");
  const reviews = await sql`select * from assess.written_reviews where submission_id = ${id} order by id`;
  const auditRows = await sql`select * from assess.audit_log where target = ${id} order by id`;
  const runs = await sql`select level, client_run_id, status, passed, total, failed_check_ids, is_starter, requested_at, completed_at from assess.run_events where session_id = ${r.s.session_id} order by requested_at`;
  const s = r.s;
  return reply(req, 200, {
    ...summaryRow(r, all.curveById.get(id), all.cohortByKey.get(r.cohortKey)),
    code: { level1: s.code_level1, level2: s.code_level2 },
    text: { qa_notes: s.qa_notes, runbook: s.runbook },
    technicalDetail: s.technical,
    timingDetail: s.timing,
    integrityDetail: { ...integrityOf(s), counts: sanitizeIntegrity(s.integrity) },
    runs: runs.map((x) => ({ level: x.level, status: x.status, passed: x.passed, total: x.total, failed: x.failed_check_ids, starter: x.is_starter, at: iso(x.requested_at) })),
    writtenHistory: reviews.map((w) => ({ id: Number(w.id), response: w.response, source: w.source, status: w.status, points: num(w.points), criteria: w.criteria, model: w.model, error: w.error, reviewer: w.reviewer, reason: w.reason, at: iso(w.created_at) })),
    criteria: WRITTEN_CRITERIA,
    audit: auditRows.map((a) => ({ actor: a.actor, action: a.action, before: a.before, after: a.after, reason: a.reason, at: iso(a.at) })),
    cohort: all.cohortByKey.get(r.cohortKey) ?? null,
  });
}

async function saveWrittenGrade(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ response?: string; criteria?: unknown[]; reason?: string }>(req);
  const response = RESPONSES.find((x) => x === b.response);
  if (!response) throw new HttpError(400, "Choose QA notes or the runbook.");
  const [sub] = await sql`select * from assess.submissions where id = ${id}`;
  if (!sub) throw new HttpError(404, "Submission not found.");
  let grade;
  try {
    grade = validateManualGrade(response, response === "qa_notes" ? sub.qa_notes : sub.runbook, { criteria: b.criteria });
  } catch (e) {
    throw new HttpError(400, `Every criterion needs a whole-number score from 0 to 4 (${(e as Error).message}).`);
  }
  const [prev] = await sql`select * from assess.written_reviews where submission_id = ${id} and response = ${response} order by id desc limit 1`;
  const reason = cleanText(b.reason, 1000).trim() || null;
  await sql`insert into assess.written_reviews (submission_id, response, source, status, rubric_version, criteria, points, reviewer, reason)
            values (${id}, ${response}, 'reviewer', 'complete', ${sub.rubric_version}, ${sql.json(grade as never)}, ${grade.points}, ${who.email}, ${reason})`;
  await audit(who.email, "written.graded", id, prev ? { response, status: prev.status, points: num(prev.points), source: prev.source } : null, { response, points: grade.points, criteria: grade.criteria.map((c) => ({ key: c.key, points: c.points })) }, reason);
  return submissionDetail(req, id);
}

async function regrade(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ responses?: string[] }>(req);
  const which = (Array.isArray(b.responses) ? b.responses : [...RESPONSES]).filter((x): x is ResponseKey => (RESPONSES as readonly string[]).includes(x));
  const [sub] = await sql`select rubric_version from assess.submissions where id = ${id}`;
  if (!sub || !which.length) throw new HttpError(404, "Submission not found.");
  for (const r of which) {
    await sql`insert into assess.written_reviews (submission_id, response, source, status, rubric_version, model, reviewer)
              values (${id}, ${r}, 'model', 'pending', ${sub.rubric_version}, ${GRADING_MODEL}, ${who.email})`;
  }
  await audit(who.email, "written.regrade_requested", id, null, { responses: which });
  background(gradeWritten(id, which, who.email));
  return reply(req, 202, { queued: which });
}

async function saveMeta(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ excluded?: boolean; exclusionReason?: string; round?: string; reason?: string }>(req);
  const [sub] = await sql`select s.id, ses.round from assess.submissions s join assess.sessions ses on ses.id = s.session_id where s.id = ${id}`;
  if (!sub) throw new HttpError(404, "Submission not found.");
  const [before] = await sql`select excluded, exclusion_reason, round from assess.submission_meta where submission_id = ${id}`;
  const excluded = typeof b.excluded === "boolean" ? b.excluded : before?.excluded ?? false;
  const exclusionReason = excluded ? cleanText(b.exclusionReason ?? before?.exclusion_reason ?? "", 300).trim() || "Excluded by reviewer" : null;
  const round = typeof b.round === "string" && /^[A-Za-z0-9 _.-]{1,40}$/.test(b.round.trim()) ? b.round.trim() : before?.round ?? sub.round;
  await sql`insert into assess.submission_meta (submission_id, excluded, exclusion_reason, round, updated_at, updated_by)
            values (${id}, ${excluded}, ${exclusionReason}, ${round}, now(), ${who.email})
            on conflict (submission_id) do update set excluded = excluded.excluded, exclusion_reason = excluded.exclusion_reason,
              round = excluded.round, updated_at = now(), updated_by = excluded.updated_by`;
  const [s2] = await sql`select role, assessment_version from assess.submissions where id = ${id}`;
  await sql`insert into assess.cohorts (cohort_key, role, assessment_version, round) values (${cohortKeyOf(s2.role, s2.assessment_version, round)}, ${s2.role}, ${s2.assessment_version}, ${round}) on conflict do nothing`;
  await audit(who.email, "submission.meta_changed", id, before ?? null, { excluded, exclusionReason, round }, cleanText(b.reason, 500) || null);
  return submissionDetail(req, id);
}

async function finalizeCohort(req: Request) {
  const who = await reviewerFor(req);
  const b = await body<{ cohortKey?: string; finalize?: boolean; reason?: string }>(req);
  const key = typeof b.cohortKey === "string" ? b.cohortKey : "";
  const all = await loadAll();
  const cohort = all.cohortByKey.get(key);
  if (!cohort) throw new HttpError(404, "Cohort not found.");
  if (b.finalize !== false && cohort.pending.length) {
    throw new HttpError(409, `Grade or exclude these submissions first: ${cohort.pending.join(", ")}.`, { pending: cohort.pending });
  }
  const [before] = await sql`select finalized_at, finalized_by from assess.cohorts where cohort_key = ${key}`;
  if (b.finalize === false) await sql`update assess.cohorts set finalized_at = null, finalized_by = null, updated_at = now() where cohort_key = ${key}`;
  else await sql`update assess.cohorts set finalized_at = now(), finalized_by = ${who.email}, updated_at = now() where cohort_key = ${key}`;
  await audit(who.email, b.finalize === false ? "cohort.reopened" : "cohort.finalized", key, before ? { finalizedAt: iso(before.finalized_at), finalizedBy: before.finalized_by } : null, { graded: cohort.graded, mean: cohort.mean }, cleanText(b.reason, 500) || null);
  return overview(req);
}

async function inviteList() {
  const rows = await sql`
    select i.*, ses.id as session_id, ses.started_at, sub.submitted_at
    from assess.invites i
    left join assess.sessions ses on ses.invite_id = i.id
    left join assess.submissions sub on sub.session_id = ses.id
    order by i.created_at desc`;
  return rows.map((i) => ({
    id: i.id,
    name: i.name,
    email: i.email,
    isTest: i.is_test,
    disabled: i.disabled,
    createdAt: iso(i.created_at),
    createdBy: i.created_by,
    status: i.submitted_at ? "submitted" : i.session_id ? "in progress" : "not started",
    startedAt: iso(i.started_at),
    submittedAt: iso(i.submitted_at),
  }));
}

async function saveInvite(req: Request) {
  const who = await reviewerFor(req);
  const b = await body<{ name?: string; email?: string }>(req);
  const name = cleanText(b.name, 200).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const email = cleanText(b.email, 254).trim().toLowerCase();
  if (name.length < 2 || name.length > 80) throw new HttpError(400, "Enter the candidate's full name (2 to 80 characters).");
  if (!EMAIL.test(email)) throw new HttpError(400, "Enter a valid email address.");
  const [isReviewer] = await sql`select 1 from assess.reviewers where email = ${email}`;
  if (isReviewer) throw new HttpError(400, "That email belongs to a reviewer account.");
  const [before] = await sql`select name, email, disabled from assess.invites where email = ${email}`;
  await sql`
    insert into assess.invites (email, name, is_test, created_by)
    values (${email}, ${name}, ${looksLikeTest(name, email)}, ${who.email})
    on conflict (email) do update set name = excluded.name, disabled = false, updated_at = now()`;
  await audit(who.email, before ? "invite.updated" : "invite.created", email, before ?? null, { name, email });
  return reply(req, 200, { invites: await inviteList() });
}

async function setInviteDisabled(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ disabled?: boolean }>(req);
  if (typeof b.disabled !== "boolean") throw new HttpError(400, "Say whether the invitation is turned off.");
  const [before] = await sql`select email, disabled from assess.invites where id = ${id}`;
  if (!before) throw new HttpError(404, "Invitation not found.");
  await sql`update assess.invites set disabled = ${b.disabled}, updated_at = now() where id = ${id}`;
  await audit(who.email, b.disabled ? "invite.disabled" : "invite.enabled", before.email, { disabled: before.disabled }, { disabled: b.disabled });
  return reply(req, 200, { invites: await inviteList() });
}

async function auditRoute(req: Request) {
  await reviewerFor(req);
  const rows = await sql`select * from assess.audit_log where action not in ('reviewer.login_failed', 'candidate.entry_refused') order by id desc limit 300`;
  return reply(req, 200, { entries: rows.map((a) => ({ actor: a.actor, action: a.action, target: a.target, before: a.before, after: a.after, reason: a.reason, at: iso(a.at) })) });
}

/* ───────────────────────────── router ───────────────────────────── */

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  const path = new URL(req.url).pathname.replace(/^.*?\/assess-api/, "") || "/";
  const m = (method: string, pattern: RegExp): RegExpExecArray | null => (req.method === method ? pattern.exec(path) : null);
  try {
    bodies.set(req, req.body ? await req.text() : "");
    let hit: RegExpExecArray | null;
    if (m("GET", /^\/content$/)) return reply(req, 200, publicContent(), { "Cache-Control": "public, max-age=120" });
    if (m("POST", /^\/session\/start$/)) return await startSession(req);
    if (m("GET", /^\/session$/)) return await getSession(req);
    if (m("PUT", /^\/session\/draft$/)) return await saveDraft(req);
    if (m("PUT", /^\/session\/integrity$/)) return await saveIntegrity(req);
    if (m("POST", /^\/run$/)) return await runRoute(req);
    if (m("POST", /^\/submit$/)) return await submitRoute(req);

    if (m("POST", /^\/review\/login$/)) return await login(req);
    if (m("POST", /^\/review\/setup$/)) return await setupPassword(req);
    if (m("POST", /^\/review\/logout$/)) {
      const t = bearer(req);
      if (t) await sql`delete from assess.reviewer_sessions where token_hash = ${await sha256(`rev:${t}`)}`;
      return reply(req, 200, { ok: true });
    }
    if (m("GET", /^\/review\/me$/)) {
      const who = await reviewerFor(req);
      return reply(req, 200, { email: who.email, displayName: who.display_name });
    }
    if (m("GET", /^\/review\/overview$/)) return await overview(req);
    if ((hit = m("GET", /^\/review\/submissions\/([0-9a-f-]{36})$/))) return await submissionDetail(req, hit[1]);
    if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/written$/))) return await saveWrittenGrade(req, hit[1]);
    if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/regrade$/))) return await regrade(req, hit[1]);
    if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/meta$/))) return await saveMeta(req, hit[1]);
    if (m("POST", /^\/review\/cohorts\/finalize$/)) return await finalizeCohort(req);
    if (m("GET", /^\/review\/audit$/)) return await auditRoute(req);
    if (m("POST", /^\/review\/invites$/)) return await saveInvite(req);
    if ((hit = m("POST", /^\/review\/invites\/([0-9a-f-]{36})$/))) return await setInviteDisabled(req, hit[1]);
    if (m("GET", /^\/review\/answer-key$/)) {
      await reviewerFor(req);
      return reply(req, 200, { answerKey: ANSWER_KEY, rubric: rubricDefinition(), integrity: INTEGRITY_GUIDE, levels: LEVELS.map((l) => ({ id: l.id, title: l.title, checks: l.checks })) });
    }
    return reply(req, 404, { error: "Not found." });
  } catch (e) {
    if (e instanceof HttpError) return reply(req, e.status, { error: e.message, ...e.extra });
    console.error(e);
    return reply(req, 500, { error: "Something went wrong on our side. Your work is saved; please try again." });
  }
});
