/**
 * /assess: the candidate side of the DKS Technologies QA & Reliability
 * assessment.
 *
 * Durability rules this page keeps:
 * - The timer is computed from the server's start time, never from page load,
 *   so a refresh, a crash or a second device shows the same elapsed time.
 * - Every edit is written to this browser at once and to the server shortly
 *   after, each with a rising sequence number; on load the newer copy wins.
 * - Runs and the final submission carry client-generated ids, so a retry after
 *   a dropped connection returns the original result instead of a new one.
 * - Nothing here grades anything. Pass/fail per check comes from the server.
 */
import * as React from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import * as Accordion from '@radix-ui/react-accordion';
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, Circle, CloudOff, Copy, FileCode2,
  KeyRound, Keyboard, Loader2, Play, RotateCcw, Send, ShieldCheck, Timer, XCircle,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
  ApiError, api, clock, randomId, timeOfDay, wordCount, writeReviewToken,
  type CheckView, type Draft, type EntryResponse, type EvidencePanel, type IntegrityCounts, type PublicContent, type PublicLevel, type Receipt, type RunView, type SessionView, type WrittenKey,
} from './api';
import { DkMark, DkWordmark, Modal, Pill, Spinner } from './Brand';
import { useAssessDocument, useMediaQuery } from './hooks';
import { CodeEditor, type EditorGuard } from './CodeEditor';
import { COPY_NOTICE, IntegrityRecorder, mergeCounts } from './integrity';
import { IncidentDiagram, RuntimeComparison } from './Graphics';
import './assess.css';

/* ───────────────────────── local persistence ───────────────────────── */

const KEY = 'dkt-assess:qa-reliability-v1';

type Local = {
  token?: string;
  name?: string;
  email?: string;
  startedAt?: string;
  draft?: Draft;
  seq?: number;
  syncedSeq?: number;
  submitId?: string;
  receipt?: Receipt;
  lastRuns?: Record<string, RunView>;
  lastRunCode?: Record<string, string>;
  integrity?: IntegrityCounts;
};

function readLocal(): Local {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') as Local;
  } catch {
    return {};
  }
}

function writeLocal(patch: Partial<Local>): Local {
  const next = { ...readLocal(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* Storage full or blocked: the server copy still holds the work. */
  }
  return next;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ───────────────────────── page ───────────────────────── */

type Phase =
  | { kind: 'loading' }
  | { kind: 'landing'; notice?: string }
  | { kind: 'workspace'; session: SessionView; token: string; offline?: boolean }
  | { kind: 'receipt'; receipt: Receipt; startedAt?: string }
  | { kind: 'error'; message: string };

export default function AssessCandidate() {
  useAssessDocument('DKS Technologies · QA & Reliability assessment');
  const [content, setContent] = React.useState<PublicContent | null>(null);
  const [phase, setPhase] = React.useState<Phase>({ kind: 'loading' });

  const boot = React.useCallback(async () => {
    setPhase({ kind: 'loading' });
    let c: PublicContent;
    try {
      c = await api<PublicContent>('GET', '/content');
      setContent(c);
    } catch (e) {
      setPhase({ kind: 'error', message: (e as Error).message });
      return;
    }
    const local = readLocal();
    if (!local.token) {
      setPhase({ kind: 'landing' });
      return;
    }
    try {
      const s = await api<SessionView>('GET', '/session', { token: local.token });
      writeLocal({ startedAt: s.startedAt, name: s.candidateLabel });
      if (s.submitted && s.receipt) {
        writeLocal({ receipt: s.receipt });
        setPhase({ kind: 'receipt', receipt: s.receipt, startedAt: s.startedAt });
      } else {
        setPhase({ kind: 'workspace', session: s, token: local.token });
      }
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 401) {
        try { localStorage.removeItem(KEY); } catch { /* ignore */ }
        setPhase({ kind: 'landing', notice: err.message });
      } else if (err.status === 0 && local.startedAt) {
        setPhase({
          kind: 'workspace',
          token: local.token,
          offline: true,
          session: {
            candidateLabel: local.name ?? '',
            startedAt: local.startedAt,
            serverNow: new Date().toISOString(),
            submitted: false,
            receipt: null,
            draft: local.draft ?? {},
            draftSeq: 0,
            draftSavedAt: null,
            lastRuns: local.lastRuns ?? {},
            runCounts: {},
          },
        });
      } else {
        setPhase({ kind: 'error', message: err.message });
      }
    }
  }, []);

  React.useEffect(() => {
    boot();
  }, [boot]);

  /** Signs in with name and email. Resolves 'password' when the details belong to a reviewer. */
  const begin = async (name: string, email: string): Promise<'password' | void> => {
    const token = randomId(32);
    const r = await api<EntryResponse>('POST', '/session/start', { body: { token, name, email } });
    if ('next' in r) return 'password';
    const s = r;
    if (readLocal().startedAt !== s.startedAt) {
      try { localStorage.removeItem(KEY); } catch { /* the server copy is complete */ }
    }
    writeLocal({ token, name: s.candidateLabel, email, startedAt: s.startedAt });
    if (s.submitted && s.receipt) setPhase({ kind: 'receipt', receipt: s.receipt, startedAt: s.startedAt });
    else setPhase({ kind: 'workspace', session: s, token });
  };

  return (
    <div className="dkt dkt-page">
      {phase.kind === 'loading' && <LoadingScreen />}
      {phase.kind === 'error' && <ErrorScreen message={phase.message} onRetry={boot} />}
      {phase.kind === 'landing' && content && <Landing content={content} notice={phase.notice} onBegin={begin} />}
      {phase.kind === 'workspace' && content && (
        <Workspace
          content={content}
          session={phase.session}
          token={phase.token}
          startsOffline={!!phase.offline}
          onSubmitted={(receipt) => setPhase({ kind: 'receipt', receipt, startedAt: phase.session.startedAt })}
          onReload={boot}
        />
      )}
      {phase.kind === 'receipt' && <ReceiptScreen receipt={phase.receipt} startedAt={phase.startedAt} />}
    </div>
  );
}

/* ───────────────────────── simple screens ───────────────────────── */

function LoadingScreen() {
  return (
    <main id="main" className="min-h-[100dvh] grid place-items-center dkt-aurora">
      <div className="flex flex-col items-center gap-4 text-[color:var(--dk-text-2)]">
        <DkMark className="h-12 w-auto" />
        <div className="flex items-center gap-2 text-sm"><Spinner /> Loading your assessment…</div>
      </div>
    </main>
  );
}

function ErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <main id="main" className="min-h-[100dvh] grid place-items-center dkt-aurora px-4">
      <div className="dkt-card max-w-md w-full p-7 text-center">
        <CloudOff className="mx-auto h-8 w-8 text-[color:var(--dk-warn)]" aria-hidden="true" />
        <h1 className="font-display mt-4 text-xl font-semibold text-white">We can’t reach the assessment right now</h1>
        <p className="mt-2 text-sm text-[color:var(--dk-text-2)]">{message}</p>
        <p className="mt-2 text-sm text-[color:var(--dk-text-3)]">Anything you have already written is kept in this browser.</p>
        <button className="dkt-btn dkt-btn-primary mt-6" onClick={onRetry}>Try again</button>
      </div>
    </main>
  );
}

/* ───────────────────────── landing ───────────────────────── */

