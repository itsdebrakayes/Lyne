/**
 * Lines & Tickets: everyone in the branch's lines right now, one row each, with
 * the lines down the side. "Finished Today" is the same table for tickets that
 * have ended, and "How Each Line Did" is the per-line summary for the period.
 */
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ListOrdered, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Card, Table, Row, Status, InlineSearch } from '@/design/ui';
import { Seg } from './ExecTabsQX';
import { TICKET_WORD, type LineTicket, type TicketState } from './lineTickets';

type Line = { id: string; name: string; waiting: number };

const STATUS_KIND: Record<TicketState, 'open' | 'busy' | 'soon' | 'closed' | 'free' | 'neutral'> = {
  serving: 'open', called: 'free', transferred: 'free', waiting: 'neutral', noanswer: 'busy',
  served: 'open', noshow: 'busy', left: 'soon', cancelled: 'neutral',
};

const LIVE_FILTERS: Array<[TicketState | 'all', string]> = [
  ['all', 'All'], ['waiting', 'Waiting'], ['called', 'Called'], ['serving', 'Being Served'],
  ['transferred', 'Transferred In'], ['noanswer', 'No Answer'],
];
const DONE_FILTERS: Array<[TicketState | 'all', string]> = [
  ['all', 'All'], ['served', 'Served'], ['noshow', 'No-Show'], ['left', 'Left The Line'], ['cancelled', 'Cancelled'],
];

const LIVE_GRID = '92px minmax(0,2fr) minmax(0,1.3fr) 86px minmax(0,1fr) 150px';
const DONE_GRID = '92px minmax(0,2fr) minmax(0,1.3fr) 86px minmax(0,0.9fr) 140px 84px';
const PAGE = 40;

