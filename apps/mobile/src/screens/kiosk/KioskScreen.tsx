/**
 * KioskScreen — the self-service lobby terminal, operated by the CUSTOMER.
 *
 * This is the screen an iPad runs, mounted in a branch lobby, signed in once as
 * that branch's kiosk account and locked to this app with Guided Access. The
 * public touches it themselves; no staff member stands over it.
 *
 * It replaces the clerk console that used to live at this route. That console
 * was a different product for a different actor — a staff member adding a
 * walk-in on somebody's behalf — and it is preserved as ClerkConsoleScreen for
 * the roaming-staff case, which needs a phone rather than a terminal.
 *
 * Ported from the admin-desktop terminal (src/kiosk/KioskApp.tsx), which was
 * the design but never a working feature: its services, its branch and its
 * waiting counts were hardcoded, and issuing a ticket built a number in local
 * state without calling the API. Somebody who "took a ticket" on it joined no
 * queue at all. Everything here is live:
 *
 *   services  GET  /services?branch_id=…   name, wait, waiting count, prefix
 *   branch    the signed-in kiosk actor    org and branch name
 *   ticket    POST /tickets/walk-in        a real place in a real line
 *
 * Terminal rules that differ from the rest of the app:
 *  • Every target is finger-sized. Nobody is being precise on a wall-mounted
 *    iPad, and there is no hover state to discover anything with.
 *  • Nothing is destructive and nothing persists. Start Over is always one tap
 *    away, and the ticket screen resets itself so the next person in the lobby
 *    never inherits the last person's half-finished session.
 *  • It reads at standing distance — roughly an arm and a half away — so the
 *    type scale is far larger than a phone's.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Animated, Easing, Image, KeyboardAvoidingView, Platform,
  ScrollView, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import api from '../../lib/apiClient';
import { colors, font, shadow } from '../../lib/theme';
import { useNavBarLift, useTopPad } from '../../lib/insets';
import { haptics } from '../../lib/haptics';
import { ServiceSummary, walkInServices } from '../../lib/mobileData';
import { placeWords } from '../../lib/placeWords';
import { useKioskScale, type KioskScale } from '../../lib/stage';
import { ErrorCard, SkeletonRows } from '../../components/Feedback';
import { useAuth, KioskActor } from '../../hooks/useAuth';
import {
  TriageQuestions, UrgentNotice, triageComplete, triagePayload, type TriageAnswers, type TriageQuestion,
} from '../../components/TriageQuestions';
import { useInterval, useNow } from '../../lib/timing';

interface WalkInTicket {
  id: string;
  ticket_number: string;
  position: number;
  estimated_wait_minutes: number | string | null;
  guest_name: string | null;
  triage_flag?: 'none' | 'possibly_urgent';
}

/** Where a court user goes, from the check-in reply (utils/courtTicket.js). */
interface CourtInfo {
  reference: string;
  room: string;
  /** Several courtrooms call from one line: the room is given at the call. */
  shared_line?: boolean;
  where: string;
  presiding: string | null;
  hearing_mode: 'in_person' | 'remote' | 'hybrid';
  matters_ahead: number;
}

type Step = 'welcome' | 'choose' | 'service' | 'confirm' | 'triage' | 'details' | 'ticket' | 'booking' | 'case';
type Notify = 'sms' | 'screen';
/* Whether this branch can text: the provider is on and the manager switched it on.
   The kiosk must not offer or promise a text otherwise, because the person would
   wait for a message that never comes. */
const SmsReady = createContext(false);

const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'service', label: 'Service' },
  { key: 'confirm', label: 'Wait Time' },
  { key: 'triage', label: 'Questions' },
  { key: 'details', label: 'Your Name' },
];

/** MM/DD/YYYY as typed at a US front desk → YYYY-MM-DD, or null if not a date. */
function usDateToIso(input: string): string | null {
  const m = input.trim().match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (!m) return null;
  const [, mm, dd, yyyy] = m;
  const d = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  if (d.getMonth() !== Number(mm) - 1 || d.getDate() !== Number(dd) || d > new Date() || Number(yyyy) < 1900) return null;
  return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
}

/** How long the finished ticket stays up before the terminal resets itself. */
const RESET_SECONDS = 25;
/** Above this, the line is called out as longer than usual rather than shown flat. */
const BUSY_MINUTES = 40;

const num = (v: number | string | null | undefined, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** The wait to show for a service: counter-aware if the branch gave us one. */
const waitFor = (s: ServiceSummary) =>
  Math.round(num(s.estimated_wait_minutes ?? s.avg_wait_minutes));

/** 45 → "45 min", 61 → "1 h 1 min": read from across a lobby, hours beat "61". */
const waitText = (m: number) =>
  m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;

/** Somebody who walks away mid-way leaves their name or case number on the
    screen for the next person. After this long untouched the kiosk asks, and
    after IDLE_RESET it starts over. */
/** The label above every field the person fills in, on every step. */
const fieldLabel = (kx: KioskScale) =>
  ({ fontFamily: font.extra, fontSize: kx.wide ? kx.s(18) : 13, color: colors.sub, marginBottom: 10 }) as const;

/** "Not sure which? The information desk can help." in each sector's words. */
const notSureAsk = (help: string) => `Not sure which? ${help.charAt(0).toUpperCase()}${help.slice(1)} can help.`;

const IDLE_ASK = 60;
const IDLE_RESET = 80;

/* Ink on the navy welcome screen, which is navy in light and dark mode alike. */
const ON_NAVY = {
  ink: '#ffffff',
  sub: 'rgba(255,255,255,0.74)',
  faint: 'rgba(255,255,255,0.5)',
  fill: 'rgba(255,255,255,0.08)',
  edge: 'rgba(255,255,255,0.16)',
};

/** The touch target on the welcome screen: a hand tapping, with two rings
    spreading from it, so the screen reads "touch me" from across the room. */
function TouchPulse({ size }: { size: number }) {
  const a = useRef(new Animated.Value(0)).current;
  const b = useRef(new Animated.Value(0)).current;
  const [still, setStill] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setStill).catch(() => {});
  }, []);
  useEffect(() => {
    if (still) return undefined;
    const ring = (v: Animated.Value, delay: number) => Animated.sequence([
      Animated.delay(delay),
      Animated.loop(Animated.timing(v, { toValue: 1, duration: 2400, easing: Easing.out(Easing.quad), useNativeDriver: true })),
    ]);
    const run = Animated.parallel([ring(a, 0), ring(b, 1200)]);
    run.start();
    return () => run.stop();
  }, [a, b, still]);

  const spread = (v: Animated.Value) => ({
    position: 'absolute' as const, width: size, height: size, borderRadius: size / 2,
    borderWidth: 2, borderColor: ON_NAVY.sub,
    opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.7, 0] }),
    transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.75] }) }],
  });

  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {!still && <Animated.View style={spread(a)} />}
      {!still && <Animated.View style={spread(b)} />}
      <View style={{
        width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center',
        backgroundColor: ON_NAVY.fill, borderWidth: 1.5, borderColor: ON_NAVY.edge,
      }}>
        <MaterialCommunityIcons name="gesture-tap" size={Math.round(size * 0.5)} color={ON_NAVY.ink} />
      </View>
    </View>
  );
}

/* ─────────────────────────── chrome ─────────────────────────── */

