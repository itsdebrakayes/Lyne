/**
 * CourtDateScreen — "My court date is coming up".
 *
 * A court sets the date; the person cannot move it, so there is no "later",
 * no booking and no best time to suggest. What they can be told is where to
 * go and what the day will be like: the courtroom, how many matters are on
 * the list, and how long matters in that courtroom have waited lately. The
 * number on their summons, their surname and the day find the matter
 * (POST /sessions/court-date), and they follow it on their account: Home
 * shows it, a reminder comes the evening before and that morning, and on the
 * day check-in is one tap.
 *
 * Wrong number, wrong surname, wrong day and an unpublished list all get the
 * same answer, so the screen cannot be used to learn who is in court.
 */
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Text, TouchableOpacity, View } from 'react-native';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import api from '../../lib/apiClient';
import { colors, font, shadow, sp } from '../../lib/theme';
import { useTopPad } from '../../lib/insets';
import { haptics } from '../../lib/haptics';
import { scheduleCourtDateReminders } from '../../lib/notifications';
import Icon from '../../components/Icon';
import { Press } from '../../components/Press';
import { useGoHome } from '../../components/DoneBar';
import { Field, Problem, c, clockLabel, sessionDayLabel } from './SessionScreen';
import { RootStackParamList } from '../../navigation/AppNavigator';
import ScreenScroll from '../../components/ScreenScroll';

type Params = RouteProp<RootStackParamList, 'CourtDate'>;

type Followed = {
  registration_id: string;
  appointment_time?: string | null;
  listed: number;
  typical_wait_minutes: number | null;
  session: { id: string; name: string; session_date: string; starts_at?: string | null; location_name?: string | null; hearing_mode?: string | null };
};

function todayISO() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function chipLabel(iso: string, today: string) {
  if (iso === today) return 'Today';
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

function waitLabel(min: number) {
  if (min < 60) return `about ${min} min`;
  const h = Math.floor(min / 60);
  const r = Math.round((min % 60) / 5) * 5;
  return r ? `about ${h} h ${r} min` : `about ${h} h`;
}

/** "Court No. 9, 2nd Floor, East Wing" under "Court No. 9" reads as an echo; keep what it adds. */
function placeNote(courtroom: string, location?: string | null) {
  if (!location) return null;
  const prefix = `${courtroom}, `;
  return location.startsWith(prefix) ? location.slice(prefix.length) : location === courtroom ? null : location;
}

function Row({ icon, label, value, note }: { icon: React.ComponentProps<typeof Ionicons>['name']; label: string; value: string; note?: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
      <View style={{ width: 34, height: 34, borderRadius: 11, backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={17} color={colors.accent} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: font.bold, fontSize: 11, letterSpacing: 0.5, color: colors.faint }}>{label.toUpperCase()}</Text>
        <Text style={{ fontFamily: font.extra, fontSize: 15.5, color: colors.ink, letterSpacing: -0.3, marginTop: 1 }}>{value}</Text>
        {note ? <Text style={{ fontFamily: font.medium, fontSize: 12.5, lineHeight: 17, color: colors.muted, marginTop: 2 }}>{note}</Text> : null}
      </View>
    </View>
  );
}

function Step({ n, text }: { n: number; text: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
      <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: colors.dark, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontFamily: font.extra, fontSize: 12, color: '#fff' }}>{n}</Text>
      </View>
      <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 13.5, lineHeight: 20, color: colors.sub }}>{text}</Text>
    </View>
  );
}

