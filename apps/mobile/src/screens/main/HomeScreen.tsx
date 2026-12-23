import React, { useCallback, useMemo, useState } from 'react';
import { RefreshControl, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import { colors, font, shadow, t, sp, type, initials, personInitials, statusFromWait, statusMeta, waitShort, waitPhrase, branchOpenInfo, isBranchOpen, openTimeLabel, hoursFromBranch, depthText, radius} from '../../lib/theme';
import { useTopPad } from '../../lib/insets';
import api from '../../lib/apiClient';
import { BranchSummary, orgAcronym, shortBranchName } from '../../lib/mobileData';
import { useAuth } from '../../hooks/useAuth';
import { TabBar, useActiveTicket } from '../../components/TabBar';
import { Sheen } from '../../components/Glass';
import { ErrorCard, Section, SkeletonRows } from '../../components/Feedback';
import { Press } from '../../components/Press';
import { homeLocationLabel, usePreferences } from '../../lib/preferences';
import { useDevicePlace, distanceKm } from '../../lib/deviceLocation';
import { useNearby } from '../../lib/nearby';
import { countPlaces, placeWords } from '../../lib/placeWords';
import { searchTitles, titlesFor } from '../../lib/placeKinds';
import { UrgentNotice } from '../../components/TriageQuestions';
import { useContentColumn, useWide } from '../../lib/stage';
import Icon, { IconName } from '../../components/Icon';
import Appear from '../../components/Appear';
import HomeHero from '../../components/HomeHero';
import { BranchCard, ProofRow, Rail, RailHead, TileGrid, type BadgeKind } from '../../components/HomeSections';
import ScreenScroll from '../../components/ScreenScroll';
import ChangingText from '../../components/ChangingText';

/**
 * Marketplace — v5.
 *
 * The old quick-action row (Open now / Agencies / Saved / Visits / Help) was
 * five peer shortcuts wearing the costume of a category picker. In the approved
 * design that row IS a category picker, so it now filters by sector — which the
 * data actually carries. Saved and Profile live in the tab bar, so nothing that
 * row used to reach has been lost.
 *
 * Sectors are derived from the businesses on screen rather than hardcoded from
 * sector_profiles: a demo that is all government agencies should not show five
 * dead filters, and a credit union onboarded next week should appear without a
 * code change.
 */

const SECTOR_ICON: Record<string, IconName> = {
  government_revenue: 'government',
  judiciary: 'government',
  financial_services: 'financial',
  banking: 'financial',
  microfinance: 'financial',
  university: 'education',
  diagnostics: 'health',
};

const SECTOR_LABEL: Record<string, string> = {
  government_revenue: 'Government',
  judiciary: 'Courts',
  financial_services: 'Financial',
  banking: 'Banking',
  microfinance: 'Microfinance',
  university: 'Education',
  diagnostics: 'Health',
};

interface BusinessRow { id: string; name: string; sector?: string | null; slug?: string }

/**
 * Sector filter — parked, not deleted.
 *
 * The row only has content worth showing once at least a few sectors have
 * businesses in them. With just Government populated it rendered as a wide
 * white box holding two tiles and a lot of nothing. The code stays so it can
 * come back the day a credit union or a university is onboarded; flip this to
 * true then. Everything below is sized for the space it frees up.
 */
/* Below this many organisations, Home stops pretending to be a marketplace.

   "Shortest waits" above one lonely card, then "Agencies near you" above the
   same card again, is a screen announcing an emptiness it could have simply not
   announced. The launch state instead gives the one participating organisation
   real room and fills the rest with things that are true regardless of how many
   clients exist — how Lyne works, and that more are coming.

   Two, not one: the same problem exists with a pair. */
const SPARSE_MAX = 2;

const SHOW_SECTOR_FILTER = false;

function Monogram({ label, size = 60, radius = 30, bg = colors.surface, fg = colors.ink, border = true }: { label: string; size?: number; radius?: number; bg?: string; fg?: string; border?: boolean }) {
  const onColor = fg === '#fff' || fg === '#ffffff' || fg === colors.onDark;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, ...shadow.depth }}>
      <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: bg, borderWidth: border ? 1 : 0, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        <Sheen radius={radius} strength={0.75} />
        <Text style={{ fontFamily: font.extra, fontSize: size * 0.24, color: fg, ...(onColor ? depthText : null) }}>{label}</Text>
      </View>
    </View>
  );
}

