import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, RefreshControl, Text, TouchableOpacity, View } from 'react-native';
import { RouteProp, useIsFocused, useNavigation, useRoute } from '@react-navigation/native';
import { StatusBar } from 'expo-status-bar';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { colors, font, shadow, t, type, initials } from '../../lib/theme';
import { useTopPad } from '../../lib/insets';
import { useRefresh } from '../../lib/useRefresh';
import { haptics } from '../../lib/haptics';
import api, { isGone } from '../../lib/apiClient';
import { TicketRecord } from '../../lib/mobileData';
import { useAuth } from '../../hooks/useAuth';
import { cancelDepartureReminder, registerPushNotifications, scheduleQueueUpdateNotification } from '../../lib/notifications';
import { endLiveTicket, syncLiveTicket } from '../../lib/liveTicket';
import { useContentColumn } from '../../lib/stage';
import { WALLET_PASS_ENABLED } from '../../lib/features';
import Code39Barcode from '../../components/Code39Barcode';
import { Press } from '../../components/Press';
import { ErrorCard, describeLoadFailure } from '../../components/Feedback';
import { ConfirmSheet } from '../../components/ConfirmSheet';
import { HoldButton } from '../../components/HoldButton';
import { LeaveReasonSheet } from '../../components/LeaveReasonSheet';
import { TicketPrinter } from '../../components/TicketPrinter';
import Icon from '../../components/Icon';
import { Ionicons } from '@expo/vector-icons';
import TicketPass from '../../components/TicketPass';
import { UrgentNotice } from '../../components/TriageQuestions';
import { CourtOutcome, CourtWhere } from '../../components/CourtTicketCard';
import { RootStackParamList } from '../../navigation/AppNavigator';
import { usePlaceWords } from '../../lib/placeWords';
import ScreenScroll from '../../components/ScreenScroll';

type Params = RouteProp<RootStackParamList, 'Ticket'>;

/* Whose wallet, and whose store. Read once — the platform does not change
   while the app is running. Only ever reached when WALLET_PASS_ENABLED is on. */
const WALLET_NAME = Platform.OS === 'android' ? 'Google Wallet' : 'Apple Wallet';
const WALLET_NOTE = Platform.OS === 'android'
  ? 'Wallet passes arrive with the Play Store release.'
  : 'Wallet passes arrive with the App Store release.';

const TERMINAL_META: Record<string, { label: string; tone: string; note: string }> = {
  no_show: { label: 'Place released', tone: colors.busy, note: 'The call window passed, so your spot was released. You can rejoin the queue below.' },
  left: { label: 'You left the queue', tone: colors.muted, note: 'You left this line. Join again whenever you are ready.' },
  cancelled: { label: 'Ticket cancelled', tone: colors.muted, note: 'A member of staff at the branch ended this ticket. If you were not expecting that, please speak to someone there.' },
  served: { label: 'Completed', tone: colors.light, note: 'This visit is complete. See you next time!' },
};

/* Why a ticket ended when the system ended it, not the person. "Cancelled" alone
   reads like a fault; these say what actually happened. */
const CLOSED_REASON_META: Record<string, { label: string; note: string }> = {
  transferred: { label: 'Moved to another line', note: 'Staff moved you to another line here. Your new ticket is on the Ticket tab.' },
  branch_closed_before_called: { label: 'Branch closed', note: 'The branch closed before your number was called, so this ticket has ended. You can join again when it reopens.' },
  branch_closed_after_called: { label: 'Branch closed', note: 'Your number was called, but the branch closed before you reached the counter.' },
  branch_closure: { label: 'Branch closed', note: 'The branch closed unexpectedly, so this ticket has ended. The branch page says why, and when it expects to reopen.' },
  service_not_finalised: { label: 'Branch closed', note: 'The branch closed before your visit was finished in the system, so this ticket has been closed.' },
};

/** A label/value pair from the boarding pass's detail grid. */
function Cell({ label, value, wide }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return (
    <View style={{ flex: wide ? 1.4 : 1, minWidth: 0 }}>
      <Text style={{ fontFamily: font.bold, fontSize: 11.5, color: colors.muted, letterSpacing: 0.5 }}>{label}</Text>
      <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: 17, color: colors.ink, marginTop: 4, letterSpacing: -0.4 }}>{value}</Text>
    </View>
  );
}

