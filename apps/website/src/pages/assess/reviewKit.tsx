/**
 * The reviewer-side pieces every DKS Technologies assessment dashboard shares:
 * sign-in (reviewer accounts are shared), the session hook, cards, written
 * grading, invitations, input integrity and the audit trail. Each dashboard
 * passes its own API client, so every request goes to that assessment's backend.
 */
import * as React from 'react';
import { AlertTriangle, Check, History, Info, Keyboard, KeyRound, Sparkles, UserPlus } from 'lucide-react';
import {
  minutes, when,
  type Api, type AuditEntry, type CriterionGrade, type IntegrityCounts, type IntegrityLevel, type IntegritySummary, type Invite,
} from './api';
import { DkWordmark, Pill, Spinner } from './Brand';
import { type Call, type Me } from './reviewSession';

/* ───────────────────────── sign in / setup ───────────────────────── */

export function AuthScreen({
  api, mode, setupToken, notice, prefill, onSetupDone, onSignedIn, sub = 'Assessment review',
}: {
  api: Api;
  mode: 'setup' | 'login';
  setupToken: string | null;
  notice: string | null;
  prefill: string;
  onSetupDone: (email: string) => void;
  onSignedIn: (token: string, me: Me) => void;
  sub?: string;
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
        <DkWordmark sub={sub} />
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

/* ───────────────────────── small parts ───────────────────────── */

const INTEGRITY_LEVELS: Record<IntegrityLevel, { label: string; tone: 'pass' | 'warn' | 'fail' | 'neutral' }> = {
  clear: { label: 'No input flags', tone: 'pass' },
  review: { label: 'Worth a look', tone: 'warn' },
  strong: { label: 'Likely automated', tone: 'fail' },
  unrecorded: { label: 'Input not recorded', tone: 'neutral' },
};

export function IntegrityPill({ level, className = '' }: { level: IntegrityLevel; className?: string }) {
  const l = INTEGRITY_LEVELS[level];
  return <Pill tone={l.tone} className={className}><Keyboard className="h-3 w-3" aria-hidden="true" />{l.label}</Pill>;
}

export function Score({ v, max, dim = false }: { v: number | null | undefined; max?: number; dim?: boolean }) {
  if (v === null || v === undefined) return <span className="text-[color:var(--dk-text-3)]">—</span>;
  return (
    <span className={`font-code tabular-nums ${dim ? 'text-[color:var(--dk-text-2)]' : 'text-white'}`}>
      {Number.isInteger(v) ? v : v.toFixed(1)}
      {max ? <span className="text-[color:var(--dk-text-3)]">/{max}</span> : null}
    </span>
  );
}

export function Bar({ value, max, tone = 'sunset' }: { value: number; max: number; tone?: 'sunset' | 'pass' | 'dusk' }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const bg = tone === 'pass' ? 'var(--dk-pass)' : tone === 'dusk' ? '#6f7df0' : 'var(--dk-sunset)';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]" aria-hidden="true">
      <div className="h-full rounded-full" style={{ width: `${pct}%`, background: bg }} />
    </div>
  );
}