function Chrome({ step, org, branch, onHome, withTriage = false, kx }: {
  step: Step; org: string; branch: string; onHome: () => void;
  /** Hospitals ask triage questions, which adds a step to the tracker. */
  withTriage?: boolean;
  kx: KioskScale;
}) {
  const steps = withTriage ? STEPS : STEPS.filter((s) => s.key !== 'triage');
  const now = useNow(1000);
  const idx = steps.findIndex(s => s.key === step);
  const big = kx.wide;

  return (
    <View style={{
      flexDirection: 'row', alignItems: 'center', gap: 16,
      paddingHorizontal: big ? kx.s(32) : 18, paddingVertical: big ? kx.s(16) : 12,
      borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0, flexShrink: 1 }}>
        <View style={{
          width: big ? kx.s(48) : 38, height: big ? kx.s(48) : 38, borderRadius: big ? kx.s(15) : 12,
          backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center',
        }}>
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(21) : 17, color: colors.accentInk }}>
            {org.slice(0, 1).toUpperCase()}
          </Text>
        </View>
        <View style={{ minWidth: 0, flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: big ? kx.s(17) : 14, color: colors.ink }}>{org}</Text>
          <Text numberOfLines={1} style={{ fontFamily: font.semibold, fontSize: big ? kx.s(14) : 12, color: colors.muted, marginTop: 1 }}>{branch}</Text>
        </View>
      </View>

      {/* Progress. Present only inside the steps that form the journey — the
          choice, a check-in by number and the finished ticket are not stops on it. */}
      <View style={{ flex: 1, alignItems: 'center' }}>
        {idx >= 0 && (
          <>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {steps.map((s, i) => (
                <View key={s.key} style={{
                  width: big ? kx.s(46) : 28, height: 6, borderRadius: 3,
                  backgroundColor: i <= idx ? colors.accent : colors.border,
                }} />
              ))}
            </View>
            <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(14) : 12, color: colors.muted, marginTop: 7 }}>
              Step {idx + 1} Of {steps.length} · <Text style={{ color: colors.ink }}>{steps[idx].label}</Text>
            </Text>
          </>
        )}
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(16) : 13.5, color: colors.muted, fontVariant: ['tabular-nums'] }}>
          {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </Text>
        <TouchableOpacity
          onPress={onHome}
          accessibilityRole="button"
          accessibilityLabel="Start over"
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: big ? kx.s(54) : 44,
            paddingHorizontal: big ? kx.s(20) : 14, borderRadius: 999, borderWidth: 1.5, borderColor: colors.border,
          }}
        >
          <Ionicons name="refresh" size={big ? kx.s(19) : 16} color={colors.ink} />
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(16) : 13, color: colors.ink }}>Start Over</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** Title block + scrolling body + a footer that always holds Back and Next. */
function Frame({ eyebrow, title, sub, children, onBack, primary, footNote, kx, center = false }: {
  eyebrow: string; title: string; sub?: string; children: React.ReactNode;
  onBack?: () => void;
  primary?: { label: string; onPress: () => void; disabled?: boolean; busy?: boolean };
  footNote?: string; kx: KioskScale;
  /** A screen of a few large choices sits in the middle of a tall kiosk
      rather than leaving its lower half empty. Forms stay at the top, above
      the keyboard. */
  center?: boolean;
}) {
  const lift = useNavBarLift();
  const pad = kx.wide ? kx.s(48) : 22;
  /* Upright, the main action spans the width at the bottom, where a hand
     standing at the kiosk lands, with Back beside it. */
  const stacked = kx.wide && kx.portrait;
  const btnH = kx.wide ? kx.s(stacked ? 78 : 64) : 60;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: pad, paddingTop: kx.wide ? kx.s(40) : 22, paddingBottom: kx.wide ? kx.s(20) : 14 }}>
        <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(15) : 12, color: colors.accent, letterSpacing: 1.8 }}>
          {eyebrow.toUpperCase()}
        </Text>
        <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(48) : 28, color: colors.ink, letterSpacing: -1, marginTop: 10, lineHeight: kx.wide ? kx.s(54) : 33 }}>
          {title}
        </Text>
        {!!sub && (
          <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(19) : 14.5, color: colors.muted, marginTop: 10, lineHeight: kx.wide ? kx.s(28) : 21 }}>
            {sub}
          </Text>
        )}
      </View>

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: pad, paddingBottom: 24,
          ...(center && stacked ? { flexGrow: 1, justifyContent: 'center' as const } : null),
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>

      <View style={{
        paddingHorizontal: pad, paddingTop: kx.wide ? kx.s(18) : 14, paddingBottom: (kx.wide ? kx.s(26) : 22) + lift,
        borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface, gap: 12,
      }}>
        {/* The footNote is the only thing that explains a disabled primary, so
            it cannot be the faintest text on the screen. `sub` at 14px clears
            4.5:1; `muted` at 13px was 3.69:1. */}
        {stacked && !!footNote && (
          <Text style={{ fontFamily: font.semibold, fontSize: kx.s(16), color: colors.sub, textAlign: 'center' }}>
            {footNote}
          </Text>
        )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        {onBack ? (
          <TouchableOpacity
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: btnH,
              paddingHorizontal: kx.wide ? kx.s(30) : 24, borderRadius: kx.wide ? kx.s(22) : 18, borderWidth: 1.5, borderColor: colors.border,
            }}
          >
            <Ionicons name="arrow-back" size={kx.wide ? kx.s(22) : 20} color={colors.ink} />
            <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(19) : 16, color: colors.ink }}>Back</Text>
          </TouchableOpacity>
        ) : <View />}

        {!stacked && (
          <View style={{ flex: 1, alignItems: 'center' }}>
            {!!footNote && (
              <Text style={{ fontFamily: font.semibold, fontSize: 14, color: colors.sub, textAlign: 'center' }}>
                {footNote}
              </Text>
            )}
          </View>
        )}

        {primary ? (
          <TouchableOpacity
            onPress={primary.onPress}
            disabled={primary.disabled || primary.busy}
            accessibilityRole="button"
            accessibilityLabel={primary.label}
            accessibilityState={{ disabled: !!(primary.disabled || primary.busy) }}
            /* A DISABLED BUTTON STILL HAS TO LOOK LIKE A BUTTON. This was
               surfaceAlt (#f2f4f8) with no border, on a surface (#ffffff)
               footer — 1.10:1, which is not a visible edge. The control did not
               read as "not yet"; it read as absent. Somebody reached step three,
               typed their name, saw nothing to press and walked away. That is
               the whole of the "people cannot join at the kiosk" report.

               So: a real border at 3:1 against the footer, and `sub` for the
               label at 4.6:1 instead of `muted` at 3.35:1. The button is now
               plainly present and plainly waiting. */
            style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: btnH,
              paddingHorizontal: kx.wide ? kx.s(34) : 30, borderRadius: kx.wide ? kx.s(22) : 18,
              flex: stacked ? 1 : undefined,
              backgroundColor: primary.disabled ? colors.surfaceAlt : colors.accent,
              borderWidth: primary.disabled ? 1.5 : 0,
              /* muted, not faint: faint is 2.16:1 on the white footer and still
                 does not make an edge. muted is 3.69:1 and clears the 3:1 a
                 non-text boundary needs. */
              borderColor: colors.muted,
              opacity: primary.busy ? 0.7 : 1,
            }}
          >
            {primary.busy
              ? <ActivityIndicator color={primary.disabled ? colors.sub : colors.accentInk} />
              : (
                <>
                  <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(21) : 16, color: primary.disabled ? colors.sub : colors.accentInk }}>
                    {primary.label}
                  </Text>
                  <Ionicons name="arrow-forward" size={kx.wide ? kx.s(24) : 20} color={primary.disabled ? colors.sub : colors.accentInk} />
                </>
              )}
          </TouchableOpacity>
        ) : stacked ? null : <View />}
      </View>
      </View>
    </View>
  );
}

/* ─────────────────────────── screens ─────────────────────────── */

/* The first question at the door. Somebody who booked already has a place and a
   time; sending them through "pick a service" as a walk-in loses both. So the
   booking is the first card, as large as joining a line, not a small link under
   the start button. */
