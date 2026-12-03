/**
 * The candidate-side pieces every DKS Technologies assessment shares: local
 * persistence, draft autosave, the input-integrity guards, the elapsed timer,
 * save status, check results, evidence panels and the receipt. Each assessment
 * page supplies its own content, API client and storage key.
 */
import * as React from 'react';
import { AlertTriangle, Check, CheckCircle2, ChevronDown, CloudOff, Copy, Keyboard, Loader2, Play, Send, ShieldCheck, XCircle } from 'lucide-react';
import { clock, timeOfDay, type Probes, type Receipt } from './api';
import { DkMark, DkWordmark, Modal, Spinner } from './Brand';
import { useMediaQuery } from './hooks';
import { CodeEditor } from './CodeEditor';
import { GuardContext, type SaveState } from './candidateState';

/* ───────────────────────── simple screens ───────────────────────── */

export function LoadingScreen() {
  return (
    <main id="main" className="min-h-[100dvh] grid place-items-center dkt-aurora">
      <div className="flex flex-col items-center gap-4 text-[color:var(--dk-text-2)]">
        <DkMark className="h-12 w-auto" />
        <div className="flex items-center gap-2 text-sm"><Spinner /> Loading your assessment…</div>
      </div>
    </main>
  );
}

export function ErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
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

