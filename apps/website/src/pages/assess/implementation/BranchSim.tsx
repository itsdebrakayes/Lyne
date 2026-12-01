/**
 * The Harbourside branch simulator for Level 2 B. The candidate builds a list of
 * steps (drop or restore the internet, let time pass, serve customers, restart
 * hs-edge); every change replays the whole list on the server against their
 * branch-edge.js, so the same steps always give the same result.
 */
import * as React from 'react';
import {
  AlertTriangle, Clock, Cloud, CloudOff, HardDrive, Monitor, PhoneCall, RotateCcw, Server, Ticket, Undo2, UserPlus, Wifi, WifiOff, CheckCheck,
} from 'lucide-react';
import { type ApiError } from '../api';
import { Spinner } from '../Brand';
import { implApi, type ImplContent, type SimService, type SimSnapshot, type SimStep } from './api';

const SERVICE_LABEL: Record<SimService, string> = { teller: 'Teller', loans: 'Loans', accounts: 'Accounts' };

/** A step list that walks one outage end to end. A starting point, not an answer: every check needs more than this. */
const OUTAGE_DRILL: SimStep[] = [
  { op: 'internet', up: false }, { op: 'wait', seconds: 20 },
  { op: 'join', service: 'loans' }, { op: 'call', counter: 4 },
  { op: 'restart' }, { op: 'wait', seconds: 5 },
  { op: 'internet', up: true }, { op: 'wait', seconds: 30 },
];

function describe(s: SimStep): string {
  switch (s.op) {
    case 'internet': return s.up ? 'Restore internet' : 'Drop internet';
    case 'wait': return `Wait ${s.seconds} s`;
    case 'join': return `Join ${SERVICE_LABEL[s.service]}`;
    case 'call': return `Call next · counter ${s.counter}`;
    case 'complete': return `Complete · counter ${s.counter}`;
    case 'restart': return 'Restart hs-edge';
  }
}

const seconds = (steps: SimStep[]) => steps.reduce((a, s) => a + (s.op === 'wait' ? s.seconds : 0), 0);

