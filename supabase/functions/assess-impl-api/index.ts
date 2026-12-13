/**
 * assess-impl-api: the DKS Technologies Software Implementation Specialist
 * assessment backend (LYNE pilot team).
 *
 * Kept apart from the QA assessment: its own schema (`assess_impl`), invitations,
 * sessions, runs, submissions and scoring. Only reviewer accounts are shared, so a
 * reviewer signs in once for both dashboards.
 *
 * Candidate routes are scoped to one session by a bearer token the browser
 * generated (only its SHA-256 is stored). Reviewer routes require a reviewer
 * session token on every request. Candidate responses are built by candidate*
 * functions below, which whitelist fields: no weights, earned shares, grades or
 * other candidates.
 */
import {
  EMAIL, ENTRY_ATTEMPTS, HttpError, NOT_INVITED, background, bearer, body, cleanName, cleanText, iso, login, logout, looksLikeTest, me, num,
  receiptCode, reply, reviewerByEmail, reviewerFor, sameName, serve, setupPassword, sha256, sql, words,
} from "../_shared/assess/server.ts";
import {
  ASSESSMENT_VERSION, EDITABLE_FILES, FILE_MAX_CHARS, PARTS, ROLE, RUNNABLE_PARTS, STARTER_FILES, WRITTEN, publicContent, type RunnablePart,
} from "../_shared/impl/content.ts";
import { internalHeaderValue } from "../_shared/assess/internal.ts";
import { sameCode, type PartRun } from "../_shared/impl/harness.ts";
import { ADJUSTMENT_LIMIT, AREA_KEYS, RUBRIC_VERSION, WRITTEN_CRITERIA, rubricDefinition, type AreaKey } from "./private/rubric.ts";
import { beforeAfterFrom, round1, technicalScore, timingSummary, totals, writtenPoints, type RunRow } from "./private/scoring.ts";
import { GRADING_MODEL, gradeWithModel, validateManualGrade, type ResponseKey } from "./private/written.ts";
import { ANSWER_KEY } from "./private/answer-key.ts";
import { INTEGRITY_GUIDE, assessIntegrity, charsAdded, mergeIntegrity, sanitizeIntegrity } from "../assess-api/private/integrity.ts";

const RESPONSES = ["triage", "handoff"] as const;
const MAX_RUNS_PER_SESSION = 600;
const MAX_SIMS_PER_SESSION = 3000;
const ALL_FILES = [...new Set(RUNNABLE_PARTS.flatMap((p) => EDITABLE_FILES[p]))];
const TRIAGE = WRITTEN.find((w) => w.id === "1b")!;
const HANDOFF = WRITTEN.find((w) => w.id === "handoff")!;
const HANDOFF_FIELD = HANDOFF.fields[0];

type Row = Record<string, any>;

async function audit(actor: string, action: string, target: string | null, before: unknown, after: unknown, reason: string | null = null) {
  await sql`insert into assess_impl.audit_log (actor, action, target, before, after, reason)
            values (${actor}, ${action}, ${target}, ${before === null ? null : sql.json(before as never)}, ${after === null ? null : sql.json(after as never)}, ${reason})`;
}

let rubricReady: Promise<unknown> | null = null;
function ensureRubric() {
  rubricReady ??= sql`
    insert into assess_impl.rubric_versions (version, assessment_version, definition)
    values (${RUBRIC_VERSION}, ${ASSESSMENT_VERSION}, ${sql.json(rubricDefinition() as never)})
    on conflict (version) do nothing`.catch((e) => {
    rubricReady = null;
    throw e;
  });
  return rubricReady;
}

/* ───────────────────────────── runner ───────────────────────────── */

async function runner<T>(payload: Record<string, unknown>): Promise<T> {
  const header = await internalHeaderValue();
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/assess-impl-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-assess-internal": header ?? "" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  });
  if (res.status === 400) throw new HttpError(400, String(((await res.json().catch(() => ({}))) as Row).error ?? "The files could not be run."));
  if (!res.ok) throw new HttpError(503, "The test runner is unavailable. Your work is saved; please try again in a moment.");
  return (await res.json()) as T;
}
const runPartRemote = (part: RunnablePart, files: Record<string, string>) => runner<PartRun>({ part, files });

/** The editable files of one part, from what the browser sent. */
function partFiles(part: RunnablePart, given: unknown): Record<string, string> {
  const g = given && typeof given === "object" ? (given as Record<string, unknown>) : {};
  const out: Record<string, string> = {};
  for (const name of EDITABLE_FILES[part]) {
    const v = g[name];
    if (typeof v !== "string") throw new HttpError(400, `${name} is missing.`);
    if (v.length > FILE_MAX_CHARS) throw new HttpError(400, `${name} is longer than ${FILE_MAX_CHARS.toLocaleString("en-US")} characters.`);
    out[name] = v;
  }
  return out;
}
const unchangedPart = (part: RunnablePart, files: Record<string, string>) => EDITABLE_FILES[part].every((n) => sameCode(files[n] ?? "", STARTER_FILES[n]));

/* ───────────────────────────── candidate views (whitelists) ───────────────────────────── */

function candidateRun(r: Row) {
  return {
    runId: r.client_run_id,
    part: r.part,
    status: r.status,
    passed: r.passed,
    total: r.total,
    ranAt: iso(r.completed_at ?? r.requested_at),
    error: r.status === "error" ? "The test runner could not finish this run. Please run again." : null,
    suppliedPassed: r.supplied_passed ?? null,
    checks: ((r.checks ?? []) as Row[]).map((c) => ({ id: c.id, title: c.title, passed: c.passed, expected: c.expected, actual: c.actual, notes: c.notes ?? [], logs: c.logs ?? [] })),
    tests: ((r.tests ?? []) as Row[]).map((t) => ({ name: t.name, passed: t.passed, error: t.error, logs: t.logs ?? [] })),
  };
}

const fp = async (t: string) => (await sha256(t)).slice(0, 12);

