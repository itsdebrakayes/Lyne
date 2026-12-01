/**
 * /assess/review: the private interviewer dashboard.
 *
 * Every request carries the reviewer's session token and the server checks it
 * on every route; this page only renders what the server returns. Nothing
 * reviewer-only (weights, rubric, answer key, other candidates) is bundled
 * here: it all arrives from authenticated endpoints.
 */
import * as React from 'react';
import {
  AlertTriangle, ArrowLeft, BookOpen, Check, CheckCircle2, ChevronDown, Clock, Columns3, History, Info, Keyboard, KeyRound,
  ListChecks, LogOut, Mail, RefreshCw, Scale, Search, ShieldAlert, Sparkles, UserPlus, Users, XCircle,
} from 'lucide-react';
import {
  ApiError, api, minutes, readReviewToken as readToken, when, writeReviewToken as writeToken,
  type AnswerKeyResponse, type Invite, type AuditEntry, type CohortSummary, type CriterionGrade, type IntegrityLevel, type Overview, type SubmissionDetail,
  type SubmissionSummary, type WrittenGradeRecord, type WrittenKey,
} from './api';
import { DkWordmark, Modal, Pill, Spinner } from './Brand';
import { useAssessDocument } from './hooks';
import { CodeEditor } from './CodeEditor';
import './assess.css';

const WRITTEN: { key: WrittenKey; title: string }[] = [
  { key: 'qa_notes', title: 'QA notes' },
  { key: 'runbook', title: 'Launch recommendation and runbook' },
];


type Me = { email: string; displayName: string };

