/**
 * Turns the branch's live lines (/queues/mine) and each line's tickets
 * (/tickets/queue/:id) into the rows Lines & Tickets shows: one per person,
 * live or finished today.
 *
 * Column names are the ones /tickets/queue/:id returns, checked against
 * apps/backend/src/routes/tickets.js.
 */

export type TicketState =
  | 'waiting' | 'called' | 'serving' | 'noanswer' | 'transferred'
  | 'served' | 'noshow' | 'left' | 'cancelled';

export type LineTicket = {
  id: string;
  number: string;
  person: string;
  /** "App · joined 9:58", "Kiosk · called 3 times" */
  how: string;
  /** Matches MgrSvc.id: the service id, else its name. */
  lineId: string;
  line: string;
  /** Minutes in line before being called, or so far when still waiting. */
  waited: number;
  /** The window for someone called or being served, else their place in line. */
  where: string;
  state: TicketState;
  /** The ticket and line they were transferred from, when they were. */
  from?: string;
  live: boolean;
  joinedAt: number;
  /** "10:42" when a finished ticket ended. */
  doneAt?: string;
};

export const TICKET_WORD: Record<TicketState, string> = {
  waiting: 'Waiting', called: 'Called', serving: 'Being Served', noanswer: 'No Answer', transferred: 'Transferred In',
  served: 'Served', noshow: 'No-Show', left: 'Left The Line', cancelled: 'Cancelled',
};

const CHANNEL: Record<string, string> = { app: 'App', kiosk: 'Kiosk', walk_in: 'Front desk', web: 'Web' };
const PLACE = ['Next up', 'Second', 'Third'];

const ms = (v: unknown) => {
  if (!v) return NaN;
  const t = new Date(String(v)).getTime();
  return Number.isFinite(t) ? t : NaN;
};

export const clock = (v: unknown) => {
  const t = ms(v);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '') : '';
};

function stateOf(t: any): TicketState {
  switch (t.status) {
    case 'waiting': return t.transferred_from_ticket_id ? 'transferred' : 'waiting';
    case 'called': return Number(t.call_count) >= 2 ? 'noanswer' : 'called';
    case 'in_service': return 'serving';
    case 'served': return 'served';
    case 'no_show': return 'noshow';
    case 'left': return 'left';
    default: return 'cancelled';
  }
}

const LIVE: TicketState[] = ['waiting', 'called', 'serving', 'noanswer', 'transferred'];

export function buildLineTickets(queues: any[], lists: Array<any[] | undefined>, now = Date.now()): LineTicket[] {
  const out: LineTicket[] = [];
  queues.forEach((q, qi) => {
    const rows = lists[qi] || [];
    const lineId = String(q.service_id || q.service_name || q.id || '');
    const line = String(q.service_name || 'Line');
    const waitingOrder = rows
      .filter((t) => t.status === 'waiting')
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((t) => String(t.id));

    for (const t of rows) {
      const state = stateOf(t);
      const live = LIVE.includes(state);
      const joined = ms(t.joined_at);
      const calledAt = ms(t.called_at);
      const servingAt = ms(t.started_serving_at);
      const end = state === 'waiting' || state === 'transferred'
        ? now
        : [calledAt, servingAt, ms(t.completed_at), now].find(Number.isFinite) as number;
      const waited = Number.isFinite(joined) ? Math.max(0, Math.round((end - joined) / 60000)) : 0;

      const desk = t.counter_label || (t.counter_number ? `W${t.counter_number}` : '');
      let where = desk || '—';
      if (state === 'waiting' || state === 'transferred') {
        const n = waitingOrder.indexOf(String(t.id)) + 1;
        where = t.appointment_at ? `Holds ${clock(t.appointment_at)}` : n > 0 ? (PLACE[n - 1] || `${n}th in line`) : '—';
      }

      const via = CHANNEL[t.channel] || 'App';
      const how = state === 'noanswer'
        ? `${via} · called ${Number(t.call_count)} times`
        : t.appointment_at
          ? `${via} · appointment ${clock(t.appointment_at)}`
          : `${via} · joined ${clock(t.joined_at)}`;

      out.push({
        id: String(t.id),
        number: String(t.ticket_number ?? ''),
        person: t.user_name || t.guest_name || 'Walk-in',
        how, lineId, line, waited, where, state, live,
        from: t.transferred_from_number ? `From ${t.transferred_from_number}` : undefined,
        joinedAt: Number.isFinite(joined) ? joined : 0,
        doneAt: live ? undefined : clock(t.completed_at) || undefined,
      });
    }
  });
  return out;
}