export function BranchSim({
  content, code, steps, onSteps, token, closed, onClosed,
}: {
  content: ImplContent;
  code: string;
  steps: SimStep[];
  onSteps: (s: SimStep[]) => void;
  token: string;
  closed: boolean;
  onClosed: () => void;
}) {
  const [snap, setSnap] = React.useState<SimSnapshot | null>(null);
  const [ranWith, setRanWith] = React.useState<{ code: string; steps: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [counter, setCounter] = React.useState(4);
  const seq = React.useRef(0);
  const max = content.simulator.maxSteps;

  const replay = React.useCallback(async (list: SimStep[], src: string) => {
    const mine = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const r = await implApi<SimSnapshot>('POST', '/simulate', { body: { files: { 'branch-edge.js': src }, steps: list }, token });
      if (mine !== seq.current) return;
      setSnap(r);
      setRanWith({ code: src, steps: JSON.stringify(list) });
    } catch (e) {
      if (mine !== seq.current) return;
      const err = e as ApiError;
      if (err.status === 409) onClosed();
      setError(err.message);
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  }, [token, onClosed]);

  const first = React.useRef(true);
  React.useEffect(() => {
    if (!first.current) return;
    first.current = false;
    if (!closed) void replay(steps, code);
  }, [closed, replay, steps, code]);

  const set = (next: SimStep[]) => {
    onSteps(next);
    void replay(next, code);
  };
  const add = (s: SimStep) => {
    if (steps.length >= max) return setError(`The simulator replays at most ${max} steps. Reset or undo to continue.`);
    if (s.op === 'wait' && seconds(steps) + s.seconds > 3600) return setError('The simulator covers at most one hour. Reset to start a new run.');
    set([...steps, s]);
  };

  const internetUp = [...steps].reverse().find((s): s is Extract<SimStep, { op: 'internet' }> => s.op === 'internet')?.up ?? true;
  const codeChanged = !!ranWith && ranWith.code !== code;
  const disabled = closed || busy;

  return (
    <section className="flex h-full min-h-0 flex-col bg-[#0b0c11]" aria-label="Harbourside branch simulator">
      <div className="shrink-0 space-y-2 border-b border-white/[0.07] px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Group label="Internet">
            {internetUp ? (
              <SimButton onClick={() => add({ op: 'internet', up: false })} disabled={disabled} tone="warn"><WifiOff className="h-3.5 w-3.5" aria-hidden="true" />Drop internet</SimButton>
            ) : (
              <SimButton onClick={() => add({ op: 'internet', up: true })} disabled={disabled} tone="pass"><Wifi className="h-3.5 w-3.5" aria-hidden="true" />Restore internet</SimButton>
            )}
          </Group>
          <Group label="Time">
            {[5, 30, 60].map((n) => (
              <SimButton key={n} onClick={() => add({ op: 'wait', seconds: n })} disabled={disabled}><Clock className="h-3.5 w-3.5" aria-hidden="true" />{n} s</SimButton>
            ))}
          </Group>
          <Group label="Kiosk">
            {content.simulator.services.map((sv) => (
              <SimButton key={sv} onClick={() => add({ op: 'join', service: sv })} disabled={disabled}><UserPlus className="h-3.5 w-3.5" aria-hidden="true" />{SERVICE_LABEL[sv]}</SimButton>
            ))}
          </Group>
          <Group label="Counter">
            <label className="sr-only" htmlFor="sim-counter">Counter</label>
            <select
              id="sim-counter"
              className="h-8 rounded-lg border border-white/10 bg-white/[0.04] px-2 font-code text-[12.5px] text-white"
              value={counter}
              onChange={(e) => setCounter(Number(e.target.value))}
            >
              {content.simulator.counters.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <SimButton onClick={() => add({ op: 'call', counter })} disabled={disabled}><PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />Call next</SimButton>
            <SimButton onClick={() => add({ op: 'complete', counter })} disabled={disabled}><CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />Complete</SimButton>
          </Group>
          <Group label="hs-edge">
            <SimButton onClick={() => add({ op: 'restart' })} disabled={disabled}><RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Restart</SimButton>
          </Group>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <button className="dkt-btn dkt-btn-ghost !min-h-[28px] !px-2 !text-[12px]" onClick={() => set(steps.slice(0, -1))} disabled={disabled || !steps.length}><Undo2 className="h-3.5 w-3.5" aria-hidden="true" />Undo</button>
          <button className="dkt-btn dkt-btn-ghost !min-h-[28px] !px-2 !text-[12px]" onClick={() => set([])} disabled={disabled || !steps.length}>Reset</button>
          <button className="dkt-btn dkt-btn-ghost !min-h-[28px] !px-2 !text-[12px]" onClick={() => set(OUTAGE_DRILL)} disabled={disabled} title="Replace the steps with a short outage: drop, wait, serve a Loans customer, restart hs-edge, restore">Outage drill</button>
          {codeChanged ? (
            <button className="dkt-btn !min-h-[28px] !px-2.5 !text-[12px] text-white bg-[#4a5be0] hover:bg-[#5a6af0]" onClick={() => void replay(steps, code)} disabled={disabled}>
              Replay with my current code
            </button>
          ) : null}
          <span className="ml-auto text-[color:var(--dk-text-3)]">
            {busy ? <Spinner className="inline h-3.5 w-3.5" /> : null} {steps.length}/{max} steps · {seconds(steps)} s simulated
          </span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto dkt-scroll p-3">
        {error ? (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-[rgba(255,107,125,0.3)] bg-[color:var(--dk-fail-bg)] p-3 text-[13px] text-[#ffc2ca]" role="alert">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" /> {error}
          </div>
        ) : null}
        {codeChanged ? (
          <p className="mb-2 px-1 text-[12px] text-[color:var(--dk-warn)]">You have edited branch-edge.js since this replay. Replay to see your current code.</p>
        ) : null}
        {!snap ? (
          <div className="p-3 text-[13.5px] leading-relaxed text-[color:var(--dk-text-2)]">
            Use the controls above. Every step replays from 10:00 with the internet up, against the branch-edge.js in the editor. Start with <span className="text-white">Drop internet</span> and a few <span className="text-white">Wait</span> steps to watch the cutover.
          </div>
        ) : (
          <SnapshotView snap={snap} steps={steps} />
        )}
      </div>
    </section>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1 rounded-xl border border-white/[0.07] bg-white/[0.02] py-1 pl-2 pr-1" role="group" aria-label={label}>
      <span className="mr-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-[color:var(--dk-text-3)]">{label}</span>
      {children}
    </div>
  );
}

function SimButton({ children, onClick, disabled, tone }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; tone?: 'warn' | 'pass' }) {
  const toneCls = tone === 'warn' ? 'text-[color:var(--dk-warn)] border-[rgba(255,197,107,0.35)]' : tone === 'pass' ? 'text-[color:var(--dk-pass)] border-[rgba(61,220,151,0.35)]' : 'text-white border-white/10';
  return (
    <button type="button" className={`inline-flex h-8 items-center gap-1.5 rounded-lg border bg-white/[0.04] px-2.5 text-[12.5px] hover:bg-white/[0.08] disabled:opacity-50 ${toneCls}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

const KIND_COLOUR: Record<SimSnapshot['timeline'][number]['kind'], string> = {
  platform: 'text-[#9fb2ff]',
  device: 'text-[#c9b5ff]',
  code: 'text-[#e2e4ee]',
  error: 'text-[#ff8a9a]',
  cloud: 'text-[#7fd8ff]',
  text: 'text-[#ffc56b]',
};

function SnapshotView({ snap, steps }: { snap: SimSnapshot; steps: SimStep[] }) {
  const logRef = React.useRef<HTMLOListElement>(null);
  React.useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [snap]);
  const onEdge = snap.mode === 'local';
  return (
    <div className="space-y-3">
      {snap.compileError ? (
        <div className="flex items-start gap-2 rounded-xl border border-[rgba(255,107,125,0.3)] bg-[color:var(--dk-fail-bg)] p-3 font-code text-[12.5px] text-[#ffc2ca]" role="alert">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" /> {snap.compileError}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Branch clock" value={<span className="font-code">{snap.clock}</span>} icon={<Clock className="h-4 w-4" />} />
        <Tile
          label="Internet"
          value={snap.internet ? 'Up' : 'Down'}
          tone={snap.internet ? 'pass' : 'warn'}
          icon={snap.internet ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}
          sub={`${snap.okStreak} good · ${snap.failStreak} failed in a row`}
        />
        <Tile label="Branch runs on" value={onEdge ? 'hs-edge (local)' : 'LYNE cloud'} tone={onEdge ? 'warn' : 'neutral'} icon={onEdge ? <Server className="h-4 w-4" /> : <Cloud className="h-4 w-4" />} />
        <Tile
          label="Outbox · in cloud"
          value={<span className="font-code">{snap.outbox.length} · {snap.cloud.records.length}</span>}
          tone={snap.cloud.duplicates.length ? 'fail' : 'neutral'}
          icon={<HardDrive className="h-4 w-4" />}
          sub={snap.cloud.duplicates.length ? `${snap.cloud.duplicates.length} saved twice` : `${snap.edgeStore.diskKeys} keys on hs-edge disk`}
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="HS-LOBBY-1" icon={<Monitor className="h-4 w-4" />} right={<DisplayStatus d={snap.display} />}>
          {snap.display.lines.length ? (
            <ul className="space-y-1 font-code text-[12.5px] text-white">{snap.display.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          ) : <p className="text-[12.5px] text-[color:var(--dk-text-3)]">Nothing on screen.</p>}
        </Panel>
        <Panel title={`Queue on ${snap.queue.server}`} icon={<Ticket className="h-4 w-4" />}>
          <dl className="grid grid-cols-3 gap-2 text-[12.5px]">
            <QueueCol k="Waiting" v={snap.queue.waiting} />
            <QueueCol k="Called" v={snap.queue.called} />
            <QueueCol k="Done" v={snap.queue.done} />
          </dl>
        </Panel>
        <Panel title="Devices" icon={<Server className="h-4 w-4" />}>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px] sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
            {snap.devices.map((d) => (
              <li key={d.id} className="flex items-center gap-1.5" title={d.endpoint ?? 'no address'}>
                <span className={`h-2 w-2 shrink-0 rounded-full ${d.working ? 'bg-[color:var(--dk-pass)]' : 'bg-[color:var(--dk-fail)]'}`} aria-hidden="true" />
                <span className="font-code text-white">{d.id}</span>
                <span className="text-[color:var(--dk-text-3)]">{d.server}{d.working ? '' : ', not working'}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Texts and cloud-only features" icon={<CloudOff className="h-4 w-4" />}>
          <dl className="grid grid-cols-3 gap-2 text-[12px]">
            <QueueCol k="Sent" v={snap.texts.sent} />
            <QueueCol k="Held" v={snap.texts.held} />
            <QueueCol k="Paused" v={snap.texts.paused} />
          </dl>
        </Panel>
      </div>

      <Panel title="Timeline" icon={<Clock className="h-4 w-4" />} right={<span className="text-[11.5px] text-[color:var(--dk-text-3)]">{snap.stepsRun} of {steps.length} steps run</span>}>
        <ol ref={logRef} className="max-h-[260px] overflow-y-auto dkt-scroll space-y-0.5 font-code text-[12px] leading-relaxed">
          {snap.timeline.map((t, i) => (
            <li key={i} className="flex gap-3">
              <span className="w-16 shrink-0 text-[color:var(--dk-text-3)]">{t.at}</span>
              <span className={`w-16 shrink-0 ${KIND_COLOUR[t.kind]}`}>{t.kind}</span>
              <span className="min-w-0 text-[color:var(--dk-text-2)]">{t.text}</span>
            </li>
          ))}
        </ol>
      </Panel>

      {steps.length ? (
        <details className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2">
          <summary className="cursor-pointer text-[12.5px] text-[color:var(--dk-text-2)]">Steps replayed ({steps.length})</summary>
          <ol className="mt-2 flex flex-wrap gap-1.5">
            {steps.map((s, i) => (
              <li key={i} className="rounded-md bg-white/[0.05] px-2 py-0.5 font-code text-[11.5px] text-[color:var(--dk-text-2)]">{i + 1}. {describe(s)}</li>
            ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}

function Tile({ label, value, sub, icon, tone = 'neutral' }: { label: string; value: React.ReactNode; sub?: string; icon: React.ReactNode; tone?: 'neutral' | 'pass' | 'warn' | 'fail' }) {
  const colour = tone === 'pass' ? 'text-[color:var(--dk-pass)]' : tone === 'warn' ? 'text-[color:var(--dk-warn)]' : tone === 'fail' ? 'text-[color:var(--dk-fail)]' : 'text-white';
  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[color:var(--dk-text-3)]"><span aria-hidden="true">{icon}</span>{label}</div>
      <div className={`mt-1 text-[14px] font-semibold ${colour}`}>{value}</div>
      {sub ? <div className="mt-0.5 text-[11.5px] text-[color:var(--dk-text-3)]">{sub}</div> : null}
    </div>
  );
}

function Panel({ title, icon, right, children }: { title: string; icon: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3" aria-label={title}>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-[#c9b5ff]" aria-hidden="true">{icon}</span>
        <h3 className="text-[12.5px] font-semibold text-white">{title}</h3>
        <div className="ml-auto">{right}</div>
      </div>
      {children}
    </section>
  );
}

function DisplayStatus({ d }: { d: SimSnapshot['display'] }) {
  const cls = d.status === 'live' ? 'text-[color:var(--dk-pass)]' : d.status === 'reconnecting' ? 'text-[color:var(--dk-warn)]' : 'text-[color:var(--dk-fail)]';
  return <span className={`text-[11.5px] font-semibold ${cls}`}>{d.status}{d.source ? ` · from ${d.source}` : ''}</span>;
}

function QueueCol({ k, v }: { k: string; v: string[] }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-wider text-[color:var(--dk-text-3)]">{k} ({v.length})</dt>
      <dd className="mt-1 break-words font-code text-[12px] text-white">{v.length ? v.join(' ') : <span className="text-[color:var(--dk-text-3)]">none</span>}</dd>
    </div>
  );
}