export default function AssessReview() {
  useAssessDocument('DKS Technologies · Assessment review');
  const [token, setToken] = React.useState<string | null>(() => readToken());
  const [me, setMe] = React.useState<Me | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [setupToken] = React.useState<string | null>(() => {
    const m = /(?:^|[#&])setup=([A-Za-z0-9_-]{32,128})/.exec(window.location.hash);
    return m ? m[1] : null;
  });
  const [mode, setMode] = React.useState<'setup' | 'login'>(setupToken ? 'setup' : 'login');
  const [prefill, setPrefill] = React.useState('');

  const signOut = React.useCallback(async (msg?: string) => {
    const t = readToken();
    writeToken(null);
    setToken(null);
    setMe(null);
    if (msg) setNotice(msg);
    if (t) api('POST', '/review/logout', { body: {}, token: t }).catch(() => undefined);
  }, []);

  React.useEffect(() => {
    if (!token) return;
    api<Me>('GET', '/review/me', { token })
      .then(setMe)
      .catch((e: ApiError) => { if (e.status === 401) void signOut(e.message); });
  }, [token, signOut]);

  /* Any request that comes back 401 signs out. */
  const call = React.useCallback(async <T,>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
    try {
      return await api<T>(method, path, { body, token });
    } catch (e) {
      if ((e as ApiError).status === 401) void signOut((e as ApiError).message);
      throw e;
    }
  }, [token, signOut]);

  if (!token || !me) {
    if (token && !me) {
      return <div className="dkt dkt-page grid place-items-center"><Spinner className="h-6 w-6 text-[color:var(--dk-text-2)]" /></div>;
    }
    return (
      <div className="dkt dkt-page dkt-aurora">
        <AuthScreen
          mode={mode}
          setupToken={setupToken}
          notice={notice}
          prefill={prefill}
          onSetupDone={(email) => {
            history.replaceState(null, '', window.location.pathname);
            setPrefill(email);
            setMode('login');
            setNotice('Password saved. Sign in with it now.');
          }}
          onSignedIn={(t, who) => { writeToken(t); setToken(t); setMe(who); setNotice(null); }}
        />
      </div>
    );
  }
  return (
    <div className="dkt dkt-page">
      <Dashboard me={me} call={call} onSignOut={() => void signOut()} />
    </div>
  );
}

/* ───────────────────────── sign in / setup ───────────────────────── */

function AuthScreen({
  mode, setupToken, notice, prefill, onSetupDone, onSignedIn,
}: {
  mode: 'setup' | 'login';
  setupToken: string | null;
  notice: string | null;
  prefill: string;
  onSetupDone: (email: string) => void;
  onSignedIn: (token: string, me: Me) => void;
}) {
  const [email, setEmail] = React.useState(prefill);
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { setEmail(prefill); setPassword(''); setConfirm(''); setError(null); }, [mode, prefill]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'setup') {
      if (password.length < 12) return setError('Use at least 12 characters.');
      if (password !== confirm) return setError('The two passwords do not match.');
    }
    setBusy(true);
    try {
      if (mode === 'setup') {
        const r = await api<{ ok: boolean; email: string }>('POST', '/review/setup', { body: { setupToken, password } });
        onSetupDone(r.email);
      } else {
        const r = await api<{ token: string; reviewer: Me }>('POST', '/review/login', { body: { email, password } });
        onSignedIn(r.token, r.reviewer);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main id="main" className="min-h-[100dvh] grid place-items-center px-4 py-10">
      <form onSubmit={submit} className="dkt-ring dkt-card w-full max-w-sm p-7 bg-[#101119]/85" aria-labelledby="auth-title">
        <DkWordmark sub="Assessment review" />
        <h1 id="auth-title" className="font-display mt-7 text-xl font-semibold text-white">
          {mode === 'setup' ? 'Set your reviewer password' : 'Reviewer sign in'}
        </h1>
        <p className="mt-1 text-[13.5px] text-[color:var(--dk-text-2)]">
          {mode === 'setup' ? 'This link works once. Choose a password of at least 12 characters.' : 'For DKS Technologies interviewers only.'}
        </p>
        {notice ? <p className="mt-4 rounded-lg bg-white/[0.05] px-3 py-2 text-[13px] text-[color:var(--dk-text-2)]" role="status">{notice}</p> : null}
        {mode === 'login' ? (
          <>
            <label htmlFor="rv-email" className="mt-6 block text-[13px] font-medium">Email</label>
            <input id="rv-email" type="email" autoComplete="username" className="dkt-input mt-1.5" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </>
        ) : null}
        <label htmlFor="rv-pw" className="mt-4 block text-[13px] font-medium">{mode === 'setup' ? 'New password' : 'Password'}</label>
        <input id="rv-pw" type="password" autoComplete={mode === 'setup' ? 'new-password' : 'current-password'} className="dkt-input mt-1.5" value={password} onChange={(e) => setPassword(e.target.value)} required />
        {mode === 'setup' ? (
          <>
            <label htmlFor="rv-pw2" className="mt-4 block text-[13px] font-medium">Confirm password</label>
            <input id="rv-pw2" type="password" autoComplete="new-password" className="dkt-input mt-1.5" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
          </>
        ) : null}
        {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
        <button type="submit" className="dkt-btn dkt-btn-primary mt-6 !w-full !min-h-[46px]" disabled={busy}>
          {busy ? <Spinner /> : <KeyRound className="h-4 w-4" aria-hidden="true" />} {mode === 'setup' ? 'Save password' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}

/* ───────────────────────── dashboard shell ───────────────────────── */

type Call = <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<T>;
type Tab = 'candidates' | 'invites' | 'compare' | 'cohorts' | 'key' | 'audit';

function Dashboard({ me, call, onSignOut }: { me: Me; call: Call; onSignOut: () => void }) {
  const [tab, setTab] = React.useState<Tab>('candidates');
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(() => new URLSearchParams(window.location.search).get('s'));
  const [compare, setCompare] = React.useState<string[]>([]);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await call<Overview>('GET', '/review/overview'));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [call]);

  React.useEffect(() => { void load(); }, [load]);

  /* Model grading finishes in the background; refresh while anything is pending. */
  const anyPending = overview?.submissions.some((s) => !s.excluded && s.raw === null) ?? false;
  React.useEffect(() => {
    if (!anyPending) return;
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 20000);
    return () => window.clearInterval(id);
  }, [anyPending, load]);

  const open = (id: string | null) => {
    setSelected(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('s', id);
    else url.searchParams.delete('s');
    history.replaceState(null, '', url.pathname + url.search);
    window.scrollTo({ top: 0 });
  };

  const tabs: { key: Tab; label: string; icon: React.ReactNode }[] = [
    { key: 'candidates', label: 'Candidates', icon: <Users className="h-4 w-4" aria-hidden="true" /> },
    { key: 'invites', label: `Invitations (${overview?.invites.length ?? 0})`, icon: <Mail className="h-4 w-4" aria-hidden="true" /> },
    { key: 'compare', label: `Compare${compare.length ? ` (${compare.length})` : ''}`, icon: <Columns3 className="h-4 w-4" aria-hidden="true" /> },
    { key: 'cohorts', label: 'Cohorts & curve', icon: <Scale className="h-4 w-4" aria-hidden="true" /> },
    { key: 'key', label: 'Answer key', icon: <BookOpen className="h-4 w-4" aria-hidden="true" /> },
    { key: 'audit', label: 'Audit log', icon: <History className="h-4 w-4" aria-hidden="true" /> },
  ];

  return (
    <div className="min-h-[100dvh]">
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#0b0c11]/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] items-center gap-4 px-4 py-3 sm:px-6">
          <DkWordmark sub="QA & Reliability · Assessment review" />
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden md:inline text-[12.5px] text-[color:var(--dk-text-3)]">{me.email}</span>
            <button className="dkt-btn dkt-btn-ghost !min-h-[34px] !px-2.5 !text-[13px]" onClick={() => void load()} disabled={loading} aria-label="Refresh">
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> <span className="hidden sm:inline">Refresh</span>
            </button>
            <button className="dkt-btn dkt-btn-quiet !min-h-[34px] !px-2.5 !text-[13px]" onClick={onSignOut}>
              <LogOut className="h-4 w-4" aria-hidden="true" /> <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>
        <nav className="mx-auto flex max-w-[1400px] gap-1 overflow-x-auto dkt-scroll px-3 pb-2 sm:px-5" aria-label="Review sections">
          {tabs.map((t) => (
            <button key={t.key} className="dkt-tab" aria-selected={tab === t.key && !selected} aria-current={tab === t.key && !selected ? 'page' : undefined} onClick={() => { setTab(t.key); open(null); }}>
              {t.icon}{t.label}
            </button>
          ))}
        </nav>
      </header>

      <main id="main" className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
        {error ? (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-[rgba(255,107,125,0.3)] bg-[color:var(--dk-fail-bg)] p-3 text-[13px] text-[#ffc2ca]" role="alert">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" /> {error}
          </div>
        ) : null}
        {!overview ? (
          <div className="grid place-items-center py-24 text-[color:var(--dk-text-2)]"><Spinner className="h-6 w-6" /></div>
        ) : selected ? (
          <SubmissionView id={selected} call={call} onBack={() => open(null)} onChanged={load} />
        ) : tab === 'candidates' ? (
          <CandidatesView overview={overview} compare={compare} setCompare={setCompare} onOpen={open} onCompare={() => setTab('compare')} />
        ) : tab === 'invites' ? (
          <InvitesView invites={overview.invites} call={call} onChanged={(invites) => setOverview({ ...overview, invites })} />
        ) : tab === 'compare' ? (
          <CompareView overview={overview} ids={compare} setIds={setCompare} call={call} onOpen={open} />
        ) : tab === 'cohorts' ? (
          <CohortsView overview={overview} call={call} onChanged={setOverview} />
        ) : tab === 'key' ? (
          <AnswerKeyView call={call} />
        ) : (
          <AuditView call={call} labels={Object.fromEntries(overview.submissions.map((s) => [s.id, s.candidateLabel]))} />
        )}
      </main>
    </div>
  );
}

/* ───────────────────────── shared bits ───────────────────────── */

/** "round-1" reads as "Round 1"; any other round name is shown as typed. */
function roundLabel(round: string): string {
  const m = /^round[-_ ]?(.+)$/i.exec(round.trim());
  return m ? `Round ${m[1]}` : round;
}

function StatusPill({ s }: { s: SubmissionSummary }) {
  if (s.excluded) return <Pill tone="neutral">Excluded</Pill>;
  if (s.raw === null) return <Pill tone="warn">Written review pending</Pill>;
  if (s.status === 'final') return <Pill tone="pass">Final</Pill>;
  return <Pill tone="dusk">Provisional</Pill>;
}

const INTEGRITY_LEVELS: Record<IntegrityLevel, { label: string; tone: 'pass' | 'warn' | 'fail' | 'neutral' }> = {
  clear: { label: 'No input flags', tone: 'pass' },
  review: { label: 'Worth a look', tone: 'warn' },
  strong: { label: 'Likely automated', tone: 'fail' },
  unrecorded: { label: 'Input not recorded', tone: 'neutral' },
};

function IntegrityPill({ level, className = '' }: { level: IntegrityLevel; className?: string }) {
  const l = INTEGRITY_LEVELS[level];
  return <Pill tone={l.tone} className={className}><Keyboard className="h-3 w-3" aria-hidden="true" />{l.label}</Pill>;
}

function Score({ v, max, dim = false }: { v: number | null | undefined; max?: number; dim?: boolean }) {
  if (v === null || v === undefined) return <span className="text-[color:var(--dk-text-3)]">—</span>;
  return (
    <span className={`font-code tabular-nums ${dim ? 'text-[color:var(--dk-text-2)]' : 'text-white'}`}>
      {Number.isInteger(v) ? v : v.toFixed(1)}
      {max ? <span className="text-[color:var(--dk-text-3)]">/{max}</span> : null}
    </span>
  );
}

function Bar({ value, max, tone = 'sunset' }: { value: number; max: number; tone?: 'sunset' | 'pass' | 'dusk' }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const bg = tone === 'pass' ? 'var(--dk-pass)' : tone === 'dusk' ? '#6f7df0' : 'var(--dk-sunset)';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]" aria-hidden="true">
      <div className="h-full rounded-full" style={{ width: `${pct}%`, background: bg }} />
    </div>
  );
}

function WrittenCell({ w }: { w: SubmissionSummary['written'][WrittenKey] }) {
  if (w.status !== 'complete') {
    return <span className="text-[12.5px] text-[color:var(--dk-warn)]" title={w.detail ?? undefined}>Pending</span>;
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <Score v={w.points} max={20} />
      {w.source === 'reviewer' ? <span className="text-[10.5px] text-[color:var(--dk-text-3)]" title={`Graded by ${w.reviewer}`}>R</span> : <Sparkles className="h-3 w-3 text-[#c9b5ff]" aria-label="model-assisted" />}
    </span>
  );
}

function Section({ title, icon, children, actions }: { title: string; icon?: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="dkt-card min-w-0 p-5 sm:p-6">
      <div className="mb-4 flex items-center gap-2">
        {icon ? <span className="text-[#c9b5ff]">{icon}</span> : null}
        <h2 className="font-display text-[15px] font-semibold text-white">{title}</h2>
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      </div>
      {children}
    </section>
  );
}

/* ───────────────────────── candidates list ───────────────────────── */

function CandidatesView({
  overview, compare, setCompare, onOpen, onCompare,
}: {
  overview: Overview;
  compare: string[];
  setCompare: (ids: string[]) => void;
  onOpen: (id: string) => void;
  onCompare: () => void;
}) {
  const [q, setQ] = React.useState('');
  const [showExcluded, setShowExcluded] = React.useState(false);
  const excludedCount = overview.submissions.filter((s) => s.excluded).length;
  const rows = overview.submissions
    .filter((s) => showExcluded || !s.excluded)
    .filter((s) => !q.trim() || `${s.candidateLabel} ${s.receiptCode}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => (b.curve?.curved ?? b.raw ?? -1) - (a.curve?.curved ?? a.raw ?? -1) || Date.parse(a.submittedAt) - Date.parse(b.submittedAt));
  const toggle = (id: string) => setCompare(compare.includes(id) ? compare.filter((x) => x !== id) : compare.length >= 4 ? compare : [...compare, id]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white">Candidates</h1>
          <p className="mt-1 text-[13.5px] text-[color:var(--dk-text-2)]">
            Raw = technical 60 + QA notes 20 + runbook 20. Curved scores stay provisional until you finalize the cohort.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search candidates</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[color:var(--dk-text-3)]" aria-hidden="true" />
            <input className="dkt-input !min-h-[38px] !py-1.5 !pl-9 !w-56" placeholder="Search name or receipt" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-[13px] text-[color:var(--dk-text-2)]">
            <input type="checkbox" checked={showExcluded} onChange={(e) => setShowExcluded(e.target.checked)} className="accent-[#8a4fd0]" />
            Show excluded and test ({excludedCount})
          </label>
          <button className="dkt-btn dkt-btn-quiet !min-h-[38px]" disabled={compare.length < 2} onClick={onCompare}>
            <Columns3 className="h-4 w-4" aria-hidden="true" /> Compare {compare.length ? `(${compare.length})` : ''}
          </button>
        </div>
      </div>

      <div className="dkt-card overflow-x-auto dkt-scroll">
        <table className="w-full min-w-[980px] text-left text-[13.5px]">
          <thead>
            <tr className="border-b border-white/[0.07] text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">
              <th scope="col" className="w-10 px-4 py-3"><span className="sr-only">Compare</span></th>
              <th scope="col" className="px-2 py-3 font-semibold">Candidate</th>
              <th scope="col" className="px-3 py-3 font-semibold">Technical</th>
              <th scope="col" className="px-3 py-3 font-semibold">QA notes</th>
              <th scope="col" className="px-3 py-3 font-semibold">Runbook</th>
              <th scope="col" className="px-3 py-3 font-semibold">Raw</th>
              <th scope="col" className="px-3 py-3 font-semibold">Curved</th>
              <th scope="col" className="px-3 py-3 font-semibold">Status</th>
              <th scope="col" className="px-3 py-3 font-semibold">Time</th>
              <th scope="col" className="px-3 py-3 font-semibold">Runs</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={10} className="px-4 py-10 text-center text-[color:var(--dk-text-3)]">No submissions yet.</td></tr>
            ) : rows.map((s) => (
              <tr key={s.id} className={`border-b border-white/[0.04] hover:bg-white/[0.025] ${s.excluded ? 'opacity-60' : ''}`}>
                <td className="px-4 py-3">
                  <input type="checkbox" aria-label={`Compare ${s.candidateLabel}`} checked={compare.includes(s.id)} onChange={() => toggle(s.id)} className="accent-[#8a4fd0] h-4 w-4" />
                </td>
                <td className="px-2 py-3 min-w-[230px]">
                  <button className="text-left group" onClick={() => onOpen(s.id)}>
                    <div className="font-semibold text-white group-hover:underline underline-offset-2">{s.candidateLabel}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[color:var(--dk-text-3)]">
                      <span className="font-code whitespace-nowrap">{s.receiptCode}</span>
                      <span className="whitespace-nowrap">{when(s.submittedAt)}</span>
                      {s.isTest ? <Pill tone="violet" className="!py-0 !text-[10.5px]">test</Pill> : null}
                    </div>
                  </button>
                </td>
                <td className="px-3 py-3 w-40">
                  <div className="flex items-baseline justify-between"><Score v={s.technical.points} max={60} /></div>
                  <div className="mt-1.5 flex gap-1.5">
                    <div className="flex-1" title={`Level 1: ${s.technical.level1.passed}/${s.technical.level1.total} checks, ${s.technical.level1.points}/${s.technical.level1.max} points`}><Bar value={s.technical.level1.points} max={s.technical.level1.max} tone="dusk" /></div>
                    <div className="flex-1" title={`Level 2: ${s.technical.level2.passed}/${s.technical.level2.total} checks, ${s.technical.level2.points}/${s.technical.level2.max} points`}><Bar value={s.technical.level2.points} max={s.technical.level2.max} tone="dusk" /></div>
                  </div>
                </td>
                <td className="px-3 py-3"><WrittenCell w={s.written.qa_notes} /></td>
                <td className="px-3 py-3"><WrittenCell w={s.written.runbook} /></td>
                <td className="px-3 py-3"><Score v={s.raw} max={100} /></td>
                <td className="px-3 py-3">
                  {s.curve && s.curve.curved !== null ? (
                    <div>
                      <span className="font-code text-[15px] font-semibold text-white">{s.curve.curved.toFixed(1)}</span>
                      <div className="text-[11px] text-[color:var(--dk-text-3)]">
                        {s.curve.status === 'solo' ? 'no peers' : `${s.curve.adjustment! >= 0 ? '+' : ''}${s.curve.adjustment!.toFixed(1)}`}{s.curve.provisional ? ' · provisional' : ''}
                      </div>
                    </div>
                  ) : <span className="text-[color:var(--dk-text-3)]">—</span>}
                </td>
                <td className="px-3 py-3">
                  <div className="flex flex-col items-start gap-1">
                    <StatusPill s={s} />
                    {s.integrity.level === 'review' || s.integrity.level === 'strong' ? <IntegrityPill level={s.integrity.level} className="!py-0 !text-[11px]" /> : null}
                  </div>
                </td>
                <td className="px-3 py-3 whitespace-nowrap text-[color:var(--dk-text-2)]">{minutes(s.timing.elapsedSeconds)}</td>
                <td className="px-3 py-3 whitespace-nowrap text-[color:var(--dk-text-2)] font-code">{s.timing.level1.practiceRuns}·{s.timing.level2.practiceRuns}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-[color:var(--dk-text-3)]">
        <Sparkles className="inline h-3 w-3 -mt-0.5 text-[#c9b5ff]" aria-hidden="true" /> model-assisted grade · R reviewer grade · Runs are Level 1 · Level 2 practice runs. Timing is context only and never changes a score.
      </p>

      <Section title={`In progress (${overview.inProgress.length})`} icon={<Clock className="h-4 w-4" />}>
        {overview.inProgress.length === 0 ? (
          <p className="text-[13px] text-[color:var(--dk-text-3)]">Nobody is mid-assessment.</p>
        ) : (
          <div className="overflow-x-auto dkt-scroll">
            <table className="w-full min-w-[640px] text-left text-[13px]">
              <thead>
                <tr className="text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">
                  <th scope="col" className="py-2 pr-3 font-semibold">Candidate</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Started</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Last seen</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Last saved</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Runs</th>
                </tr>
              </thead>
              <tbody>
                {overview.inProgress.map((p) => (
                  <tr key={p.id} className="border-t border-white/[0.05]">
                    <td className="py-2 pr-3 text-white">{p.candidateLabel} {p.isTest ? <Pill tone="violet" className="!py-0 !text-[10.5px]">test</Pill> : null}</td>
                    <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{when(p.startedAt)}</td>
                    <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{when(p.lastSeenAt)}</td>
                    <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{when(p.draftSavedAt)}</td>
                    <td className="py-2 pr-3 font-code text-[color:var(--dk-text-2)]">{p.runs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

/* ───────────────────────── invitations ───────────────────────── */

const INVITE_TONE: Record<Invite['status'], 'neutral' | 'warn' | 'pass'> = { 'not started': 'neutral', 'in progress': 'warn', submitted: 'pass' };

function InvitesView({ invites, call, onChanged }: { invites: Invite[]; call: Call; onChanged: (invites: Invite[]) => void }) {
  const [name, setName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [added, setAdded] = React.useState<string | null>(null);
  const link = `${window.location.origin}/assess`;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy('add');
    setError(null);
    setAdded(null);
    try {
      const r = await call<{ invites: Invite[] }>('POST', '/review/invites', { name, email });
      onChanged(r.invites);
      setAdded(`${name.trim()} can now sign in with ${email.trim().toLowerCase()}.`);
      setName('');
      setEmail('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (i: Invite) => {
    setBusy(i.id);
    setError(null);
    try {
      const r = await call<{ invites: Invite[] }>('POST', `/review/invites/${i.id}`, { disabled: !i.disabled });
      onChanged(r.invites);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white">Invitations</h1>
        <p className="mt-1 max-w-3xl text-[13.5px] text-[color:var(--dk-text-2)]">
          Only people on this list can start the assessment. They open <span className="font-code text-white">{link}</span> and type the name and email you enter here. Signing in again with the same details, on any device, continues their assessment with its original start time. Nothing is emailed from here: send the link yourself.
        </p>
      </div>
      <Section title="Add a candidate" icon={<UserPlus className="h-4 w-4" />}>
        <form onSubmit={add} className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
          <label className="block text-[13px] text-[color:var(--dk-text)]">
            Full name
            <input className="dkt-input mt-1.5" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={80} placeholder="As they will type it" />
          </label>
          <label className="block text-[13px] text-[color:var(--dk-text)]">
            Email
            <input className="dkt-input mt-1.5" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" maxLength={254} placeholder="The address you invited" />
          </label>
          <button type="submit" className="dkt-btn dkt-btn-primary !min-h-[44px]" disabled={busy !== null || name.trim().length < 2 || !email.includes('@')}>
            {busy === 'add' ? <Spinner /> : <UserPlus className="h-4 w-4" aria-hidden="true" />} Add candidate
          </button>
        </form>
        <p className="mt-3 text-[12.5px] text-[color:var(--dk-text-3)]">
          The email must match exactly. The name is matched loosely: the first name has to agree, and a surname or initial they add has to fit.
        </p>
        {added ? <p className="mt-3 text-[13px] text-[color:var(--dk-pass)]" role="status">{added}</p> : null}
        {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      </Section>
      <div className="dkt-card overflow-x-auto dkt-scroll">
        <table className="w-full min-w-[760px] text-left text-[13.5px]">
          <thead>
            <tr className="border-b border-white/[0.07] text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">
              <th scope="col" className="px-4 py-3 font-semibold">Candidate</th>
              <th scope="col" className="px-3 py-3 font-semibold">Email</th>
              <th scope="col" className="px-3 py-3 font-semibold">Status</th>
              <th scope="col" className="px-3 py-3 font-semibold">Added</th>
              <th scope="col" className="px-3 py-3 font-semibold"><span className="sr-only">Sign-in</span></th>
            </tr>
          </thead>
          <tbody>
            {invites.length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-10 text-center text-[color:var(--dk-text-3)]">No invitations yet. Add the first candidate above.</td></tr>
            ) : invites.map((i) => (
              <tr key={i.id} className={`border-b border-white/[0.04] ${i.disabled ? 'opacity-60' : ''}`}>
                <td className="px-4 py-3 text-white">{i.name} {i.isTest ? <Pill tone="violet" className="!py-0 !text-[10.5px]">test</Pill> : null}</td>
                <td className="px-3 py-3 font-code text-[12.5px] text-[color:var(--dk-text-2)]">{i.email}</td>
                <td className="px-3 py-3">
                  <Pill tone={i.disabled ? 'neutral' : INVITE_TONE[i.status]}>{i.disabled ? 'sign-in off' : i.status}</Pill>
                  {i.submittedAt ? <div className="mt-1 text-[11.5px] text-[color:var(--dk-text-3)]">{when(i.submittedAt)}</div> : i.startedAt ? <div className="mt-1 text-[11.5px] text-[color:var(--dk-text-3)]">started {when(i.startedAt)}</div> : null}
                </td>
                <td className="px-3 py-3 text-[color:var(--dk-text-2)]">{when(i.createdAt)}</td>
                <td className="px-3 py-3 text-right">
                  <button className="dkt-btn dkt-btn-quiet !min-h-[34px] !px-3 !text-[12.5px]" disabled={busy !== null} onClick={() => void toggle(i)}>
                    {busy === i.id ? <Spinner /> : null}{i.disabled ? 'Turn sign-in on' : 'Turn sign-in off'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-[color:var(--dk-text-3)]">Turning sign-in off stops new sign-ins with that name and email. A browser that is already signed in keeps its work and can still submit.</p>
    </div>
  );
}

/* ───────────────────────── submission detail ───────────────────────── */

function SubmissionView({ id, call, onBack, onChanged }: { id: string; call: Call; onBack: () => void; onChanged: () => void }) {
  const [d, setD] = React.useState<SubmissionDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [metaOpen, setMetaOpen] = React.useState(false);
  const [queued, setQueued] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      setD(await call<SubmissionDetail>('GET', `/review/submissions/${id}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [call, id]);
  React.useEffect(() => { void load(); }, [load]);

  const pending = d ? WRITTEN.some((w) => d.written[w.key].status !== 'complete') : false;
  React.useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(() => void load(), 15000);
    return () => window.clearInterval(t);
  }, [pending, load]);

  const applied = (next: SubmissionDetail) => { setD(next); onChanged(); };

  const regrade = async () => {
    setQueued(true);
    try {
      await call('POST', `/review/submissions/${id}/regrade`, { responses: ['qa_notes', 'runbook'] });
      window.setTimeout(() => { void load(); onChanged(); }, 4000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      window.setTimeout(() => setQueued(false), 4000);
    }
  };

  if (error && !d) return <p className="text-[color:var(--dk-fail)]" role="alert">{error}</p>;
  if (!d) return <div className="grid place-items-center py-24"><Spinner className="h-6 w-6 text-[color:var(--dk-text-2)]" /></div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start gap-3">
        <button className="dkt-btn dkt-btn-ghost !min-h-[34px] !px-2" onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true" /> All candidates</button>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-semibold text-white">{d.candidateLabel}</h1>
            <StatusPill s={d} />
            {d.isTest ? <Pill tone="violet">test session</Pill> : null}
          </div>
          <p className="mt-1 text-[13px] text-[color:var(--dk-text-3)]">
            Receipt <span className="font-code text-[color:var(--dk-text-2)]">{d.receiptCode}</span> · submitted {when(d.submittedAt)} · {roundLabel(d.round)} · {d.rubricVersion}
          </p>
          {d.excluded && d.exclusionReason ? <p className="mt-1 text-[13px] text-[color:var(--dk-text-2)]">Excluded: {d.exclusionReason}</p> : null}
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <button className="dkt-btn dkt-btn-quiet" onClick={regrade} disabled={queued}>
            {queued ? <Spinner /> : <Sparkles className="h-4 w-4" aria-hidden="true" />} Retry automatic grading
          </button>
          <button className="dkt-btn dkt-btn-quiet" onClick={() => setMetaOpen(true)}>
            <ShieldAlert className="h-4 w-4" aria-hidden="true" /> {d.excluded ? 'Include in cohort' : 'Exclude or move round'}
          </button>
        </div>
      </div>
      {error ? <p className="text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}

      <ScoreCard d={d} />

      <div className="grid gap-6 xl:grid-cols-2">
        {([1, 2] as const).map((n) => (
          <TechnicalCard key={n} level={n} d={d} />
        ))}
      </div>

      {WRITTEN.map((w) => (
        <WrittenCard key={w.key} d={d} response={w.key} title={w.title} call={call} onSaved={applied} />
      ))}

      <TimingCard d={d} />

      <IntegrityCard d={d} />

      <Section title="Audit trail for this submission" icon={<History className="h-4 w-4" />}>
        <AuditTable entries={d.audit} />
      </Section>

      <MetaDialog open={metaOpen} onOpenChange={setMetaOpen} d={d} call={call} onSaved={applied} />
    </div>
  );
}