function Choose({ onBooking, onJoin, onBack, kx, help, court = false }: {
  onBooking: () => void; onJoin: () => void; onBack: () => void; kx: KioskScale; help: string;
  /** A court: people come with a case or ticket number, not a booking code. */
  court?: boolean;
}) {
  const SMS_READY = useContext(SmsReady);
  const upright = kx.wide && kx.portrait;
  const card = (opts: {
    icon: keyof typeof Ionicons.glyphMap; title: string; body: string; onPress: () => void; primary?: boolean; label: string;
  }) => upright ? (
    <TouchableOpacity
      key={opts.title}
      activeOpacity={0.88}
      onPress={opts.onPress}
      accessibilityRole="button"
      accessibilityLabel={opts.label}
      style={{
        flexDirection: 'row', alignItems: 'center', gap: kx.s(28),
        borderRadius: kx.s(32), paddingVertical: kx.s(40), paddingHorizontal: kx.s(36),
        backgroundColor: opts.primary ? colors.accent : colors.surface,
        borderWidth: opts.primary ? 0 : 1.5, borderColor: colors.border,
        ...(opts.primary ? shadow.hero : shadow.card),
      }}
    >
      <View style={{
        width: kx.s(104), height: kx.s(104), borderRadius: kx.s(30),
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: opts.primary ? 'rgba(255,255,255,.14)' : colors.surfaceAlt,
      }}>
        <Ionicons name={opts.icon} size={kx.s(52)} color={opts.primary ? colors.accentInk : colors.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontFamily: font.extra, fontSize: kx.s(34), letterSpacing: -0.8, lineHeight: kx.s(40),
          color: opts.primary ? colors.accentInk : colors.ink }}>
          {opts.title}
        </Text>
        <Text style={{ fontFamily: font.semibold, fontSize: kx.s(18), lineHeight: kx.s(27), marginTop: kx.s(10),
          color: opts.primary ? 'rgba(255,255,255,.82)' : colors.muted }}>
          {opts.body}
        </Text>
      </View>
      <View style={{
        width: kx.s(64), height: kx.s(64), borderRadius: kx.s(32), alignItems: 'center', justifyContent: 'center',
        backgroundColor: opts.primary ? colors.accentInk : colors.accent,
      }}>
        <Ionicons name="arrow-forward" size={kx.s(30)} color={opts.primary ? colors.accent : colors.accentInk} />
      </View>
    </TouchableOpacity>
  ) : (
    <TouchableOpacity
      key={opts.title}
      activeOpacity={0.88}
      onPress={opts.onPress}
      accessibilityRole="button"
      accessibilityLabel={opts.label}
      style={{
        flex: kx.wide ? 1 : undefined, borderRadius: 28, padding: kx.wide ? kx.s(38) : 24,
        backgroundColor: opts.primary ? colors.accent : colors.surface,
        borderWidth: opts.primary ? 0 : 1.5, borderColor: colors.border,
        minHeight: kx.wide ? kx.s(300) : 180, justifyContent: 'space-between', ...shadow.hero,
      }}
    >
      <View style={{
        width: kx.wide ? kx.s(72) : 52, height: kx.wide ? kx.s(72) : 52, borderRadius: 20,
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: opts.primary ? 'rgba(255,255,255,.16)' : colors.surfaceAlt,
      }}>
        <Ionicons name={opts.icon} size={kx.wide ? kx.s(36) : 26} color={opts.primary ? colors.accentInk : colors.accent} />
      </View>
      <View style={{ marginTop: 22 }}>
        <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(34) : 24, letterSpacing: -0.8,
          color: opts.primary ? colors.accentInk : colors.ink }}>
          {opts.title}
        </Text>
        <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(18) : 14.5, lineHeight: kx.wide ? kx.s(26) : 21, marginTop: 10,
          color: opts.primary ? 'rgba(255,255,255,.82)' : colors.muted }}>
          {opts.body}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 18 }}>
          <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(19) : 15, color: opts.primary ? colors.accentInk : colors.accent }}>
            {opts.primary ? 'Check In' : court ? 'Take A Number' : 'Choose A Service'}
          </Text>
          <Ionicons name="arrow-forward" size={kx.wide ? kx.s(20) : 16} color={opts.primary ? colors.accentInk : colors.accent} />
        </View>
      </View>
    </TouchableOpacity>
  );

  return (
    <Frame
      kx={kx}
      eyebrow="Welcome"
      title="What Brings You In Today?"
      sub="Touch one. You can go back at any time."
      onBack={onBack}
      center
      footNote={court ? notSureAsk(help) : undefined}
    >
      <View style={{ flexDirection: kx.wide && !upright ? 'row' : 'column', gap: kx.wide ? kx.s(24) : 16, marginTop: 8 }}>
        {court ? card({
          icon: 'document-text-outline', primary: true,
          title: 'I Have A Case Or Ticket Number',
          body: 'Type the number on your summons, notice or traffic ticket. We tell you which courtroom to go to, and the court calls you when it is ready.',
          onPress: onBooking,
          label: 'I have a case or ticket number. Check in for my hearing.',
        }) : card({
          icon: 'calendar-outline', primary: true,
          title: 'I Have An Appointment Or Booking',
          body: 'Type the code from your booking message or the Lyne app. You go into the line at your booked time.',
          onPress: onBooking,
          label: 'I have an appointment or booking. Check in with my code.',
        })}
        {card({
          icon: 'people-outline',
          title: court ? 'Something Else' : 'Join A Line',
          body: court
            ? 'Filing, paying, or a question for the registry. Take a number and wait to be called.'
            : `No booking? Pick what you came for and take a place.${SMS_READY ? ' We can text you when you are called.' : ''}`,
          onPress: onJoin,
          label: court ? 'Something else. Take a number for the registry.' : 'Join a line without a booking.',
        })}
      </View>
    </Frame>
  );
}

/* The attract screen, as a freestanding kiosk shows one: the whole screen is
   the button, one instruction, and a target that moves, so it is plainly a
   thing to touch from across the lobby. Underneath, the lines as they are now,
   which is the first question anybody walking in has. */
function Welcome({ org, branch, onStart, kx, services, court }: {
  org: string; branch: string; onStart: () => void; kx: KioskScale;
  services: ServiceSummary[]; court: boolean;
}) {
  const topPad = useTopPad(0);
  const lift = useNavBarLift();
  const now = useNow(1000);
  const big = kx.wide;
  const lines = services.slice(0, 3);
  const ring = big ? kx.s(210) : 150;

  return (
    <TouchableOpacity
      activeOpacity={0.97}
      onPress={onStart}
      accessibilityRole="button"
      accessibilityLabel={`${org}, ${branch}. Check in here. Touch anywhere to begin.`}
      style={{ flex: 1 }}
    >
      <StatusBar style="light" />
      <LinearGradient
        colors={[colors.dark, colors.accentDeep]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{ flex: 1, paddingTop: topPad, paddingBottom: lift + (big ? kx.s(30) : 20) }}
      >
        <View style={{
          flexDirection: 'row', alignItems: 'center', gap: 14,
          paddingHorizontal: big ? kx.s(40) : 22, paddingTop: big ? kx.s(26) : 16,
        }}>
          <View style={{
            width: big ? kx.s(54) : 40, height: big ? kx.s(54) : 40, borderRadius: big ? kx.s(17) : 13,
            alignItems: 'center', justifyContent: 'center',
            backgroundColor: ON_NAVY.fill, borderWidth: 1, borderColor: ON_NAVY.edge,
          }}>
            <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(23) : 17, color: ON_NAVY.ink }}>
              {org.slice(0, 1).toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: big ? kx.s(20) : 15, color: ON_NAVY.ink }}>{org}</Text>
            <Text numberOfLines={1} style={{ fontFamily: font.semibold, fontSize: big ? kx.s(16) : 12.5, color: ON_NAVY.sub, marginTop: 2 }}>{branch}</Text>
          </View>
          <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(20) : 15, color: ON_NAVY.sub, fontVariant: ['tabular-nums'] }}>
            {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
          </Text>
        </View>

        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 }}>
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(17) : 12.5, color: colors.accentOnDark, letterSpacing: 3 }}>
            WELCOME
          </Text>
          <Text style={{
            fontFamily: font.extra, fontSize: big ? kx.s(92) : 46, color: ON_NAVY.ink,
            letterSpacing: -2, textAlign: 'center', marginTop: big ? kx.s(14) : 10, lineHeight: big ? kx.s(100) : 52,
          }}>
            Check In Here
          </Text>
          <Text style={{
            fontFamily: font.semibold, fontSize: big ? kx.s(23) : 16, color: ON_NAVY.sub,
            textAlign: 'center', marginTop: big ? kx.s(16) : 10, lineHeight: big ? kx.s(32) : 23,
          }}>
            {court ? 'For a hearing, a traffic ticket or the registry.' : 'For an appointment, or to join a line.'}
          </Text>

          <View style={{ marginTop: big ? kx.s(84) : 52 }}>
            <TouchPulse size={ring} />
          </View>

          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(30) : 20, color: ON_NAVY.ink, marginTop: big ? kx.s(76) : 46 }}>
            Touch The Screen To Begin
          </Text>
        </View>

        {lines.length > 0 && (
          <View style={{ paddingHorizontal: big ? kx.s(40) : 22 }}>
            <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(14) : 11.5, color: ON_NAVY.faint, letterSpacing: 2, marginBottom: big ? kx.s(12) : 8 }}>
              {lines.length === 1 ? 'THE LINE RIGHT NOW' : 'LINES RIGHT NOW'}
            </Text>
            <View style={{ flexDirection: big ? 'row' : 'column', gap: big ? kx.s(14) : 10 }}>
              {lines.map((s) => {
                const waiting = num(s.waiting_count);
                return (
                  <View key={s.id} style={{
                    flex: big ? 1 : undefined, borderRadius: big ? kx.s(24) : 18,
                    paddingVertical: big ? kx.s(20) : 14, paddingHorizontal: big ? kx.s(24) : 16,
                    backgroundColor: ON_NAVY.fill, borderWidth: 1, borderColor: ON_NAVY.edge,
                    flexDirection: lines.length === 1 ? 'row' : 'column',
                    alignItems: lines.length === 1 ? 'center' : 'flex-start',
                    justifyContent: 'space-between', gap: 6,
                  }}>
                    <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: big ? kx.s(22) : 16, color: ON_NAVY.ink, flexShrink: 1 }}>
                      {s.name}
                    </Text>
                    {waiting === 0 ? (
                      <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(18) : 14, color: ON_NAVY.sub }}>
                        No One Waiting
                      </Text>
                    ) : (
                      <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(18) : 14, color: ON_NAVY.sub }}>
                        <Text style={{ fontFamily: font.extra, color: ON_NAVY.ink }}>{waiting}</Text> Waiting · About{' '}
                        <Text style={{ fontFamily: font.extra, color: ON_NAVY.ink }}>{waitText(waitFor(s))}</Text>
                      </Text>
                    )}
                  </View>
                );
              })}
            </View>
          </View>
        )}

        {/* Powered by Lyne. The kiosk belongs to the agency and stands in its
            building, so our mark is small and last. The real logo file, the
            white lockup on the navy ground; one label for the row, so a screen
            reader says "Powered by Lyne" once. */}
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel="Powered by Lyne"
          style={{
            flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: big ? kx.s(12) : 8,
            marginTop: big ? kx.s(30) : 20,
          }}
        >
          <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(15) : 12, color: ON_NAVY.faint, letterSpacing: 0.4 }}>
            Powered by
          </Text>
          <Image
            source={require('../../../assets/lyne-logo-light.png')}
            resizeMode="contain"
            style={{ height: big ? kx.s(26) : 18, width: big ? kx.s(68) : 47, opacity: 0.7 }}
          />
        </View>
      </LinearGradient>
    </TouchableOpacity>
  );
}

