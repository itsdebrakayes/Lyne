/**
 * Spotlight tour — the short "here's where things are" walkthrough.
 *
 * Deliberately NOT a product tour. Three to five steps, each pointing at one real
 * thing on the screen the person is already looking at, skippable from every
 * step, and it never runs twice unless asked for.
 *
 * Rules that shaped it:
 *  • It highlights REAL parts of the screen rather than drawing pictures of
 *    them, so it can never drift from the interface the way screenshots do.
 *  • A screen marks each place by name (tourSpots.ts). Looking for a styling
 *    class took the first match, which was one tile of a board, or another card.
 *  • A step whose place is not on the screen is left out, and comes in if it
 *    arrives: roles hide different things, and figures land at different times.
 *  • Escape skips, and skipping is remembered. Nobody should meet the same
 *    tour twice because they were busy the first time.
 *  • It is drawn on the page itself, not inside the dashboard. A parent that
 *    animates or blurs makes position: fixed count from that parent, and the
 *    highlight then lands beside the thing it names.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { lower, useSectorTerms, type SectorTerms } from '@/hooks/useSectorTerms';
import { useTimeout } from '@/lib/timing';
import { placeCard, type Box, type Side } from './placeCard';
import { findSpot, type TourSpot } from './tourSpots';
import './spotlight.css';

export type TourStep = {
  at: TourSpot;
  title: string;
  body: string;
  /** Preferred side; flips automatically when there is no room. */
  place?: Side;
};

const PAD = 8;
const EDGE = 4;
/** How long the first step's place may take to load before the tour starts without it. */
const FIRST_STEP_MS = 1500;

/** The highlight's box: a little larger than the place, never past the edge of the window. */
const ringAround = (r: DOMRect): Box => {
  const top = Math.max(r.top - PAD, EDGE), left = Math.max(r.left - PAD, EDGE);
  return {
    top, left,
    width: Math.max(0, Math.min(r.right + PAD, window.innerWidth - EDGE) - left),
    height: Math.max(0, Math.min(r.bottom + PAD, window.innerHeight - EDGE) - top),
  };
};

export type TourRole = 'executive' | 'manager' | 'supervisor' | 'line_staff';

