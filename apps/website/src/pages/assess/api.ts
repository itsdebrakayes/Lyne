/**
 * Clients for the DKS Technologies assessment APIs (Supabase Edge Functions
 * `assess-api` for QA & Reliability, `assess-impl-api` for Software
 * Implementation Specialist). The candidate pages and reviewer dashboards talk to
 * them; none holds any grading logic. Everything authoritative happens on the
 * server. Reviewer accounts and sessions are shared by both.
 */

/** Where the reviewer's session token lives: this tab only, gone when it closes. */
const REVIEW_TOKEN_KEY = 'dkt-review-token';
export function readReviewToken(): string | null {
  try { return sessionStorage.getItem(REVIEW_TOKEN_KEY); } catch { return null; }
}
export function writeReviewToken(t: string | null) {
  try {
    if (t) sessionStorage.setItem(REVIEW_TOKEN_KEY, t);
    else sessionStorage.removeItem(REVIEW_TOKEN_KEY);
  } catch {
    /* Storage blocked: the reviewer signs in again on the next visit. */
  }
}

export const ASSESS_API = (
  (import.meta.env.VITE_ASSESS_API_URL as string | undefined) ||
  'https://edavcmrruwxnmzktvwoz.supabase.co/functions/v1/assess-api'
).replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export type ApiMethod = 'GET' | 'POST' | 'PUT';
export type ApiOptions = { body?: unknown; token?: string | null; keepalive?: boolean; signal?: AbortSignal };
export type Api = <T>(method: ApiMethod, path: string, opts?: ApiOptions) => Promise<T>;

/** A client for one assessment backend. Each assessment has its own function and base URL. */
export function createApi(base: string): Api {
  return async function call<T>(method: ApiMethod, path: string, opts: ApiOptions = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(base + path, {
        method,
        headers: {
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        keepalive: opts.keepalive,
        signal: opts.signal,
        cache: 'no-store',
      });
    } catch {
      throw new ApiError(0, 'Could not reach the assessment server. Check your connection; your work is kept on this device.');
    }
    const text = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) throw new ApiError(res.status, String(data?.error ?? `Request failed (${res.status}).`), data ?? {});
    return data as T;
  };
}

export const api = createApi(ASSESS_API);

/** URL-safe random id. 32 bytes gives a 43-character session key. */
export function randomId(bytes = 16): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* ───────────── public content ───────────── */

export type EvidencePanel = {
  id: string;
  title: string;
  kind: 'reports' | 'trace' | 'table' | 'code' | 'notes';
  rows?: string[][];
  columns?: string[];
  lines?: string[];
  code?: string;
};

export type PublicCheck = { id: string; title: string; description: string };

export type PublicLevel = {
  id: 1 | 2;
  title: string;
  tagline: string;
  problem: string[];
  task: string[];
  target?: string;
  evidence: EvidencePanel[];
  commands: { signature: string; meaning: string }[];
  entry: string[];
  starterCode: string;
  checks: PublicCheck[];
};

export type WrittenKey = 'qa_notes' | 'runbook';

export type WrittenPrompt = {
  id: WrittenKey;
  title: string;
  prompt: string;
  expectations: string[];
  placeholder: string;
};

export type PublicContent = {
  assessmentVersion: string;
  role: string;
  roleTitle: string;
  suggestedMinutes: number;
  levels: PublicLevel[];
  written: WrittenPrompt[];
  writtenLimits: { minChars: number; maxChars: number };
};

/* ───────────── candidate session ───────────── */

export type Probes = { late: number | null; missing: number | null; baseline: number; target: number; records: number };

export type CheckView = {
  id: string;
  title: string;
  passed: boolean;
  expected: string;
  actual: string;
  notes: string[];
  logs: string[];
  probes: Probes | null;
};

export type RunView = {
  runId: string;
  level: 1 | 2;
  status: 'running' | 'done' | 'error';
  passed: number | null;
  total: number | null;
  ranAt: string | null;
  error: string | null;
  checks: CheckView[];
};

