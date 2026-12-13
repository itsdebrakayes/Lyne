/**
 * Client and types for the Software Implementation Specialist assessment
 * (Supabase Edge Function `assess-impl-api`). Kept apart from the QA
 * assessment's backend; only the reviewer sign-in is shared.
 */
import { createApi, type AuditEntry, type CriterionGrade, type IntegrityCounts, type IntegrityLevel, type IntegritySummary, type Invite, type Receipt } from '../api';

export const IMPL_API = (
  (import.meta.env.VITE_ASSESS_IMPL_API_URL as string | undefined) ||
  'https://edavcmrruwxnmzktvwoz.supabase.co/functions/v1/assess-impl-api'
).replace(/\/$/, '');

export const implApi = createApi(IMPL_API);

/* ───────────── public content ───────────── */

export type PartId = '1a' | '1b' | '2a' | '2b' | 'handoff';
export type RunnablePart = '1a' | '2a' | '2b';
export const RUNNABLE: RunnablePart[] = ['1a', '2a', '2b'];

export type PublicCheck = { id: string; title: string; description: string };
export type EvidencePanel = {
  id: string;
  title: string;
  kind: 'reports' | 'trace' | 'table' | 'code' | 'notes';
  intro?: string;
  rows?: string[][];
  columns?: string[];
  lines?: string[];
  code?: string;
};
export type PublicFile = { name: string; editable: boolean; description: string; starter: string };
export type WrittenField = { id: string; label: string; hint: string; minChars: number; maxChars: number; placeholder: string };

export type PublicPart = {
  id: PartId;
  level: 1 | 2 | 3;
  label: string;
  title: string;
  minutes: number;
  tagline: string;
  situation: string[];
  task: string[];
  evidence: EvidencePanel[];
  files: PublicFile[];
  commands: { signature: string; meaning: string }[];
  checks: PublicCheck[];
  written?: { prompt: string; expectations: string[]; fields: WrittenField[] };
  simulator?: boolean;
};

export type SimService = 'teller' | 'loans' | 'accounts';

export type ImplContent = {
  assessmentVersion: string;
  role: string;
  roleTitle: string;
  suggestedMinutes: number;
  story: { organisation: string; branch: string; previousBranch: string; summary: string[] };
  parts: PublicPart[];
  simulator: { services: SimService[]; counters: number[]; maxSteps: number };
};

/* ───────────── simulator ───────────── */

export type SimStep =
  | { op: 'internet'; up: boolean }
  | { op: 'wait'; seconds: number }
  | { op: 'join'; service: SimService }
  | { op: 'call'; counter: number }
  | { op: 'complete'; counter: number }
  | { op: 'restart' };

export type SimServer = 'cloud' | 'edge' | 'unknown';

export type SimSnapshot = {
  clock: string;
  internet: boolean;
  mode: 'cloud' | 'local';
  okStreak: number;
  failStreak: number;
  devices: { id: string; kind: string; endpoint: string | null; server: SimServer; working: boolean }[];
  display: { status: 'live' | 'reconnecting' | 'blank'; source: SimServer | null; lines: string[] };
  queue: { server: 'cloud' | 'hs-edge'; waiting: string[]; called: string[]; done: string[] };
  edgeStore: { tickets: number; diskKeys: number };
  outbox: { id: string; type: string; ticketId: string }[];
  cloud: { records: { cloudId: string; eventId: string; type: string; ticketId: string }[]; duplicates: string[] };
  texts: { sent: string[]; held: string[]; paused: string[] };
  timeline: { at: string; kind: 'platform' | 'device' | 'code' | 'error' | 'cloud' | 'text'; text: string }[];
  compileError: string | null;
  stepsRun: number;
};

/* ───────────── candidate session ───────────── */

export type ImplCheck = { id: string; title: string; passed: boolean; expected: string; actual: string; notes: string[]; logs: string[] };
export type ImplTest = { name: string; passed: boolean; error: string | null; logs: string[] };

export type ImplRun = {
  runId: string;
  part: RunnablePart;
  status: 'running' | 'done' | 'error';
  passed: number | null;
  total: number | null;
  ranAt: string | null;
  error: string | null;
  suppliedPassed: boolean | null;
  checks: ImplCheck[];
  tests: ImplTest[];
};

export type ImplDraft = {
  part: PartId;
  file: string | null;
  files: Record<string, string>;
  triage: Record<string, string>;
  handoff: string;
  simSteps: SimStep[];
};

export type BeforeAfter = { before: boolean; after: boolean };

export type ImplSession = {
  candidateLabel: string;
  startedAt: string;
  serverNow: string;
  submitted: boolean;
  receipt: Receipt | null;
  draft: Partial<ImplDraft>;
  draftSeq: number;
  draftSavedAt: string | null;
  lastRuns: Record<string, ImplRun>;
  runCounts: Record<string, number>;
  beforeAfter: BeforeAfter;
  integrity?: IntegrityCounts | null;
};

export type ImplEntryResponse = ImplSession | { next: 'password' };

/* ───────────── reviewer ───────────── */

export type AreaKey = 'setup' | 'incident' | 'continuity' | 'handoff';
export const AREA_KEYS: AreaKey[] = ['setup', 'incident', 'continuity', 'handoff'];
export type ResponseKey = 'triage' | 'handoff';

export type AreaScore = { title: string; max: number; base: number | null; adjustment: number; points: number | null };