function ScoreCard({ d }: { d: SubmissionDetail }) {
  const qa = d.written.qa_notes;
  const rb = d.written.runbook;
  const c = d.curve;
  const parts: { label: string; v: number | null; max: number }[] = [
    { label: 'Technical', v: d.technical.points, max: 60 },
    { label: 'QA notes', v: qa.status === 'complete' ? qa.points : null, max: 20 },
    { label: 'Runbook', v: rb.status === 'complete' ? rb.points : null, max: 20 },
  ];
  return (
    <section className="dkt-ring dkt-card p-5 sm:p-6" aria-label="Score">
      <div className="flex flex-wrap items-stretch gap-3">
        {parts.map((p, i) => (
          <React.Fragment key={p.label}>
            {i > 0 ? <div className="self-center font-code text-xl text-[color:var(--dk-text-3)]" aria-hidden="true">+</div> : null}
            <div className="min-w-[120px] flex-1 rounded-xl bg-white/[0.03] p-3.5">
              <div className="text-[12px] text-[color:var(--dk-text-3)]">{p.label}</div>
              <div className="mt-1 text-2xl font-semibold">
                {p.v === null ? <span className="text-[15px] text-[color:var(--dk-warn)]">Written review pending</span> : <Score v={p.v} max={p.max} />}
              </div>
            </div>
          </React.Fragment>
        ))}
        <div className="self-center font-code text-xl text-[color:var(--dk-text-3)]" aria-hidden="true">=</div>
        <div className="min-w-[120px] flex-1 rounded-xl bg-white/[0.06] p-3.5">
          <div className="text-[12px] text-[color:var(--dk-text-3)]">Raw</div>
          <div className="mt-1 text-2xl font-semibold"><Score v={d.raw} max={100} /></div>
        </div>
      </div>
      <div className="mt-4 rounded-xl border border-white/[0.07] bg-black/20 p-4 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
        {d.excluded ? (
          <>Excluded from the cohort, so no curve applies. The raw score is shown for reference.</>
        ) : !c || c.status === 'pending' ? (
          <>The curve is not applied until both written responses are graded. A pending review is left out of the cohort mean; it is never counted as zero.</>
        ) : c.status === 'solo' ? (
          <>Only graded submission in this cohort, so there is no peer comparison. Curved = raw = <b className="text-white">{c.curved?.toFixed(1)}</b>.</>
        ) : (
          <>
            Cohort mean <b className="text-white font-code">{c.cohortMean?.toFixed(1)}</b> across {c.cohortSize} graded ·
            adjustment = 0.20 × ({d.raw} − {c.cohortMean?.toFixed(1)}) = <b className="text-white font-code">{c.adjustment! >= 0 ? '+' : ''}{c.adjustment?.toFixed(1)}</b> ·
            curved = round(clamp({d.raw} {c.adjustment! >= 0 ? '+' : '−'} {Math.abs(c.adjustment!).toFixed(1)}, 0, 100), 1) = <b className="font-code text-[17px] dkt-sunset-text">{c.curved?.toFixed(1)}</b>
            {c.provisional ? <span className="ml-2 text-[color:var(--dk-warn)]">Provisional until the cohort is finalized.</span> : <span className="ml-2 text-[color:var(--dk-pass)]">Final.</span>}
          </>
        )}
      </div>
    </section>
  );
}