function Landing({ content, notice, onBegin }: { content: PublicContent; notice?: string; onBegin: (name: string, email: string) => Promise<'password' | void> }) {
  const navigate = useNavigate();
  const [name, setName] = React.useState(() => readLocal().name ?? '');
  const [email, setEmail] = React.useState(() => readLocal().email ?? '');
  const [password, setPassword] = React.useState('');
  const [needsPassword, setNeedsPassword] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  const valid = name.trim().length >= 2 && name.trim().length <= 80 && /^\S+@\S+\.\S+$/.test(email.trim()) && (!needsPassword || password.length > 0);

  const changeIdentity = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    if (needsPassword) {
      setNeedsPassword(false);
      setPassword('');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (needsPassword) {
        const r = await api<{ token: string }>('POST', '/review/login', { body: { email: email.trim(), password } });
        writeReviewToken(r.token);
        navigate('/assess/review');
        return;
      }
      if ((await onBegin(name.trim(), email.trim())) === 'password') {
        setNeedsPassword(true);
        setBusy(false);
        window.setTimeout(() => passwordRef.current?.focus(), 0);
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-[100dvh] dkt-aurora">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 sm:px-8 py-5">
        <DkWordmark sub="Hiring assessment" />
        <Pill tone="neutral"><ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> Synthetic data only</Pill>
      </header>

      <main id="main" className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-8 pb-16 pt-6 lg:grid-cols-[1.25fr_1fr] lg:gap-14 lg:pt-12">
        <section className="dkt-rise">
          <div className="text-[13px] font-medium uppercase tracking-[0.16em] text-[color:var(--dk-text-3)]">Technical assessment</div>
          <h1 className="font-display mt-3 text-[2.35rem] leading-[1.08] font-semibold text-white sm:text-5xl">
            {content.roleTitle}
          </h1>
          <p className="mt-5 max-w-xl text-[1.05rem] leading-relaxed text-[color:var(--dk-text-2)]">
            Two short debugging levels on a fictional support product called <span className="text-white font-medium">LYNE</span>, then two written responses: your QA notes and a launch recommendation. Everything runs here in the browser against a simulator.
          </p>

          <div className="mt-8 grid gap-3 sm:grid-cols-2">
            {content.levels.map((l) => (
              <div key={l.id} className="dkt-card p-4">
                <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">
                  <span className="grid h-5 w-5 place-items-center rounded-md bg-white/[0.06] text-[11px] text-white">{l.id}</span> Level {l.id}
                </div>
                <div className="mt-2 font-display font-semibold text-white leading-snug">{l.title}</div>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">{l.tagline}</p>
              </div>
            ))}
          </div>

          <dl className="mt-8 grid gap-x-8 gap-y-5 sm:grid-cols-2 text-[14px]">
            <Fact icon={<Timer className="h-4 w-4" />} title={`About ${content.suggestedMinutes} minutes, suggested`}>
              It is not a time limit and you will never be locked out. Take what you need.
            </Fact>
            <Fact icon={<Circle className="h-4 w-4" />} title="What is recorded">
              Elapsed time from Begin to Submit, each test run and which checks failed, your code and your written answers, and how input arrives (typing rhythm and pointer movement) so reviewers can tell typing from automated control.
            </Fact>
            <Fact icon={<Keyboard className="h-4 w-4" />} title="Type your code">
              Pasting into the code editors is turned off and the brief cannot be copied out. Work in your own editor if you like, then type your solution in here. Written answers accept paste.
            </Fact>
            <Fact icon={<ShieldCheck className="h-4 w-4" />} title="Fictional and synthetic">
              No production systems, no credentials, no real customer data. Every record you see is made up.
            </Fact>
            <Fact icon={<Check className="h-4 w-4" />} title="Nothing to download or email">
              Your work saves as you go and survives a refresh. Submitting once sends everything to DKS Technologies.
            </Fact>
          </dl>
        </section>

        <section className="lg:pt-10 dkt-rise" style={{ animationDelay: '60ms' }}>
          <form onSubmit={submit} className="dkt-ring dkt-card p-6 sm:p-7 bg-[#101119]/80 backdrop-blur" aria-labelledby="begin-title">
            <h2 id="begin-title" className="font-display text-xl font-semibold text-white">Begin when you’re ready</h2>
            <p className="mt-1.5 text-sm text-[color:var(--dk-text-2)]">
              The timer starts when you press Begin and appears in the upper right.
            </p>
            {notice ? (
              <div className="mt-4 flex gap-2 rounded-xl border border-[rgba(255,197,107,0.3)] bg-[rgba(255,197,107,0.08)] p-3 text-[13px] text-[color:var(--dk-warn)]" role="status">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" /> {notice}
              </div>
            ) : null}
            <label htmlFor="cand-name" className="mt-6 block text-[13px] font-medium text-[color:var(--dk-text)]">Full name</label>
            <input
              id="cand-name"
              className="dkt-input mt-2"
              autoComplete="name"
              maxLength={80}
              value={name}
              onChange={changeIdentity(setName)}
              placeholder="e.g. Jordan Reid"
            />
            <label htmlFor="cand-email" className="mt-4 block text-[13px] font-medium text-[color:var(--dk-text)]">Email</label>
            <input
              id="cand-email"
              className="dkt-input mt-2"
              type="email"
              autoComplete="email"
              inputMode="email"
              maxLength={254}
              value={email}
              onChange={changeIdentity(setEmail)}
              placeholder="you@example.com"
              aria-describedby="cand-help"
            />
            <p id="cand-help" className="mt-2 text-[12.5px] text-[color:var(--dk-text-3)]">
              Use the name and email your invitation was sent to. Entering them again later, on any device, continues where you left off.
            </p>
            {needsPassword ? (
              <div className="dkt-rise mt-4">
                <label htmlFor="cand-password" className="block text-[13px] font-medium text-[color:var(--dk-text)]">Password</label>
                <input
                  id="cand-password"
                  ref={passwordRef}
                  className="dkt-input mt-2"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            ) : null}
            {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
            <button type="submit" className="dkt-btn dkt-btn-primary mt-6 !w-full !min-h-[48px] !text-[15px]" disabled={!valid || busy}>
              {busy ? <Spinner /> : needsPassword ? <KeyRound className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />} {needsPassword ? 'Sign in' : 'Begin assessment'}
            </button>
            <ul className="mt-6 space-y-2 text-[12.5px] text-[color:var(--dk-text-3)]">
              <li className="flex gap-2"><Check className="h-3.5 w-3.5 mt-0.5 text-[color:var(--dk-pass)] shrink-0" aria-hidden="true" /> Run the tests as often as you like; running the starter code to see the baseline costs nothing.</li>
              <li className="flex gap-2"><Check className="h-3.5 w-3.5 mt-0.5 text-[color:var(--dk-pass)] shrink-0" aria-hidden="true" /> Use one browser tab. If you close it, come back to this page and enter the same name and email to continue.</li>
              <li className="flex gap-2"><Keyboard className="h-3.5 w-3.5 mt-0.5 text-[#c9b5ff] shrink-0" aria-hidden="true" /> Code is typed, not pasted. Copy and paste within your own code still works.</li>
            </ul>
          </form>
          <PreviewCard />
        </section>
      </main>

      <footer className="mx-auto max-w-6xl px-4 sm:px-8 pb-8 text-[12px] text-[color:var(--dk-text-3)]">
        DKS Technologies · Candidate assessment · LYNE is used here as a fictional scenario.
      </footer>
    </div>
  );
}

function Fact({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <div className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/[0.05] text-[#c9b5ff]" aria-hidden="true">{icon}</div>
      <div>
        <dt className="font-semibold text-white">{title}</dt>
        <dd className="mt-0.5 leading-relaxed text-[color:var(--dk-text-2)]">{children}</dd>
      </div>
    </div>
  );
}

function PreviewCard() {
  const rows: [boolean, string][] = [
    [true, 'Ordinary submission'],
    [false, 'Lost response after commit'],
    [true, 'Distinct requests with identical text'],
  ];
  return (
    <div className="mt-6 hidden lg:block dkt-panel overflow-hidden opacity-90" aria-hidden="true">
      <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-[12px] text-[color:var(--dk-text-3)]">
        <span className="h-2.5 w-2.5 rounded-full bg-[#ff6b7d]/70" /><span className="h-2.5 w-2.5 rounded-full bg-[#ffc56b]/70" /><span className="h-2.5 w-2.5 rounded-full bg-[#3ddc97]/70" />
        <span className="ml-2 font-code">test console</span>
      </div>
      <div className="space-y-2 p-4 font-code text-[12.5px]">
        {rows.map(([ok, t]) => (
          <div key={t} className="flex items-center gap-2">
            {ok ? <CheckCircle2 className="h-4 w-4 text-[color:var(--dk-pass)]" /> : <XCircle className="h-4 w-4 text-[color:var(--dk-fail)]" />}
            <span className="text-[color:var(--dk-text-2)]">{t}</span>
          </div>
        ))}
        <div className="pt-1 text-[color:var(--dk-text-3)]">expected 1 ticket · actual 2 tickets</div>
      </div>
    </div>
  );
}

/* ───────────────────────── workspace ───────────────────────── */

/** Clipboard guards for the editors: "edit" for the candidate's code, "brief" for read-only material. */
const GuardContext = React.createContext<{ edit: EditorGuard; brief: EditorGuard } | null>(null);

type SaveState = 'saved' | 'pending' | 'saving' | 'offline';
type ViewKey = 'level1' | 'level2' | 'written';

function viewOf(d: Draft): ViewKey {
  return d.view === 'written' ? 'written' : d.level === 2 ? 'level2' : 'level1';
}

function Workspace({
  content, session, token, startsOffline, onSubmitted, onReload,
}: {
  content: PublicContent;
  session: SessionView;
  token: string;
  startsOffline: boolean;
  onSubmitted: (r: Receipt) => void;
  onReload: () => void;
}) {
  const [L1, L2] = content.levels;
  const desktop = useMediaQuery('(min-width: 1024px)');

  /* ---- draft: merge local and server copies, newest sequence wins ---- */
  const init = React.useMemo(() => {
    const local = readLocal();
    const base: Draft = { level: 1, view: 'level', code1: L1.starterCode, code2: L2.starterCode, qaNotes: '', runbook: '' };
    const localSeq = local.seq ?? 0;
    const serverSeq = session.draftSeq ?? 0;
    const pick = local.draft && localSeq > serverSeq ? local.draft : serverSeq > 0 ? session.draft : local.draft ?? {};
    const draft: Draft = { ...base, ...pick } as Draft;
    if (typeof draft.code1 !== 'string') draft.code1 = L1.starterCode;
    if (typeof draft.code2 !== 'string') draft.code2 = L2.starterCode;
    return { draft, seq: Math.max(localSeq, serverSeq), synced: serverSeq };
  }, [L1.starterCode, L2.starterCode, session]);

  const [draft, setDraft] = React.useState<Draft>(init.draft);
  const draftRef = React.useRef(init.draft);
  const seqRef = React.useRef(init.seq);
  const syncedRef = React.useRef(init.synced);
  const [saveState, setSaveState] = React.useState<SaveState>(startsOffline ? 'offline' : init.seq > init.synced ? 'pending' : 'saved');
  const [savedAt, setSavedAt] = React.useState<string | null>(session.draftSavedAt);
  const [otherTab, setOtherTab] = React.useState(false);
  const syncTimer = React.useRef<number | undefined>(undefined);
  const inflight = React.useRef(false);
  const [closed, setClosed] = React.useState(false);

  const sync = React.useCallback(async () => {
    window.clearTimeout(syncTimer.current);
    if (inflight.current) {
      syncTimer.current = window.setTimeout(() => void sync(), 500);
      return;
    }
    const seq = seqRef.current;
    if (seq <= syncedRef.current) {
      setSaveState('saved');
      return;
    }
    inflight.current = true;
    setSaveState('saving');
    try {
      const r = await api<{ saved: boolean; savedAt: string | null }>('PUT', '/session/draft', { body: { seq, draft: draftRef.current }, token });
      if (!r.saved) {
        /* The server already holds a higher sequence (another tab). Jump past it
           so the copy in front of this person is the one kept. */
        seqRef.current += 1000;
        writeLocal({ seq: seqRef.current });
        syncTimer.current = window.setTimeout(() => void sync(), 50);
      } else {
        syncedRef.current = Math.max(syncedRef.current, seq);
        writeLocal({ syncedSeq: syncedRef.current });
        setSavedAt(r.savedAt);
        if (seqRef.current > syncedRef.current) syncTimer.current = window.setTimeout(() => void sync(), 600);
        else setSaveState('saved');
      }
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409) {
        setClosed(true);
        setSaveState('saved');
      } else {
        setSaveState('offline');
        syncTimer.current = window.setTimeout(() => void sync(), 5000);
      }
    } finally {
      inflight.current = false;
    }
  }, [token]);

  const update = React.useCallback((patch: Partial<Draft>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    seqRef.current += 1;
    writeLocal({ draft: next, seq: seqRef.current });
    setDraft(next);
    setSaveState((s) => (s === 'offline' ? 'offline' : 'pending'));
    window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(() => void sync(), 1200);
  }, [sync]);

  /* First sync if the local copy was ahead, plus flush on hide and a reload guard. */
  React.useEffect(() => {
    if (seqRef.current > syncedRef.current) void sync();
    const flush = () => {
      if (seqRef.current > syncedRef.current) {
        api('PUT', '/session/draft', { body: { seq: seqRef.current, draft: draftRef.current }, token, keepalive: true }).catch(() => undefined);
      }
    };
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      flush();
      e.preventDefault();
      e.returnValue = '';
    };
    const onStorage = (e: StorageEvent) => { if (e.key === KEY) setOtherTab(true); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('storage', onStorage);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('storage', onStorage);
      window.clearTimeout(syncTimer.current);
    };
  }, [sync, token]);

  /* ---- timer from the server's start time ---- */
  const offsetMs = React.useMemo(() => Date.parse(session.serverNow) - Date.now(), [session.serverNow]);
  const startedMs = Date.parse(session.startedAt);

  /* ---- input integrity: typed code, no copying out, automation signals ---- */
  const recorderRef = React.useRef<IntegrityRecorder | null>(null);
  const [blocked, setBlocked] = React.useState<'paste' | 'drop' | 'bulk' | null>(null);
  const [copyToast, setCopyToast] = React.useState(false);
  const toastTimer = React.useRef<number | undefined>(undefined);
  const showCopyToast = React.useCallback(() => {
    setCopyToast(true);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setCopyToast(false), 3200);
  }, []);
  const serverIntegrity = session.integrity ?? null;

  React.useEffect(() => {
    const rec = new IntegrityRecorder(startedMs, mergeCounts(readLocal().integrity, serverIntegrity));
    recorderRef.current = rec;
    let unsent = false;
    let tick = 0;
    const save = () => {
      if (!rec.dirty) return;
      rec.dirty = false;
      writeLocal({ integrity: rec.counts });
      unsent = true;
    };
    const send = (keepalive: boolean) => {
      save();
      if (!unsent) return;
      unsent = false;
      api('PUT', '/session/integrity', { body: { counts: rec.counts }, token, keepalive }).catch(() => { unsent = true; });
    };
    const timer = window.setInterval(() => {
      tick += 1;
      save();
      if (tick % 4 === 0) send(false);
    }, 5000);
    const onHide = () => { if (document.visibilityState === 'hidden') send(true); };
    const onPageHide = () => send(true);
    const inField = (t: EventTarget | null) => {
      const el = t instanceof Element ? t : t instanceof Node ? t.parentElement : null;
      return !!el?.closest('textarea, input');
    };
    const onCopy = (e: ClipboardEvent) => {
      if (e.defaultPrevented || inField(e.target)) return;
      const text = window.getSelection()?.toString() ?? '';
      if (!text.trim()) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', COPY_NOTICE);
      rec.note('copyBlocked', `${text.length} characters from the brief`);
      showCopyToast();
    };
    const onDragStart = (e: DragEvent) => {
      if (!inField(e.target)) e.preventDefault();
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('dragstart', onDragStart, true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('dragstart', onDragStart, true);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      send(true);
      rec.dispose();
      recorderRef.current = null;
    };
  }, [startedMs, serverIntegrity, token, showCopyToast]);

  const guards = React.useMemo(() => {
    const msSinceKey = () => recorderRef.current?.msSinceKey() ?? Number.POSITIVE_INFINITY;
    const onBlocked = (kind: 'paste' | 'drop' | 'bulk') => {
      if (kind === 'paste') recorderRef.current?.note('pasteBlocked', 'paste into a code editor');
      if (kind === 'drop') recorderRef.current?.note('dropBlocked', 'text dropped on a code editor');
      setBlocked(kind);
    };
    const onCopyOut = () => {
      recorderRef.current?.note('copyBlocked', 'copy from read-only code');
      showCopyToast();
    };
    const onOwnPaste = (chars: number) => recorderRef.current?.ownPaste(chars);
    const edit: EditorGuard = { mode: 'edit', msSinceKey, onBlocked, onCopyOut, onOwnPaste };
    const brief: EditorGuard = { mode: 'brief', msSinceKey, onBlocked, onCopyOut, onOwnPaste };
    return { edit, brief };
  }, [showCopyToast]);

  /* ---- runs ---- */
  const [runs, setRuns] = React.useState<Record<string, RunView | undefined>>(() => ({ ...(readLocal().lastRuns ?? {}), ...session.lastRuns }));
  const [runCounts, setRunCounts] = React.useState<Record<string, number>>(session.runCounts ?? {});
  const [running, setRunning] = React.useState<Record<string, boolean>>({});
  const [runError, setRunError] = React.useState<Record<string, string | null>>({});
  const [lastRunCode, setLastRunCode] = React.useState<Record<string, string>>(() => readLocal().lastRunCode ?? {});
  const [announce, setAnnounce] = React.useState('');

  const runTests = React.useCallback(async (level: 1 | 2) => {
    if (running[level] || closed) return;
    const code = level === 1 ? draftRef.current.code1 : draftRef.current.code2;
    const clientRunId = randomId(12);
    setRunning((r) => ({ ...r, [level]: true }));
    setRunError((r) => ({ ...r, [level]: null }));
    setAnnounce(`Running level ${level} tests`);
    try {
      let result: RunView | null = null;
      for (let attempt = 0; ; attempt++) {
        try {
          result = await api<RunView>('POST', '/run', { body: { level, code, clientRunId }, token });
          break;
        } catch (e) {
          const err = e as ApiError;
          if ((err.status === 0 || err.status >= 500) && attempt < 2) {
            await sleep(1200 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }
      const r = result as RunView;
      setRuns((prev) => {
        const next = { ...prev, [level]: r };
        writeLocal({ lastRuns: next as Record<string, RunView> });
        return next;
      });
      setLastRunCode((prev) => {
        const next = { ...prev, [level]: code };
        writeLocal({ lastRunCode: next });
        return next;
      });
      setRunCounts((c) => ({ ...c, [level]: (c[level] ?? 0) + 1 }));
      setAnnounce(`Level ${level}: ${r.passed} of ${r.total} checks passed`);
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409) setClosed(true);
      setRunError((r) => ({ ...r, [level]: err.message }));
      setAnnounce(`Level ${level} run failed: ${err.message}`);
    } finally {
      setRunning((r) => ({ ...r, [level]: false }));
    }
  }, [running, closed, token]);

  /* ---- submit ---- */
  const [submitOpen, setSubmitOpen] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const doSubmit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    const local = readLocal();
    const submitId = local.submitId ?? randomId(12);
    writeLocal({ submitId });
    const d = draftRef.current;
    try {
      let res: { repeated: boolean; receipt: Receipt } | null = null;
      for (let attempt = 0; ; attempt++) {
        try {
          res = await api<{ repeated: boolean; receipt: Receipt }>('POST', '/submit', {
            body: { code1: d.code1, code2: d.code2, qaNotes: d.qaNotes, runbook: d.runbook, clientSubmitId: submitId, integrity: recorderRef.current?.counts ?? readLocal().integrity ?? null },
            token,
          });
          break;
        } catch (e) {
          const err = e as ApiError;
          if ((err.status === 0 || err.status >= 500) && attempt < 2) {
            await sleep(1500 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }
      const receipt = (res as { receipt: Receipt }).receipt;
      writeLocal({ receipt });
      window.clearTimeout(syncTimer.current);
      onSubmitted(receipt);
    } catch (e) {
      setSubmitError((e as Error).message);
      setSubmitting(false);
    }
  };

  const view = viewOf(draft);
  const setView = (v: ViewKey) => update(v === 'written' ? { view: 'written' } : { view: 'level', level: v === 'level2' ? 2 : 1 });
  const minChars = content.writtenLimits.minChars;
  const writtenReady = draft.qaNotes.trim().length >= minChars && draft.runbook.trim().length >= minChars;

  const tabs: { key: ViewKey; label: string; short: string; badge: React.ReactNode }[] = [
    { key: 'level1', label: 'Level 1 · Duplicate tickets', short: 'Level 1', badge: <RunBadge run={runs[1]} /> },
    { key: 'level2', label: 'Level 2 · Audit log', short: 'Level 2', badge: <RunBadge run={runs[2]} /> },
    {
      key: 'written', label: 'Written responses', short: 'Written',
      badge: writtenReady ? <CheckCircle2 className="h-3.5 w-3.5 text-[color:var(--dk-pass)]" aria-label="both responses long enough" /> : null,
    },
  ];

  const levelPane = (lvl: PublicLevel) => {
    const key = String(lvl.id);
    const code = lvl.id === 1 ? draft.code1 : draft.code2;
    const props = {
      level: lvl,
      code,
      onCode: (v: string) => update(lvl.id === 1 ? { code1: v } : { code2: v }),
      run: runs[key],
      runs: runCounts[key] ?? 0,
      running: !!running[key],
      error: runError[key] ?? null,
      stale: !!runs[key] && lastRunCode[key] !== undefined && lastRunCode[key] !== code,
      onRun: () => void runTests(lvl.id),
      onReset: () => update(lvl.id === 1 ? { code1: lvl.starterCode } : { code2: lvl.starterCode }),
      closed,
    };
    return desktop ? <LevelDesktop key={lvl.id} {...props} /> : <LevelMobile key={lvl.id} {...props} />;
  };

  return (
    <GuardContext.Provider value={guards}>
    <div className="relative flex h-[100dvh] flex-col overflow-hidden">
      <WorkspaceHeader
        label={session.candidateLabel}
        tabs={tabs}
        view={view}
        onView={setView}
        saveState={saveState}
        savedAt={savedAt}
        startedMs={startedMs}
        offsetMs={offsetMs}
        suggestedMinutes={content.suggestedMinutes}
        onSubmit={() => setSubmitOpen(true)}
        onRetrySave={() => void sync()}
      />
      <div className="sr-only" aria-live="polite" role="status">{announce}</div>
      {otherTab || closed ? (
        <div className="flex items-center gap-2 border-b border-[rgba(255,197,107,0.25)] bg-[rgba(255,197,107,0.08)] px-4 py-2 text-[13px] text-[color:var(--dk-warn)]" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {closed
            ? 'This assessment has already been submitted from another tab or device.'
            : 'This assessment was changed in another tab. Use a single tab so one copy of your work is kept.'}
          <button className="dkt-btn dkt-btn-ghost !min-h-0 !px-2 !py-1 ml-auto !text-[12.5px]" onClick={onReload}>Reload</button>
        </div>
      ) : null}
      <main id="main" className="min-h-0 flex-1" role="tabpanel" aria-labelledby={`tab-${view}`}>
        {view === 'level1' && levelPane(L1)}
        {view === 'level2' && levelPane(L2)}
        {view === 'written' && (
          <WrittenView content={content} draft={draft} update={update} runs={runs} />
        )}
      </main>

      <SubmitDialog
        open={submitOpen}
        onOpenChange={(v) => { if (!submitting) setSubmitOpen(v); }}
        content={content}
        draft={draft}
        runs={runs}
        lastRunCode={lastRunCode}
        submitting={submitting}
        error={submitError}
        onConfirm={doSubmit}
        onGo={(v) => { setSubmitOpen(false); setView(v); }}
      />

      <Modal
        open={blocked !== null}
        onOpenChange={(v) => { if (!v) setBlocked(null); }}
        title={blocked === 'bulk' ? 'Code has to be typed' : 'Copy and paste is turned off'}
        description={blocked === 'bulk'
          ? 'Text arrived in the editor without key presses, so it was not added. Please type out your solution.'
          : 'Copy and pasting isn’t allowed for this assessment. Please type out whatever coding solution you have completed in your IDE of choice.'}
      >
        <p className="text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
          Copy and paste within your own code in the editor still works. Your written answers accept paste.
        </p>
        <div className="mt-5 flex justify-end">
          <button className="dkt-btn dkt-btn-primary" onClick={() => setBlocked(null)} autoFocus>
            <Keyboard className="h-4 w-4" aria-hidden="true" /> I’ll type it
          </button>
        </div>
      </Modal>

      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed inset-x-0 bottom-5 z-[70] flex justify-center px-4 transition-all duration-200 ${copyToast ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'}`}
      >
        {copyToast ? (
          <div className="flex items-center gap-2 rounded-full border border-white/10 bg-[#16172080] px-4 py-2 text-[13px] text-white shadow-2xl backdrop-blur">
            <Keyboard className="h-4 w-4 text-[#c9b5ff]" aria-hidden="true" /> Copying from the assessment is turned off. Type what you need.
          </div>
        ) : null}
      </div>
    </div>
    </GuardContext.Provider>
  );
}

function RunBadge({ run }: { run?: RunView }) {
  if (!run || run.passed === null || run.total === null) return null;
  const all = run.passed === run.total;
  return (
    <span className={`rounded-md px-1.5 py-px font-code text-[11px] ${all ? 'bg-[color:var(--dk-pass-bg)] text-[color:var(--dk-pass)]' : 'bg-white/[0.06] text-[color:var(--dk-text-2)]'}`}>
      {run.passed}/{run.total}
    </span>
  );
}

/* ───────────────────────── header, timer, save status ───────────────────────── */

function WorkspaceHeader({
  label, tabs, view, onView, saveState, savedAt, startedMs, offsetMs, suggestedMinutes, onSubmit, onRetrySave,
}: {
  label: string;
  tabs: { key: ViewKey; label: string; short: string; badge: React.ReactNode }[];
  view: ViewKey;
  onView: (v: ViewKey) => void;
  saveState: SaveState;
  savedAt: string | null;
  startedMs: number;
  offsetMs: number;
  suggestedMinutes: number;
  onSubmit: () => void;
  onRetrySave: () => void;
}) {
  const desktop = useMediaQuery('(min-width: 1024px)');
  const wide = useMediaQuery('(min-width: 1360px)');
  const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const n = tabs.length;
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
    onView(tabs[j].key);
    tabRefs.current[j]?.focus();
  };
  const tablist = (compact: boolean) => (
    <div role="tablist" aria-label="Assessment sections" className={`flex items-center gap-1 ${compact ? 'overflow-x-auto dkt-scroll px-3 pb-2' : ''}`}>
      {tabs.map((t, i) => (
        <button
          key={t.key}
          id={`tab-${t.key}`}
          ref={(el) => { tabRefs.current[i] = el; }}
          role="tab"
          aria-selected={view === t.key}
          aria-controls="main"
          tabIndex={view === t.key ? 0 : -1}
          className="dkt-tab"
          onClick={() => onView(t.key)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {compact || !wide ? t.short : t.label} {t.badge}
        </button>
      ))}
    </div>
  );
  return (
    <header className="shrink-0 border-b border-white/[0.07] bg-[#0b0c11]/95 backdrop-blur supports-[backdrop-filter]:bg-[#0b0c11]/80">
      <div className="flex h-14 items-center gap-3 px-3 sm:px-4">
        <div className="shrink-0 sm:hidden" title={`DKS Technologies · ${label}`}>
          <DkMark className="h-7 w-auto" />
          <span className="sr-only">DKS Technologies, {label}</span>
        </div>
        <div className="hidden min-w-0 shrink-0 sm:block sm:max-w-[40vw] lg:max-w-[220px]">
          <DkWordmark sub={label} />
        </div>
        {desktop ? <nav className="mx-auto" aria-label="Sections">{tablist(false)}</nav> : null}
        <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
          <SaveIndicator state={saveState} savedAt={savedAt} onRetry={onRetrySave} />
          <ElapsedTimer startedMs={startedMs} offsetMs={offsetMs} suggestedMinutes={suggestedMinutes} />
          <button className="dkt-btn dkt-btn-primary !min-h-[36px] !px-3 sm:!px-4" onClick={onSubmit}>
            <Send className="h-4 w-4" aria-hidden="true" /><span className="hidden sm:inline">Submit assessment</span><span className="sm:hidden">Submit</span>
          </button>
        </div>
      </div>
      {!desktop ? <nav aria-label="Sections">{tablist(true)}</nav> : null}
    </header>
  );
}

function ElapsedTimer({ startedMs, offsetMs, suggestedMinutes }: { startedMs: number; offsetMs: number; suggestedMinutes: number }) {
  const [now, setNow] = React.useState(() => Date.now() + offsetMs);
  React.useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now() + offsetMs), 1000);
    return () => window.clearInterval(id);
  }, [offsetMs]);
  const secs = Math.max(0, Math.floor((now - startedMs) / 1000));
  const frac = Math.min(1, secs / (suggestedMinutes * 60));
  const r = 9;
  const circ = 2 * Math.PI * r;
  const mins = Math.floor(secs / 60);
  return (
    <div
      className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] py-1 pl-1.5 pr-2.5"
      title={`Elapsed since you pressed Begin. Suggested time ${suggestedMinutes} minutes; there is no limit.`}
    >
      <svg viewBox="0 0 24 24" className="h-6 w-6 -rotate-90" aria-hidden="true">
        <defs>
          <linearGradient id="dkt-timer" x1="0" x2="1" y1="0" y2="1">
            <stop offset="0" stopColor="#4a5be0" /><stop offset="0.6" stopColor="#d23c84" /><stop offset="1" stopColor="#ff8a6b" />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="3" />
        <circle cx="12" cy="12" r={r} fill="none" stroke="url(#dkt-timer)" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${circ * frac} ${circ}`} />
      </svg>
      <span className="font-code text-[13.5px] font-semibold tabular-nums text-white" aria-hidden="true">{clock(secs)}</span>
      <span className="sr-only">Elapsed time {mins} minutes</span>
    </div>
  );
}

function SaveIndicator({ state, savedAt, onRetry }: { state: SaveState; savedAt: string | null; onRetry: () => void }) {
  if (state === 'offline') {
    return (
      <button onClick={onRetry} className="hidden sm:flex items-center gap-1.5 text-[12.5px] text-[color:var(--dk-warn)] hover:underline" title="Saved in this browser. Click to retry saving to DKS Technologies.">
        <CloudOff className="h-4 w-4" aria-hidden="true" /> Saved on this device
      </button>
    );
  }
  return (
    <div className="hidden sm:flex items-center gap-1.5 text-[12.5px] text-[color:var(--dk-text-3)]" title={savedAt ? `Last saved to DKS Technologies at ${timeOfDay(savedAt)}` : undefined}>
      {state === 'saved' ? <Check className="h-4 w-4 text-[color:var(--dk-pass)]" aria-hidden="true" /> : <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
      <span className="hidden md:inline">{state === 'saved' ? (savedAt ? `Saved ${timeOfDay(savedAt)}` : 'Saved') : 'Saving…'}</span>
    </div>
  );
}

/* ───────────────────────── level views ───────────────────────── */

type LevelProps = {
  level: PublicLevel;
  code: string;
  onCode: (v: string) => void;
  run?: RunView;
  runs: number;
  running: boolean;
  error: string | null;
  stale: boolean;
  onRun: () => void;
  onReset: () => void;
  closed: boolean;
};

function LevelDesktop(p: LevelProps) {
  return (
    <PanelGroup direction="horizontal" autoSaveId="dkt-split-h" className="h-full">
      <Panel defaultSize={42} minSize={26} className="min-h-0">
        <div className="relative h-full overflow-y-auto dkt-scroll">
          <Brief level={p.level} run={p.run} />
        </div>
      </Panel>
      <PanelResizeHandle className="dkt-handle-x" aria-label="Resize brief and editor" />
      <Panel defaultSize={58} minSize={34} className="min-h-0">
        <PanelGroup direction="vertical" autoSaveId="dkt-split-v" className="h-full">
          <Panel defaultSize={60} minSize={25} className="min-h-0">
            <EditorPane {...p} />
          </Panel>
          <PanelResizeHandle className="dkt-handle-y" aria-label="Resize editor and test console" />
          <Panel defaultSize={40} minSize={18} className="min-h-0">
            <ConsolePane {...p} />
          </Panel>
        </PanelGroup>
      </Panel>
    </PanelGroup>
  );
}

function LevelMobile(p: LevelProps) {
  return (
    <div className="relative h-full overflow-y-auto dkt-scroll">
      <Brief level={p.level} run={p.run} />
      <div className="px-3 pb-3">
        <div className="h-[62vh] min-h-[360px] overflow-hidden rounded-2xl border border-white/[0.08]">
          <EditorPane {...p} />
        </div>
        <div className="mt-3 overflow-hidden rounded-2xl border border-white/[0.08]">
          <ConsolePane {...p} autoHeight />
        </div>
      </div>
    </div>
  );
}

function Brief({ level, run }: { level: PublicLevel; run?: RunView }) {
  return (
    <article className="px-5 py-6 sm:px-7" aria-labelledby={`brief-${level.id}`}>
      <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-[color:var(--dk-text-3)]">
        Level {level.id} of 2
      </div>
      <h1 id={`brief-${level.id}`} className="font-display mt-2 text-[1.6rem] font-semibold leading-tight text-white">{level.title}</h1>
      <p className="mt-2 text-[15px] leading-relaxed text-[#d4c6ff]">{level.tagline}</p>

      <div className="mt-6 dkt-panel p-4">
        {level.id === 1 ? <IncidentDiagram /> : <RuntimeComparison run={run} />}
      </div>

      <section className="mt-7 dkt-prose text-[14.5px]">
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">What happened</h2>
        {level.problem.map((p, i) => <p key={i}>{p}</p>)}
      </section>

      <section className="mt-6">
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Your task</h2>
        <ol className="space-y-2">
          {level.task.map((t, i) => (
            <li key={i} className="flex gap-3 text-[14.5px] leading-relaxed text-[color:var(--dk-text-2)]">
              <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md bg-[rgba(138,79,208,0.18)] font-code text-[11px] font-semibold text-[#d4bcff]">{i + 1}</span>
              <span>{t}</span>
            </li>
          ))}
        </ol>
        {level.target ? (
          <div className="mt-4 rounded-xl border border-[rgba(61,220,151,0.25)] bg-[color:var(--dk-pass-bg)] px-4 py-3 text-[14px] leading-relaxed text-[#bff2d9]">
            {level.target}
          </div>
        ) : null}
      </section>

      <section className="mt-7">
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Evidence</h2>
        <Accordion.Root type="multiple" defaultValue={[level.evidence[0]?.id, level.evidence[1]?.id].filter(Boolean) as string[]} className="space-y-2">
          {level.evidence.map((ev) => (
            <Accordion.Item key={ev.id} value={ev.id} className="dkt-panel overflow-hidden">
              <Accordion.Header>
                <Accordion.Trigger className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[14px] font-semibold text-white hover:bg-white/[0.03]">
                  {ev.title}
                  <ChevronDown className="h-4 w-4 shrink-0 text-[color:var(--dk-text-3)] transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
                </Accordion.Trigger>
              </Accordion.Header>
              <Accordion.Content className="border-t border-white/[0.06] data-[state=closed]:hidden">
                <Evidence panel={ev} />
              </Accordion.Content>
            </Accordion.Item>
          ))}
          <Accordion.Item value="commands" className="dkt-panel overflow-hidden">
            <Accordion.Header>
              <Accordion.Trigger className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[14px] font-semibold text-white hover:bg-white/[0.03]">
                Supported commands
                <ChevronDown className="h-4 w-4 shrink-0 text-[color:var(--dk-text-3)] transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="border-t border-white/[0.06] data-[state=closed]:hidden">
              <dl className="divide-y divide-white/[0.05]">
                {level.commands.map((c) => (
                  <div key={c.signature} className="px-4 py-2.5">
                    <dt className="font-code text-[12.5px] text-[#9fb2ff]">{c.signature}</dt>
                    <dd className="mt-0.5 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">{c.meaning}</dd>
                  </div>
                ))}
              </dl>
            </Accordion.Content>
          </Accordion.Item>
          <Accordion.Item value="checks" className="dkt-panel overflow-hidden">
            <Accordion.Header>
              <Accordion.Trigger className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[14px] font-semibold text-white hover:bg-white/[0.03]">
                What the tests check ({level.checks.length})
                <ChevronDown className="h-4 w-4 shrink-0 text-[color:var(--dk-text-3)] transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Content className="border-t border-white/[0.06] data-[state=closed]:hidden">
              <ol className="divide-y divide-white/[0.05]">
                {level.checks.map((c, i) => (
                  <li key={c.id} className="px-4 py-2.5">
                    <div className="text-[13.5px] font-semibold text-white"><span className="font-code text-[color:var(--dk-text-3)]">{i + 1}.</span> {c.title}</div>
                    <p className="mt-0.5 text-[13px] leading-relaxed text-[color:var(--dk-text-2)]">{c.description}</p>
                  </li>
                ))}
              </ol>
            </Accordion.Content>
          </Accordion.Item>
        </Accordion.Root>
      </section>
    </article>
  );
}

function Evidence({ panel }: { panel: EvidencePanel }) {
  const guards = React.useContext(GuardContext);
  if (panel.kind === 'reports') {
    return (
      <ul className="divide-y divide-white/[0.05]">
        {(panel.rows ?? []).map(([at, who, text], i) => (
          <li key={i} className="flex gap-3 px-4 py-3">
            <span className="font-code text-[12px] text-[color:var(--dk-text-3)] pt-0.5 w-11 shrink-0">{at}</span>
            <div>
              <div className="text-[12.5px] font-semibold text-[#c9b5ff]">{who}</div>
              <p className="mt-0.5 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">{text}</p>
            </div>
          </li>
        ))}
      </ul>
    );
  }
  if (panel.kind === 'trace') {
    return (
      <pre className="overflow-x-auto dkt-scroll bg-[#0c0d13] px-4 py-3 font-code text-[12.5px] leading-[1.75] text-[color:var(--dk-text-2)]">
        {(panel.lines ?? []).map((l, i) => {
          const m = /^(\S+)\s+(.*)$/.exec(l);
          return (
            <div key={i}>
              <span className="text-[#ff9f85]">{m?.[1] ?? ''}</span>{'  '}<span className="text-[#e2e4ee]">{m?.[2] ?? l}</span>
            </div>
          );
        })}
      </pre>
    );
  }
  if (panel.kind === 'table') {
    return (
      <div className="overflow-x-auto dkt-scroll">
        <table className="w-full min-w-[480px] text-left text-[12.5px]">
          <thead>
            <tr className="text-[color:var(--dk-text-3)]">
              {(panel.columns ?? []).map((c) => <th key={c} scope="col" className="px-4 py-2 font-semibold">{c}</th>)}
            </tr>
          </thead>
          <tbody className="font-code">
            {(panel.rows ?? []).map((r, i) => (
              <tr key={i} className="border-t border-white/[0.05]">
                {r.map((cell, j) => <td key={j} className={`px-4 py-2 align-top ${j === 0 ? 'text-white' : 'text-[color:var(--dk-text-2)]'}`}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (panel.kind === 'code') {
    return (
      <div className="h-[300px] bg-[#0c0d13]">
        <CodeEditor value={panel.code ?? ''} readOnly ariaLabel={`${panel.title} (read only)`} guard={guards?.brief} />
      </div>
    );
  }
  return <div className="px-4 py-3 text-[13.5px] text-[color:var(--dk-text-2)]">{(panel.lines ?? []).join(' ')}</div>;
}

function EditorPane(p: LevelProps) {
  const guards = React.useContext(GuardContext);
  const [confirmReset, setConfirmReset] = React.useState(false);
  const file = p.level.id === 1 ? 'support-gateway.js' : 'audit-log.js';
  return (
    <section className="flex h-full min-h-0 flex-col bg-[#0d0e14]" aria-label={`Level ${p.level.id} code editor`}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-white/[0.07] px-3">
        <div className="flex items-center gap-2 rounded-lg bg-white/[0.05] px-2.5 py-1 text-[12.5px] text-[color:var(--dk-text)]">
          <FileCode2 className="h-3.5 w-3.5 text-[#9fb2ff]" aria-hidden="true" /> <span className="font-code">{file}</span>
        </div>
        <span className="hidden xl:inline text-[12px] text-[color:var(--dk-text-3)] truncate">Edit {p.level.entry.join(' and ')}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button className="dkt-btn dkt-btn-ghost !min-h-[32px] !px-2.5 !text-[12.5px]" onClick={() => setConfirmReset(true)} disabled={p.closed}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> <span className="hidden sm:inline">Reset</span>
          </button>
          <RunButton {...p} />
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <CodeEditor value={p.code} onChange={p.onCode} onRun={p.onRun} readOnly={p.closed} ariaLabel={`Level ${p.level.id} solution code`} guard={guards?.edit} />
      </div>
      <div className="hidden sm:flex shrink-0 items-center gap-3 border-t border-white/[0.06] px-3 py-1.5 text-[11.5px] text-[color:var(--dk-text-3)]">
        <span><span className="dkt-kbd">⌘/Ctrl</span> <span className="dkt-kbd">Enter</span> run tests</span>
        <span><span className="dkt-kbd">Esc</span> then <span className="dkt-kbd">Tab</span> leaves the editor</span>
        <span className="ml-auto">Saved automatically</span>
      </div>
      <Modal
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={`Reset Level ${p.level.id} to the starter code?`}
        description="Your current code for this level is replaced with the original starter. Your test history is kept."
      >
        <div className="flex justify-end gap-2">
          <button className="dkt-btn dkt-btn-quiet" onClick={() => setConfirmReset(false)}>Keep my code</button>
          <button className="dkt-btn dkt-btn-danger" onClick={() => { p.onReset(); setConfirmReset(false); }}>Reset to starter</button>
        </div>
      </Modal>
    </section>
  );
}

function RunButton(p: LevelProps) {
  return (
    <button
      className="dkt-btn !min-h-[32px] !px-3 !text-[13px] text-white bg-[#4a5be0] hover:bg-[#5a6af0] shadow-[0_8px_24px_-12px_rgba(74,91,224,0.9)]"
      onClick={p.onRun}
      disabled={p.running || p.closed}
      aria-keyshortcuts="Control+Enter Meta+Enter"
    >
      {p.running ? <Spinner className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />}
      {p.running ? 'Running…' : 'Run tests'}
    </button>
  );
}

function ConsolePane(p: LevelProps & { autoHeight?: boolean }) {
  const run = p.run;
  const checks = run?.checks ?? [];
  const passed = run?.passed ?? 0;
  const total = run?.total ?? p.level.checks.length;
  return (
    <section className={`flex ${p.autoHeight ? '' : 'h-full'} min-h-0 flex-col bg-[#0b0c11]`} aria-label={`Level ${p.level.id} test console`}>
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-white/[0.07] px-4">
        <h2 className="whitespace-nowrap text-[13px] font-semibold text-white"><span className="hidden sm:inline">Test console</span><span className="sm:hidden">Console</span></h2>
        {run && run.status === 'done' ? (
          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden sm:flex"><ProgressDots checks={checks} /></span>
            <span className={`whitespace-nowrap text-[12.5px] font-semibold ${passed === total ? 'text-[color:var(--dk-pass)]' : 'text-[color:var(--dk-text)]'}`}>
              {passed}<span className="hidden sm:inline"> of {total} passed</span><span className="sm:hidden">/{total} passed</span>
            </span>
          </div>
        ) : null}
        <span className="ml-auto whitespace-nowrap text-[12px] text-[color:var(--dk-text-3)]">{p.runs} run{p.runs === 1 ? '' : 's'}</span>
        {p.autoHeight ? <RunButton {...p} /> : null}
      </div>
      <div className={`${p.autoHeight ? '' : 'min-h-0 flex-1 overflow-y-auto'} dkt-scroll`}>
        {p.error ? (
          <div className="m-3 flex items-start gap-2 rounded-xl border border-[rgba(255,107,125,0.3)] bg-[color:var(--dk-fail-bg)] p-3 text-[13px] text-[#ffc2ca]" role="alert">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="flex-1">{p.error}</div>
            {!p.closed ? <button className="dkt-btn dkt-btn-quiet !min-h-[28px] !px-2.5 !text-[12px]" onClick={p.onRun}>Retry</button> : null}
          </div>
        ) : null}
        {p.running ? (
          <div className="space-y-2 p-3" aria-hidden="true">
            {p.level.checks.map((c) => <div key={c.id} className="h-10 rounded-xl dkt-shimmer" />)}
          </div>
        ) : run && run.status === 'done' ? (
          <div className="p-3">
            {p.stale ? (
              <p className="mb-2 px-1 text-[12px] text-[color:var(--dk-warn)]">You have edited the code since this run. Run again to test the current version.</p>
            ) : null}
            <ul className="space-y-1.5">
              {checks.map((c) => <CheckRow key={c.id} check={c} />)}
            </ul>
            <p className="mt-3 px-1 text-[11.5px] text-[color:var(--dk-text-3)]">Ran at {timeOfDay(run.ranAt)} on the DKS Technologies test runner.</p>
          </div>
        ) : (
          <div className="p-5">
            <p className="text-[13.5px] text-[color:var(--dk-text-2)]">
              Press <span className="font-semibold text-white">Run tests</span> to execute {p.level.checks.length} checks against your code. Running the unmodified starter first shows the baseline.
            </p>
            <ul className="mt-4 space-y-2">
              {p.level.checks.map((c) => (
                <li key={c.id} className="flex items-center gap-2 text-[13px] text-[color:var(--dk-text-3)]">
                  <Circle className="h-3.5 w-3.5" aria-hidden="true" /> {c.title}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function ProgressDots({ checks }: { checks: CheckView[] }) {
  return (
    <div className="flex gap-1" aria-hidden="true">
      {checks.map((c) => (
        <span key={c.id} className={`h-2 w-2 rounded-full ${c.passed ? 'bg-[color:var(--dk-pass)]' : 'bg-[color:var(--dk-fail)]'}`} />
      ))}
    </div>
  );
}

function CheckRow({ check }: { check: CheckView }) {
  const [open, setOpen] = React.useState(!check.passed);
  const id = `chk-${check.id}`;
  return (
    <li className={`rounded-xl border ${check.passed ? 'border-white/[0.06] bg-white/[0.02]' : 'border-[rgba(255,107,125,0.22)] bg-[rgba(255,107,125,0.05)]'}`}>
      <button className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        {check.passed
          ? <CheckCircle2 className="h-4 w-4 shrink-0 text-[color:var(--dk-pass)]" aria-label="passed" />
          : <XCircle className="h-4 w-4 shrink-0 text-[color:var(--dk-fail)]" aria-label="failed" />}
        <span className="flex-1 text-[13.5px] font-medium text-white">{check.title}</span>
        <span className={`text-[11.5px] font-semibold uppercase tracking-wider ${check.passed ? 'text-[color:var(--dk-pass)]' : 'text-[color:var(--dk-fail)]'}`}>{check.passed ? 'Pass' : 'Fail'}</span>
        <ChevronDown className={`h-4 w-4 text-[color:var(--dk-text-3)] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open ? (
        <div id={id} className="space-y-2 border-t border-white/[0.05] px-3 pb-3 pt-2.5">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg bg-black/25 p-2.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Expected</div>
              <div className="mt-1 font-code text-[12.5px] leading-relaxed text-[#cfe9dc] break-words">{check.expected}</div>
            </div>
            <div className="rounded-lg bg-black/25 p-2.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Actual</div>
              <div className={`mt-1 font-code text-[12.5px] leading-relaxed break-words ${check.passed ? 'text-[#cfe9dc]' : 'text-[#ffc2ca]'}`}>{check.actual}</div>
            </div>
          </div>
          {check.probes ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1 px-0.5 font-code text-[12px] text-[color:var(--dk-text-2)]">
              <span>late lookup <b className="text-white">{check.probes.late ?? '—'}</b> probes</span>
              <span>missing lookup <b className="text-white">{check.probes.missing ?? '—'}</b> probes</span>
              <span className="text-[color:var(--dk-text-3)]">baseline {check.probes.baseline.toLocaleString('en-US')} · target ≤ {check.probes.target}</span>
            </div>
          ) : null}
          {check.notes.length ? (
            <ul className="space-y-1 px-0.5 text-[12.5px] leading-relaxed text-[color:var(--dk-text-2)]">
              {check.notes.map((n, i) => <li key={i} className="flex gap-2"><span className="text-[color:var(--dk-text-3)]">•</span>{n}</li>)}
            </ul>
          ) : null}
          {check.logs.length ? (
            <pre className="max-h-40 overflow-auto dkt-scroll rounded-lg bg-black/40 p-2.5 font-code text-[12px] leading-relaxed text-[#c3c6d8]">
              {check.logs.join('\n')}
            </pre>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/* ───────────────────────── written responses ───────────────────────── */

function WrittenView({ content, draft, update, runs }: { content: PublicContent; draft: Draft; update: (p: Partial<Draft>) => void; runs: Record<string, RunView | undefined> }) {
  const { minChars, maxChars } = content.writtenLimits;
  const fieldOf = (k: WrittenKey): 'qaNotes' | 'runbook' => (k === 'qa_notes' ? 'qaNotes' : 'runbook');
  return (
    <div className="relative h-full overflow-y-auto dkt-scroll">
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
        <h1 className="font-display text-[1.6rem] font-semibold text-white">Written responses</h1>
        <p className="mt-1.5 max-w-3xl text-[14.5px] leading-relaxed text-[color:var(--dk-text-2)]">
          Write these as you would for a real team. Claims are checked against your code and your recorded test results, so specific and accurate beats long.
        </p>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <ResultSummary title="Level 1 · your last run" run={runs[1]} />
          <ResultSummary title="Level 2 · your last run" run={runs[2]} probes />
        </div>

        {content.written.map((w) => {
          const field = fieldOf(w.id);
          const value = draft[field];
          const len = value.trim().length;
          const ok = len >= minChars;
          return (
            <section key={w.id} className="mt-7 dkt-card p-5 sm:p-6" aria-labelledby={`w-${w.id}`}>
              <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
                <div className="min-w-0">
                  <h2 id={`w-${w.id}`} className="font-display text-lg font-semibold text-white">{w.title}</h2>
                  <p className="mt-1 text-[14px] leading-relaxed text-[color:var(--dk-text-2)]">{w.prompt}</p>
                  <label htmlFor={`ta-${w.id}`} className="sr-only">{w.title}</label>
                  <textarea
                    id={`ta-${w.id}`}
                    className="dkt-input dkt-textarea mt-4 !min-h-[320px] !text-[14.5px]"
                    value={value}
                    maxLength={maxChars}
                    placeholder={w.placeholder}
                    onChange={(e) => update({ [field]: e.target.value } as Partial<Draft>)}
                    aria-describedby={`cnt-${w.id}`}
                  />
                  <div id={`cnt-${w.id}`} className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
                    <span className={ok ? 'text-[color:var(--dk-pass)]' : 'text-[color:var(--dk-text-3)]'}>
                      {ok ? <Check className="inline h-3.5 w-3.5 -mt-0.5" aria-hidden="true" /> : null} {wordCount(value)} words
                    </span>
                    <span className="text-[color:var(--dk-text-3)]">{value.length.toLocaleString('en-US')} / {maxChars.toLocaleString('en-US')} characters</span>
                    {!ok ? <span className="text-[color:var(--dk-text-3)]">At least {minChars} characters to submit</span> : null}
                  </div>
                </div>
                <aside className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4 h-fit lg:sticky lg:top-4">
                  <h3 className="text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">What a strong answer covers</h3>
                  <ul className="mt-3 space-y-2.5">
                    {w.expectations.map((x, i) => (
                      <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-[color:var(--dk-text-2)]">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[linear-gradient(135deg,#8a4fd0,#ff8a6b)]" aria-hidden="true" />{x}
                      </li>
                    ))}
                  </ul>
                </aside>
              </div>
            </section>
          );
        })}
        <p className="mt-6 text-[12.5px] text-[color:var(--dk-text-3)]">
          Both responses save automatically. When you are done with everything, use Submit assessment in the upper right.
        </p>
      </div>
    </div>
  );
}

function ResultSummary({ title, run, probes = false }: { title: string; run?: RunView; probes?: boolean }) {
  const p2048 = run?.checks.find((c) => c.id === 'l2_lookup_2048')?.probes;
  const p256 = run?.checks.find((c) => c.id === 'l2_lookup_256')?.probes;
  return (
    <div className="dkt-panel flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[12px] text-[color:var(--dk-text-3)]">{title}</div>
        <div className="mt-0.5 text-[14px] text-white">
          {run && run.passed !== null ? <><b>{run.passed}</b> of {run.total} checks passed <span className="text-[color:var(--dk-text-3)]">· {timeOfDay(run.ranAt)}</span></> : <span className="text-[color:var(--dk-text-3)]">Not run yet</span>}
        </div>
        {probes && p256 && p2048 ? (
          <div className="mt-0.5 font-code text-[12px] text-[color:var(--dk-text-2)]">late lookup: {p256.late ?? '—'} probes at 256 · {p2048.late ?? '—'} at 2,048</div>
        ) : null}
      </div>
      {run?.checks.length ? <ProgressDots checks={run.checks} /> : null}
    </div>
  );
}

/* ───────────────────────── submit ───────────────────────── */

function SubmitDialog({
  open, onOpenChange, content, draft, runs, lastRunCode, submitting, error, onConfirm, onGo,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  content: PublicContent;
  draft: Draft;
  runs: Record<string, RunView | undefined>;
  lastRunCode: Record<string, string>;
  submitting: boolean;
  error: string | null;
  onConfirm: () => void;
  onGo: (v: ViewKey) => void;
}) {
  const min = content.writtenLimits.minChars;
  const levelLine = (n: 1 | 2) => {
    const r = runs[n];
    const code = n === 1 ? draft.code1 : draft.code2;
    if (!r || r.passed === null) return { ok: true, warn: true, text: 'Not run yet. It will be tested when you submit.' };
    const stale = lastRunCode[n] !== undefined && lastRunCode[n] !== code;
    return { ok: true, warn: stale, text: `${r.passed} of ${r.total} checks on your last run${stale ? ', edited since' : ''}.` };
  };
  const items: { key: ViewKey; title: string; ok: boolean; warn?: boolean; text: string }[] = [
    { key: 'level1', title: 'Level 1 repair', ...levelLine(1) },
    { key: 'level2', title: 'Level 2 repair', ...levelLine(2) },
    { key: 'written', title: 'QA notes', ok: draft.qaNotes.trim().length >= min, text: draft.qaNotes.trim().length >= min ? `${wordCount(draft.qaNotes)} words` : `Needs at least ${min} characters (now ${draft.qaNotes.trim().length}).` },
    { key: 'written', title: 'Launch recommendation and runbook', ok: draft.runbook.trim().length >= min, text: draft.runbook.trim().length >= min ? `${wordCount(draft.runbook)} words` : `Needs at least ${min} characters (now ${draft.runbook.trim().length}).` },
  ];
  const ready = items.every((i) => i.ok);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Submit your assessment"
      description="This sends both levels and both written responses to DKS Technologies in one go. After submitting you cannot make changes."
    >
      <ul className="space-y-2">
        {items.map((it) => (
          <li key={it.title} className="flex items-start gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
            {it.ok
              ? it.warn ? <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-[color:var(--dk-warn)]" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-[color:var(--dk-pass)]" aria-hidden="true" />
              : <XCircle className="h-4 w-4 mt-0.5 shrink-0 text-[color:var(--dk-fail)]" aria-hidden="true" />}
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-medium text-white">{it.title}</div>
              <div className="text-[12.5px] text-[color:var(--dk-text-2)]">{it.text}</div>
            </div>
            {!it.ok || it.warn ? (
              <button className="dkt-btn dkt-btn-ghost !min-h-[28px] !px-2 !text-[12px]" onClick={() => onGo(it.key)}>Go to</button>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[12.5px] leading-relaxed text-[color:var(--dk-text-3)]">
        Your code is tested again on the server exactly as submitted. You will get a receipt; results are reviewed by DKS Technologies and are not shown here.
      </p>
      {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button className="dkt-btn dkt-btn-quiet" onClick={() => onOpenChange(false)} disabled={submitting}>Keep working</button>
        <button className="dkt-btn dkt-btn-primary" onClick={onConfirm} disabled={!ready || submitting}>
          {submitting ? <><Spinner /> Submitting…</> : <><Send className="h-4 w-4" aria-hidden="true" /> Submit assessment</>}
        </button>
      </div>
    </Modal>
  );
}

/* ───────────────────────── receipt ───────────────────────── */

function ReceiptScreen({ receipt, startedAt }: { receipt: Receipt; startedAt?: string }) {
  const [copied, setCopied] = React.useState(false);
  const elapsed = startedAt ? Math.round((Date.parse(receipt.submittedAt) - Date.parse(startedAt)) / 1000) : null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(receipt.receiptCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="min-h-[100dvh] dkt-aurora">
      <header className="mx-auto flex max-w-3xl items-center px-4 sm:px-8 py-5">
        <DkWordmark sub="Hiring assessment" />
      </header>
      <main id="main" className="mx-auto max-w-3xl px-4 sm:px-8 pb-16 pt-4">
        <div className="dkt-ring dkt-card p-6 sm:p-9 bg-[#101119]/85 dkt-rise">
          <div className="flex items-center gap-4">
            <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[color:var(--dk-pass-bg)]">
              <CheckCircle2 className="h-7 w-7 text-[color:var(--dk-pass)]" aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-semibold text-white">Assessment submitted</h1>
              <p className="mt-0.5 text-[14px] text-[color:var(--dk-text-2)]">{receipt.message}</p>
            </div>
          </div>

          <div className="mt-7 grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2 rounded-xl border border-white/[0.08] bg-black/20 p-4">
              <div className="text-[12px] text-[color:var(--dk-text-3)]">Receipt code</div>
              <div className="mt-1 flex items-center gap-3">
                <span className="font-code text-xl font-semibold tracking-wider text-white">{receipt.receiptCode}</span>
                <button className="dkt-btn dkt-btn-ghost !min-h-[30px] !px-2 !text-[12px]" onClick={copy} aria-label="Copy receipt code">
                  {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />} {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
            <div className="rounded-xl border border-white/[0.08] bg-black/20 p-4">
              <div className="text-[12px] text-[color:var(--dk-text-3)]">Received</div>
              <div className="mt-1 text-[14px] text-white">{new Date(receipt.submittedAt).toLocaleString()}</div>
              {elapsed !== null ? <div className="text-[12px] text-[color:var(--dk-text-3)]">Time recorded {clock(elapsed)}</div> : null}
            </div>
          </div>

          <h2 className="mt-8 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">What DKS Technologies received from {receipt.candidateLabel}</h2>
          <ul className="mt-3 divide-y divide-white/[0.06] rounded-xl border border-white/[0.08]">
            {receipt.received.map((r) => (
              <li key={r.item} className="flex items-center gap-3 px-4 py-3">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[color:var(--dk-pass)]" aria-hidden="true" />
                <span className="flex-1 text-[14px] text-white">{r.item}</span>
                <span className="text-[12.5px] text-[color:var(--dk-text-2)]">{r.detail}</span>
                <span className="hidden sm:inline font-code text-[11.5px] text-[color:var(--dk-text-3)]" title="Fingerprint of exactly what was stored">#{r.fingerprint}</span>
              </li>
            ))}
          </ul>

          <p className="mt-7 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
            That’s everything. You don’t need to download, save or email anything, and you can close this tab. DKS Technologies will follow up with you directly.
          </p>
        </div>
        <p className="mt-6 text-center text-[12px] text-[color:var(--dk-text-3)]">
          <ShieldCheck className="inline h-3.5 w-3.5 -mt-0.5" aria-hidden="true" /> Results are reviewed privately and are not shown on this page.
        </p>
      </main>
    </div>
  );
}
