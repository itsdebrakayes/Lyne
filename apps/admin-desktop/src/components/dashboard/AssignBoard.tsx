/**
 * AssignBoard — the supervisor's Clerk Assignment (Desk Assignment elsewhere).
 *
 * One component for the live screen and the dev preview, so what was approved
 * is what ships. Top to bottom:
 *   the location's banner (what needs you, the day so far, the other divisions)
 *   the count line and its split, from each desk's longest wait against the target
 *   filters: search, cards or list, status, sort, one chip per courtroom / service
 *   one card per desk, and one people card beside them with small tiles that
 *   are dragged (or tapped, then tapped onto a desk) into a desk's square.
 *
 * Every warning is recomputed from who is where, so putting someone on a desk
 * clears what was about it straight away.
 */
import { useEffect, useMemo, useState, type DragEvent, type ReactElement } from 'react';
import { AlertTriangle, CheckCircle2, LayoutGrid, LayoutList, MessageCircle, XCircle } from 'lucide-react';
import { InlineSearch, Row, Select, Table, avatarStyle, initials } from '@/design/ui';
import './assignBoard.css';

export type BoardMark = 'ontrack' | 'behind' | 'overrun';
export type BoardDesk = {
  id: string; label: string;
  /** The line it serves: its chip in the filter line. A courtroom is its own line. */
  group: string;
  staffId: string | null;
  waiting: number; done: number; listed?: number;
  /** Longest wait to be called, in minutes, each half hour from the first to now. */
  bars: number[];
  /** The time each bar starts, e.g. "9:00". */
  barLabels: string[];
  /** What is before the desk when nothing is wrong. */
  now: string;
  /** What is wrong, in a few words, for the card's footer. */
  problem?: string;
  /** The same, as the end of a sentence that starts with the desk's name. */
  says?: string;
  /** A mark the live feed already knows: someone who has stopped calling. */
  flag?: BoardMark;
};
export type BoardPerson = { id: string; name: string; state: 'available' | 'break' | 'off'; note: string };
export type BoardWords = {
  staff: string; staffMany: string; desk: string; deskMany: string;
  /** "In" a courtroom, "On" a window. */
  on: string; allChips: string; served: string; section: string; place: string;
  across: string; sectionMany: string;
  /** True where each desk is its own line (a courtroom), so the chips are desks. */
  byDesk: boolean;
};
export type BoardToday = { title: string; note: string; parts: Array<{ label: string; n: number; color: string }> };
export type BoardAcross = { name: string; mark: BoardMark; note: string; yours?: boolean };

const MARK_LABEL: Record<BoardMark, string> = { ontrack: 'On Track', behind: 'Falling Behind', overrun: 'Overrun' };
const MARK_ICON = { ontrack: CheckCircle2, behind: AlertTriangle, overrun: XCircle } as const;
const MARK_COLOR: Record<BoardMark, string> = { ontrack: 'var(--c-primary)', behind: 'var(--c-warn)', overrun: 'var(--c-bad)' };
const MARK_RANK: Record<BoardMark, number> = { ontrack: 0, behind: 1, overrun: 2 };
/** Past this many times the target a desk is Overrun rather than Falling Behind. */
export const OVERRUN_AT = 1.6;

const waitMark = (d: BoardDesk, target: number | null): BoardMark => {
  const last = d.bars[d.bars.length - 1];
  if (!target || last === undefined) return 'ontrack';
  return last <= target ? 'ontrack' : last <= target * OVERRUN_AT ? 'behind' : 'overrun';
};
const markOf = (d: BoardDesk, target: number | null): BoardMark => {
  const m = waitMark(d, target);
  return d.flag && MARK_RANK[d.flag] > MARK_RANK[m] ? d.flag : m;
};

type DeskState = BoardMark | 'empty';
type Issue = { d: BoardDesk; bad: boolean; place: boolean };
/** Worst first: an empty desk with people waiting, then overrun, behind, on track, and a quiet empty desk last. */
const rankOf = (s: DeskState, waiting: number) => (s === 'empty' ? (waiting ? 0 : 4) : { overrun: 1, behind: 2, ontrack: 3 }[s]);
const LIST_GRID = 'minmax(0,1.6fr) minmax(0,1.1fr) 130px 76px 104px 104px';

