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
import Svg, { G, Path } from 'react-native-svg';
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
import { greetingStyle } from '../../components/Wordmark';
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

/** The label above every field the person fills in, on every step. */
const fieldLabel = (kx: KioskScale) =>
  ({ fontFamily: font.extra, fontSize: kx.wide ? kx.s(24) : 14, color: colors.sub, marginBottom: kx.wide ? kx.s(12) : 10 }) as const;

/** A box the person types into. Read at standing distance, so what is typed
    is as large as a heading. */
const fieldBox = (kx: KioskScale) => ({
  minHeight: kx.wide ? kx.s(112) : 68,
  borderRadius: kx.wide ? kx.s(26) : 18,
  borderWidth: 1.5,
  borderColor: colors.border,
  backgroundColor: colors.surface,
  paddingHorizontal: kx.wide ? kx.s(28) : 18,
  fontFamily: font.extra,
  fontSize: kx.wide ? kx.s(40) : 20,
  color: colors.ink,
}) as const;

/** "Not sure which? The information desk can help." in each sector's words. */
const notSureAsk = (help: string) => `Not sure which? ${help.charAt(0).toUpperCase()}${help.slice(1)} can help.`;

/** Somebody who walks away mid-way leaves their name or case number on the
    screen for the next person. After this long untouched the kiosk asks, and
    after IDLE_RESET it starts over. */
const IDLE_ASK = 60;
const IDLE_RESET = 80;

/* Ink on the blue touch panel of the start screen. */
const ON_BLUE = {
  ink: '#ffffff',
  sub: 'rgba(255,255,255,0.84)',
  fill: 'rgba(255,255,255,0.12)',
  edge: 'rgba(255,255,255,0.3)',
};

/** The touch target on the welcome screen: a hand tapping, with two rings
    spreading from it, so the screen reads "touch me" from across the room. */
/* The pointing hand from Font Awesome 6 (CC BY 4.0), traced from its font so it
   can be drawn the way a pointer is: a white glove with a thin dark edge and
   lines between the fingers. Glyph units; the fingertip is at (168, 0). */
const HAND_OUTLINE = 'M128 40Q128 23 140 12Q151 0 168 0Q185 0 196 12Q208 23 208 40V188Q221 176 240 176Q273 178 285 207Q299 193 320 192Q339 192 353 205Q366 217 368 236Q381 224 400 224Q420 225 434 238Q447 252 448 272V384Q447 438 411 475Q374 511 320 512H235Q227 512 220 511Q178 507 142 486Q106 466 80 432L8 336Q-2 322 0 306Q3 291 16 280Q30 270 46 272Q61 275 72 288L128 363Z';
const HAND_FINGERS = 'M240 304Q239 289 224 288Q209 289 208 304V400Q209 415 224 416Q239 415 240 400ZM288 288Q273 289 272 304V400Q273 415 288 416Q303 415 304 400V304Q303 289 288 288ZM368 304Q367 289 352 288Q337 289 336 304V400Q337 415 352 416Q367 415 368 400Z';
const HAND_TIP = { x: 168 / 448, y: 0.02 };

/* A hand tapping the panel: it presses, a ring spreads from where it touched,
   and it lifts again, so the screen shows what to do as well as saying it. */
