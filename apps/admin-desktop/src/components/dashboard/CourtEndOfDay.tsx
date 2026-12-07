/**
 * CourtEndOfDay — the court's day on one page, for the Court Administrator and
 * the Division: what was listed, who came, how every matter ended and why,
 * and what each courtroom did.
 *
 * Nothing here is counted twice or counted differently: the figures come from
 * the feeds the other court screens read. Totals and who is still waiting are
 * the floor (/hearings/floor, as on Courtrooms), outcomes, reasons and the wait
 * are today's statistics (/hearings/stats, as on Statistics), and each
 * courtroom's matters are today's rows of /hearings/history (as on Matters).
 * Both waits count every matter called today, the one before the court too:
 * the day's from the statistics, each courtroom's from the floor.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Clock, Printer, Timer, UserX } from 'lucide-react';
import api from '@/lib/apiClient';
import { titleCase } from '@/dashboard/insights';
import { Card, Note, Row, Stat, Table, avatarStyle } from '@/design/ui';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';
import { useHistory } from './CourtMatters';
import { mins, todayISO } from './courtFormat';
import { useCourtFloor } from './useCourtFloor';

type Stats = {
  outcomes: { disposed: number; continued: number; adjourned: number; stood_down: number };
  hearing_date_certainty: number | null;
  adjournment_reasons: Array<{ reason: string; label: string; group: string; count: number }>;
  wait_to_call: { average_minutes: number | null; by_room_day: Array<{ called: number }> };
};
type RoomDay = { room: string; clerk: string | null; dealt: number; disposed: number; continued: number; adjourned: number; waited: number | null };

const ROOM_GRID = 'minmax(0,1.5fr) minmax(0,1.4fr) 92px 92px 92px 92px 110px';
const roomCode = (name: string) => name.match(/\d+/)?.[0] ?? name.slice(0, 2).toUpperCase();

export function CourtEndOfDay({ businessId, branchId }: { businessId: string; branchId?: string | null }) {
  const terms = useSectorTerms();
  const today = todayISO();
  const scope = `business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`;
  const floor = useCourtFloor(businessId, branchId);
  const stats = useQuery({
    queryKey: ['court-stats', businessId, branchId, today, today],
    queryFn: () => api.get<Stats>(`/hearings/stats?${scope}&from=${today}&to=${today}`),
    refetchInterval: 60_000,
  });
  const history = useHistory(businessId, branchId, null, '1');

  const t = floor.data?.totals;
  const s = stats.data;
  const rows = useMemo(() => (history.data || []).filter((r) => r.date === today), [history.data, today]);
  const warrants = rows.filter((r) => r.reason === 'dna_warrant').length;
  const timeToPay = rows.filter((r) => r.reason === 'time_to_pay').length;
  const called = s ? s.wait_to_call.by_room_day.reduce((n, w) => n + w.called, 0) : 0;
  const dealt = s ? s.outcomes.disposed + s.outcomes.continued + s.outcomes.adjourned : null;
  const inCourt = (floor.data?.rooms || []).reduce((n, r) => n + r.in_court, 0);

  const rooms = useMemo(() => {
    const onFloor = new Map((floor.data?.rooms || []).map((r) => [r.room, r]));
    const by = new Map<string, RoomDay>();
    for (const r of rows) {
      const f = onFloor.get(r.room);
      const d = by.get(r.room) || { room: r.room, clerk: f?.clerk ?? r.clerk, dealt: 0, disposed: 0, continued: 0, adjourned: 0, waited: f?.avg_wait_to_call_minutes ?? null };
      d.dealt += 1;
      d[r.outcome] += 1;
      by.set(r.room, d);
    }
    return [...by.values()].sort((a, b) => a.room.localeCompare(b.room, undefined, { numeric: true }));
  }, [rows, floor.data]);
  const maxReason = Math.max(1, ...(s?.adjournment_reasons.map((r) => r.count) || [1]));
  const ended = [
    { key: 'disposed', label: 'Disposed Of', n: s?.outcomes.disposed ?? 0, note: 'Dealt with today' },
    { key: 'continued', label: 'Next Stage', n: s?.outcomes.continued ?? 0, note: timeToPay ? `${timeToPay} given time to pay` : 'To their next step' },
    { key: 'adjourned', label: 'Adjourned', n: s?.outcomes.adjourned ?? 0, note: warrants ? `${warrants} with a warrant issued` : 'Could not go ahead' },
    { key: 'open', label: 'Still Open', n: (t?.waiting ?? 0) + inCourt, note: `${t?.waiting ?? 0} waiting, ${inCourt} before the court` },
  ];

  return (
    <div className="qx-grid ct-eod">
      <div className="s12 ct-roombar">
        <span style={{ flex: 1 }} />
        <button type="button" className="qx-btn ghost" onClick={() => window.print()}><Printer size={14} />Print</button>
      </div>

      <Stat span={3} icon={CheckCircle2} label={`${terms.served} Today`} value={dealt ?? '—'}
        foot={t ? `Of ${t.listed} matters listed · ${t.arrived} checked in` : ''} />
      <Stat span={3} icon={UserX} label="Not Arrived" value={t?.not_arrived ?? '—'} tone={warrants ? 'warn' : 'primary'}
        foot={`${warrants} recorded as not appearing, warrant issued`} />
      <Stat span={3} icon={Timer} label="Check-In To Called" value={mins(s?.wait_to_call.average_minutes ?? null)}
        foot={called ? `Average of the ${called} matters called today` : 'Nobody called yet today'} />
      <Stat span={3} icon={Clock} label="Hearing Date Certainty" value={s?.hearing_date_certainty ?? '—'}
        unit={s && s.hearing_date_certainty !== null ? '%' : undefined} foot="Hearings due to go ahead today that did" />

      <Card span={5} title="How Every Matter Ended" cap="In the Judiciary's own terms">
        <div className="ct-groups ct-ended">
          {ended.map((e) => (
            <div key={e.key} className={`ct-group${e.key === 'disposed' ? ' lead' : ''}`}>
              <b>{e.n}</b>
              <small>{e.label}</small>
              <span>{e.note}</span>
            </div>
          ))}
        </div>
      </Card>

      <Card span={7} title="Why Matters Were Adjourned Today" cap="The Statistics Unit's categories, most first; a party not attending in dark blue">
        <div className="ct-bars">
          {s?.adjournment_reasons.map((r) => (
            <div key={r.reason} className="ct-barrow">
              <span>{titleCase(r.label)}</span>
              <div className="ct-bar"><i className={r.group === 'attendance' ? 'lead' : ''} style={{ width: `${(r.count / maxReason) * 100}%` }} /></div>
              <b>{r.count}</b>
            </div>
          ))}
          {s && !s.adjournment_reasons.length ? <div className="qx-empty">Nothing adjourned today.</div> : null}
        </div>
      </Card>

      <Card span={12} title={`Each ${terms.counter.one}`} cap={`What each ${lower(terms.counter.one)} dealt with today, and how long its ${lower(terms.visitor.many)} waited to be called`}>
        <Table grid={ROOM_GRID} columns={[terms.counter.one, terms.staff.one, terms.served, 'Disposed Of', 'Next Stage', 'Adjourned', 'Called After']}
          items={rooms} empty="Nothing dealt with yet today."
          renderRow={(r) => (
            <Row key={r.room} grid={ROOM_GRID}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(r.room)}>{roomCode(r.room)}</span>
                <div className="qx-clip"><b>{r.room}</b></div>
              </div>
              <div className="qx-clip">{r.clerk || '—'}</div>
              <div className="qx-num">{r.dealt}</div>
              <div className="qx-num">{r.disposed}</div>
              <div className="qx-num">{r.continued}</div>
              <div className="qx-num">{r.adjourned}</div>
              <div className="qx-num">{r.waited !== null ? <>{r.waited}<u> min</u></> : '—'}</div>
            </Row>
          )} />
      </Card>

      {t && t.waiting ? (
        <div className="s12">
          <Note icon={Clock} title={`${t.waiting} ${t.waiting === 1 ? lower(terms.visitor.one) : lower(terms.visitor.many)} still waiting`}
            body="Before the court rises, adjourn each one with the reason Matter Not Reached and a next date, so nobody leaves without a date." />
        </div>
      ) : null}
    </div>
  );
}