export default function CourtDateScreen() {
  const navigation = useNavigation<any>();
  const goHome = useGoHome();
  const { params } = useRoute<Params>();
  const topPad = useTopPad(12);
  const queryClient = useQueryClient();
  const today = todayISO();
  const [date, setDate] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [surname, setSurname] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [followed, setFollowed] = useState<Followed | null>(null);
  const [reminders, setReminders] = useState({ allowed: false, scheduled: 0 });

  /* The days a list is published for. A court publishes the week ahead, so
     these are the only days a matter can be found on. */
  const daysQuery = useQuery({
    queryKey: ['public-sessions', params?.businessId],
    queryFn: () => api.get<Array<{ session_date: string }>>(`/sessions/public?business_id=${params?.businessId}`, false),
    enabled: Boolean(params?.businessId),
    staleTime: 2 * 60_000,
  });
  const days = useMemo(
    () => [...new Set((daysQuery.data || []).map((s) => String(s.session_date).slice(0, 10)))].filter((d) => d >= today).sort(),
    [daysQuery.data, today],
  );
  const chosen = date && days.includes(date) ? date : null;
  const ready = Boolean(chosen) && reference.trim().length >= 4 && surname.trim().length >= 2;

  const find = async () => {
    if (!ready || busy || !chosen) return;
    setBusy(true); setError('');
    try {
      const res = await api.post<Followed>('/sessions/court-date', {
        reference: reference.trim(), surname: surname.trim(), date: chosen, business_id: params?.businessId,
      });
      haptics.success();
      queryClient.invalidateQueries({ queryKey: ['my-sessions'] });
      setFollowed(res);
      scheduleCourtDateReminders({
        registrationId: res.registration_id,
        sessionId: res.session.id,
        date: res.session.session_date,
        courtroom: res.session.name,
        court: res.session.location_name,
        startsAt: res.session.starts_at ? clockLabel(res.session.starts_at) : undefined,
      }).then(setReminders).catch(() => setReminders({ allowed: false, scheduled: 0 }));
    } catch (caught) {
      haptics.error();
      setError(caught instanceof Error ? caught.message : 'Could not find your court date. Ask the registry.');
    } finally {
      setBusy(false);
    }
  };

  const s = followed?.session;
  const isToday = s?.session_date?.slice(0, 10) === today;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenScroll over="nothing" contentContainerStyle={{ paddingHorizontal: sp.screen, paddingTop: topPad }}
        keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: sp.l }}>
          <TouchableOpacity onPress={() => navigation.goBack()} accessibilityRole="button" accessibilityLabel="Back"
            style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow.card }}>
            <Icon name="back" size={19} color={colors.ink} />
          </TouchableOpacity>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: font.extra, fontSize: 22, color: colors.ink, letterSpacing: -0.5 }}>Your court date</Text>
            {params?.businessName ? (
              <Text numberOfLines={1} style={{ fontFamily: font.semibold, fontSize: 12.5, color: colors.muted, marginTop: 2 }}>{params.businessName}</Text>
            ) : null}
          </View>
        </View>

        {!followed ? (
          <View style={[c.card, { gap: 14 }]}>
            <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
              <View style={{ width: 42, height: 42, borderRadius: 14, backgroundColor: colors.infoSoft, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="calendar-outline" size={20} color={colors.accent} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: font.extra, fontSize: 16, color: colors.ink, letterSpacing: -0.3 }}>The court has set your date</Text>
                <Text style={{ fontFamily: font.medium, fontSize: 13, lineHeight: 19, color: colors.muted, marginTop: 3 }}>
                  Tell us your case and the day. We show you which courtroom, how long matters there usually wait, and we keep you posted on the day.
                </Text>
              </View>
            </View>

            <View>
              <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: colors.sub, marginBottom: 8 }}>Day of your sitting</Text>
              {daysQuery.isLoading ? <ActivityIndicator color={colors.accent} style={{ alignSelf: 'flex-start' }} /> : days.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {days.map((d) => {
                    const on = d === chosen;
                    return (
                      <TouchableOpacity key={d} onPress={() => { setDate(d); setError(''); }} activeOpacity={0.85}
                        accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={sessionDayLabel(d)}
                        style={{ paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1.5,
                          borderColor: on ? colors.accent : colors.border, backgroundColor: on ? colors.accent : colors.surface }}>
                        <Text style={{ fontFamily: font.bold, fontSize: 13.5, color: on ? '#fff' : colors.ink }}>{chipLabel(d, today)}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : (
                <Text style={{ fontFamily: font.medium, fontSize: 13, lineHeight: 19, color: colors.muted }}>
                  No lists are published yet. A court publishes its list the week before; come back then, or ask the registry.
                </Text>
              )}
            </View>

            <Field label="Case or ticket number" value={reference} onChange={(v) => { setReference(v.slice(0, 40)); setError(''); }}
              placeholder="e.g. SU2026CV01234" autoCapitalize="characters" />
            <Field label="Your surname" value={surname} onChange={(v) => { setSurname(v.slice(0, 60)); setError(''); }}
              placeholder="As it appears on your summons" autoCapitalize="words" />
            {error ? <Problem text={error} /> : null}
            <Press role="button" haptic label="Find my hearing" disabled={!ready || busy} onPress={find}
              style={[c.button, { backgroundColor: ready ? colors.dark : colors.fieldBg }]}>
              {busy ? <ActivityIndicator color="#fff" /> : (
                <Text style={[c.buttonText, { color: ready ? '#fff' : colors.faint }]}>Find my hearing</Text>
              )}
            </Press>
          </View>
        ) : s ? (
          <>
            <View style={[c.card, { gap: 16 }]}>
              <View>
                <Text style={{ fontFamily: font.bold, fontSize: 11, letterSpacing: 0.6, color: colors.accent }}>
                  {isToday ? 'TODAY' : 'YOUR HEARING'}
                </Text>
                <Text style={{ fontFamily: font.extra, fontSize: 24, color: colors.ink, letterSpacing: -0.8, marginTop: 3 }}>
                  {sessionDayLabel(s.session_date)}
                </Text>
              </View>
              <Row icon="business-outline" label="Where" value={s.name}
                note={[placeNote(s.name, s.location_name), s.hearing_mode === 'video' ? 'By video' : null].filter(Boolean).join(' · ') || undefined} />
              {followed.appointment_time || s.starts_at ? (
                <Row icon="time-outline" label={followed.appointment_time ? 'Your time' : 'Court opens'}
                  value={followed.appointment_time ? clockLabel(followed.appointment_time) : clockLabel(s.starts_at)}
                  note={followed.appointment_time
                    ? 'Be in the building a little before, and check in when you arrive.'
                    : 'There is no set time for your matter. Come any time from then and check in when you arrive: you join the line in the order you came.'} />
              ) : null}
              <Row icon="list-outline" label="On the list" value={`${followed.listed} ${followed.listed === 1 ? 'matter' : 'matters'}`}
                note="Matters are called as the people in them check in and the court is ready." />
              <Row icon="hourglass-outline" label="Typical wait"
                value={followed.typical_wait_minutes != null ? waitLabel(followed.typical_wait_minutes) : 'Not enough past sittings yet'}
                note={followed.typical_wait_minutes != null
                  ? `From check-in to being called, in ${s.name} over the last eight weeks.`
                  : 'We show this once this courtroom has a few weeks of sittings on Lyne.'} />
            </View>

            <View style={[c.card, { gap: 12, marginTop: 14 }]}>
              <Text style={{ fontFamily: font.extra, fontSize: 16, color: colors.ink, letterSpacing: -0.3 }}>We'll keep you posted</Text>
              <Step n={1} text={!reminders.allowed
                ? 'Your court date is on your Home screen. Turn on notifications in Settings to get a reminder too.'
                : reminders.scheduled > 0
                  ? (isToday ? 'A reminder is set for this morning.' : 'We remind you the evening before, and again that morning.')
                  : 'Your court date is on your Home screen, and your notifications are on.'} />
              <Step n={2} text="When you reach the courthouse, open Lyne and check in with one tap." />
              <Step n={3} text="We tell you when your matter is close, and when the clerk calls you in." />
            </View>

            <Press role="button" haptic label={isToday ? 'Check in now' : 'Done'}
              onPress={() => (isToday ? navigation.replace('Session', { sessionId: s.id }) : goHome())}
              style={[c.button, { marginTop: 18 }]}>
              <Text style={c.buttonText}>{isToday ? "I'm at the courthouse" : 'Done'}</Text>
            </Press>
          </>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', marginTop: 18, paddingHorizontal: 4 }}>
          <Icon name="lock" size={15} color={colors.muted} />
          <Text style={{ flex: 1, fontFamily: font.medium, fontSize: 12, lineHeight: 18, color: colors.muted }}>
            Only you see your court date. In court your number is called, never your name.
          </Text>
        </View>
      </ScreenScroll>
    </KeyboardAvoidingView>
  );
}
