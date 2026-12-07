/**
 * The bell, for every dashboard.
 *
 * It holds two kinds of item. Notifications are per USER
 * (notifications.user_id), so a staff member sees what was addressed to them,
 * including anything a manager sends a supervisor; they are marked read on the
 * server. Alerts are the conditions a dashboard derives itself
 * (deriveOpsAlerts: an idle window with people waiting, a slowdown, an anomaly,
 * a target slipping). Nobody sent them, so their read state lives in this
 * browser, per signed-in person, keyed by the alert's stable id: reading one
 * keeps it quiet while the condition lasts, and a new condition rings again.
 */
import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/apiClient';
import type { QxNotify, QxNotifyItem } from '@/design/ui';
import type { AlertItem } from '@/dashboard/insights';
import { lower, useSectorTerms } from '@/hooks/useSectorTerms';

type Row = {
  id: string;
  notification_type?: string | null;
  message?: string | null;
  is_read?: boolean | number;
  sent_at?: string | null;
  ticket_number?: string | null;
  sent_by_name?: string | null;
};

/** "12 min ago" / "3 hr ago" / "Tue" — short enough for the right edge of a row. */
function ago(iso?: string | null) {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const mins = Math.round(ms / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  return days === 1 ? 'Yesterday' : `${days} days ago`;
}

/** The stored type is a slug; give it a human title. */
const TITLES: Record<string, string> = {
  queue_joined: 'Someone joined the line',
  your_turn: 'A customer was called',
  almost_your_turn: 'A customer is nearly up',
  no_show: 'Marked as a no-show',
  assignment_request: 'Counter assignment requested',
  staffing_alert: 'A line needs more staff',
  target_missed: 'A branch is over its target',
  staff_message: 'A message for you',
  staff_reply: 'A reply to your message',
};

/** Which ones deserve to look louder than the rest. */
const KINDS: Record<string, QxNotifyItem['kind']> = {
  case_update: 'warn',
  assignment_request: 'warn',
  staffing_alert: 'warn',
  target_missed: 'urgent',
  no_show: 'warn',
};

function titleFor(row: Row) {
  const slug = String(row.notification_type || '');
  return TITLES[slug]
    || slug.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
    || 'Notification';
}

/* The two types a person can answer. Anything else is the system telling you
   something and has nobody to reply to. */
const REPLYABLE = new Set(['staff_message', 'staff_reply']);

const ALERT_KIND: Record<AlertItem['tone'], QxNotifyItem['kind']> = { crit: 'urgent', warn: 'warn', info: 'info' };

const NO_ALERTS: AlertItem[] = [];

const readKey = (userKey?: string) => `qa-notif-read:${userKey || 'anon'}`;

function loadRead(userKey?: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(readKey(userKey)) || '[]')); }
  catch { return new Set(); }
}

export function useNotifications(opts: {
  /** This dashboard's needs-attention alerts, from deriveOpsAlerts. */
  alerts?: AlertItem[];
  /** Opens the tab an alert points at. */
  onNav?: (tab: string) => void;
  /** Whose read alerts these are: the signed-in staff record's id. */
  userKey?: string;
} = {}): QxNotify & {
  unread: number;
  /** The message the viewer has chosen to reply to, if any. */
  replyTo: { id: string; from: string; quoted: string } | null;
  closeReply: () => void;
} {
  const qc = useQueryClient();
  const terms = useSectorTerms();
  const [replyTo, setReplyTo] = useState<{ id: string; from: string; quoted: string } | null>(null);
  const { alerts = NO_ALERTS, onNav, userKey } = opts;
  const key = readKey(userKey);
  const [read, setRead] = useState<{ key: string; ids: Set<string> }>(() => ({ key, ids: loadRead(userKey) }));
  /* The staff record arrives after the first render, and a different person
     can sign in on the same screen: each reads their own set. */
  if (read.key !== key) setRead({ key, ids: loadRead(userKey) });
  const readIds = read.ids;

  /* Kept to the alerts showing now, so the list cannot grow without end and a
     condition that clears and comes back later rings again. */
  const markAlertsRead = useCallback((ids: string[]) => {
    const current = new Set(alerts.map((a) => a.id));
    const next = new Set([...readIds, ...ids].filter((id) => current.has(id)));
    setRead({ key, ids: next });
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* a blocked store only costs the badge its memory */ }
  }, [alerts, readIds, key]);

  const list = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<Row[]>('/notifications'),
    /* A supervisor needs to hear a watched client has joined while they are still
       in the line, not a minute later. */
    refetchInterval: 20_000,
    staleTime: 10_000,
  });

  const readOne = useMutation({
    mutationFn: (id: string) => api.put(`/notifications/${id}/read`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const readAll = useMutation({
    mutationFn: () => api.put('/notifications/read-all', {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const rows = list.data ?? [];
  const alertItems: QxNotifyItem[] = useMemo(() => alerts.map((a) => ({
    id: a.id,
    title: a.title,
    body: a.body,
    read: readIds.has(a.id),
    kind: ALERT_KIND[a.tone],
    onOpen: a.tab && onNav ? () => onNav(a.tab as string) : undefined,
  })), [alerts, readIds, onNav]);
  const alertIds = useMemo(() => new Set(alerts.map((a) => a.id)), [alerts]);
  const sent: QxNotifyItem[] = rows.map((r) => ({
    id: String(r.id),
    title: titleFor(r),
    body: [
      r.sent_by_name ? `From ${r.sent_by_name}` : null,
      r.message,
      r.ticket_number ? `Ticket ${r.ticket_number}` : null,
    ].filter(Boolean).join(' · ') || undefined,
    when: ago(r.sent_at),
    read: Boolean(Number(r.is_read)),
    kind: KINDS[String(r.notification_type || '')] ?? 'info',
    /* A message from a person opens a reply box. Without this the bell was a
       read-only list: a manager could be told "approved for October" and have
       no way to answer from the place they read it. */
    onOpen: REPLYABLE.has(String(r.notification_type || '')) && r.sent_by_name
      ? () => setReplyTo({
          id: String(r.id),
          from: String(r.sent_by_name),
          quoted: String(r.message || ''),
        })
      : undefined,
  }));

  /* What needs attention now comes before what was sent. */
  const items = [...alertItems, ...sent];

  const onRead = useCallback((id: string) => {
    if (alertIds.has(id)) { if (!readIds.has(id)) markAlertsRead([id]); return; }
    const row = rows.find((r) => String(r.id) === id);
    if (row && !Number(row.is_read)) readOne.mutate(id);
  }, [alertIds, readIds, markAlertsRead, rows, readOne]);

  return {
    items,
    loading: list.isLoading && !alertItems.length,
    onRead,
    onReadAll: () => {
      if (alertItems.some((n) => !n.read)) markAlertsRead([...alertIds]);
      if (sent.some((n) => !n.read)) readAll.mutate();
    },
    emptyHint: `Alerts about lines going over target, ${lower(terms.counter.many)} stalling, and requests from your team land here.`,
    unread: items.filter((n) => !n.read).length,
    replyTo,
    closeReply: () => setReplyTo(null),
  };
}