async function candidateReceipt(sub: Row, label: string) {
  const files = sub.files as Record<string, string>;
  const lines = (names: string[]) => names.map((n) => `${n} ${files[n].split("\n").length} lines`).join(", ");
  const filesFp = (names: string[]) => fp(names.map((n) => files[n]).join("\u0000"));
  const triageText = triageAsText(sub.triage);
  return {
    receiptCode: sub.receipt_code,
    submittedAt: iso(sub.submitted_at),
    candidateLabel: label,
    organisation: "DKS Technologies",
    assessment: "Software Implementation Specialist",
    message: "DKS Technologies received your assessment. You do not need to download or email anything.",
    received: [
      { item: "Level 1 A: branch setup", detail: lines(EDITABLE_FILES["1a"]), fingerprint: await filesFp(EDITABLE_FILES["1a"]) },
      { item: "Level 1 B: incident triage", detail: `${words(triageText)} words`, fingerprint: await fp(triageText) },
      { item: "Level 2 A: incident fix", detail: lines(EDITABLE_FILES["2a"]), fingerprint: await filesFp(EDITABLE_FILES["2a"]) },
      { item: "Level 2 B: offline cutover", detail: lines(EDITABLE_FILES["2b"]), fingerprint: await filesFp(EDITABLE_FILES["2b"]) },
      { item: "Handoff", detail: `${words(sub.handoff)} words`, fingerprint: await fp(sub.handoff) },
    ],
  };
}

function triageAsText(t: Row | null | undefined) {
  const fields = TRIAGE.fields.map((f) => `${f.label}:\n${String(t?.[f.id] ?? "").trim()}`);
  return fields.join("\n\n");
}

async function candidateSession(s: Row) {
  const [sub] = await sql`select * from assess_impl.submissions where session_id = ${s.id}`;
  const lastRuns = await sql`
    select distinct on (part) * from assess_impl.run_events
    where session_id = ${s.id} and status <> 'running'
    order by part, requested_at desc`;
  const counts = await sql`select part, count(*)::int as n from assess_impl.run_events where session_id = ${s.id} group by part`;
  const ba = beforeAfterFrom((await sql`select requested_at, status, supplied_passed from assess_impl.run_events where session_id = ${s.id} and part = '2a'`).map((r) => ({ ...r, requested_at: iso(r.requested_at)! })) as never);
  return {
    candidateLabel: s.candidate_label,
    attempt: Number(s.attempt),
    startedAt: iso(s.started_at),
    serverNow: new Date().toISOString(),
    submitted: !!sub,
    receipt: sub ? await candidateReceipt(sub, s.candidate_label) : null,
    draft: s.draft ?? {},
    draftSeq: Number(s.draft_seq ?? 0),
    draftSavedAt: iso(s.draft_saved_at),
    lastRuns: Object.fromEntries(lastRuns.map((r) => [r.part, candidateRun(r)])),
    runCounts: Object.fromEntries(counts.map((c) => [c.part, c.n])),
    beforeAfter: ba,
    integrity: sanitizeIntegrity(s.integrity),
  };
}

const SESSION_GONE = "This browser is no longer signed in to your assessment. Enter your name and email again to continue where you left off.";
const RETAKE_OPEN = "DKS Technologies has given you a second attempt. Enter your name and email to open it.";

async function sessionFor(req: Request): Promise<Row> {
  const token = bearer(req);
  if (!token) throw new HttpError(401, SESSION_GONE);
  const [s] = await sql`
    select s.* from assess_impl.session_keys k join assess_impl.sessions s on s.id = k.session_id
    where k.token_hash = ${await sha256(`impl:${token}`)}`;
  if (!s) throw new HttpError(401, SESSION_GONE);
  return s;
}

async function notSubmitted(sessionId: string, message: string) {
  const [sub] = await sql`select 1 from assess_impl.submissions where session_id = ${sessionId}`;
  if (sub) throw new HttpError(409, message);
}

/* ───────────────────────────── candidate routes ───────────────────────────── */

async function refuseEntry(email: string, reason: string): Promise<never> {
  await audit("anonymous", "candidate.entry_refused", email, null, null, reason);
  throw new HttpError(403, NOT_INVITED);
}

/**
 * The single entry point. A reviewer's name and email get a request for their
 * password; an invited candidate's name and email start their session, or
 * continue it from any browser with the original start time. After a submitted
 * attempt they show that receipt, unless a reviewer granted a retake: then they
 * open attempt 2 once, and continue it from then on. The invitation row is
 * locked for the decision, so concurrent sign-ins all land on the same attempt.
 */
async function startSession(req: Request) {
  const b = await body<{ token?: string; name?: string; email?: string }>(req);
  const token = typeof b.token === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(b.token) ? b.token : null;
  const name = cleanName(b.name);
  const email = cleanText(b.email, 254).trim().toLowerCase();
  if (!token) throw new HttpError(400, "Missing session key. Reload the page and try again.");
  if (name.length < 2 || name.length > 80) throw new HttpError(400, "Enter your name as it appears on your invitation.");
  if (!EMAIL.test(email)) throw new HttpError(400, "Enter the email address your invitation was sent to.");
  const [{ fails }] = await sql`
    select (select count(*)::int from assess_impl.audit_log where action = 'candidate.entry_refused' and target = ${email} and at > now() - interval '15 minutes')
         + (select count(*)::int from assess.audit_log where action = 'reviewer.login_failed' and target = ${email} and at > now() - interval '15 minutes') as fails`;
  if (fails >= ENTRY_ATTEMPTS) throw new HttpError(429, "Too many attempts with that email. Wait 15 minutes and try again.");

  const reviewer = await reviewerByEmail(email);
  if (reviewer) {
    if (!sameName(name, reviewer.display_name)) await refuseEntry(email, "reviewer email with a different name");
    return reply(req, 200, { next: "password" });
  }
  const [invite] = await sql`select * from assess_impl.invites where email = ${email} and not disabled`;
  if (!invite) await refuseEntry(email, "no invitation for this email");
  if (!sameName(name, invite.name)) await refuseEntry(email, "name does not match the invitation");

  const hash = await sha256(`impl:${token}`);
  const userAgent = cleanText(req.headers.get("user-agent"), 300);
  const { s, grant } = await sql.begin(async (tx) => {
    await tx`select id from assess_impl.invites where id = ${invite.id} for update`;
    const [latest] = await tx`
      select s.*, exists(select 1 from assess_impl.submissions x where x.session_id = s.id) as submitted
      from assess_impl.sessions s where s.invite_id = ${invite.id} order by s.attempt desc limit 1`;
    const [grant] = latest?.submitted
      ? await tx`select g.* from assess_impl.retake_grants g where g.invite_id = ${invite.id}
                 and not exists (select 1 from assess_impl.sessions x where x.retake_grant_id = g.id)`
      : [];
    let s = latest;
    if (!latest || grant) {
      [s] = await tx`
        insert into assess_impl.sessions (token_hash, candidate_label, role, assessment_version, is_test, user_agent, last_seen_at, invite_id, attempt, retake_grant_id)
        values (${hash}, ${invite.name}, ${ROLE}, ${ASSESSMENT_VERSION}, ${invite.is_test}, ${userAgent}, now(), ${invite.id}, ${grant ? Number(latest.attempt) + 1 : 1}, ${grant?.id ?? null})
        on conflict (token_hash) do nothing
        returning *`;
      if (!s) throw new HttpError(409, "This browser key is already in use. Reload the page and try again.");
    }
    await tx`insert into assess_impl.session_keys (token_hash, session_id) values (${hash}, ${s.id}) on conflict (token_hash) do nothing`;
    const [key] = await tx`select session_id from assess_impl.session_keys where token_hash = ${hash}`;
    if (key.session_id !== s.id) throw new HttpError(409, "This browser key is already in use. Reload the page and try again.");
    await tx`update assess_impl.sessions set last_seen_at = now() where id = ${s.id}`;
    return { s, grant: grant as Row | undefined };
  });
  if (s.token_hash !== hash) await audit(`candidate:${s.id}`, "session.continued", s.id, null, { userAgent, attempt: Number(s.attempt) });
  else await audit(`candidate:${s.id}`, "session.started", s.id, null, { invite: invite.email, attempt: Number(s.attempt), ...(grant ? { retakeGrant: grant.id, retakeOf: grant.original_submission_id } : {}) });
  return reply(req, 200, await candidateSession(s));
}