export function Section({ title, icon, children, actions }: { title: string; icon?: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode }) {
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

export function Stat({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[color:var(--dk-text-3)]">{k}</dt>
      <dd className="font-code text-[14px] text-white">{v}</dd>
    </div>
  );
}

export function Pips({ n }: { n: number }) {
  return (
    <span className="inline-flex gap-0.5" aria-label={`${n} of 4`}>
      {[1, 2, 3, 4].map((i) => (
        <span key={i} className={`h-2 w-4 rounded-sm ${i <= n ? 'bg-[linear-gradient(90deg,#8a4fd0,#ff8a6b)]' : 'bg-white/[0.08]'}`} />
      ))}
    </span>
  );
}

/* ───────────────────────── written grading ───────────────────────── */

export type GradeRecordLike = {
  id: number;
  response: string;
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

export function GradeView({ record }: { record: GradeRecordLike }) {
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

/** Manual grading, 0 to 4 per criterion. The server validates and returns the updated submission. */
export function GradeForm<T>({
  submissionId, response, criteria, initial, call, onSaved,
}: {
  submissionId: string;
  response: string;
  criteria: { key: string; title: string; lookFor: string }[];
  initial: CriterionGrade[];
  call: Call;
  onSaved: (d: T) => void;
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
      const next = await call<T>('POST', `/review/submissions/${submissionId}/written`, { response, criteria: rows, reason });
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
      <input id={`reason-${response}`} className="dkt-input !min-h-[38px]" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What the reading missed or got wrong, in one line" />
      {error ? <p className="text-[13px] text-[color:var(--dk-fail)]" role="alert">{error}</p> : null}
      <div className="flex items-center gap-3">
        <span className="text-[13px] text-[color:var(--dk-text-2)]">Total <b className="font-code text-white">{total}/{criteria.length * 4}</b></span>
        <button className="dkt-btn dkt-btn-primary ml-auto" onClick={save} disabled={!complete || busy}>
          {busy ? <Spinner /> : <Check className="h-4 w-4" aria-hidden="true" />} Save grade
        </button>
      </div>
    </div>
  );
}

/* ───────────────────────── invitations ───────────────────────── */

const INVITE_TONE: Record<Invite['status'], 'neutral' | 'warn' | 'pass'> = { 'not started': 'neutral', 'in progress': 'warn', submitted: 'pass' };

export function InvitesView({ invites, call, onChanged, path = '/assess', assessment }: { invites: Invite[]; call: Call; onChanged: (invites: Invite[]) => void; path?: string; assessment?: string }) {
  const [name, setName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [added, setAdded] = React.useState<string | null>(null);
  const link = `${window.location.origin}${path}`;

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
          Only people on this list can start {assessment ? <>the <span className="text-white">{assessment}</span> assessment</> : 'the assessment'}. They open <span className="font-code text-white">{link}</span> and type the name and email you enter here. Signing in again with the same details, on any device, continues their assessment with its original start time. Nothing is emailed from here: send the link yourself.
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

/* ───────────────────────── input integrity ───────────────────────── */

const SAMPLE_LABELS: Record<string, string> = {
  pasteBlocked: 'Paste refused',
  dropBlocked: 'Drop refused',
  copyBlocked: 'Copy replaced',
  bulkInsert: 'Inserted without typing',
  untrusted: 'Script-generated event',
  jump: 'Pointer jump',
};

export function IntegrityCard({ g }: { g: IntegritySummary & { counts: IntegrityCounts | null } }) {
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

/* ───────────────────────── audit ───────────────────────── */

export function AuditView({ call, labels, note }: { call: Call; labels: Record<string, string>; note: string }) {
  const [entries, setEntries] = React.useState<AuditEntry[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { call<{ entries: AuditEntry[] }>('GET', '/review/audit').then((r) => setEntries(r.entries)).catch((e: Error) => setError(e.message)); }, [call]);
  if (error) return <p className="text-[color:var(--dk-fail)]" role="alert">{error}</p>;
  if (!entries) return <Spinner className="h-6 w-6 text-[color:var(--dk-text-2)]" />;
  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold text-white">Audit log</h1>
      <p className="text-[13.5px] text-[color:var(--dk-text-2)]">{note}</p>
      <div className="dkt-card p-4"><AuditTable entries={entries} labels={labels} /></div>
    </div>
  );
}

export function AuditTable({ entries, labels = {} }: { entries: AuditEntry[]; labels?: Record<string, string> }) {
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

/** A per-submission audit trail card. */
export function AuditTrail({ entries }: { entries: AuditEntry[] }) {
  return (
    <Section title="Audit trail for this submission" icon={<History className="h-4 w-4" />}>
      <AuditTable entries={entries} />
    </Section>
  );
}