function ChooseService({ services, onPick, onBack, kx, help, total = 3, court = false }: {
  services: ServiceSummary[]; onPick: (id: string) => void; onBack: () => void; kx: KioskScale; help: string;
  total?: number; court?: boolean;
}) {
  const enquiries = court ? undefined : services.find(s => /enquir|inquir/i.test(s.name));
  const notSure = services.length < 2
    ? undefined
    : enquiries
      ? `Not sure? Choose ${enquiries.name} and someone will point you the right way.`
      : notSureAsk(help);
  return (
    <Frame
      kx={kx}
      eyebrow={`Step 1 of ${total}`}
      title="What Are You Here For?"
      sub="Choose the service you need. The wait shown is live."
      onBack={onBack}
      footNote={notSure}
      center={services.length <= 4}
    >
      {kx.wide && kx.portrait ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: kx.s(18) }}>
          {services.map(s => {
            const wait = waitFor(s);
            const busy = wait >= BUSY_MINUTES;
            const waiting = num(s.waiting_count);
            return (
              <TouchableOpacity
                key={s.id}
                onPress={() => { haptics.select(); onPick(s.id); }}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={waiting ? `${s.name}. ${waiting} waiting, about ${waitText(wait)}.` : `${s.name}. No one waiting.`}
                style={{
                  width: services.length === 1 ? '100%' : '48.6%', minHeight: kx.s(250),
                  backgroundColor: colors.surface, borderRadius: kx.s(28), borderWidth: 1.5, borderColor: colors.border,
                  padding: kx.s(28), justifyContent: 'space-between', ...shadow.card,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View style={{
                    minWidth: kx.s(76), height: kx.s(76), paddingHorizontal: kx.s(12), borderRadius: kx.s(22),
                    backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center',
                  }}>
                    <Text style={{ fontFamily: font.extra, fontSize: kx.s(20), color: colors.accent, letterSpacing: 0.6 }}>
                      {(s.ticket_prefix || s.name.slice(0, 3)).toUpperCase()}
                    </Text>
                  </View>
                  <Ionicons name="arrow-forward-circle" size={kx.s(44)} color={colors.accent} />
                </View>
                <View style={{ marginTop: kx.s(20) }}>
                  <Text numberOfLines={2} style={{ fontFamily: font.extra, fontSize: kx.s(28), color: colors.ink, letterSpacing: -0.6, lineHeight: kx.s(33) }}>
                    {s.name}
                  </Text>
                  {!!s.description && (
                    <Text numberOfLines={2} style={{ fontFamily: font.semibold, fontSize: kx.s(16), color: colors.muted, marginTop: kx.s(6), lineHeight: kx.s(22) }}>
                      {s.description}
                    </Text>
                  )}
                </View>
                <View style={{
                  flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
                  marginTop: kx.s(20), paddingTop: kx.s(16), borderTopWidth: 1, borderTopColor: colors.borderSoft,
                }}>
                  <Text style={{ fontFamily: font.extra, fontSize: kx.s(30), color: busy ? colors.busy : colors.ink, letterSpacing: -0.6 }}>
                    {waiting ? waitText(wait) : 'No Wait'}
                  </Text>
                  <Text style={{ fontFamily: font.bold, fontSize: kx.s(16), color: colors.muted }}>
                    {waiting ? `${waiting} Waiting` : 'No One Waiting'}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : (
      <View style={{ gap: 12 }}>
        {services.map(s => {
          const wait = waitFor(s);
          const busy = wait >= BUSY_MINUTES;
          const waiting = num(s.waiting_count);
          return (
            <TouchableOpacity
              key={s.id}
              onPress={() => { haptics.select(); onPick(s.id); }}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={`${s.name}. ${waiting} waiting, about ${wait} minutes.`}
              style={{
                flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 92,
                backgroundColor: colors.surface, borderRadius: 20, borderWidth: 1,
                borderColor: colors.border, paddingHorizontal: 18, paddingVertical: 16,
                ...shadow.card,
              }}
            >
              <View style={{
                width: 62, height: 62, borderRadius: 17, backgroundColor: colors.surfaceAlt,
                alignItems: 'center', justifyContent: 'center',
              }}>
                <Text style={{ fontFamily: font.extra, fontSize: 15, color: colors.accent, letterSpacing: 0.4 }}>
                  {(s.ticket_prefix || s.name.slice(0, 3)).toUpperCase()}
                </Text>
              </View>

              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(21) : 17, color: colors.ink, letterSpacing: -0.3 }}>
                  {s.name}
                </Text>
                {!!s.description && (
                  <Text numberOfLines={2} style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(15) : 13, color: colors.muted, marginTop: 3, lineHeight: 19 }}>
                    {s.description}
                  </Text>
                )}
              </View>

              <View style={{ alignItems: 'flex-end', minWidth: 84 }}>
                <Text style={{
                  fontFamily: font.extra, fontSize: kx.wide ? kx.s(30) : 24,
                  color: busy ? colors.busy : colors.ink, letterSpacing: -0.6,
                }}>
                  {wait}<Text style={{ fontSize: kx.wide ? kx.s(16) : 13, color: colors.muted }}> min</Text>
                </Text>
                <Text style={{ fontFamily: font.semibold, fontSize: 12.5, color: colors.muted, marginTop: 2 }}>
                  {waiting} waiting
                </Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
      )}
    </Frame>
  );
}

function Confirm({ svc, onBack, onNext, kx, total = 3, sector }: {
  svc: ServiceSummary; onBack: () => void; onNext: () => void; kx: KioskScale; total?: number;
  sector?: string | null;
}) {
  const words = placeWords(sector);
  const SMS_READY = useContext(SmsReady);
  const wait = waitFor(svc);
  const waiting = num(svc.waiting_count);
  const open = num(svc.active_counters);
  const seenBy = new Date(Date.now() + wait * 60000);

  const Row = ({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: React.ReactNode }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 13 }}>
      <Ionicons name={icon} size={kx.wide ? kx.s(26) : 22} color={colors.accent} />
      <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: kx.wide ? kx.s(20) : 14.5, color: colors.ink, lineHeight: kx.wide ? kx.s(28) : 24 }}>
        {children}
      </Text>
    </View>
  );

  return (
    <Frame
      kx={kx}
      eyebrow={`Step 2 of ${total}`}
      title={svc.name}
      sub="Here's what the line looks like right now."
      onBack={onBack}
      primary={{ label: 'Join This Line', onPress: onNext }}
      center
    >
      <View style={{ flexDirection: kx.wide && !kx.portrait ? 'row' : 'column', gap: kx.wide ? kx.s(20) : 18, alignItems: 'stretch' }}>
        <View style={{
          backgroundColor: colors.dark, borderRadius: kx.wide ? kx.s(30) : 24, padding: kx.wide ? kx.s(40) : 24,
          alignItems: 'center', justifyContent: 'center', minWidth: kx.wide && !kx.portrait ? kx.s(260) : undefined,
          ...shadow.hero,
        }}>
          <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(84) : 58, color: '#fff', letterSpacing: -2.4 }}>
            {!waiting
              ? 'No Wait'
              : wait < 60
                ? <>{wait}<Text style={{ fontSize: kx.wide ? kx.s(28) : 20, color: 'rgba(255,255,255,.6)' }}> min</Text></>
                : waitText(wait)}
          </Text>
          <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: 'rgba(255,255,255,.6)', letterSpacing: 1.4, marginTop: 8 }}>
            {waiting ? 'ESTIMATED WAIT' : 'YOU ARE NEXT'}
          </Text>
        </View>

        <View style={{
          flex: kx.wide && !kx.portrait ? 1 : undefined, gap: kx.wide ? kx.s(20) : 16, backgroundColor: colors.surface, borderRadius: kx.wide ? kx.s(30) : 24,
          borderWidth: 1, borderColor: colors.border, padding: kx.wide ? kx.s(32) : 20, justifyContent: 'center',
        }}>
          <Row icon="people-outline">
            {waiting
              ? <><Text style={{ fontFamily: font.extra }}>{waiting} {waiting === 1 ? 'person' : 'people'}</Text> ahead of you</>
              : <><Text style={{ fontFamily: font.extra }}>Nobody</Text> ahead of you</>}
          </Row>
          {!!waiting && (
            <Row icon="time-outline">
              Seen at about <Text style={{ fontFamily: font.extra }}>{seenBy.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>
            </Row>
          )}
          {open > 0 && (
            <Row icon="checkmark-circle-outline">
              {words.desksOpenCount(open)} for this line
            </Row>
          )}
          {wait >= BUSY_MINUTES && (
            <View style={{ backgroundColor: colors.surfaceAlt, borderRadius: 16, padding: 16 }}>
              <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(15.5) : 13.5, color: colors.ink, lineHeight: 21 }}>
                {SMS_READY
                  ? "This line is longer than usual today. You're welcome to join — we'll text you when you're called, so you don't have to stand and wait."
                  : "This line is longer than usual today. You're welcome to join, and you'll see your number on the screen when it's your turn."}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Frame>
  );
}

