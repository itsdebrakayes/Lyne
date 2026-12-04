/**
 * anomalyWords — one operational anomaly, said in the organisation's own words.
 *
 * detect_operational_anomalies.py publishes facts: which measure broke from its
 * normal (`metric_key`), its `value` and `expected` figure, the `date`, how far
 * out (`z_score`) and the `branch_name`. Every screen that shows an anomaly
 * words it here, from those facts and the tenant's terms, so a court reads
 * "appearances" and "this court's normal" where a tax office reads "visits"
 * and "this branch's normal".
 *
 * With government terms every string is the one the model wrote itself before
 * this file existed (`title`, `message`, `sigma_label`), character for
 * character. The model still sends those for admin builds released before
 * 4 Dec 2026. A row with no `metric_key` was written before the model sent
 * one, and its own text is shown until the worker next runs.
 */
import { deskIsLine, lower, type SectorTerms } from '@/hooks/useSectorTerms';

export type AnomalyWords = {
  /** "Cross Roads: Wait Time Is Higher Than Usual" */
  title: string;
  /** "Kingston - Cross Roads: the average wait yesterday was 41 minutes, against a normal 22 minutes. That is 19 minutes longer than usual." */
  sentence: string;
  /** "2.3 sigma from this branch's normal" */
  sigma: string;
  /** The measure on its own, as a heading names it: "Wait Time". */
  label: string;
  /** Which way the figure moved against its normal. */
  arrow: 'up' | 'down';
};

type Measure = {
  /** "{place}: {label} Is Higher Than Usual" */
  label: string;
  /** "{place}: {subject} yesterday was …" */
  subject: string;
  unit: '' | '%' | ' minutes';
  /** How the gap reads when the figure is above, and below, its normal. */
  up: string;
  down: string;
};

function measure(key: unknown, t: SectorTerms): Measure | null {
  switch (key) {
    case 'avg_wait':
      return { label: 'Wait Time', subject: 'the average wait', unit: ' minutes', up: 'longer than usual', down: 'shorter than usual' };
    case 'avg_service':
      /* Where the courtroom is both the desk and the line there is no counter
         to be at: the time runs from being called, as the Court
         Administrator's Targets row says it. */
      return deskIsLine(t)
        ? { label: 'Time Once Called', subject: `the time each ${lower(t.visit.one)} took once called`, unit: ' minutes', up: 'longer than usual', down: 'quicker than usual' }
        : { label: 'Service Time', subject: `the time each ${lower(t.visit.one)} took at the ${lower(t.counter.one)}`, unit: ' minutes', up: 'longer than usual', down: 'quicker than usual' };
    case 'no_show_rate':
      /* A court's rate and count share one label, "Did Not Attend". It reads
         as a heading but cannot follow "the", so it is said as a share of the
         people instead. */
      return t.noShow.rate !== t.noShow.many
        ? { label: t.noShow.rate, subject: `the ${lower(t.noShow.rate)}`, unit: '%', up: 'higher than usual', down: 'lower than usual' }
        : { label: `Share Who ${t.noShow.many}`, subject: `the share of ${lower(t.visitor.many)} who ${lower(t.noShow.many)}`, unit: '%', up: 'higher than usual', down: 'lower than usual' };
    case 'volume':
      return { label: `${t.visit.one} Volume`, subject: `the number of people ${lower(t.served)}`, unit: '', up: 'more people than usual', down: 'fewer people than usual' };
    case 'completion_rate':
      return { label: 'Completion Rate', subject: `the share of ${lower(t.visit.many)} completed`, unit: '%', up: 'higher than usual', down: 'lower than usual' };
    default:
      return null;
  }
}

/* The model wrote these figures with Python's format(), which settles an exact
   half on the even digit (20.5 minutes reads "20"); toFixed rounds it up. The
   same rule here keeps a government sentence exactly as it was. */
function fixed(v: number, decimals: number): string {
  const exact = v.toFixed(decimals + 20);
  const next = exact.length - 20;
  const tie = exact[next] === '5' && /^0+$/.test(exact.slice(next + 1));
  if (!tie) return v.toFixed(decimals);
  const last = exact.slice(0, next).replace(/\.$/, '').slice(-1);
  return Number(last) % 2 === 0 ? Number(exact.slice(0, next)).toFixed(decimals) : v.toFixed(decimals);
}

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });

/** "Last Thursday" beats "2026-07-23" for someone reading an alert. */
function whenSaid(iso: string, today: Date): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return iso;
  const day = new Date(y, m - 1, d);
  const ago = Math.round((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.UTC(y, m - 1, d)) / 86_400_000);
  if (ago <= 0) return 'today';
  if (ago === 1) return 'yesterday';
  if (ago < 7) return `on ${WEEKDAY.format(day)}`;
  if (ago < 14) return `last ${WEEKDAY.format(day)}`;
  return `on ${DAY_MONTH.format(day)}`;
}

export function anomalyWords(a: any, t: SectorTerms, today: Date = new Date()): AnomalyWords {
  const m = measure(a?.metric_key, t);
  const value = Number(a?.value);
  const expected = Number(a?.expected);
  const z = Number(a?.z_score);
  const place = String(a?.branch_name || '');
  if (!m || !place || ![value, expected, z].every(Number.isFinite)) {
    return {
      title: String(a?.title || place),
      sentence: String(a?.message || ''),
      sigma: String(a?.sigma_label || ''),
      label: String(a?.metric || ''),
      arrow: value < expected ? 'down' : 'up',
    };
  }

  const fmt = (v: number) => `${fixed(v, m.unit === '%' ? 1 : 0)}${m.unit}`;
  const short = place.split(' - ').pop()?.trim() || place;
  return {
    title: `${short}: ${m.label} Is ${z > 0 ? 'Higher' : 'Lower'} Than Usual`,
    sentence: `${place}: ${m.subject} ${whenSaid(String(a.date ?? ''), today)} was ${fmt(value)}, `
      + `against a normal ${fmt(expected)}. That is ${fmt(Math.abs(value - expected))} ${value > expected ? m.up : m.down}.`,
    sigma: `${fixed(Math.abs(z), 1)} sigma from this ${lower(t.location.one)}'s normal`,
    label: m.label,
    arrow: value < expected ? 'down' : 'up',
  };
}