function TouchPulse({ size }: { size: number }) {
  const press = useRef(new Animated.Value(0)).current;
  const ring = useRef(new Animated.Value(0)).current;
  const [still, setStill] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setStill).catch(() => {});
  }, []);
  useEffect(() => {
    if (still) return undefined;
    const ease = Easing.out(Easing.quad);
    const run = Animated.loop(Animated.sequence([
      Animated.delay(600),
      Animated.timing(press, { toValue: 1, duration: 170, easing: ease, useNativeDriver: true }),
      Animated.parallel([
        Animated.timing(press, { toValue: 0, duration: 340, easing: ease, useNativeDriver: true }),
        Animated.sequence([
          Animated.timing(ring, { toValue: 1, duration: 1300, easing: ease, useNativeDriver: true }),
          Animated.timing(ring, { toValue: 0, duration: 0, useNativeDriver: true }),
        ]),
      ]),
    ]));
    run.start();
    return () => run.stop();
  }, [press, ring, still]);

  const handH = size * 1.05;
  const handW = handH * 448 / 512;
  const width = size * 1.7;
  const height = size / 2 + handH * 0.96;
  const origin = `${HAND_TIP.x * 100}% ${HAND_TIP.y * 100}%`;
  return (
    <View style={{ width, height }}>
      <View style={{
        position: 'absolute', top: 0, left: (width - size) / 2, width: size, height: size, borderRadius: size / 2,
        backgroundColor: ON_BLUE.fill, borderWidth: 1.5, borderColor: ON_BLUE.edge,
      }} />
      {!still && (
        <Animated.View style={{
          position: 'absolute', top: 0, left: (width - size) / 2, width: size, height: size, borderRadius: size / 2,
          borderWidth: 3, borderColor: ON_BLUE.ink,
          opacity: ring.interpolate({ inputRange: [0, 0.05, 1], outputRange: [0, 0.85, 0] }),
          transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1.55] }) }],
        }} />
      )}
      <Animated.View style={{
        position: 'absolute', width: handW, height: handH,
        left: width / 2 - HAND_TIP.x * handW, top: size / 2 - HAND_TIP.y * handH,
        transformOrigin: origin,
        transform: [
          { rotate: '-14deg' },
          { translateY: press.interpolate({ inputRange: [0, 1], outputRange: [0, size * 0.05] }) },
          { scale: press.interpolate({ inputRange: [0, 1], outputRange: [1, 0.9] }) },
        ],
      }}>
        <Svg width={handW} height={handH} viewBox="-14 -14 476 540">
          <G transform="translate(14 20)" opacity={0.28}>
            <Path d={HAND_OUTLINE} fill="#050f23" />
          </G>
          <Path d={HAND_OUTLINE} fill="#fff" stroke={colors.accentDeep} strokeWidth={14} strokeLinejoin="round" />
          <Path d={HAND_FINGERS} fill={colors.accentDeep} />
        </Svg>
      </Animated.View>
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
  /* Upright, the width goes to the organisation's name and the progress. The
     start screen carries the clock. */
  const clock = !(big && kx.portrait);

  return (
    <View style={{
      flexDirection: 'row', alignItems: 'center', gap: big ? kx.s(20) : 16,
      paddingHorizontal: big ? kx.s(36) : 18, paddingVertical: big ? kx.s(16) : 12,
      borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: big ? kx.s(16) : 12, minWidth: 0, flexShrink: 1 }}>
        <View style={{
          width: big ? kx.s(62) : 38, height: big ? kx.s(62) : 38, borderRadius: big ? kx.s(19) : 12,
          backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center',
        }}>
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(28) : 17, color: colors.accentInk }}>
            {org.slice(0, 1).toUpperCase()}
          </Text>
        </View>
        <View style={{ minWidth: 0, flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: big ? kx.s(24) : 14, color: colors.ink }}>{org}</Text>
          <Text numberOfLines={1} style={{ fontFamily: font.semibold, fontSize: big ? kx.s(18) : 12, color: colors.muted, marginTop: 2 }}>{branch}</Text>
        </View>
      </View>

      {/* Progress. Present only inside the steps that form the journey — the
          choice, a check-in by number and the finished ticket are not stops on it. */}
      <View style={{ flex: 1, alignItems: 'center' }}>
        {idx >= 0 && (
          <>
            <View style={{ flexDirection: 'row', gap: big ? kx.s(8) : 6 }}>
              {steps.map((s, i) => (
                <View key={s.key} style={{
                  width: big ? kx.s(50) : 28, height: big ? kx.s(8) : 6, borderRadius: 4,
                  backgroundColor: i <= idx ? colors.accent : colors.border,
                }} />
              ))}
            </View>
            <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(17) : 12, color: colors.muted, marginTop: big ? kx.s(9) : 7 }}>
              Step {idx + 1} Of {steps.length} · <Text style={{ color: colors.ink }}>{steps[idx].label}</Text>
            </Text>
          </>
        )}
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        {clock && (
          <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(18) : 13.5, color: colors.muted, fontVariant: ['tabular-nums'] }}>
            {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
          </Text>
        )}
        <TouchableOpacity
          onPress={onHome}
          accessibilityRole="button"
          accessibilityLabel="Start over"
          style={{
            flexDirection: 'row', alignItems: 'center', gap: big ? kx.s(10) : 7, minHeight: big ? kx.s(66) : 44,
            paddingHorizontal: big ? kx.s(24) : 14, borderRadius: 999, borderWidth: 1.5, borderColor: colors.border,
          }}
        >
          <Ionicons name="refresh" size={big ? kx.s(24) : 16} color={colors.ink} />
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(20) : 13, color: colors.ink }}>Start Over</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** Title block + scrolling body + a footer that always holds Back and Next. */
function Frame({ eyebrow, title, sub, children, onBack, primary, footNote, kx, fill = false }: {
  eyebrow: string; title: string; sub?: string; children: React.ReactNode;
  onBack?: () => void;
  primary?: { label: string; onPress: () => void; disabled?: boolean; busy?: boolean };
  footNote?: string; kx: KioskScale;
  /** The body is a few large choices that share the whole height between
      them, so a tall kiosk has no empty lower half. Its child takes flex: 1.
      Forms keep their own height, above the keyboard. */
  fill?: boolean;
}) {
  const lift = useNavBarLift();
  const big = kx.wide;
  const pad = big ? kx.s(40) : 22;
  /* Upright, the main action spans the width at the bottom, where a hand
     standing at the kiosk lands, with Back beside it. */
  const stacked = big && kx.portrait;
  const btnH = big ? kx.s(stacked ? 100 : 80) : 60;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: pad, paddingTop: big ? kx.s(28) : 22, paddingBottom: big ? kx.s(22) : 14 }}>
        <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(19) : 12, color: colors.accent, letterSpacing: 2.2 }}>
          {eyebrow.toUpperCase()}
        </Text>
        <Text style={{
          fontFamily: font.extra, fontSize: big ? kx.s(52) : 28, color: colors.ink,
          letterSpacing: big ? -1.4 : -1, marginTop: big ? kx.s(8) : 10, lineHeight: big ? kx.s(60) : 33,
        }}>
          {title}
        </Text>
        {!!sub && (
          <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(24) : 14.5, color: colors.sub, marginTop: big ? kx.s(8) : 10, lineHeight: big ? kx.s(32) : 21 }}>
            {sub}
          </Text>
        )}
      </View>

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: pad, paddingTop: big ? kx.s(6) : 0, paddingBottom: big ? kx.s(22) : 24,
          ...(fill && big ? { flexGrow: 1 } : null),
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>

      <View style={{
        paddingHorizontal: pad, paddingTop: big ? kx.s(20) : 14, paddingBottom: (big ? kx.s(24) : 22) + lift,
        borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface, gap: big ? kx.s(14) : 12,
      }}>
        {/* The footNote is the only thing that explains a disabled primary, so
            it cannot be the faintest text on the screen. `sub` at 14px clears
            4.5:1; `muted` at 13px was 3.69:1. */}
        {stacked && !!footNote && (
          <Text style={{ fontFamily: font.semibold, fontSize: kx.s(22), color: colors.sub, textAlign: 'center' }}>
            {footNote}
          </Text>
        )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: big ? kx.s(18) : 14 }}>
        {onBack ? (
          <TouchableOpacity
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: big ? kx.s(12) : 8, minHeight: btnH,
              paddingHorizontal: big ? kx.s(38) : 24, borderRadius: big ? kx.s(26) : 18, borderWidth: 1.5, borderColor: colors.border,
              backgroundColor: colors.surface,
            }}
          >
            <Ionicons name="arrow-back" size={big ? kx.s(30) : 20} color={colors.ink} />
            <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(26) : 16, color: colors.ink }}>Back</Text>
          </TouchableOpacity>
        ) : <View />}

        {!stacked && (
          <View style={{ flex: 1, alignItems: 'center' }}>
            {!!footNote && (
              <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(18) : 14, color: colors.sub, textAlign: 'center' }}>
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
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: big ? kx.s(14) : 10, minHeight: btnH,
              paddingHorizontal: big ? kx.s(40) : 30, borderRadius: big ? kx.s(26) : 18,
              flex: stacked ? 1 : undefined,
              backgroundColor: primary.disabled ? colors.surfaceAlt : colors.accent,
              borderWidth: primary.disabled ? 1.5 : 0,
              /* muted, not faint: faint is 2.16:1 on the white footer and still
                 does not make an edge. muted is 3.69:1 and clears the 3:1 a
                 non-text boundary needs. */
              borderColor: colors.muted,
              opacity: primary.busy ? 0.7 : 1,
              ...(primary.disabled ? null : shadow.card),
            }}
          >
            {primary.busy
              ? <ActivityIndicator color={primary.disabled ? colors.sub : colors.accentInk} />
              : (
                <>
                  <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(30) : 16, color: primary.disabled ? colors.sub : colors.accentInk }}>
                    {primary.label}
                  </Text>
                  <Ionicons name="arrow-forward" size={big ? kx.s(32) : 20} color={primary.disabled ? colors.sub : colors.accentInk} />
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
  const big = kx.wide;
  const upright = big && kx.portrait;
  const card = (opts: {
    icon: keyof typeof Ionicons.glyphMap; title: string; body: string; action: string;
    onPress: () => void; primary?: boolean; label: string;
  }) => {
    const ink = opts.primary ? colors.accentInk : colors.ink;
    const soft = opts.primary ? 'rgba(255,255,255,.86)' : colors.sub;
    const icon = (
      <View style={{
        width: big ? kx.s(100) : 56, height: big ? kx.s(100) : 56, borderRadius: big ? kx.s(30) : 18,
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: opts.primary ? 'rgba(255,255,255,.16)' : colors.surfaceAlt,
      }}>
        <Ionicons name={opts.icon} size={big ? kx.s(52) : 28} color={opts.primary ? colors.accentInk : colors.accent} />
      </View>
    );
    const arrow = (
      <View style={{
        width: big ? kx.s(84) : 48, height: big ? kx.s(84) : 48, borderRadius: big ? kx.s(42) : 24,
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: opts.primary ? colors.accentInk : colors.accent,
      }}>
        <Ionicons name="arrow-forward" size={big ? kx.s(40) : 24} color={opts.primary ? colors.accent : colors.accentInk} />
      </View>
    );
    return (
      <TouchableOpacity
        key={opts.title}
        activeOpacity={0.88}
        onPress={opts.onPress}
        accessibilityRole="button"
        accessibilityLabel={opts.label}
        style={{
          flex: big ? 1 : undefined,
          justifyContent: upright ? 'center' : 'space-between',
          gap: big ? kx.s(upright ? 16 : 30) : 18,
          minHeight: big ? undefined : 180,
          borderRadius: big ? kx.s(40) : 28,
          paddingVertical: big ? kx.s(26) : 24, paddingHorizontal: big ? kx.s(36) : 24,
          backgroundColor: opts.primary ? colors.accent : colors.surface,
          borderWidth: opts.primary ? 0 : 1.5, borderColor: colors.border,
          ...(opts.primary ? shadow.hero : shadow.card),
        }}
      >
        <View style={{ flexDirection: upright ? 'row' : 'column', alignItems: upright ? 'center' : 'flex-start', gap: big ? kx.s(26) : 18 }}>
          {icon}
          <Text style={{
            flex: upright ? 1 : undefined,
            fontFamily: font.extra, fontSize: big ? kx.s(46) : 24, lineHeight: big ? kx.s(53) : 29,
            letterSpacing: big ? -1.2 : -0.6, color: ink,
          }}>
            {opts.title}
          </Text>
          {upright && arrow}
        </View>
        <View>
          <Text style={{
            fontFamily: font.semibold, fontSize: big ? kx.s(23) : 14.5, lineHeight: big ? kx.s(32) : 21, color: soft,
          }}>
            {opts.body}
          </Text>
          {!upright && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: big ? kx.s(20) : 16 }}>
              <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(26) : 15, color: opts.primary ? colors.accentInk : colors.accent }}>
                {opts.action}
              </Text>
              <Ionicons name="arrow-forward" size={big ? kx.s(28) : 16} color={opts.primary ? colors.accentInk : colors.accent} />
            </View>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <Frame
      kx={kx}
      eyebrow="Welcome"
      title="What Brings You In Today?"
      sub="Touch one. You can go back at any time."
      onBack={onBack}
      fill
      footNote={court ? notSureAsk(help) : undefined}
    >
      <View style={{ flex: big ? 1 : undefined, flexDirection: big && !upright ? 'row' : 'column', gap: big ? kx.s(26) : 16 }}>
        {court ? card({
          icon: 'document-text-outline', primary: true,
          title: 'I Have A Case Or Ticket Number',
          body: 'Type the number on your summons, notice or traffic ticket. We tell you which courtroom to go to, and the court calls you when it is ready.',
          action: 'Check In',
          onPress: onBooking,
          label: 'I have a case or ticket number. Check in for my hearing.',
        }) : card({
          icon: 'calendar-outline', primary: true,
          title: 'I Have An Appointment Or Booking',
          body: 'Type the code from your booking message or the Lyne app. You go into the line at your booked time.',
          action: 'Check In',
          onPress: onBooking,
          label: 'I have an appointment or booking. Check in with my code.',
        })}
        {card({
          icon: 'people-outline',
          title: court ? 'Something Else' : 'Join A Line',
          body: court
            ? 'Filing, paying, or a question for the registry. Take a number and wait to be called.'
            : `No booking? Pick what you came for and take a place.${SMS_READY ? ' We can text you when you are called.' : ''}`,
          action: court ? 'Take A Number' : 'Choose A Service',
          onPress: onJoin,
          label: court ? 'Something else. Take a number for the registry.' : 'Join a line without a booking.',
        })}
      </View>
    </Frame>
  );
}