export default function Spotlight({ role, onDone }: { role: TourRole; onDone: () => void }) {
  const terms = useSectorTerms();
  const steps = useMemo(() => toursIn(terms)[role], [role, terms]);
  /** Which steps have their place on the screen right now. */
  const [here, setHere] = useState<boolean[]>([]);
  const [waited, setWaited] = useState(false);
  const [wanted, setWanted] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const from = useRef<Box | null>(null);
  const [size, setSize] = useState({ width: 360, height: 0 });

  const live = steps.map((_, k) => k).filter((k) => here[k]);
  const i = live.find((k) => k >= wanted) ?? live[live.length - 1] ?? -1;
  const next = live.find((k) => k > i);
  const back = [...live].reverse().find((k) => k < i);

  /* Look at the screen frame by frame for as long as the tour is open: anything
     arriving above a step's place moves it without resizing it, sometimes off the
     bottom of the window, and no single event reports that. */
  useLayoutEffect(() => {
    let frame = 0;
    let top: number | null = null;
    const follow = () => {
      const found = steps.map((s) => Boolean(findSpot(s.at)));
      setHere((was) => (was.length === found.length && was.every((v, k) => v === found[k]) ? was : found));
      const place = i >= 0 ? findSpot(steps[i].at) : null;
      if (place && place.getBoundingClientRect().top !== top) {
        place.scrollIntoView({ block: 'nearest' });
        top = place.getBoundingClientRect().top;
      }
      const r = place?.getBoundingClientRect();
      const now = r ? ringAround(r) : null;
      setBox((was) => (was && now && (Object.keys(now) as Array<keyof Box>).every((k) => was[k] === now[k]) ? was : now));
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [steps, i]);

  useTimeout(() => setWaited(true), FIRST_STEP_MS);

  const step = (here[0] || waited || wanted > 0) && box ? steps[i] : undefined;
  const shown = Boolean(step);
  useLayoutEffect(() => {
    if (shown && card.current) setSize({ width: card.current.offsetWidth, height: card.current.offsetHeight });
  }, [shown, i]);

  /* The highlight glides from step to step and otherwise sits exactly on its place.
     A CSS transition would also ease every small move of the page under it, so the
     highlight trailed behind for as long as the page was settling. */
  useLayoutEffect(() => {
    const was = from.current;
    if (!shown || !was || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    ring.current?.animate([{ top: `${was.top}px`, left: `${was.left}px`, width: `${was.width}px`, height: `${was.height}px` }],
      { duration: 220, easing: 'cubic-bezier(.4, 0, .2, 1)' });
  }, [shown, i]);
  const goTo = (k: number) => { from.current = box; setWanted(k); };

  const finish = useCallback(() => onDone(), [onDone]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
      if (e.key === 'ArrowRight' && next !== undefined) goTo(next);
      if (e.key === 'ArrowLeft' && back !== undefined) goTo(back);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!step || !box) return null;

  const at = placeCard(box, size, { width: window.innerWidth, height: window.innerHeight }, step.place);
  const theme = document.querySelector<HTMLElement>('.qx-shell')?.dataset.theme;
  const last = next === undefined;

  return createPortal(
    <div className="sl" data-theme={theme} role="dialog" aria-label="Guided tour">
      {/* One element does the dimming AND the cutout — a huge spread shadow is
          cheaper and sharper than four positioned panels. */}
      <div ref={ring} className="sl-ring" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} />

      <div ref={card} className={`sl-card ${at.side ?? ''}`}
        style={{ top: at.top, left: at.left, '--arrow': `${at.arrow}px` } as CSSProperties}>
        <div className="sl-top">
          <span className="sl-count">Step {live.indexOf(i) + 1} of {live.length}</span>
          <button type="button" className="sl-x" onClick={finish} aria-label="Skip the tour"><X size={15} /></button>
        </div>
        <b>{step.title}</b>
        <p>{step.body}</p>
        <div className="sl-foot">
          <button type="button" className="sl-skip" onClick={finish}>Skip</button>
          <div className="sl-nav">
            {back !== undefined ? (
              <button type="button" className="sl-btn" onClick={() => goTo(back)}>
                <ChevronLeft size={15} />Back
              </button>
            ) : null}
            <button type="button" className="sl-btn primary"
              onClick={() => (next === undefined ? finish() : goTo(next))}>
              {last ? 'Finish' : 'Next'}{last ? null : <ChevronRight size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ── which tour a role gets ──
   A few places every role has, plus the thing that role actually does. */
const toursIn = (t: SectorTerms): Record<TourRole, TourStep[]> => {
  const court = t.sector === 'judiciary';
  const ask: TourStep = { at: 'ask', title: 'Ask Lyne', body: `Ask about today in plain words: who is waiting, which ${lower(t.service.one)} is behind, what has been dealt with.` };
  const account: TourStep = { at: 'account', title: 'Signing Out', body: 'Your account is here, and so is the way out. That is the whole tour. Replay it any time from Help & Support.' };
  return {
    executive: [
      { at: 'nav', title: 'Everything Lives Here', body: `Overview is the health of the whole ${lower(t.org)}. The tabs below it go deeper: ${lower(t.location.many)}, ${lower(t.manager.many)}, ${lower(t.service.many)} and the reports you can hand to others.` },
      { at: 'period', title: 'Choose Your Period', body: 'Every number on the page recomputes from this. Today for what is happening now, ninety days for a trend.', place: 'bottom' },
      { at: 'next', title: 'Do This Next', body: 'The one change that buys back the most waiting time, with the effect it should have. If you only act on one thing, act on this.' },
      ...(court ? [ask] : []),
      account,
    ],
    manager: [
      { at: 'nav', title: `Your ${t.location.one}, Tab By Tab`, body: `Overview is the floor right now. The tabs below it are where you move ${lower(t.staff.many)} and see which line is building.` },
      { at: 'next', title: 'Do This Next', body: 'The single change that would help most in the next hour, and roughly what it is worth.' },
      { at: 'line-now', title: 'How Many Are Waiting', body: `A live count for your ${lower(t.location.one)}, wherever you are in the app.` },
      ask,
      account,
    ],
    supervisor: court ? [
      { at: 'nav', title: `Your ${t.section.one}, Tab By Tab`, body: `The first tab is your ${lower(t.counter.many)} right now. The ones below it are the lists, the matters and your ${lower(t.staff.many)}.` },
      { at: 'next', title: 'Do This Next', body: `The ${lower(t.counter.one)} that needs someone most, and how many are waiting there.` },
      { at: 'tab-desks', title: 'Who Sits Where', body: `Put a ${lower(t.staff.one)} in each ${lower(t.counter.one)}. Changes save as you make them.` },
      ask,
      account,
    ] : [
      { at: 'people', title: 'Who Is Free', body: 'Everyone here today who is not on a desk. Green is free to cover. Amber is on a break.' },
      { at: 'desks', title: 'The Desks', body: 'Tap someone, then tap a desk, or drag them onto it. Tapping a desk that has someone on it takes them off. Changes save as you make them.' },
      { at: 'tab-desks', title: 'The Full Board', body: 'Every desk and everyone on shift at once, for planning the day. The screen you are on is the glance version.' },
      account,
    ],
    line_staff: court ? [
      { at: 'nav', title: `Your ${t.counter.one}, Tab By Tab`, body: `${t.counter.one} is where you call each matter and record how it ended. Bench List is every matter listed today, in order.` },
      { at: 'ticket', title: 'The Matter In Front Of You', body: `The matter you have called, or the next one when your ${lower(t.counter.one)} is free. Dashes mean nobody is waiting.` },
      { at: 'timers', title: 'Your List Today', body: 'Who is here and who has not arrived. Once you call a matter, this counts how long since the call.' },
      { at: 'actions', title: 'What You Can Do', body: 'The big button is always the next thing: call a matter, bring it into court, or record how it ended.' },
      account,
    ] : [
      { at: 'ticket', title: 'The Ticket In Front Of You', body: 'Who you have called, or who is next when your window is free. Dashes mean nobody is waiting.' },
      { at: 'clock-in', title: 'Clock In First', body: 'Your window opens when you clock in. Replay this tour then to see the rest of it.' },
      { at: 'timers', title: 'Your Timers', body: 'How long since you called them. Five minutes after a call, you can mark a no-show.' },
      { at: 'code', title: 'Check Their Code', body: `The ${lower(t.visitor.one)} has a six-character code on their phone or ticket. Type it straight through. The boxes move on by themselves.` },
      { at: 'actions', title: 'What You Can Do', body: 'The big button is always the next thing: call someone, start once you have checked their code, or finish. Recall alerts someone you have already called again.' },
      account,
    ],
  };
};