/** "10:35 AM" today, "Wed 1:35 PM" on another day — the time on the hero's
    helper button. A helper is booked days ahead, and a bare "1:35" for
    Wednesday read as this afternoon. */
function leaveLabel(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
  const time = `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() >= 12 ? 'PM' : 'AM'}`;
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return time;
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${time}`;
}

export default function HomeScreen() {
  const topPad = useTopPad(18);
  const navigation = useNavigation<any>();
  const { user } = useAuth();
  const [refreshing, setRefreshing] = useState(false);
  const [sector, setSector] = useState<string | null>(null);
  /* A live Line Helper, so the hero can show it instead of offering to plan a
     visit you have already planned. Cheap and quiet: one row, polled slowly,
     and it simply returns null for everyone who has none. */
  const helperQuery = useQuery({
    queryKey: ['line-helper-active'],
    queryFn: () => api.get<{ helper: { id: string; leave_home_at: string; status: string } | null }>('/line-helper/active'),
    enabled: Boolean(user?.id),
    refetchInterval: 120_000,
    staleTime: 60_000,
    /* Never let this one break the home screen — it is an enhancement, and a
       customer with no helper is the overwhelmingly common case. */
    retry: false,
  });
  const activeHelper = helperQuery.data?.helper ?? null;

  /* Bookings this person holds and has not used yet: a Saturday banking place,
     an appointment, a clinic. Check-in used to be three taps deep (an
     organisation, its sessions, the session), so on the day somebody standing
     at the door could not find it. Shown first on Home instead, with the
     button on the day itself. */
  const bookingsQuery = useQuery({
    queryKey: ['my-sessions'],
    queryFn: () => api.get<Array<{
      registration_id: string; registration_code: string; appointment_time?: string | null;
      registration_status: string; queue_ticket_id?: string | null;
      session: { id: string; name: string; session_date: string; starts_at?: string | null; business_name?: string; location_name?: string | null; sector?: string | null };
    }>>('/sessions/mine'),
    enabled: Boolean(user?.id),
    refetchInterval: 120_000,
    retry: false,
  });
  const todayIso = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const bookings = (bookingsQuery.data || [])
    .filter((b) => b.registration_status === 'registered' && b.session?.session_date >= todayIso)
    .slice(0, 2);

  const [openOnly, setOpenOnly] = useState(true);
  const devicePlace = useDevicePlace();
  const column = useContentColumn();
  /* Everything below steps up on a tablet: the device is held further away,
     and phone-sized controls on a 13-inch screen read as an app that has not
     been looked at on one. */
  const wide = useWide();
  const firstName = (user?.full_name || '').split(/\s+/)[0] || 'there';
  const ticket = useActiveTicket();
  const { prefs } = usePreferences();

  const { data: allBranches = [], isLoading, error, refetch } = useQuery({
    queryKey: ['mobile-branches'],
    queryFn: () => api.get<BranchSummary[]>('/branches', false),
    refetchInterval: 30_000,
  });
  /* Home recommends only what is within reach: the same country and about
     three hours away (lib/nearby.ts). Search still finds anything by name. */
  const { list: branches, reach, coords, reachKm } = useNearby(allBranches);
  /* These two used to be destructured for their data alone, so a failure in
     either was completely silent: the agency names quietly went missing from
     the cards, and the bell showed "0 unread" whether there were none or the
     request had failed. Silence is the worst of the four states — the screen
     looks correct and is wrong. */

  /* The agencies this person actually uses.
     A marketplace that opens on whichever agency happens to be quietest is
     ignoring the strongest signal it has: somebody who saved the Tax Office is
     far more likely to be opening this app for the Tax Office than for a credit
     union they have never visited. Failure is silent — an unsaved list is the
     normal state for a new account, and it must not put an error on Home. */
  const { data: savedAgencies = [] } = useQuery({
    queryKey: ['saved-businesses'],
    queryFn: () => api.get<Array<{ id: string }>>('/saved'),
    staleTime: 5 * 60_000,
    retry: 0,
  });
  const savedIds = useMemo(
    () => new Set(savedAgencies.map((b) => String(b.id))),
    [savedAgencies],
  );

  const { data: businesses = [], isError: businessesFailed } = useQuery({
    queryKey: ['mobile-businesses'],
    queryFn: () => api.get<BusinessRow[]>('/businesses', false),
  });
  const {
    data: notifications = [],
    refetch: refetchNotifications,
    isError: notificationsFailed,
  } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<Array<{ id: string; is_read: boolean | number }>>('/notifications'),
    refetchInterval: 30_000,
  });
  /* null, not 0, when we could not ask. The badge renders nothing at all rather
     than asserting an all-clear it has no basis for. */
  const unread = notificationsFailed ? null : notifications.filter(n => !n.is_read).length;

  /* "Good morning" at 9pm is the kind of small lie that makes an app feel
     unattended. Computed per render, not per session. */
  const greeting = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    // Bookings too: one made on the web or by staff should appear on a pull.
    await Promise.allSettled([refetch(), refetchNotifications(), bookingsQuery.refetch()]);
    setRefreshing(false);
  }, [refetch, refetchNotifications, bookingsQuery]);

  const sectorOf = useMemo(() => {
    const map = new Map<string, string>();
    businesses.forEach(b => { if (b.sector) map.set(b.id, b.sector); });
    return map;
  }, [businesses]);

  // Only offer a sector chip when something is actually filed under it.
  const sectors = useMemo(() => {
    const present = new Set<string>();
    branches.forEach(b => { const s = sectorOf.get(b.business_id); if (s) present.add(s); });
    return Array.from(present);
  }, [branches, sectorOf]);

  // Branches that are actually OPEN now (by their own hours) rank first — a
  // closed branch's stale low wait must never beat a live line.
  /* Nearest first, in 3-mile bands: two branches a few minutes apart still
     sort by wait, but a branch an hour away never beats the one down the road
     because its line is shorter. */
  const milesOff = useCallback((b: BranchSummary) => {
    const lat = Number(b.latitude); const lng = Number(b.longitude);
    if (!coords || !Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return 0;
    return Math.floor(distanceKm(coords, { lat, lng }) / 5);
  }, [coords]);

  const sorted = useMemo(() => {
    const now = new Date();
    const openRank = (b: BranchSummary) => (branchOpenInfo(now, hoursFromBranch(b)).state === 'open' ? 1 : 0);
    return [...branches]
      .filter(b => !sector || sectorOf.get(b.business_id) === sector)
      .filter(b => !openOnly || branchOpenInfo(now, hoursFromBranch(b)).state === 'open')
      .sort((a, b) => (openRank(b) - openRank(a)) || (milesOff(a) - milesOff(b)) || Number(a.avg_wait_minutes) - Number(b.avg_wait_minutes));
  }, [branches, sector, sectorOf, openOnly, milesOff]);

  // One row per agency, carrying that agency's best branch — the marketplace
  // browses agencies, and five rows of the same agency's branches is a list
  // that repeats itself instead of showing choice.
  const agencyRows = useMemo(() => {
    const byBusiness = new Map<string, { best: BranchSummary; count: number }>();
    sorted.forEach(b => {
      const hit = byBusiness.get(b.business_id);
      if (!hit) byBusiness.set(b.business_id, { best: b, count: 1 });
      else hit.count += 1;
    });
    /* Saved first, and within each group the order the sort above already
       established — open before closed, then shortest wait. Wait time still
       decides the rest of the list; this only says the places you have chosen
       come before the places you have not. */
    return Array.from(byBusiness.values()).sort(
      (a, b) => Number(savedIds.has(String(b.best.business_id)))
              - Number(savedIds.has(String(a.best.business_id))),
    );
  }, [sorted, savedIds]);

  /* Agency tiles. Built from the businesses actually on screen, so an agency
     onboarded next week appears without a code change, and a demo that is all
     government offices does not show five dead categories.

     Built from `branches` rather than `sorted`, because `sorted` carries the
     open-now filter and this row is a directory, not a join list. Tapping a
     tile opens the agency page — hours, branches, phone numbers — which is
     exactly what somebody wants at seven in the evening. Filtering it left the
     row half empty after closing time and hid four agencies that still had
     something to say. Open agencies still come first, so the tile you can act
     on now is the one nearest the thumb. */
  const tiles = useMemo(() => {
    const now = new Date();
    const seen = new Map<string, { id: string; label: string; acronym: string; open: boolean }>();
    branches
      .filter(b => !sector || sectorOf.get(b.business_id) === sector)
      .forEach(b => {
        const open = branchOpenInfo(now, hoursFromBranch(b)).state === 'open';
        const hit = seen.get(b.business_id);
        if (!hit) {
          seen.set(b.business_id, {
            id: b.business_id,
            label: b.business_name,
            acronym: orgAcronym(b.business_short_name, b.business_name),
            open,
          });
        } else if (open) {
          hit.open = true;
        }
      });
    const list = Array.from(seen.values())
      .sort((a, b) => Number(b.open) - Number(a.open))
      .slice(0, 8);
    return list.map(x => ({
      ...x,
      onPress: () => navigation.navigate('Business', { businessId: x.id, businessName: x.label }),
    }));
  }, [branches, sector, sectorOf, navigation]);

  /* The badges, and the rule behind each one.

     Every badge is a fact about the numbers on the card, decided here once so
     no two cards can claim the same superlative. A card with nothing true to
     say carries no badge at all — that is the honest outcome, and it is better
     than reaching for a fourth label to fill the slot. "Closest to you" is
     absent until the app actually knows where the phone is; it is the one the
     reference implies and the one we cannot yet earn. */
  const recommended = useMemo(() => {
    const rows = agencyRows.map(r => r.best);
    if (!rows.length) return [];

    const open = rows.filter(b => isBranchOpen(b));
    const pool = open.length ? open : rows;

    const waitOf = (b: BranchSummary) => Math.round(Number(b.avg_wait_minutes || 0));
    const aheadOf = (b: BranchSummary) => Number(b.total_waiting || 0);

    const shortest = pool.reduce((a, b) => (waitOf(b) < waitOf(a) ? b : a), pool[0]);
    const busiest = pool.reduce((a, b) => (aheadOf(b) > aheadOf(a) ? b : a), pool[0]);
    const empty = pool.find(b => aheadOf(b) === 0 && isBranchOpen(b));

    const badgeFor = (b: BranchSummary): BadgeKind => {
      if (empty && b.id === empty.id) return 'no_queue';
      if (b.id === shortest.id && waitOf(shortest) > 0) return 'shortest';
      if (b.id === busiest.id && aheadOf(busiest) > 0 && busiest.id !== shortest.id) return 'busiest';
      return null;
    };

    return rows.map(branch => ({ branch, badge: badgeFor(branch) }));
  }, [agencyRows]);

  const openBranch = (b: BranchSummary) => navigation.navigate('Branch', { businessId: b.business_id, branchId: b.id, branchName: b.name });

  const ahead = ticket ? Math.max(0, (ticket.waiting_position ?? ticket.position ?? 1) - 1) : 0;
  const urgent = !!ticket && (ticket as { triage_flag?: string }).triage_flag === 'possibly_urgent' && ticket.status !== 'in_service';

  return (
    <View style={t.root}>
      <ScreenScroll over="tabBar"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: topPad, ...column }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
      >
        {/* greeting + location */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: wide ? 14 : 10, height: wide ? 68 : 52 }}>
          {/* Visually 38, but hitSlop keeps the real target at 44 — the header
              is furniture, not the point of the screen, and it was competing
              with the headline underneath it. */}
          <TouchableOpacity
            onPress={() => navigation.navigate('Profile')}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Your account"
            hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
            style={{ borderRadius: wide ? 27 : 19, ...shadow.depth }}
          >
            <View style={{ width: wide ? 54 : 38, height: wide ? 54 : 38, borderRadius: wide ? 27 : 19, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
              <Sheen radius={wide ? 27 : 19} />
              <Text style={{ color: '#fff', fontFamily: font.extra, fontSize: wide ? 19 : 13.5, ...depthText }}>{personInitials(user?.full_name || 'L')}</Text>
            </View>
          </TouchableOpacity>
          <View style={{ flex: 1, minWidth: 0 }}>
            {/* The greeting moved into the headline below — saying "Hello, X"
                here and "Good morning, X" twenty pixels lower said the same
                thing twice and made neither land. */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Icon name="pin" size={wide ? 17 : 13} color={colors.muted} />
              {/* The phone if it will say without being asked, otherwise the town
                  they told us in setup. Never a hardcoded capital: this is the
                  first place an onboarding answer has to show up, and the first
                  place a wrong guess is visible. */}
              <Text numberOfLines={1} style={{ fontFamily: font.bold, fontSize: wide ? 17 : 13, color: colors.muted, letterSpacing: -0.2 }}>{homeLocationLabel(prefs, devicePlace)}</Text>
              <Icon name="chevronDown" size={wide ? 14 : 11} color={colors.muted} />
            </View>
          </View>
          <TouchableOpacity onPress={() => navigation.navigate('Notifications')} accessibilityRole="button" accessibilityLabel={`Notifications${unread ? `, ${unread} unread` : ''}`}
            style={{ width: wide ? 58 : 44, height: wide ? 58 : 44, borderRadius: wide ? 29 : 22, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow.card }}>
            <Icon name="bell" size={wide ? 27 : 21} color={colors.ink} />
            {/* null means we could not ask — draw no badge rather than an
                all-clear we have no basis for. */}
            {unread !== null && unread > 0 && (
              <View style={{ position: 'absolute', top: -1, right: -1, minWidth: 19, height: 19, borderRadius: 10, backgroundColor: colors.busy, borderWidth: 2.5, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}>
                <Text style={{ fontFamily: font.extra, fontSize: 10, color: '#fff' }}>{unread}</Text>
              </View>
            )}
          </TouchableOpacity>
        </View>

        {/* your bookings — check in from here on the day */}
        {bookings.map((b) => {
          const isToday = b.session.session_date === todayIso;
          const [yy, mm, dd] = b.session.session_date.split('-').map(Number);
          const when = isToday ? 'Today' : new Date(yy, mm - 1, dd).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
          // "14:00" from the API, "2:00 PM" on screen like everywhere else.
          const twelve = (hhmm?: string | null) => {
            const [h, m] = String(hhmm || '').split(':').map(Number);
            if (!Number.isFinite(h) || !Number.isFinite(m)) return '';
            return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
          };
          const time = b.appointment_time ? twelve(b.appointment_time) : (b.session.starts_at ? `From ${twelve(b.session.starts_at)}` : '');
          return (
            <TouchableOpacity
              key={b.registration_id}
              activeOpacity={0.9}
              onPress={() => navigation.navigate('Session', { sessionId: b.session.id })}
              accessibilityRole="button"
              accessibilityLabel={`${isToday ? 'Check in for' : b.session.sector === 'judiciary' ? 'Your court date:' : 'Your booking:'} ${b.session.name}, ${when}`}
              style={{ backgroundColor: isToday ? colors.accent : colors.surface, borderRadius: 22, padding: 16, marginTop: 14,
                borderWidth: isToday ? 0 : 1, borderColor: colors.borderSoft, ...(isToday ? shadow.depth : {}) }}
            >
              {isToday && <Sheen radius={22} />}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                <View style={{ width: 46, height: 46, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: isToday ? 'rgba(255,255,255,.16)' : colors.infoSoft }}>
                  <Icon name="ticketOutline" size={23} color={isToday ? '#fff' : colors.accent} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  {/* When first: the time is what someone glancing at Home needs,
                      and it was the part being cut off. */}
                  <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: 15, letterSpacing: -0.3, color: isToday ? '#fff' : colors.ink }}>
                    {[when, time].filter(Boolean).join(' · ')}
                  </Text>
                  <Text numberOfLines={2} style={{ fontFamily: font.medium, fontSize: 12.5, marginTop: 3, color: isToday ? 'rgba(255,255,255,.8)' : colors.muted }}>
                    {[b.session.sector === 'judiciary' ? 'Court date' : b.appointment_time ? 'Appointment' : null, b.session.business_name, b.session.name.split(' — ')[0]].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                <View style={{ borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14,
                  backgroundColor: isToday ? '#fff' : colors.surfaceAlt }}>
                  <Text style={{ fontFamily: font.extra, fontSize: 13, color: colors.accent }}>{isToday ? 'Check In' : 'View'}</Text>
                </View>
              </View>
            </TouchableOpacity>
          );
        })}

        {/* live ticket — the reminder tile from the reference, doing real work */}
        {!!ticket && (
          <TouchableOpacity
            activeOpacity={0.9}
            onPress={() => navigation.navigate('Ticket', { ticketId: ticket.id })}
            style={{ backgroundColor: colors.surface, borderRadius: 22, padding: 16, marginTop: 14, borderWidth: 1, borderColor: urgent ? 'rgba(220,38,38,.45)' : colors.borderSoft }}
          >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View style={{ width: 46, height: 46, borderRadius: 16, backgroundColor: colors.infoSoft, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="clock" size={23} color={colors.accent} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: 15, color: colors.ink, letterSpacing: -0.3 }}>
                {ticket.status === 'called' ? "It's your turn" : ticket.status === 'in_service' ? 'You are being served' : "You're in line"}
              </Text>
              <Text numberOfLines={1} style={{ fontFamily: font.medium, fontSize: 12.5, color: colors.muted, marginTop: 3 }}>
                {ticket.branch_name || 'Your branch'}{ticket.status === 'waiting' ? ` · ${ahead} ahead` : ''}
              </Text>
            </View>
            {ticket.status === 'waiting' && (
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ fontFamily: font.extra, fontSize: 24, lineHeight: 26, letterSpacing: -0.6, color: colors.accent, fontVariant: ['tabular-nums'] }}>
                  {Math.max(0, Number(ticket.estimated_wait_minutes || 0))}
                  <Text style={{ fontFamily: font.semibold, fontSize: 13, letterSpacing: 0, color: colors.muted }}> min</Text>
                </Text>
                <Text style={{ fontFamily: font.medium, fontSize: 12, color: colors.muted, marginTop: 4 }}>left to wait</Text>
              </View>
            )}
          </View>
          {/* The triage answers flagged this visit: the same advice as the
              ticket, here too, because Home is where people look while they
              wait. Gone once they are being seen. */}
          {urgent && <View style={{ marginTop: 12 }}><UrgentNotice compact /></View>}
          </TouchableOpacity>
        )}

        {/* The opening, then the promo panel — the order the reference uses.
            The greeting stays because it is the one line on Home addressed to a
            person rather than to a queue. */}
        <View style={{ marginTop: ticket ? 22 : 18 }}>
          <Text style={{ ...type.callout, fontSize: wide ? 19 : 14.5, color: colors.muted }}>
            {greeting}, {firstName}.
          </Text>
          <Text style={{ fontFamily: font.semibold, fontSize: wide ? 40 : 28, lineHeight: wide ? 46 : 32, color: colors.ink, letterSpacing: wide ? -1 : -0.7, marginTop: wide ? 8 : 6 }}>
            What do you need{'\n'}to get done?
          </Text>
        </View>

        {/* search */}
        <TouchableOpacity activeOpacity={0.85} onPress={() => navigation.navigate('Search')}
          accessibilityRole="button" accessibilityLabel="Search by name, town or service"
          style={{ height: wide ? 70 : 54, borderRadius: wide ? 21 : 17, backgroundColor: colors.surface, flexDirection: 'row', alignItems: 'center', gap: wide ? 14 : 11, paddingLeft: wide ? 21 : 16, paddingRight: wide ? 9 : 7, marginTop: wide ? 24 : 18, ...shadow.card }}>
          <Icon name="search" size={wide ? 24 : 19} color={colors.muted} />
          <ChangingText prefix="Search " phrases={searchTitles()} still="places & services" containerStyle={{ flex: 1 }}
            style={{ fontFamily: font.semibold, fontSize: wide ? 18 : 14, color: colors.muted }} />
          <View style={{ width: wide ? 52 : 40, height: wide ? 52 : 40, borderRadius: wide ? 16 : 13, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="sliders" size={wide ? 24 : 19} color={colors.accentInk} />
          </View>
        </TouchableOpacity>

        <HomeHero
          onJoinNow={() => navigation.navigate('Search')}
          onPlanLater={() => navigation.navigate('Plan')}
          helper={activeHelper ? {
            leaveLabel: leaveLabel(activeHelper.leave_home_at),
            onOpen: () => navigation.navigate('HelperHold'),
          } : null}
        />

        {/* Popular places — the reference's category grid, carrying agencies
            because that is what people navigate a queue app by.

            The section stays even with nothing in it. A first release ships
            before any agency has signed, and a row that silently disappears
            teaches somebody the app is broken; a row that says what will live
            there teaches them what the app is for. */}
        <View style={{ marginTop: 26 }}>
          <RailHead title="Popular places" actionLabel="See all" onAction={() => navigation.navigate('Search')} />
          {tiles.length > 0 ? (
            <TileGrid items={tiles} />
          ) : (
            <View style={{
              flexDirection: 'row', alignItems: 'center', gap: 13,
              backgroundColor: colors.surface, borderRadius: 20, padding: 16, ...shadow.card,
            }}>
              <View style={{ width: 46, height: 46, borderRadius: 15, backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="pin" size={20} color={colors.muted} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontFamily: font.extra, fontSize: 14.5, color: colors.ink, letterSpacing: -0.2 }}>
                  The places you use will sit here
                </Text>
                <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: colors.muted, marginTop: 3, lineHeight: 17 }}>
                  As agencies come on Lyne, tap one to jump straight to its lines.
                </Text>
              </View>
            </View>
          )}
        </View>

        {/* Recommended — the badged card rail. Each badge is computed from the
            live figures below, never assigned for decoration. */}
        <View style={{ marginTop: 26 }}>
          <RailHead
            title={savedIds.size ? titlesFor([...savedIds].map(id => sectorOf.get(id)), k => `your ${k.many}`) : 'Recommended for you'}
            actionLabel="View all"
            onAction={() => navigation.navigate('Search')}
          />

          {isLoading && <SkeletonRows count={2} />}

          {/* AN ERROR CARD ONLY WHEN THERE IS NOTHING TO SHOW.
              This rendered on `error` alone while the list below rendered on
              `recommended.length`, and react-query keeps the last good data
              through a failed refetch — so both were true at once and the card
              sat on top of the agencies it said could not be loaded. Its "Try
              again" looked dead for the same reason: the retry worked, the data
              was already on screen, and nothing visibly changed.

              With data in hand a failed refresh is not a failure worth a card.
              It gets the line below instead, which says the figures are the
              last known ones — which is the only thing a person needs to know. */}
          {!!error && !isLoading && recommended.length === 0 && (
            <ErrorCard
              title="Waits unavailable"
              message="Live queue times could not be loaded."
              onRetry={() => refetch()}
            />
          )}

          {!!error && !isLoading && recommended.length > 0 && (
            <TouchableOpacity
              onPress={() => refetch()}
              accessibilityRole="button"
              accessibilityLabel="Waits may be out of date. Tap to refresh."
              style={{
                flexDirection: 'row', alignItems: 'center', gap: 8,
                backgroundColor: colors.surfaceAlt, borderRadius: 12,
                paddingVertical: 9, paddingHorizontal: 12, marginBottom: 12,
              }}
            >
              <Icon name="clock" size={14} color={colors.sub} />
              <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 12, color: colors.sub }}>
                Showing the last known waits — tap to refresh.
              </Text>
            </TouchableOpacity>
          )}

          {/* Two different nothings, and they must not share a sentence.
              "Every branch is closed" is true when the app knows about
              branches and none is open; on a fresh install that knows about no
              agency at all it is a lie, and the button under it does nothing
              because there is nothing to unfilter. */}
          {!isLoading && !error && recommended.length === 0 && branches.length === 0 && (
            <View style={{ backgroundColor: colors.surface, borderRadius: 22, padding: 26, alignItems: 'center', ...shadow.card }}>
              <Icon name="government" size={26} color={colors.muted} />
              <Text style={{ fontFamily: font.extra, fontSize: 16, color: colors.ink, marginTop: 12 }}>No agencies yet</Text>
              <Text style={{ fontFamily: font.medium, fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 6, lineHeight: 19 }}>
                When an agency joins Lyne, its branches and live wait times show up here — busiest first, so you can pick the shortest line.
              </Text>
            </View>
          )}

          {!isLoading && !error && recommended.length === 0 && branches.length > 0 && (
            <View style={{ backgroundColor: colors.surface, borderRadius: 22, padding: 26, alignItems: 'center', ...shadow.card }}>
              <Icon name="clock" size={26} color={colors.muted} />
              <Text style={{ fontFamily: font.extra, fontSize: 16, color: colors.ink, marginTop: 12 }}>Nothing open here yet</Text>
              <Text style={{ fontFamily: font.medium, fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 6, lineHeight: 19 }}>
                Every branch in this filter is closed right now. Switch to All to see them anyway.
              </Text>
              <TouchableOpacity onPress={() => setOpenOnly(false)} style={{ marginTop: 16, backgroundColor: colors.accent, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 20 }}>
                <Text style={{ fontFamily: font.extra, fontSize: 14, color: colors.accentInk }}>Show all branches</Text>
              </TouchableOpacity>
            </View>
          )}

          {recommended.length > 0 && (
            <Rail>
              {recommended.map(({ branch, badge }) => (
                <BranchCard
                  key={branch.id}
                  branch={branch}
                  badge={badge}
                  onOpen={() => openBranch(branch)}
                  onJoin={() => navigation.navigate('Service', { businessId: branch.business_id, branchId: branch.id })}
                />
              ))}
            </Rail>
          )}
        </View>

        {/* What Lyne actually does, in four short claims. */}
        <View style={{ marginTop: 30 }}>
          <ProofRow />
        </View>

        {/* The full list, under the proofs — the rail shows a handful, this is
            everywhere else, in the same shape the Search results use so the two
            screens do not teach two different reading habits. */}
        {agencyRows.length > 0 && (
          <View style={{ marginTop: 30 }}>
            <RailHead
              title={reach === 'near' ? titlesFor(agencyRows.map(r => sectorOf.get(r.best.business_id)), k => `${k.many} near you`) : reach === 'country' ? `Nothing within ${Math.round(reachKm * 0.621371)} miles yet` : 'Nothing in your country yet'}
              actionLabel="See all"
              onAction={() => navigation.navigate('Search')}
            />
            <View style={{ gap: 10 }}>
              {agencyRows.map(({ best, count }, i) => {
                const wait = Math.round(Number(best.avg_wait_minutes || 0));
                const isOpen = isBranchOpen(best);
                return (
                  <Appear key={best.business_id} index={i}>
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => openBranch(best)}
                      accessibilityRole="button"
                      accessibilityLabel={`${best.business_name}, ${countPlaces(placeWords(sectorOf.get(best.business_id)), count)}, ${isOpen ? 'open' : 'closed'}`}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 13, backgroundColor: colors.surface, borderRadius: 20, padding: 14, ...shadow.card }}
                    >
                      <View style={{ width: 46, height: 46, borderRadius: 15, backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center' }}>
                        <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: orgAcronym(best.business_short_name, best.business_name).length >= 5 ? 11.5 : 13.5, color: colors.accent }}>
                          {orgAcronym(best.business_short_name, best.business_name)}
                        </Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: 15, color: colors.ink, letterSpacing: -0.3 }}>
                          {best.business_name}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 }}>
                          <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: colors.muted }}>
                            {countPlaces(placeWords(sectorOf.get(best.business_id)), count)}
                          </Text>
                          <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: isOpen ? colors.light : colors.muted }} />
                          <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: isOpen ? colors.light : colors.muted }}>
                            {isOpen ? 'Open' : 'Closed'}
                          </Text>
                        </View>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontFamily: font.extra, fontSize: 18, color: colors.ink, letterSpacing: -0.5 }}>{waitShort(wait)}</Text>
                        <Text style={{ fontFamily: font.semibold, fontSize: 10.5, color: colors.muted, letterSpacing: 0.4 }}>SHORTEST</Text>
                      </View>
                    </TouchableOpacity>
                  </Appear>
                );
              })}
            </View>
          </View>
        )}

      </ScreenScroll>
      <TabBar active="Home" showTicketPill={false} />
    </View>
  );
}

export { Monogram };