export function Fact({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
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

/** The "type it" dialog after a refused paste, and the toast after a refused copy. */
export function IntegrityNotices({ blocked, onClose, copyToast }: { blocked: 'paste' | 'drop' | 'bulk' | null; onClose: () => void; copyToast: boolean }) {
  return (
    <>
      <Modal
        open={blocked !== null}
        onOpenChange={(v) => { if (!v) onClose(); }}
        title={blocked === 'bulk' ? 'Code has to be typed' : 'Copy and paste is turned off'}
        description={blocked === 'bulk'
          ? 'Text arrived in the editor without key presses, so it was not added. Please type out your solution.'
          : 'Copy and pasting isn’t allowed for this assessment. Please type out whatever coding solution you have completed in your IDE of choice.'}
      >
        <p className="text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
          Copy and paste within your own code in the editor still works. Your written answers accept paste.
        </p>
        <div className="mt-5 flex justify-end">
          <button className="dkt-btn dkt-btn-primary" onClick={onClose} autoFocus>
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
    </>
  );
}

/** The warning bar for a second tab or an assessment already submitted elsewhere. */
export function ConflictBar({ otherTab, closed, onReload }: { otherTab: boolean; closed: boolean; onReload: () => void }) {
  if (!otherTab && !closed) return null;
  return (
    <div className="flex items-center gap-2 border-b border-[rgba(255,197,107,0.25)] bg-[rgba(255,197,107,0.08)] px-4 py-2 text-[13px] text-[color:var(--dk-warn)]" role="alert">
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      {closed
        ? 'This assessment has already been submitted from another tab or device.'
        : 'This assessment was changed in another tab. Use a single tab so one copy of your work is kept.'}
      <button className="dkt-btn dkt-btn-ghost !min-h-0 !px-2 !py-1 ml-auto !text-[12.5px]" onClick={onReload}>Reload</button>
    </div>
  );
}

/* ───────────────────────── header, timer, save status ───────────────────────── */

export type HeaderTab<K extends string> = { key: K; label: string; short: string; badge: React.ReactNode };

export function WorkspaceHeader<K extends string>({
  label, tabs, view, onView, saveState, savedAt, startedMs, offsetMs, suggestedMinutes, onSubmit, onRetrySave,
}: {
  label: string;
  tabs: HeaderTab<K>[];
  view: K;
  onView: (v: K) => void;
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
    <div role="tablist" aria-label="Assessment sections" className={`flex items-center gap-1 overflow-x-auto dkt-scroll ${compact ? 'px-3 pb-2' : 'py-1'}`}>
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
        {desktop ? <nav className="mx-auto min-w-0" aria-label="Sections">{tablist(false)}</nav> : null}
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

export function ElapsedTimer({ startedMs, offsetMs, suggestedMinutes }: { startedMs: number; offsetMs: number; suggestedMinutes: number }) {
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

export function SaveIndicator({ state, savedAt, onRetry }: { state: SaveState; savedAt: string | null; onRetry: () => void }) {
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

/* ───────────────────────── runs and checks ───────────────────────── */

export type CheckLike = { id: string; title: string; passed: boolean; expected: string; actual: string; notes: string[]; logs: string[]; probes?: Probes | null };

export function RunBadge({ run }: { run?: { passed: number | null; total: number | null } }) {
  if (!run || run.passed === null || run.total === null) return null;
  const all = run.passed === run.total;
  return (
    <span className={`rounded-md px-1.5 py-px font-code text-[11px] ${all ? 'bg-[color:var(--dk-pass-bg)] text-[color:var(--dk-pass)]' : 'bg-white/[0.06] text-[color:var(--dk-text-2)]'}`}>
      {run.passed}/{run.total}
    </span>
  );
}

export function RunButton({ running, closed, onRun, label = 'Run tests' }: { running: boolean; closed: boolean; onRun: () => void; label?: string }) {
  return (
    <button
      className="dkt-btn !min-h-[32px] !px-3 !text-[13px] text-white bg-[#4a5be0] hover:bg-[#5a6af0] shadow-[0_8px_24px_-12px_rgba(74,91,224,0.9)]"
      onClick={onRun}
      disabled={running || closed}
      aria-keyshortcuts="Control+Enter Meta+Enter"
    >
      {running ? <Spinner className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />}
      {running ? 'Running…' : label}
    </button>
  );
}

export function ProgressDots({ checks }: { checks: { id: string; passed: boolean }[] }) {
  return (
    <div className="flex gap-1" aria-hidden="true">
      {checks.map((c) => (
        <span key={c.id} className={`h-2 w-2 rounded-full ${c.passed ? 'bg-[color:var(--dk-pass)]' : 'bg-[color:var(--dk-fail)]'}`} />
      ))}
    </div>
  );
}

export function CheckRow({ check }: { check: CheckLike }) {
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

/* ───────────────────────── evidence ───────────────────────── */

export type EvidenceLike = {
  id: string;
  title: string;
  kind: 'reports' | 'trace' | 'table' | 'code' | 'notes';
  intro?: string;
  rows?: string[][];
  columns?: string[];
  lines?: string[];
  code?: string;
};

export function Evidence({ panel }: { panel: EvidenceLike }) {
  const guards = React.useContext(GuardContext);
  const intro = panel.intro ? <p className="px-4 pt-3 text-[13px] leading-relaxed text-[color:var(--dk-text-3)]">{panel.intro}</p> : null;
  if (panel.kind === 'reports') {
    return (
      <>
        {intro}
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
      </>
    );
  }
  if (panel.kind === 'trace') {
    return (
      <>
        {intro}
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
      </>
    );
  }
  if (panel.kind === 'table') {
    return (
      <>
        {intro}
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
      </>
    );
  }
  if (panel.kind === 'code') {
    return (
      <>
        {intro}
        <div className="h-[300px] bg-[#0c0d13]">
          <CodeEditor value={panel.code ?? ''} readOnly ariaLabel={`${panel.title} (read only)`} guard={guards?.brief} />
        </div>
      </>
    );
  }
  if (panel.intro) {
    return (
      <div className="px-4 py-3">
        <p className="text-[13px] leading-relaxed text-[color:var(--dk-text-3)]">{panel.intro}</p>
        <ul className="mt-2 space-y-1.5">
          {(panel.lines ?? []).map((l, i) => (
            <li key={i} className="flex gap-2.5 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
              <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[color:var(--dk-text-3)]" aria-hidden="true" />{l}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return <div className="px-4 py-3 text-[13.5px] text-[color:var(--dk-text-2)]">{(panel.lines ?? []).join(' ')}</div>;
}

/* ───────────────────────── receipt ───────────────────────── */

export function ReceiptScreen({ receipt, startedAt }: { receipt: Receipt; startedAt?: string }) {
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
