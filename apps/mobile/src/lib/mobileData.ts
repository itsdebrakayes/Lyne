export type QueueStatus = 'light' | 'moderate' | 'busy';

export interface BranchSummary {
  id: string;
  business_id: string;
  business_name: string;
  business_slug: string;
  /** The letters people use for the organisation ("PICA"), from the
   *  database (migration 040). Absent on an API that predates it. */
  business_short_name?: string | null;
  name: string;
  address?: string | null;
  phone?: string | null;
  city?: string;
  parish?: string;
  /** ISO 3166-1 alpha-2 (migration 039). Absent on an API that predates it. */
  country_code?: string | null;
  latitude?: number;
  longitude?: number;
  opening_time?: string | null;
  closing_time?: string | null;
  open_days?: string | null;
  total_waiting: number;
  avg_wait_minutes: number;
  open_queues: number;
}

export interface ServiceSummary {
  id: string;
  business_id: string;
  business_name: string;
  name: string;
  description?: string | null;
  /** A court's courtroom: matters come to it from the list, so it is never joined as a walk-in line. */
  listed_only?: boolean | number | null;
  /** Letter code on this service's tickets, e.g. TRN in TRN-014. The services
   *  list selects s.*, so it has always been on the wire — it just had no name
   *  here until the kiosk needed to show it. */
  ticket_prefix?: string | null;
  waiting_count: number;
  avg_wait_minutes: number;
  base_avg_time_minutes: number;
  /** Counter-aware projected wait if you join now — set only for branch-scoped
   *  requests, matches /queues/live exactly. Null when browsing across branches. */
  estimated_wait_minutes?: number | null;
  active_counters?: number | null;
  readiness_count?: number;
  readiness?: ServiceReadinessItem[];
}

export interface ServiceReadinessItem {
  id: string;
  service_id: string;
  kind: 'bring' | 'prepare';
  seq: number;
  label: string;
  detail?: string | null;
  is_mandatory: boolean;
  lead_minutes?: number | null;
}

export interface TicketRecord {
  /** Set when an appointment slot was honoured at check-in (migration 042). */
  appointment_at?: string | null;
  id: string;
  queue_id: string;
  ticket_number: string;
  verification_code: string;
  position: number;
  waiting_position?: number | null;
  /** How many are in this line in total — returned by GET /tickets/:id. */
  total_waiting?: number | null;
  estimated_wait_minutes: number;
  status: string;
  business_id?: string;
  branch_id?: string;
  branch_name?: string;
  business_name?: string;
  service_id?: string;
  service_name?: string;
  is_next?: boolean;
  status_message?: string | null;
  readiness_shown_at?: string | null;
  readiness_outcome?: 'ready' | 'incomplete' | 'not_checked';
  closed_reason?: string | null;
  readiness_note?: string | null;
  /* Timestamps. GET /tickets/:id selects t.*, so these have always been on the
     wire — they had no name here until the ticket needed to draw a timeline
     rather than a single number. */
  joined_at?: string | null;
  called_at?: string | null;
  started_serving_at?: string | null;
  completed_at?: string | null;
  /* Transfers between lines (migration 049). A transferred ticket closes as
     served with closed_reason 'transferred' and points at the new one; the new
     one names the ticket and line it came from. */
  transferred_to_ticket_id?: string | null;
  transferred_from_ticket_id?: string | null;
  transferred_from_number?: string | null;
  transferred_from_service?: string | null;
  /** A court matter: where to go and, once heard, what happened (utils/courtTicket.js). */
  court?: CourtTicket | null;
}

export interface CourtTicket {
  reference: string;
  /** The line the matter waits in. */
  line?: string;
  /** The courtroom once one has called the matter, else the line. */
  room: string;
  called_to?: string | null;
  /** Several courtrooms call from this one line, so the room is known only at the call. */
  shared_line?: boolean;
  /** "Court No. 9, 2nd Floor, Public Building East" */
  where: string;
  presiding: string | null;
  hearing_type: string | null;
  hearing_mode: 'in_person' | 'remote' | 'hybrid';
  matters_ahead: number;
  /** Only for the ticket's own holder, only for a video sitting, only while it is live. */
  meeting_url: string | null;
  outcome: {
    outcome: 'disposed' | 'continued' | 'adjourned';
    label: string;
    reason_label: string | null;
    next_date: string | null;
    next_date_label: string | null;
    next_time_label: string | null;
    next_where: string | null;
  } | null;
}

export interface SavedBusiness {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  logo_url?: string | null;
  saved_at: string;
}

/** The lines a person can walk up and join. At a court a courtroom with
 *  sittings takes its matters from the published list, so it is reached by
 *  case number, never picked as a walk-in line. */
export function walkInServices(services: ServiceSummary[], court: boolean): ServiceSummary[] {
  return court ? services.filter((s) => !Number(s.listed_only)) : services;
}

export function queueStatus(waitMinutes: number): QueueStatus {
  if (waitMinutes >= 40) return 'busy';
  if (waitMinutes >= 15) return 'moderate';
  return 'light';
}

export function statusMeta(status: QueueStatus) {
  if (status === 'busy') return { label: 'Busy', color: '#e5484d' };
  if (status === 'moderate') return { label: 'Moderate', color: '#f5a623' };
  return { label: 'Light wait', color: '#2fbf71' };
}

export function initials(value: string) {
  return value.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'Q';
}

/* ── how agencies and branches are named on screen ────────────────────────
 *
 * Legal names do not fit under a tile and do not read at a glance. Jamaicans
 * do not say "Passport Office of Jamaica", they say PICA — so the tile carries
 * the acronym people actually use, and nothing underneath it. Spelling the
 * full name out under every tile was what made the grid feel cluttered.
 *
 * The acronym is the organisation's short_name, set in the database when it is
 * onboarded (migration 040). It used to be a map in this file keyed on business
 * id, which meant every new organisation needed an app release to be named
 * properly. The initials fallback covers an organisation with no short name
 * yet: sensible, just not authoritative. */
export function orgAcronym(shortName: string | null | undefined, name: string): string {
  const known = shortName?.trim();
  if (known) return known.toUpperCase();
  /* Initials of the significant words — "National Housing Trust" → NHT — which
     is what an acronym usually is, and is right more often than a slug. */
  return (name || '')
    .replace(/\s*\([^)]*\)/g, '')
    .split(/[\s&–—-]+/)
    .filter(w => w.length > 2 && !/^(of|the|and|for|in|at)$/i.test(w))
    .map(w => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 5) || 'LYNE';
}

/* Suffixes that say "this is a place you go to" and therefore say nothing.
   Only multi-word ones: stripping a bare "Office" turns "Kingston - Head
   Office" into "Kingston - Head", which is worse than leaving it alone. */
const BRANCH_NOISE = /\s+(Member Centre|Member Center|Service Centre|Service Center|Customer Centre|Customer Center)$/i;

/**
 * A branch name that survives a card.
 *
 * "Half Way Tree Member Centre" clipped to "Half Way Tree Memb…" is worse than
 * useless — it is the branch name with the identifying half intact and the
 * reader still unsure. Dropping the part that every branch shares leaves the
 * part that tells them where to go.
 */
export function shortBranchName(name: string): string {
  return (name || '').replace(BRANCH_NOISE, '').trim() || name;
}