async function getSession(req: Request) {
  const s = await sessionFor(req);
  const [retake] = await sql`select 1 from assess_impl.retake_grants where original_session_id = ${s.id}`;
  if (retake) throw new HttpError(401, RETAKE_OPEN);
  await sql`update assess_impl.sessions set last_seen_at = now() where id = ${s.id}`;
  return reply(req, 200, await candidateSession(s));
}

const PART_IDS = PARTS.map((p) => p.id) as string[];

async function saveDraft(req: Request) {
  const s = await sessionFor(req);
  const b = await body<{ seq?: number; draft?: Record<string, unknown> }>(req);
  await notSubmitted(s.id, "This assessment has already been submitted.");
  const seq = Number(b.seq);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new HttpError(400, "Bad draft sequence.");
  const d = b.draft ?? {};
  const files = (d.files && typeof d.files === "object" ? d.files : {}) as Record<string, unknown>;
  const tri = (d.triage && typeof d.triage === "object" ? d.triage : {}) as Record<string, unknown>;
  const draft = {
    part: PART_IDS.includes(String(d.part)) ? String(d.part) : "1a",
    file: typeof d.file === "string" ? d.file.slice(0, 40) : null,
    files: Object.fromEntries(ALL_FILES.map((n) => [n, typeof files[n] === "string" ? cleanText(files[n], FILE_MAX_CHARS) : STARTER_FILES[n]])),
    triage: Object.fromEntries(TRIAGE.fields.map((f) => [f.id, cleanText(tri[f.id], f.maxChars)])),
    handoff: cleanText(d.handoff, HANDOFF_FIELD.maxChars),
    simSteps: Array.isArray(d.simSteps) ? (d.simSteps as unknown[]).slice(0, 240) : [],
  };
  const rows = await sql`
    update assess_impl.sessions set draft = ${sql.json(draft as never)}, draft_seq = ${seq}, draft_saved_at = now(), last_seen_at = now()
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
    const [row] = await tx`select integrity, exists(select 1 from assess_impl.submissions where session_id = ${s.id}) as submitted from assess_impl.sessions where id = ${s.id} for update`;
    if (row.submitted) return false;
    const merged = mergeIntegrity(sanitizeIntegrity(row.integrity), incoming)!;
    await tx`update assess_impl.sessions set integrity = ${sql.json(merged as never)}, last_seen_at = now() where id = ${s.id}`;
    return true;
  });
  return reply(req, 200, { saved });
}

async function runRoute(req: Request) {
  const s = await sessionFor(req);
  const b = await body<{ part?: string; files?: unknown; clientRunId?: string }>(req);
  const part = RUNNABLE_PARTS.find((p) => p === b.part);
  const runId = typeof b.clientRunId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(b.clientRunId) ? b.clientRunId : null;
  if (!part || !runId) throw new HttpError(400, "A run needs a part (1a, 2a or 2b), its files and a run id.");
  const files = partFiles(part, b.files);

  const [existing] = await sql`select * from assess_impl.run_events where session_id = ${s.id} and client_run_id = ${runId}`;
  if (existing) return reply(req, 200, candidateRun(await settle(existing)));
  await notSubmitted(s.id, "This assessment has already been submitted, so practice runs are closed.");
  const [{ n }] = await sql`select count(*)::int as n from assess_impl.run_events where session_id = ${s.id}`;
  if (n >= MAX_RUNS_PER_SESSION) throw new HttpError(429, "Run limit reached for this session.");
  const [busy] = await sql`select 1 from assess_impl.run_events where session_id = ${s.id} and status = 'running' and requested_at > now() - interval '30 seconds'`;
  if (busy) throw new HttpError(429, "A test run is already in progress. Wait for it to finish.");

  const filesSha = await sha256(JSON.stringify(files));
  const inserted = await sql`
    insert into assess_impl.run_events (session_id, part, client_run_id, files, files_sha256, is_starter)
    values (${s.id}, ${part}, ${runId}, ${sql.json(files)}, ${filesSha}, ${unchangedPart(part, files)})
    on conflict (session_id, client_run_id) do nothing
    returning *`;
  if (!inserted.length) {
    const [again] = await sql`select * from assess_impl.run_events where session_id = ${s.id} and client_run_id = ${runId}`;
    return reply(req, 200, candidateRun(await settle(again)));
  }
  const row = inserted[0];
  try {
    const result = await runPartRemote(part, files);
    const failed = result.checks.filter((c) => !c.passed).map((c) => c.id);
    const [done] = await sql`
      update assess_impl.run_events set status = 'done', checks = ${sql.json(result.checks as never)}, tests = ${result.tests ? sql.json(result.tests as never) : null},
        supplied_passed = ${result.suppliedPassed ?? null}, passed = ${result.passed}, total = ${result.total}, failed_check_ids = ${failed}, completed_at = now()
      where id = ${row.id} returning *`;
    return reply(req, 200, candidateRun(done));
  } catch (e) {
    await sql`update assess_impl.run_events set status = 'error', error = ${String((e as Error).message).slice(0, 500)}, completed_at = now() where id = ${row.id}`;
    throw e instanceof HttpError ? e : new HttpError(503, "The test runner is unavailable. Your work is saved; please try again.");
  }
}

/** A repeated run request waits for the original attempt instead of starting another. */
async function settle(row: Row): Promise<Row> {
  let r = row;
  for (let i = 0; i < 40 && r.status === "running"; i++) {
    await new Promise((res) => setTimeout(res, 500));
    [r] = await sql`select * from assess_impl.run_events where id = ${row.id}`;
  }
  return r;
}

/** Replays the candidate's simulator steps against their branch-edge.js. Only what was tried is recorded. */
async function simulateRoute(req: Request) {
  const s = await sessionFor(req);
  const b = await body<{ files?: unknown; steps?: unknown }>(req);
  await notSubmitted(s.id, "This assessment has already been submitted, so the simulator is closed.");
  const files = partFiles("2b", b.files);
  const steps = Array.isArray(b.steps) ? (b.steps as Row[]) : [];
  const [{ n }] = await sql`select count(*)::int as n from assess_impl.sim_events where session_id = ${s.id}`;
  if (n >= MAX_SIMS_PER_SESSION) throw new HttpError(429, "Simulator limit reached for this session.");
  const snapshot = await runner<Row>({ simulate: true, files, steps });
  const total: Record<string, number> = {};
  const bump = (k: string) => (total[k] = (total[k] ?? 0) + 1);
  for (const st of steps) {
    if (st.op === "internet") bump(st.up ? "internetUp" : "internetDown");
    else if (typeof st.op === "string") bump(st.op);
  }
  // Every replay carries the whole step list, so only what this replay adds to the previous one counts as something the candidate did.
  const [prev] = await sql`select actions from assess_impl.sim_events where session_id = ${s.id} order by id desc limit 1`;
  const before: Record<string, number> = prev?.actions?.total ?? {};
  const added = Object.fromEntries(Object.entries(total).map(([k, v]) => [k, v - (before[k] ?? 0)]).filter(([, v]) => v > 0));
  await sql`insert into assess_impl.sim_events (session_id, steps, actions, files_sha256) values (${s.id}, ${steps.length}, ${sql.json({ total, added })}, ${await sha256(files["branch-edge.js"])})`;
  delete snapshot.elapsedMs;
  return reply(req, 200, snapshot);
}

async function submitRoute(req: Request) {
  await ensureRubric();
  const s = await sessionFor(req);
  const [prior] = await sql`select * from assess_impl.submissions where session_id = ${s.id}`;
  if (prior) return reply(req, 200, { repeated: true, receipt: await candidateReceipt(prior, s.candidate_label) });

  const b = await body<{ files?: unknown; triage?: Record<string, unknown>; handoff?: unknown; clientSubmitId?: string; integrity?: unknown }>(req);
  const given = (b.files && typeof b.files === "object" ? b.files : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const files: Record<string, string> = {};
  for (const name of ALL_FILES) {
    const v = given[name];
    if (typeof v !== "string" || !v.trim()) problems.push(`${name} is empty.`);
    else if (v.length > FILE_MAX_CHARS) problems.push(`${name} is longer than ${FILE_MAX_CHARS.toLocaleString("en-US")} characters.`);
    else files[name] = v;
  }
  const triage = Object.fromEntries(TRIAGE.fields.map((f) => [f.id, cleanText(b.triage?.[f.id], f.maxChars + 1)]));
  for (const f of TRIAGE.fields) {
    if (triage[f.id].trim().length < f.minChars) problems.push(`Level 1 B: "${f.label}" needs at least ${f.minChars} characters.`);
    if (triage[f.id].length > f.maxChars) problems.push(`Level 1 B: "${f.label}" can be at most ${f.maxChars.toLocaleString("en-US")} characters.`);
  }
  const handoff = cleanText(b.handoff, HANDOFF_FIELD.maxChars + 1);
  if (handoff.trim().length < HANDOFF_FIELD.minChars) problems.push(`The handoff needs at least ${HANDOFF_FIELD.minChars} characters.`);
  if (handoff.length > HANDOFF_FIELD.maxChars) problems.push(`The handoff can be at most ${HANDOFF_FIELD.maxChars.toLocaleString("en-US")} characters.`);
  if (problems.length) throw new HttpError(400, problems.join(" "), { problems });

  const pick = (p: RunnablePart) => Object.fromEntries(EDITABLE_FILES[p].map((n) => [n, files[n]]));
  const [r1a, r2a, r2b] = await Promise.all(RUNNABLE_PARTS.map((p) => runPartRemote(p, pick(p))));
  const results = { "1a": r1a, "2a": r2a, "2b": r2b };
  const unchanged = { "1a": unchangedPart("1a", files), "2a": unchangedPart("2a", files), "2b": unchangedPart("2b", files) };
  const runs = (await sql`select part, status, passed, total, failed_check_ids, is_starter, supplied_passed, requested_at, completed_at from assess_impl.run_events where session_id = ${s.id}`).map(toRunRow);
  const sims = (await sql`select at, actions from assess_impl.sim_events where session_id = ${s.id} order by at`).map((x) => ({ at: iso(x.at)!, added: x.actions.added ?? {} }));
  const ba = beforeAfterFrom(runs);
  const tech = technicalScore(results, unchanged, ba);
  const technical = {
    ...tech,
    results: { "1a": r1a.checks, "2a": r2a.checks, "2b": r2b.checks },
    tests: r2a.tests ?? [],
    suppliedPassed: !!r2a.suppliedPassed,
    routingUnchanged: !!r1a.routingUnchanged,
    compileErrors: { "1a": r1a.compileError, "2a": r2a.compileError, "2b": r2b.compileError },
  };
  const [{ now }] = await sql`select now() as now`;
  const timing = timingSummary(iso(s.started_at)!, iso(now)!, runs, sims);
  const cid = typeof b.clientSubmitId === "string" ? b.clientSubmitId.slice(0, 64) : null;
  const integrity = mergeIntegrity(sanitizeIntegrity(s.integrity), sanitizeIntegrity(b.integrity));

  const created = await sql`
    insert into assess_impl.submissions (session_id, receipt_code, client_submit_id, role, assessment_version, rubric_version,
      files, triage, handoff, technical, technical_points, started_at, submitted_at, timing, integrity)
    values (${s.id}, ${receiptCode()}, ${cid}, ${s.role}, ${s.assessment_version}, ${RUBRIC_VERSION},
      ${sql.json(files)}, ${sql.json(triage)}, ${handoff}, ${sql.json(technical as never)}, ${tech.points}, ${s.started_at}, ${now}, ${sql.json(timing as never)},
      ${integrity ? sql.json(integrity as never) : null})
    on conflict (session_id) do nothing
    returning *`;
  if (!created.length) {
    const [orig] = await sql`select * from assess_impl.submissions where session_id = ${s.id}`;
    return reply(req, 200, { repeated: true, receipt: await candidateReceipt(orig, s.candidate_label) });
  }
  const sub = created[0];
  await sql`insert into assess_impl.submission_meta (submission_id, excluded, exclusion_reason, updated_by)
            values (${sub.id}, ${s.is_test}, ${s.is_test ? "Labelled as a setup or test session when it started" : null}, 'system')
            on conflict (submission_id) do nothing`;
  for (const r of RESPONSES) {
    await sql`insert into assess_impl.written_reviews (submission_id, response, source, status, rubric_version, model)
              values (${sub.id}, ${r}, 'model', 'pending', ${RUBRIC_VERSION}, ${GRADING_MODEL})`;
  }
  await audit(`candidate:${s.id}`, "submission.created", sub.id, null, { receipt: sub.receipt_code, technicalPoints: tech.points });
  background(gradeWritten(sub.id, [...RESPONSES], "system"));
  return reply(req, 200, { repeated: false, receipt: await candidateReceipt(sub, s.candidate_label) });
}

const toRunRow = (r: Row): RunRow => ({
  part: String(r.part),
  status: r.status,
  passed: r.passed,
  total: r.total,
  failed_check_ids: r.failed_check_ids ?? [],
  is_starter: !!r.is_starter,
  supplied_passed: r.supplied_passed ?? null,
  requested_at: iso(r.requested_at)!,
  completed_at: iso(r.completed_at),
});

/* ───────────────────────────── written grading ───────────────────────────── */

function factsFor(sub: Row) {
  const t = sub.technical;
  const brief = (p: RunnablePart) => (t.results[p] as Row[]).map((c) => ({ id: c.id, title: c.title, passed: c.passed, actual: c.actual }));
  const hist = (p: RunnablePart) => (sub.timing.parts[p].history as Row[]).map((h) => ({ minute: Math.round(h.offsetSeconds / 60), passed: h.passed, total: h.total, unchangedStarterFiles: h.starter, ...(p === "2a" ? { suppliedLoansCheckPassed: h.suppliedPassed } : {}) }));
  return {
    note: "These are the server's own results for the files the candidate submitted, and their recorded practice runs and simulator use. Treat them as ground truth.",
    starterBaseline: { "1a": "3 of 7 checks (Teller, Accounts, Northgate)", "2a": "1 of 4 checks; the supplied Loans check fails", "2b": "2 of 8 checks (b2, b3)" },
    submitted: {
      "1a": { passed: t.parts["1a"].passed, total: t.parts["1a"].total, sharedRoutingUnchanged: t.routingUnchanged, checks: brief("1a") },
      "2a": { passed: t.parts["2a"].passed, total: t.parts["2a"].total, suppliedLoansCheckPasses: t.suppliedPassed, candidateTests: (t.tests as Row[]).map((x) => ({ name: x.name, passed: x.passed })), checks: brief("2a") },
      "2b": { passed: t.parts["2b"].passed, total: t.parts["2b"].total, checks: brief("2b") },
    },
    beforeAndAfterOnLevel2A: { failingRunRecorded: t.beforeAfter.before, laterPassingRunRecorded: t.beforeAfter.after },
    practiceRuns: { "1a": hist("1a"), "2a": hist("2a"), "2b": hist("2b") },
    simulatorUse: sub.timing.simulator,
    submittedFiles: sub.files,
  };
}

async function gradeWritten(submissionId: string, which: ResponseKey[], actor: string) {
  const [sub] = await sql`select * from assess_impl.submissions where id = ${submissionId}`;
  if (!sub) return;
  const facts = factsFor(sub);
  await Promise.all(
    which.map(async (response) => {
      const text = response === "triage" ? triageAsText(sub.triage) : sub.handoff;
      try {
        const { grade, model } = await gradeWithModel({ response, text, facts });
        await sql`insert into assess_impl.written_reviews (submission_id, response, source, status, rubric_version, criteria, points, model, reviewer)
                  values (${submissionId}, ${response}, 'model', 'complete', ${sub.rubric_version}, ${sql.json(grade as never)}, ${grade.points}, ${model}, ${actor})`;
      } catch (e) {
        await sql`insert into assess_impl.written_reviews (submission_id, response, source, status, rubric_version, model, error, reviewer)
                  values (${submissionId}, ${response}, 'model', 'failed', ${sub.rubric_version}, ${GRADING_MODEL}, ${String((e as Error).message).slice(0, 500)}, ${actor})`;
      }
    }),
  );
}

/* ───────────────────────────── reviewer data ───────────────────────────── */

/** Every retake grant with where it stands: by the submission it follows and by the retake's own submission. */
async function retakeIndex() {
  const grants = await sql`
    select g.*, i.disabled as invite_disabled, osub.receipt_code as original_receipt,
      rs.id as retake_session_id, rs.started_at as retake_started_at, rsub.id as retake_submission_id, rsub.receipt_code as retake_receipt
    from assess_impl.retake_grants g
    join assess_impl.invites i on i.id = g.invite_id
    join assess_impl.submissions osub on osub.id = g.original_submission_id
    left join assess_impl.sessions rs on rs.retake_grant_id = g.id
    left join assess_impl.submissions rsub on rsub.session_id = rs.id`;
  const view = (g: Row) => ({
    grantedBy: g.granted_by,
    grantedAt: iso(g.granted_at),
    reason: g.reason,
    status: g.retake_submission_id ? "submitted" : g.retake_session_id ? "in progress" : "not started",
    startedAt: iso(g.retake_started_at),
    submissionId: g.retake_submission_id ?? null,
    receiptCode: g.retake_receipt ?? null,
    inviteDisabled: !!g.invite_disabled,
  });
  return {
    byOriginal: new Map(grants.map((g) => [g.original_submission_id as string, view(g)])),
    byRetake: new Map(grants.filter((g) => g.retake_submission_id).map((g) => [g.retake_submission_id as string, { submissionId: g.original_submission_id as string, receiptCode: g.original_receipt as string }])),
  };
}

async function loadAll() {
  const subs = await sql`
    select s.*, ses.candidate_label, ses.is_test, ses.attempt, ses.invite_id, coalesce(m.excluded, false) as excluded, m.exclusion_reason
    from assess_impl.submissions s
    join assess_impl.sessions ses on ses.id = s.session_id
    left join assess_impl.submission_meta m on m.submission_id = s.id
    order by s.submitted_at`;
  const retakes = await retakeIndex();
  const reviews = await sql`select distinct on (submission_id, response) * from assess_impl.written_reviews order by submission_id, response, id desc`;
  const adjustments = await sql`select distinct on (submission_id, area) * from assess_impl.adjustments order by submission_id, area, id desc`;
  const latest = new Map<string, Row>();
  for (const r of reviews) latest.set(`${r.submission_id}:${r.response}`, r);
  const adj = new Map<string, Partial<Record<AreaKey, number>>>();
  for (const a of adjustments) adj.set(a.submission_id, { ...(adj.get(a.submission_id) ?? {}), [a.area]: Number(a.points) });

  return subs.map((s) => {
    const written = Object.fromEntries(RESPONSES.map((resp) => {
      const w = latest.get(`${s.id}:${resp}`);
      const complete = w?.status === "complete";
      const raw = complete ? num(w!.points)! : null;
      return [resp, {
        status: complete ? "complete" : "pending",
        detail: w?.status === "failed" ? `Automatic grading failed: ${w.error}` : w?.status === "pending" ? "Automatic grading in progress or queued." : null,
        raw,
        rawMax: WRITTEN_CRITERIA[resp].length * 4,
        points: raw === null ? null : writtenPoints(resp, raw, WRITTEN_CRITERIA[resp].length),
        source: w?.source ?? null,
        reviewer: w?.reviewer ?? null,
        at: iso(w?.created_at),
      }];
    })) as Record<ResponseKey, { status: string; detail: string | null; raw: number | null; rawMax: number; points: number | null; source: string | null; reviewer: string | null; at: string | null }>;
    const score = totals(s.technical, { triage: written.triage.points, handoff: written.handoff.points }, adj.get(s.id) ?? {});
    const attempt = Number(s.attempt);
    const retake = retakes.byOriginal.get(s.id) ?? null;
    return { s, written, score, attempt, retake, retakeOf: retakes.byRetake.get(s.id) ?? null, canGrantRetake: attempt === 1 && !retake };
  });
}

/** Characters each submission added to the starter files. Submissions never change, so the answer is kept. */
const addedBySubmission = new Map<string, number>();
function integrityOf(s: Row) {
  let added = addedBySubmission.get(s.id);
  if (added === undefined) {
    added = ALL_FILES.reduce((n, f) => n + charsAdded(STARTER_FILES[f], (s.files as Record<string, string>)[f] ?? ""), 0);
    addedBySubmission.set(s.id, added);
  }
  return assessIntegrity(sanitizeIntegrity(s.integrity), added);
}

function summaryRow(r: Awaited<ReturnType<typeof loadAll>>[number]) {
  const s = r.s;
  const integrity = integrityOf(s);
  const part = (p: RunnablePart) => ({ points: s.technical.parts[p].points, max: s.technical.parts[p].max, passed: s.technical.parts[p].passed, total: s.technical.parts[p].total, unchanged: s.technical.parts[p].unchanged });
  return {
    id: s.id,
    candidateLabel: s.candidate_label,
    attempt: r.attempt,
    retake: r.retake,
    retakeOf: r.retakeOf,
    canGrantRetake: r.canGrantRetake,
    receiptCode: s.receipt_code,
    submittedAt: iso(s.submitted_at),
    assessmentVersion: s.assessment_version,
    rubricVersion: s.rubric_version,
    isTest: s.is_test,
    excluded: s.excluded,
    exclusionReason: s.exclusion_reason,
    parts: { "1a": part("1a"), "2a": part("2a"), "2b": part("2b") },
    beforeAfter: s.technical.beforeAfter,
    written: r.written,
    areas: r.score.areas,
    total: r.score.total,
    status: s.excluded ? "excluded" : r.score.pending ? "written review pending" : "scored",
    elapsedSeconds: s.timing.elapsedSeconds,
    simulator: s.timing.simulator,
    integrity: { level: integrity.level, flags: integrity.flags.filter((f) => f.strength !== "info").length },
  };
}

/** One row per invitation, showing where its latest attempt stands. */
async function inviteList() {
  const rows = await sql`
    select i.*, ses.id as session_id, ses.started_at, sub.submitted_at
    from assess_impl.invites i
    left join lateral (select * from assess_impl.sessions s where s.invite_id = i.id order by s.attempt desc limit 1) ses on true
    left join assess_impl.submissions sub on sub.session_id = ses.id
    order by i.created_at desc`;
  return rows.map((i) => ({
    id: i.id, name: i.name, email: i.email, isTest: i.is_test, disabled: i.disabled, createdAt: iso(i.created_at), createdBy: i.created_by,
    status: i.submitted_at ? "submitted" : i.session_id ? "in progress" : "not started",
    startedAt: iso(i.started_at), submittedAt: iso(i.submitted_at),
  }));
}

async function overview(req: Request) {
  await reviewerFor(req);
  const rows = await loadAll();
  const inProgress = await sql`
    select ses.id, ses.candidate_label, ses.is_test, ses.attempt, ses.started_at, ses.last_seen_at, ses.draft_saved_at,
      (select count(*)::int from assess_impl.run_events r where r.session_id = ses.id) as runs,
      (select count(*)::int from assess_impl.sim_events e where e.session_id = ses.id) as sims
    from assess_impl.sessions ses
    where not exists (select 1 from assess_impl.submissions s where s.session_id = ses.id)
    order by ses.started_at desc limit 200`;
  return reply(req, 200, {
    rubricVersion: RUBRIC_VERSION,
    areas: rubricDefinition().areas,
    submissions: rows.map(summaryRow),
    invites: await inviteList(),
    inProgress: inProgress.map((p) => ({ id: p.id, candidateLabel: p.candidate_label, isTest: p.is_test, attempt: Number(p.attempt), startedAt: iso(p.started_at), lastSeenAt: iso(p.last_seen_at), draftSavedAt: iso(p.draft_saved_at), runs: p.runs, sims: p.sims })),
  });
}

async function submissionDetail(req: Request, id: string) {
  await reviewerFor(req);
  const rows = await loadAll();
  const r = rows.find((x) => x.s.id === id);
  if (!r) throw new HttpError(404, "Submission not found.");
  const s = r.s;
  const reviews = await sql`select * from assess_impl.written_reviews where submission_id = ${id} order by id`;
  const adjustments = await sql`select * from assess_impl.adjustments where submission_id = ${id} order by id`;
  const auditRows = await sql`select * from assess_impl.audit_log where target = ${id} order by id`;
  const runs = await sql`select part, client_run_id, status, passed, total, failed_check_ids, is_starter, supplied_passed, requested_at from assess_impl.run_events where session_id = ${s.session_id} order by requested_at`;
  const sims = await sql`select steps, actions, at from assess_impl.sim_events where session_id = ${s.session_id} order by at`;
  return reply(req, 200, {
    ...summaryRow(r),
    files: s.files,
    starterFiles: STARTER_FILES,
    triage: s.triage,
    triageFields: TRIAGE.fields.map((f) => ({ id: f.id, label: f.label })),
    handoff: s.handoff,
    technicalDetail: s.technical,
    timingDetail: s.timing,
    integrityDetail: { ...integrityOf(s), counts: sanitizeIntegrity(s.integrity) },
    runs: runs.map((x) => ({ part: x.part, status: x.status, passed: x.passed, total: x.total, failed: x.failed_check_ids, starter: x.is_starter, suppliedPassed: x.supplied_passed, at: iso(x.requested_at) })),
    sims: sims.map((x) => ({ steps: x.steps, actions: x.actions.added ?? {}, at: iso(x.at) })),
    writtenHistory: reviews.map((w) => ({ id: Number(w.id), response: w.response, source: w.source, status: w.status, points: num(w.points), criteria: w.criteria, model: w.model, error: w.error, reviewer: w.reviewer, reason: w.reason, at: iso(w.created_at) })),
    adjustmentHistory: adjustments.map((a) => ({ area: a.area, points: Number(a.points), reason: a.reason, reviewer: a.reviewer, at: iso(a.created_at) })),
    criteria: WRITTEN_CRITERIA,
    adjustmentLimit: ADJUSTMENT_LIMIT,
    audit: auditRows.map((a) => ({ actor: a.actor, action: a.action, before: a.before, after: a.after, reason: a.reason, at: iso(a.at) })),
  });
}

async function saveWrittenGrade(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ response?: string; criteria?: unknown[]; reason?: string }>(req);
  const response = RESPONSES.find((x) => x === b.response);
  if (!response) throw new HttpError(400, "Choose the triage or the handoff.");
  const [sub] = await sql`select * from assess_impl.submissions where id = ${id}`;
  if (!sub) throw new HttpError(404, "Submission not found.");
  let grade;
  try {
    grade = validateManualGrade(response, response === "triage" ? triageAsText(sub.triage) : sub.handoff, { criteria: b.criteria });
  } catch (e) {
    throw new HttpError(400, `Every criterion needs a whole-number score from 0 to 4 (${(e as Error).message}).`);
  }
  const [prev] = await sql`select * from assess_impl.written_reviews where submission_id = ${id} and response = ${response} order by id desc limit 1`;
  const reason = cleanText(b.reason, 1000).trim() || null;
  await sql`insert into assess_impl.written_reviews (submission_id, response, source, status, rubric_version, criteria, points, reviewer, reason)
            values (${id}, ${response}, 'reviewer', 'complete', ${sub.rubric_version}, ${sql.json(grade as never)}, ${grade.points}, ${who.email}, ${reason})`;
  await audit(who.email, "written.graded", id, prev ? { response, status: prev.status, points: num(prev.points), source: prev.source } : null, { response, points: grade.points, criteria: grade.criteria.map((c) => ({ key: c.key, points: c.points })) }, reason);
  return submissionDetail(req, id);
}

async function regrade(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ responses?: string[] }>(req);
  const which = (Array.isArray(b.responses) ? b.responses : [...RESPONSES]).filter((x): x is ResponseKey => (RESPONSES as readonly string[]).includes(x));
  const [sub] = await sql`select rubric_version from assess_impl.submissions where id = ${id}`;
  if (!sub || !which.length) throw new HttpError(404, "Submission not found.");
  for (const r of which) {
    await sql`insert into assess_impl.written_reviews (submission_id, response, source, status, rubric_version, model, reviewer)
              values (${id}, ${r}, 'model', 'pending', ${sub.rubric_version}, ${GRADING_MODEL}, ${who.email})`;
  }
  await audit(who.email, "written.regrade_requested", id, null, { responses: which });
  background(gradeWritten(id, which, who.email));
  return reply(req, 202, { queued: which });
}

/** Reviewer credit for reasoning the checks could not see: bounded per area, always with a reason. */
async function saveAdjustment(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ area?: string; points?: unknown; reason?: string }>(req);
  const area = AREA_KEYS.find((a) => a === b.area);
  const points = typeof b.points === "string" ? Number(b.points) : b.points;
  const reason = cleanText(b.reason, 1000).trim();
  if (!area) throw new HttpError(400, "Choose an area.");
  if (typeof points !== "number" || !Number.isFinite(points) || Math.abs(points) > ADJUSTMENT_LIMIT || round1(points) !== points) {
    throw new HttpError(400, `An adjustment is between -${ADJUSTMENT_LIMIT} and ${ADJUSTMENT_LIMIT} points, in steps of 0.1.`);
  }
  if (reason.length < 10) throw new HttpError(400, "Say why, in at least 10 characters: the candidate and other reviewers rely on the reason.");
  const [sub] = await sql`select 1 from assess_impl.submissions where id = ${id}`;
  if (!sub) throw new HttpError(404, "Submission not found.");
  const [prev] = await sql`select points from assess_impl.adjustments where submission_id = ${id} and area = ${area} order by id desc limit 1`;
  await sql`insert into assess_impl.adjustments (submission_id, area, points, reason, reviewer) values (${id}, ${area}, ${points}, ${reason}, ${who.email})`;
  await audit(who.email, "area.adjusted", id, prev ? { area, points: Number(prev.points) } : null, { area, points }, reason);
  return submissionDetail(req, id);
}

async function saveMeta(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ excluded?: boolean; exclusionReason?: string; reason?: string }>(req);
  const [sub] = await sql`select id from assess_impl.submissions where id = ${id}`;
  if (!sub) throw new HttpError(404, "Submission not found.");
  const [before] = await sql`select excluded, exclusion_reason from assess_impl.submission_meta where submission_id = ${id}`;
  const excluded = typeof b.excluded === "boolean" ? b.excluded : before?.excluded ?? false;
  const exclusionReason = excluded ? cleanText(b.exclusionReason ?? before?.exclusion_reason ?? "", 300).trim() || "Excluded by reviewer" : null;
  await sql`insert into assess_impl.submission_meta (submission_id, excluded, exclusion_reason, updated_at, updated_by)
            values (${id}, ${excluded}, ${exclusionReason}, now(), ${who.email})
            on conflict (submission_id) do update set excluded = excluded.excluded, exclusion_reason = excluded.exclusion_reason, updated_at = now(), updated_by = excluded.updated_by`;
  await audit(who.email, "submission.meta_changed", id, before ?? null, { excluded, exclusionReason }, cleanText(b.reason, 500) || null);
  return submissionDetail(req, id);
}

/**
 * Gives the candidate of a submitted first attempt one more attempt. Repeating
 * the request (a retry or a second click) finds the grant already there and
 * adds nothing. Attempt 1 is not touched; the candidate's next sign-in opens
 * attempt 2.
 */
async function grantRetake(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ reason?: string }>(req);
  const reason = cleanText(b.reason, 1000).trim();
  if (reason.length < 10) throw new HttpError(400, "Say why, in at least 10 characters: it stays on the record beside both attempts.");
  const [sub] = await sql`
    select x.id, x.session_id, ses.invite_id, ses.attempt, i.email
    from assess_impl.submissions x
    join assess_impl.sessions ses on ses.id = x.session_id
    join assess_impl.invites i on i.id = ses.invite_id
    where x.id = ${id}`;
  if (!sub) throw new HttpError(404, "Submission not found.");
  if (Number(sub.attempt) !== 1) throw new HttpError(409, "This is already the retake. A candidate gets one retake at most.");
  const created = await sql`
    insert into assess_impl.retake_grants (invite_id, original_session_id, original_submission_id, granted_by, reason)
    values (${sub.invite_id}, ${sub.session_id}, ${sub.id}, ${who.email}, ${reason})
    on conflict do nothing
    returning id`;
  if (created.length) {
    await audit(who.email, "retake.granted", id, null, { grant: created[0].id, invite: sub.email, attempt: 2 }, reason);
  } else {
    const [existing] = await sql`select original_submission_id from assess_impl.retake_grants where invite_id = ${sub.invite_id}`;
    if (existing.original_submission_id !== id) throw new HttpError(409, "This candidate already has a retake.");
  }
  return submissionDetail(req, id);
}

async function saveInvite(req: Request) {
  const who = await reviewerFor(req);
  const b = await body<{ name?: string; email?: string }>(req);
  const name = cleanName(b.name);
  const email = cleanText(b.email, 254).trim().toLowerCase();
  if (name.length < 2 || name.length > 80) throw new HttpError(400, "Enter the candidate's full name (2 to 80 characters).");
  if (!EMAIL.test(email)) throw new HttpError(400, "Enter a valid email address.");
  const [isReviewer] = await sql`select 1 from assess.reviewers where email = ${email}`;
  if (isReviewer) throw new HttpError(400, "That email belongs to a reviewer account.");
  const [before] = await sql`select name, email, disabled from assess_impl.invites where email = ${email}`;
  await sql`
    insert into assess_impl.invites (email, name, is_test, created_by)
    values (${email}, ${name}, ${looksLikeTest(name, email)}, ${who.email})
    on conflict (email) do update set name = excluded.name, disabled = false, updated_at = now()`;
  await audit(who.email, before ? "invite.updated" : "invite.created", email, before ?? null, { name, email });
  return reply(req, 200, { invites: await inviteList() });
}

async function setInviteDisabled(req: Request, id: string) {
  const who = await reviewerFor(req);
  const b = await body<{ disabled?: boolean }>(req);
  if (typeof b.disabled !== "boolean") throw new HttpError(400, "Say whether the invitation is turned off.");
  const [before] = await sql`select email, disabled from assess_impl.invites where id = ${id}`;
  if (!before) throw new HttpError(404, "Invitation not found.");
  await sql`update assess_impl.invites set disabled = ${b.disabled}, updated_at = now() where id = ${id}`;
  await audit(who.email, b.disabled ? "invite.disabled" : "invite.enabled", before.email, { disabled: before.disabled }, { disabled: b.disabled });
  return reply(req, 200, { invites: await inviteList() });
}

async function auditRoute(req: Request) {
  await reviewerFor(req);
  const rows = await sql`select * from assess_impl.audit_log where action <> 'candidate.entry_refused' order by id desc limit 300`;
  return reply(req, 200, { entries: rows.map((a) => ({ actor: a.actor, action: a.action, target: a.target, before: a.before, after: a.after, reason: a.reason, at: iso(a.at) })) });
}

const IMPL_INTEGRITY_GUIDE = {
  ...INTEGRITY_GUIDE,
  flagged: INTEGRITY_GUIDE.flagged.map((f) => f.replace(/The reference answers add about \d+ characters in total\./, "The reference answers add about 900 characters across the five editable files.")),
};

/* ───────────────────────────── router ───────────────────────────── */

serve(async (req, path) => {
  const m = (method: string, pattern: RegExp): RegExpExecArray | null => (req.method === method ? pattern.exec(path) : null);
  let hit: RegExpExecArray | null;
  if (m("GET", /^\/content$/)) return reply(req, 200, publicContent(), { "Cache-Control": "public, max-age=120" });
  if (m("POST", /^\/session\/start$/)) return await startSession(req);
  if (m("GET", /^\/session$/)) return await getSession(req);
  if (m("PUT", /^\/session\/draft$/)) return await saveDraft(req);
  if (m("PUT", /^\/session\/integrity$/)) return await saveIntegrity(req);
  if (m("POST", /^\/run$/)) return await runRoute(req);
  if (m("POST", /^\/simulate$/)) return await simulateRoute(req);
  if (m("POST", /^\/submit$/)) return await submitRoute(req);

  if (m("POST", /^\/review\/login$/)) return await login(req);
  if (m("POST", /^\/review\/setup$/)) return await setupPassword(req);
  if (m("POST", /^\/review\/logout$/)) return await logout(req);
  if (m("GET", /^\/review\/me$/)) return await me(req);
  if (m("GET", /^\/review\/overview$/)) return await overview(req);
  if ((hit = m("GET", /^\/review\/submissions\/([0-9a-f-]{36})$/))) return await submissionDetail(req, hit[1]);
  if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/written$/))) return await saveWrittenGrade(req, hit[1]);
  if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/regrade$/))) return await regrade(req, hit[1]);
  if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/adjust$/))) return await saveAdjustment(req, hit[1]);
  if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/meta$/))) return await saveMeta(req, hit[1]);
  if ((hit = m("POST", /^\/review\/submissions\/([0-9a-f-]{36})\/retake$/))) return await grantRetake(req, hit[1]);
  if (m("GET", /^\/review\/audit$/)) return await auditRoute(req);
  if (m("POST", /^\/review\/invites$/)) return await saveInvite(req);
  if ((hit = m("POST", /^\/review\/invites\/([0-9a-f-]{36})$/))) return await setInviteDisabled(req, hit[1]);
  if (m("GET", /^\/review\/answer-key$/)) {
    await reviewerFor(req);
    return reply(req, 200, { answerKey: ANSWER_KEY, rubric: rubricDefinition(), integrity: IMPL_INTEGRITY_GUIDE, parts: PARTS.map((p) => ({ id: p.id, label: p.label, title: p.title, checks: p.checks })) });
  }
  return null;
}, /^.*?\/assess-impl-api/);