/* The start screen. The organisation's name is the largest thing in the room,
   the whole screen is the button, and one blue panel says what to do. Under it,
   the lines as they are now, which is the first question anybody walking in has. */
function Welcome({ org, branch, onStart, kx, services, court, caseOnly }: {
  org: string; branch: string; onStart: () => void; kx: KioskScale;
  services: ServiceSummary[]; court: boolean;
  /** A court with only lists to check in against: the screen asks for the ticket or case number. */
  caseOnly: boolean;
}) {
  const topPad = useTopPad(0);
  const lift = useNavBarLift();
  const now = useNow(1000);
  const big = kx.wide;
  const side = big && !kx.portrait;
  const pad = big ? kx.s(40) : 22;
  const lines = services.slice(0, big ? 3 : 2);
  const one = lines.length === 1;
  /* The brand and the panel each start at their own height and share what a
     taller or wider screen adds, so neither ends up as an empty band. */
  const grow = side ? { flex: 1 } : { flexGrow: 1, flexShrink: 1, flexBasis: 'auto' as const };

  const brand = (
    <View style={{ ...grow, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={[greetingStyle(big ? kx.s(side ? 54 : 66) : 32), { color: colors.accent }]}>
        Welcome To
      </Text>
      <Text
        numberOfLines={org.length > 18 ? 2 : 1}
        adjustsFontSizeToFit
        minimumFontScale={0.5}
        style={{
          alignSelf: 'stretch', textAlign: 'center', fontFamily: font.extra, color: colors.ink,
          fontSize: big ? kx.s(side ? 80 : 96) : 46, lineHeight: big ? kx.s(side ? 90 : 108) : 52,
          letterSpacing: big ? -2.4 : -1.3, marginTop: big ? kx.s(2) : 2,
        }}
      >
        {org}
      </Text>
      {!!branch && (
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={{
            alignSelf: 'stretch', textAlign: 'center', fontFamily: font.semibold,
            fontSize: big ? kx.s(side ? 40 : 46) : 22, color: colors.sub, marginTop: big ? kx.s(12) : 8,
          }}
        >
          {branch}
        </Text>
      )}
    </View>
  );

  const panel = (
    <View style={{ ...(big ? grow : null), borderRadius: big ? kx.s(44) : 30, ...shadow.hero }}>
      <LinearGradient
        colors={[colors.accent, colors.accentDeep]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{
          flexGrow: big ? 1 : undefined, borderRadius: big ? kx.s(44) : 30, overflow: 'hidden',
          alignItems: 'center', justifyContent: 'center',
          paddingVertical: big ? kx.s(42) : 28, paddingHorizontal: big ? kx.s(30) : 18,
        }}
      >
        <Text numberOfLines={1} adjustsFontSizeToFit style={{
          alignSelf: 'stretch', fontFamily: font.extra, fontSize: big ? kx.s(56) : 26, color: ON_BLUE.ink,
          letterSpacing: big ? -1.2 : -0.6, textAlign: 'center',
        }}>
          Touch Anywhere To Begin
        </Text>
        <Text lineBreakStrategyIOS="push-out" textBreakStrategy="balanced" style={{
          fontFamily: font.semibold, fontSize: big ? kx.s(25) : 15, color: ON_BLUE.sub,
          textAlign: 'center', marginTop: big ? kx.s(10) : 8, marginBottom: big ? kx.s(12) : 8,
        }}>
          {caseOnly
            ? 'Have your ticket or summons ready.'
            : court ? 'For a hearing, a traffic ticket or the registry.' : 'For an appointment, or to join a line.'}
        </Text>
        <TouchPulse size={big ? kx.s(side ? 120 : 120 * kx.stretch) : 84} />
      </LinearGradient>
    </View>
  );

  const queue = lines.length > 0 && (
    <View>
      <Text style={{
        fontFamily: font.extra, fontSize: big ? kx.s(19) : 12, color: colors.muted,
        letterSpacing: 2.4, marginBottom: big ? kx.s(14) : 8,
      }}>
        {one ? 'THE LINE RIGHT NOW' : 'LINES RIGHT NOW'}
      </Text>
      <View style={{ flexDirection: big ? 'row' : 'column', gap: big ? kx.s(18) : 10 }}>
        {lines.map((s) => {
          const waiting = num(s.waiting_count);
          return (
            <View key={s.id} style={{
              flex: big ? 1 : undefined, borderRadius: big ? kx.s(30) : 18,
              paddingVertical: big ? kx.s(22) : 14, paddingHorizontal: big ? kx.s(28) : 16,
              backgroundColor: colors.surface, borderWidth: 1.5, borderColor: colors.border,
              flexDirection: one ? 'row' : 'column', alignItems: one ? 'center' : 'flex-start',
              justifyContent: 'space-between', gap: big ? kx.s(6) : 4, ...shadow.card,
            }}>
              <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: big ? kx.s(28) : 16, color: colors.ink, flexShrink: 1 }}>
                {s.name}
              </Text>
              <Text numberOfLines={1} style={{ fontFamily: font.semibold, fontSize: big ? kx.s(22) : 14, color: colors.sub }}>
                {waiting === 0 ? 'No One Waiting' : (
                  <>
                    <Text style={{ fontFamily: font.extra, color: colors.ink }}>{waiting}</Text> Waiting · About{' '}
                    <Text style={{ fontFamily: font.extra, color: colors.ink }}>{waitText(waitFor(s))}</Text>
                  </>
                )}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );

  return (
    <TouchableOpacity
      activeOpacity={0.97}
      onPress={onStart}
      accessibilityRole="button"
      accessibilityLabel={`Welcome to ${org}${branch ? `, ${branch}` : ''}. Touch anywhere to begin.`}
      style={{ flex: 1, backgroundColor: colors.bg }}
    >
      <StatusBar style="dark" />
      <View style={{
        flex: 1, paddingHorizontal: pad, gap: big ? kx.s(30) : 18,
        paddingTop: topPad + (big ? kx.s(18) : 12), paddingBottom: lift + (big ? kx.s(26) : 16),
      }}>
        <Text style={{
          alignSelf: 'flex-end', fontFamily: font.bold, fontSize: big ? kx.s(22) : 14,
          color: colors.muted, fontVariant: ['tabular-nums'],
        }}>
          {now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
          {' · '}
          {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </Text>

        {side ? (
          <View style={{ flex: 1, flexDirection: 'row', gap: kx.s(30) }}>{brand}{panel}</View>
        ) : (
          <>{brand}{panel}</>
        )}

        {queue}

        {/* Powered by Lyne: the real logo file, the navy lockup on the light
            ground. One label for the row, so a screen reader says it once. */}
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel="Powered by Lyne"
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: big ? kx.s(16) : 10 }}
        >
          <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(24) : 14, color: colors.muted }}>
            Powered by
          </Text>
          <Image
            source={require('../../../assets/lyne-logo-dark.png')}
            resizeMode="contain"
            style={{ height: big ? kx.s(54) : 30, width: big ? kx.s(141) : 79 }}
          />
        </View>
      </View>
    </TouchableOpacity>
  );
}

type TileSize = 'hero' | 'large' | 'compact';
const TILE: Record<TileSize, {
  pad: number; badge: number; badgeText: number; arrow: number; name: number; nameLH: number;
  desc: number; wait: number; waiting: number; radius: number;
}> = {
  hero: { pad: 44, badge: 112, badgeText: 30, arrow: 80, name: 70, nameLH: 78, desc: 26, wait: 92, waiting: 28, radius: 44 },
  large: { pad: 32, badge: 80, badgeText: 23, arrow: 60, name: 46, nameLH: 52, desc: 21, wait: 56, waiting: 22, radius: 36 },
  compact: { pad: 26, badge: 60, badgeText: 18, arrow: 46, name: 34, nameLH: 40, desc: 18, wait: 40, waiting: 19, radius: 30 },
};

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
  const big = kx.wide;
  const n = services.length;
  /* Up to six lines share the screen between them, so the tiles grow to fill
     it; more than that and they keep a size and the list scrolls. */
  const fit = big && n <= 6;
  const perRow = kx.portrait ? (n === 1 ? 1 : 2) : Math.min(Math.max(n, 1), 3);
  const rows: ServiceSummary[][] = [];
  for (let i = 0; i < n; i += perRow) rows.push(services.slice(i, i + perRow));
  const size: TileSize = !fit ? 'compact'
    : kx.portrait ? (rows.length === 1 ? 'hero' : rows.length === 2 ? 'large' : 'compact')
      : rows.length === 1 ? 'large' : 'compact';
  const T = TILE[size];

  const tile = (s: ServiceSummary, grow: boolean) => {
    const wait = waitFor(s);
    const busy = wait >= BUSY_MINUTES;
    const waiting = num(s.waiting_count);
    const prefix = (s.ticket_prefix || s.name.slice(0, 3)).toUpperCase();
    return (
      <TouchableOpacity
        key={s.id}
        onPress={() => { haptics.select(); onPick(s.id); }}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={waiting ? `${s.name}. ${waiting} waiting, about ${waitText(wait)}.` : `${s.name}. No one waiting.`}
        style={{
          flex: grow ? 1 : undefined,
          width: grow ? undefined : perRow === 3 ? '31.8%' : '48.6%',
          minHeight: grow ? undefined : kx.s(230),
          backgroundColor: colors.surface, borderRadius: kx.s(T.radius), borderWidth: 1.5, borderColor: colors.border,
          padding: kx.s(T.pad), justifyContent: 'space-between', gap: kx.s(16), ...shadow.card,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{
            minWidth: kx.s(T.badge), height: kx.s(T.badge), paddingHorizontal: kx.s(14), borderRadius: kx.s(T.badge * 0.3),
            backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center',
          }}>
            <Text style={{ fontFamily: font.extra, fontSize: kx.s(T.badgeText), color: colors.accent, letterSpacing: 0.8 }}>
              {prefix}
            </Text>
          </View>
          <View style={{
            width: kx.s(T.arrow), height: kx.s(T.arrow), borderRadius: kx.s(T.arrow / 2),
            backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name="arrow-forward" size={kx.s(T.arrow * 0.5)} color={colors.accentInk} />
          </View>
        </View>

        <View>
          <Text
            numberOfLines={2}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            style={{ fontFamily: font.extra, fontSize: kx.s(T.name), lineHeight: kx.s(T.nameLH), color: colors.ink, letterSpacing: -1 }}
          >
            {s.name}
          </Text>
          {!!s.description && (
            <Text numberOfLines={2} style={{ fontFamily: font.semibold, fontSize: kx.s(T.desc), lineHeight: kx.s(T.desc * 1.38), color: colors.sub, marginTop: kx.s(8) }}>
              {s.description}
            </Text>
          )}
        </View>

        <View style={{
          flexDirection: size === 'hero' ? 'column' : 'row',
          alignItems: size === 'hero' ? 'flex-start' : 'baseline',
          justifyContent: 'space-between', gap: kx.s(4),
          paddingTop: kx.s(size === 'hero' ? 24 : 14), borderTopWidth: 1.5, borderTopColor: colors.borderSoft,
        }}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{
            fontFamily: font.extra, fontSize: kx.s(T.wait), color: busy ? colors.busy : colors.ink, letterSpacing: -1.2,
          }}>
            {waiting ? waitText(wait) : 'No Wait'}
          </Text>
          <Text style={{ fontFamily: font.bold, fontSize: kx.s(T.waiting), color: colors.sub }}>
            {waiting ? `${waiting} Waiting` : 'No One Waiting'}
          </Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <Frame
      kx={kx}
      eyebrow={`Step 1 of ${total}`}
      title="What Are You Here For?"
      sub="Choose the service you need. The wait shown is live."
      onBack={onBack}
      footNote={notSure}
      fill={fit}
    >
      {!big ? (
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
                  <Text style={{ fontFamily: font.extra, fontSize: 17, color: colors.ink, letterSpacing: -0.3 }}>
                    {s.name}
                  </Text>
                  {!!s.description && (
                    <Text numberOfLines={2} style={{ fontFamily: font.semibold, fontSize: 13, color: colors.muted, marginTop: 3, lineHeight: 19 }}>
                      {s.description}
                    </Text>
                  )}
                </View>

                <View style={{ alignItems: 'flex-end', minWidth: 84 }}>
                  <Text style={{ fontFamily: font.extra, fontSize: 24, color: busy ? colors.busy : colors.ink, letterSpacing: -0.6 }}>
                    {waiting ? waitText(wait) : 'No Wait'}
                  </Text>
                  <Text style={{ fontFamily: font.semibold, fontSize: 12.5, color: colors.muted, marginTop: 2 }}>
                    {waiting ? `${waiting} waiting` : 'No one waiting'}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : fit ? (
        <View style={{ flex: 1, gap: kx.s(24) }}>
          {rows.map((row) => (
            <View key={row.map((s) => s.id).join()} style={{ flex: 1, flexDirection: 'row', gap: kx.s(24) }}>
              {row.map((s) => tile(s, true))}
            </View>
          ))}
        </View>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: kx.s(24) }}>
          {services.map((s) => tile(s, false))}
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
  const big = kx.wide;
  const side = big && !kx.portrait;
  const long = wait >= BUSY_MINUTES;

  const Row = ({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: React.ReactNode }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: big ? kx.s(22) : 13 }}>
      <View style={{
        width: big ? kx.s(60) : 40, height: big ? kx.s(60) : 40, borderRadius: big ? kx.s(30) : 20,
        backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center',
      }}>
        <Ionicons name={icon} size={big ? kx.s(31) : 22} color={colors.accent} />
      </View>
      <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: big ? kx.s(29) : 15, color: colors.ink, lineHeight: big ? kx.s(38) : 22 }}>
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
      fill
    >
      <View style={{ flex: big ? 1 : undefined, flexDirection: side ? 'row' : 'column', gap: big ? kx.s(24) : 18 }}>
        <View style={{
          flex: big ? 1 : undefined, backgroundColor: colors.dark, borderRadius: big ? kx.s(40) : 24,
          paddingVertical: big ? kx.s(long ? 16 : 28) : 24, paddingHorizontal: big ? kx.s(44) : 24,
          alignItems: 'center', justifyContent: 'center', ...shadow.hero,
        }}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              alignSelf: 'stretch', textAlign: 'center', fontFamily: font.extra, color: '#fff', letterSpacing: big ? -4 : -2.4,
              fontSize: big ? kx.s(!waiting ? 140 : wait < 60 ? (long ? 120 : 160) : 108) : 58,
            }}
          >
            {!waiting
              ? 'No Wait'
              : wait < 60
                ? <>{wait}<Text style={{ fontSize: big ? kx.s(56) : 20, color: 'rgba(255,255,255,.62)', letterSpacing: -1 }}> min</Text></>
                : waitText(wait)}
          </Text>
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(24) : 12.5, color: 'rgba(255,255,255,.66)', letterSpacing: 2.6, marginTop: big ? kx.s(6) : 8 }}>
            {waiting ? 'ESTIMATED WAIT' : 'YOU ARE NEXT'}
          </Text>
        </View>

        <View style={{
          flex: side ? 1 : undefined, backgroundColor: colors.surface, borderRadius: big ? kx.s(40) : 24,
          borderWidth: 1.5, borderColor: colors.border,
          paddingVertical: big ? kx.s(long ? 18 : 24) : 20, paddingHorizontal: big ? kx.s(36) : 20,
          justifyContent: 'center', gap: big ? kx.s(long ? 10 : 12) : 16, ...shadow.card,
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
          {long && (
            <Row icon={SMS_READY ? 'chatbubble-ellipses-outline' : 'tv-outline'}>
              <Text style={{ fontFamily: font.extra, color: colors.busy }}>Longer than usual today.</Text>
              {SMS_READY ? " We text you when you're called." : ' Your number shows on the screens.'}
            </Row>
          )}
        </View>
      </View>
    </Frame>
  );
}

