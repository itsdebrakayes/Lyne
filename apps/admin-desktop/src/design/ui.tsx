/**
 * QX UI — the admin design system's components.
 *
 * Drawn from the reference dashboards but shaped around what a queue operator
 * actually needs to decide: where the line is building, who is idle, which
 * branch is drowning, and what to do in the next hour.
 *
 * The area chart is a faithful port of the existing one (smoothing, glow and
 * hover-any-point reading are unchanged) onto the new tokens, plus an optional
 * prior-period series.
 */
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import type { CSSProperties, ElementType, ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronDown, Minus, Presentation, RefreshCw, Search } from 'lucide-react';
import { usePresentationMode } from '@/lib/presentation';
import { spot, type TourSpot } from '@/components/tourSpots';
import { useNow, useTimeout } from '../lib/timing';
import './qx.css';

/* ─────────────────────── helpers ─────────────────────── */
let _id = 0;
const nextId = (p: string) => `${p}${++_id}`;

export const initials = (name?: string) => {
  /* Letters only: "Teller (Presenter)" is TP, never "T(". */
  const p = (name || '').split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, '')).filter(Boolean);
  return ((p[0]?.[0] || '') + (p[1]?.[0] || '')).toUpperCase() || 'Q';
};
export const hueFor = (name?: string) => {
  let h = 0;
  for (const c of name || 'Q') h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
};
export const avatarStyle = (name?: string) => ({ '--h': hueFor(name) } as CSSProperties);