export type WrittenSummary = {
  status: 'complete' | 'pending';
  detail: string | null;
  raw: number | null;
  rawMax: number;
  points: number | null;
  source: 'model' | 'reviewer' | null;
  reviewer: string | null;
  at: string | null;
};

export type PartSummary = { points: number; max: number; passed: number; total: number; unchanged: boolean };

export type SimulatorUse = { runs: number; internetDrops: number; internetRestores: number; restarts: number; serviceActions: number; firstUseSeconds: number | null };

/** A reviewer's grant of one more attempt, seen from the attempt it follows. */
export type ImplRetake = {
  grantedBy: string;
  grantedAt: string;
  reason: string;
  status: 'not started' | 'in progress' | 'submitted';
  startedAt: string | null;
  submissionId: string | null;
  receiptCode: string | null;
  inviteDisabled: boolean;
};

export type ImplSubmissionSummary = {
  id: string;
  candidateLabel: string;
  attempt: number;
  retake: ImplRetake | null;
  retakeOf: { submissionId: string; receiptCode: string } | null;
  canGrantRetake: boolean;
  receiptCode: string;
  submittedAt: string;
  assessmentVersion: string;
  rubricVersion: string;
  isTest: boolean;
  excluded: boolean;
  exclusionReason: string | null;
  parts: Record<RunnablePart, PartSummary>;
  beforeAfter: BeforeAfter & { points: number; max: number };
  written: Record<ResponseKey, WrittenSummary>;
  areas: Record<AreaKey, AreaScore>;
  total: number | null;
  status: 'excluded' | 'written review pending' | 'scored';
  elapsedSeconds: number | null;
  simulator: SimulatorUse;
  integrity: { level: IntegrityLevel; flags: number };
};

export type ImplOverview = {
  rubricVersion: string;
  areas: Record<AreaKey, { title: string; max: number; from: string }>;
  submissions: ImplSubmissionSummary[];
  invites: Invite[];
  inProgress: { id: string; candidateLabel: string; isTest: boolean; attempt: number; startedAt: string; lastSeenAt: string | null; draftSavedAt: string | null; runs: number; sims: number }[];
};

export type ScoredCheck = { id: string; title: string; passed: boolean; earned: number; weight: number; points: number };
export type PartTiming = {
  runs: number;
  runsWithAFailedCheck: number;
  starterBaselineRuns: number;
  firstRunSeconds: number | null;
  firstFullPassSeconds: number | null;
  history: { offsetSeconds: number; passed: number | null; total: number | null; failed: string[]; starter: boolean; suppliedPassed: boolean | null }[];
};

export type ImplGradeRecord = {
  id: number;
  response: ResponseKey;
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

export type ImplSubmissionDetail = ImplSubmissionSummary & {
  files: Record<string, string>;
  starterFiles: Record<string, string>;
  triage: Record<string, string>;
  triageFields: { id: string; label: string }[];
  handoff: string;
  technicalDetail: {
    parts: Record<RunnablePart, PartSummary & { checks: ScoredCheck[] }>;
    beforeAfter: BeforeAfter & { points: number; max: number };
    results: Record<RunnablePart, ImplCheck[]>;
    tests: ImplTest[];
    suppliedPassed: boolean;
    routingUnchanged: boolean;
    compileErrors: Record<RunnablePart, string | null>;
  };
  timingDetail: { startedAt: string; submittedAt: string; elapsedSeconds: number; note: string; parts: Record<RunnablePart, PartTiming>; simulator: SimulatorUse };
  integrityDetail: IntegritySummary & { counts: IntegrityCounts | null };
  runs: { part: RunnablePart; status: string; passed: number | null; total: number | null; failed: string[] | null; starter: boolean; suppliedPassed: boolean | null; at: string }[];
  sims: { steps: number; actions: Record<string, number>; at: string }[];
  writtenHistory: ImplGradeRecord[];
  adjustmentHistory: { area: AreaKey; points: number; reason: string; reviewer: string; at: string }[];
  criteria: Record<ResponseKey, { key: string; title: string; lookFor: string }[]>;
  adjustmentLimit: number;
  audit: AuditEntry[];
};

export type ImplAnswerKey = {
  answerKey: {
    story: string;
    parts: {
      part: string;
      cause?: string;
      expectedFix?: string;
      traps?: string[];
      reference?: string;
      starterBaseline?: string;
      symptom?: string;
      impact?: string;
      firstCheck?: string;
      regressionCheck?: { reference: string; mutants: { id: string; breaks: string }[]; scoring: string };
      beforeAfter?: string;
      sections?: { section: string; starterProblem: string; fix: string }[];
      strongAnswer?: string[];
    }[];
    interviewFollowUps: string[];
  };
  rubric: {
    version: string;
    total: number;
    areas: Record<AreaKey, { title: string; max: number; from: string }>;
    checkWeights: Record<RunnablePart, Record<string, number>>;
    beforeAfter: { before: number; after: number };
    written: { points: Record<ResponseKey, { area: AreaKey; points: number }>; scale: string; anchors: Record<string, string>; criteria: Record<ResponseKey, { key: string; title: string; lookFor: string }[]> };
    rules: string[];
  };
  integrity: { summary: string; enforced: string[]; flagged: string[]; limits: string };
  parts: { id: PartId; label: string; title: string; checks: PublicCheck[] }[];
};