function Details({
  name, setName, phone, setPhone, notify, setNotify, onBack, onDone, busy, error, kx,
  healthcare, dob, setDob, reason, setReason, eyebrow, joining,
}: {
  name: string; setName: (v: string) => void;
  phone: string; setPhone: (v: string) => void;
  notify: Notify; setNotify: (v: Notify) => void;
  onBack: () => void; onDone: () => void; busy: boolean; error: string; kx: KioskScale;
  /* Hospital front desk: date of birth tells two patients of the same name
     apart; the reason for the visit is what the triage nurse reads first. */
  healthcare: boolean; dob: string; setDob: (v: string) => void; reason: string; setReason: (v: string) => void;
  eyebrow: string;
  /** The line the ticket is for, so the person sees what they are joining. */
  joining?: ServiceSummary | null;
}) {
  const SMS_READY = useContext(SmsReady);
  const big = kx.wide;
  const dobOk = !healthcare || !dob.trim() || usDateToIso(dob) !== null;
  const ready = name.trim().length > 1 && dobOk
    && (notify === 'screen' || (notify === 'sms' && phone.replace(/\D/g, '').length >= 7));
  const field = fieldBox(kx);
  const joinWait = joining ? waitFor(joining) : 0;
  const joinWaiting = joining ? num(joining.waiting_count) : 0;

  return (
    <Frame
      kx={kx}
      eyebrow={eyebrow}
      title="Who Should We Call?"
      sub="Your name is called out and shown on the screen when it's your turn."
      onBack={onBack}
      primary={{ label: 'Get My Ticket', onPress: onDone, disabled: !ready, busy }}
      footNote={ready ? undefined : SMS_READY ? 'Enter your name, then choose how you want to be told' : 'Enter your name to get your ticket'}
      fill
    >
      <View style={{ flex: big ? 1 : undefined, gap: big ? kx.s(26) : 16 }}>
        {big && joining && (
          <View style={{
            flexDirection: 'row', alignItems: 'center', gap: kx.s(22),
            backgroundColor: colors.surface, borderRadius: kx.s(30), borderWidth: 1.5, borderColor: colors.border,
            paddingVertical: kx.s(22), paddingHorizontal: kx.s(26), ...shadow.card,
          }}>
            <View style={{
              minWidth: kx.s(80), height: kx.s(80), paddingHorizontal: kx.s(12), borderRadius: kx.s(24),
              backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center',
            }}>
              <Text style={{ fontFamily: font.extra, fontSize: kx.s(23), color: colors.accent, letterSpacing: 0.8 }}>
                {(joining.ticket_prefix || joining.name.slice(0, 3)).toUpperCase()}
              </Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontFamily: font.extra, fontSize: kx.s(17), color: colors.muted, letterSpacing: 1.8 }}>YOU ARE JOINING</Text>
              <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: kx.s(38), color: colors.ink, letterSpacing: -0.8, marginTop: kx.s(2) }}>
                {joining.name}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ fontFamily: font.extra, fontSize: kx.s(38), color: joinWait >= BUSY_MINUTES ? colors.busy : colors.ink, letterSpacing: -0.8 }}>
                {joinWaiting ? waitText(joinWait) : 'No Wait'}
              </Text>
              <Text style={{ fontFamily: font.bold, fontSize: kx.s(19), color: colors.sub }}>
                {joinWaiting ? `${joinWaiting} Waiting` : 'No One Waiting'}
              </Text>
            </View>
          </View>
        )}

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
            autoFocus={big}
            returnKeyType="done"
            accessibilityLabel="Your name"
            style={[field, { fontSize: big ? kx.s(44) : 20 }]}
          />
        </View>

        {healthcare && (
          <View style={{ flexDirection: big ? 'row' : 'column', gap: big ? kx.s(18) : 12 }}>
            <View style={{ flex: big ? 0.45 : undefined }}>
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
                style={[field, { fontSize: big ? kx.s(34) : 18 }, !dobOk && { borderColor: colors.danger }]}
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
                style={[field, { fontFamily: font.semibold, fontSize: big ? kx.s(26) : 16 }]}
              />
            </View>
          </View>
        )}

        {SMS_READY && (
        <View>
          <Text style={fieldLabel(kx)}>
            How Should We Tell You?
          </Text>
          <View style={{ flexDirection: 'row', gap: big ? kx.s(18) : 12 }}>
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
                    flex: 1, minHeight: big ? kx.s(150) : 110, borderRadius: big ? kx.s(28) : 20, borderWidth: on ? 2.5 : 1.5,
                    borderColor: on ? colors.accent : colors.border,
                    backgroundColor: on ? colors.surfaceAlt : colors.surface,
                    padding: big ? kx.s(24) : 18, gap: big ? kx.s(8) : 6, justifyContent: 'center',
                  }}
                >
                  <Ionicons name={opt.icon} size={big ? kx.s(38) : 26} color={on ? colors.accent : colors.muted} />
                  <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(28) : 16, color: colors.ink }}>{opt.title}</Text>
                  <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(20) : 13, color: colors.sub }}>{opt.sub}</Text>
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
              style={field}
            />
          </View>
        )}

        {!!error && (
          <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(22) : 14, color: colors.danger, lineHeight: big ? kx.s(30) : 20 }}>{error}</Text>
        )}

        {big && (
          <View style={{
            flex: 1, flexDirection: 'row', alignItems: 'center', gap: kx.s(20),
            backgroundColor: colors.surface, borderRadius: kx.s(30), borderWidth: 1.5, borderColor: colors.border,
            paddingVertical: kx.s(16), paddingHorizontal: kx.s(26),
          }}>
            {([
              ['Take Your Number', 'Touch Get My Ticket below.'],
              ['Wait Nearby', notify === 'sms' ? 'We text you when it is your turn.' : 'Your number shows on the screens.'],
              ['Go When Called', 'Go where the screen sends you.'],
            ] as const).map(([title, body], i) => (
              <View key={title} style={{ flex: 1, alignSelf: 'stretch', justifyContent: 'center', gap: kx.s(8) }}>
                <View style={{
                  width: kx.s(46), height: kx.s(46), borderRadius: kx.s(23), backgroundColor: colors.accent,
                  alignItems: 'center', justifyContent: 'center',
                }}>
                  <Text style={{ fontFamily: font.extra, fontSize: kx.s(22), color: colors.accentInk }}>{i + 1}</Text>
                </View>
                <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: font.extra, fontSize: kx.s(24), color: colors.ink, marginTop: kx.s(4) }}>{title}</Text>
                <Text style={{ fontFamily: font.semibold, fontSize: kx.s(19), lineHeight: kx.s(26), color: colors.sub }}>{body}</Text>
              </View>
            ))}
          </View>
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
  const big = kx.wide;
  return (
    <Frame
      kx={kx}
      eyebrow="Booked Already"
      title="Type Your Check-In Code"
      sub="It is on your booking message or in the Lyne app, for example PBK-1030. Spaces and dashes do not matter."
      onBack={onBack}
      primary={{ label: 'Check In', onPress: onDone, disabled: code.trim().length < 4, busy }}
    >
      <Text style={fieldLabel(kx)}>Check-In Code</Text>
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
        autoFocus={big}
        returnKeyType="done"
        onSubmitEditing={onDone}
        accessibilityLabel="Your check-in code"
        style={[fieldBox(kx), { fontSize: big ? kx.s(48) : 26, letterSpacing: 4, textTransform: 'uppercase' }]}
      />
      {!!error && (
        <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(22) : 14, color: colors.danger, marginTop: big ? kx.s(16) : 14, lineHeight: big ? kx.s(30) : 21 }}>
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
  const big = kx.wide;
  const field = fieldBox(kx);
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
        autoFocus={big}
        returnKeyType="next"
        accessibilityLabel="Your case or ticket number"
        style={[field, { letterSpacing: 2, textTransform: 'uppercase' }]}
      />
      <Text style={[fieldLabel(kx), { marginTop: big ? kx.s(26) : 18 }]}>Your Surname</Text>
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
        <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(22) : 14, color: colors.danger, marginTop: big ? kx.s(16) : 14, lineHeight: big ? kx.s(30) : 21 }}>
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
  const lift = useNavBarLift();
  const [left, setLeft] = useState(RESET_SECONDS);
  useInterval(() => setLeft(s => Math.max(0, s - 1)), left > 0 ? 1000 : null);
  /* Reset from an effect watching the counter, not from inside the tick — a
     setState-during-interval that calls a parent updater mid-render is how a
     terminal ends up resetting twice and losing the next person's first tap. */
  useEffect(() => { if (left === 0) onDone(); }, [left, onDone]);

  const wait = Math.round(num(ticket.estimated_wait_minutes));
  const big = kx.wide;
  const upright = big && kx.portrait;
  const radiusT = big ? kx.s(40) : 26;
  const notch = big ? kx.s(40) : 24;

  const facts: Array<[string, string]> = [
    [court ? (court.matters_ahead === 1 ? 'Matter Ahead' : 'Matters Ahead') : 'Place In Line',
      String(court ? court.matters_ahead : ticket.position)],
    room ? ['Your Number Today', ticket.ticket_number] : ['Estimated Wait', wait ? waitText(wait) : 'No Wait'],
    room ? ['Matter', room.reference] : ['Line', serviceName],
  ];

  /* The ticket itself, drawn as the stub a ticket printer hands out: the
     number on navy, a torn edge, then the three facts the person needs. */
  const stub = (
    <View style={{ borderRadius: radiusT, ...shadow.hero, flex: big ? 1 : undefined }}>
      <View style={{ flex: big ? 1 : undefined, borderRadius: radiusT, overflow: 'hidden', backgroundColor: colors.surface }}>
        <View style={{
          flex: big ? 1 : undefined, backgroundColor: colors.dark, alignItems: 'center', justifyContent: 'center',
          paddingTop: big ? kx.s(26) : 28, paddingBottom: big ? kx.s(22) : 24, paddingHorizontal: big ? kx.s(40) : 22,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: big ? kx.s(12) : 10 }}>
            <Ionicons name="checkmark-circle" size={big ? kx.s(36) : 24} color={colors.accentOnDark} />
            <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(29) : 16, color: '#fff' }}>
              {court ? "You're Checked In" : "You're In The Line"}
            </Text>
          </View>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{
            fontFamily: font.extra, fontSize: big ? kx.s(upright ? 144 : 120) : 64, color: '#fff',
            letterSpacing: big ? -4 : -3, alignSelf: 'stretch', textAlign: 'center',
          }}>
            {room ? room.room : ticket.ticket_number}
          </Text>
          {room ? (
            <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(28) : 16, color: 'rgba(255,255,255,.76)', textAlign: 'center' }}>
              {room.where.replace(`${room.room}, `, '')}
            </Text>
          ) : !court && !!ticket.guest_name ? (
            <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(30) : 17, color: 'rgba(255,255,255,.76)' }}>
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

        <View style={{ flexDirection: 'row', paddingHorizontal: big ? kx.s(26) : 14, paddingBottom: big ? kx.s(24) : 20, paddingTop: big ? kx.s(2) : 4 }}>
          {facts.map(([label, value], i) => (
            <View key={label} style={{
              flex: 1, alignItems: 'center', paddingHorizontal: 8,
              borderLeftWidth: i ? 1.5 : 0, borderLeftColor: colors.borderSoft,
            }}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: font.extra, fontSize: big ? kx.s(42) : 20, color: colors.ink, letterSpacing: -1 }}>
                {value}
              </Text>
              <Text style={{ fontFamily: font.bold, fontSize: big ? kx.s(19) : 11.5, color: colors.sub, marginTop: big ? kx.s(2) : 4, textAlign: 'center' }}>
                {label}
              </Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );

  return (
    <ScrollView contentContainerStyle={{
      flexGrow: 1, justifyContent: 'center',
      paddingHorizontal: big ? kx.s(40) : 22, paddingTop: big ? kx.s(22) : 22, paddingBottom: (big ? kx.s(24) : 22) + lift,
    }}>
      <View style={{
        flex: big ? 1 : undefined, flexDirection: big && !upright ? 'row' : 'column',
        gap: big ? kx.s(24) : 22, alignItems: 'stretch',
      }}>
        {stub}

        <View style={{ flex: big && !upright ? 1 : undefined, justifyContent: 'center', gap: big ? kx.s(14) : 16 }}>
          {ticket.triage_flag === 'possibly_urgent' && <UrgentNotice large={big} atHospital />}
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(48) : 24, color: colors.ink, letterSpacing: big ? -1.2 : -0.8, textAlign: upright ? 'center' : 'left' }}>
            {room ? `Go To ${room.room} Now` : 'Keep This Number'}
          </Text>
          <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(23) : 14.5, color: colors.sub, lineHeight: big ? kx.s(30) : 24, textAlign: upright ? 'center' : 'left' }}>
            {room
              ? `Wait outside ${room.room}. Matter ${room.reference} is called by its number when the court is ready for it, and shown on the screens.`
              : shared
              ? `Every courtroom calls from this one line, in the order people checked in. When one is ready for you, your number and the courtroom to go to show on the screens${notify === 'sms' ? ' and in a text' : ''}.`
              : notify === 'sms'
              ? "We'll text you when you're called, so you can wait nearby. The text says how to stop."
              : 'Watch the screens in the lobby — your number and name appear when it\'s your turn.'}
          </Text>

          <View style={{
            flexDirection: 'row', gap: big ? kx.s(16) : 12, backgroundColor: colors.surface,
            borderWidth: 1.5, borderColor: colors.border,
            borderRadius: big ? kx.s(28) : 18, paddingVertical: big ? kx.s(16) : 18, paddingHorizontal: big ? kx.s(22) : 18, alignItems: 'flex-start',
          }}>
            <Ionicons name="information-circle-outline" size={big ? kx.s(30) : 20} color={colors.accent} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: big ? kx.s(21) : 13.5, color: colors.ink, lineHeight: big ? kx.s(27) : 20 }}>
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
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: big ? kx.s(14) : 10,
              minHeight: big ? kx.s(84) : 66, borderRadius: big ? kx.s(28) : 20, backgroundColor: colors.accent, ...shadow.card,
            }}
          >
            <Ionicons name="checkmark" size={big ? kx.s(34) : 20} color={colors.accentInk} />
            <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(30) : 17, color: colors.accentInk }}>Done — Next Person</Text>
          </TouchableOpacity>

          <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(20) : 13, color: colors.sub, textAlign: 'center' }}>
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
        width: '100%', maxWidth: big ? kx.s(720) : 420, backgroundColor: colors.surface,
        borderRadius: big ? kx.s(40) : 24, padding: big ? kx.s(52) : 26, alignItems: 'center', ...shadow.hero,
      }}>
        <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(60) : 26, color: colors.ink, letterSpacing: big ? -1.4 : -0.8 }}>
          Still There?
        </Text>
        <Text style={{ fontFamily: font.semibold, fontSize: big ? kx.s(26) : 15, color: colors.sub, textAlign: 'center', marginTop: big ? kx.s(14) : 10, lineHeight: big ? kx.s(36) : 22 }}>
          This screen starts over in {left} seconds, so the next person does not see your details.
        </Text>
        <TouchableOpacity
          onPress={onStay}
          accessibilityRole="button"
          accessibilityLabel="I'm still here"
          style={{
            marginTop: big ? kx.s(36) : 20, alignSelf: 'stretch', minHeight: big ? kx.s(100) : 60,
            borderRadius: big ? kx.s(28) : 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center',
          }}
        >
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(30) : 16, color: colors.accentInk }}>I'm Still Here</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onLeave}
          accessibilityRole="button"
          accessibilityLabel="Start over now"
          style={{ marginTop: big ? kx.s(14) : 12, minHeight: big ? kx.s(72) : 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 }}
        >
          <Text style={{ fontFamily: font.extra, fontSize: big ? kx.s(24) : 14, color: colors.accent }}>Start Over Now</Text>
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
  const walkIns = walkInServices(services, courtHouse);
  /* A courthouse with no desk to walk up to, only lists to check in against,
     has one thing to do at this screen, so the choice in front of it is skipped. */
  const caseOnly = courtHouse && servicesQuery.isSuccess && walkIns.length === 0;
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
      <Welcome org={org} branch={branch} kx={kx} services={services} court={courtHouse} caseOnly={caseOnly}
        onStart={() => { haptics.select(); setStep(caseOnly ? 'case' : 'choose'); }} />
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
            services={walkIns}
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
          joining={selected}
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
          onBack={() => { setError(''); if (caseOnly) reset(); else setStep('choose'); }}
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