export function greetingFor(name?: string) {
  const h = new Date().getHours();
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const first = (name || '').trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

/** Catmull–Rom → cubic bézier, so the line curves like the original chart. */
function smooth(pts: number[][]) {
  if (pts.length < 2) return `M${(pts[0]?.[0] ?? 0).toFixed(1)} ${(pts[0]?.[1] ?? 0).toFixed(1)}`;
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)},${c2x.toFixed(1)} ${c2y.toFixed(1)},${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

export type Tone = 'primary' | 'good' | 'bad' | 'warn' | 'violet';

/* ─────────────────────── chip ─────────────────────── */
/**
 * `dir` sets the COLOUR (is this good or bad news) and, by default, the arrow.
 * Those two only agree when up is good. For a falling wait time — good news,
 * downward movement — pass `arrow` explicitly so the chip doesn't render an up
 * arrow beside a minus sign. `arrow="none"` is for chips carrying their own icon.
 */
export function Chip({ dir = 'flat', arrow, children }: {
  dir?: 'good' | 'bad' | 'warn' | 'flat'; arrow?: 'up' | 'down' | 'none'; children: ReactNode;
}) {
  const fallback = dir === 'good' ? 'up' : dir === 'bad' ? 'down' : 'flat';
  const which = arrow || fallback;
  const Icon = which === 'up' ? ArrowUpRight : which === 'down' ? ArrowDownRight : Minus;
  const show = which !== 'none' && !(dir === 'flat' && !arrow);
  return <span className={`qx-chip ${dir}`}>{show ? <Icon /> : null}{children}</span>;
}

/* ─────────────────────── shell ─────────────────────── */
export type QxNav = { key: string; label: string; icon: ElementType; badge?: number; group?: string };

export function Shell({
  brand, brandSub, nav, active, onNav, railCard, account,
  search, context, notifications, notify, theme, onTheme,
  head, loading, failed, onRetry, children,
}: {
  brand: string; brandSub?: string;
  nav: QxNav[]; active: string; onNav: (k: string) => void;
  railCard?: ReactNode;
  account: { name: string; role: string; email?: string; onSignOut?: () => void };
  search?: { value: string; onChange: (v: string) => void; placeholder?: string };
  context?: ReactNode;
  /** Unread count on the bell. Kept for callers that only know the number. */
  notifications?: number;
  /** The panel behind the bell. Without this the bell is a badge that does nothing. */
  notify?: QxNotify;
  theme?: 'light' | 'dark'; onTheme?: () => void;
  head?: ReactNode;
  /** First load: nothing to show yet. The body is a skeleton of the page instead of blank cards. */
  loading?: boolean;
  /** Nothing could be loaded at all: say so, with a way to try again. */
  failed?: boolean;
  onRetry?: () => void;
  children: ReactNode;
}) {
  const [presenting, togglePresenting] = usePresentationMode();
  /* A tab change renders the next screen in the background: the highlight
     moves at once and the current screen stays up until the next is ready,
     instead of the window going blank (it read as a crash on a shared screen). */
  const [, startNav] = useTransition();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  useEffect(() => { setPendingKey(null); }, [active]);
  const go = (k: string) => { setPendingKey(k); startNav(() => onNav(k)); };
  const shown = pendingKey ?? active;
  const groups = useMemo(() => {
    const out: Array<{ label?: string; items: QxNav[] }> = [];
    for (const item of nav) {
      const last = out[out.length - 1];
      if (last && last.label === item.group) last.items.push(item);
      else out.push({ label: item.group, items: [item] });
    }
    return out;
  }, [nav]);

  return (
    <div className="qx qx-shell" data-theme={theme || 'light'}>
      <aside className="qx-rail">
        <div className="qx-brand">
          {/* The brand symbol, where this was the letter L in a gradient tile —
              a placeholder from before the brand kit existed. The SVG is served
              from /public so it scales on a HiDPI rail without a sprite sheet. */}
          <img src="/lyne-symbol-white.svg" alt="" aria-hidden="true" className="qx-mark" />
          <div><b className="lyne-mark">{brand}</b>{brandSub ? <small>{brandSub}</small> : null}</div>
        </div>
        <div {...spot('nav')}>
          {groups.map((g, gi) => (
            <div key={g.label || gi}>
              {g.label ? <div className="qx-navlabel">{g.label}</div> : null}
              <nav className="qx-nav">
                {g.items.map((it) => {
                  const Icon = it.icon;
                  return (
                    <button key={it.key} type="button" className={shown === it.key ? 'on' : ''} {...spot(`tab-${it.key}`)}
                      aria-current={shown === it.key ? 'page' : undefined} onClick={() => go(it.key)}>
                      <Icon /><span>{it.label}</span>
                      {it.badge ? <span className="badge">{it.badge}</span> : null}
                    </button>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>
        <div className="qx-railspacer" />
        {railCard}
        {/* Both account controls sign out. This one used to be an inert div,
            and the one in the top bar called an onSignOut nobody passed — so
            neither of the two places a person would obviously click to leave
            actually did anything. */}
        <button type="button" className="qx-railfoot" onClick={account.onSignOut}
          aria-label={account.onSignOut ? `Sign out of ${account.name}'s account` : undefined}
          disabled={!account.onSignOut}>
          <span className="qx-av" style={avatarStyle(account.name)}>{initials(account.name)}</span>
          <div style={{ minWidth: 0, textAlign: 'left' }}>
            <b>{account.name}</b><small>{account.role}</small>
          </div>
          {account.onSignOut ? <SignOutIcon /> : null}
        </button>
      </aside>

      <div className="qx-main">
        <header className="qx-top">
          <div className="qx-search">
            <Search />
            <input
              value={search?.value ?? ''}
              onChange={(e) => search?.onChange(e.target.value)}
              placeholder={search?.placeholder || 'Search'}
              aria-label="Search"
              disabled={!search}
            />
            <kbd>⌘K</kbd>
          </div>
          {context ? <div className="qx-topctx">{context}</div> : null}
          <div className="qx-topright">
            {/* Larger text for screen sharing (Ctrl/Cmd + Shift + P). */}
            <button type="button" className={`qx-icon${presenting ? ' on' : ''}`} onClick={togglePresenting}
              aria-pressed={presenting}
              aria-label={presenting ? 'Presentation mode is on: turn off' : 'Presentation mode: larger text for screen sharing'}
              title={presenting ? 'Presentation mode on (Ctrl/Cmd + Shift + P to turn off)' : 'Presentation mode: larger text for screen sharing (Ctrl/Cmd + Shift + P)'}>
              <Presentation />
            </button>
            {onTheme ? (
              <button type="button" className="qx-icon" aria-label="Toggle theme" onClick={onTheme}>
                {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
              </button>
            ) : null}
            <NotifyBell count={notifications ?? notify?.items.filter((n) => !n.read).length ?? 0} notify={notify} />
            <button type="button" className="qx-acct" {...spot('account')} onClick={account.onSignOut}
              aria-label={account.onSignOut ? `Sign out of ${account.name}'s account` : `Signed in as ${account.name}`}
              disabled={!account.onSignOut}>
              <span className="qx-av" style={avatarStyle(account.name)}>{initials(account.name)}</span>
              <span className="m"><b>{account.name}</b><small>{account.role}</small></span>
              {account.onSignOut ? <SignOutIcon /> : <ChevronDown />}
            </button>
          </div>
        </header>
        {head}
        <div className="qx-body">
          {failed ? <LoadFailed onRetry={onRetry} />
            : loading ? <BodySkeleton />
            : <div className="qx-fadein">{children}</div>}
        </div>
      </div>
    </div>
  );
}


/* ══════════════════════ notifications ══════════════════════
   The bell used to be a badge with no click handler on every dashboard. This
   is the panel behind it: newest first, unread called out, click a row to read
   it (and follow it somewhere if it points anywhere), Escape and click-away to
   dismiss. It is deliberately a popover rather than a route — checking who
   needs you should not lose the screen you were working on.
   ══════════════════════════════════════════════════════════ */

export type QxNotifyItem = {
  id: string;
  title: string;
  body?: string;
  /** Pre-formatted, e.g. "12 min ago" — the panel does not do date maths. */
  when?: string;
  read?: boolean;
  kind?: 'info' | 'warn' | 'urgent';
  /** Where this notification wants to take you, if anywhere. */
  onOpen?: () => void;
};

export type QxNotify = {
  items: QxNotifyItem[];
  loading?: boolean;
  onRead?: (id: string) => void;
  onReadAll?: () => void;
  /** What lands here, in this organisation's words, said when nothing has. */
  emptyHint?: string;
};

function NotifyBell({ count, notify }: { count: number; notify?: QxNotify }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const items = notify?.items ?? [];
  const unread = items.filter((n) => !n.read).length || count;

  return (
    <div className="qx-notify" ref={wrap}>
      <button type="button" className="qx-icon" aria-haspopup="dialog" aria-expanded={open}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        onClick={() => setOpen((v) => !v)}>
        <BellIcon />
        {unread ? <span className="dot">{unread > 9 ? '9+' : unread}</span> : null}
      </button>

      {open ? (
        <div className="qx-notifypanel" role="dialog" aria-label="Notifications">
          <header>
            <b>Notifications</b>
            {unread && notify?.onReadAll ? (
              <button type="button" className="qx-btn ghost" onClick={() => notify.onReadAll?.()}>Mark All Read</button>
            ) : null}
          </header>

          <div className="qx-notifylist">
            {notify?.loading ? (
              <p className="qx-notifyempty">Loading…</p>
            ) : items.length === 0 ? (
              /* Not a bare "nothing here" — say what this space is for, so an
                 empty bell reads as calm rather than broken. */
              <div className="qx-notifyempty">
                <b>You are all caught up</b>
                <span>{notify?.emptyHint ?? 'Alerts about lines going over target, counters stalling, and requests from your team land here.'}</span>
              </div>
            ) : items.map((n) => (
              <button key={n.id} type="button"
                className={`qx-notifyrow${n.read ? '' : ' unread'}${n.kind ? ` ${n.kind}` : ''}`}
                onClick={() => { notify?.onRead?.(n.id); n.onOpen?.(); if (n.onOpen) setOpen(false); }}>
                <i aria-hidden="true" />
                <span className="tx">
                  <b>{n.title}</b>
                  {n.body ? <small>{n.body}</small> : null}
                </span>
                {n.when ? <em>{n.when}</em> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Freshness — what the header used to assert, now measured.
 *
 * The pill was the literal string "Live" on every dashboard. It said Live
 * while a refetch was failing, Live on a laptop that had been asleep since
 * lunch, and Live over an analytics panel whose last successful load was two
 * hours ago. A liveness indicator that cannot go un-live is decoration, and
 * worse than none: it is read as confirmation.
 *
 * Four states, and the reader is told which:
 *
 *   Updating…      a fetch is in flight
 *   Live           everything on screen is under a minute old
 *   Updated 14:32  older than that, so the actual time is named
 *   Not updating   the last attempt failed — the numbers may be anything
 *
 * The age comes from the OLDEST panel on screen (see useDashboardData), so it
 * is a promise about the whole page rather than the fastest thing on it.
 */
export function Freshness({ at, fetching, failed }: { at: number; fetching?: boolean; failed?: boolean }) {
  /* Ticks so the label ages on its own. Without it "Updated 14:32" is written
     once and then sits there while the clock moves, which is the same lie in a
     more specific font. */
  useNow(20_000);

  if (failed) {
    return (
      <span className="qx-live stale" title="The last refresh did not complete. What you are looking at may be out of date.">
        <i />Not updating
      </span>
    );
  }
  if (fetching || !at) {
    return <span className="qx-live" title="Fetching the latest figures."><i />Updating…</span>;
  }

  const ageSeconds = Math.round((Date.now() - at) / 1000);
  if (ageSeconds < 60) {
    return <span className="qx-live" title="Everything on this screen loaded within the last minute."><i />Live</span>;
  }

  const clock = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ageLabel = ageSeconds < 3600
    ? `${Math.round(ageSeconds / 60)} min ago`
    : `${Math.round(ageSeconds / 3600)} hr ago`;
  return (
    <span className={`qx-live${ageSeconds > 900 ? ' stale' : ''}`} title={`Last successful refresh: ${ageLabel}`}>
      <i />Updated {clock}
    </span>
  );
}

export function Head({ title, sub, live, right }: { title: ReactNode; sub?: string; live?: ReactNode; right?: ReactNode }) {
  return (
    <section className="qx-head">
      <div className="qx-headL">
        <div className="qx-headtop">
          <h1>{title}</h1>
          {/* A string is a plain label and gets the pill wrapper; anything else
              renders as given. Wrapping unconditionally nested <Freshness />
              inside a second .qx-live, which drew two dots and left the outer
              span without the `stale` class — so the failure state was styled
              green while reading "Not updating". DesignPreview still passes
              strings, so both forms have to work. */}
          {typeof live === 'string'
            ? <span className="qx-live"><i />{live}</span>
            : live ?? null}
        </div>
        {sub ? <p>{sub}</p> : null}
      </div>
      {right ? <div className="qx-headR">{right}</div> : null}
    </section>
  );
}

export function Pills({ options, value, onChange, label = 'Period', tour }: {
  options: Array<[string, string]>; value: string; onChange: (v: string) => void; label?: string; tour?: TourSpot;
}) {
  return (
    <div className="qx-pills" role="group" aria-label={label} {...(tour ? spot(tour) : {})}>
      {options.map(([k, l]) => (
        <button key={k} type="button" className={value === k ? 'on' : ''} aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>
      ))}
    </div>
  );
}

export function Select({ value, onChange, options, label }: {
  value: string; onChange: (v: string) => void; options: Array<[string, string]>; label: string;
}) {
  return (
    <span className="qx-select">
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <ChevronDown />
    </span>
  );
}

/* ─────────────────────── card ─────────────────────── */
export function Card({ title, cap, tools, span, className = '', tour, children }: {
  title?: ReactNode; cap?: string; tools?: ReactNode; span?: number; className?: string; tour?: TourSpot; children: ReactNode;
}) {
  return (
    <div className={`qx-card${span ? ` s${span}` : ''} ${className}`} {...(tour ? spot(tour) : {})}>
      {(title || tools) ? (
        <div className="qx-chead">
          <div style={{ minWidth: 0 }}>
            {title ? <h3>{title}</h3> : null}
            {cap ? <div className="cap">{cap}</div> : null}
          </div>
          {tools ? <div className="qx-tools">{tools}</div> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}

/* ─────────────────────── stat tile ─────────────────────── */
export function Stat({ icon: Icon, tone = 'primary', label, value, unit, chip, foot, spark, span }: {
  icon: ElementType; tone?: Tone; label: string; value: ReactNode; unit?: string;
  chip?: { dir: 'good' | 'bad' | 'warn' | 'flat'; text: string };
  /** A plain sentence, not a stat — this is where the number earns its meaning. */
  foot?: ReactNode;
  spark?: { values: number[]; tone?: Tone };
  span?: number;
}) {
  return (
    <div className={`qx-stat${span ? ` s${span}` : ''}`}>
      <div className="top">
        <span className={`ic t-${tone}`}><Icon /></span>
        <span className="lbl">{label}</span>
        {chip ? <span style={{ marginLeft: 'auto' }}><Chip dir={chip.dir}>{chip.text}</Chip></span> : null}
      </div>
      <div className="val">{value}{unit ? <u> {unit}</u> : null}</div>
      {foot ? <div className="foot">{foot}</div> : null}
      {spark ? <div className="spark"><Spark values={spark.values} tone={spark.tone || tone} /></div> : null}
    </div>
  );
}

const toneVar = (t?: Tone) => `var(--c-${t === 'primary' || !t ? 'primary' : t})`;

export function Spark({ values, tone = 'primary' }: { values: number[]; tone?: Tone }) {
  const w = 240, h = 46, pad = 3;
  const n = Math.max(values.length, 1);
  const lo = Math.min(...values), hi = Math.max(...values), sp = (hi - lo) || 1;
  const xs = (i: number) => (w * (n < 2 ? 0.5 : i / (n - 1)));
  const ys = (v: number) => pad + (h - pad * 2) * (1 - (v - lo) / sp);
  const line = smooth(values.map((v, i) => [xs(i), ys(v)]));
  const id = useMemo(() => nextId('qxs'), []);
  const col = toneVar(tone);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" style={{ display: 'block' }} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={col} stopOpacity="0.26" />
          <stop offset="100%" stopColor={col} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${w} ${h} L0 ${h} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={col} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/* ─────────────────────── area chart ─────────────────────── */
/**
 * Two periods, two colours, each named. Period A is the current stretch, period
 * B is the SAME LENGTH immediately before it (last 7 days vs the 7 before, and
 * so on), so the two lines are genuinely comparable and each is readable on its
 * own via the legend. Either can be switched off independently.
 */
export function Chart({
  values, labels, compare, compareLabel = 'Last Period', label = 'This Period',
  unit, target, targetLabel, h = 250, showA = true, showB = true,
}: {
  values: number[]; labels?: string[];
  compare?: number[] | null; compareLabel?: string; label?: string;
  unit?: string; target?: number; targetLabel?: string; h?: number;
  showA?: boolean; showB?: boolean;
}) {
  // The SVG is drawn at its REAL pixel size (measured), not a fixed viewBox
  // stretched to fit. Stretching is what distorts axis text and dots, so the
  // chart measures itself and draws 1:1 instead.
  const wrap = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 720, h });
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setBox({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const w = box.w, H = box.h;
  const padT = 16, padR = 14, padB = 30, padL = 48; // padL leaves room for value labels
  const n = values.length || 1;
  const ref = useRef<SVGSVGElement | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const ids = useMemo(() => ({ a: nextId('qxa'), b: nextId('qxb'), g: nextId('qxg') }), []);
  const cmp = compare && compare.length > 1 ? compare : null;

  let lo = Math.min(...values, ...(cmp && showB ? cmp : [])), hi = Math.max(...values, ...(cmp && showB ? cmp : []));
  if (target != null) { lo = Math.min(lo, target); hi = Math.max(hi, target); }
  // Everything this product charts — people, minutes, visits — has a real floor
  // at zero. Remember whether the data does, BEFORE the headroom padding below
  // pushes the axis past it.
  const nonNegative = lo >= 0;
  const sp = (hi - lo) || 1; lo -= sp * 0.16; hi += sp * 0.14;
  // The 16% breathing room under the lowest point is what put "-525" on an axis
  // counting customers served. Padding is a layout nicety; it must not invent a
  // quantity that cannot exist.
  if (nonNegative && lo < 0) lo = 0;
  const xs = (i: number) => padL + (w - padL - padR) * (n < 2 ? 0.5 : i / (n - 1));
  const ys = (v: number) => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
  const line = smooth(values.map((v, i) => [xs(i), ys(v)]));
  const area = `${line} L${xs(n - 1).toFixed(1)} ${H - padB} L${xs(0).toFixed(1)} ${H - padB} Z`;
  const cmpLine = cmp ? smooth(cmp.map((v, i) => [xs(i), ys(v)])) : null;

  // Gridlines carry their own value label, so the chart can be read off the axis
  // instead of only by hovering.
  const TICKS = 4;
  const ticks = Array.from({ length: TICKS + 1 }, (_, g) => lo + ((hi - lo) * g) / TICKS);
  const fmt = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)));

  const onMove = (e: { clientX: number }) => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect(); if (!r.width) return;
    const vx = ((e.clientX - r.left) / r.width) * w;
    const step = n < 2 ? 1 : (w - padL - padR) / (n - 1);
    setHover(Math.max(0, Math.min(n - 1, Math.round((vx - padL) / step))));
  };

  let tip: ReactNode = null;
  if (hover != null) {
    const rows: Array<{ t: string; c: string; wt: number }> = [];
    rows.push({ t: labels?.[hover] ?? `#${hover + 1}`, c: 'var(--c-dim)', wt: 700 });
    if (showA && values[hover] != null) rows.push({ t: `${label} · ${Math.round(values[hover]).toLocaleString()}${unit ? ` ${unit}` : ''}`, c: 'var(--c-primary)', wt: 800 });
    if (showB && cmp?.[hover] != null) rows.push({ t: `${compareLabel} · ${Math.round(cmp[hover]).toLocaleString()}${unit ? ` ${unit}` : ''}`, c: 'var(--c-second)', wt: 800 });
    const anchor = showA && values[hover] != null ? values[hover] : (showB ? cmp?.[hover] : undefined);
    if (anchor != null && rows.length > 1) {
      const mx = xs(hover), my = ys(anchor);
      const tw = Math.max(...rows.map((r) => r.t.length)) * 6.1 + 22;
      const th = 12 + rows.length * 15;
      const bx = Math.min(Math.max(mx - tw / 2, padL), w - padR - tw);
      const by = my - (th + 12) < 2 ? my + 14 : my - (th + 12);
      tip = (
        <g style={{ pointerEvents: 'none' }}>
          <line x1={mx.toFixed(1)} y1={padT} x2={mx.toFixed(1)} y2={H - padB} stroke="var(--c-faint)" strokeWidth="1" strokeDasharray="2 3" opacity=".5" />
          {showA && values[hover] != null ? <circle cx={mx.toFixed(1)} cy={ys(values[hover]).toFixed(1)} r="4.5" fill="var(--c-primary)" stroke="var(--c-surface)" strokeWidth="2" /> : null}
          {showB && cmp?.[hover] != null ? <circle cx={mx.toFixed(1)} cy={ys(cmp[hover]).toFixed(1)} r="4.5" fill="var(--c-second)" stroke="var(--c-surface)" strokeWidth="2" /> : null}
          <rect x={bx.toFixed(1)} y={by} width={tw.toFixed(1)} height={th} rx="10" fill="var(--c-surface)" stroke="var(--c-line-2)" />
          {rows.map((r, i) => (
            <text key={i} x={(bx + 11).toFixed(1)} y={by + 17 + i * 15} fill={r.c} fontSize={i === 0 ? 10.5 : 11.5} fontWeight={r.wt}>{r.t}</text>
          ))}
        </g>
      );
    }
  }

  // Thin the x labels so they never collide, whatever the width.
  const every = Math.max(1, Math.ceil(n / Math.max(4, Math.floor((w - padL - padR) / 64))));

  return (
    <div ref={wrap} className="qx-chartbox" style={{ minHeight: h }}>
      <svg ref={ref} width={w} height={H} viewBox={`0 0 ${w} ${H}`}
        onPointerMove={onMove} onPointerLeave={() => setHover(null)}
        style={{ display: 'block', cursor: 'crosshair', touchAction: 'none' }}>
        <rect x="0" y="0" width={w} height={H} fill="transparent" />
        <defs>
          <linearGradient id={ids.a} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--c-primary)" stopOpacity="0.26" />
            <stop offset="100%" stopColor="var(--c-primary)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={ids.b} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--c-second)" stopOpacity="0.20" />
            <stop offset="100%" stopColor="var(--c-second)" stopOpacity="0" />
          </linearGradient>
          <filter id={ids.g} x="-10%" y="-40%" width="120%" height="180%"><feGaussianBlur stdDeviation="2.4" /></filter>
        </defs>

        {ticks.map((tv, i) => {
          const y = ys(tv);
          return (
            <g key={i}>
              <line x1={padL} y1={y.toFixed(1)} x2={w - padR} y2={y.toFixed(1)} stroke="var(--c-line)" strokeWidth="1" strokeDasharray="3 4" />
              <text x={padL - 10} y={(y + 3.5).toFixed(1)} textAnchor="end" fill="var(--c-faint)" fontSize="10.5" fontWeight="600">{fmt(tv)}</text>
            </g>
          );
        })}

        {target != null ? (<>
          <line x1={padL} y1={ys(target).toFixed(1)} x2={w - padR} y2={ys(target).toFixed(1)} stroke="var(--c-warn)" strokeWidth="1.5" strokeDasharray="6 4" />
          {targetLabel ? <text x={w - padR} y={(ys(target) - 6).toFixed(1)} textAnchor="end" fill="var(--c-warn)" fontSize="10.5" fontWeight="700">{targetLabel}</text> : null}
        </>) : null}

        {showB && cmpLine ? (<>
          <path d={`${cmpLine} L${xs(n - 1).toFixed(1)} ${H - padB} L${xs(0).toFixed(1)} ${H - padB} Z`} fill={`url(#${ids.b})`} />
          <path d={cmpLine} fill="none" stroke="var(--c-second)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </>) : null}
        {showA ? (<>
          <path d={area} fill={`url(#${ids.a})`} />
          <path d={line} fill="none" stroke="var(--c-primary)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" filter={`url(#${ids.g})`} opacity=".40" />
          <path d={line} fill="none" stroke="var(--c-primary)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={xs(n - 1).toFixed(1)} cy={ys(values[n - 1]).toFixed(1)} r="4" fill="var(--c-primary)" stroke="var(--c-surface)" strokeWidth="2" />
        </>) : null}
        {tip}
        {labels ? labels.map((l, i) => {
          if (i % every && i !== n - 1) return null;
          return <text key={i} x={xs(i).toFixed(1)} y={H - 9} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} fill="var(--c-faint)" fontSize="10.5" fontWeight="600">{l}</text>;
        }) : null}
      </svg>
    </div>
  );
}

export function LegendToggle({ on, onClick, series, children }: {
  on: boolean; onClick: () => void; series: 'a' | 'b'; children: ReactNode;
}) {
  return (
    <button type="button" className="qx-legtog" aria-pressed={on} onClick={onClick}>
      <i className={series} />{children}
    </button>
  );
}

/* ─────────────────────── funnel ─────────────────────── */
// The queue's own funnel — joined → called → served, with where people fall out.
export function Funnel({ steps }: {
  steps: Array<{ label: string; value: number; pct: number; sub?: string; tone?: Tone }>;
}) {
  return (
    <div className="qx-funnel">
      {steps.map((s) => (
        <div className="qx-fstep" key={s.label}>
          <div className="r">
            <div style={{ minWidth: 0 }}>
              <b>{s.label}</b>
              {s.sub ? <div className="sub">{s.sub}</div> : null}
            </div>
            <span>{s.value.toLocaleString()}</span>
          </div>
          <div className="qx-bar">
            <i style={{ width: `${Math.max(2, Math.min(100, s.pct))}%`, background: toneVar(s.tone) }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ─────────────────────── donut ─────────────────────── */
export function Donut({ data, size = 148, thickness = 20, centre }: {
  data: Array<{ label: string; value: number; color: string }>;
  size?: number; thickness?: number; centre?: { value: ReactNode; label: string };
}) {
  const total = data.reduce((t, d) => t + d.value, 0) || 1;
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let acc = 0;
  return (
    <div className="qx-donutwrap">
      <div className="qx-ring" style={{ width: size, height: size }}>
        <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--c-surface-3)" strokeWidth={thickness} />
          {data.map((d) => {
            const len = (d.value / total) * c;
            const el = (
              <circle key={d.label} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={d.color}
                strokeWidth={thickness} strokeLinecap="round"
                strokeDasharray={`${Math.max(0, len - 3)} ${c - Math.max(0, len - 3)}`}
                strokeDashoffset={-acc} />
            );
            acc += len;
            return el;
          })}
        </svg>
        {centre ? <div className="v"><b>{centre.value}</b><small>{centre.label}</small></div> : null}
      </div>
      <div className="qx-legend">
        {data.map((d) => (
          <div key={d.label}>
            <i style={{ background: d.color }} />
            <span>{d.label} <small>{Math.round((d.value / total) * 100)}%</small></span>
            <b>{d.value.toLocaleString()}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─────────────────────── ring ─────────────────────── */
/**
 * The gauge ring already in the system — a ticked dial around a gradient arc,
 * with a soft glow on the large size. Kept verbatim in behaviour and re-cut in
 * the blue palette, because she prefers this over a plain progress ring.
 * `warn` swaps the gradient to the alert colour for a genuinely bad score.
 */
export function Ring({ value, max = 100, size, warn = false, label }: {
  value: number; max?: number; size?: number; warn?: boolean; label?: string;
}) {
  const large = !size;
  const S = size || 132;
  /* The small ring's geometry is derived from S rather than fixed. It used to
     hardcode r=25 with ticks out to radius 31, so anything under ~64px clipped
     the tick ring against the viewBox — visible as a shaved-off gauge beside
     the manager names. Everything now scales from the requested size. */
  const sw = large ? 9 : S * 0.11;
  const r = large ? 46 : S * 0.5 - S * 0.115 - sw / 2 - 1;
  const c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, value / (max || 1)));
  const cx = S / 2, cy = S / 2;
  const ids = useMemo(() => ({ g: nextId('qxrn'), b: nextId('qxrg') }), []);
  const c1 = warn ? 'var(--c-bad)' : 'var(--c-primary)';
  const c2 = warn ? 'var(--c-warn)' : 'var(--c-primary-bright)';
  const track = 'var(--c-surface-3)';
  const t1 = large ? r + 6 : r + sw / 2 + S * 0.045;
  const t2 = large ? r + 11 : S / 2 - 1;
  const N = large ? 44 : 30, tw = large ? 2 : 1.5;
  const ticks = Array.from({ length: N }, (_, i) => {
    const a = (i / N) * 2 * Math.PI - Math.PI / 2;
    return {
      x1: cx + Math.cos(a) * t1, y1: cy + Math.sin(a) * t1,
      x2: cx + Math.cos(a) * t2, y2: cy + Math.sin(a) * t2,
      on: i / N <= frac,
    };
  });
  return (
    <svg className="qx-gauge" viewBox={`0 0 ${S} ${S}`} width={S} height={S} role="img"
      aria-label={`${Math.round(value)} out of ${max}`}>
      <defs>
        <linearGradient id={ids.g} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={c1} /><stop offset="100%" stopColor={c2} />
        </linearGradient>
        {large ? <filter id={ids.b} x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.5" /></filter> : null}
      </defs>
      {ticks.map((t, i) => (
        <line key={i} x1={t.x1.toFixed(1)} y1={t.y1.toFixed(1)} x2={t.x2.toFixed(1)} y2={t.y2.toFixed(1)}
          stroke={t.on ? c1 : track} strokeWidth={tw} strokeLinecap="round" opacity={t.on ? 0.9 : 0.5} />
      ))}
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={track} strokeWidth={sw} />
      {large ? (
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={`url(#${ids.g})`} strokeWidth={sw} strokeLinecap="round"
          strokeDasharray={c.toFixed(1)} strokeDashoffset={(c * (1 - frac)).toFixed(1)}
          transform={`rotate(-90 ${cx} ${cy})`} filter={`url(#${ids.b})`} opacity="0.7" />
      ) : null}
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={`url(#${ids.g})`} strokeWidth={sw} strokeLinecap="round"
        strokeDasharray={c.toFixed(1)} strokeDashoffset={(c * (1 - frac)).toFixed(1)}
        transform={`rotate(-90 ${cx} ${cy})`} />
      {/* Three digits at the two-digit size ran into the ring ("100" squeezed
          between the strokes), so a small ring sizes its number by its width. */}
      <text x={cx} y={cy + (large ? 3 : S * (String(Math.round(value)).length >= 3 ? 0.085 : 0.105))} textAnchor="middle" fill="var(--c-text)"
        fontSize={large ? 28 : S * (String(Math.round(value)).length >= 3 ? 0.235 : 0.3)} fontWeight="700" letterSpacing="-0.5">{Math.round(value)}</text>
      {large ? (
        <text x={cx} y={cy + 20} textAnchor="middle" fill="var(--c-faint)" fontSize="10.5" fontWeight="600">
          {label || `of ${max}`}
        </text>
      ) : null}
    </svg>
  );
}

/* ─────────────────────── table ─────────────────────── */
/**
 * `select` turns any list into a multi-select one: a checkbox column appears,
 * the header gets select-all (indeterminate when partial), and the caller
 * renders whatever bulk actions make sense via <Selection>.
 *
 * Built into Table rather than per-list so selection behaves identically
 * everywhere — select-all meaning "everything I can currently see" (the
 * filtered rows, not the whole dataset) is the part people get wrong.
 */
export type TableSelect<T> = {
  idOf: (item: T) => string;
  selected: string[];
  onChange: (ids: string[]) => void;
};

export function Table<T>({ columns, grid, items, renderRow, empty = 'Nothing to show yet.', select }: {
  columns: string[]; grid: string; items: T[]; renderRow: (item: T, i: number) => ReactNode; empty?: string;
  select?: TableSelect<T>;
}) {
  const ids = select ? items.map(select.idOf) : [];
  const chosen = select ? ids.filter((id) => select.selected.includes(id)) : [];
  const allOn = ids.length > 0 && chosen.length === ids.length;
  const some = chosen.length > 0 && !allOn;

  const toggleAll = () => {
    if (!select) return;
    // Select-all covers what is on screen NOW — the filtered rows, not the
    // whole dataset. Selecting rows a search is hiding is how people act on
    // records they never looked at.
    const others = select.selected.filter((id) => !ids.includes(id));
    select.onChange(allOn ? others : [...others, ...ids]);
  };
  const toggleOne = (id: string) => {
    if (!select) return;
    select.onChange(select.selected.includes(id)
      ? select.selected.filter((x) => x !== id)
      : [...select.selected, id]);
  };

  const gridCols = select ? `34px ${grid}` : grid;

  return (
    <div className="qx-table">
      <div className="qx-thead" style={{ gridTemplateColumns: gridCols }}>
        {select ? (
          <span className="qx-box">
            <input type="checkbox" checked={allOn}
              ref={(el) => { if (el) el.indeterminate = some; }}
              onChange={toggleAll}
              aria-label={allOn ? 'Clear selection' : `Select all ${ids.length}`} />
          </span>
        ) : null}
        {columns.map((c) => <span key={c}>{c}</span>)}
      </div>
      {items.length === 0 ? <div className="qx-empty">{empty}</div> : items.map((item, i) => {
        if (!select) return renderRow(item, i);
        const id = select.idOf(item);
        const on = select.selected.includes(id);
        return (
          <div key={id} className={`qx-selrow${on ? ' on' : ''}`} style={{ gridTemplateColumns: gridCols }}>
            <span className="qx-box">
              <input type="checkbox" checked={on} onChange={() => toggleOne(id)}
                aria-label={`Select row ${i + 1}`} />
            </span>
            <div className="qx-selbody">{renderRow(item, i)}</div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The bar that appears once something is selected. Says how many, and offers
 * the way out FIRST — a bulk action with no obvious escape is how people act
 * on records they meant to leave alone.
 */
/* Enough English to keep "branch" from becoming "branchs". Callers with a real
   irregular ("person" → "people") pass `plural` and skip the guessing. */
function pluralise(noun: string) {
  if (/(s|x|z|ch|sh)$/i.test(noun)) return `${noun}es`;
  if (/[^aeiou]y$/i.test(noun)) return `${noun.slice(0, -1)}ies`;
  return `${noun}s`;
}

export function Selection({ count, noun = 'item', plural, onClear, children }: {
  count: number; noun?: string; plural?: string; onClear: () => void; children?: ReactNode;
}) {
  if (!count) return null;
  return (
    <div className="qx-selbar">
      <b>{count} {count === 1 ? noun : plural ?? pluralise(noun)} selected</b>
      <button type="button" className="qx-btn ghost" onClick={onClear}>Clear</button>
      <span className="qx-selactions">{children}</span>
    </div>
  );
}

export function Row({ grid, children, onClick }: { grid: string; children: ReactNode; onClick?: () => void }) {
  return <div className="qx-trow" style={{ gridTemplateColumns: grid, cursor: onClick ? 'pointer' : undefined }} onClick={onClick}>{children}</div>;
}

export function InlineSearch({ value, onChange, placeholder = 'Search…' }: {
  value: string; onChange: (v: string) => void; placeholder?: string;
}) {
  return (
    <div className="qx-isearch">
      <Search />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
      {value ? <button type="button" aria-label="Clear" onClick={() => onChange('')}>×</button> : null}
    </div>
  );
}

export function IconBtn({ label, onClick, children }: { label: string; onClick?: () => void; children: ReactNode }) {
  return <button type="button" className="qx-icon" aria-label={label} onClick={onClick}>{children}</button>;
}

/**
 * `free` and `neutral` exist for the supervisor's desk board, where colour
 * answers "can I place this person" rather than "is this good news".
 */
export function Status({ kind, children }: {
  kind: 'open' | 'busy' | 'soon' | 'closed' | 'free' | 'neutral'; children: ReactNode;
}) {
  return <span className={`qx-status ${kind}`}><i />{children}</span>;
}

/* ─────────────────────── focus panel ─────────────────────── */
export function Focus({ eyebrow, title, body, stats, action, tone, span }: {
  eyebrow?: string; title: string; body?: string;
  stats?: Array<{ label: string; value: string; dir?: 'good' | 'bad' }>;
  action?: { label: string; onClick: () => void; disabled?: boolean };
  tone?: 'bad' | 'warn'; span?: number;
}) {
  return (
    <div className={`qx-focus${tone ? ` t-${tone}` : ''}${span ? ` s${span}` : ''}`} {...(eyebrow === 'Do This Next' ? spot('next') : {})}>
      {eyebrow ? <div className="eb">{eyebrow}</div> : null}
      <h3>{title}</h3>
      {body ? <p>{body}</p> : null}
      {stats?.length ? (
        <div className="qx-focusstats">
          {stats.map((s) => (
            <div key={s.label} className={`qx-focusstat${s.dir ? ` ${s.dir}` : ''}`}>
              <b>{s.value}</b><small>{s.label}</small>
            </div>
          ))}
        </div>
      ) : null}
      {action ? <button type="button" className="qx-btn" onClick={action.onClick} disabled={action.disabled}>{action.label}</button> : null}
    </div>
  );
}

/* ─────────────────────── against the target ─────────────────────── */
/**
 * Each figure on a scale that holds both it and its target, with the target
 * marked. A ratio clamped to 100 would draw every met target as a full bar, so
 * three metrics inside target would look identical; the 25% headroom keeps a
 * value sitting exactly on target from filling the track. A metric nobody has
 * set a target for says so instead of being measured against a made-up one.
 */
export type TargetBar = {
  key: string; label: string; now: number | null; target: number | null;
  unit: string; goodWhen: 'up' | 'down';
  /** Replaces "Target N" under the bar, e.g. where the target comes from. */
  note?: string;
};

export function TargetBars({ rows }: { rows: TargetBar[] }) {
  const fmt = (v: number, unit: string) => `${v}${unit === '%' ? '%' : ` ${unit}`}`;
  return (
    <div className="qx-sbreak">
      {rows.map((t) => {
        const has = t.target !== null && t.now !== null;
        const ok = !has || (t.goodWhen === 'down' ? t.now! <= t.target! : t.now! >= t.target!);
        const scale = Math.max(t.now ?? 0, t.target ?? 0, 0.1) * 1.25;
        const p = t.now === null ? 0 : Math.max(0, Math.min(100, (t.now / scale) * 100));
        const tp = t.target === null ? null : Math.max(0, Math.min(100, (t.target / scale) * 100));
        return (
          <div key={t.key}>
            <div className="r">
              <span>{t.label}</span>
              <b style={{ color: !has ? 'var(--c-text)' : ok ? 'var(--c-good)' : 'var(--c-bad)' }}>
                {t.now === null ? '—' : fmt(t.now, t.unit)}
              </b>
            </div>
            <div className={`qx-bar${tp === null ? '' : ' tgt'}`} style={tp === null ? undefined : { ['--tgt' as string]: `${tp}%` }}
              title={t.target === null ? 'No Target Set' : `Target ${fmt(t.target, t.unit)}`}>
              <i style={{ width: `${p}%`, background: ok ? 'var(--c-primary)' : 'var(--c-bad)' }} />
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--c-faint)', fontWeight: 700, marginTop: 3 }}>
              {t.note ?? (t.target === null ? 'No Target Set' : `Target ${fmt(t.target, t.unit)}`)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ─────────────────────── note ─────────────────────── */
export function Note({ icon: Icon, tone, title, body, action }: { icon: ElementType; tone?: 'warn' | 'bad'; title: string; body?: string; /** What to do about it, on the right. */ action?: ReactNode }) {
  return (
    <div className={`qx-note${tone ? ` t-${tone}` : ''}`}>
      <span className="ni"><Icon size={15} /></span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <b>{title}</b>
        {body ? <p>{body}</p> : null}
      </div>
      {action}
    </div>
  );
}

/* ─────────────────────── heatmap ─────────────────────── */
/**
 * Ported from the reference implementation she approved: a real table with
 * separated cells, an alpha-scaled single hue, and — the part that was missing —
 * THE VALUE PRINTED IN EACH CELL, so the grid can be read exactly and not just
 * eyeballed. `data` is 0..1 intensity; `display` optionally supplies what to
 * print (e.g. actual visit counts) instead of the percentage.
 */
export function Heatmap({ colLabels, rowLabels, data, display, unit = '%', closedCols = [], scale = ['Quiet', 'Busiest'] }: {
  colLabels: string[];
  /** The legend's two ends, palest first. */
  scale?: [string, string];
  /** Columns that are shut (a day nobody is open). Drawn as one "Closed" band
   *  down the column instead of a row of pale zeros that read as "quiet". */
  closedCols?: number[];
  rowLabels: string[];
  /** rows × cols, each 0..1 */
  data: number[][];
  /** rows × cols of what to print; defaults to the rounded percentage */
  display?: (string | number)[][];
  unit?: string;
}) {
  const bg = (v: number) => {
    const s = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    return `color-mix(in oklab, var(--c-primary) ${Math.round((0.08 + s * 0.80) * 100)}%, transparent)`;
  };
  return (
    <>
      <div className="qx-heatscroll">
        <table className="qx-heattable">
          <thead>
            <tr>
              <th />
              {colLabels.map((c) => <th key={c}>{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {rowLabels.map((r, i) => (
              <tr key={r}>
                <td className="rl">{r}</td>
                {colLabels.map((c, j) => {
                  if (closedCols.includes(j)) {
                    return i === 0 ? (
                      <td key={c} rowSpan={rowLabels.length} className="qx-hclosed-td">
                        <div className="qx-hclosed" title={`${c}: closed`}>Closed</div>
                      </td>
                    ) : null;
                  }
                  const v = Math.max(0, Math.min(1, data[i]?.[j] ?? 0));
                  const shown = display?.[i]?.[j] ?? `${Math.round(v * 100)}`;
                  return (
                    <td key={c}>
                      <div className="qx-hcell" style={{ background: bg(v) }}
                        title={`${r} · ${c}: ${Math.round(v * 100)}${unit}`}>{shown}</div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="qx-heatleg">
        {scale[0]}
        <span>
          {[0, 0.33, 0.66, 1].map((v) => <i key={v} style={{ background: bg(v) }} />)}
        </span>
        {scale[1]}
      </div>
    </>
  );
}

/* ─────────────────────── channel split ─────────────────────── */
/**
 * Two real channels only — the Lyne app and the branch kiosk. Those are the only
 * two ways a ticket can be created in this product, so a donut (which implies a
 * whole pie of many slices) is the wrong form. A split bar reads the share at a
 * glance and stays honest at n=2.
 */
export function Split({ segments, note }: {
  segments: Array<{ label: string; value: number; color: string; sub?: string }>;
  note?: string;
}) {
  const total = segments.reduce((t, s) => t + s.value, 0) || 1;
  return (
    <div className="qx-split">
      <div className="qx-splitbar">
        {segments.map((s) => {
          const pct = (s.value / total) * 100;
          return (
            <i key={s.label} style={{ background: s.color, width: `${pct}%` }}>
              {pct >= 12 ? `${Math.round(pct)}%` : null}
            </i>
          );
        })}
      </div>
      <div className="qx-splitrows">
        {segments.map((s) => (
          <div className="qx-splitrow" key={s.label}>
            <span className="sw" style={{ background: s.color }} />
            <div style={{ minWidth: 0 }}>
              <b>{s.label}</b>
              {s.sub ? <small>{s.sub}</small> : null}
            </div>
            <div className="n">
              <b>{s.value.toLocaleString()}</b>
              <small>{Math.round((s.value / total) * 100)}% of tickets</small>
            </div>
          </div>
        ))}
      </div>
      {note ? <div style={{ color: 'var(--c-dim)', fontSize: 11.5, fontWeight: 500 }}>{note}</div> : null}
    </div>
  );
}

export { RefreshCw as RefreshIcon };

/* tiny inline icons so the shell has no extra imports */
function SignOutIcon() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: 'auto', width: 15, height: 15, flex: 'none' }}><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" /></svg>; }
function MoonIcon() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z" /></svg>; }
function SunIcon() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19" /></svg>; }
function BellIcon() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0" /></svg>; }

/* ══════════════════════ first load and failure ══════════════════════ */

/** The page's shape in grey while its figures arrive, so the screen is never
    blank (a blank window read as a crash on a shared screen). Capped by the
    caller: it never stands in for more than a few seconds. */
export function BodySkeleton() {
  const bar = (w: string, h = 12, mt = 0) => <div className="qx-skel" style={{ width: w, height: h, marginTop: mt }} />;
  return (
    <div className="qx-grid" role="status" aria-live="polite" aria-label="Loading your figures">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="qx-card qx-skelcard" style={{ gridColumn: 'span 3' }}>
          {bar('45%', 11)}{bar('60%', 30, 14)}{bar('80%', 10, 14)}
        </div>
      ))}
      <div className="qx-card qx-skelcard" style={{ gridColumn: 'span 8' }}>
        {bar('30%', 13)}{bar('50%', 10, 8)}<div className="qx-skel" style={{ height: 220, marginTop: 18, borderRadius: 12 }} />
      </div>
      <div className="qx-card qx-skelcard" style={{ gridColumn: 'span 4' }}>
        {bar('40%', 13)}{[0, 1, 2, 3, 4].map((i) => <div key={i} style={{ display: 'flex', gap: 10, marginTop: 18, alignItems: 'center' }}>
          <div className="qx-skel" style={{ width: 30, height: 30, borderRadius: 10 }} />{bar('70%', 11)}
        </div>)}
      </div>
      <div className="qx-skelnote">Loading your figures…</div>
    </div>
  );
}

export function LoadFailed({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="qx-grid">
      <div className="qx-card" style={{ gridColumn: 'span 12', padding: 28, textAlign: 'center' }}>
        <b style={{ fontSize: 16 }}>Your Figures Did Not Load</b>
        <p style={{ color: 'var(--c-dim)', fontWeight: 600, fontSize: 13, margin: '8px 0 16px' }}>
          Lyne could not reach the server. Check the internet connection, then try again.
        </p>
        {onRetry ? <button type="button" className="qx-btn" onClick={onRetry}>Try Again</button> : null}
      </div>
    </div>
  );
}

/** First-load state for a dashboard: skeleton while nothing has arrived and
    some query is still out, for at most `capMs`; failed when nothing arrived
    and the attempts failed. */
export function useFirstLoad(queries: Array<{ dataUpdatedAt: number; failureCount: number; fetchStatus: string }>, capMs = 4000) {
  const [capped, setCapped] = useState(false);
  useTimeout(() => setCapped(true), capMs);
  const enabled = queries.filter((q) => q.fetchStatus !== 'idle' || q.dataUpdatedAt > 0 || q.failureCount > 0);
  const loadedAny = queries.some((q) => q.dataUpdatedAt > 0);
  const pending = enabled.filter((q) => q.dataUpdatedAt === 0 && q.failureCount === 0).length;
  const share = enabled.length ? 1 - pending / enabled.length : 0;
  return {
    /* Hold the skeleton until most of the page can be drawn at once, so cards
       do not pop in one by one, but never past the cap. */
    loading: !capped && (enabled.length === 0 || share < 0.75),
    failed: !loadedAny && queries.some((q) => q.failureCount > 0),
  };
}
