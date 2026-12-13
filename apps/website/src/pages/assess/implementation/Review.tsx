/**
 * /assess/implementation/review: the interviewer dashboard for the Software
 * Implementation Specialist assessment.
 *
 * Reviewer accounts are shared with the QA assessment, but every request here
 * goes to the implementation backend and every score, adjustment and grade is
 * its own. The rubric, answer key and reference solutions arrive only from the
 * authenticated /review/answer-key route; none of it is bundled in this page.
 */
import * as React from 'react';
import {
  AlertTriangle, ArrowLeft, BookOpen, CheckCircle2, ChevronDown, Clock, History, ListChecks, LogOut, Mail, RadioTower, RefreshCw,
  RotateCcw, Scale, Search, ShieldAlert, SlidersHorizontal, Sparkles, Users, XCircle,
} from 'lucide-react';
import { minutes, when } from '../api';
import { DkWordmark, Modal, Pill, Spinner } from '../Brand';
import { useAssessDocument } from '../hooks';
import { CodeEditor } from '../CodeEditor';
import {
  AuditTrail, AuditView, AuthScreen, Bar, GradeForm, GradeView, IntegrityCard, IntegrityPill, InvitesView, Score, Section, Stat,
} from '../reviewKit';
import { useReviewerSession, type Call, type Me } from '../reviewSession';
import {
  AREA_KEYS, RUNNABLE, implApi, type AreaKey, type ImplAnswerKey, type ImplOverview, type ImplSubmissionDetail, type ImplSubmissionSummary,
  type ResponseKey, type RunnablePart,
} from './api';
import '../assess.css';

const PART_TITLE: Record<RunnablePart, string> = { '1a': 'Level 1 A · Branch setup', '2a': 'Level 2 A · Incident fix', '2b': 'Level 2 B · Offline cutover' };
const WRITTEN: { key: ResponseKey; title: string }[] = [
  { key: 'triage', title: 'Level 1 B · Incident triage' },
  { key: 'handoff', title: 'Handoff' },
];

export default function ImplementationReview() {
  useAssessDocument('DKS Technologies · Implementation assessment review');
  const { token, me, notice, setNotice, signOut, call, signedIn } = useReviewerSession(implApi);
  const [setupToken] = React.useState<string | null>(() => {
    const m = /(?:^|[#&])setup=([A-Za-z0-9_-]{32,128})/.exec(window.location.hash);
    return m ? m[1] : null;
  });
  const [mode, setMode] = React.useState<'setup' | 'login'>(setupToken ? 'setup' : 'login');
  const [prefill, setPrefill] = React.useState('');

  if (!token || !me) {
    if (token && !me) {
      return <div className="dkt dkt-page grid place-items-center"><Spinner className="h-6 w-6 text-[color:var(--dk-text-2)]" /></div>;
    }
    return (
      <div className="dkt dkt-page dkt-aurora">
        <AuthScreen
          api={implApi}
          mode={mode}
          setupToken={setupToken}
          notice={notice}
          prefill={prefill}
          sub="Software Implementation Specialist · Assessment review"
          onSetupDone={(email) => {
            history.replaceState(null, '', window.location.pathname);
            setPrefill(email);
            setMode('login');
            setNotice('Password saved. Sign in with it now.');
          }}
          onSignedIn={signedIn}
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

/* ───────────────────────── dashboard shell ───────────────────────── */

type Tab = 'candidates' | 'invites' | 'key' | 'audit';

function Dashboard({ me, call, onSignOut }: { me: Me; call: Call; onSignOut: () => void }) {
  const [tab, setTab] = React.useState<Tab>('candidates');
  const [overview, setOverview] = React.useState<ImplOverview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(() => new URLSearchParams(window.location.search).get('s'));

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await call<ImplOverview>('GET', '/review/overview'));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [call]);

  React.useEffect(() => { void load(); }, [load]);

  const anyPending = overview?.submissions.some((s) => !s.excluded && s.total === null) ?? false;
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
    { key: 'key', label: 'Answer key & rubric', icon: <BookOpen className="h-4 w-4" aria-hidden="true" /> },
    { key: 'audit', label: 'Audit log', icon: <History className="h-4 w-4" aria-hidden="true" /> },
  ];

  return (
    <div className="min-h-[100dvh]">
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#0b0c11]/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] items-center gap-4 px-4 py-3 sm:px-6">
          <DkWordmark sub="Implementation Specialist · Assessment review" />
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
          <SubmissionView key={selected} id={selected} call={call} onBack={() => open(null)} onOpen={open} onChanged={load} />
        ) : tab === 'candidates' ? (
          <CandidatesView overview={overview} onOpen={open} />
        ) : tab === 'invites' ? (
          <InvitesView
            invites={overview.invites}
            call={call}
            onChanged={(invites) => setOverview({ ...overview, invites })}
            path="/assess/implementation"
            assessment="Software Implementation Specialist"
          />
        ) : tab === 'key' ? (
          <AnswerKeyView call={call} />
        ) : (
          <AuditView
            call={call}
            labels={Object.fromEntries(overview.submissions.map((s) => [s.id, s.candidateLabel]))}
            note="Append-only: every grade, area adjustment, exclusion, retake grant and invitation change for this assessment, newest first."
          />
        )}
      </main>
    </div>
  );
}

/* ───────────────────────── shared bits ───────────────────────── */

function StatusPill({ s }: { s: ImplSubmissionSummary }) {
  if (s.excluded) return <Pill tone="neutral">Excluded</Pill>;
  if (s.total === null) return <Pill tone="warn">Written review pending</Pill>;
  return <Pill tone="pass">Scored</Pill>;
}

/** Shown only where a retake exists, so a candidate with one attempt reads as before. */
function AttemptPill({ s, className = '' }: { s: Pick<ImplSubmissionSummary, 'attempt' | 'retake'>; className?: string }) {
  if (s.attempt === 2) return <Pill tone="dusk" className={className}>Attempt 2 · retake</Pill>;
  if (s.retake) return <Pill tone="neutral" className={className}>Attempt 1 · retake {s.retake.status}</Pill>;
  return null;
}