function Details({
  name, setName, phone, setPhone, notify, setNotify, onBack, onDone, busy, error, kx,
  healthcare, dob, setDob, reason, setReason, eyebrow,
}: {
  name: string; setName: (v: string) => void;
  phone: string; setPhone: (v: string) => void;
  notify: Notify; setNotify: (v: Notify) => void;
  onBack: () => void; onDone: () => void; busy: boolean; error: string; kx: KioskScale;
  /* Hospital front desk: date of birth tells two patients of the same name
     apart; the reason for the visit is what the triage nurse reads first. */
  healthcare: boolean; dob: string; setDob: (v: string) => void; reason: string; setReason: (v: string) => void;
  eyebrow: string;
}) {
  const SMS_READY = useContext(SmsReady);
  const dobOk = !healthcare || !dob.trim() || usDateToIso(dob) !== null;
  const ready = name.trim().length > 1 && dobOk
    && (notify === 'screen' || (notify === 'sms' && phone.replace(/\D/g, '').length >= 7));

  const field = {
    minHeight: 68, borderRadius: 18, borderWidth: 1, borderColor: colors.border,
    backgroundColor: colors.surface, paddingHorizontal: 18, justifyContent: 'center' as const,
  };

  return (
    <Frame
      kx={kx}
      eyebrow={eyebrow}
      title="Who Should We Call?"
      sub="Your name is called out and shown on the screen when it's your turn."
      onBack={onBack}
      primary={{ label: 'Get My Ticket', onPress: onDone, disabled: !ready, busy }}
      footNote={ready ? undefined : SMS_READY ? 'Enter your name, then choose how you want to be told' : 'Enter your name to get your ticket'}
    >
      <View style={{ gap: 16 }}>
        <View>
          <Text style={fieldLabel(kx)}>
            Your Name
          </Text>
          {/* The web terminal drew its own keyboard because a lobby PC has no
              keyboard at all. An iPad raises the system one, which is bigger,
              handles every language the device does, and is the keyboard the
              person already knows. */}
          <TextInput
            value={name}
            onChangeText={t => setName(t.slice(0, 40))}
            placeholder="Touch to type"
            placeholderTextColor={colors.muted}
            autoCapitalize="words"
            autoCorrect={false}
            returnKeyType="done"
            accessibilityLabel="Your name"
            style={[field, { fontFamily: font.extra, fontSize: kx.wide ? kx.s(24) : 19, color: colors.ink }]}
          />
        </View>

        {healthcare && (
          <View style={{ flexDirection: kx.wide ? 'row' : 'column', gap: 12 }}>
            <View style={{ flex: kx.wide ? 0.45 : undefined }}>
              <Text style={fieldLabel(kx)}>
                Date Of Birth
              </Text>
              <TextInput
                value={dob}
                onChangeText={t => setDob(t.replace(/[^0-9/]/g, '').slice(0, 10))}
                placeholder="MM/DD/YYYY"
                placeholderTextColor={colors.muted}
                keyboardType="numbers-and-punctuation"
                accessibilityLabel="Date of birth, month day year"
                style={[field, { fontFamily: font.extra, fontSize: kx.wide ? kx.s(22) : 18, color: colors.ink },
                  !dobOk && { borderColor: colors.danger }]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={fieldLabel(kx)}>
                Reason For Your Visit
              </Text>
              <TextInput
                value={reason}
                onChangeText={t => setReason(t.slice(0, 160))}
                placeholder="For example: cough and fever for 3 days"
                placeholderTextColor={colors.muted}
                accessibilityLabel="Reason for your visit"
                style={[field, { fontFamily: font.semibold, fontSize: kx.wide ? kx.s(19) : 16, color: colors.ink }]}
              />
            </View>
          </View>
        )}

        {SMS_READY && (
        <View>
          <Text style={fieldLabel(kx)}>
            How Should We Tell You?
          </Text>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            {([
              { key: 'sms' as const, icon: 'chatbubble-outline' as const, title: 'Text Me', sub: 'One text when you are called' },
              { key: 'screen' as const, icon: 'tv-outline' as const, title: 'Watch The Screen', sub: 'Stay in the lobby' },
            ]).map(opt => {
              const on = notify === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  onPress={() => setNotify(opt.key)}
                  activeOpacity={0.85}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${opt.title}. ${opt.sub}`}
                  style={{
                    flex: 1, minHeight: 110, borderRadius: 20, borderWidth: on ? 2 : 1,
                    borderColor: on ? colors.accent : colors.border,
                    backgroundColor: on ? colors.surfaceAlt : colors.surface,
                    padding: 18, gap: 6, justifyContent: 'center',
                  }}
                >
                  <Ionicons name={opt.icon} size={26} color={on ? colors.accent : colors.muted} />
                  <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(19) : 16, color: colors.ink }}>{opt.title}</Text>
                  <Text style={{ fontFamily: font.semibold, fontSize: 13, color: colors.muted }}>{opt.sub}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
        )}

        {notify === 'sms' && (
          <View>
            <Text style={fieldLabel(kx)}>
              Mobile Number
            </Text>
            <TextInput
              value={phone}
              onChangeText={t => setPhone(t.slice(0, 14))}
              placeholder={healthcare ? '(555) 000-0000' : '876-000-0000'}
              placeholderTextColor={colors.muted}
              keyboardType="phone-pad"
              accessibilityLabel="Mobile number"
              style={[field, { fontFamily: font.extra, fontSize: kx.wide ? kx.s(24) : 19, color: colors.ink }]}
            />
          </View>
        )}

        {!!error && (
          <Text style={{ fontFamily: font.bold, fontSize: 14, color: colors.danger }}>{error}</Text>
        )}
      </View>
    </Frame>
  );
}

/* Checking in with a code from a booking or an appointment. One field, typed
   however the person reads it; the server finds which of today's sessions at
   this branch the code belongs to. */
function Booking({ code, setCode, busy, error, onBack, onDone, kx }: {
  code: string; setCode: (v: string) => void; busy: boolean; error: string;
  onBack: () => void; onDone: () => void; kx: KioskScale;
}) {
  return (
    <Frame
      kx={kx}
      eyebrow="Booked Already"
      title="Type Your Check-In Code"
      sub="It is on your booking message or in the Lyne app, for example PBK-1030. Spaces and dashes do not matter."
      onBack={onBack}
      primary={{ label: 'Check In', onPress: onDone, disabled: code.trim().length < 4, busy }}
    >
      <TextInput
        value={code}
        /* Not upper-cased here. Rewriting the value on every keystroke fights
           the iOS keyboard and drops or repeats letters ("PBKK173" for
           PBK-1730). The keyboard is already in capitals, the text is shown in
           capitals below, and the server ignores case. */
        onChangeText={(t) => setCode(t.slice(0, 12))}
        placeholder="Touch to type"
        placeholderTextColor={colors.muted}
        autoCapitalize="characters"
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={onDone}
        accessibilityLabel="Your check-in code"
        style={{
          minHeight: 84, borderRadius: 18, borderWidth: 1, borderColor: colors.border,
          backgroundColor: colors.surface, paddingHorizontal: 22,
          fontFamily: font.extra, fontSize: kx.wide ? kx.s(34) : 26, color: colors.ink, letterSpacing: 4,
          textTransform: 'uppercase',
        }}
      />
      {!!error && (
        <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(16) : 14, color: colors.danger, marginTop: 14, lineHeight: 21 }}>
          {error}
        </Text>
      )}
    </Frame>
  );
}

/* Checking in for a hearing. The person is already on the court's list, so the
   number on their summons or ticket finds them; the surname is the second
   check, as on the public portal. */
function CaseNumber({ reference, setReference, surname, setSurname, busy, error, onBack, onDone, kx }: {
  reference: string; setReference: (v: string) => void;
  surname: string; setSurname: (v: string) => void;
  busy: boolean; error: string; onBack: () => void; onDone: () => void; kx: KioskScale;
}) {
  const field = {
    minHeight: 84, borderRadius: 18, borderWidth: 1, borderColor: colors.border,
    backgroundColor: colors.surface, paddingHorizontal: 22,
    fontFamily: font.extra, fontSize: kx.wide ? kx.s(30) : 24, color: colors.ink,
  } as const;
  return (
    <Frame
      kx={kx}
      eyebrow="Here For A Hearing"
      title="Type Your Case Or Ticket Number"
      sub="It is on your summons, your notice of hearing or your traffic ticket. Spaces and dashes do not matter."
      onBack={onBack}
      primary={{ label: 'Check In', onPress: onDone, disabled: reference.trim().length < 4 || surname.trim().length < 2, busy }}
    >
      <Text style={fieldLabel(kx)}>Case Or Ticket Number</Text>
      <TextInput
        value={reference}
        onChangeText={(t) => setReference(t.slice(0, 40))}
        placeholder="For example SU2026CV01234"
        placeholderTextColor={colors.muted}
        autoCapitalize="characters"
        autoCorrect={false}
        returnKeyType="next"
        accessibilityLabel="Your case or ticket number"
        style={{ ...field, letterSpacing: 2, textTransform: 'uppercase' }}
      />
      <Text style={[fieldLabel(kx), { marginTop: 18 }]}>Your Surname</Text>
      <TextInput
        value={surname}
        onChangeText={(t) => setSurname(t.slice(0, 60))}
        placeholder="As it appears on the list"
        placeholderTextColor={colors.muted}
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={onDone}
        accessibilityLabel="Your surname"
        style={field}
      />
      {!!error && (
        <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(16) : 14, color: colors.danger, marginTop: 14, lineHeight: 21 }}>
          {error}
        </Text>
      )}
    </Frame>
  );
}

function Ticket({ ticket, serviceName, notify, onDone, kx, help, court }: {
  ticket: WalkInTicket; serviceName: string; notify: Notify | null;
  onDone: () => void; kx: KioskScale; help: string;
  /** Set for a hearing in its own courtroom: the courtroom replaces the wait
      estimate. A shared line keeps the line's ticket and wait. */
  court?: CourtInfo | null;
}) {
  const shared = Boolean(court?.shared_line);
  const room = shared ? null : court;
  const [left, setLeft] = useState(RESET_SECONDS);
  useInterval(() => setLeft(s => Math.max(0, s - 1)), left > 0 ? 1000 : null);
  /* Reset from an effect watching the counter, not from inside the tick — a
     setState-during-interval that calls a parent updater mid-render is how a
     terminal ends up resetting twice and losing the next person's first tap. */
  useEffect(() => { if (left === 0) onDone(); }, [left, onDone]);

  const wait = Math.round(num(ticket.estimated_wait_minutes));
  const big = kx.wide;
  const upright = big && kx.portrait;
  const radiusT = big ? kx.s(34) : 26;
  const notch = big ? kx.s(34) : 24;

  const facts: Array<[string, string]> = [
    [court ? (court.matters_ahead === 1 ? 'Matter Ahead' : 'Matters Ahead') : 'Place In Line',
      String(court ? court.matters_ahead : ticket.position)],
    room ? ['Your Number Today', ticket.ticket_number] : ['Estimated Wait', wait ? waitText(wait) : 'No Wait'],
    room ? ['Matter', room.reference] : ['Line', serviceName],
  ];

  /* The ticket itself, drawn as the stub a ticket printer hands out: the
     number on navy, a torn edge, then the three facts the person needs. */
  const stub = (
    <View style={{ borderRadius: radiusT, ...shadow.hero, flex: big && !upright ? 1 : undefined }}>
      <View style={{ borderRadius: radiusT, overflow: 'hidden', backgroundColor: colors.surface }}>
        <View style={{ backgroundColor: colors.dark, alignItems: 'center', paddingTop: big ? kx.s(40) : 28, paddingBottom: big ? kx.s(34) : 24, paddingHorizontal: big ? kx.s(36) : 22 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Ionicons name="checkmark-circle" size={big ? kx.s(30) : 24} color={colors.accentOnDark} />
            <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(23) : 16, color: '#fff' }}>
              {court ? "You're Checked In" : "You're In The Line"}
            </Text>
          </View>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{
            fontFamily: font.extra, fontSize: big ? kx.s(upright ? 150 : 96) : 64, color: '#fff',
            letterSpacing: -3, marginTop: big ? kx.s(14) : 12, alignSelf: 'stretch', textAlign: 'center',
          }}>
            {room ? room.room : ticket.ticket_number}
          </Text>
          {room ? (
            <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(22) : 16, color: 'rgba(255,255,255,.72)', marginTop: 4, textAlign: 'center' }}>
              {room.where.replace(`${room.room}, `, '')}
            </Text>
          ) : !court && !!ticket.guest_name ? (
            <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(24) : 17, color: 'rgba(255,255,255,.72)', marginTop: 4 }}>
              {ticket.guest_name}
            </Text>
          ) : null}
        </View>

        <View style={{ height: notch, justifyContent: 'center' }}>
          <View style={{ position: 'absolute', left: -notch / 2, width: notch, height: notch, borderRadius: notch / 2, backgroundColor: colors.bg }} />
          <View style={{ position: 'absolute', right: -notch / 2, width: notch, height: notch, borderRadius: notch / 2, backgroundColor: colors.bg }} />
          <View style={{ flexDirection: 'row', gap: 7, marginHorizontal: notch }}>
            {Array.from({ length: 28 }, (_, i) => (
              <View key={i} style={{ flex: 1, height: 2, borderRadius: 1, backgroundColor: colors.border }} />
            ))}
          </View>
        </View>

        <View style={{ flexDirection: 'row', paddingHorizontal: big ? kx.s(26) : 14, paddingBottom: big ? kx.s(30) : 20, paddingTop: big ? kx.s(8) : 4 }}>
          {facts.map(([label, value], i) => (
            <View key={label} style={{
              flex: 1, alignItems: 'center', paddingHorizontal: 6,
              borderLeftWidth: i ? 1 : 0, borderLeftColor: colors.borderSoft,
            }}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: font.extra, fontSize: big ? kx.s(30) : 20, color: colors.ink, letterSpacing: -0.5 }}>
                {value}
              </Text>
              <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(14.5) : 11.5, color: colors.muted, marginTop: 4, textAlign: 'center' }}>
                {label}
              </Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );

  return (
    <ScrollView contentContainerStyle={{ padding: big ? kx.s(48) : 22, flexGrow: 1, justifyContent: 'center' }}>
      <View style={{
        flexDirection: big && !upright ? 'row' : 'column', gap: big ? kx.s(32) : 22, alignItems: 'stretch',
        width: '100%', maxWidth: upright ? kx.s(760) : undefined, alignSelf: 'center',
      }}>
        {stub}

        <View style={{ flex: big && !upright ? 1 : undefined, justifyContent: 'center', gap: big ? kx.s(18) : 16 }}>
          {ticket.triage_flag === 'possibly_urgent' && <UrgentNotice large={big} atHospital />}
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(38) : 24, color: colors.ink, letterSpacing: -0.8, textAlign: upright ? 'center' : 'left' }}>
            {room ? `Go To ${room.room} Now` : 'Keep This Number'}
          </Text>
          <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(19) : 14.5, color: colors.muted, lineHeight: big ? kx.s(28) : 24, textAlign: upright ? 'center' : 'left' }}>
            {room
              ? `Wait outside ${room.room}. Matter ${room.reference} is called by its number when the court is ready for it, and shown on the screens.`
              : shared
              ? `Every courtroom calls from this one line, in the order people checked in. When one is ready for you, your number and the courtroom to go to show on the screens${notify === 'sms' ? ' and in a text' : ''}.`
              : notify === 'sms'
              ? "We'll text you when you're called, so you can wait nearby. The text says how to stop."
              : 'Watch the screens in the lobby — your number and name appear when it\'s your turn.'}
          </Text>

          <View style={{
            flexDirection: 'row', gap: 12, backgroundColor: colors.surfaceAlt,
            borderRadius: big ? kx.s(22) : 18, padding: big ? kx.s(20) : 18, alignItems: 'flex-start',
          }}>
            <Ionicons name="time-outline" size={big ? kx.s(22) : 20} color={colors.accent} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: big ? kx.s(16.5) : 13.5, color: colors.ink, lineHeight: big ? kx.s(24) : 20 }}>
              {room
                ? 'If you have to step away, tell the courtroom clerk. A matter that is not answered may be stood down to later in the day.'
                : shared
                ? `If you have to step away, tell ${help}. A number that is not answered when called may be moved to later in the day.`
                : `If you miss your call, tell ${help}. You won't lose your place straight away.`}
            </Text>
          </View>

          <TouchableOpacity
            onPress={onDone}
            activeOpacity={0.9}
            accessibilityRole="button"
            accessibilityLabel="Done, next person"
            style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
              minHeight: big ? kx.s(78) : 66, borderRadius: big ? kx.s(24) : 20, backgroundColor: colors.accent,
            }}
          >
            <Ionicons name="checkmark" size={big ? kx.s(24) : 20} color={colors.accentInk} />
            <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(21) : 17, color: colors.accentInk }}>Done — Next Person</Text>
          </TouchableOpacity>

          <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(15) : 13, color: colors.muted, textAlign: 'center' }}>
            Returning to the start in {left}s
          </Text>
        </View>
      </View>
    </ScrollView>
  );
}

