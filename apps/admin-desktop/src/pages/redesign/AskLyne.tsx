/**
 * Ask Lyne (dev-only mock), from "Ask Gauge about JustUs": a question box,
 * suggested questions, what Lyne knows, and how well it knows each area.
 * Opens as a panel over any screen; the answers here are invented.
 */
import { useEffect, useState } from 'react';
import { ArrowUp, ChevronRight, ListChecks, X } from 'lucide-react';
import { LyneMascot } from './LyneMascot';
import { COURT } from './mockCourt';

const ANSWERS: Record<string, { text: string; from: string[] }> = {
  'Which courtroom is furthest behind?': {
    text: 'Court No. 20. The longest wait there is 128 minutes against the 45 minute target, and 3 court users are still waiting. Jermaine Kilbride is in it; Katrina Bennett and Alex Williams are free if you want to open a second list.',
    from: ['Today\'s Lists', 'Clerk Assignment'],
  },
  'Why were matters adjourned this week?': {
    text: '11 matters were adjourned since Monday. 4 for a witness absent, 3 for an attorney absent, 2 because the court user did not attend, and 2 because the file was not ready. The witness ones are all in Court No. 9.',
    from: ['Outcomes Since Monday', 'Adjournment Reasons'],
  },
  'Who has waited longest today?': {
    text: 'A court user for HCC2026CR0412 in Court No. 20 checked in at 11:52 AM and has waited 128 minutes. They are next on that list.',
    from: ['Check-Ins Today'],
  },
};

const COVERAGE: Array<[string, 'Good' | 'Thin' | 'None Yet']> = [
  ['Today\'s lists and check-ins', 'Good'],
  ['Outcomes and adjournment reasons', 'Good'],
  ['What court users must bring', 'Thin'],
  ['Filings from the court system', 'None Yet'],
];

export function AskLyne({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const ask = (text: string) => { setAsked(text); setQ(''); };
  const answer = asked ? ANSWERS[asked] : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="rd-askscrim" onClick={onClose}>
      <aside className="rd-ask" onClick={(e) => e.stopPropagation()} aria-label="Ask Lyne">
        <div className="rd-askhead">
          <LyneMascot size={44} />
          <h3>Ask Lyne about {COURT}</h3>
          <button type="button" className="rd-x" onClick={onClose} aria-label="Close"><X /></button>
        </div>
        <form className="rd-askbox" onSubmit={(e) => { e.preventDefault(); if (q.trim()) ask(q.trim()); }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask a question" />
          <button type="submit" aria-label="Ask"><ArrowUp /></button>
        </form>
        <div className="rd-suggest">
          {Object.keys(ANSWERS).map((s) => <button key={s} type="button" onClick={() => ask(s)}>{s}</button>)}
        </div>
        {asked ? (
          <div className="rd-answer">
            <b>{asked}</b>
            <p>{answer ? answer.text : 'In the finished app Lyne answers this from the court\'s own lists and outcomes. This preview only knows the three suggested questions.'}</p>
            {answer ? <div className="rd-from">{answer.from.map((f) => <span key={f} className="qx-tag">{f}</span>)}</div> : null}
          </div>
        ) : null}
        <div className="rd-eb">What Lyne Knows</div>
        <button type="button" className="rd-knows"><ListChecks /><span><b>52 matters</b> on today's lists, <b>6 courtrooms</b> sitting, and every outcome since 2 November</span><ChevronRight /></button>
        <div className="rd-eb">Coverage By Area</div>
        {COVERAGE.map(([a, c]) => (
          <div key={a} className="rd-cov"><span>{a}</span><span className={`rd-pill ${c === 'Good' ? 'ok' : c === 'Thin' ? 'warn' : ''}`}>{c}</span></div>
        ))}
      </aside>
    </div>
  );
}
