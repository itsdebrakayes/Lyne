/**
 * AskLyne — questions about the court, answered from its own data.
 *
 * Every answer is worked out here from the same feeds the court screens read:
 * the courtrooms sitting now (/hearings/floor), the last seven days' outcomes
 * (/hearings/stats) and the last thirty days' matters (/hearings/history).
 * Lyne recognises a fixed set of questions; anything else gets the list of
 * what it can answer, never a guess.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUp, ListChecks, MessageCircle, X } from 'lucide-react';
import api from '@/lib/apiClient';
import { titleCase } from '@/dashboard/insights';
import { lower, useSectorTerms, type SectorTerms } from '@/hooks/useSectorTerms';
import { HISTORY_ROWS, addDays, mins, todayISO } from './courtFormat';
import type { HistoryRow } from './CourtMatters';
import { spot } from '@/components/tourSpots';
import './ask-lyne.css';

type Room = {
  room: string; line: string; shared_line: boolean; listed: number; arrived: number; waiting: number; in_court: number; dealt_with: number;
  not_arrived: number; longest_wait_minutes: number | null;
};
type Floor = { totals: { courtrooms: number; listed: number; waiting: number; dealt_with: number; not_arrived: number; longest_wait_minutes: number }; lines: Room[]; rooms: Room[] };
type Stats = {
  outcomes: { disposed: number; continued: number; adjourned: number; stood_down: number };
  hearing_date_certainty: number | null;
  adjournment_reasons: Array<{ reason: string; label: string; count: number }>;
};
type Standard = { minimum: number; target: number };
type Answer = { text: string; from: string[] };
type Data = { floor?: Floor; stats?: Stats; history?: HistoryRow[]; standard?: Standard; terms: SectorTerms };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const QUESTIONS: Array<{ ask: string; words: RegExp; answer: (d: Data) => Answer | null }> = [
  {
    ask: 'Which courtroom is furthest behind?',
    words: /behind|furthest|slow|late|busiest/,
    answer: ({ floor, terms }) => {
      if (!floor) return null;
      const room = [...floor.lines].sort((a, b) => (b.longest_wait_minutes ?? -1) - (a.longest_wait_minutes ?? -1) || b.waiting - a.waiting)[0];
      if (!room || !room.waiting) {
        return { text: `No courtroom has anyone waiting right now. ${floor.totals.dealt_with} of ${plural(floor.totals.listed, 'matter', 'matters')} dealt with across ${plural(floor.totals.courtrooms, 'courtroom', 'courtrooms')} today.`, from: ['Courtrooms Now'] };
      }
      if (room.shared_line) {
        const slowest = floor.rooms.filter((r) => r.shared_line && r.line === room.line).sort((a, b) => a.dealt_with - b.dealt_with)[0];
        return {
          text: `Every courtroom calls from the ${room.line} line, so the wait is shared: ${plural(room.waiting, lower(terms.visitor.one), lower(terms.visitor.many))} waiting, the longest for ${mins(room.longest_wait_minutes)}.${slowest ? ` ${slowest.room} has dealt with the fewest so far (${slowest.dealt_with}).` : ''}`,
          from: ['Courtrooms Now'],
        };
      }
      return {
        text: `${room.room}. ${plural(room.waiting, lower(terms.visitor.one), lower(terms.visitor.many))} waiting there, the longest for ${mins(room.longest_wait_minutes)}, and ${room.dealt_with} of ${plural(room.listed, 'matter', 'matters')} dealt with so far.`,
        from: ['Courtrooms Now'],
      };
    },
  },
  {
    ask: 'Why were matters adjourned this week?',
    words: /adjourn|why|reason/,
    answer: ({ stats }) => {
      if (!stats) return null;
      const n = stats.outcomes.adjourned;
      if (!n) return { text: 'No matter was adjourned in the last 7 days.', from: ['Outcomes, Last 7 Days'] };
      const top = stats.adjournment_reasons.slice(0, 3).map((r) => `${r.count} for ${titleCase(r.label)}`);
      return { text: `${plural(n, 'matter was', 'matters were')} adjourned in the last 7 days: ${top.join(', ')}${stats.adjournment_reasons.length > 3 ? ', and the rest for other reasons' : ''}.`, from: ['Outcomes, Last 7 Days', 'Adjournment Reasons'] };
    },
  },
  {
    ask: 'Who has waited longest today?',
    words: /longest|waited|waiting|wait/,
    answer: ({ floor, terms }) => {
      if (!floor) return null;
      const room = floor.lines.find((r) => r.longest_wait_minutes === floor.totals.longest_wait_minutes && r.waiting);
      if (!room) return { text: `Nobody is waiting to be called right now.`, from: ['Courtrooms Now'] };
      return room.shared_line
        ? { text: `A ${lower(terms.visitor.one)} on the ${room.line} line has waited ${mins(room.longest_wait_minutes)}. ${plural(room.waiting, 'person is', 'people are')} waiting for the next free courtroom.`, from: ['Courtrooms Now'] }
        : { text: `A ${lower(terms.visitor.one)} in ${room.room} has waited ${mins(room.longest_wait_minutes)}. ${plural(room.waiting, 'person is', 'people are')} waiting in that courtroom.`, from: ['Courtrooms Now'] };
    },
  },
  {
    ask: 'Are we meeting hearing date certainty?',
    words: /certainty|went ahead|standard|target|meeting/,
    answer: ({ stats, standard }) => {
      if (!stats) return null;
      const c = stats.hearing_date_certainty;
      if (c === null) return { text: 'No hearing was due to go ahead in the last 7 days, so there is nothing to measure yet.', from: ['Outcomes, Last 7 Days'] };
      const went = stats.outcomes.disposed + stats.outcomes.continued;
      const due = went + stats.outcomes.adjourned;
      const against = standard
        ? c >= standard.target ? `above the ${standard.target}% target` : c >= standard.minimum ? `above the ${standard.minimum}% minimum, short of the ${standard.target}% target` : `below the ${standard.minimum}% minimum`
        : '';
      return { text: `${c}% over the last 7 days${against ? `, ${against}` : ''}. ${went} of ${plural(due, 'hearing', 'hearings')} due went ahead.`, from: ['Outcomes, Last 7 Days'] };
    },
  },
  {
    ask: 'Which matters keep coming back?',
    words: /again|keep|back|return|repeat|twice/,
    answer: ({ history }) => {
      if (!history) return null;
      const seen = new Set<string>();
      const again = history.filter((r) => {
        if (!r.reference_key || seen.has(r.reference_key)) return false;
        seen.add(r.reference_key);
        return r.earlier_adjourned + (r.outcome === 'adjourned' ? 1 : 0) >= 2;
      });
      if (!again.length) return { text: 'No matter has been adjourned twice or more in the last 30 days.', from: ['Matters, Last 30 Days'] };
      const named = again.slice(0, 4).map((r) => `${r.reference} (${r.room})`).join(', ');
      return { text: `${plural(again.length, 'matter has', 'matters have')} been adjourned twice or more: ${named}${again.length > 4 ? ' and more' : ''}. Matters has the full list, and a watch list can follow them.`, from: ['Matters, Last 30 Days'] };
    },
  },
  {
    ask: 'Who has not arrived yet?',
    words: /arriv|absent|not here|no.?show|missing|checked in/,
    answer: ({ floor }) => {
      if (!floor) return null;
      if (!floor.totals.not_arrived) return { text: 'Someone has checked in for every matter on today\'s lists.', from: ['Courtrooms Now'] };
      const most = [...floor.lines].sort((a, b) => b.not_arrived - a.not_arrived)[0];
      return { text: `${plural(floor.totals.not_arrived, 'matter', 'matters')} on today's lists ${floor.totals.not_arrived === 1 ? 'has' : 'have'} nobody checked in yet, the most in ${most.room} (${most.not_arrived}).`, from: ['Courtrooms Now'] };
    },
  },
];

const CANNOT = `Lyne answers from today's lists and the court's own outcomes, and does not guess. It can tell you which courtroom is furthest behind, the longest wait, why matters were adjourned, hearing date certainty, which matters keep coming back, and who has not arrived.`;

export function AskLyne({ businessId, branchId, scopeName, theme, onClose }: {
  businessId?: string | null; branchId?: string | null; scopeName: string; theme: 'light' | 'dark'; onClose: () => void;
}) {
  const terms = useSectorTerms();
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const on = Boolean(businessId);
  const today = todayISO();
  const branch = branchId ? `&branch_id=${branchId}` : '';
  const floor = useQuery({ queryKey: ['ask-floor', businessId, branchId], queryFn: () => api.get<Floor>(`/hearings/floor?business_id=${businessId}${branch}`), enabled: on, refetchInterval: 30_000 });
  const stats = useQuery({ queryKey: ['ask-stats', businessId, branchId, today], queryFn: () => api.get<Stats>(`/hearings/stats?business_id=${businessId}&from=${addDays(today, -6)}&to=${today}${branch}`), enabled: on });
  const history = useQuery({ queryKey: ['court-history', businessId, branchId, null, '30'], queryFn: () => api.get<HistoryRow[]>(`/hearings/history?business_id=${businessId}&days=30${branch}`), enabled: on });
  const standard = useQuery({
    queryKey: ['hearing-standards'],
    queryFn: () => api.get<{ standards: { hearing_date_certainty: Standard } }>('/hearings/terms').then((r) => r.standards),
    staleTime: 3_600_000,
  });
  const data: Data = { floor: floor.data, stats: stats.data, history: history.data, standard: standard.data?.hearing_date_certainty, terms };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const match = asked ? QUESTIONS.find((x) => x.ask === asked) || QUESTIONS.find((x) => x.words.test(asked.toLowerCase())) : null;
  const answer = match ? match.answer(data) : null;
  const loading = Boolean(match) && !answer && (floor.isLoading || stats.isLoading || history.isLoading);
  const failed = Boolean(match) && !answer && !loading;
  const ask = (text: string) => { setAsked(text); setQ(''); };

  const outcomes30 = history.data?.length ?? 0;
  const coverage: Array<[string, string, 'ok' | 'warn' | '']> = [
    ['Today\'s courtrooms and waits', floor.data ? (floor.data.rooms.length ? 'Good' : 'None Sitting Today') : '—', floor.data?.rooms.length ? 'ok' : 'warn'],
    ['Outcomes and adjournment reasons', stats.data ? (Object.values(stats.data.outcomes).some(Boolean) ? 'Good' : 'None Yet') : '—', stats.data && Object.values(stats.data.outcomes).some(Boolean) ? 'ok' : 'warn'],
    ['Matters that keep coming back', history.data ? (outcomes30 ? 'Good' : 'None Yet') : '—', outcomes30 ? 'ok' : 'warn'],
    ['Filings from the court\'s case system', 'Not Connected', ''],
  ];

  return (
    <div className="qx ask-overlay" data-theme={theme}>
      <div className="ask-scrim" onClick={onClose}>
        <aside className="ask-panel" onClick={(e) => e.stopPropagation()} aria-label="Ask Lyne">
          <div className="ask-head">
            <span className="ask-logo"><img src="/lyne-symbol-white.svg" alt="" /></span>
            <h3>Ask Lyne about {scopeName}</h3>
            <button type="button" className="ask-x" onClick={onClose} aria-label="Close"><X /></button>
          </div>
          <form className="ask-box" onSubmit={(e) => { e.preventDefault(); if (q.trim()) ask(q.trim()); }}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask a question" aria-label="Ask a question" autoFocus />
            <button type="submit" aria-label="Ask" disabled={!q.trim()}><ArrowUp /></button>
          </form>
          <div className="ask-suggest">
            {QUESTIONS.slice(0, 4).map((s) => <button key={s.ask} type="button" onClick={() => ask(s.ask)}>{s.ask}</button>)}
          </div>
          {asked ? (
            <div className="ask-answer" aria-live="polite">
              <b>{asked}</b>
              <p>{answer ? answer.text : loading ? 'Looking…' : failed ? 'That did not load. Check the connection and ask again.' : CANNOT}</p>
              {answer ? <div className="ask-from">{answer.from.map((f) => <span key={f} className="qx-tag">{f}</span>)}</div> : null}
            </div>
          ) : null}
          <div className="ask-eb">What Lyne Knows</div>
          <div className="ask-knows">
            <ListChecks />
            <span>
              {floor.data ? <><b>{plural(floor.data.totals.listed, 'matter', 'matters')}</b> on today's lists, <b>{plural(floor.data.totals.courtrooms, 'courtroom', 'courtrooms')}</b> sitting, </> : null}
              and <b>{outcomes30 >= HISTORY_ROWS ? `over ${HISTORY_ROWS.toLocaleString()} outcomes` : plural(outcomes30, 'outcome', 'outcomes')}</b> recorded in the last 30 days
            </span>
          </div>
          <div className="ask-eb">Coverage By Area</div>
          {coverage.map(([area, word, tone]) => (
            <div key={area} className="ask-cov"><span>{area}</span><span className={`ask-pill ${tone}`}>{word}</span></div>
          ))}
        </aside>
      </div>
    </div>
  );
}

/** The rail card on a court dashboard: where Ask Lyne lives. */
export function AskLyneCard({ onAsk }: { onAsk: () => void }) {
  return (
    <div className="qx-railcard ask-rail" {...spot('ask')}>
      <small>Your Assistant</small>
      <b>Ask Lyne</b>
      <p>Questions about today's lists, in plain words.</p>
      <button type="button" onClick={onAsk}><MessageCircle size={13} />Ask Lyne</button>
    </div>
  );
}

/** The same, from the page head. */
export function AskLyneButton({ onAsk }: { onAsk: () => void }) {
  return <button type="button" className="qx-btn ghost" onClick={onAsk}><MessageCircle size={14} />Ask Lyne</button>;
}
