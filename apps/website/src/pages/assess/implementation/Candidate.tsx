/**
 * /assess/implementation: the candidate side of the DKS Technologies Software
 * Implementation Specialist assessment (LYNE pilot team).
 *
 * One fictional branch and one story: set Harbourside up (1 A), triage its first
 * incident (1 B), fix that incident (2 A), keep the branch serving through an
 * internet outage (2 B), then hand over. It shares the QA assessment's timer,
 * autosave, input-integrity guards and receipt (../kit), and nothing else: its
 * own backend, storage key, scoring and reviewer dashboard.
 *
 * Nothing here grades anything. Pass/fail per check comes from the server.
 */
import * as React from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import * as Accordion from '@radix-ui/react-accordion';
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, Circle, FileCode2, FlaskConical, KeyRound, Keyboard, Lock, Play, RadioTower, RotateCcw, Send, ShieldCheck, Timer, XCircle,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { ApiError, randomId, timeOfDay, wordCount, writeReviewToken, type IntegrityCounts, type Receipt } from '../api';
import { DkWordmark, Modal, Pill, Spinner } from '../Brand';
import { useAssessDocument, useMediaQuery } from '../hooks';
import { CodeEditor } from '../CodeEditor';
import {
  CheckRow, ConflictBar, ErrorScreen, Evidence, Fact, IntegrityNotices, LoadingScreen, ProgressDots, ReceiptScreen,
  RunBadge, RunButton, WorkspaceHeader, type HeaderTab,
} from '../kit';
import { GuardContext, createLocalStore, useDraftSync, useIntegrity, withRetry } from '../candidateState';
import { BranchSim } from './BranchSim';
import {
  RUNNABLE, implApi, type BeforeAfter, type ImplContent, type ImplDraft, type ImplEntryResponse, type ImplRun, type ImplSession, type PartId,
  type PublicPart, type RunnablePart, type SimStep,
} from './api';
import '../assess.css';

/* ───────────────────────── local persistence ───────────────────────── */

type Local = {
  token?: string;
  name?: string;
  email?: string;
  startedAt?: string;
  draft?: ImplDraft;
  seq?: number;
  syncedSeq?: number;
  submitId?: string;
  receipt?: Receipt;
  lastRuns?: Record<string, ImplRun>;
  lastRunFiles?: Record<string, string>;
  beforeAfter?: BeforeAfter;
  integrity?: IntegrityCounts;
};

const store = createLocalStore<Local>('dks-assess:implementation-v1');

/* ───────────────────────── page ───────────────────────── */

type Phase =
  | { kind: 'loading' }
  | { kind: 'landing'; notice?: string }
  | { kind: 'workspace'; session: ImplSession; token: string; offline?: boolean }
  | { kind: 'receipt'; receipt: Receipt; startedAt?: string }
  | { kind: 'error'; message: string };