/** Shown after IDLE_ASK seconds untouched. Any touch keeps the person's place. */
function StillThere({ left, kx, onStay, onLeave }: {
  left: number; kx: KioskScale; onStay: () => void; onLeave: () => void;
}) {
  const big = kx.wide;
  return (
    <View style={{
      position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
      backgroundColor: 'rgba(12,24,38,0.55)', alignItems: 'center', justifyContent: 'center', padding: 28,
    }}>
      <View style={{
        width: '100%', maxWidth: big ? kx.s(560) : 420, backgroundColor: colors.surface,
        borderRadius: big ? kx.s(32) : 24, padding: big ? kx.s(40) : 26, alignItems: 'center', ...shadow.hero,
      }}>
        <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(40) : 26, color: colors.ink, letterSpacing: -0.8 }}>
          Still There?
        </Text>
        <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(19) : 15, color: colors.muted, textAlign: 'center', marginTop: 10, lineHeight: big ? kx.s(28) : 22 }}>
          This screen starts over in {left} seconds, so the next person does not see your details.
        </Text>
        <TouchableOpacity
          onPress={onStay}
          accessibilityRole="button"
          accessibilityLabel="I'm still here"
          style={{
            marginTop: big ? kx.s(28) : 20, alignSelf: 'stretch', minHeight: big ? kx.s(74) : 60,
            borderRadius: big ? kx.s(22) : 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center',
          }}
        >
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(21) : 16, color: colors.accentInk }}>I'm Still Here</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onLeave}
          accessibilityRole="button"
          accessibilityLabel="Start over now"
          style={{ marginTop: 12, minHeight: big ? kx.s(56) : 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 }}
        >
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(17) : 14, color: colors.accent }}>Start Over Now</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/* ─────────────────────────── terminal ─────────────────────────── */