export type Receipt = {
  receiptCode: string;
  submittedAt: string;
  candidateLabel: string;
  organisation: string;
  assessment: string;
  message: string;
  received: { item: string; detail: string; fingerprint: string }[];
};

export type Draft = {
  level: 1 | 2;
  view: string;
  code1: string;
  code2: string;
  qaNotes: string;
  runbook: string;
};

export type SessionView = {
  candidateLabel: string;
  startedAt: string;
  serverNow: string;
  submitted: boolean;
  receipt: Receipt | null;
  draft: Partial<Draft>;
  draftSeq: number;
  draftSavedAt: string | null;
  lastRuns: Record<string, RunView>;
  runCounts: Record<string, number>;
  integrity?: IntegrityCounts | null;
};

/* ───────────── input integrity ───────────── */

/** Running count, mean and sum of squared deviations (Welford), plus how many values fell under the "fast" line. */
export type Moments = { n: number; mean: number; m2: number; fast: number };

export type IntegrityCounts = {
  v: 1;
  pasteBlocked: number;
  dropBlocked: number;
  copyBlocked: number;
  bulkInserts: number;
  keylessInputs: number;
  untrusted: number;
  /** Non-space character keys pressed inside an editable code editor, repeats included. */
  editorKeys: number;
  /** Characters inserted by pasting text copied from the candidate's own code. */
  ownPasteChars: number;
  keys: Moments;
  holds: Moments;
  pointer: { moves: number; jumps: number; clicks: number; coldClicks: number };
  samples: { t: number; kind: string; detail: string }[];
};

export type IntegrityLevel = 'clear' | 'review' | 'strong' | 'unrecorded';

export type IntegrityFlag = { key: string; strength: 'strong' | 'review' | 'info'; label: string; detail: string };

export type IntegritySummary = {
  level: IntegrityLevel;
  flags: IntegrityFlag[];
  stats: {
    editorKeys: number;
    ownPasteChars: number;
    codeAdded: number | null;
    keys: number;
    meanGapMs: number | null;
    gapVariation: number | null;
    fastGapShare: number | null;
    meanHoldMs: number | null;
    fastHoldShare: number | null;
    clicks: number;
    coldClickShare: number | null;
    pointerMoves: number;
    pointerJumps: number;
  } | null;
};

/* ───────────── reviewer ───────────── */

export type WrittenSummary = {
  status: 'complete' | 'pending';
  detail: string | null;
  points: number | null;
  source: 'model' | 'reviewer' | null;
  reviewer: string | null;
  at: string | null;
};

export type CurveView = {
  id: string;
  raw: number | null;
  cohortMean: number | null;
  cohortSize: number;
  adjustment: number | null;
  curved: number | null;
  status: 'pending' | 'excluded' | 'solo' | 'curved';
  note: string;
  provisional: boolean;
};

export type LevelTiming = { practiceRuns: number; runsWithAFailedCheck: number; firstFullPassSeconds: number | null };

export type SubmissionSummary = {
  id: string;
  candidateLabel: string;
  receiptCode: string;
  submittedAt: string;
  role: string;
  assessmentVersion: string;
  rubricVersion: string;
  round: string;
  cohortKey: string;
  isTest: boolean;
  excluded: boolean;
  exclusionReason: string | null;
  technical: {
    points: number;
    level1: { points: number; max: number; passed: number; total: number };
    level2: { points: number; max: number; passed: number; total: number };
  };
  written: Record<WrittenKey, WrittenSummary>;
  raw: number | null;
  status: 'excluded' | 'written review pending' | 'final' | 'provisional';
  curve: CurveView | null;
  cohortFinalized: boolean;
  timing: { elapsedSeconds: number; level1: LevelTiming; level2: LevelTiming };
  integrity: { level: IntegrityLevel; flags: number };
};

export type CohortSummary = {
  key: string;
  role: string;
  assessmentVersion: string;
  round: string;
  finalizedAt: string | null;
  finalizedBy: string | null;
  included: number;
  graded: number;
  pending: string[];
  excluded: number;
  mean: number | null;
};