export default function TicketScreen() {
  const column = useContentColumn();
  const topPad = useTopPad(14);
  const focused = useIsFocused();
  const navigation = useNavigation<any>();
  const route = useRoute<Params>();
  const { user } = useAuth();
  const providedTicketId = route.params?.ticketId;
  const [leaving, setLeaving] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmIncomplete, setConfirmIncomplete] = useState(false);
  const [closing, setClosing] = useState(false);
  /* Holds the id of the ticket they just left, so the reason can still be sent
     after the ticket query has moved on. */
  const [askWhy, setAskWhy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [alerts, setAlerts] = useState<'idle' | 'enabling' | 'on' | 'denied'>('idle');
  const previous = useRef<{ id?: string; status?: string; wait?: number }>({});

  const enableAlerts = async () => {
    if (alerts === 'enabling' || alerts === 'on') return;
    try {
      setAlerts('enabling');
      const token = await registerPushNotifications();
      setAlerts(token ? 'on' : 'denied');
    } catch {
      setAlerts('denied');
    }
  };

  const activeTicketQuery = useQuery({
    queryKey: ['active-ticket'],
    queryFn: () => api.get<TicketRecord | null>('/tickets/active'),
    enabled: !providedTicketId,
    /* Only until there is a ticket: then the ticket's own query follows it, and a
       transfer asks again (movedTo). Stopping this second poll cut each phone's
       requests by 38% in the court-morning load test (docs/HOSTING.md). */
    refetchInterval: (query) => (query.state.data?.id ? false : 5_000),
  });
  const ticketId = providedTicketId || activeTicketQuery.data?.id;
  const ticketQuery = useQuery({
    queryKey: ['ticket', ticketId],
    queryFn: () => api.get<TicketRecord>(`/tickets/${ticketId}`),
    enabled: Boolean(ticketId),
    retry: (count, err) => !isGone(err) && count < 3,
    refetchInterval: (query) => (isGone(query.state.error) ? false : 5_000),
  });
  const ticket = ticketQuery.data;
  const words = usePlaceWords(ticket?.business_id);
  const { refreshing, onRefresh } = useRefresh(activeTicketQuery.refetch, ticketQuery.refetch);
  const queryClient = useQueryClient();

  /* Transferred: staff moved them to another line, which is a NEW ticket. Follow
     it — an opened ticket switches to the new one, and the active-ticket view
     asks again — instead of showing "Visit complete" for a visit that is still
     going on. */
  const movedTo = ticket?.closed_reason === 'transferred' ? ticket.transferred_to_ticket_id : null;
  useEffect(() => {
    if (!movedTo) return;
    if (providedTicketId) navigation.setParams({ ticketId: movedTo });
    else activeTicketQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movedTo]);

  useEffect(() => {
    if (!ticket) return;
    const liveStatuses = ['waiting', 'called', 'in_service'];
    if (ticket.closed_reason === 'transferred') return; // the new ticket takes over
    if (previous.current.id && previous.current.id !== ticket.id && ticket.transferred_from_ticket_id) {
      // Arrived here by transfer: say so once, with the new number.
      scheduleQueueUpdateNotification(
        `Moved to ${ticket.service_name || 'another line'}`,
        `Your new ticket is ${ticket.ticket_number}. You keep your place by the time you arrived.`,
        ticket.id,
      ).catch(() => {});
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } else if (previous.current.status && previous.current.status !== ticket.status) {
      // Buzz the phone on the two status changes that matter — being called
      // forward (the whole point of the app) and losing your place.
      if (ticket.status === 'called') haptics.success();
      else if (ticket.status === 'no_show') haptics.error();
      /* Plain sentences, not the raw status ("Blue Harbour: in service").
         Leaving is something the person just did on this screen, so it gets
         no banner telling them about it. */
      const where = ticket.branch_name || 'Your branch';
      const incomplete = ticket.readiness_outcome === 'incomplete';
      const court = ticket.court;
      const banner: Record<string, [string, string] | undefined> = {
        called: court
          ? ['Your matter is being called', court.shared_line ? `Head to ${court.room} now.` : `Go into ${court.room} now.`]
          : ["You're being called", `${where}: head to ${words.desk} and show your code.`],
        in_service: [words.servedTitle, `${where}: ${words.servedBody}`],
        served: court
          ? ['Hearing finished', court.outcome?.next_date_label ? `Your next date is ${court.outcome.next_date_label}.` : `${court.room}: your matter has been dealt with.`]
          : incomplete
          ? ['Visit marked incomplete', `${where}: join the line again whenever you are ready.`]
          : ['Visit complete', `${where}: thanks for using Lyne.`],
        no_show: ['You lost your place in line', `${where}: you were called and did not reach ${words.desk}.`],
        waiting: ['Back in line', `${where}: you are waiting again.`],
      };
      const note = banner[ticket.status];
      if (note) scheduleQueueUpdateNotification(note[0], note[1], ticket.id).catch(() => {});
      /* Pull the bell forward to meet the banner.
         The banner is local and fires the instant this 5s poll sees the change;
         the notification list is a separate query that polls every 20-30s. So
         somebody who read "You're being called", swiped it away and opened the
         bell found nothing there — the row existed on the server the whole time,
         the phone simply had not asked yet. Ask now. */
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } else if (previous.current.wait !== undefined && previous.current.wait !== ticket.estimated_wait_minutes) {
      scheduleQueueUpdateNotification('Wait time updated', Number(ticket.estimated_wait_minutes) > 0
        ? `Your estimated wait is now ${ticket.estimated_wait_minutes} ${Number(ticket.estimated_wait_minutes) === 1 ? 'minute' : 'minutes'}.`
        : 'You should be called any moment now.', ticket.id).catch(() => {});
    }
    // The ticket on the lock screen: a Live Activity on iOS, the ongoing
    // notification on Android (lib/liveTicket.ts).
    if (liveStatuses.includes(ticket.status)) {
      syncLiveTicket(ticket).catch(() => {});
    } else if (previous.current.status && liveStatuses.includes(previous.current.status)) {
      endLiveTicket(ticket).catch(() => {});
      // The ticket has gone terminal by any route — served, no-showed, swept at
      // closing. Whatever armed the "head out" alert, it is no longer true.
      cancelDepartureReminder();
    }
    previous.current = { id: ticket.id, status: ticket.status, wait: ticket.estimated_wait_minutes };
  }, [ticket, queryClient]);

  /* Directions hand off to whatever map app the person actually uses, rather
     than embedding a map nobody asked for. Only apps that are installed are
     offered — listing Waze to somebody who does not have it is a dead option
     dressed as a choice — and the query is the branch by name, which every one
     of them resolves without us shipping coordinates. */
  const openDirections = async () => {
    const target = [ticket?.branch_name, ticket?.business_name, 'Jamaica']
      .filter(Boolean).join(', ');
    const q = encodeURIComponent(target);

    const options: Array<{ label: string; url: string }> = [];
    const candidates = [
      { label: 'Apple Maps', url: `http://maps.apple.com/?q=${q}` },
      { label: 'Google Maps', url: `comgooglemaps://?q=${q}` },
      { label: 'Waze', url: `waze://?q=${q}` },
    ];
    for (const c of candidates) {
      // eslint-disable-next-line no-await-in-loop
      if (await Linking.canOpenURL(c.url).catch(() => false)) options.push(c);
    }
    /* Apple Maps is always present on iOS, but canOpenURL can still say no
       under an unusual configuration — falling back to the web URL means the
       button never does nothing. */
    if (!options.length) options.push({ label: 'Maps', url: `https://maps.google.com/?q=${q}` });

    if (options.length === 1) {
      Linking.openURL(options[0].url).catch(() => {});
      return;
    }
    Alert.alert(
      'Get directions',
      `Open ${ticket?.branch_name || 'this branch'} in:`,
      [
        ...options.map(o => ({ text: o.label, onPress: () => { Linking.openURL(o.url).catch(() => {}); } })),
        { text: 'Cancel', style: 'cancel' as const },
      ],
    );
  };

  // Leaving is irreversible — the place in line is released to the next person
  // and cannot be reclaimed — so it is confirmed rather than fired on one tap.
  /* For the person who reached the counter and could not finish. Recorded on
     the server exactly as the clerk's Incomplete control records it. */
  const markIncomplete = async () => {
    if (!ticketId) return;
    try {
      setClosing(true); setError('');
      await api.put(`/tickets/${ticketId}/incomplete`, {});
      await Promise.all([
        cancelDepartureReminder(),
        endLiveTicket(ticket || undefined),
        queryClient.invalidateQueries({ queryKey: ['active-ticket'] }),
        queryClient.invalidateQueries({ queryKey: ['ticket', ticketId] }),
      ]);
      setConfirmIncomplete(false);
    } catch (err: any) {
      setError(err?.message || `Could not update this visit. Try again, or tell the staff at ${words.desk}.`);
    } finally {
      setClosing(false);
    }
  };

  const leaveQueue = async () => {
    if (!ticketId) return;
    try {
      setLeaving(true); setError('');
      await api.put(`/tickets/${ticketId}/leave`, {});

      /* Tear down everything that says "you are in a line" before navigating.
         Leaving used to do none of this: the cached ticket stayed in
         react-query for its 30s staleTime, so the tab bar's ticket button and
         the home banner kept insisting the person was still queued for half a
         minute after they had left — and the departure reminder, which had no
         identifier and so no way to be cancelled, went off later for a queue
         they were no longer in. */
      await Promise.all([
        cancelDepartureReminder(),
        endLiveTicket(ticket || undefined),
        queryClient.invalidateQueries({ queryKey: ['active-ticket'] }),
        queryClient.invalidateQueries({ queryKey: ['ticket', ticketId] }),
      ]);

      setConfirmLeave(false);
      /* Ask, then leave the screen — not before. They are already out of the
         line at this point, so the question costs them nothing and cannot make
         leaving feel gated. */
      setAskWhy(ticketId);
    } catch (caught: unknown) {
      setConfirmLeave(false);
      haptics.error();
      setError(caught instanceof Error ? caught.message : 'Could not leave this queue.');
    } finally {
      setLeaving(false);
    }
  };

  const rejoin = () => {
    if (ticket?.branch_id && ticket?.service_id) {
      navigation.navigate('JoinQueue', { businessId: ticket.business_id || '', branchId: ticket.branch_id, serviceId: ticket.service_id, serviceName: ticket.service_name });
    } else {
      navigation.navigate('Main');
    }
  };

  if (!providedTicketId && activeTicketQuery.isLoading) {
    return <View style={{ flex: 1, backgroundColor: colors.dark, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.accent} /></View>;
  }

  /* Nothing live to show: not in a line, or the ticket asked for has closed and
     is gone (an old notification or a visit from History). Same screen either
     way, with the reason in its own words. */
  const noTicket = (title: string, message: string) => (
    <View style={{ flex: 1, backgroundColor: colors.dark, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
      {/* Light status bar over the dark screen; leaving hands it back. */}
      {focused && <StatusBar style="light" />}
      <View style={{ width: 132, height: 132, borderRadius: 44, backgroundColor: 'rgba(255,255,255,.07)', alignItems: 'center', justifyContent: 'center', marginBottom: 26 }}>
        <Icon name="ticketOutline" size={62} color="rgba(255,255,255,.4)" />
      </View>
      <Text style={{ fontFamily: font.extra, fontSize: 24, color: '#fff', letterSpacing: -0.8, textAlign: 'center' }}>{title}</Text>
      <Text style={{ fontFamily: font.medium, fontSize: 14.5, color: 'rgba(255,255,255,.55)', textAlign: 'center', marginTop: 10, lineHeight: 21, maxWidth: 280 }}>
        {message}
      </Text>
      <TouchableOpacity onPress={() => navigation.navigate('Main')}
        style={{ backgroundColor: colors.accent, borderRadius: 17, paddingVertical: 16, paddingHorizontal: 26, marginTop: 24 }}>
        <Text style={{ fontFamily: font.extra, fontSize: 15, color: colors.accentInk }}>Find a branch</Text>
      </TouchableOpacity>
    </View>
  );

  if (!ticketId) return noTicket(
    "You're not in a line",
    "Join one and your ticket lives here — your number, your code, and how long you've got.",
  );

  if (ticketQuery.isLoading) {
    return <View style={{ flex: 1, backgroundColor: colors.dark, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.accent} /></View>;
  }
  if (isGone(ticketQuery.error)) return noTicket(
    'This ticket has closed',
    'It finished or was removed, so there is nothing live to show. Your past visits are in History.',
  );
  if (ticketQuery.error || !ticket) {
    return (
      <View style={[t.root, { justifyContent: 'center', padding: 24 }]}>
        <ErrorCard
          title="Ticket unavailable"
          message={ticketQuery.error ? describeLoadFailure(ticketQuery.error) : 'Your live ticket could not be loaded. Try again in a moment.'}
          onRetry={() => ticketQuery.refetch()}
        />
      </View>
    );
  }

  const ahead = Math.max(0, (ticket.waiting_position ?? ticket.position ?? 1) - 1);
  const active = ['waiting', 'called', 'in_service'].includes(ticket.status);
  const called = ticket.status === 'called';
  const inService = ticket.status === 'in_service';
  /* A visit closed as incomplete is stored as served (that is how the branch
     counts it), but telling the customer it is "complete" would contradict the
     button they just pressed. */
  const terminal = ticket.status === 'served' && ticket.readiness_outcome === 'incomplete'
    ? { ...TERMINAL_META.served, label: 'Marked incomplete', note: 'This visit was marked incomplete. You can join the line again whenever you are ready.' }
    : TERMINAL_META[ticket.status] && { ...TERMINAL_META[ticket.status], ...CLOSED_REASON_META[ticket.closed_reason ?? ''] };
  /* Still in the line, so leaving and alerts still mean something. Once the
     ticket is in_service neither does: there is no place left to give up and
     nothing left to be told. */
  const queued = called || ticket.status === 'waiting';
  const court = ticket.court || null;
  const statusLabel = called
    ? court ? (court.shared_line ? `Now calling: head to ${court.room}` : `Now calling: go into ${court.room}`) : words.calledStatus
    : inService
      ? words.servedStatus
      : ticket.status_message || (active ? 'You are in line' : terminal?.label || ticket.status.replace('_', ' '));
  const spot = ticket.waiting_position ?? ticket.position;

  return (
    <View style={{ flex: 1, backgroundColor: colors.dark }}>
      {/* Light status bar over the dark screen; leaving hands it back. */}
      {focused && <StatusBar style="light" />}
      {/* The terminal does not scroll; the paper does. Keeping the header above
          the slot is what lets the ticket feed back INTO the machine when you
          scroll it up, instead of sliding under a picture of one. */}
      <View style={{ paddingHorizontal: 20, paddingTop: topPad }}>
        <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <TouchableOpacity onPress={() => navigation.navigate('Main')} accessibilityRole="button" accessibilityLabel="Go back"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,.11)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="back" size={21} color="#fff" />
          </TouchableOpacity>
          <Text style={{ fontFamily: font.extra, fontSize: 18, color: '#fff', letterSpacing: -0.4 }}>Your ticket</Text>
        </View>
      </View>

      {/* Prints once, on the visit the ticket was issued — never again for the
          same ticket. This screen is checked over and over while somebody
          waits. */}
      <TicketPrinter printKey={active ? ticketId : undefined}>
      <ScreenScroll over="nothing" contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 6, ...column }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}>

        {/* A red-flag triage answer: they are in the line, but should go to
            the triage desk now rather than wait. Stays up until they are seen. */}
        {(ticket as { triage_flag?: string }).triage_flag === 'possibly_urgent' && !inService ? (
          <View style={{ marginBottom: 14, borderRadius: 18, backgroundColor: '#fff' }}><UrgentNotice /></View>
        ) : null}

        {/* A court matter: the courtroom, and "go in now", lead the screen. */}
        {court && active ? <CourtWhere court={court} status={ticket.status} /> : null}

        {/* status banner — the one thing that must never be missed */}
        {(called || inService) && !court && (
          <View style={{ backgroundColor: called ? colors.accent : colors.light, borderRadius: 18, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 11, marginBottom: 14 }}>
            <Icon name="check" size={22} color="#fff" knockout={called ? colors.accent : colors.light} />
            <Text style={{ flex: 1, fontFamily: font.extra, fontSize: 14.5, color: '#fff' }}>{statusLabel}</Text>
          </View>
        )}

        {/* Arrived by transfer: where from, and the old number, so the new one
            is not a surprise and they can say it at the desk if asked. */}
        {active && ticket.transferred_from_number ? (
          <View style={{ backgroundColor: colors.surface, borderRadius: 18, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 11, marginBottom: 14, ...shadow.card }}>
            <Ionicons name="swap-horizontal" size={20} color={colors.accent} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 13.5, color: colors.ink, lineHeight: 19 }}>
              {`Moved here from ${ticket.transferred_from_service || 'another line'} (was ${ticket.transferred_from_number}). You keep your place by the time you arrived.`}
            </Text>
          </View>
        ) : null}

        {/* An honoured appointment (migration 042). Says why their place is
            ahead of people who were here first, so the client is not surprised
            and can say so if anyone asks. */}
        {active && ticket.appointment_at ? (
          <View style={{ backgroundColor: colors.surface, borderRadius: 18, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 11, marginBottom: 14, ...shadow.card }}>
            <Ionicons name="calendar-outline" size={20} color={colors.accent} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 13.5, color: colors.ink, lineHeight: 19 }}>
              {/* An instant on the wire, so read it in the phone's own clock. */}
              {`Appointment at ${new Date(ticket.appointment_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. You'll be called ahead of walk-ins.`}
            </Text>
          </View>
        ) : null}

        {/* The pass, on the boarding-pass model: the journey on a dark panel,
            a perforation, and the scannable half below it. */}
        <TicketPass
          branchName={ticket.branch_name || 'Your branch'}
          serviceName={court ? court.room : ticket.service_name || 'Your service'}
          ticketNumber={ticket.ticket_number}
          nowLabel={words.nowLabel}
          etaLabel={words.etaLabel}
          locationLabel={words.locationLabel}
          serviceLabel={words.serviceLabel}
          joinedAt={ticket.joined_at}
          endedAt={ticket.completed_at || ticket.called_at}
          remainingMinutes={Number(ticket.estimated_wait_minutes || 0)}
          place={spot ?? null}
          ahead={ahead}
          inLine={ticket.total_waiting ?? ahead + 1}
          status={ticket.status}
        >
          {/* The stub — the half you hand over, below the tear line. */}
          <View style={{ paddingHorizontal: 12, paddingBottom: 10, alignItems: 'center' }}>
            <Text style={{ fontFamily: font.bold, fontSize: 10, color: colors.muted, letterSpacing: 1 }}>TICKET CODE</Text>
            <Text style={{ fontFamily: font.extra, fontSize: 22, color: colors.ink, letterSpacing: 7, marginTop: 6, marginLeft: 7 }}>
              {ticket.verification_code || '—'}
            </Text>
            <View style={{ marginTop: 14 }}>
              {active && ticket.verification_code ? <Code39Barcode value={ticket.verification_code} color={colors.ink} /> : null}
            </View>
            <Text style={{ fontFamily: font.medium, fontSize: 12, color: colors.muted, marginTop: 12, textAlign: 'center', lineHeight: 17 }}>
              {active
                ? `Show this code at ${words.desk} when your number is called.`
                : 'This is the code that was on the ticket. It is kept for your records.'}
            </Text>

            {/* Wallet.
                The point is offline: at the counter the phone may have no
                signal, and a pass in Wallet scans from the lock screen without
                the app. Signing one needs an Apple Pass Type ID certificate and
                a Google Wallet issuer account — neither exists yet, and both
                arrive with the store enrolment. So the control is present and
                honest rather than absent or, worse, a button that fails
                silently at the counter.

                The name follows the phone. An Android user has no Apple
                Wallet, and offering them one is the kind of detail that tells
                somebody the app was built for a different device than the one
                in their hand. */}
            {/* Off in version one — see WALLET_PASS_ENABLED in lib/features.ts.
                Renders nothing at all when the flag is off: no disabled
                button, and no gap where one used to be.

                The `active` half stays regardless. Offering to add a finished
                visit to a wallet is offering to keep a boarding pass for a
                flight that landed. */}
            {WALLET_PASS_ENABLED && active && (
              <>
                <View style={{
                  flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 18,
                  minHeight: 52, borderRadius: 16, paddingHorizontal: 18,
                  backgroundColor: colors.surfaceAlt, alignSelf: 'stretch', justifyContent: 'center',
                }}>
                  <Ionicons name="wallet-outline" size={19} color={colors.muted} />
                  <Text style={{ fontFamily: font.extra, fontSize: 13.5, color: colors.muted }}>
                    Add to {WALLET_NAME}
                  </Text>
                </View>
                <Text style={{ fontFamily: font.medium, fontSize: 11.5, color: colors.muted, marginTop: 8, textAlign: 'center' }}>
                  {WALLET_NOTE}
                </Text>
              </>
            )}
          </View>
        </TicketPass>

        {/* The rows the reference puts under the pass. Each one goes somewhere
            that exists; none is a placeholder. */}
        <View style={{ backgroundColor: 'rgba(255,255,255,.07)', borderRadius: 20, marginTop: 16, overflow: 'hidden' }}>
          {([
            /* No alerts row here. The Notify button below does this job and
               shows its own state in green — two controls for one setting is
               how a screen ends up disagreeing with itself. */
            { icon: 'navigate-outline' as const, label: 'Directions',
              sub: ticket.branch_name || 'Open in Maps',
              onPress: () => openDirections() },
            { icon: 'time-outline' as const, label: 'Visit history',
              sub: 'Every line you have joined',
              onPress: () => navigation.navigate('History') },
          ]).map((row, i) => (
            <TouchableOpacity
              key={row.label}
              onPress={row.onPress}
              accessibilityRole="button"
              accessibilityLabel={`${row.label}. ${row.sub}`}
              style={{
                flexDirection: 'row', alignItems: 'center', gap: 13, padding: 16,
                borderTopWidth: i === 0 ? 0 : 1, borderTopColor: 'rgba(255,255,255,.08)',
              }}
            >
              <Ionicons name={row.icon} size={19} color={colors.accentOnDark} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontFamily: font.extra, fontSize: 14.5, color: '#fff' }}>{row.label}</Text>
                <Text numberOfLines={1} style={{ fontFamily: font.medium, fontSize: 12, color: 'rgba(255,255,255,.5)', marginTop: 2 }}>
                  {row.sub}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color="rgba(255,255,255,.35)" />
            </TouchableOpacity>
          ))}
        </View>

        {/* terminal note */}
        {inService && (
          <View style={{ backgroundColor: 'rgba(255,255,255,.08)', borderRadius: 19, marginTop: 16, padding: 16, flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <Icon name="check" size={22} color={colors.light} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 13.5, color: 'rgba(255,255,255,.8)', lineHeight: 19 }}>You are now being served.</Text>
          </View>
        )}
        {court?.outcome ? <CourtOutcome court={court} /> : null}
        {terminal && !court?.outcome && (
          <View style={{ backgroundColor: 'rgba(255,255,255,.08)', borderRadius: 19, marginTop: 16, padding: 16, flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <Icon name={ticket.status === 'served' ? 'check' : 'bell'} size={22} color={terminal.tone} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 13.5, color: 'rgba(255,255,255,.8)', lineHeight: 19 }}>{terminal.note}</Text>
          </View>
        )}

        {!!error && <Text style={{ fontFamily: font.bold, color: colors.busy, marginTop: 12, textAlign: 'center' }}>{error}</Text>}

        {/* actions */}
        <View style={{ marginTop: 22, gap: 10 }}>
          {inService && !court ? (
            <TouchableOpacity
              onPress={() => { haptics.warning(); setConfirmIncomplete(true); }}
              disabled={closing}
              activeOpacity={0.9}
              accessibilityRole="button"
              accessibilityHint={words.incompleteHint}
              style={{ minHeight: 58, borderRadius: 18, borderWidth: 1.5, borderColor: 'rgba(255,255,255,.22)', alignItems: 'center', justifyContent: 'center' }}
            >
              {closing ? <ActivityIndicator color="#fff" /> : (
                <Text style={{ fontFamily: font.extra, fontSize: 15, color: '#fff' }}>Mark as incomplete</Text>
              )}
            </TouchableOpacity>
          ) : queued ? (
            /* Stacked and full width, not two halves.
               Side by side, "Notify me" and "Leave queue" each had about half a
               phone's width for a two-word label and an icon, so both sat
               cramped and neither looked like the primary. Stacked, the one you
               almost always want is the wide one on top, and leaving — which is
               irreversible — is a deliberate second reach rather than a thumb's
               width away from the thing beside it. */
            <>
              {/* Switched on, the button SETTLES into deep green and the bell
                  fills — the confirmation pattern from the mobile-stuff
                  prototype. It used to go bright green, the same green the app
                  uses for "this line is moving", so a toggle that had merely
                  been set shouted as loudly as a live figure, and white text on
                  it was thin. Deep green with a filled bell reads as done. */}
              <TouchableOpacity
                disabled={alerts === 'enabling' || alerts === 'on'}
                onPress={enableAlerts}
                activeOpacity={0.9}
                accessibilityRole="button"
                accessibilityLabel={alerts === 'on' ? 'Alerts are on' : 'Notify me when I am called'}
                accessibilityState={{ disabled: alerts === 'enabling' || alerts === 'on', selected: alerts === 'on' }}
                style={{
                  minHeight: 58, borderRadius: 18,
                  backgroundColor: alerts === 'on' ? colors.successDeep : colors.accent,
                  alignItems: 'center', justifyContent: 'center',
                }}
              >
                {alerts === 'enabling' ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Ionicons
                      name={alerts === 'on' ? 'notifications' : 'notifications-outline'}
                      size={18}
                      color="#fff"
                    />
                    <Text style={{ fontFamily: font.extra, fontSize: 15, color: '#fff' }}>
                      {alerts === 'on' ? 'Alerts on' : 'Notify me'}
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
              {/* Tap opens the sheet, hold leaves outright.
                  The same gesture on the same button, so the sheet teaches it:
                  you open it once, meet "Hold to leave" inside, and afterwards
                  you can do it from here without the round trip. Anyone who has
                  not learned it yet still gets the sheet and its warning, which
                  is why the shortcut costs nothing to offer. */}
              <View>
                <HoldButton
                  variant="solid"
                  tone="danger"
                  label="Leave queue"
                  doneLabel="Left the line"
                  hint="Tap to see what you give up, or hold to leave now"
                  busy={leaving}
                  disabled={leaving}
                  /* A solid red button with white letters, the same shape and
                     height as Notify above it. As an outline it read as a
                     disabled control rather than the one destructive action on
                     the screen — and the hold filled it with red on red, where
                     solid gives the translucent white film the fill is meant to
                     be. */
                  style={{ minHeight: 58, paddingHorizontal: 16 }}
                  onPress={() => { haptics.warning(); setConfirmLeave(true); }}
                  onComplete={leaveQueue}
                />
              </View>
            </>
          ) : terminal && ticket.status !== 'served' ? (
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <TouchableOpacity onPress={rejoin} style={{ flex: 1, minHeight: 56, borderRadius: 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ fontFamily: font.extra, fontSize: 15, color: colors.accentInk }}>Rejoin queue</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => navigation.navigate('Main')} style={{ flex: 1, minHeight: 56, borderRadius: 18, borderWidth: 1.5, borderColor: 'rgba(255,255,255,.22)', alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ fontFamily: font.extra, fontSize: 15, color: '#fff' }}>Home</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <TouchableOpacity onPress={() => navigation.navigate('Main')} style={{ flex: 1, minHeight: 56, borderRadius: 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontFamily: font.extra, fontSize: 15, color: colors.accentInk }}>Return home</Text>
            </TouchableOpacity>
          )}
        </View>
        {queued && alerts === 'on' && <Text style={{ ...type.caption, color: colors.light, textAlign: 'center', marginTop: 12 }}>We&apos;ll ping you when you&apos;re called or the wait changes.</Text>}
        {queued && alerts === 'denied' && <Text style={{ ...type.caption, color: 'rgba(255,255,255,.55)', textAlign: 'center', marginTop: 12 }}>Enable notifications in Settings to get called-up alerts.</Text>}
      </ScreenScroll>
      </TicketPrinter>

      <ConfirmSheet
        visible={confirmLeave}
        title="Leave this queue?"
        message={`You'll give up place ${ticket.waiting_position ?? ticket.position} for ${ticket.service_name || 'this service'}, and it goes to the next person straight away. If you change your mind you can rejoin, but you'll start again at the back of the line.`}
        confirmLabel="Hold to leave"
        cancelLabel="Stay in line"
        icon="exit-outline"
        busy={leaving}
        /* Held, not tapped. Giving up a place is the one thing in this app that
           cannot be undone — rejoining puts you at the back — so it should take
           a gesture nobody performs by accident. */
        hold
        holdDoneLabel="Left the line"
        onConfirm={leaveQueue}
        onCancel={() => setConfirmLeave(false)}
      />

      <ConfirmSheet
        visible={confirmIncomplete}
        title="Mark this visit incomplete?"
        message={words.incompleteBody}
        confirmLabel="Mark incomplete"
        cancelLabel="Keep the visit open"
        icon="alert-circle-outline"
        busy={closing}
        onConfirm={markIncomplete}
        onCancel={() => setConfirmIncomplete(false)}
      />

      <LeaveReasonSheet
        visible={!!askWhy}
        onSkip={() => { setAskWhy(null); navigation.navigate('Main'); }}
        onPick={async (reason) => {
          /* A failure here is swallowed on purpose. They have already left the
             queue — that part succeeded and is what matters. Blocking the way
             out with "could not record your reason" would punish the person for
             answering a question we asked. */
          try { await api.put(`/tickets/${askWhy}/leave-reason`, { reason }); } catch { /* noop */ }
          setAskWhy(null);
          navigation.navigate('Main');
        }}
      />
    </View>
  );
}