export function LinesTickets({ lines, tickets, loaded, summary }: {
  lines: Line[]; tickets: LineTicket[]; loaded: boolean; summary: ReactNode;
}) {
  const [view, setView] = useState<'live' | 'done' | 'lines'>('live');
  const [lineId, setLineId] = useState<string>('all');
  const [filter, setFilter] = useState<TicketState | 'all'>('all');
  const [q, setQ] = useState('');
  const [showLines, setShowLines] = useState(true);
  const [more, setMore] = useState(false);

  const live = useMemo(() => tickets.filter((t) => t.live).sort((a, b) => a.joinedAt - b.joinedAt), [tickets]);
  const done = useMemo(() => tickets.filter((t) => !t.live).sort((a, b) => b.joinedAt - a.joinedAt), [tickets]);
  const pool = view === 'done' ? done : live;
  const inLine = lineId === 'all' ? pool : pool.filter((t) => t.lineId === lineId);
  const needle = q.trim().toLowerCase();
  const searched = needle
    ? inLine.filter((t) => `${t.number} ${t.person} ${t.line}`.toLowerCase().includes(needle))
    : inLine;
  const shown = filter === 'all' ? searched : searched.filter((t) => t.state === filter);
  const page = more ? shown : shown.slice(0, PAGE);
  const filters = view === 'done' ? DONE_FILTERS : LIVE_FILTERS;
  const countOf = (f: TicketState | 'all') => (f === 'all' ? searched.length : searched.filter((t) => t.state === f).length);

  const lineCount = (id: string) => {
    if (!loaded) return id === 'all' ? lines.reduce((t, l) => t + l.waiting, 0) : lines.find((l) => l.id === id)?.waiting ?? 0;
    return id === 'all' ? pool.length : pool.filter((t) => t.lineId === id).length;
  };
  const pick = (next: 'live' | 'done' | 'lines') => { setView(next); setFilter('all'); setMore(false); };
  const lineName = lineId === 'all' ? 'every line' : lines.find((l) => l.id === lineId)?.name ?? 'this line';

  const person = (t: LineTicket) => (
    <div className="qx-cellmain">
      <div style={{ minWidth: 0 }}>
        <b>{t.person}{t.from ? <span className="qx-count">{t.from}</span> : null}</b>
        <small>{t.how}</small>
      </div>
    </div>
  );

  return (
    <div className="qx-grid">
      <div className="s12 qx-lt-tabs">
        <Seg value={view} onChange={pick} options={[
          ['live', `Live Tickets · ${live.length}`],
          ['done', `Finished Today · ${done.length}`],
          ['lines', 'How Each Line Did'],
        ]} />
      </div>

      {view === 'lines' ? <div className="s12">{summary}</div> : (
        <div className={`s12 qx-lt${showLines ? '' : ' no-lines'}`}>
          {showLines ? (
            <Card title="Lines" tools={
              <button type="button" className="qx-btn ghost" aria-label="Hide the lines" onClick={() => setShowLines(false)}><PanelLeftClose /></button>
            }>
              <div className="qx-linelist">
                <button type="button" className={lineId === 'all' ? 'on' : ''} onClick={() => setLineId('all')}>
                  <ListOrdered size={14} />All Lines<b>{lineCount('all')}</b>
                </button>
                {lines.map((l) => (
                  <button key={l.id} type="button" className={lineId === l.id ? 'on' : ''} onClick={() => setLineId(l.id)}>
                    <ListOrdered size={14} />{l.name}<b>{lineCount(l.id)}</b>
                  </button>
                ))}
              </div>
            </Card>
          ) : null}

          <Card>
            <div className="qx-lt-bar">
              {!showLines ? (
                <button type="button" className="qx-btn ghost" onClick={() => setShowLines(true)}><PanelLeftOpen />Lines</button>
              ) : null}
              <small>Status</small>
              <div className="qx-fchips" role="group" aria-label="Status">
                {filters.map(([k, label]) => {
                  const n = countOf(k);
                  return (
                    <button key={k} type="button" aria-pressed={filter === k}
                      className={`qx-fchip${filter === k ? ' on' : k === 'noanswer' && n ? ' bad' : ''}`}
                      onClick={() => setFilter(k)}>{label}<b>{n}</b></button>
                  );
                })}
              </div>
              {filter !== 'all' || q ? (
                <button type="button" className="qx-btn ghost qx-lt-clear" onClick={() => { setFilter('all'); setQ(''); }}>Clear Filter</button>
              ) : null}
            </div>
            <div className="qx-lt-search">
              <InlineSearch value={q} onChange={setQ} placeholder="Search this table: ticket, name or line" />
            </div>

            {view === 'live' ? (
              <Table grid={LIVE_GRID} columns={['Ticket', 'Person', 'Line', 'Waited', 'Window', 'Status']} items={page}
                empty={!loaded ? 'Loading the lines…' : q || filter !== 'all' ? 'Nobody matches this filter.' : `Nobody is in ${lineName} right now.`}
                renderRow={(t) => (
                  <Row key={t.id} grid={LIVE_GRID}>
                    <div className="qx-mono">{t.number}</div>
                    {person(t)}
                    <div>{t.line}</div>
                    <div className="qx-num">{t.waited}<u> min</u></div>
                    <div>{t.where}</div>
                    <div><Status kind={STATUS_KIND[t.state]}>{TICKET_WORD[t.state]}</Status></div>
                  </Row>
                )} />
            ) : (
              <Table grid={DONE_GRID} columns={['Ticket', 'Person', 'Line', 'Waited', 'Window', 'Outcome', 'Ended']} items={page}
                empty={!loaded ? 'Loading the lines…' : q || filter !== 'all' ? 'Nobody matches this filter.' : `Nobody has finished in ${lineName} yet today.`}
                renderRow={(t) => (
                  <Row key={t.id} grid={DONE_GRID}>
                    <div className="qx-mono">{t.number}</div>
                    {person(t)}
                    <div>{t.line}</div>
                    <div className="qx-num">{t.waited}<u> min</u></div>
                    <div>{t.where}</div>
                    <div><Status kind={STATUS_KIND[t.state]}>{TICKET_WORD[t.state]}</Status></div>
                    <div className="qx-num">{t.doneAt ?? '—'}</div>
                  </Row>
                )} />
            )}

            {shown.length ? (
              <div className="qx-tixfoot">
                <span>Showing {page.length} of {shown.length}{view === 'live' ? ' in line, oldest first' : ' finished today, latest first'}</span>
                {shown.length > PAGE ? (
                  <button type="button" className="qx-btn ghost" onClick={() => setMore((m) => !m)}>{more ? 'Show Fewer' : 'Show Everyone'}</button>
                ) : null}
              </div>
            ) : null}
          </Card>
        </div>
      )}
    </div>
  );
}