function AreaCell({ a }: { a: ImplSubmissionSummary['areas'][AreaKey] }) {
  return (
    <div>
      {a.points === null ? <span className="text-[12.5px] text-[color:var(--dk-warn)]">Pending</span> : <Score v={a.points} max={a.max} />}
      {a.adjustment ? <div className="font-code text-[11px] text-[color:var(--dk-text-3)]">{a.adjustment > 0 ? '+' : ''}{a.adjustment} adj.</div> : null}
      {a.points !== null ? <div className="mt-1"><Bar value={a.points} max={a.max} tone="dusk" /></div> : null}
    </div>
  );
}

/* ───────────────────────── candidates list ───────────────────────── */

function CandidatesView({ overview, onOpen }: { overview: ImplOverview; onOpen: (id: string) => void }) {
  const [q, setQ] = React.useState('');
  const [showExcluded, setShowExcluded] = React.useState(false);
  const excludedCount = overview.submissions.filter((s) => s.excluded).length;
  const rows = overview.submissions
    .filter((s) => showExcluded || !s.excluded)
    .filter((s) => !q.trim() || `${s.candidateLabel} ${s.receiptCode}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || Date.parse(a.submittedAt) - Date.parse(b.submittedAt));
  const areas = overview.areas;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white">Candidates</h1>
          <p className="mt-1 text-[13.5px] text-[color:var(--dk-text-2)]">
            Total = {AREA_KEYS.map((k) => `${areas[k].title.toLowerCase()} ${areas[k].max}`).join(' + ')}. The total stays blank while a written answer is waiting for review.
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
        </div>
      </div>

      <div className="dkt-card overflow-x-auto dkt-scroll">
        <table className="w-full min-w-[1080px] text-left text-[13.5px]">
          <thead>
            <tr className="border-b border-white/[0.07] text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">
              <th scope="col" className="px-4 py-3 font-semibold">Candidate</th>
              {AREA_KEYS.map((k) => <th key={k} scope="col" className="px-3 py-3 font-semibold">{areas[k].title} <span className="font-code normal-case">/{areas[k].max}</span></th>)}
              <th scope="col" className="px-3 py-3 font-semibold">Total</th>
              <th scope="col" className="px-3 py-3 font-semibold">Status</th>
              <th scope="col" className="px-3 py-3 font-semibold">Elapsed</th>
              <th scope="col" className="px-3 py-3 font-semibold" title="Check runs for 1 A · 2 A · 2 B">Runs</th>
              <th scope="col" className="px-3 py-3 font-semibold" title="Simulator replays · internet drops · restarts">Simulator</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={10} className="px-4 py-10 text-center text-[color:var(--dk-text-3)]">No submissions yet.</td></tr>
            ) : rows.map((s) => (
              <tr key={s.id} className={`border-b border-white/[0.04] hover:bg-white/[0.025] ${s.excluded ? 'opacity-60' : ''}`}>
                <td className="px-4 py-3 min-w-[220px]">
                  <button className="text-left group" onClick={() => onOpen(s.id)}>
                    <div className="font-semibold text-white group-hover:underline underline-offset-2">{s.candidateLabel}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[color:var(--dk-text-3)]">
                      <span className="font-code whitespace-nowrap">{s.receiptCode}</span>
                      <span className="whitespace-nowrap">{when(s.submittedAt)}</span>
                      {s.isTest ? <Pill tone="violet" className="!py-0 !text-[10.5px]">test</Pill> : null}
                      <AttemptPill s={s} className="!py-0 !text-[10.5px]" />
                    </div>
                  </button>
                </td>
                {AREA_KEYS.map((k) => <td key={k} className="px-3 py-3 w-32"><AreaCell a={s.areas[k]} /></td>)}
                <td className="px-3 py-3"><Score v={s.total} max={100} /></td>
                <td className="px-3 py-3">
                  <div className="flex flex-col items-start gap-1">
                    <StatusPill s={s} />
                    {s.integrity.level === 'review' || s.integrity.level === 'strong' ? <IntegrityPill level={s.integrity.level} className="!py-0 !text-[11px]" /> : null}
                  </div>
                </td>
                <td className="px-3 py-3 whitespace-nowrap text-[color:var(--dk-text-2)]">{minutes(s.elapsedSeconds)}</td>
                <td className="px-3 py-3 whitespace-nowrap font-code text-[color:var(--dk-text-2)]">
                  {RUNNABLE.map((p) => `${s.parts[p].passed}/${s.parts[p].total}`).join(' · ')}
                </td>
                <td className="px-3 py-3 whitespace-nowrap font-code text-[color:var(--dk-text-2)]">{s.simulator.runs} · {s.simulator.internetDrops} · {s.simulator.restarts}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-[color:var(--dk-text-3)]">
        Runs shows checks passed on the submitted files for 1 A · 2 A · 2 B. Simulator is replays · internet drops · restarts. Elapsed time is recorded beside the score and never changes it.
      </p>

      <Section title={`In progress (${overview.inProgress.length})`} icon={<Clock className="h-4 w-4" />}>
        {overview.inProgress.length === 0 ? (
          <p className="text-[13px] text-[color:var(--dk-text-3)]">Nobody is mid-assessment.</p>
        ) : (
          <div className="overflow-x-auto dkt-scroll">
            <table className="w-full min-w-[700px] text-left text-[13px]">
              <thead>
                <tr className="text-[11.5px] uppercase tracking-wider text-[color:var(--dk-text-3)]">
                  <th scope="col" className="py-2 pr-3 font-semibold">Candidate</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Started</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Last seen</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Last saved</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Check runs</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Simulator replays</th>
                </tr>
              </thead>
              <tbody>
                {overview.inProgress.map((p) => (
                  <tr key={p.id} className="border-t border-white/[0.05]">
                    <td className="py-2 pr-3 text-white">
                      {p.candidateLabel} {p.isTest ? <Pill tone="violet" className="!py-0 !text-[10.5px]">test</Pill> : null}{' '}
                      {p.attempt === 2 ? <Pill tone="dusk" className="!py-0 !text-[10.5px]">Attempt 2 · retake</Pill> : null}
                    </td>
                    <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{when(p.startedAt)}</td>
                    <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{when(p.lastSeenAt)}</td>
                    <td className="py-2 pr-3 text-[color:var(--dk-text-2)]">{when(p.draftSavedAt)}</td>
                    <td className="py-2 pr-3 font-code text-[color:var(--dk-text-2)]">{p.runs}</td>
                    <td className="py-2 pr-3 font-code text-[color:var(--dk-text-2)]">{p.sims}</td>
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

/* ───────────────────────── submission detail ───────────────────────── */

function SubmissionView({ id, call, onBack, onOpen, onChanged }: { id: string; call: Call; onBack: () => void; onOpen: (id: string) => void; onChanged: () => void }) {
  const [d, setD] = React.useState<ImplSubmissionDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [metaOpen, setMetaOpen] = React.useState(false);
  const [retakeOpen, setRetakeOpen] = React.useState(false);
  const [queued, setQueued] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      setD(await call<ImplSubmissionDetail>('GET', `/review/submissions/${id}`));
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

  const applied = (next: ImplSubmissionDetail) => { setD(next); onChanged(); };

  const regrade = async () => {
    setQueued(true);
    try {
      await call('POST', `/review/submissions/${id}/regrade`, { responses: WRITTEN.map((w) => w.key) });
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
      <button className="dkt-btn dkt-btn-ghost !min-h-[34px] !px-2" onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true" /> All candidates</button>
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-semibold text-white">{d.candidateLabel}</h1>
            <StatusPill s={d} />
            {d.isTest ? <Pill tone="violet">test session</Pill> : null}
            <AttemptPill s={d} />
          </div>
          <p className="mt-1 text-[13px] text-[color:var(--dk-text-3)]">
            Receipt <span className="font-code text-[color:var(--dk-text-2)]">{d.receiptCode}</span> · submitted {when(d.submittedAt)} · {minutes(d.elapsedSeconds)} elapsed · {d.assessmentVersion} · {d.rubricVersion}
          </p>
          {d.excluded && d.exclusionReason ? <p className="mt-1 text-[13px] text-[color:var(--dk-text-2)]">Excluded: {d.exclusionReason}</p> : null}
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {d.canGrantRetake ? (
            <button className="dkt-btn dkt-btn-quiet" onClick={() => setRetakeOpen(true)}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" /> Grant one retake
            </button>
          ) : null}
          <button className="dkt-btn dkt-btn-quiet" onClick={regrade} disabled={queued}>
            {queued ? <Spinner /> : <Sparkles className="h-4 w-4" aria-hidden="true" />} Retry automatic grading
          </button>
          <button className="dkt-btn dkt-btn-quiet" onClick={() => setMetaOpen(true)}>
            <ShieldAlert className="h-4 w-4" aria-hidden="true" /> {d.excluded ? 'Include again' : 'Exclude'}
          </button>
        </div>
      </div>
      {error ? <p className="text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}

      <RetakeCard d={d} onOpen={onOpen} />

      <AreaCard d={d} call={call} onSaved={applied} />

      {RUNNABLE.map((p) => <TechnicalCard key={p} part={p} d={d} />)}

      {WRITTEN.map((w) => <WrittenCard key={w.key} d={d} response={w.key} title={w.title} call={call} onSaved={applied} />)}

      <TimingCard d={d} />

      <IntegrityCard g={d.integrityDetail} />

      <AuditTrail entries={d.audit} />

      <MetaDialog open={metaOpen} onOpenChange={setMetaOpen} d={d} call={call} onSaved={applied} />
      <GrantRetakeDialog open={retakeOpen} onOpenChange={setRetakeOpen} d={d} call={call} onSaved={applied} />
    </div>
  );
}

/** Where this attempt stands against the other one, with a way across. */
function RetakeCard({ d, onOpen }: { d: ImplSubmissionDetail; onOpen: (id: string) => void }) {
  if (d.retakeOf) {
    const first = d.retakeOf;
    return (
      <Section title="Attempt 2 · retake" icon={<RotateCcw className="h-4 w-4" />}>
        <p className="text-[13.5px] text-[color:var(--dk-text-2)]">
          The candidate’s second attempt, granted after receipt <span className="font-code">{first.receiptCode}</span>. It has its own start time, autosave, check runs, grade and receipt. Attempt 1 is unchanged.
        </p>
        <button className="dkt-btn dkt-btn-quiet mt-3" onClick={() => onOpen(first.submissionId)}>Open attempt 1 · {first.receiptCode}</button>
      </Section>
    );
  }
  if (!d.retake) return null;
  const r = d.retake;
  const second = r.submissionId;
  return (
    <Section title="Retake granted" icon={<RotateCcw className="h-4 w-4" />}>
      <dl className="grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-[max-content_1fr]">
        <dt className="text-[color:var(--dk-text-3)]">Granted</dt>
        <dd className="text-[color:var(--dk-text-2)]">{when(r.grantedAt)} by {r.grantedBy}</dd>
        <dt className="text-[color:var(--dk-text-3)]">Reason</dt>
        <dd className="text-[color:var(--dk-text-2)] whitespace-pre-wrap">{r.reason}</dd>
        <dt className="text-[color:var(--dk-text-3)]">Attempt 2</dt>
        <dd className="text-[color:var(--dk-text-2)]">
          {r.status === 'submitted' ? `Submitted · receipt ${r.receiptCode}` : r.status === 'in progress' ? `In progress since ${when(r.startedAt)}` : `Not started. It opens when ${d.candidateLabel} next signs in with the same name and email.`}
        </dd>
      </dl>
      {r.inviteDisabled ? (
        <p className="mt-3 flex items-center gap-2 text-[13px] text-[color:var(--dk-warn)]" role="status">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Sign-in is turned off for this invitation. Turn it on under Invitations before the candidate tries.
        </p>
      ) : null}
      {second ? <button className="dkt-btn dkt-btn-quiet mt-3" onClick={() => onOpen(second)}>Open attempt 2 · {r.receiptCode}</button> : null}
      <p className="mt-3 text-[12px] text-[color:var(--dk-text-3)]">This attempt, its grade and its receipt stay exactly as they are. Nothing is sent to the candidate.</p>
    </Section>
  );
}

function GrantRetakeDialog({ open, onOpenChange, d, call, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; d: ImplSubmissionDetail; call: Call; onSaved: (d: ImplSubmissionDetail) => void }) {
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (open) { setReason(''); setError(null); }
  }, [open]);
  const ready = reason.trim().length >= 10;
  const grant = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await call<ImplSubmissionDetail>('POST', `/review/submissions/${d.id}/retake`, { reason }));
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onOpenChange={(v) => { if (!busy) onOpenChange(v); }} title={`Grant ${d.candidateLabel} one retake`} description="A candidate gets one retake, and it cannot be taken back once granted.">
      <ul className="list-disc space-y-1.5 pl-5 text-[13.5px] text-[color:var(--dk-text-2)]">
        <li>Their next sign-in at /assess/implementation, with the same name and email, opens attempt 2: fresh starter files, blank notes, and a new timer from when they press Begin.</li>
        <li>This attempt ({d.receiptCode}) stays as it is: code, written answers, grade, receipt and audit history.</li>
        <li>Nothing is sent to the candidate. Tell them yourself.</li>
      </ul>
      <label className="mt-4 block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="retake-reason">Why? Kept on the record beside both attempts.</label>
      <textarea id="retake-reason" className="dkt-input mt-1 min-h-[96px]" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
      {!ready ? <p className="mt-1 text-[12px] text-[color:var(--dk-text-3)]">At least 10 characters.</p> : null}
      {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="mt-5 flex justify-end gap-2">
        <button className="dkt-btn dkt-btn-quiet" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</button>
        <button className="dkt-btn dkt-btn-primary" onClick={grant} disabled={!ready || busy}>
          {busy ? <Spinner /> : <RotateCcw className="h-4 w-4" aria-hidden="true" />} Grant retake
        </button>
      </div>
    </Modal>
  );
}

function AreaCard({ d, call, onSaved }: { d: ImplSubmissionDetail; call: Call; onSaved: (d: ImplSubmissionDetail) => void }) {
  const [adjusting, setAdjusting] = React.useState<AreaKey | null>(null);
  const from: Record<AreaKey, string> = {
    setup: `1 A checks ${d.parts['1a'].points}/${d.parts['1a'].max}`,
    incident: `2 A checks ${d.parts['2a'].points}/${d.parts['2a'].max} · before/after ${d.beforeAfter.points}/${d.beforeAfter.max} · triage ${d.written.triage.points ?? '—'}/10`,
    continuity: `2 B checks ${d.parts['2b'].points}/${d.parts['2b'].max}`,
    handoff: `handoff ${d.written.handoff.points ?? '—'}/10`,
  };
  return (
    <section className="dkt-ring dkt-card p-5 sm:p-6" aria-label="Score">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {AREA_KEYS.map((k) => {
          const a = d.areas[k];
          return (
            <div key={k} className="rounded-xl bg-white/[0.03] p-3.5">
              <div className="flex items-center gap-2 text-[12px] text-[color:var(--dk-text-3)]">
                <span className="flex-1">{a.title}</span>
                <button className="rounded-md p-1 hover:bg-white/[0.06]" onClick={() => setAdjusting(k)} aria-label={`Adjust ${a.title}`} title="Adjust with a reason">
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="mt-1 text-2xl font-semibold">
                {a.points === null ? <span className="text-[15px] text-[color:var(--dk-warn)]">Written review pending</span> : <Score v={a.points} max={a.max} />}
              </div>
              <div className="mt-1 text-[11.5px] leading-snug text-[color:var(--dk-text-3)]">{from[k]}</div>
              {a.adjustment ? (
                <div className="mt-1 font-code text-[11.5px] text-[#d4c6ff]">{a.base ?? '—'} {a.adjustment > 0 ? '+' : '−'} {Math.abs(a.adjustment)} reviewer adjustment</div>
              ) : null}
            </div>
          );
        })}
        <div className="rounded-xl bg-white/[0.06] p-3.5">
          <div className="text-[12px] text-[color:var(--dk-text-3)]">Total</div>
          <div className="mt-1 text-3xl font-semibold"><Score v={d.total} max={100} /></div>
          <div className="mt-1 text-[11.5px] text-[color:var(--dk-text-3)]">Elapsed {minutes(d.elapsedSeconds)}, recorded separately</div>
        </div>
      </div>
      {d.adjustmentHistory.length ? (
        <details className="mt-4">
          <summary className="cursor-pointer text-[12.5px] text-[color:var(--dk-text-3)] hover:text-[color:var(--dk-text-2)]">Adjustment history ({d.adjustmentHistory.length})</summary>
          <ul className="mt-2 space-y-1 text-[12.5px] text-[color:var(--dk-text-2)]">
            {d.adjustmentHistory.map((h, i) => (
              <li key={i}><span className="font-code">{when(h.at)} · {d.areas[h.area].title} · {h.points > 0 ? '+' : ''}{h.points} · {h.reviewer}</span> · “{h.reason}”</li>
            ))}
          </ul>
        </details>
      ) : null}
      <AdjustDialog area={adjusting} d={d} call={call} onClose={() => setAdjusting(null)} onSaved={onSaved} />
    </section>
  );
}

function AdjustDialog({ area, d, call, onClose, onSaved }: { area: AreaKey | null; d: ImplSubmissionDetail; call: Call; onClose: () => void; onSaved: (d: ImplSubmissionDetail) => void }) {
  const limit = d.adjustmentLimit;
  const [points, setPoints] = React.useState('0');
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (area) { setPoints(String(d.areas[area].adjustment)); setReason(''); setError(null); }
  }, [area, d]);
  if (!area) return null;
  const a = d.areas[area];
  const n = Number(points);
  const valid = Number.isFinite(n) && Math.abs(n) <= limit && reason.trim().length >= 10;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await call<ImplSubmissionDetail>('POST', `/review/submissions/${d.id}/adjust`, { area, points: n, reason }));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      title={`Adjust ${a.title.toLowerCase()}`}
      description={`Use this for partial credit the checks cannot see: correct reasoning, or a verified intermediate result. Between −${limit} and +${limit}; it replaces any earlier adjustment to this area, and the area stays within 0 to ${a.max}.`}
    >
      <div className="grid grid-cols-[1fr_auto] items-end gap-3">
        <div>
          <label className="block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="adj-points">Adjustment (points)</label>
          <input id="adj-points" className="dkt-input mt-1 font-code" type="number" step="0.5" min={-limit} max={limit} value={points} onChange={(e) => setPoints(e.target.value)} />
        </div>
        <div className="pb-2 text-[13px] text-[color:var(--dk-text-2)]">
          {a.base ?? '—'} → <b className="font-code text-white">{a.base === null ? '—' : Math.max(0, Math.min(a.max, Math.round((a.base + (Number.isFinite(n) ? n : 0)) * 10) / 10))}</b> / {a.max}
        </div>
      </div>
      <label className="mt-3 block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="adj-reason">Reason (kept in the audit trail, at least 10 characters)</label>
      <textarea id="adj-reason" className="dkt-input dkt-textarea mt-1 !min-h-[80px]" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Simulator run shows the reconnect fix working; check b6 missed it because the timer was 31 s" />
      {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="mt-5 flex justify-end gap-2">
        <button className="dkt-btn dkt-btn-quiet" onClick={onClose}>Cancel</button>
        <button className="dkt-btn dkt-btn-primary" onClick={save} disabled={!valid || busy}>{busy ? <Spinner /> : null} Save adjustment</button>
      </div>
    </Modal>
  );
}

function TechnicalCard({ part, d }: { part: RunnablePart; d: ImplSubmissionDetail }) {
  const t = d.technicalDetail.parts[part];
  const results = d.technicalDetail.results[part] ?? [];
  const files = Object.keys(d.starterFiles).filter((f) => FILES_OF[part].includes(f));
  const [file, setFile] = React.useState(files[0] ?? '');
  const [showStarter, setShowStarter] = React.useState(false);
  const [showCode, setShowCode] = React.useState(!t.unchanged);
  const compileError = d.technicalDetail.compileErrors[part];
  const source = showStarter ? d.starterFiles[file] : d.files[file];
  return (
    <Section
      title={`${PART_TITLE[part]} · ${t.passed}/${t.total} checks · ${t.points}/${t.max} points`}
      icon={part === '2b' ? <RadioTower className="h-4 w-4" /> : <ListChecks className="h-4 w-4" />}
      actions={<button className="dkt-btn dkt-btn-ghost !min-h-[30px] !px-2 !text-[12.5px]" onClick={() => setShowCode((v) => !v)}>{showCode ? 'Hide code' : 'Show code'}</button>}
    >
      {t.unchanged ? (
        <p className="mb-3 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[13px] text-[color:var(--dk-text-2)]">Files unchanged from the starter, so this part earns no points whatever the checks say.</p>
      ) : null}
      {compileError ? (
        <p className="mb-3 rounded-xl border border-[rgba(255,107,125,0.3)] bg-[color:var(--dk-fail-bg)] p-3 font-code text-[12.5px] text-[#ffc2ca]">{compileError}</p>
      ) : null}
      {part === '1a' ? (
        <p className="mb-3 text-[12.5px] text-[color:var(--dk-text-2)]">
          Shared routing.js {d.technicalDetail.routingUnchanged ? <span className="text-[color:var(--dk-pass)]">left unchanged (the smallest change)</span> : <span className="text-[color:var(--dk-warn)]">was edited; check that Northgate still routes as before</span>}.
        </p>
      ) : null}
      {part === '2a' ? <BeforeAfterNote d={d} /> : null}
      <ul className="space-y-1.5">
        {results.map((r) => {
          const w = t.checks.find((c) => c.id === r.id);
          return (
            <li key={r.id}>
              <details className="group rounded-xl border border-white/[0.06] bg-white/[0.02]">
                <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2.5">
                  {r.passed ? <CheckCircle2 className="h-4 w-4 shrink-0 text-[color:var(--dk-pass)]" aria-label="passed" /> : <XCircle className="h-4 w-4 shrink-0 text-[color:var(--dk-fail)]" aria-label="failed" />}
                  <span className="flex-1 text-[13.5px] text-white">{r.title}</span>
                  {w && w.earned > 0 && w.earned < 1 ? <span className="text-[11.5px] text-[color:var(--dk-text-3)]">{Math.round(w.earned * 100)}% earned</span> : null}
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
      {part === '2a' && d.technicalDetail.tests.length ? (
        <div className="mt-4">
          <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">The candidate’s tests in loans.test.js</h3>
          <ul className="space-y-1 text-[12.5px]">
            {d.technicalDetail.tests.map((x, i) => (
              <li key={i} className="flex items-start gap-2">
                {x.passed ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--dk-pass)]" aria-label="passed" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--dk-fail)]" aria-label="failed" />}
                <span className="text-[color:var(--dk-text)]">{x.name}{x.error ? <span className="ml-2 font-code text-[#ffc2ca]">{x.error}</span> : null}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {showCode && files.length ? (
        <div className="mt-4">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {files.map((f) => (
              <button key={f} className={`rounded-lg px-2.5 py-1 font-code text-[12px] ${file === f ? 'bg-white/[0.08] text-white' : 'text-[color:var(--dk-text-2)] hover:bg-white/[0.04]'}`} onClick={() => setFile(f)}>
                {f}{d.files[f] !== d.starterFiles[f] ? ' •' : ''}
              </button>
            ))}
            <label className="ml-auto flex items-center gap-2 text-[12.5px] text-[color:var(--dk-text-2)]">
              <input type="checkbox" checked={showStarter} onChange={(e) => setShowStarter(e.target.checked)} className="accent-[#8a4fd0]" /> Show the starter instead
            </label>
          </div>
          <div className="h-[360px] overflow-hidden rounded-xl border border-white/[0.07] bg-[#0c0d13]">
            <CodeEditor key={`${file}-${showStarter}`} value={source ?? ''} readOnly ariaLabel={`${d.candidateLabel} ${file}${showStarter ? ' starter' : ''}`} />
          </div>
        </div>
      ) : null}
    </Section>
  );
}

const FILES_OF: Record<RunnablePart, string[]> = {
  '1a': ['harbourside.js', 'routing.js'],
  '2a': ['calls.js', 'loans.test.js'],
  '2b': ['branch-edge.js'],
};

function BeforeAfterNote({ d }: { d: ImplSubmissionDetail }) {
  const ba = d.technicalDetail.beforeAfter;
  return (
    <div className="mb-3 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[12.5px] text-[color:var(--dk-text-2)]">
      Before and after <b className="font-code text-white">{ba.points}/{ba.max}</b>: {ba.before ? 'a run with the supplied Loans check failing' : 'no run with the supplied check failing'}
      {ba.after ? ', then a later run with it passing.' : ba.before ? ', but no later passing run.' : '.'} On the submitted files the supplied check {d.technicalDetail.suppliedPassed ? 'passes' : 'fails'}.
    </div>
  );
}

function WrittenCard({ d, response, title, call, onSaved }: { d: ImplSubmissionDetail; response: ResponseKey; title: string; call: Call; onSaved: (d: ImplSubmissionDetail) => void }) {
  const criteria = d.criteria[response];
  const history = d.writtenHistory.filter((h) => h.response === response);
  const latest = [...history].reverse().find((h) => h.status === 'complete') ?? null;
  const last = history[history.length - 1] ?? null;
  const summary = d.written[response];
  const [editing, setEditing] = React.useState(false);

  return (
    <Section
      title={`${title} · ${summary.status === 'complete' ? `${summary.points}/10 (${summary.raw}/${summary.rawMax})` : 'Written review pending'}`}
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
          <div className="max-h-[560px] overflow-y-auto dkt-scroll rounded-xl border border-white/[0.07] bg-black/20 p-4 text-[13.5px] leading-relaxed text-[color:var(--dk-text)]">
            {response === 'triage' ? (
              <dl className="space-y-4">
                {d.triageFields.map((f) => (
                  <div key={f.id}>
                    <dt className="text-[11.5px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">{f.label}</dt>
                    <dd className="mt-1 whitespace-pre-wrap">{d.triage[f.id] || <span className="text-[color:var(--dk-text-3)]">(empty)</span>}</dd>
                  </div>
                ))}
              </dl>
            ) : <div className="whitespace-pre-wrap">{d.handoff}</div>}
          </div>
        </div>
        <div className="min-w-0">
          {editing ? (
            <GradeForm<ImplSubmissionDetail> submissionId={d.id} response={response} criteria={criteria} initial={latest?.criteria?.criteria ?? []} call={call} onSaved={(n) => { setEditing(false); onSaved(n); }} />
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
                {when(h.at)} · {h.source} · {h.status}{h.points !== null ? ` · ${h.points}/10` : ''}{h.reviewer ? ` · ${h.reviewer}` : ''}{h.reason ? ` · “${h.reason}”` : ''}{h.error ? ` · ${h.error}` : ''}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}

function TimingCard({ d }: { d: ImplSubmissionDetail }) {
  const t = d.timingDetail;
  const sim = t.simulator;
  const titles = Object.fromEntries(RUNNABLE.flatMap((p) => (d.technicalDetail.results[p] ?? []).map((r) => [r.id, r.title])));
  const end = Math.max(1, t.elapsedSeconds);
  return (
    <Section title={`Timing and attempts · ${minutes(t.elapsedSeconds)} elapsed`} icon={<Clock className="h-4 w-4" />}>
      <p className="mb-4 text-[12.5px] text-[color:var(--dk-text-3)]">{t.note}</p>
      <div className="grid gap-5 lg:grid-cols-3">
        {RUNNABLE.map((p) => {
          const l = t.parts[p];
          return (
            <div key={p} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
              <div className="text-[13px] font-semibold text-white">{PART_TITLE[p]}</div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px]">
                <Stat k="Check runs" v={l.runs} />
                <Stat k="Runs with a failed check" v={l.runsWithAFailedCheck} />
                <Stat k="Starter baseline runs" v={l.starterBaselineRuns} />
                <Stat k="First run" v={l.firstRunSeconds === null ? 'never' : `${minutes(l.firstRunSeconds)} in`} />
                <Stat k="First full pass" v={l.firstFullPassSeconds === null ? 'never' : `${minutes(l.firstFullPassSeconds)} in`} />
              </dl>
              <svg viewBox="0 0 400 34" className="mt-4 w-full h-auto" role="img" aria-label={`${PART_TITLE[p]} runs over time`}>
                <line x1="4" y1="17" x2="396" y2="17" stroke="rgba(255,255,255,0.1)" />
                {l.history.map((h, i) => {
                  const x = 4 + (Math.min(h.offsetSeconds, end) / end) * 392;
                  const ok = h.total !== null && h.passed === h.total;
                  return (
                    <g key={i}>
                      <title>{`${minutes(h.offsetSeconds)}: ${h.passed}/${h.total}${h.starter ? ' (starter code)' : ''}${h.failed.length ? ` · failed ${h.failed.map((f) => titles[f] ?? f).join(', ')}` : ''}`}</title>
                      <circle cx={x} cy={17} r={h.starter ? 4 : 5} fill={ok ? '#3ddc97' : '#ff6b7d'} fillOpacity={h.starter ? 0.4 : 0.9} stroke={h.starter ? '#ff6b7d' : 'none'} />
                    </g>
                  );
                })}
              </svg>
            </div>
          );
        })}
      </div>
      <div className="mt-5 rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-white"><RadioTower className="h-4 w-4" aria-hidden="true" /> Branch simulator use</div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px] sm:grid-cols-3 lg:grid-cols-6">
          <Stat k="Replays" v={sim.runs} />
          <Stat k="Internet drops" v={sim.internetDrops} />
          <Stat k="Internet restores" v={sim.internetRestores} />
          <Stat k="Restarts" v={sim.restarts} />
          <Stat k="Join, call, complete" v={sim.serviceActions} />
          <Stat k="First use" v={sim.firstUseSeconds === null ? 'never' : `${minutes(sim.firstUseSeconds)} in`} />
        </dl>
        <p className="mt-3 text-[12px] text-[color:var(--dk-text-3)]">Context for the interview only: the 2 B checks score the cutover, not how the candidate used the simulator.</p>
      </div>
    </Section>
  );
}

function MetaDialog({ open, onOpenChange, d, call, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; d: ImplSubmissionDetail; call: Call; onSaved: (d: ImplSubmissionDetail) => void }) {
  const [why, setWhy] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (open) { setWhy(d.exclusionReason ?? ''); setReason(''); setError(null); }
  }, [open, d]);
  const excluding = !d.excluded;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await call<ImplSubmissionDetail>('POST', `/review/submissions/${d.id}/meta`, { excluded: excluding, exclusionReason: why, reason }));
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={excluding ? 'Exclude this submission' : 'Include this submission again'}
      description="Excluded submissions (setup runs, test sessions, withdrawn candidates) are hidden from the candidates list by default. The scores are kept. Every change is recorded in the audit trail."
    >
      {excluding ? (
        <>
          <label className="block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="ex-why">Why is it excluded?</label>
          <input id="ex-why" className="dkt-input mt-1" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Setup test run" />
        </>
      ) : null}
      <label className="mt-3 block text-[12.5px] text-[color:var(--dk-text-2)]" htmlFor="ex-reason">Note for the audit trail</label>
      <input id="ex-reason" className="dkt-input mt-1" value={reason} onChange={(e) => setReason(e.target.value)} />
      {error ? <p className="mt-3 text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="mt-5 flex justify-end gap-2">
        <button className="dkt-btn dkt-btn-quiet" onClick={() => onOpenChange(false)}>Cancel</button>
        <button className="dkt-btn dkt-btn-primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : null} {excluding ? 'Exclude' : 'Include'}</button>
      </div>
    </Modal>
  );
}

/* ───────────────────────── answer key ───────────────────────── */

function H({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">{children}</h3>;
}

function AnswerKeyView({ call }: { call: Call }) {
  const [k, setK] = React.useState<ImplAnswerKey | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { call<ImplAnswerKey>('GET', '/review/answer-key').then(setK).catch((e: Error) => setError(e.message)); }, [call]);
  if (error) return <p className="text-[color:var(--dk-fail)]" role="alert">{error}</p>;
  if (!k) return <Spinner className="h-6 w-6 text-[color:var(--dk-text-2)]" />;
  const a = k.answerKey;
  const r = k.rubric;
  const titleOf = (id: string) => k.parts.flatMap((p) => p.checks).find((c) => c.id === id)?.title ?? id;
  const partLabel = (id: string) => k.parts.find((p) => p.id === id);
  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3 rounded-xl border border-[rgba(255,197,107,0.3)] bg-[rgba(255,197,107,0.07)] p-3 text-[13px] text-[color:var(--dk-warn)]">
        <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" /> Interviewer only. Served only to signed-in reviewers; none of it is in the candidate site or the public repository.
      </div>
      <div>
        <h1 className="font-display text-2xl font-semibold text-white">Answer key</h1>
        <p className="mt-2 max-w-4xl text-[14px] leading-relaxed text-[color:var(--dk-text-2)]">{a.story}</p>
      </div>

      {a.parts.map((p) => (
        <Section key={p.part} title={p.part} icon={<BookOpen className="h-4 w-4" />}>
          <div className={`grid gap-6 ${p.reference ? 'lg:grid-cols-2' : ''}`}>
            <div className="space-y-4 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
              {p.cause ? <div><H>Cause</H><p>{p.cause}</p></div> : null}
              {p.expectedFix ? <div><H>Expected fix</H><p>{p.expectedFix}</p></div> : null}
              {p.symptom ? <div><H>Shared symptom</H><p>{p.symptom}</p></div> : null}
              {p.impact ? <div><H>Impact</H><p>{p.impact}</p></div> : null}
              {p.firstCheck ? <div><H>First check</H><p>{p.firstCheck}</p></div> : null}
              {p.starterBaseline ? <div><H>Starter baseline</H><p>{p.starterBaseline}</p></div> : null}
              {p.beforeAfter ? <div><H>Before and after</H><p>{p.beforeAfter}</p></div> : null}
              {p.traps?.length ? (
                <div><H>Traps</H><ul className="space-y-1.5">{p.traps.map((t, i) => <li key={i}>• {t}</li>)}</ul></div>
              ) : null}
              {p.sections?.length ? (
                <div>
                  <H>The five sections</H>
                  <ul className="space-y-2">
                    {p.sections.map((s) => (
                      <li key={s.section} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-[13px]">
                        <div className="font-semibold text-white">{s.section}</div>
                        <div className="mt-1"><span className="text-[color:var(--dk-text-3)]">Starter: </span>{s.starterProblem}</div>
                        <div className="mt-0.5"><span className="text-[color:var(--dk-text-3)]">Fix: </span>{s.fix}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {p.strongAnswer?.length ? (
                <div><H>A strong answer</H><ul className="space-y-1.5">{p.strongAnswer.map((t, i) => <li key={i}>• {t}</li>)}</ul></div>
              ) : null}
            </div>
            {p.reference ? (
              <div className="space-y-4">
                <div>
                  <H>Reference solution</H>
                  <div className="h-[340px] overflow-hidden rounded-xl border border-white/[0.07] bg-[#0c0d13]">
                    <CodeEditor value={p.reference} readOnly ariaLabel={`${p.part} reference solution`} />
                  </div>
                </div>
                {p.regressionCheck ? (
                  <div>
                    <H>Regression check for the unaffected service</H>
                    <div className="h-[200px] overflow-hidden rounded-xl border border-white/[0.07] bg-[#0c0d13]">
                      <CodeEditor value={p.regressionCheck.reference} readOnly ariaLabel="Reference regression check" />
                    </div>
                    <p className="mt-2 text-[12.5px] leading-relaxed text-[color:var(--dk-text-2)]">{p.regressionCheck.scoring}</p>
                    <ul className="mt-2 space-y-1 text-[12.5px] text-[color:var(--dk-text-2)]">
                      {p.regressionCheck.mutants.map((m) => <li key={m.id}><span className="font-code text-white">{m.id}</span> {m.breaks}</li>)}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </Section>
      ))}

      <Section title={`Scoring (${r.total} points, ${r.version})`} icon={<Scale className="h-4 w-4" />}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {AREA_KEYS.map((key) => (
            <div key={key} className="rounded-xl bg-white/[0.03] p-3.5">
              <div className="text-[12px] text-[color:var(--dk-text-3)]">{r.areas[key].title}</div>
              <div className="font-code text-xl font-semibold text-white">{r.areas[key].max}</div>
              <div className="mt-1 text-[12px] leading-snug text-[color:var(--dk-text-2)]">{r.areas[key].from}</div>
            </div>
          ))}
        </div>
        <div className="mt-5 grid gap-5 md:grid-cols-3">
          {RUNNABLE.map((p) => (
            <table key={p} className="w-full text-left text-[13px]">
              <caption className="mb-1 text-left text-[12px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">{partLabel(p)?.label ?? p} check weights</caption>
              <tbody>
                {Object.entries(r.checkWeights[p]).map(([id, w]) => (
                  <tr key={id} className="border-t border-white/[0.05]"><td className="py-1.5 pr-3 text-[color:var(--dk-text-2)]">{titleOf(id)}</td><td className="py-1.5 text-right font-code text-white">{w}</td></tr>
                ))}
                {p === '2a' ? (
                  <>
                    <tr className="border-t border-white/[0.05]"><td className="py-1.5 pr-3 text-[color:var(--dk-text-2)]">Run with the supplied check failing</td><td className="py-1.5 text-right font-code text-white">{r.beforeAfter.before}</td></tr>
                    <tr className="border-t border-white/[0.05]"><td className="py-1.5 pr-3 text-[color:var(--dk-text-2)]">Later run with it passing</td><td className="py-1.5 text-right font-code text-white">{r.beforeAfter.after}</td></tr>
                  </>
                ) : null}
              </tbody>
            </table>
          ))}
        </div>
        <div className="mt-5">
          <H>Rules</H>
          <ul className="space-y-1.5 text-[13px] leading-relaxed text-[color:var(--dk-text-2)]">{r.rules.map((x, i) => <li key={i}>• {x}</li>)}</ul>
        </div>
      </Section>

      <Section title="Written rubric" icon={<ListChecks className="h-4 w-4" />}>
        <p className="mb-3 text-[13px] text-[color:var(--dk-text-2)]">{r.written.scale}</p>
        <dl className="mb-4 grid gap-1.5 text-[13px]">
          {Object.entries(r.written.anchors).map(([n, t]) => (
            <div key={n} className="flex gap-3"><dt className="w-4 font-code text-white">{n}</dt><dd className="text-[color:var(--dk-text-2)]">{t}</dd></div>
          ))}
        </dl>
        <div className="grid gap-5 lg:grid-cols-2">
          {WRITTEN.map((w) => (
            <div key={w.key}>
              <h3 className="mb-2 text-[13px] font-semibold text-white">{w.title} · {r.written.points[w.key].points} points to {r.areas[r.written.points[w.key].area].title.toLowerCase()}</h3>
              <ul className="space-y-2">
                {r.written.criteria[w.key].map((c) => (
                  <li key={c.key} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-[12.5px]">
                    <div className="font-semibold text-white">{c.title}</div>
                    <div className="mt-0.5 leading-relaxed text-[color:var(--dk-text-2)]">{c.lookFor}</div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Input integrity" icon={<ShieldAlert className="h-4 w-4" />}>
        <p className="text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">{k.integrity.summary}</p>
        <div className="mt-3 grid gap-5 md:grid-cols-2 text-[13px] text-[color:var(--dk-text-2)]">
          <div><H>Enforced</H><ul className="space-y-1">{k.integrity.enforced.map((x, i) => <li key={i}>• {x}</li>)}</ul></div>
          <div><H>Flagged for review</H><ul className="space-y-1">{k.integrity.flagged.map((x, i) => <li key={i}>• {x}</li>)}</ul></div>
        </div>
        <p className="mt-3 text-[12.5px] text-[color:var(--dk-text-3)]">{k.integrity.limits}</p>
      </Section>

      <Section title="Interview follow-ups" icon={<Users className="h-4 w-4" />}>
        <ol className="list-decimal space-y-1.5 pl-5 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
          {a.interviewFollowUps.map((q, i) => <li key={i}>{q}</li>)}
        </ol>
      </Section>
    </div>
  );
}