export type Invite = {
  id: string;
  name: string;
  email: string;
  isTest: boolean;
  disabled: boolean;
  createdAt: string;
  createdBy: string;
  status: 'not started' | 'in progress' | 'submitted';
  startedAt: string | null;
  submittedAt: string | null;
};

/** What the entry form gets back: a candidate session, or a request for the reviewer's password. */
export type EntryResponse = SessionView | { next: 'password' };

export type Overview = {
  rubricVersion: string;
  curve: { factor: number; description: string };
  submissions: SubmissionSummary[];
  cohorts: CohortSummary[];
  inProgress: { id: string; candidateLabel: string; isTest: boolean; startedAt: string; lastSeenAt: string | null; draftSavedAt: string | null; runs: number }[];
  invites: Invite[];
};

export type CriterionGrade = { key: string; title: string; points: number; excerpt: string; excerptVerified: boolean; rationale: string };

export type WrittenGradeRecord = {
  id: number;
  response: WrittenKey;
  source: 'model' | 'reviewer';
  status: 'pending' | 'complete' | 'failed';
  points: number | null;
  criteria: { criteria: CriterionGrade[]; points: number; summary: string } | null;
  model: string | null;
  error: string | null;
  reviewer: string | null;
  reason: string | null;
  at: string;
};

export type TechnicalCheck = {
  id: string;
  title: string;
  passed: boolean;
  weight: number;
  points: number;
};

export type TechnicalLevelDetail = {
  checks: TechnicalCheck[];
  points: number;
  max: number;
  passed: number;
  total: number;
  results: { id: string; title: string; passed: boolean; expected: string; actual: string; notes: string[]; logs: string[]; probes?: Probes }[];
};

export type LevelTimingDetail = {
  practiceRuns: number;
  runsWithAFailedCheck: number;
  totalFailedChecks: number;
  starterBaselineRuns: number;
  failedCheckCounts: Record<string, number>;
  firstFullPassSeconds: number | null;
  history: { at: string; offsetSeconds: number; passed: number | null; total: number | null; failed: string[]; starter: boolean }[];
};

export type AuditEntry = { actor: string; action: string; target?: string | null; before: unknown; after: unknown; reason: string | null; at: string };

export type SubmissionDetail = SubmissionSummary & {
  code: { level1: string; level2: string };
  text: Record<WrittenKey, string>;
  technicalDetail: { level1: TechnicalLevelDetail; level2: TechnicalLevelDetail; points: number; max: number };
  timingDetail: { startedAt: string; submittedAt: string; elapsedSeconds: number; note: string; level1: LevelTimingDetail; level2: LevelTimingDetail };
  runs: { level: number; status: string; passed: number | null; total: number | null; failed: string[] | null; starter: boolean; at: string }[];
  writtenHistory: WrittenGradeRecord[];
  criteria: Record<WrittenKey, { key: string; title: string; lookFor: string }[]>;
  audit: AuditEntry[];
  cohort: CohortSummary | null;
  integrityDetail: IntegritySummary & { counts: IntegrityCounts | null };
};

export type AnswerKeyResponse = {
  answerKey: {
    title: string;
    levels: {
      level: number;
      rootCause: string;
      notTheCause?: string;
      referenceSolution: string;
      whyItWorks: string;
      starterBaseline: string;
      commonWrongFixes: { fix: string; result: string }[];
      productionCaveat: string;
    }[];
    technicalTotals: string;
    strongWritten: Record<WrittenKey, string[]>;
    interviewFollowUps: string[];
  };
  rubric: {
    version: string;
    technical: { maxPoints: number; weights: Record<string, Record<string, number>>; level1Max: number; level2Max: number };
    written: { maxPointsPerResponse: number; scale: string; anchors: Record<string, string>; criteria: Record<WrittenKey, { key: string; title: string; lookFor: string }[]> };
    curve: { factor: number; description: string };
  };
  integrity: { summary: string; enforced: string[]; flagged: string[]; limits: string };
  levels: { id: number; title: string; checks: PublicCheck[] }[];
};

/* ───────────── formatting ───────────── */

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function minutes(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m ${String(seconds % 60).padStart(2, '0')}s`;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function timeOfDay(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
