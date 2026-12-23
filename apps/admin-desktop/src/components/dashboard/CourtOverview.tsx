/**
 * CourtOverview — the first screen for the Court Administration Division, a
 * Court Administrator and a Registry Supervisor. Laid out as the manager's
 * Overview is (MgrOverviewQX): four figures; the lists right now with what to
 * do and the targets beside them; who is at each desk; the day by hour and
 * where it leaks; Busy Times.
 *
 * Built only from what the court screens themselves read: the live floor
 * (/hearings/floor), the week's statistics (/hearings/stats), the matters dealt
 * with (/hearings/history), the Judiciary's published standard for date
 * certainty (/hearings/terms) and the targets the court has set (/targets).
 * The Division sees every court; the others see their own.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Building2, CheckCircle2, Clock, Gavel, Users } from 'lucide-react';
import api from '@/lib/apiClient';
import {
  Card, Chart, Focus, Funnel, Heatmap, LegendToggle, Row, Stat, Status, Table, TargetBars, avatarStyle, initials,
} from '@/design/ui';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';
import { ClerksCard, type Clerk } from './CourtClerks';
import { ErasingSoonNote, useRecordFeed } from './CourtMatters';
import { addDays, hourLabel, hourOf, mins, mondayOf, todayISO } from './courtFormat';

type Room = {
  id: string; sitting_id: string; room: string; line: string; shared_line: boolean; clerk: string | null;
  presiding: string | null; branch_name: string | null; listed: number; arrived: number;
  waiting: number; in_court: number; dealt_with: number; not_arrived: number; longest_wait_minutes: number | null;
  avg_wait_to_call_minutes: number | null; now_hearing: string | null;
};
type Floor = { totals: { courtrooms: number; listed: number; arrived: number; waiting: number; dealt_with: number; not_arrived: number; longest_wait_minutes: number }; rooms: Room[] };
type Week = { hearing_date_certainty: number | null; listed: number; absent: number; wait_to_call: { average_minutes: number | null } };
type Standards = { hearing_date_certainty: { minimum: number; target: number } };
type Heard = { date: string; room: string; recorded_at: string; called_at: string | null; waited_minutes: number | null };
type Targets = { target_wait_minutes: number; target_no_show_rate: number; is_default: boolean; company?: { is_default: boolean } };
type Line = { key: string; name: string; sub: string; code: string; waiting: number; longest: number; dealt: number; listed: number; hearing: boolean };

const LIST_GRID = 'minmax(0,2.4fr) 84px 110px 110px 132px';
const roomCode = (name: string) => name.match(/\d+/)?.[0] ?? initials(name);

export function CourtOverview({ role, businessId, branchId, onNav, clerks }: {
  role: 'executive' | 'manager' | 'supervisor';
  businessId?: string | null;
  branchId?: string | null;
  onNav: (key: string) => void;
  /** Who sits where today, from the dashboard's desk assignments. The Division has none. */
  clerks?: Clerk[];
}) {
  const terms = useSectorTerms();
  const exec = role === 'executive';
  const [showA, setShowA] = useState(true);
  const [showB, setShowB] = useState(true);
  const scope = `business_id=${businessId}${branchId ? `&branch_id=${branchId}` : ''}`;
  const today = todayISO();
  const monday = mondayOf(today);

  const floor = useQuery({
    queryKey: ['court-floor', businessId, branchId],
    queryFn: () => api.get<Floor>(`/hearings/floor?${scope}`),
    enabled: Boolean(businessId),
    refetchInterval: 15_000,
  });
  const stats = useQuery({
    queryKey: ['court-stats', businessId, branchId, monday, today],
    queryFn: () => api.get<Week>(`/hearings/stats?${scope}&from=${monday}&to=${today}`),
    enabled: Boolean(businessId),
  });
  const heard = useQuery({
    queryKey: ['court-heard', businessId, branchId],
    queryFn: () => api.get<Heard[]>(`/hearings/history?${scope}&days=14`),
    enabled: Boolean(businessId),
    refetchInterval: 60_000,
  });
  const standards = useQuery({
    queryKey: ['hearing-standards'],
    queryFn: () => api.get<{ standards: Standards }>('/hearings/terms').then((r) => r.standards),
    staleTime: Infinity,
  });
  const targets = useQuery({
    queryKey: ['court-targets', businessId, branchId],
    queryFn: () => api.get<Targets>(branchId ? `/targets/branch?branch_id=${branchId}` : `/targets?business_id=${businessId}`),
    enabled: Boolean(businessId),
  });

  const feed = useRecordFeed(businessId, branchId);

  const t = floor.data?.totals;
  const rooms = useMemo(() => floor.data?.rooms || [], [floor.data]);
  const place = exec ? `every ${lower(terms.location.one)}` : rooms[0]?.branch_name || `this ${lower(terms.location.one)}`;
  const w = stats.data;
  const std = standards.data?.hearing_date_certainty;
  const set = targets.data && !(targets.data.is_default && (targets.data.company?.is_default ?? true)) ? targets.data : null;
  const tWait = set ? set.target_wait_minutes : null;
  const tAbsent = set ? set.target_no_show_rate : null;
  const didNotAttend = w && w.listed ? Math.round((w.absent / w.listed) * 1000) / 10 : null;
  const people = (n: number) => (n === 1 ? lower(terms.visitor.one) : lower(terms.visitor.many));
  const over = (longest: number) => tWait !== null && longest > tWait;

  /* The waiting figures belong to a line, which several courtrooms may share:
     count each line once. */
  const lineRooms = useMemo(() => [...new Map(rooms.map((r) => [r.sitting_id, r])).values()], [rooms]);
  const shared = !exec && rooms.some((r) => r.shared_line);

  /* One line per courtroom; for the Division, one per court. */
  const lines: Line[] = useMemo(() => {
    if (!exec) {
      return rooms.map((r) => ({
        key: r.id, name: r.room, code: roomCode(r.room),
        sub: r.presiding || (r.now_hearing ? `Hearing ${r.now_hearing}` : 'Between Matters'),
        waiting: r.waiting, longest: r.waiting ? r.longest_wait_minutes || 0 : 0,
        dealt: r.dealt_with, listed: r.listed, hearing: Boolean(r.now_hearing),
      }));
    }
    const by = new Map<string, Line & { rooms: number }>();
    const counted = new Set<string>();
    for (const r of rooms) {
      const name = r.branch_name || terms.location.one;
      const c = by.get(name) || { key: name, name, code: initials(name), sub: '', waiting: 0, longest: 0, dealt: 0, listed: 0, hearing: false, rooms: 0 };
      c.rooms += 1; c.dealt += r.dealt_with;
      c.hearing = c.hearing || Boolean(r.now_hearing);
      if (!counted.has(r.sitting_id)) {
        counted.add(r.sitting_id);
        c.waiting += r.waiting; c.listed += r.listed;
        if (r.waiting) c.longest = Math.max(c.longest, r.longest_wait_minutes || 0);
      }
      c.sub = `${c.rooms} ${lower(c.rooms === 1 ? terms.counter.one : terms.counter.many)} sitting`;
      by.set(name, c);
    }
    return [...by.values()];
  }, [exec, rooms, terms]);
  const byWait = [...lines].sort((a, b) => b.longest - a.longest || b.waiting - a.waiting);
  const overLines = lines.filter((l) => over(l.longest));
  const state = (l: Line): { kind: 'busy' | 'open' | 'closed' | 'neutral'; text: string } =>
    over(l.longest) ? { kind: 'busy', text: 'Falling Behind' }
      : l.waiting || l.hearing ? { kind: 'open', text: 'On Track' }
        : l.listed && l.dealt >= l.listed ? { kind: 'closed', text: 'List Done' }
          : { kind: 'neutral', text: 'Nobody Waiting' };

  const worst = [...lineRooms].filter((r) => r.waiting > 0).sort((a, b) => (b.longest_wait_minutes || 0) - (a.longest_wait_minutes || 0))[0];
  const seated = clerks ? new Set(clerks.filter((c) => c.present !== 'off' && c.room).map((c) => c.room)) : null;
  const uncovered = seated ? rooms.filter((r) => !seated.has(r.room)) : [];
  const unseatedWaiting = uncovered.find((r) => r.waiting > 0) || null;
  const where = (r: Room) => (r.shared_line ? `the ${r.line} line` : r.room);
  const inCourt = rooms.reduce((n, r) => n + r.in_court, 0);
  const longestNow = worst?.longest_wait_minutes || 0;
  const openKey = role === 'supervisor' ? 'desks' : 'courtrooms';
  const openLabel = role === 'supervisor' ? `Open ${terms.staff.one} Assignment` : exec ? `Open ${terms.counter.many} Now` : 'Open Its List';

  /* Today by hour against the last day the court sat. */
  const byHour = useMemo(() => {
    const rows = heard.data || [];
    const prev = rows.map((r) => r.date).filter((d) => d < today).sort().pop() ?? null;
    const count = (day: string | null) => {
      const m = new Map<number, number>();
      for (const r of rows) if (r.date === day) m.set(hourOf(r.recorded_at), (m.get(hourOf(r.recorded_at)) || 0) + 1);
      return m;
    };
    const a = count(today);
    const b = count(prev);
    const hrs = [...a.keys(), ...b.keys()];
    if (!a.size || !hrs.length) return null;
    const lo = Math.min(...hrs);
    const span = Array.from({ length: Math.max(...hrs) - lo + 1 }, (_, i) => lo + i);
    return {
      labels: span.map(hourLabel),
      today: span.map((h) => a.get(h) || 0),
      prev: prev ? span.map((h) => b.get(h) || 0) : null,
      prevName: !prev ? null : prev === addDays(today, -1) ? 'Yesterday'
        : new Date(`${prev}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long' }),
    };
  }, [heard.data, today]);

  /* When court users checked in, by courtroom and hour, over the last two weeks. */
  const busy = useMemo(() => {
    const rows = (heard.data || []).filter((r) => r.called_at && r.waited_minutes !== null);
    if (!rows.length) return null;
    const at = (r: Heard) => hourOf(new Date(new Date(r.called_at as string).getTime() - (r.waited_minutes as number) * 60_000));
    const names = [...new Set(rows.map((r) => r.room))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const hrs = rows.map(at);
    const lo = Math.min(...hrs);
    const span = Array.from({ length: Math.max(...hrs) - lo + 1 }, (_, i) => lo + i);
    const counts = names.map((n) => span.map((h) => rows.filter((r) => r.room === n && at(r) === h).length));
    const max = Math.max(1, ...counts.flat());
    return { names, labels: span.map(hourLabel), counts, data: counts.map((r) => r.map((v) => v / max)), days: new Set(rows.map((r) => r.date)).size };
  }, [heard.data]);

  return (
    <div className="qx-grid">
      {feed.data?.erasing_soon ? (
        <div className="s12"><ErasingSoonNote f={feed.data} businessId={businessId} branchId={branchId} /></div>
      ) : null}
      <Stat span={3} icon={Users} tone={overLines.length ? 'bad' : 'primary'} label="Waiting Right Now" value={t?.waiting ?? '—'}
        chip={tWait === null ? undefined : overLines.length ? { dir: 'bad', text: 'Over' } : { dir: 'flat', text: 'Steady' }}
        foot={worst ? `Longest wait is in ${where(worst)}${exec && worst.branch_name ? `, ${worst.branch_name}` : ''}` : `Across every ${lower(terms.counter.one)} at ${place}`} />
      <Stat span={3} icon={Clock} tone={over(longestNow) ? 'bad' : 'primary'} label="Longest Wait Now" value={longestNow} unit="min"
        chip={tWait === null ? undefined : over(longestNow) ? { dir: 'bad', text: `${longestNow - tWait} Over` } : { dir: 'good', text: 'On Target' }}
        foot={`Checked in, not yet called · ${tWait === null ? 'No Target Set' : `target ${tWait} min`}`} />
      <Stat span={3} icon={CheckCircle2} label={`${terms.served} Today`} value={t?.dealt_with ?? '—'}
        foot={t ? `Of ${t.listed} matters listed · ${t.arrived} checked in` : ''} />
      {exec ? (
        <Stat span={3} icon={Building2} label={`${terms.location.many} Sitting`} value={lines.length}
          foot={`${t?.courtrooms ?? 0} ${lower(terms.counter.many)} sitting today`} />
      ) : seated ? (
        <Stat span={3} icon={Gavel} tone={uncovered.some((r) => r.waiting) ? 'bad' : uncovered.length ? 'warn' : 'primary'}
          label={`${terms.counter.many} With A ${terms.staff.one}`} value={`${rooms.length - uncovered.length} of ${rooms.length}`}
          foot={uncovered.length ? `Nobody at the desk in ${uncovered.map((r) => r.room).join(', ')}` : `Every ${lower(terms.counter.one)} sitting has a ${lower(terms.staff.one)}`} />
      ) : (
        <Stat span={3} icon={Gavel} label={`${terms.counter.many} Sitting`} value={t?.courtrooms ?? '—'} foot={`${t?.listed ?? 0} matters listed today`} />
      )}

      {shared ? (
        <SharedLineCard rooms={rooms} lineRooms={lineRooms} seated={seated} totals={t} terms={terms} onOpen={() => onNav(openKey)} />
      ) : (
      <Card span={8} title={exec ? `Every ${terms.location.one} Right Now` : 'The Lists Right Now'}
        cap={exec ? `Every ${lower(terms.location.one)}, longest wait first` : `Every ${lower(terms.counter.one)} at ${place}, longest wait first`}>
        {!lines.length ? <div className="qx-empty">Nothing is published for today.</div> : (
          <>
            <Table grid={LIST_GRID} columns={[exec ? terms.location.one : terms.counter.one, 'Waiting', 'Longest Wait', terms.served, 'Status']}
              items={byWait}
              renderRow={(l) => {
                const s = state(l);
                return (
                  <Row key={l.key} grid={LIST_GRID} onClick={() => onNav(exec ? 'branches' : openKey)}>
                    <div className="qx-cellmain">
                      <span className="qx-av" style={avatarStyle(l.name)}>{l.code}</span>
                      <div className="qx-clip"><b>{l.name}</b><small title={l.sub}>{l.sub}</small></div>
                    </div>
                    <div className="qx-num">{l.waiting}</div>
                    <div className="qx-num">{l.waiting ? <>{l.longest}<u> min</u></> : '—'}</div>
                    <div className="qx-num">{l.dealt}<u> of {l.listed}</u></div>
                    <div><Status kind={s.kind}>{s.text}</Status></div>
                  </Row>
                );
              }} />
            <div className="qx-tfoot" style={{ gridTemplateColumns: LIST_GRID }}>
              <span>{exec ? `All ${terms.location.many}` : `All ${terms.counter.many}`}</span>
              <b>{t?.waiting ?? 0}</b>
              <b>{longestNow}<u> min longest</u></b>
              <b>{t?.dealt_with ?? 0}<u> of {t?.listed ?? 0}</u></b>
              <span />
            </div>
          </>
        )}
      </Card>
      )}

      <div className="qx-stack s4">
        {unseatedWaiting ? (
          <Focus eyebrow="Do This Next" title={`Put A ${terms.staff.one} In ${unseatedWaiting.room}`}
            body={unseatedWaiting.shared_line
              ? `${unseatedWaiting.waiting} ${people(unseatedWaiting.waiting)} waiting on the ${unseatedWaiting.line} line and nobody at the desk in ${unseatedWaiting.room} to call them. The longest has waited ${mins(unseatedWaiting.longest_wait_minutes)}.`
              : `${unseatedWaiting.waiting} ${people(unseatedWaiting.waiting)} waiting and nobody at its desk to call them. The longest has waited ${mins(unseatedWaiting.longest_wait_minutes)}.`}
            stats={[{ label: 'Waiting', value: String(unseatedWaiting.waiting), dir: 'bad' }, { label: 'Longest Wait', value: mins(unseatedWaiting.longest_wait_minutes) }]}
            action={role === 'supervisor'
              ? { label: `Open ${terms.staff.one} Assignment`, onClick: () => onNav('desks') }
              : { label: `Open ${terms.staff.many}`, onClick: () => onNav('staff') }} />
        ) : worst ? (
          <Focus eyebrow="Look Here First"
            title={worst.shared_line && !exec
              ? `${worst.line} Has ${worst.waiting} Waiting`
              : `${worst.shared_line ? worst.line : worst.room}${exec && worst.branch_name ? `, ${worst.branch_name}` : ''} Has The Longest Wait`}
            body={worst.shared_line
              ? `${worst.waiting} ${people(worst.waiting)} waiting for the next free ${lower(terms.counter.one)}; the longest has been in the building ${mins(worst.longest_wait_minutes)}${tWait !== null ? `, against a target of ${tWait} min` : ''}.`
              : `${worst.waiting} ${people(worst.waiting)} waiting to be called; the longest has been in the building ${mins(worst.longest_wait_minutes)}${tWait !== null ? `, against a target of ${tWait} min` : ''}.${worst.presiding ? ` Before ${worst.presiding}.` : ''}`}
            stats={[{ label: 'Longest Wait', value: mins(worst.longest_wait_minutes), dir: over(longestNow) ? 'bad' : undefined },
                    { label: 'Not Arrived', value: String(worst.not_arrived) }]}
            action={{ label: openLabel, onClick: () => onNav(openKey) }} />
        ) : (
          <Focus eyebrow="Right Now" title="Nobody Is Waiting"
            body={rooms.length ? `Every ${lower(terms.visitor.one)} who has checked in has been called.` : `No ${lower(terms.counter.one)} is sitting yet today.`} />
        )}

        <Card title="This Week Against Your Target" cap={`Monday to today, against what ${exec ? 'every court' : 'this court'} is held to`}>
          <TargetBars rows={[
            { key: 'certainty', label: 'Hearing Date Certainty', now: w?.hearing_date_certainty ?? null, target: std?.minimum ?? null, unit: '%', goodWhen: 'up',
              note: std ? `Minimum ${std.minimum}% · Chief Justice ${std.target}%` : undefined },
            { key: 'wait', label: 'Check-In To Called', now: w?.wait_to_call.average_minutes ?? null, target: tWait, unit: 'min', goodWhen: 'down' },
            { key: 'absent', label: 'Did Not Attend', now: didNotAttend, target: tAbsent, unit: '%', goodWhen: 'down' },
          ]} />
        </Card>
      </div>

      {clerks ? (
        <ClerksCard clerks={clerks} rooms={rooms} title={`${terms.staff.many} In Court`}
          cap={`Each ${lower(terms.staff.one)}'s ${lower(terms.counter.one)}, and what it is hearing now`}
          onOpen={() => onNav(role === 'supervisor' ? 'desks' : 'staff')} />
      ) : null}

      <Card span={8} title={`Matters ${terms.served} Today`} cap={byHour?.prevName ? `By hour, against ${byHour.prevName === 'Yesterday' ? 'yesterday' : byHour.prevName}` : 'By hour'}
        tools={<>
          <LegendToggle series="a" on={showA} onClick={() => setShowA((v) => !v)}>Today</LegendToggle>
          {byHour?.prev ? <LegendToggle series="b" on={showB} onClick={() => setShowB((v) => !v)}>{byHour.prevName}</LegendToggle> : null}
        </>}>
        {byHour && byHour.today.length > 1 ? (
          <div className="qx-chartfill">
            <Chart values={byHour.today} compare={byHour.prev} labels={byHour.labels} label="Today" compareLabel={byHour.prevName || ''}
              showA={showA} showB={showB} unit={lower(terms.served)} h={236} />
          </div>
        ) : <div className="qx-empty">Not enough of today has happened yet to draw an hourly line.</div>}
      </Card>

      <Card span={4} title="Where The Day Leaks" cap={`Today, at ${place}`}>
        {t && t.listed ? (
          <Funnel steps={[
            { label: 'Listed', value: t.listed, pct: 100, sub: "On today's published lists", tone: 'primary' },
            { label: 'Checked In', value: t.arrived, pct: (t.arrived / t.listed) * 100, sub: `${t.waiting} waiting, ${inCourt} before the court now`, tone: 'primary' },
            { label: terms.served, value: t.dealt_with, pct: (t.dealt_with / t.listed) * 100, sub: 'Called, heard and recorded', tone: 'good' },
            { label: 'Not Arrived', value: t.not_arrived, pct: (t.not_arrived / t.listed) * 100, sub: 'Listed today, nobody has checked in for it', tone: 'bad' },
          ]} />
        ) : <div className="qx-empty">Nothing is published for today.</div>}
      </Card>

      <Card span={12} title="Busy Times"
        cap={`Check-ins per hour by ${lower(terms.counter.one)}, the last ${busy?.days ?? 0} sitting days. The darkest hours need every ${lower(terms.staff.one)} at their desk; the pale ones are safe for breaks.`}>
        {busy ? <Heatmap rowLabels={busy.names} colLabels={busy.labels} data={busy.data} display={busy.counts} unit="" />
          : <div className="qx-empty">No check-ins in the last two weeks.</div>}
      </Card>
    </div>
  );
}

const ROOM_GRID = 'minmax(0,2.2fr) minmax(0,1.3fr) 110px 110px 132px';

/**
 * A court whose courtrooms all call from one line: the line's wait is told
 * once, in the caption and the foot, and each courtroom's row says what that
 * courtroom is doing (who is before it, how quickly it calls, what it has
 * dealt with), never a share of the line's waiting it does not own.
 */
function SharedLineCard({ rooms, lineRooms, seated, totals, terms, onOpen }: {
  rooms: Room[]; lineRooms: Room[]; seated: Set<string | null> | null;
  totals: Floor['totals'] | undefined; terms: ReturnType<typeof useSectorTerms>; onOpen: () => void;
}) {
  const names = lineRooms.map((r) => r.line).join(', ');
  const status = (r: Room): { kind: 'busy' | 'open' | 'neutral'; text: string } =>
    seated && !seated.has(r.room) ? { kind: 'busy', text: `No ${terms.staff.one}` }
      : r.now_hearing ? { kind: 'open', text: 'Hearing' } : { kind: 'neutral', text: 'Between Matters' };
  const ordered = [...rooms].sort((a, b) => a.room.localeCompare(b.room, undefined, { numeric: true }));
  return (
    <Card span={8} title={`The ${terms.counter.many} Right Now`}
      cap={`${rooms.length} ${lower(terms.counter.many)} calling from the ${names} line, ${totals?.waiting ?? 0} waiting`}>
      <Table grid={ROOM_GRID} columns={[terms.counter.one, 'Before The Court', 'Called After', terms.served, 'Status']}
        items={ordered}
        renderRow={(r) => {
          const s = status(r);
          return (
            <Row key={r.id} grid={ROOM_GRID} onClick={onOpen}>
              <div className="qx-cellmain">
                <span className="qx-av" style={avatarStyle(r.room)}>{roomCode(r.room)}</span>
                <div className="qx-clip"><b>{r.room}</b><small>{r.clerk || `No ${lower(terms.staff.one)} today`}</small></div>
              </div>
              <div className="qx-clip">{r.now_hearing || "—"}</div>
              <div className="qx-num">{r.avg_wait_to_call_minutes !== null ? <>{r.avg_wait_to_call_minutes}<u> min</u></> : '—'}</div>
              <div className="qx-num">{r.dealt_with}</div>
              <div><Status kind={s.kind}>{s.text}</Status></div>
            </Row>
          );
        }} />
      <div className="qx-tfoot" style={{ gridTemplateColumns: ROOM_GRID }}>
        <span>{`All ${terms.counter.many}`}</span>
        <b>{rooms.reduce((n, r) => n + r.in_court, 0)}<u> before the court</u></b>
        <b>{totals?.waiting ?? 0}<u> waiting</u></b>
        <b>{totals?.dealt_with ?? 0}<u> of {totals?.listed ?? 0}</u></b>
        <span />
      </div>
    </Card>
  );
}