function TechnicalCard({ level, d }: { level: 1 | 2; d: SubmissionDetail }) {
  const t = level === 1 ? d.technicalDetail.level1 : d.technicalDetail.level2;
  const code = level === 1 ? d.code.level1 : d.code.level2;
  const [showCode, setShowCode] = React.useState(true);
  return (
    <Section
      title={`Level ${level} · ${t.passed}/${t.total} checks · ${t.points}/${t.max} points`}
      icon={<ListChecks className="h-4 w-4" />}
      actions={<button className="dkt-btn dkt-btn-ghost !min-h-[30px] !px-2 !text-[12.5px]" onClick={() => setShowCode((v) => !v)}>{showCode ? 'Hide code' : 'Show code'}</button>}
    >
      <ul className="space-y-1.5">
        {t.results.map((r) => {
          const w = t.checks.find((c) => c.id === r.id);
          return (
            <li key={r.id}>
              <details className="group rounded-xl border border-white/[0.06] bg-white/[0.02]">
                <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2.5">
                  {r.passed ? <CheckCircle2 className="h-4 w-4 shrink-0 text-[color:var(--dk-pass)]" aria-label="passed" /> : <XCircle className="h-4 w-4 shrink-0 text-[color:var(--dk-fail)]" aria-label="failed" />}
                  <span className="flex-1 text-[13.5px] text-white">{r.title}</span>
                  <span className="font-code text-[12px] text-[color:var(--dk-text-2)]">{w?.points ?? 0}/{w?.weight ?? 0}</span>
                  <ChevronDown className="h-4 w-4 text-[color:var(--dk-text-3)] transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <div className="grid gap-2 border-t border-white/[0.05] px-3 py-2.5 sm:grid-cols-2 font-code text-[12px] leading-relaxed">
                  <div><div className="mb-0.5 font-sans text-[10.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">Expected</div><div className="text-[#cfe9dc]">{r.expected}</div></div>
                  <div><div className="mb-0.5 font-sans text-[10.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">Actual</div><div className={r.passed ? 'text-[#cfe9dc]' : 'text-[#ffc2ca]'}>{r.actual}</div></div>
                  {r.notes?.length ? <ul className="sm:col-span-2 font-sans text-[12.5px] text-[color:var(--dk-text-2)]">{r.notes.map((n, i) => <li key={i}>• {n}</li>)}</ul> : null}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
      {showCode ? (
        <div className="mt-4 h-[320px] overflow-hidden rounded-xl border border-white/[0.07] bg-[#0c0d13]">
          <CodeEditor value={code} readOnly ariaLabel={`${d.candidateLabel} Level ${level} submitted code`} />
        </div>
      ) : null}
    </Section>
  );
}

function WrittenCard({ d, response, title, call, onSaved }: { d: SubmissionDetail; response: WrittenKey; title: string; call: Call; onSaved: (d: SubmissionDetail) => void }) {
  const criteria = d.criteria[response];
  const history = d.writtenHistory.filter((h) => h.response === response);
  const latest = [...history].reverse().find((h) => h.status === 'complete') ?? null;
  const last = history[history.length - 1] ?? null;
  const summary = d.written[response];
  const [editing, setEditing] = React.useState(false);

  return (
    <Section
      title={`${title} · ${summary.status === 'complete' ? `${summary.points}/20` : 'Written review pending'}`}
      icon={<BookOpen className="h-4 w-4" />}
      actions={<button className="dkt-btn dkt-btn-quiet !min-h-[32px] !px-3 !text-[12.5px]" onClick={() => setEditing((v) => !v)}>{editing ? 'Close grading' : latest ? 'Correct grade' : 'Grade manually'}</button>}
    >
      {summary.status !== 'complete' ? (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(255,197,107,0.3)] bg-[rgba(255,197,107,0.07)] p-3 text-[13px] text-[color:var(--dk-warn)]">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            Written review pending. {last?.status === 'failed' ? <>Automatic grading did not complete: <span className="text-[color:var(--dk-text-2)]">{(last.error ?? 'unknown error').replace(/\.+$/, '')}</span>. </> : 'Automatic grading is queued or running. '}
            Retry automatic grading above, or grade it manually. Pending is never counted as zero.
          </div>
        </div>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Candidate’s text</div>
          <div className="max-h-[520px] overflow-y-auto dkt-scroll whitespace-pre-wrap rounded-xl border border-white/[0.07] bg-black/20 p-4 text-[13.5px] leading-relaxed text-[color:var(--dk-text)]">
            {d.text[response]}
          </div>
        </div>
        <div className="min-w-0">
          {editing ? (
            <GradeForm d={d} response={response} criteria={criteria} initial={latest?.criteria?.criteria ?? []} call={call} onSaved={(n) => { setEditing(false); onSaved(n); }} />
          ) : latest?.criteria ? (
            <GradeView record={latest} />
          ) : (
            <p className="text-[13px] text-[color:var(--dk-text-3)]">No grade yet.</p>
          )}
        </div>
      </div>
      {history.length > 1 ? (
        <details className="mt-4">
          <summary className="cursor-pointer text-[12.5px] text-[color:var(--dk-text-3)] hover:text-[color:var(--dk-text-2)]">Grade history ({history.length})</summary>
          <ul className="mt-2 space-y-1 text-[12.5px] text-[color:var(--dk-text-2)]">
            {history.map((h) => (
              <li key={h.id} className="font-code">
                {when(h.at)} · {h.source} · {h.status}{h.points !== null ? ` · ${h.points}/20` : ''}{h.reviewer ? ` · ${h.reviewer}` : ''}{h.reason ? ` · “${h.reason}”` : ''}{h.error ? ` · ${h.error}` : ''}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}

function Pips({ n }: { n: number }) {
  return (
    <span className="inline-flex gap-0.5" aria-label={`${n} of 4`}>
      {[1, 2, 3, 4].map((i) => (
        <span key={i} className={`h-2 w-4 rounded-sm ${i <= n ? 'bg-[linear-gradient(90deg,#8a4fd0,#ff8a6b)]' : 'bg-white/[0.08]'}`} />
      ))}
    </span>
  );
}

function GradeView({ record }: { record: WrittenGradeRecord }) {
  const g = record.criteria!;
  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-[12px] text-[color:var(--dk-text-3)]">
        {record.source === 'model' ? <><Sparkles className="h-3.5 w-3.5 text-[#c9b5ff]" aria-hidden="true" /> Model-assisted ({record.model})</> : <>Graded by {record.reviewer}</>} · {when(record.at)}
      </div>
      <ul className="space-y-2.5">
        {g.criteria.map((c) => (
          <li key={c.key} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
            <div className="flex items-center gap-3">
              <span className="flex-1 text-[13.5px] font-semibold text-white">{c.title}</span>
              <Pips n={c.points} />
              <span className="font-code text-[12.5px] text-white">{c.points}/4</span>
            </div>
            {c.excerpt ? (
              <blockquote className="mt-2 border-l-2 border-[#8a4fd0] pl-3 text-[12.5px] italic text-[color:var(--dk-text-2)]">
                “{c.excerpt}”
                {!c.excerptVerified ? <span className="ml-2 not-italic text-[color:var(--dk-warn)]">⚠ not found verbatim in the text</span> : null}
              </blockquote>
            ) : null}
            {c.rationale ? <p className="mt-1.5 text-[12.5px] leading-relaxed text-[color:var(--dk-text-2)]">{c.rationale}</p> : null}
          </li>
        ))}
      </ul>
      {g.summary ? <p className="mt-3 text-[12.5px] leading-relaxed text-[color:var(--dk-text-3)]">{g.summary}</p> : null}
    </div>
  );
}

function GradeForm({
  d, response, criteria, initial, call, onSaved,
}: {
  d: SubmissionDetail;
  response: WrittenKey;
  criteria: { key: string; title: string; lookFor: string }[];
  initial: CriterionGrade[];
  call: Call;
  onSaved: (d: SubmissionDetail) => void;
}) {
  const [rows, setRows] = React.useState(() =>
    criteria.map((c) => {
      const prev = initial.find((x) => x.key === c.key);
      return { key: c.key, points: prev?.points ?? null as number | null, excerpt: prev?.excerpt ?? '', rationale: prev?.rationale ?? '' };
    }),
  );
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const total = rows.reduce((a, r) => a + (r.points ?? 0), 0);
  const complete = rows.every((r) => r.points !== null);
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await call<SubmissionDetail>('POST', `/review/submissions/${d.id}/written`, { response, criteria: rows, reason });
      onSaved(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {criteria.map((c, i) => (
        <fieldset key={c.key} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
          <legend className="sr-only">{c.title}</legend>
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex-1 text-[13.5px] font-semibold text-white">{c.title}</span>
            <div className="flex gap-1" role="radiogroup" aria-label={`${c.title} score`}>
              {[0, 1, 2, 3, 4].map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={rows[i].points === v}
                  className={`h-8 w-8 rounded-lg border font-code text-[13px] transition-colors ${rows[i].points === v ? 'border-transparent bg-[linear-gradient(135deg,#8a4fd0,#d23c84)] text-white' : 'border-white/10 text-[color:var(--dk-text-2)] hover:bg-white/[0.06]'}`}
                  onClick={() => set(i, { points: v })}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-[color:var(--dk-text-3)]">{c.lookFor}</p>
          <label className="mt-2 block text-[11.5px] text-[color:var(--dk-text-3)]" htmlFor={`ex-${response}-${c.key}`}>Excerpt the score rests on</label>
          <input id={`ex-${response}-${c.key}`} className="dkt-input !min-h-[34px] !py-1.5 mt-1 !text-[12.5px]" value={rows[i].excerpt} onChange={(e) => set(i, { excerpt: e.target.value })} />
          <label className="mt-2 block text-[11.5px] text-[color:var(--dk-text-3)]" htmlFor={`ra-${response}-${c.key}`}>Rationale</label>
          <textarea id={`ra-${response}-${c.key}`} className="dkt-input dkt-textarea mt-1 !min-h-[60px] !text-[12.5px]" value={rows[i].rationale} onChange={(e) => set(i, { rationale: e.target.value })} />
        </fieldset>
      ))}
      <label className="block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor={`reason-${response}`}>Reason for this grade or correction (kept in the audit trail)</label>
      <input id={`reason-${response}`} className="dkt-input !min-h-[38px]" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Model missed the backfill plan in paragraph 3" />
      {error ? <p className="text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="flex items-center gap-3">
        <span className="text-[13px] text-[color:var(--dk-text-2)]">Total <b className="font-code text-white">{total}/20</b></span>
        <button className="dkt-btn dkt-btn-primary ml-auto" onClick={save} disabled={!complete || busy}>
          {busy ? <Spinner /> : <Check className="h-4 w-4" aria-hidden="true" />} Save grade
        </button>
      </div>
    </div>
  );
}

function TimingCard({ d }: { d: SubmissionDetail }) {
  const t = d.timingDetail;
  const titles = Object.fromEntries([...d.technicalDetail.level1.results, ...d.technicalDetail.level2.results].map((r) => [r.id, r.title]));
  const end = Math.max(1, t.elapsedSeconds);
  return (
    <Section title={`Timing and attempts · ${minutes(t.elapsedSeconds)} elapsed`} icon={<Clock className="h-4 w-4" />}>
      <p className="mb-4 text-[12.5px] text-[color:var(--dk-text-3)]">{t.note} None of this changes a score; running the starter baseline is never penalised.</p>
      <div className="grid gap-5 lg:grid-cols-2">
        {([1, 2] as const).map((n) => {
          const l = n === 1 ? t.level1 : t.level2;
          return (
            <div key={n} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
              <div className="text-[13px] font-semibold text-white">Level {n}</div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px] sm:grid-cols-3">
                <Stat k="Practice runs" v={l.practiceRuns} />
                <Stat k="Runs with a failed check" v={l.runsWithAFailedCheck} />
                <Stat k="Failed checks in total" v={l.totalFailedChecks} />
                <Stat k="Starter baseline runs" v={l.starterBaselineRuns} />
                <Stat k="First full pass" v={l.firstFullPassSeconds === null ? 'never' : `${minutes(l.firstFullPassSeconds)} in`} />
              </dl>
              <svg viewBox="0 0 400 34" className="mt-4 w-full h-auto" role="img" aria-label={`Level ${n} runs over time`}>
                <line x1="4" y1="17" x2="396" y2="17" stroke="rgba(255,255,255,0.1)" />
                {l.history.map((h, i) => {
                  const x = 4 + (Math.min(h.offsetSeconds, end) / end) * 392;
                  const ok = h.total !== null && h.passed === h.total;
                  return (
                    <g key={i}>
                      <title>{`${minutes(h.offsetSeconds)}: ${h.passed}/${h.total}${h.starter ? ' (starter code)' : ''}`}</title>
                      <circle cx={x} cy={17} r={h.starter ? 4 : 5} fill={ok ? '#3ddc97' : '#ff6b7d'} fillOpacity={h.starter ? 0.4 : 0.9} stroke={h.starter ? '#ff6b7d' : 'none'} />
                    </g>
                  );
                })}
              </svg>
              {Object.keys(l.failedCheckCounts).length ? (
                <div className="mt-3">
                  <div className="text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">Which checks failed, across runs</div>
                  <ul className="mt-1.5 space-y-1 text-[12.5px]">
                    {Object.entries(l.failedCheckCounts).sort((a, b) => b[1] - a[1]).map(([id, count]) => (
                      <li key={id} className="flex gap-2"><span className="flex-1 text-[color:var(--dk-text-2)]">{titles[id] ?? id}</span><span className="font-code text-white">{count}×</span></li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

const SAMPLE_LABELS: Record<string, string> = {
  pasteBlocked: 'Paste refused',
  dropBlocked: 'Drop refused',
  copyBlocked: 'Copy replaced',
  bulkInsert: 'Inserted without typing',
  untrusted: 'Script-generated event',
  jump: 'Pointer jump',
};

function IntegrityCard({ d }: { d: SubmissionDetail }) {
  const g = d.integrityDetail;
  const c = g.counts;
  const st = g.stats;
  const share = (x: number | null | undefined) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);
  return (
    <Section title="Input integrity" icon={<Keyboard className="h-4 w-4" />} actions={<IntegrityPill level={g.level} />}>
      {!c && !g.flags.length ? (
        <p className="text-[13px] text-[color:var(--dk-text-2)]">No input record came with this submission, and the code barely differs from the starter.</p>
      ) : (
        <div className="space-y-5">
          {g.flags.length ? (
            <ul className="space-y-2">
              {g.flags.map((f) => {
                const tone = f.strength === 'strong' ? 'text-[color:var(--dk-fail)]' : f.strength === 'review' ? 'text-[color:var(--dk-warn)]' : 'text-[color:var(--dk-text-3)]';
                return (
                  <li key={f.key} className="flex gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
                    {f.strength === 'info' ? <Info className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} aria-hidden="true" /> : <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} aria-hidden="true" />}
                    <div className="min-w-0 text-[13px]">
                      <div className="font-semibold text-white">{f.label}{f.strength === 'info' ? '' : <span className={`ml-2 text-[11.5px] font-medium ${tone}`}>{f.strength === 'strong' ? 'strong signal' : 'worth asking about'}</span>}</div>
                      <div className="mt-0.5 leading-relaxed text-[color:var(--dk-text-2)]">{f.detail}</div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[13px] text-[color:var(--dk-text-2)]">Nothing unusual. The code was typed in the assessment, typing rhythm and mouse movement look like a person at a keyboard, and no code was pasted.</p>
          )}
          {st && c ? (
            <div className="grid gap-5 lg:grid-cols-2">
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
                <div className="text-[13px] font-semibold text-white">Keyboard</div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px] sm:grid-cols-3">
                  <Stat k="Key presses" v={st.keys.toLocaleString('en-US')} />
                  <Stat k="Mean gap" v={st.keys ? `${st.meanGapMs} ms` : '—'} />
                  <Stat k="Gap variation" v={st.keys > 1 ? st.gapVariation : '—'} />
                  <Stat k="Gaps under 35 ms" v={st.keys ? share(st.fastGapShare) : '—'} />
                  <Stat k="Mean key hold" v={st.keys ? `${st.meanHoldMs} ms` : '—'} />
                  <Stat k="Held under 12 ms" v={st.keys ? share(st.fastHoldShare) : '—'} />
                  <Stat k="Keys in code editors" v={st.editorKeys.toLocaleString('en-US')} />
                  <Stat k="Code characters added" v={st.codeAdded === null ? '—' : st.codeAdded.toLocaleString('en-US')} />
                  <Stat k="Copied within the page" v={st.ownPasteChars ? `${st.ownPasteChars.toLocaleString('en-US')} chars` : '0'} />
                </dl>
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
                <div className="text-[13px] font-semibold text-white">Mouse and editors</div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px] sm:grid-cols-3">
                  <Stat k="Clicks" v={st.clicks} />
                  <Stat k="Clicks with no travel" v={st.clicks ? share(st.coldClickShare) : '—'} />
                  <Stat k="Pointer jumps" v={`${st.pointerJumps} of ${st.pointerMoves.toLocaleString('en-US')}`} />
                  <Stat k="Pastes refused" v={c.pasteBlocked + c.dropBlocked} />
                  <Stat k="Copies replaced" v={c.copyBlocked} />
                  <Stat k="Inserted untyped" v={c.bulkInserts} />
                </dl>
              </div>
            </div>
          ) : null}
          {c?.samples.length ? (
            <div>
              <div className="text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">First recorded events</div>
              <ul className="mt-1.5 space-y-1 text-[12.5px]">
                {c.samples.slice(0, 12).map((e, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="w-14 shrink-0 font-code text-[color:var(--dk-text-3)]">{minutes(e.t)}</span>
                    <span className="w-44 shrink-0 text-white">{SAMPLE_LABELS[e.kind] ?? e.kind}</span>
                    <span className="min-w-0 text-[color:var(--dk-text-2)]">{e.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
      <p className="mt-4 text-[12px] leading-relaxed text-[color:var(--dk-text-3)]">
        Measured in the candidate's browser, so it can be forged and it can misread remote desktops or assistive tools. It never changes a score. Use a flag as a question for the interview: ask them to talk through their fix and change it live.
      </p>
    </Section>
  );
}

function Stat({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[color:var(--dk-text-3)]">{k}</dt>
      <dd className="font-code text-[14px] text-white">{v}</dd>
    </div>
  );
}

function MetaDialog({ open, onOpenChange, d, call, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; d: SubmissionDetail; call: Call; onSaved: (d: SubmissionDetail) => void }) {
  const [excluded, setExcluded] = React.useState(d.excluded);
  const [why, setWhy] = React.useState(d.exclusionReason ?? '');
  const [round, setRound] = React.useState(d.round);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (open) { setExcluded(false); setWhy(d.exclusionReason ?? ''); setRound(d.round); setReason(''); setError(null); }
  }, [open, d]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await call<SubmissionDetail>('POST', `/review/submissions/${d.id}/meta`, { excluded, exclusionReason: why, round, reason }));
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Cohort membership" description="Excluded submissions (setup runs, test sessions, withdrawn candidates) do not count toward the cohort mean. Every change is recorded in the audit trail.">
      <label className="flex items-center gap-3 rounded-xl border border-white/10 p-3 text-[14px]">
        <input type="checkbox" checked={excluded} onChange={(e) => setExcluded(e.target.checked)} className="accent-[#8a4fd0] h-4 w-4" />
        Exclude this submission from the cohort
      </label>
      {excluded ? (
        <>
          <label className="mt-3 block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="ex-why">Why is it excluded?</label>
          <input id="ex-why" className="dkt-input mt-1" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Setup test run" />
        </>
      ) : null}
      <label className="mt-3 block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="ex-round">Round (cohort = role + version + round)</label>
      <input id="ex-round" className="dkt-input mt-1 font-code" value={round} onChange={(e) => setRound(e.target.value)} />
      <label className="mt-3 block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="ex-reason">Note for the audit trail</label>
      <input id="ex-reason" className="dkt-input mt-1" value={reason} onChange={(e) => setReason(e.target.value)} />
      {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="mt-5 flex justify-end gap-2">
        <button className="dkt-btn dkt-btn-quiet" onClick={() => onOpenChange(false)}>Cancel</button>
        <button className="dkt-btn dkt-btn-primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : null} Save</button>
      </div>
    </Modal>
  );
}

/* ───────────────────────── compare ───────────────────────── */

function CompareView({ overview, ids, setIds, call, onOpen }: { overview: Overview; ids: string[]; setIds: (ids: string[]) => void; call: Call; onOpen: (id: string) => void }) {
  const [details, setDetails] = React.useState<Record<string, SubmissionDetail>>({});
  const [loading, setLoading] = React.useState(false);
  React.useEffect(() => {
    const missing = ids.filter((id) => !details[id]);
    if (!missing.length) return;
    setLoading(true);
    Promise.all(missing.map((id) => call<SubmissionDetail>('GET', `/review/submissions/${id}`)))
      .then((list) => setDetails((prev) => ({ ...prev, ...Object.fromEntries(list.map((x) => [x.id, x])) })))
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, [ids, details, call]);

  const pickable = overview.submissions;
  const cols = ids.map((id) => details[id]).filter(Boolean) as SubmissionDetail[];
  const toggle = (id: string) => setIds(ids.includes(id) ? ids.filter((x) => x !== id) : ids.length >= 4 ? ids : [...ids, id]);
  const levelChecks = (n: 1 | 2) => (cols[0] ? (n === 1 ? cols[0].technicalDetail.level1.results : cols[0].technicalDetail.level2.results) : []);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white">Side-by-side</h1>
        <p className="mt-1 text-[13.5px] text-[color:var(--dk-text-2)]">Pick two to four submissions.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {pickable.map((s) => (
          <button key={s.id} onClick={() => toggle(s.id)} className={`rounded-full border px-3 py-1.5 text-[13px] ${ids.includes(s.id) ? 'border-transparent bg-[linear-gradient(135deg,rgba(138,79,208,0.5),rgba(210,60,132,0.45))] text-white' : 'border-white/10 text-[color:var(--dk-text-2)] hover:bg-white/[0.05]'}`} aria-pressed={ids.includes(s.id)}>
            {s.candidateLabel}{s.excluded ? ' (excluded)' : ''}
          </button>
        ))}
      </div>
      {loading ? <Spinner className="h-5 w-5 text-[color:var(--dk-text-2)]" /> : null}
      {cols.length >= 1 ? (
        <div className="dkt-card overflow-x-auto dkt-scroll">
          <table className="w-full text-left text-[13px]" style={{ minWidth: 220 + cols.length * 220 }}>
            <thead>
              <tr className="border-b border-white/[0.07]">
                <th scope="col" className="sticky left-0 bg-[#0f1016] px-4 py-3 text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)] w-[220px]">Measure</th>
                {cols.map((c) => (
                  <th key={c.id} scope="col" className="px-4 py-3">
                    <button className="font-display text-[14px] font-semibold text-white hover:underline" onClick={() => onOpen(c.id)}>{c.candidateLabel}</button>
                    <div className="mt-0.5"><StatusPill s={c} /></div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <CmpRow label="Curved" cols={cols} render={(c) => c.curve?.curved !== null && c.curve?.curved !== undefined ? <span className="font-code text-[16px] font-semibold dkt-sunset-text">{c.curve.curved.toFixed(1)}</span> : '—'} strong />
              <CmpRow label="Raw (100)" cols={cols} render={(c) => <Score v={c.raw} />} />
              <CmpRow label="Technical (60)" cols={cols} render={(c) => <Score v={c.technical.points} />} />
              {([1, 2] as const).map((n) => (
                <React.Fragment key={n}>
                  <CmpRow label={`Level ${n} (${n === 1 ? 33 : 27})`} cols={cols} render={(c) => <Score v={(n === 1 ? c.technical.level1 : c.technical.level2).points} dim />} />
                  {levelChecks(n).map((chk) => (
                    <CmpRow key={chk.id} label={chk.title} sub cols={cols} render={(c) => {
                      const r = (n === 1 ? c.technicalDetail.level1 : c.technicalDetail.level2).results.find((x) => x.id === chk.id);
                      return r?.passed ? <CheckCircle2 className="h-4 w-4 text-[color:var(--dk-pass)]" aria-label="passed" /> : <XCircle className="h-4 w-4 text-[color:var(--dk-fail)]" aria-label="failed" />;
                    }} />
                  ))}
                </React.Fragment>
              ))}
              {WRITTEN.map((w) => (
                <React.Fragment key={w.key}>
                  <CmpRow label={`${w.title} (20)`} cols={cols} render={(c) => c.written[w.key].status === 'complete' ? <Score v={c.written[w.key].points} /> : <span className="text-[color:var(--dk-warn)]">Pending</span>} />
                  {(cols[0]?.criteria[w.key] ?? []).map((cr) => (
                    <CmpRow key={cr.key} label={cr.title} sub cols={cols} render={(c) => {
                      const rec = [...c.writtenHistory].reverse().find((h) => h.response === w.key && h.status === 'complete');
                      const g = rec?.criteria?.criteria.find((x) => x.key === cr.key);
                      return g ? <span className="inline-flex items-center gap-2"><Pips n={g.points} /><span className="font-code">{g.points}</span></span> : '—';
                    }} />
                  ))}
                </React.Fragment>
              ))}
              <CmpRow label="Elapsed" cols={cols} render={(c) => minutes(c.timingDetail.elapsedSeconds)} />
              <CmpRow label="Practice runs (L1 · L2)" cols={cols} render={(c) => `${c.timingDetail.level1.practiceRuns} · ${c.timingDetail.level2.practiceRuns}`} />
              <CmpRow label="Runs with a failed check" cols={cols} render={(c) => `${c.timingDetail.level1.runsWithAFailedCheck} · ${c.timingDetail.level2.runsWithAFailedCheck}`} />
              <CmpRow label="First full pass" cols={cols} render={(c) => `${minutes(c.timingDetail.level1.firstFullPassSeconds)} · ${minutes(c.timingDetail.level2.firstFullPassSeconds)}`} />
              <CmpRow label="Input integrity" cols={cols} render={(c) => <IntegrityPill level={c.integrityDetail.level} />} />
              <CmpRow label="Pastes refused · copies replaced" sub cols={cols} render={(c) => c.integrityDetail.counts ? `${c.integrityDetail.counts.pasteBlocked + c.integrityDetail.counts.dropBlocked} · ${c.integrityDetail.counts.copyBlocked}` : '—'} />
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function CmpRow({ label, cols, render, sub = false, strong = false }: { label: string; cols: SubmissionDetail[]; render: (c: SubmissionDetail) => React.ReactNode; sub?: boolean; strong?: boolean }) {
  return (
    <tr className={`border-b border-white/[0.04] ${strong ? 'bg-white/[0.025]' : ''}`}>
      <th scope="row" className={`sticky left-0 bg-[#0f1016] px-4 py-2.5 font-normal ${sub ? 'pl-8 text-[12.5px] text-[color:var(--dk-text-3)]' : 'text-[color:var(--dk-text-2)]'}`}>{label}</th>
      {cols.map((c) => <td key={c.id} className="px-4 py-2.5 text-white">{render(c)}</td>)}
    </tr>
  );
}

/* ───────────────────────── cohorts ───────────────────────── */

function CohortsView({ overview, call, onChanged }: { overview: Overview; call: Call; onChanged: (o: Overview) => void }) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const act = async (c: CohortSummary, finalize: boolean) => {
    setBusy(c.key);
    setError(null);
    try {
      onChanged(await call<Overview>('POST', '/review/cohorts/finalize', { cohortKey: c.key, finalize, reason: finalize ? 'Cohort complete' : 'Reopened' }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white">Cohorts and curve</h1>
        <p className="mt-1 max-w-3xl text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
          A cohort is the same role, assessment version and round. Excluded submissions and pending written reviews are left out of the mean.
          Scores are provisional until you mark the cohort complete; you can reopen it if someone else joins the round.
        </p>
      </div>
      <div className="dkt-card p-5 font-code text-[13px] leading-relaxed text-[color:var(--dk-text-2)]">
        <div><span className="text-[color:var(--dk-text-3)]">raw</span> = technical(60) + qa_notes(20) + runbook(20)</div>
        <div><span className="text-[color:var(--dk-text-3)]">adjustment</span> = 0.20 × (raw − cohort_mean)</div>
        <div><span className="text-[color:var(--dk-text-3)]">curved</span> = round(clamp(raw + adjustment, 0, 100), 1)</div>
        <div className="mt-2 font-sans text-[12.5px] text-[color:var(--dk-text-3)]">Example: raw 40 and 50 in a two-person cohort (mean 45) curve to 39 and 51. Ties stay tied. A one-person cohort keeps its raw score.</div>
      </div>
      {error ? <p className="text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {overview.cohorts.length === 0 ? <p className="text-[color:var(--dk-text-3)]">No cohorts yet.</p> : overview.cohorts.map((c) => (
          <section key={c.key} className="dkt-card p-5" aria-label={`Cohort ${roundLabel(c.round)}`}>
            <div className="flex items-start gap-3">
              <div>
                <h2 className="font-display text-[16px] font-semibold text-white">{roundLabel(c.round)}</h2>
                <div className="mt-0.5 font-code text-[11.5px] text-[color:var(--dk-text-3)]">{c.role} · {c.assessmentVersion}</div>
              </div>
              <div className="ml-auto">{c.finalizedAt ? <Pill tone="pass">Complete</Pill> : <Pill tone="dusk">Open · provisional</Pill>}</div>
            </div>
            <dl className="mt-4 grid grid-cols-4 gap-3 text-[12.5px]">
              <Stat k="Included" v={c.included} />
              <Stat k="Graded" v={c.graded} />
              <Stat k="Excluded" v={c.excluded} />
              <Stat k="Mean raw" v={c.mean === null ? '—' : c.mean.toFixed(1)} />
            </dl>
            {c.pending.length ? (
              <p className="mt-3 text-[12.5px] text-[color:var(--dk-warn)]">Written review pending for: {c.pending.join(', ')}. Grade or exclude them before marking the cohort complete.</p>
            ) : null}
            {c.graded === 1 ? <p className="mt-3 text-[12.5px] text-[color:var(--dk-text-3)]">Only one graded submission: no peer comparison, raw stands.</p> : null}
            {c.finalizedAt ? <p className="mt-3 text-[12px] text-[color:var(--dk-text-3)]">Marked complete by {c.finalizedBy} on {when(c.finalizedAt)}.</p> : null}
            <div className="mt-4 flex justify-end">
              {c.finalizedAt ? (
                <button className="dkt-btn dkt-btn-quiet" onClick={() => act(c, false)} disabled={busy === c.key}>{busy === c.key ? <Spinner /> : null} Reopen</button>
              ) : (
                <button className="dkt-btn dkt-btn-primary" onClick={() => act(c, true)} disabled={busy === c.key || c.pending.length > 0 || c.graded === 0}>{busy === c.key ? <Spinner /> : <Check className="h-4 w-4" aria-hidden="true" />} Mark cohort complete</button>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────── answer key ───────────────────────── */

function AnswerKeyView({ call }: { call: Call }) {
  const [k, setK] = React.useState<AnswerKeyResponse | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { call<AnswerKeyResponse>('GET', '/review/answer-key').then(setK).catch((e: Error) => setError(e.message)); }, [call]);
  if (error) return <p className="text-[color:var(--dk-fail)]" role="alert">{error}</p>;
  if (!k) return <Spinner className="h-6 w-6 text-[color:var(--dk-text-2)]" />;
  const a = k.answerKey;
  const titleOf = (id: string) => k.levels.flatMap((l) => l.checks).find((c) => c.id === id)?.title ?? id;
  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3 rounded-xl border border-[rgba(255,197,107,0.3)] bg-[rgba(255,197,107,0.07)] p-3 text-[13px] text-[color:var(--dk-warn)]">
        <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" /> Interviewer only. This is served only to signed-in reviewers and is not part of the candidate site.
      </div>
      <h1 className="font-display text-2xl font-semibold text-white">{a.title}</h1>
      {a.levels.map((l) => (
        <Section key={l.level} title={`Level ${l.level}`} icon={<BookOpen className="h-4 w-4" />}>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-4 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
              <div><h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Root cause</h3><p>{l.rootCause}</p></div>
              {l.notTheCause ? <div><h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Not the cause</h3><p>{l.notTheCause}</p></div> : null}
              <div><h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Why the reference works</h3><p>{l.whyItWorks}</p></div>
              <div><h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Starter baseline</h3><p>{l.starterBaseline}</p></div>
              <div><h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Production caveat</h3><p>{l.productionCaveat}</p></div>
            </div>
            <div className="space-y-4">
              <div className="h-[260px] overflow-hidden rounded-xl border border-white/[0.07] bg-[#0c0d13]">
                <CodeEditor value={l.referenceSolution} readOnly ariaLabel={`Level ${l.level} reference solution`} />
              </div>
              <div>
                <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Common wrong fixes</h3>
                <ul className="space-y-2">
                  {l.commonWrongFixes.map((w) => (
                    <li key={w.fix} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-[13px]">
                      <div className="font-semibold text-white">{w.fix}</div>
                      <div className="mt-0.5 text-[color:var(--dk-text-2)]">{w.result}</div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </Section>
      ))}
      <Section title="Technical weights (60 points)" icon={<ListChecks className="h-4 w-4" />}>
        <p className="mb-3 text-[13px] text-[color:var(--dk-text-2)]">{a.technicalTotals}</p>
        <div className="grid gap-4 md:grid-cols-2">
          {Object.entries(k.rubric.technical.weights).map(([lvl, ws]) => (
            <table key={lvl} className="w-full text-left text-[13px]">
              <caption className="mb-1 text-left text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Level {lvl}</caption>
              <tbody>
                {Object.entries(ws).map(([id, w]) => (
                  <tr key={id} className="border-t border-white/[0.05]"><td className="py-1.5 pr-3 text-[color:var(--dk-text-2)]">{titleOf(id)}</td><td className="py-1.5 font-code text-white text-right">{w}</td></tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      </Section>
      <Section title="Written rubric (5 criteria × 0–4 each, 20 per response)" icon={<Scale className="h-4 w-4" />}>
        <dl className="mb-4 grid gap-1.5 text-[13px]">
          {Object.entries(k.rubric.written.anchors).map(([n, t]) => (
            <div key={n} className="flex gap-3"><dt className="font-code text-white w-4">{n}</dt><dd className="text-[color:var(--dk-text-2)]">{t}</dd></div>
          ))}
        </dl>
        <div className="grid gap-5 lg:grid-cols-2">
          {WRITTEN.map((w) => (
            <div key={w.key}>
              <h3 className="mb-2 text-[13px] font-semibold text-white">{w.title}</h3>
              <ul className="space-y-2">
                {k.rubric.written.criteria[w.key].map((c) => (
                  <li key={c.key} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-[12.5px]">
                    <div className="font-semibold text-white">{c.title}</div>
                    <div className="mt-0.5 leading-relaxed text-[color:var(--dk-text-2)]">{c.lookFor}</div>
                  </li>
                ))}
              </ul>
              <h4 className="mb-1.5 mt-4 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">What strong answers contain</h4>
              <ul className="space-y-1.5 text-[12.5px] leading-relaxed text-[color:var(--dk-text-2)]">
                {a.strongWritten[w.key].map((s, i) => <li key={i}>• {s}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </Section>
      <Section title="Input integrity" icon={<Keyboard className="h-4 w-4" />}>
        <p className="text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">{k.integrity.summary}</p>
        <div className="mt-4 grid gap-5 lg:grid-cols-2">
          <div>
            <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Enforced in the candidate page</h3>
            <ul className="space-y-1.5 text-[12.5px] leading-relaxed text-[color:var(--dk-text-2)]">{k.integrity.enforced.map((x, i) => <li key={i}>• {x}</li>)}</ul>
          </div>
          <div>
            <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Flagged for reviewers</h3>
            <ul className="space-y-1.5 text-[12.5px] leading-relaxed text-[color:var(--dk-text-2)]">{k.integrity.flagged.map((x, i) => <li key={i}>• {x}</li>)}</ul>
          </div>
        </div>
        <p className="mt-4 text-[12.5px] leading-relaxed text-[color:var(--dk-text-3)]">{k.integrity.limits}</p>
      </Section>
      <Section title="Interview follow-up questions" icon={<Users className="h-4 w-4" />}>
        <ol className="list-decimal space-y-2 pl-5 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
          {a.interviewFollowUps.map((q, i) => <li key={i}>{q}</li>)}
        </ol>
      </Section>
    </div>
  );
}

/* ───────────────────────── audit ───────────────────────── */

function AuditView({ call, labels }: { call: Call; labels: Record<string, string> }) {
  const [entries, setEntries] = React.useState<AuditEntry[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { call<{ entries: AuditEntry[] }>('GET', '/review/audit').then((r) => setEntries(r.entries)).catch((e: Error) => setError(e.message)); }, [call]);
  if (error) return <p className="text-[color:var(--dk-fail)]" role="alert">{error}</p>;
  if (!entries) return <Spinner className="h-6 w-6 text-[color:var(--dk-text-2)]" />;
  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold text-white">Audit log</h1>
      <p className="text-[13.5px] text-[color:var(--dk-text-2)]">Append-only: every grade, correction, exclusion, round change and cohort decision, newest first.</p>
      <div className="dkt-card p-4"><AuditTable entries={entries} labels={labels} /></div>
    </div>
  );
}

function AuditTable({ entries, labels = {} }: { entries: AuditEntry[]; labels?: Record<string, string> }) {
  if (!entries.length) return <p className="text-[13px] text-[color:var(--dk-text-3)]">Nothing recorded yet.</p>;
  const fmt = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
  return (
    <div className="overflow-x-auto dkt-scroll">
      <table className="w-full min-w-[760px] text-left text-[12.5px]">
        <thead>
          <tr className="text-[11px] uppercase tracking-wider text-[color:var(--dk-text-3)]">
            <th scope="col" className="py-2 pr-3 font-semibold">When</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Who</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Action</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Target</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Before → after</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Reason</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => (
            <tr key={i} className="border-t border-white/[0.05] align-top">
              <td className="py-2 pr-3 whitespace-nowrap text-[color:var(--dk-text-2)]">{when(e.at)}</td>
              <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{e.actor.startsWith('candidate:') ? 'candidate' : e.actor}</td>
              <td className="py-2 pr-3 font-code text-white">{e.action}</td>
              <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{e.target ? labels[e.target] ?? e.target.slice(0, 40) : ''}</td>
              <td className="py-2 pr-3 font-code text-[11.5px] text-[color:var(--dk-text-3)] max-w-[360px] break-words">
                {fmt(e.before) ? <span>{fmt(e.before)} → </span> : null}{fmt(e.after)}
              </td>
              <td className="py-2 pr-3 min-w-[180px] text-[color:var(--dk-text-2)]">{e.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