export default function ImplementationCandidate() {
  useAssessDocument('DKS Technologies · Software Implementation Specialist assessment');
  const [content, setContent] = React.useState<ImplContent | null>(null);
  const [phase, setPhase] = React.useState<Phase>({ kind: 'loading' });

  const boot = React.useCallback(async () => {
    setPhase({ kind: 'loading' });
    try {
      setContent(await implApi<ImplContent>('GET', '/content'));
    } catch (e) {
      setPhase({ kind: 'error', message: (e as Error).message });
      return;
    }
    const saved = store.read();
    if (!saved.token) {
      setPhase({ kind: 'landing' });
      return;
    }
    try {
      const s = await implApi<ImplSession>('GET', '/session', { token: saved.token });
      store.write({ startedAt: s.startedAt, name: s.candidateLabel });
      if (s.submitted && s.receipt) {
        store.write({ receipt: s.receipt });
        setPhase({ kind: 'receipt', receipt: s.receipt, startedAt: s.startedAt });
      } else {
        setPhase({ kind: 'workspace', session: s, token: saved.token });
      }
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 401) {
        store.clear();
        setPhase({ kind: 'landing', notice: err.message });
      } else if (err.status === 0 && saved.startedAt) {
        setPhase({
          kind: 'workspace',
          token: saved.token,
          offline: true,
          session: {
            candidateLabel: saved.name ?? '',
            startedAt: saved.startedAt,
            serverNow: new Date().toISOString(),
            submitted: false,
            receipt: null,
            draft: saved.draft ?? {},
            draftSeq: 0,
            draftSavedAt: null,
            lastRuns: saved.lastRuns ?? {},
            runCounts: {},
            beforeAfter: saved.beforeAfter ?? { before: false, after: false },
          },
        });
      } else {
        setPhase({ kind: 'error', message: err.message });
      }
    }
  }, []);

  React.useEffect(() => {
    void boot();
  }, [boot]);

  const begin = async (name: string, email: string): Promise<'password' | void> => {
    const token = randomId(32);
    const r = await implApi<ImplEntryResponse>('POST', '/session/start', { body: { token, name, email } });
    if ('next' in r) return 'password';
    if (store.read().startedAt !== r.startedAt) store.clear();
    store.write({ token, name: r.candidateLabel, email, startedAt: r.startedAt });
    if (r.submitted && r.receipt) setPhase({ kind: 'receipt', receipt: r.receipt, startedAt: r.startedAt });
    else setPhase({ kind: 'workspace', session: r, token });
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

/* ───────────────────────── landing ───────────────────────── */

function Landing({ content, notice, onBegin }: { content: ImplContent; notice?: string; onBegin: (name: string, email: string) => Promise<'password' | void> }) {
  const navigate = useNavigate();
  const [name, setName] = React.useState(() => store.read().name ?? '');
  const [email, setEmail] = React.useState(() => store.read().email ?? '');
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
        const r = await implApi<{ token: string }>('POST', '/review/login', { body: { email: email.trim(), password } });
        writeReviewToken(r.token);
        navigate('/assess/implementation/review');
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

  const levels = [
    { n: 'Level 1', minutes: 15, parts: content.parts.filter((p) => p.level === 1) },
    { n: 'Level 2', minutes: 25, parts: content.parts.filter((p) => p.level === 2) },
    { n: 'Handoff', minutes: 5, parts: content.parts.filter((p) => p.level === 3) },
  ];

  return (
    <div className="min-h-[100dvh] dkt-aurora">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 sm:px-8 py-5">
        <DkWordmark sub="Hiring assessment" />
        <Pill tone="neutral"><ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> Synthetic data only</Pill>
      </header>

      <main id="main" className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-8 pb-16 pt-6 lg:grid-cols-[1.25fr_1fr] lg:gap-14 lg:pt-12">
        <section className="dkt-rise">
          <div className="text-[13px] font-medium uppercase tracking-[0.16em] text-[color:var(--dk-text-3)]">LYNE pilot team · Technical assessment</div>
          <h1 className="font-display mt-3 text-[2.35rem] leading-[1.08] font-semibold text-white sm:text-5xl">{content.roleTitle}</h1>
          <div className="mt-5 max-w-xl space-y-3 text-[1.02rem] leading-relaxed text-[color:var(--dk-text-2)]">
            {content.story.summary.map((p, i) => <p key={i}>{p}</p>)}
          </div>

          <ol className="mt-8 space-y-3">
            {levels.map((l) => (
              <li key={l.n} className="dkt-card p-4">
                <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">
                  {l.n}<span className="ml-auto font-code normal-case tracking-normal">about {l.minutes} min</span>
                </div>
                <ul className="mt-2 space-y-1.5">
                  {l.parts.map((p) => (
                    <li key={p.id} className="flex gap-3">
                      <span className="mt-0.5 shrink-0 rounded-md bg-white/[0.06] px-1.5 font-code text-[11px] leading-5 text-white">{p.id === 'handoff' ? '✓' : p.id.toUpperCase()}</span>
                      <div>
                        <div className="font-display font-semibold leading-snug text-white">{p.title}</div>
                        <p className="text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">{p.tagline}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>

          <dl className="mt-8 grid gap-x-8 gap-y-5 sm:grid-cols-2 text-[14px]">
            <Fact icon={<Timer className="h-4 w-4" />} title={`About ${content.suggestedMinutes} minutes, suggested`}>
              The timer shows elapsed time. It is not a limit and you will never be locked out; elapsed time is recorded separately from your score.
            </Fact>
            <Fact icon={<Circle className="h-4 w-4" />} title="What is recorded">
              Elapsed time from Begin to Submit, each test run and which checks failed, your simulator steps, your files and written answers, and how input arrives (typing rhythm and pointer movement) so reviewers can tell typing from automated control.
            </Fact>
            <Fact icon={<Keyboard className="h-4 w-4" />} title="Type your code">
              Pasting into the code editors is turned off and the brief cannot be copied out. Written answers accept paste.
            </Fact>
            <Fact icon={<ShieldCheck className="h-4 w-4" />} title="Fictional and synthetic">
              {content.story.organisation}, its branches, customers and devices are made up. Nothing here reaches a real branch, customer or device.
            </Fact>
            <Fact icon={<Check className="h-4 w-4" />} title="Nothing to download or email">
              Your work saves as you go and survives a refresh. Submitting once sends everything to DKS Technologies.
            </Fact>
          </dl>
        </section>

        <section className="lg:pt-10 dkt-rise" style={{ animationDelay: '60ms' }}>
          <form onSubmit={submit} className="dkt-ring dkt-card p-6 sm:p-7 bg-[#101119]/80 backdrop-blur" aria-labelledby="begin-title">
            <h2 id="begin-title" className="font-display text-xl font-semibold text-white">Begin when you’re ready</h2>
            <p className="mt-1.5 text-sm text-[color:var(--dk-text-2)]">The timer starts when you press Begin and appears in the upper right.</p>
            {notice ? (
              <div className="mt-4 flex gap-2 rounded-xl border border-[rgba(255,197,107,0.3)] bg-[rgba(255,197,107,0.08)] p-3 text-[13px] text-[color:var(--dk-warn)]" role="status">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" /> {notice}
              </div>
            ) : null}
            <label htmlFor="cand-name" className="mt-6 block text-[13px] font-medium text-[color:var(--dk-text)]">Full name</label>
            <input id="cand-name" className="dkt-input mt-2" autoComplete="name" maxLength={80} value={name} onChange={changeIdentity(setName)} placeholder="e.g. Jordan Reid" />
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
                <input id="cand-password" ref={passwordRef} className="dkt-input mt-2" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
            ) : null}
            {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
            <button type="submit" className="dkt-btn dkt-btn-primary mt-6 !w-full !min-h-[48px] !text-[15px]" disabled={!valid || busy}>
              {busy ? <Spinner /> : needsPassword ? <KeyRound className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />} {needsPassword ? 'Sign in' : 'Begin assessment'}
            </button>
            <ul className="mt-6 space-y-2 text-[12.5px] text-[color:var(--dk-text-3)]">
              <li className="flex gap-2"><Check className="h-3.5 w-3.5 mt-0.5 text-[color:var(--dk-pass)] shrink-0" aria-hidden="true" /> Run the checks as often as you like. Running the unchanged starter first shows the baseline.</li>
              <li className="flex gap-2"><Check className="h-3.5 w-3.5 mt-0.5 text-[color:var(--dk-pass)] shrink-0" aria-hidden="true" /> The parts can be done in any order, and partial work counts.</li>
              <li className="flex gap-2"><Check className="h-3.5 w-3.5 mt-0.5 text-[color:var(--dk-pass)] shrink-0" aria-hidden="true" /> Use one browser tab. To continue later, come back here and enter the same name and email.</li>
            </ul>
          </form>
        </section>
      </main>

      <footer className="mx-auto max-w-6xl px-4 sm:px-8 pb-8 text-[12px] text-[color:var(--dk-text-3)]">
        DKS Technologies · Candidate assessment · {content.story.organisation} and LYNE are used here as a fictional scenario.
      </footer>
    </div>
  );
}

/* ───────────────────────── workspace ───────────────────────── */

const editableOf = (p: PublicPart) => p.files.filter((f) => f.editable).map((f) => f.name);
const pick = (files: Record<string, string>, names: string[]) => Object.fromEntries(names.map((n) => [n, files[n] ?? '']));

function Workspace({
  content, session, token, startsOffline, onSubmitted, onReload,
}: {
  content: ImplContent;
  session: ImplSession;
  token: string;
  startsOffline: boolean;
  onSubmitted: (r: Receipt) => void;
  onReload: () => void;
}) {
  const parts = content.parts;
  const partOf = React.useCallback((id: PartId) => parts.find((p) => p.id === id)!, [parts]);
  const triageFields = partOf('1b').written!.fields;
  const handoffField = partOf('handoff').written!.fields[0];
  const starters = React.useMemo(
    () => Object.fromEntries(parts.flatMap((p) => p.files.filter((f) => f.editable).map((f) => [f.name, f.starter]))) as Record<string, string>,
    [parts],
  );

  const init = React.useMemo(() => {
    const saved = store.read();
    const base: ImplDraft = { part: '1a', file: null, files: { ...starters }, triage: Object.fromEntries(triageFields.map((f) => [f.id, ''])), handoff: '', simSteps: [] };
    const localSeq = saved.seq ?? 0;
    const serverSeq = session.draftSeq ?? 0;
    const chosen = saved.draft && localSeq > serverSeq ? saved.draft : serverSeq > 0 ? session.draft : saved.draft ?? {};
    const draft: ImplDraft = { ...base, ...chosen } as ImplDraft;
    draft.files = { ...starters, ...Object.fromEntries(Object.entries(draft.files ?? {}).filter(([k, v]) => k in starters && typeof v === 'string')) };
    draft.triage = { ...base.triage, ...(draft.triage ?? {}) };
    if (typeof draft.handoff !== 'string') draft.handoff = '';
    if (!Array.isArray(draft.simSteps)) draft.simSteps = [];
    if (!parts.some((p) => p.id === draft.part)) draft.part = '1a';
    return { draft, seq: Math.max(localSeq, serverSeq), synced: serverSeq };
  }, [parts, session, starters, triageFields]);

  const { draft, draftRef, update, saveState, savedAt, sync, otherTab, closed, setClosed, stop } = useDraftSync<ImplDraft>({
    api: implApi, local: store, token, initial: init, savedAt: session.draftSavedAt, startsOffline,
  });

  const offsetMs = React.useMemo(() => Date.parse(session.serverNow) - Date.now(), [session.serverNow]);
  const startedMs = Date.parse(session.startedAt);
  const { guards, blocked, setBlocked, copyToast, counts } = useIntegrity({ api: implApi, local: store, token, startedMs, serverIntegrity: session.integrity ?? null });

  /* ---- runs ---- */
  const [runs, setRuns] = React.useState<Record<string, ImplRun | undefined>>(() => ({ ...(store.read().lastRuns ?? {}), ...session.lastRuns }));
  const [runCounts, setRunCounts] = React.useState<Record<string, number>>(session.runCounts ?? {});
  const [running, setRunning] = React.useState<Record<string, boolean>>({});
  const [runError, setRunError] = React.useState<Record<string, string | null>>({});
  const [lastRunFiles, setLastRunFiles] = React.useState<Record<string, string>>(() => store.read().lastRunFiles ?? {});
  const [beforeAfter, setBeforeAfter] = React.useState<BeforeAfter>(() => {
    const a = session.beforeAfter ?? { before: false, after: false };
    const b = store.read().beforeAfter ?? { before: false, after: false };
    return { before: a.before || b.before, after: a.after || b.after };
  });
  const [announce, setAnnounce] = React.useState('');

  const runPart = React.useCallback(async (part: RunnablePart) => {
    if (running[part] || closed) return;
    const files = pick(draftRef.current.files, editableOf(partOf(part)));
    const clientRunId = randomId(12);
    setRunning((r) => ({ ...r, [part]: true }));
    setRunError((r) => ({ ...r, [part]: null }));
    setAnnounce(`Running the ${partOf(part).label} checks`);
    try {
      const r = await withRetry(() => implApi<ImplRun>('POST', '/run', { body: { part, files, clientRunId }, token }));
      setRuns((prev) => {
        const next = { ...prev, [part]: r };
        store.write({ lastRuns: next as Record<string, ImplRun> });
        return next;
      });
      setLastRunFiles((prev) => {
        const next = { ...prev, [part]: JSON.stringify(files) };
        store.write({ lastRunFiles: next });
        return next;
      });
      setRunCounts((c) => ({ ...c, [part]: (c[part] ?? 0) + 1 }));
      if (part === '2a' && r.suppliedPassed !== null) {
        setBeforeAfter((ba) => {
          const next = { before: ba.before || r.suppliedPassed === false, after: ba.after || (ba.before && r.suppliedPassed === true) };
          store.write({ beforeAfter: next });
          return next;
        });
      }
      setAnnounce(`${partOf(part).label}: ${r.passed} of ${r.total} checks passed`);
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409) setClosed(true);
      setRunError((r) => ({ ...r, [part]: err.message }));
      setAnnounce(`${partOf(part).label} run failed: ${err.message}`);
    } finally {
      setRunning((r) => ({ ...r, [part]: false }));
    }
  }, [running, closed, token, draftRef, partOf, setClosed]);

  /* ---- submit ---- */
  const [submitOpen, setSubmitOpen] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const doSubmit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    const submitId = store.read().submitId ?? randomId(12);
    store.write({ submitId });
    const d = draftRef.current;
    try {
      const res = await withRetry(() => implApi<{ repeated: boolean; receipt: Receipt }>('POST', '/submit', {
        body: { files: d.files, triage: d.triage, handoff: d.handoff, clientSubmitId: submitId, integrity: counts() },
        token,
      }), 2, 1500);
      store.write({ receipt: res.receipt });
      stop();
      onSubmitted(res.receipt);
    } catch (e) {
      setSubmitError((e as Error).message);
      setSubmitting(false);
    }
  };

  const staleOf = (part: RunnablePart) => !!runs[part] && lastRunFiles[part] !== undefined && lastRunFiles[part] !== JSON.stringify(pick(draft.files, editableOf(partOf(part))));
  const triageReady = triageFields.every((f) => (draft.triage[f.id] ?? '').trim().length >= f.minChars);
  const handoffReady = draft.handoff.trim().length >= handoffField.minChars;

  const tabs: HeaderTab<PartId>[] = parts.map((p) => ({
    key: p.id,
    label: p.id === 'handoff' ? 'Handoff' : `${p.id.toUpperCase().replace(/^(\d)/, '$1 ')} · ${shortTitle(p)}`,
    short: p.id === 'handoff' ? 'Handoff' : p.id.toUpperCase(),
    badge: p.id === '1b'
      ? triageReady ? <CheckCircle2 className="h-3.5 w-3.5 text-[color:var(--dk-pass)]" aria-label="all three answers long enough" /> : null
      : p.id === 'handoff'
        ? handoffReady ? <CheckCircle2 className="h-3.5 w-3.5 text-[color:var(--dk-pass)]" aria-label="long enough" /> : null
        : <RunBadge run={runs[p.id]} />,
  }));

  const view = draft.part;
  const part = partOf(view);

  return (
    <GuardContext.Provider value={guards}>
      <div className="relative flex h-[100dvh] flex-col overflow-hidden">
        <WorkspaceHeader
          label={session.candidateLabel}
          tabs={tabs}
          view={view}
          onView={(v) => update({ part: v })}
          saveState={saveState}
          savedAt={savedAt}
          startedMs={startedMs}
          offsetMs={offsetMs}
          suggestedMinutes={content.suggestedMinutes}
          onSubmit={() => setSubmitOpen(true)}
          onRetrySave={() => void sync()}
        />
        <div className="sr-only" aria-live="polite" role="status">{announce}</div>
        <ConflictBar otherTab={otherTab} closed={closed} onReload={onReload} />
        <main id="main" className="min-h-0 flex-1" role="tabpanel" aria-labelledby={`tab-${view}`}>
          {part.id === '1b' ? (
            <TriageView key="1b" part={part} draft={draft} update={update} />
          ) : part.id === 'handoff' ? (
            <HandoffView key="handoff" part={part} content={content} draft={draft} update={update} runs={runs} beforeAfter={beforeAfter} />
          ) : (
            <RunnableView
              key={part.id}
              content={content}
              part={part}
              draft={draft}
              update={update}
              run={runs[part.id]}
              runs={runCounts[part.id] ?? 0}
              running={!!running[part.id]}
              error={runError[part.id] ?? null}
              stale={staleOf(part.id as RunnablePart)}
              onRun={() => void runPart(part.id as RunnablePart)}
              closed={closed}
              onClosed={() => setClosed(true)}
              beforeAfter={beforeAfter}
              token={token}
            />
          )}
        </main>

        <SubmitDialog
          open={submitOpen}
          onOpenChange={(v) => { if (!submitting) setSubmitOpen(v); }}
          parts={parts}
          draft={draft}
          runs={runs}
          stale={staleOf}
          beforeAfter={beforeAfter}
          submitting={submitting}
          error={submitError}
          onConfirm={doSubmit}
          onGo={(p) => { setSubmitOpen(false); update({ part: p }); }}
        />
        <IntegrityNotices blocked={blocked} onClose={() => setBlocked(null)} copyToast={copyToast} />
      </div>
    </GuardContext.Provider>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const shortTitle = (p: PublicPart) => ({ '1a': 'Branch setup', '1b': 'Triage', '2a': 'Incident fix', '2b': 'Offline cutover', handoff: 'Hand over' })[p.id];

/* ───────────────────────── brief ───────────────────────── */

function Brief({ part, extra }: { part: PublicPart; extra?: React.ReactNode }) {
  return (
    <article className="px-5 py-6 sm:px-7" aria-labelledby={`brief-${part.id}`}>
      <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-[color:var(--dk-text-3)]">
        {part.label}<span className="font-code normal-case tracking-normal">· about {part.minutes} min</span>
      </div>
      <h1 id={`brief-${part.id}`} className="font-display mt-2 text-[1.6rem] font-semibold leading-tight text-white">{part.title}</h1>
      <p className="mt-2 text-[15px] leading-relaxed text-[#d4c6ff]">{part.tagline}</p>

      <section className="mt-6 dkt-prose text-[14.5px]">
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">The situation</h2>
        {part.situation.map((p, i) => <p key={i}>{p}</p>)}
      </section>

      <section className="mt-6">
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Your task</h2>
        <ol className="space-y-2">
          {part.task.map((t, i) => (
            <li key={i} className="flex gap-3 text-[14.5px] leading-relaxed text-[color:var(--dk-text-2)]">
              <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md bg-[rgba(138,79,208,0.18)] font-code text-[11px] font-semibold text-[#d4bcff]">{i + 1}</span>
              <span>{t}</span>
            </li>
          ))}
        </ol>
      </section>

      {extra}

      {part.evidence.length || part.commands.length || part.checks.length ? (
        <section className="mt-7">
          <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Evidence</h2>
          <Accordion.Root type="multiple" defaultValue={part.evidence.slice(0, 2).map((e) => e.id)} className="space-y-2">
            {part.evidence.map((ev) => (
              <AccordionItem key={ev.id} value={ev.id} title={ev.title}><Evidence panel={ev} /></AccordionItem>
            ))}
            {part.commands.length ? (
              <AccordionItem value="commands" title="What your code can call">
                <dl className="divide-y divide-white/[0.05]">
                  {part.commands.map((c) => (
                    <div key={c.signature} className="px-4 py-2.5">
                      <dt className="font-code text-[12.5px] text-[#9fb2ff]">{c.signature}</dt>
                      <dd className="mt-0.5 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">{c.meaning}</dd>
                    </div>
                  ))}
                </dl>
              </AccordionItem>
            ) : null}
            {part.checks.length ? (
              <AccordionItem value="checks" title={`What the checks test (${part.checks.length})`}>
                <ol className="divide-y divide-white/[0.05]">
                  {part.checks.map((c, i) => (
                    <li key={c.id} className="px-4 py-2.5">
                      <div className="text-[13.5px] font-semibold text-white"><span className="font-code text-[color:var(--dk-text-3)]">{i + 1}.</span> {c.title}</div>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-[color:var(--dk-text-2)]">{c.description}</p>
                    </li>
                  ))}
                </ol>
              </AccordionItem>
            ) : null}
          </Accordion.Root>
        </section>
      ) : null}
    </article>
  );
}

function AccordionItem({ value, title, children }: { value: string; title: string; children: React.ReactNode }) {
  return (
    <Accordion.Item value={value} className="dkt-panel overflow-hidden">
      <Accordion.Header>
        <Accordion.Trigger className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[14px] font-semibold text-white hover:bg-white/[0.03]">
          {title}
          <ChevronDown className="h-4 w-4 shrink-0 text-[color:var(--dk-text-3)] transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
        </Accordion.Trigger>
      </Accordion.Header>
      <Accordion.Content className="border-t border-white/[0.06] data-[state=closed]:hidden">{children}</Accordion.Content>
    </Accordion.Item>
  );
}

/* ───────────────────────── runnable parts (1 A, 2 A, 2 B) ───────────────────────── */

type RunnableProps = {
  content: ImplContent;
  part: PublicPart;
  draft: ImplDraft;
  update: (p: Partial<ImplDraft>) => void;
  run?: ImplRun;
  runs: number;
  running: boolean;
  error: string | null;
  stale: boolean;
  onRun: () => void;
  closed: boolean;
  onClosed: () => void;
  beforeAfter: BeforeAfter;
  token: string;
};

function RunnableView(p: RunnableProps) {
  const desktop = useMediaQuery('(min-width: 1024px)');
  const [lower, setLower] = React.useState<'checks' | 'sim'>(p.part.simulator ? 'sim' : 'checks');
  const lowerPane = (autoHeight: boolean) =>
    p.part.simulator ? (
      <div className={`flex ${autoHeight ? '' : 'h-full'} min-h-0 flex-col`}>
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-white/[0.07] bg-[#0b0c11] px-2" role="tablist" aria-label="Checks or simulator">
          <button role="tab" aria-selected={lower === 'sim'} className="dkt-tab !min-h-[30px] !py-1 !text-[12.5px]" onClick={() => setLower('sim')}>
            <RadioTower className="h-3.5 w-3.5" aria-hidden="true" /> Branch simulator
          </button>
          <button role="tab" aria-selected={lower === 'checks'} className="dkt-tab !min-h-[30px] !py-1 !text-[12.5px]" onClick={() => setLower('checks')}>
            <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" /> Checks <RunBadge run={p.run} />
          </button>
        </div>
        <div className={autoHeight ? (lower === 'sim' ? 'h-[80vh] min-h-[520px]' : '') : 'min-h-0 flex-1'}>
          {lower === 'sim' ? (
            <BranchSim
              content={p.content}
              code={p.draft.files['branch-edge.js'] ?? ''}
              steps={p.draft.simSteps}
              onSteps={(simSteps: SimStep[]) => p.update({ simSteps })}
              token={p.token}
              closed={p.closed}
              onClosed={p.onClosed}
            />
          ) : <ConsolePane {...p} autoHeight={autoHeight} />}
        </div>
      </div>
    ) : <ConsolePane {...p} autoHeight={autoHeight} />;

  if (!desktop) {
    return (
      <div className="relative h-full overflow-y-auto dkt-scroll">
        <Brief part={p.part} />
        <div className="space-y-3 px-3 pb-3">
          <div className="h-[62vh] min-h-[360px] overflow-hidden rounded-2xl border border-white/[0.08]"><FilesPane {...p} /></div>
          <div className="overflow-hidden rounded-2xl border border-white/[0.08]">{lowerPane(true)}</div>
        </div>
      </div>
    );
  }
  return (
    <PanelGroup direction="horizontal" autoSaveId={`dks-impl-h-${p.part.id}`} className="h-full">
      <Panel defaultSize={p.part.simulator ? 34 : 40} minSize={24} className="min-h-0">
        <div className="relative h-full overflow-y-auto dkt-scroll"><Brief part={p.part} /></div>
      </Panel>
      <PanelResizeHandle className="dkt-handle-x" aria-label="Resize brief and editor" />
      <Panel defaultSize={p.part.simulator ? 66 : 60} minSize={34} className="min-h-0">
        <PanelGroup direction="vertical" autoSaveId={`dks-impl-v-${p.part.id}`} className="h-full">
          <Panel defaultSize={p.part.simulator ? 46 : 58} minSize={20} className="min-h-0"><FilesPane {...p} /></Panel>
          <PanelResizeHandle className="dkt-handle-y" aria-label="Resize editor and results" />
          <Panel defaultSize={p.part.simulator ? 54 : 42} minSize={18} className="min-h-0">{lowerPane(false)}</Panel>
        </PanelGroup>
      </Panel>
    </PanelGroup>
  );
}

function FilesPane(p: RunnableProps) {
  const guards = React.useContext(GuardContext);
  const files = p.part.files;
  const initial = files.find((f) => f.name === p.draft.file) ?? files[0];
  const [current, setCurrent] = React.useState(initial.name);
  const [confirmReset, setConfirmReset] = React.useState(false);
  const file = files.find((f) => f.name === current) ?? files[0];
  const value = file.editable ? p.draft.files[file.name] ?? file.starter : file.starter;
  const choose = (name: string) => {
    setCurrent(name);
    p.update({ file: name });
  };
  return (
    <section className="flex h-full min-h-0 flex-col bg-[#0d0e14]" aria-label={`${p.part.label} files`}>
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-white/[0.07] px-2">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto dkt-scroll" role="tablist" aria-label="Files">
          {files.map((f) => (
            <button
              key={f.name}
              role="tab"
              aria-selected={current === f.name}
              title={f.description}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12.5px] ${current === f.name ? 'bg-white/[0.08] text-white' : 'text-[color:var(--dk-text-2)] hover:bg-white/[0.04]'}`}
              onClick={() => choose(f.name)}
            >
              {f.editable ? <FileCode2 className="h-3.5 w-3.5 text-[#9fb2ff]" aria-hidden="true" /> : <Lock className="h-3.5 w-3.5 text-[color:var(--dk-text-3)]" aria-hidden="true" />}
              <span className="font-code">{f.name}</span>
              {f.editable && p.draft.files[f.name] !== f.starter ? <span className="h-1.5 w-1.5 rounded-full bg-[#c9b5ff]" aria-label="edited" /> : null}
            </button>
          ))}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {file.editable ? (
            <button className="dkt-btn dkt-btn-ghost !min-h-[32px] !px-2.5 !text-[12.5px]" onClick={() => setConfirmReset(true)} disabled={p.closed}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> <span className="hidden xl:inline">Reset file</span>
            </button>
          ) : null}
          <RunButton running={p.running} closed={p.closed} onRun={p.onRun} label="Run checks" />
        </div>
      </div>
      <div className="shrink-0 border-b border-white/[0.05] px-3 py-1.5 text-[12px] text-[color:var(--dk-text-3)]">{file.description}</div>
      <div className="min-h-0 flex-1">
        <CodeEditor
          key={file.name}
          value={value}
          onChange={file.editable ? (v: string) => p.update({ files: { ...p.draft.files, [file.name]: v } }) : undefined}
          onRun={p.onRun}
          readOnly={p.closed || !file.editable}
          ariaLabel={`${file.name}${file.editable ? '' : ' (read only)'}`}
          guard={file.editable ? guards?.edit : guards?.brief}
        />
      </div>
      <div className="hidden sm:flex shrink-0 items-center gap-3 border-t border-white/[0.06] px-3 py-1.5 text-[11.5px] text-[color:var(--dk-text-3)]">
        <span><span className="dkt-kbd">⌘/Ctrl</span> <span className="dkt-kbd">Enter</span> run checks</span>
        <span><span className="dkt-kbd">Esc</span> then <span className="dkt-kbd">Tab</span> leaves the editor</span>
        <span className="ml-auto">Saved automatically</span>
      </div>
      <Modal open={confirmReset} onOpenChange={setConfirmReset} title={`Reset ${file.name} to the starter?`} description="This file is replaced with the original starter. Your other files and your run history are kept.">
        <div className="flex justify-end gap-2">
          <button className="dkt-btn dkt-btn-quiet" onClick={() => setConfirmReset(false)}>Keep my changes</button>
          <button className="dkt-btn dkt-btn-danger" onClick={() => { p.update({ files: { ...p.draft.files, [file.name]: file.starter } }); setConfirmReset(false); }}>Reset file</button>
        </div>
      </Modal>
    </section>
  );
}

function ConsolePane(p: RunnableProps & { autoHeight?: boolean }) {
  const run = p.run;
  const checks = run?.checks ?? [];
  const passed = run?.passed ?? 0;
  const total = run?.total ?? p.part.checks.length;
  return (
    <section className={`flex ${p.autoHeight ? '' : 'h-full'} min-h-0 flex-col bg-[#0b0c11]`} aria-label={`${p.part.label} checks`}>
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-white/[0.07] px-4">
        <h2 className="whitespace-nowrap text-[13px] font-semibold text-white">Checks</h2>
        {run && run.status === 'done' ? (
          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden sm:flex"><ProgressDots checks={checks} /></span>
            <span className={`whitespace-nowrap text-[12.5px] font-semibold ${passed === total ? 'text-[color:var(--dk-pass)]' : 'text-[color:var(--dk-text)]'}`}>{passed} of {total} passed</span>
          </div>
        ) : null}
        <span className="ml-auto whitespace-nowrap text-[12px] text-[color:var(--dk-text-3)]">{p.runs} run{p.runs === 1 ? '' : 's'}</span>
        {p.autoHeight ? <RunButton running={p.running} closed={p.closed} onRun={p.onRun} label="Run checks" /> : null}
      </div>
      <div className={`${p.autoHeight ? '' : 'min-h-0 flex-1 overflow-y-auto'} dkt-scroll`}>
        {p.part.id === '2a' ? <BeforeAfterStrip ba={p.beforeAfter} run={run} /> : null}
        {p.error ? (
          <div className="m-3 flex items-start gap-2 rounded-xl border border-[rgba(255,107,125,0.3)] bg-[color:var(--dk-fail-bg)] p-3 text-[13px] text-[#ffc2ca]" role="alert">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="flex-1">{p.error}</div>
            {!p.closed ? <button className="dkt-btn dkt-btn-quiet !min-h-[28px] !px-2.5 !text-[12px]" onClick={p.onRun}>Retry</button> : null}
          </div>
        ) : null}
        {p.running ? (
          <div className="space-y-2 p-3" aria-hidden="true">{p.part.checks.map((c) => <div key={c.id} className="h-10 rounded-xl dkt-shimmer" />)}</div>
        ) : run && run.status === 'done' ? (
          <div className="p-3">
            {p.stale ? <p className="mb-2 px-1 text-[12px] text-[color:var(--dk-warn)]">You have edited the files since this run. Run again to check the current version.</p> : null}
            <ul className="space-y-1.5">{checks.map((c) => <CheckRow key={c.id} check={c} />)}</ul>
            {run.tests.length ? (
              <div className="mt-4">
                <h3 className="px-1 text-[11.5px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Tests in loans.test.js</h3>
                <ul className="mt-1.5 space-y-1">
                  {run.tests.map((t, i) => (
                    <li key={i} className="rounded-lg bg-white/[0.02] px-3 py-2 text-[12.5px]">
                      <div className="flex items-center gap-2">
                        {t.passed ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[color:var(--dk-pass)]" aria-label="passed" /> : <XCircle className="h-3.5 w-3.5 shrink-0 text-[color:var(--dk-fail)]" aria-label="failed" />}
                        <span className="text-white">{t.name}</span>
                      </div>
                      {t.error ? <div className="mt-1 pl-5 font-code text-[12px] text-[#ffc2ca]">{t.error}</div> : null}
                      {t.logs.length ? <pre className="mt-1 ml-5 max-h-28 overflow-auto dkt-scroll rounded bg-black/40 p-2 font-code text-[11.5px] text-[#c3c6d8]">{t.logs.join('\n')}</pre> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="mt-3 px-1 text-[11.5px] text-[color:var(--dk-text-3)]">Ran at {timeOfDay(run.ranAt)} on the DKS Technologies test runner.</p>
          </div>
        ) : (
          <div className="p-5">
            <p className="text-[13.5px] text-[color:var(--dk-text-2)]">
              Press <span className="font-semibold text-white">Run checks</span> to run {p.part.checks.length} checks against your files. Running the unchanged starter first shows the baseline.
            </p>
            <ul className="mt-4 space-y-2">
              {p.part.checks.map((c) => (
                <li key={c.id} className="flex items-center gap-2 text-[13px] text-[color:var(--dk-text-3)]"><Circle className="h-3.5 w-3.5" aria-hidden="true" /> {c.title}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function BeforeAfterStrip({ ba, run }: { ba: BeforeAfter; run?: ImplRun }) {
  const item = (ok: boolean, text: string) => (
    <li className="flex items-center gap-2">
      {ok ? <CheckCircle2 className="h-4 w-4 text-[color:var(--dk-pass)]" aria-hidden="true" /> : <Circle className="h-4 w-4 text-[color:var(--dk-text-3)]" aria-hidden="true" />}
      <span className={ok ? 'text-white' : 'text-[color:var(--dk-text-2)]'}>{text}</span>
    </li>
  );
  return (
    <div className="m-3 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 text-[12.5px]">
      <div className="text-[11.5px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Before and after</div>
      <ul className="mt-2 space-y-1">
        {item(ba.before, 'A run with the supplied Loans check failing (before your fix)')}
        {item(ba.after, 'A later run with it passing (after your fix)')}
      </ul>
      {run && run.suppliedPassed !== null ? (
        <p className="mt-2 text-[12px] text-[color:var(--dk-text-3)]">Last run: the supplied check {run.suppliedPassed ? 'passed' : 'failed'}.</p>
      ) : null}
    </div>
  );
}

/* ───────────────────────── written parts (1 B, handoff) ───────────────────────── */

function WrittenLayout({ part, brief, children }: { part: PublicPart; brief?: React.ReactNode; children: React.ReactNode }) {
  const desktop = useMediaQuery('(min-width: 1024px)');
  if (!desktop) {
    return (
      <div className="relative h-full overflow-y-auto dkt-scroll">
        <Brief part={part} extra={brief} />
        <div className="px-4 pb-8">{children}</div>
      </div>
    );
  }
  return (
    <PanelGroup direction="horizontal" autoSaveId={`dks-impl-w-${part.id}`} className="h-full">
      <Panel defaultSize={46} minSize={28} className="min-h-0">
        <div className="relative h-full overflow-y-auto dkt-scroll"><Brief part={part} extra={brief} /></div>
      </Panel>
      <PanelResizeHandle className="dkt-handle-x" aria-label="Resize brief and answers" />
      <Panel defaultSize={54} minSize={32} className="min-h-0">
        <div className="h-full overflow-y-auto dkt-scroll px-5 py-6 sm:px-7">{children}</div>
      </Panel>
    </PanelGroup>
  );
}

function Field({ id, label, hint, value, onChange, min, max, placeholder, rows = 7 }: {
  id: string; label: string; hint: string; value: string; onChange: (v: string) => void; min: number; max: number; placeholder: string; rows?: number;
}) {
  const ok = value.trim().length >= min;
  return (
    <div>
      <label htmlFor={id} className="block font-display text-[15px] font-semibold text-white">{label}</label>
      <p className="mt-0.5 text-[13px] leading-relaxed text-[color:var(--dk-text-2)]" id={`${id}-hint`}>{hint}</p>
      <textarea
        id={id}
        className="dkt-input dkt-textarea mt-2 !text-[14.5px]"
        style={{ minHeight: `${rows * 1.6}rem` }}
        value={value}
        maxLength={max}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-hint ${id}-count`}
      />
      <div id={`${id}-count`} className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
        <span className={ok ? 'text-[color:var(--dk-pass)]' : 'text-[color:var(--dk-text-3)]'}>
          {ok ? <Check className="inline h-3.5 w-3.5 -mt-0.5" aria-hidden="true" /> : null} {wordCount(value)} words
        </span>
        <span className="text-[color:var(--dk-text-3)]">{value.length.toLocaleString('en-US')} / {max.toLocaleString('en-US')} characters</span>
        {!ok ? <span className="text-[color:var(--dk-text-3)]">At least {min} characters to submit</span> : null}
      </div>
    </div>
  );
}

function Expectations({ items }: { items: string[] }) {
  return (
    <aside className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
      <h3 className="text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">What a strong answer covers</h3>
      <ul className="mt-3 space-y-2.5">
        {items.map((x, i) => (
          <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-[color:var(--dk-text-2)]">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[linear-gradient(135deg,#8a4fd0,#ff8a6b)]" aria-hidden="true" />{x}
          </li>
        ))}
      </ul>
    </aside>
  );
}

function TriageView({ part, draft, update }: { part: PublicPart; draft: ImplDraft; update: (p: Partial<ImplDraft>) => void }) {
  const w = part.written!;
  return (
    <WrittenLayout part={part}>
      <h2 className="font-display text-[1.25rem] font-semibold text-white">Your triage</h2>
      <p className="mt-1 text-[14px] leading-relaxed text-[color:var(--dk-text-2)]">{w.prompt}</p>
      <div className="mt-5 space-y-6">
        {w.fields.map((f) => (
          <Field
            key={f.id}
            id={`tri-${f.id}`}
            label={f.label}
            hint={f.hint}
            value={draft.triage[f.id] ?? ''}
            onChange={(v) => update({ triage: { ...draft.triage, [f.id]: v } })}
            min={f.minChars}
            max={f.maxChars}
            placeholder={f.placeholder}
            rows={6}
          />
        ))}
      </div>
      <div className="mt-6"><Expectations items={w.expectations} /></div>
      <p className="mt-4 text-[12.5px] text-[color:var(--dk-text-3)]">Answers save automatically and accept paste.</p>
    </WrittenLayout>
  );
}

function HandoffView({ part, content, draft, update, runs, beforeAfter }: {
  part: PublicPart; content: ImplContent; draft: ImplDraft; update: (p: Partial<ImplDraft>) => void; runs: Record<string, ImplRun | undefined>; beforeAfter: BeforeAfter;
}) {
  const w = part.written!;
  const f = w.fields[0];
  const steps = draft.simSteps;
  const summary = (
    <section className="mt-7">
      <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">Your results so far</h2>
      <ul className="space-y-2">
        {RUNNABLE.map((id) => {
          const p = content.parts.find((x) => x.id === id)!;
          const r = runs[id];
          return (
            <li key={id} className="dkt-panel flex items-center gap-4 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-[12px] text-[color:var(--dk-text-3)]">{p.label} · {p.title}</div>
                <div className="mt-0.5 text-[14px] text-white">
                  {r && r.passed !== null ? <><b>{r.passed}</b> of {r.total} checks on your last run <span className="text-[color:var(--dk-text-3)]">· {timeOfDay(r.ranAt)}</span></> : <span className="text-[color:var(--dk-text-3)]">Not run yet</span>}
                </div>
                {id === '2a' ? (
                  <div className="mt-0.5 text-[12px] text-[color:var(--dk-text-2)]">Supplied check: {beforeAfter.before ? 'failing run recorded' : 'no failing run recorded'}{beforeAfter.after ? ', then a passing run' : ''}</div>
                ) : null}
                {id === '2b' ? (
                  <div className="mt-0.5 text-[12px] text-[color:var(--dk-text-2)]">Simulator: {plural(steps.length, 'step')} in your current run ({plural(steps.filter((s) => s.op === 'internet' && !s.up).length, 'drop')}, {plural(steps.filter((s) => s.op === 'restart').length, 'restart')})</div>
                ) : null}
              </div>
              {r?.checks.length ? <ProgressDots checks={r.checks} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
  return (
    <WrittenLayout part={part} brief={summary}>
      <h2 className="font-display text-[1.25rem] font-semibold text-white">Your handoff</h2>
      <p className="mt-1 text-[14px] leading-relaxed text-[color:var(--dk-text-2)]">{w.prompt}</p>
      <div className="mt-5">
        <Field id="handoff" label={f.label} hint={f.hint} value={draft.handoff} onChange={(v) => update({ handoff: v })} min={f.minChars} max={f.maxChars} placeholder={f.placeholder} rows={16} />
      </div>
      <div className="mt-6"><Expectations items={w.expectations} /></div>
      <p className="mt-4 text-[12.5px] text-[color:var(--dk-text-3)]">Claims are checked against your files and your recorded runs, so specific and accurate beats long. When you are done with everything, use Submit assessment in the upper right.</p>
    </WrittenLayout>
  );
}

/* ───────────────────────── submit ───────────────────────── */

function SubmitDialog({
  open, onOpenChange, parts, draft, runs, stale, beforeAfter, submitting, error, onConfirm, onGo,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  parts: PublicPart[];
  draft: ImplDraft;
  runs: Record<string, ImplRun | undefined>;
  stale: (p: RunnablePart) => boolean;
  beforeAfter: BeforeAfter;
  submitting: boolean;
  error: string | null;
  onConfirm: () => void;
  onGo: (p: PartId) => void;
}) {
  const items = parts.map((p) => {
    if (p.id === '1b') {
      const short = p.written!.fields.filter((f) => (draft.triage[f.id] ?? '').trim().length < f.minChars);
      return { id: p.id, title: `${p.label} · ${p.title}`, ok: !short.length, warn: false, text: short.length ? `Still needed: ${short.map((f) => f.label).join(', ')} (at least ${short[0].minChars} characters each).` : 'All three answers written.' };
    }
    if (p.id === 'handoff') {
      const f = p.written!.fields[0];
      const n = draft.handoff.trim().length;
      return { id: p.id, title: `${p.label} · ${p.title}`, ok: n >= f.minChars, warn: false, text: n >= f.minChars ? `${wordCount(draft.handoff)} words` : `Needs at least ${f.minChars} characters (now ${n}).` };
    }
    const id = p.id as RunnablePart;
    const r = runs[id];
    const changed = p.files.filter((f) => f.editable).some((f) => draft.files[f.name] !== f.starter);
    if (!changed) return { id: p.id, title: `${p.label} · ${p.title}`, ok: true, warn: true, text: 'Files unchanged from the starter. Unchanged parts earn no credit.' };
    if (!r || r.passed === null) return { id: p.id, title: `${p.label} · ${p.title}`, ok: true, warn: true, text: 'Not run yet. It will be checked when you submit.' };
    const s = stale(id);
    const extra = id === '2a' && !(beforeAfter.before && beforeAfter.after) ? ' No before-and-after pair recorded yet.' : '';
    return { id: p.id, title: `${p.label} · ${p.title}`, ok: true, warn: s || !!extra, text: `${r.passed} of ${r.total} checks on your last run${s ? ', edited since' : ''}.${extra}` };
  });
  const ready = items.every((i) => i.ok);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Submit your assessment" description="This sends all five parts to DKS Technologies in one go. After submitting you cannot make changes.">
      <ul className="space-y-2">
        {items.map((it) => (
          <li key={it.id} className="flex items-start gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
            {it.ok
              ? it.warn ? <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-[color:var(--dk-warn)]" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-[color:var(--dk-pass)]" aria-hidden="true" />
              : <XCircle className="h-4 w-4 mt-0.5 shrink-0 text-[color:var(--dk-fail)]" aria-hidden="true" />}
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-medium text-white">{it.title}</div>
              <div className="text-[12.5px] text-[color:var(--dk-text-2)]">{it.text}</div>
            </div>
            {!it.ok || it.warn ? <button className="dkt-btn dkt-btn-ghost !min-h-[28px] !px-2 !text-[12px]" onClick={() => onGo(it.id)}>Go to</button> : null}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[12.5px] leading-relaxed text-[color:var(--dk-text-3)]">
        Your files are checked again on the server exactly as submitted. You will get a receipt; results are reviewed by DKS Technologies and are not shown here.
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