export function AssignBoard({ words: w, target, desks, people, today, across: acrossIn, onAssign, onAsk }: {
  words: BoardWords;
  /** The wait target in minutes; null when none is set. */
  target: number | null;
  desks: BoardDesk[];
  people: BoardPerson[];
  today: BoardToday;
  /** The location's other divisions / sections; the half is left out when there are none. */
  across?: BoardAcross[];
  /** Saves a move. The board shows it at once either way. */
  onAssign?: (deskId: string, staffId: string | null) => void;
  onAsk?: () => void;
}) {
  /* Moves made here, shown until the feed reports them back. */
  const [moved, setMoved] = useState<Record<string, string | null>>({});
  /** Desks someone was put on here: the warning that was about them is cleared. */
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [want, setWant] = useState<'all' | DeskState>('all');
  const [sort, setSort] = useState('status');
  const [chips, setChips] = useState<Set<string>>(new Set());
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [picked, setPicked] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [over, setOver] = useState<string | null>(null);

  useEffect(() => {
    setMoved((cur) => {
      const left = Object.fromEntries(Object.entries(cur).filter(([id, sid]) => desks.find((d) => d.id === id)?.staffId !== sid));
      return Object.keys(left).length === Object.keys(cur).length ? cur : left;
    });
  }, [desks]);

  const at: Record<string, string | null> = { ...Object.fromEntries(desks.map((d) => [d.id, d.staffId])), ...moved };
  const person = (id: string | null | undefined) => (id ? people.find((p) => p.id === id) || null : null);
  const deskOf = (pid: string) => desks.find((d) => at[d.id] === pid) || null;
  const stateOf = (d: BoardDesk): DeskState => (!person(at[d.id]) ? 'empty' : fresh.has(d.id) ? 'ontrack' : markOf(d, target));
  const stateLabel = (s: DeskState) => (s === 'empty' ? 'Empty' : MARK_LABEL[s]);
  const stateColor = (s: DeskState) => (s === 'empty' ? 'var(--c-faint)' : MARK_COLOR[s]);
  const count = (s: DeskState) => desks.filter((d) => stateOf(d) === s).length;

  const groups = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of desks) m.set(d.group, w.byDesk ? d.waiting : Math.max(m.get(d.group) || 0, d.waiting));
    return [...m.entries()];
  }, [desks, w.byDesk]);

  const placed = new Set(Object.values(at).filter(Boolean) as string[]);
  const available = people.filter((p) => p.state === 'available' && !placed.has(p.id));
  const onBreak = people.filter((p) => p.state === 'break' && !placed.has(p.id));
  const onDesk = people.filter((p) => placed.has(p.id));
  const off = people.filter((p) => p.state === 'off' && !placed.has(p.id));

  /* What needs the supervisor, worst first. */
  const issues: Issue[] = desks.flatMap((d): Issue[] => {
    const s = stateOf(d);
    if (s === 'empty') return d.waiting ? [{ d, bad: true, place: true }] : [];
    if (s === 'ontrack') return [];
    return [{ d, bad: s === 'overrun', place: false }];
  }).sort((a, b) => Number(b.bad) - Number(a.bad) || Number(b.place) - Number(a.place)
    || (b.d.bars[b.d.bars.length - 1] || 0) - (a.d.bars[a.d.bars.length - 1] || 0) || b.d.waiting - a.d.waiting);
  const across = (acrossIn || []).map((a) => (a.yours
    ? { ...a, mark: (issues.some((i) => i.bad) ? 'overrun' : issues.length ? 'behind' : 'ontrack') as BoardMark,
        note: issues.length ? `${issues.length} of ${desks.length} need you` : 'All on time' }
    : a));

  const needle = q.trim().toLowerCase();
  const shown = desks
    .filter((d) => want === 'all' || stateOf(d) === want)
    .filter((d) => !chips.size || chips.has(d.group))
    .filter((d) => !needle || `${d.label} ${d.group} ${person(at[d.id])?.name || ''}`.toLowerCase().includes(needle))
    .sort((a, b) => {
      if (sort === 'waiting') return b.waiting - a.waiting;
      if (sort === 'wait') return (b.bars[b.bars.length - 1] || 0) - (a.bars[a.bars.length - 1] || 0);
      if (sort === 'name') return (person(at[a.id])?.name || '~').localeCompare(person(at[b.id])?.name || '~');
      return rankOf(stateOf(a), a.waiting) - rankOf(stateOf(b), b.waiting) || b.waiting - a.waiting;
    });

  const place = (deskId: string, pid: string) => {
    const from = deskOf(pid);
    const next: Record<string, string | null> = { [deskId]: pid };
    if (from && from.id !== deskId) next[from.id] = null;
    setMoved((cur) => ({ ...cur, ...next }));
    if (from && from.id !== deskId) onAssign?.(from.id, null);
    onAssign?.(deskId, pid);
    setFresh((cur) => new Set(cur).add(deskId));
    setPicked(null);
  };
  const takeOff = (deskId: string) => {
    setMoved((cur) => ({ ...cur, [deskId]: null }));
    onAssign?.(deskId, null);
    setFresh((cur) => { const next = new Set(cur); next.delete(deskId); return next; });
  };
  const toggleChip = (g: string) => setChips((cur) => {
    const next = new Set(cur);
    if (next.has(g)) next.delete(g); else next.add(g);
    return next;
  });
  const focusDesk = (d: BoardDesk) => { setChips(new Set([d.group])); setWant('all'); setQ(''); };
  const dropProps = (deskId: string) => ({
    onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(deskId); },
    onDragLeave: () => setOver((o) => (o === deskId ? null : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain');
      if (id) place(deskId, id);
      setOver(null); setDragging(false);
    },
  });

  const tile = (p: BoardPerson, movable: boolean, sub: string) => (
    <button key={p.id} type="button" className={`ab-tile${movable ? '' : ' still'}${picked === p.id ? ' picked' : ''}`}
      draggable={movable}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', p.id); setDragging(true); }}
      onDragEnd={() => { setDragging(false); setOver(null); }}
      onClick={() => movable && setPicked(picked === p.id ? null : p.id)}
      title={movable ? `Drag ${p.name} onto a ${w.desk.toLowerCase()}, or tap them and then its square` : undefined}>
      <span className="qx-av" style={avatarStyle(p.name)}>{initials(p.name)}</span>
      <span className="nm"><b>{p.name}</b><small>{sub}</small></span>
    </button>
  );
  const firstFree = available[0];
  const top = issues[0];
  const headline = !issues.length ? `Every ${w.desk} Is Covered And On Time`
    : issues.length === 1 ? `${issues[0].d.label} Needs You`
      : issues.length === 2 ? `${issues[0].d.label} And ${issues[1].d.label} Need You`
        : `${issues.length} ${w.deskMany} Need You`;
  const says = (i: Issue) => (i.place ? `${i.d.label} has no ${w.staff.toLowerCase()}, with ${i.d.waiting} waiting` : `${i.d.label} ${i.d.says || 'is behind'}`);
  const summary = !issues.length
    ? `Nothing in your ${w.section.toLowerCase()} needs you right now. This changes the moment a ${w.desk.toLowerCase()} falls behind or is left without a ${w.staff.toLowerCase()}.`
    : `${issues.slice(0, 2).map(says).join(', and ')}.${issues.length > 2 ? ` ${issues.length - 2} more below.` : ''}`;
  const parts = today.parts;
  const total = parts.reduce((n, p) => n + p.n, 0);
  const states: DeskState[] = ['empty', 'overrun', 'behind', 'ontrack'];

  return (
    <div className="ab-page">
      {/* The whole location first, full width, so the section is never read on its own. */}
      <div className="qx-card ab-syn">
        <div className="ab-synhead">
          <span className={`ab-synicon${issues.some((i) => i.bad) ? ' bad' : ''}`}>{issues.length ? <AlertTriangle /> : <CheckCircle2 />}</span>
          <div className="ab-syntext">
            <h3>{headline}</h3>
            <p>{summary}</p>
          </div>
          <div className="ab-synact">
            {top && top.place && firstFree
              ? <button type="button" className="qx-btn" onClick={() => place(top.d.id, firstFree.id)}>Put {firstFree.name} {w.on} {top.d.label}</button>
              : top ? <button type="button" className="qx-btn" onClick={() => focusDesk(top.d)}>Show {top.d.label}</button> : null}
            {onAsk ? <button type="button" className="qx-btn ghost" onClick={onAsk}><MessageCircle />Ask Lyne</button> : null}
          </div>
        </div>
        <div className={`ab-halves${across.length ? '' : ' one'}`}>
          <div className="ab-half">
            <div className="ab-eb">Right Now · {w.place}</div>
            <div className="ab-halftitle">{today.title}<small>{today.note}</small></div>
            <div className="ab-bigrow">
              <div className="ab-big"><b>{parts[0]?.n ?? 0}</b><small>{parts[0]?.label}</small></div>
              <div className="ab-bigbar">
                <div className="ab-split">
                  {total ? parts.map((p) => <i key={p.label} style={{ width: `${(p.n / total) * 100}%`, background: p.color }} />) : null}
                </div>
                <div className="ab-chips">
                  {parts.slice(1).map((p) => <span key={p.label} className="ab-chip">{p.label}<b style={{ background: p.color }}>{p.n}</b></span>)}
                </div>
              </div>
            </div>
            <div className="ab-look">
              {issues.length ? 'Needs A Look' : `Nothing in your ${w.section.toLowerCase()} needs a look.`}
              {issues.slice(0, 4).map((i) => (
                <button key={i.d.id} type="button" onClick={() => focusDesk(i.d)}>
                  <span className="ab-dot" style={{ background: i.bad ? 'var(--c-bad)' : 'var(--c-warn)' }} />{i.d.label}
                </button>
              ))}
            </div>
          </div>
          {across.length ? (
            <div className="ab-half">
              <div className="ab-eb">{w.across}</div>
              <div className="ab-halftitle">
                {across.filter((a) => a.mark === 'ontrack').length} Of {across.length} {w.sectionMany} On Time
              </div>
              <div className="ab-nodes">
                {across.map((a) => {
                  const Icon = MARK_ICON[a.mark];
                  return (
                    <div key={a.name} className={`ab-node${a.yours ? ' yours' : ''}`}>
                      <span className={`ic ${a.mark}-tone`}><Icon /></span>
                      <b>{a.name}{a.yours ? <span className="qx-tag">Yours</span> : null}</b>
                      <small className={`${a.mark}-text`}>{a.note}</small>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="ab-bhead">
        <h2>{w.deskMany} In Your {w.section}</h2>
        <p>
          {desks.length} {w.deskMany.toLowerCase()} · {count('ontrack')} On Track · {count('behind')} Falling Behind · {count('overrun')} Overrun
          {count('empty') ? ` · ${count('empty')} Empty` : ''}
          {target
            ? `, from each ${w.desk.toLowerCase()}'s longest wait against the ${target} min target.`
            : `. No wait target is set, so only a ${w.staff.toLowerCase()} who has stopped calling is marked.`}
        </p>
        <div className="ab-split" title={target ? `Overrun past ${Math.round(target * OVERRUN_AT)} min` : undefined}>
          {desks.length ? states.map((s) => <i key={s} style={{ width: `${(count(s) / desks.length) * 100}%`, background: stateColor(s) }} />) : null}
        </div>
      </div>

      <div className="ab-filters">
        <InlineSearch value={q} onChange={setQ} placeholder={`Search ${w.staffMany} Or ${w.deskMany}…`} />
        <span className="ab-grow" />
        <div className="ab-seg" role="group" aria-label="View">
          <button type="button" className={view === 'grid' ? 'on' : ''} aria-label="Cards" onClick={() => setView('grid')}><LayoutGrid /></button>
          <button type="button" className={view === 'list' ? 'on' : ''} aria-label="List" onClick={() => setView('list')}><LayoutList /></button>
        </div>
        <div className="ab-seg" role="group" aria-label="Status">
          <button type="button" className={want === 'all' ? 'on' : ''} onClick={() => setWant('all')}>All<small>{desks.length}</small></button>
          {states.filter((s) => s !== 'empty' || count('empty')).map((s) => (
            <button key={s} type="button" className={want === s ? 'on' : ''} onClick={() => setWant(s)}>{stateLabel(s)}<small>{count(s)}</small></button>
          ))}
        </div>
        <Select label="Sort" value={sort} onChange={setSort}
          options={[['status', 'Sort: Status'], ['waiting', 'Sort: Most Waiting'], ['wait', 'Sort: Longest Wait'], ['name', 'Sort: Name']]} />
      </div>

      {/* Every courtroom (every service elsewhere) on one line: All, one, or several. */}
      <div className="ab-line" role="group" aria-label={w.allChips}>
        <button type="button" className={chips.size ? '' : 'on'} onClick={() => setChips(new Set())}>{w.allChips}</button>
        {groups.map(([g, n]) => (
          <button key={g} type="button" className={chips.has(g) ? 'on' : ''} aria-pressed={chips.has(g)} onClick={() => toggleChip(g)}>
            {g}<small>{n} waiting</small>
          </button>
        ))}
      </div>

      <div className="ab-wrap">
        <div className="ab-col">
          {view === 'grid' ? (
            <div className="ab-cards">
              {shown.map((d) => {
                const who = person(at[d.id]);
                if (!who) {
                  /* Sunken and dashed: something is missing here. Red while people wait, grey when nobody does. */
                  return (
                    <div key={d.id} className={`ab-emptycard${d.waiting ? ' alert' : ''}${picked || dragging ? ' target' : ''}${over === d.id ? ' dropping' : ''}`}
                      {...dropProps(d.id)} onClick={() => picked && place(d.id, picked)}
                      title={`Drag a ${w.staff.toLowerCase()} here, or tap one and then this ${w.desk.toLowerCase()}`}>
                      <span className="ab-hole" aria-hidden="true" />
                      <b>Empty {w.desk}</b>
                      <small>{d.label}{w.byDesk ? '' : ` · ${d.group}`}</small>
                      {d.waiting
                        ? <span className="ab-waitpill">{d.waiting} Waiting</span>
                        : <span className="ab-quiet">Nobody Waiting</span>}
                    </div>
                  );
                }
                const s = stateOf(d) as BoardMark;
                const Icon = MARK_ICON[s];
                const cleared = fresh.has(d.id);
                return (
                  <div key={d.id} className={`qx-card ab-card${over === d.id ? ' dropping' : ''}`} {...dropProps(d.id)}>
                    <div className="ab-top">
                      <button type="button" className={`qx-av ab-sq${picked ? ' target' : ''}`} style={avatarStyle(who.name)}
                        title={picked ? 'Place them here' : `Tap to take ${who.name} off`}
                        onClick={() => (picked ? place(d.id, picked) : takeOff(d.id))}>{initials(who.name)}</button>
                      <div className="ab-who">
                        <b>{who.name}</b>
                        <small>{d.label} · {w.byDesk ? w.place : d.group}</small>
                      </div>
                    </div>
                    <div className="ab-mid">
                      <div className="ab-markcol">
                        <span className={`ab-mark ${s}-tone`}><Icon />{MARK_LABEL[s]}</span>
                        <small>{d.waiting} waiting</small>
                      </div>
                      <Bars values={d.bars} labels={d.barLabels} target={target} cleared={cleared} />
                    </div>
                    <div className="ab-foot">
                      {cleared
                        ? <span className="ok"><CheckCircle2 /><em>Placed just now · {d.waiting ? `${d.waiting} waiting to be called` : 'nobody waiting'}</em></span>
                        : s !== 'ontrack' && d.problem
                          ? <span className={s === 'overrun' ? 'bad' : 'warn'}><AlertTriangle /><em>{d.problem}</em></span>
                          : <span><em>{d.now || '—'}</em></span>}
                      <span>{w.served} {d.done}{d.listed ? ` of ${d.listed}` : ' today'}</span>
                    </div>
                  </div>
                );
              })}
              {!shown.length ? <div className="qx-empty">Nothing matches these filters.</div> : null}
            </div>
          ) : (
            <div className="qx-card">
              <Table grid={LIST_GRID} columns={[w.staff, w.desk, 'Status', 'Waiting', 'Longest Wait', w.served]}
                items={shown} empty="Nothing matches these filters."
                renderRow={(d) => {
                  const who = person(at[d.id]);
                  const s = stateOf(d);
                  const last = d.bars[d.bars.length - 1];
                  return (
                    <Row key={d.id} grid={LIST_GRID}>
                      <div className="qx-cellmain">
                        {who ? <span className="qx-av" style={avatarStyle(who.name)}>{initials(who.name)}</span> : null}
                        <div className="qx-clip"><b>{who ? who.name : `No ${w.staff}`}</b><small>{w.byDesk ? w.place : d.group}</small></div>
                      </div>
                      <div className="qx-clip" style={{ fontSize: 12.5, fontWeight: 700 }}>{d.label}</div>
                      <div><span className={`ab-mini ${s === 'empty' ? 'empty' : s}-tone`}>{stateLabel(s)}</span></div>
                      <div className="qx-num">{d.waiting}</div>
                      <div className="qx-num">{last === undefined ? '—' : `${last} min`}</div>
                      <div className="qx-num">{d.done}{d.listed ? <u> of {d.listed}</u> : null}</div>
                    </Row>
                  );
                }} />
            </div>
          )}
        </div>

        {/* The people, where the reference has its assistant: one card, a sunken section per group. */}
        <aside className="ab-aside">
          <div className="qx-card ab-people">
            <div className="ab-peoplehead">
              <h3>{w.staffMany}<span className="qx-count">{people.length}</span></h3>
              <p>Drag someone onto a {w.desk.toLowerCase()}, or tap them and then the {w.desk.toLowerCase()}.</p>
            </div>
            <Well title="Available" note="Free to place" people={available} render={(p) => tile(p, true, p.note || 'Free now')} />
            <Well title={`${w.on} A ${w.desk}`} note="Drag to move" people={onDesk} render={(p) => tile(p, true, deskOf(p.id)?.label || '')} />
            <Well title="On A Break" people={onBreak} render={(p) => tile(p, false, p.note)} />
            <Well title="Not In Today" people={off} render={(p) => tile(p, false, p.note)} />
          </div>
        </aside>
      </div>
    </div>
  );
}

function Well({ title, note, people, render }: { title: string; note?: string; people: BoardPerson[]; render: (p: BoardPerson) => ReactElement }) {
  return (
    <section className="ab-well">
      <div className="ab-wellhead">
        <h4>{title}<span className="qx-count">{people.length}</span></h4>
        {note ? <small>{note}</small> : null}
      </div>
      {people.length ? <div className="ab-tiles">{people.map(render)}</div> : <div className="ab-none">Nobody right now.</div>}
    </section>
  );
}

/** One bar per half hour: the longest wait to be called, against the target. */
function Bars({ values, labels, target, cleared }: { values: number[]; labels: string[]; target: number | null; cleared?: boolean }) {
  if (!values.length) return <div className="ab-bars"><div className="ab-nobars">Nobody has waited here yet today.</div></div>;
  const top = Math.max((target || 0) * 2, ...values, 1);
  return (
    <div className="ab-bars">
      <div className="ab-barrow" role="img" aria-label={`Longest wait each half hour today; the latest is ${values[values.length - 1]} minutes`}>
        {target ? <i className="ab-target" style={{ bottom: `${(target / top) * 100}%` }} title={`Target ${target} min`} /> : null}
        {values.map((v, i) => (
          <span key={labels[i] || i} className={`${target && v > target ? 'over' : ''}${i === values.length - 1 && !cleared ? ' now' : ''}`}
            style={{ height: `${Math.max(6, (v / top) * 100)}%` }} title={`${labels[i] || ''} · ${v} min`} />
        ))}
      </div>
      <div className="ab-barlabels"><small>{labels[0]}</small><small>Now</small></div>
    </div>
  );
}