export default function KioskScreen() {
  const topPad = useTopPad(0);
  /* Reading distance, not device class — and continuously, not once. See
     useKioskScale: a 13-inch iPad and an iPad mini used to draw at identical
     sizes because a single 700pt breakpoint cannot tell them apart. */
  const kx = useKioskScale();

  const { kiosk } = useAuth();
  /* kiosk CAN be null for one frame — signing out clears it before this screen
     unmounts, and reading branchId off a cast-away null put a red screen in
     front of somebody standing in a branch. Hooks all still run. */
  const actor = kiosk as KioskActor | null;
  const queryClient = useQueryClient();

  const [step, setStep] = useState<Step>('welcome');
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  /* Defaults to 'screen', and that is a correctness fix rather than a
     convenience. Step three's own subtitle promises "Your name is called out
     and shown on the screen when it's your turn" — which is true no matter
     what is chosen here, so watching the screen is not one of two equal
     options, it is what happens by default and SMS is the addition. Starting at
     null made the primary button disabled on arrival, and a disabled primary on
     a self-service terminal is a dead end: there is no one to ask. Now the only
     thing a walk-in must supply is a name. */
  const [notify, setNotify] = useState<Notify>('screen');
  const [issued, setIssued] = useState<{ ticket: WalkInTicket; serviceName: string; court?: CourtInfo | null } | null>(null);
  const [error, setError] = useState('');
  const [dob, setDob] = useState('');
  const [bookingCode, setBookingCode] = useState('');
  const [reason, setReason] = useState('');
  const [answers, setAnswers] = useState<TriageAnswers>({});
  const healthcare = actor?.terms?.sector === 'healthcare';
  const courtHouse = actor?.terms?.sector === 'judiciary';
  const help = placeWords(actor?.terms?.sector).helpDesk;
  const [caseRef, setCaseRef] = useState('');
  const [surname, setSurname] = useState('');

  /* The chosen department's triage questions. Only hospitals have any; a
     department without them skips straight from the wait to the name. */
  const detailQuery = useQuery({
    queryKey: ['kiosk-service-detail', serviceId],
    queryFn: () => api.get<{ triage_questions?: TriageQuestion[] }>(`/services/${serviceId}`, false),
    enabled: Boolean(serviceId),
    staleTime: 60_000,
  });
  const questions: TriageQuestion[] = detailQuery.data?.triage_questions || [];
  const hasTriage = questions.length > 0;

  const servicesQuery = useQuery({
    queryKey: ['kiosk-services', actor?.branchId],
    queryFn: () => api.get<ServiceSummary[]>(`/services?branch_id=${actor!.branchId}`, false),
    enabled: Boolean(actor?.branchId),
    refetchInterval: 20_000,
  });
  const services = servicesQuery.data || [];
  const selected = useMemo(
    () => services.find(s => s.id === serviceId) || null,
    [services, serviceId],
  );

  const reset = useCallback(() => {
    setStep('welcome'); setServiceId(null); setName(''); setPhone('');
    setNotify('screen'); setIssued(null); setError('');
    setDob(''); setReason(''); setAnswers({}); setBookingCode('');
    setCaseRef(''); setSurname('');
  }, []);

  const checkIn = useMutation({
    mutationFn: () => api.post<{ ticket: WalkInTicket; appointment?: { time?: string; timing?: string; message?: string | null } | null }>(
      '/sessions/check-in-by-code', { code: bookingCode.trim() },
    ),
    onSuccess: (res) => {
      haptics.success();
      const appt = res.appointment;
      setIssued({
        ticket: res.ticket,
        serviceName: appt?.time && appt.timing === 'on_time' ? `Appointment at ${appt.time}` : 'Your booking',
      });
      setStep('ticket');
    },
    onError: (caught: unknown) => {
      haptics.error();
      setError(caught instanceof Error ? caught.message : 'Could not check you in. Ask a member of staff.');
    },
  });

  const caseCheckIn = useMutation({
    mutationFn: () => api.post<{ ticket: WalkInTicket; court?: CourtInfo | null }>(
      '/sessions/check-in-by-reference', { reference: caseRef.trim(), surname: surname.trim() },
    ),
    onSuccess: (res) => {
      haptics.success();
      setIssued({ ticket: res.ticket, serviceName: res.court?.room || 'Your hearing', court: res.court || null });
      setStep('ticket');
    },
    onError: (caught: unknown) => {
      haptics.error();
      setError(caught instanceof Error ? caught.message : `Could not check you in. Please see ${help}.`);
    },
  });

  const issue = useMutation({
    mutationFn: () => api.post<WalkInTicket>('/tickets/walk-in', {
      service_id: serviceId,
      guest_name: name.trim(),
      guest_phone: notify === 'sms' ? phone.trim() || undefined : undefined,
      sms_consent: notify === 'sms' || undefined,
      guest_dob: healthcare && dob.trim() ? usDateToIso(dob) || undefined : undefined,
      visit_reason: healthcare && reason.trim() ? reason.trim() : undefined,
      triage_answers: hasTriage ? triagePayload(questions, answers) : undefined,
    }),
    onSuccess: (ticket) => {
      haptics.success();
      setIssued({ ticket, serviceName: selected?.name || 'Service' });
      setStep('ticket');
      queryClient.invalidateQueries({ queryKey: ['kiosk-services', actor?.branchId] });
    },
    onError: (caught: unknown) => {
      haptics.error();
      setError(caught instanceof Error ? caught.message : 'Could not join the line. Try again.');
    },
  });

  /* Nobody at the kiosk: a half-typed name or case number must not wait on the
     screen for the next person. Touches and typing count as somebody there;
     the welcome screen and the ticket (which resets itself) are exempt. */
  const lastTouch = useRef(Date.now());
  const [idleFor, setIdleFor] = useState(0);
  const touched = useCallback(() => { lastTouch.current = Date.now(); setIdleFor(0); }, []);
  const watching = step !== 'welcome' && step !== 'ticket';
  useEffect(() => { touched(); }, [step, name, phone, dob, reason, answers, bookingCode, caseRef, surname, touched]);
  useInterval(() => {
    const idle = Math.floor((Date.now() - lastTouch.current) / 1000);
    if (idle >= IDLE_RESET) { reset(); touched(); } else setIdleFor(idle);
  }, watching ? 1000 : null);
  const idleLeft = watching && idleFor >= IDLE_ASK ? IDLE_RESET - idleFor : null;

  /* Asked again every few minutes, so turning texts on or off reaches the kiosk. */
  const smsStatus = useQuery({
    queryKey: ['sms-status', actor?.branchId],
    queryFn: () => api.get<{ branch?: boolean }>(`/sms/status?branch_id=${actor?.branchId}`),
    enabled: Boolean(actor?.branchId),
    refetchInterval: 5 * 60_000,
  });

  if (!actor) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  const org = actor.businessName || 'Welcome';
  const branch = actor.branchName || '';

  if (step === 'welcome') {
    return (
      <Welcome org={org} branch={branch} kx={kx} services={services} court={courtHouse}
        onStart={() => { haptics.select(); setStep('choose'); }} />
    );
  }

  return (
    <SmsReady.Provider value={Boolean(smsStatus.data?.branch)}>
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.bg, paddingTop: topPad }}
      onStartShouldSetResponderCapture={() => { touched(); return false; }}
    >
      <StatusBar style="dark" />
      <Chrome step={step} org={org} branch={branch} onHome={reset} withTriage={hasTriage} kx={kx} />

      {step === 'choose' && (
        <Choose kx={kx} onBack={reset} court={courtHouse} help={help}
          onBooking={() => { setError(''); setStep(courtHouse ? 'case' : 'booking'); }}
          onJoin={() => setStep('service')} />
      )}

      {step === 'service' && (
        servicesQuery.isLoading ? (
          <View style={{ padding: kx.wide ? kx.s(44) : 22 }}><SkeletonRows count={5} /></View>
        ) : servicesQuery.error ? (
          <View style={{ padding: kx.wide ? kx.s(44) : 22 }}>
            <ErrorCard
              title="Services unavailable"
              message="This terminal could not reach the branch. A staff member can still add you at the desk."
              onRetry={() => servicesQuery.refetch()}
            />
          </View>
        ) : (
          <ChooseService
            help={help}
            total={healthcare ? 4 : 3}
            services={walkInServices(services, courtHouse)}
            court={courtHouse}
            kx={kx}
            onBack={() => setStep('choose')}
            onPick={(id) => { setServiceId(id); setStep('confirm'); }}
          />
        )
      )}

      {step === 'confirm' && selected && (
        <Confirm svc={selected} kx={kx} total={hasTriage ? 4 : 3} sector={actor.terms?.sector} onBack={() => setStep('service')}
          onNext={() => setStep(hasTriage ? 'triage' : 'details')} />
      )}

      {step === 'triage' && (
        <Frame
          kx={kx}
          eyebrow="Step 3 of 4"
          title="A Few Quick Questions"
          sub="So the team knows who may need to be seen sooner. You will still join the same line."
          onBack={() => setStep('confirm')}
          primary={{ label: 'Continue', onPress: () => setStep('details'), disabled: !triageComplete(questions, answers) }}
          footNote={!triageComplete(questions, answers) ? 'Answer each question with Yes or No' : undefined}
        >
          <TriageQuestions questions={questions} answers={answers} onChange={setAnswers} large={kx.wide} />
        </Frame>
      )}

      {step === 'details' && (
        <Details
          name={name} setName={setName}
          phone={phone} setPhone={setPhone}
          notify={notify} setNotify={setNotify}
          busy={issue.isPending} error={error} kx={kx}
          healthcare={healthcare} dob={dob} setDob={setDob} reason={reason} setReason={setReason}
          eyebrow={hasTriage ? 'Step 4 of 4' : 'Step 3 of 3'}
          onBack={() => { setError(''); setStep(hasTriage ? 'triage' : 'confirm'); }}
          onDone={() => { setError(''); issue.mutate(); }}
        />
      )}

      {step === 'booking' && (
        <Booking
          code={bookingCode} setCode={setBookingCode}
          busy={checkIn.isPending} error={error} kx={kx}
          onBack={() => { setError(''); setBookingCode(''); setStep('choose'); }}
          onDone={() => { setError(''); if (bookingCode.trim().length >= 4) checkIn.mutate(); }}
        />
      )}

      {step === 'case' && (
        <CaseNumber
          reference={caseRef} setReference={setCaseRef}
          surname={surname} setSurname={setSurname}
          busy={caseCheckIn.isPending} error={error} kx={kx}
          onBack={() => { setError(''); setStep('choose'); }}
          onDone={() => { setError(''); if (caseRef.trim().length >= 4 && surname.trim().length >= 2) caseCheckIn.mutate(); }}
        />
      )}

      {step === 'ticket' && issued && (
        <Ticket
          ticket={issued.ticket}
          court={issued.court}
          serviceName={issued.serviceName}
          notify={notify}
          kx={kx}
          help={help}
          onDone={reset}
        />
      )}

      {idleLeft !== null && (
        <StillThere left={idleLeft} kx={kx} onStay={touched} onLeave={reset} />
      )}
    </KeyboardAvoidingView>
    </SmsReady.Provider>
  );
}
