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
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Platform, ScrollView, Text,
  TextInput, TouchableOpacity, View, useWindowDimensions,
} from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import api from '../../lib/apiClient';
import { colors, font, shadow } from '../../lib/theme';
import { useNavBarLift, useTopPad } from '../../lib/insets';
import { haptics } from '../../lib/haptics';
import { ServiceSummary } from '../../lib/mobileData';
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

/* ─────────────────────────── chrome ─────────────────────────── */

function Chrome({ step, org, branch, onHome, withTriage = false }: {
  step: Step; org: string; branch: string; onHome: () => void;
  /** Hospitals ask triage questions, which adds a step to the tracker. */
  withTriage?: boolean;
}) {
  const steps = withTriage ? STEPS : STEPS.filter((s) => s.key !== 'triage');
  const now = useNow(1000);
  const idx = steps.findIndex(s => s.key === step);

  return (
    <View style={{
      flexDirection: 'row', alignItems: 'center', gap: 16,
      paddingHorizontal: 24, paddingVertical: 14,
      borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11, minWidth: 0 }}>
        <View style={{
          width: 40, height: 40, borderRadius: 13, backgroundColor: colors.accent,
          alignItems: 'center', justifyContent: 'center',
        }}>
          <Text style={{ fontFamily: font.extra, fontSize: 18, color: colors.accentInk }}>
            {org.slice(0, 1).toUpperCase()}
          </Text>
        </View>
        <View style={{ minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontFamily: font.extra, fontSize: 14, color: colors.ink }}>{org}</Text>
          <Text numberOfLines={1} style={{ fontFamily: font.semibold, fontSize: 12, color: colors.muted, marginTop: 1 }}>{branch}</Text>
        </View>
      </View>

      {/* Progress. Present only inside the three steps that form the journey —
          the welcome screen and the finished ticket are not stops on it. */}
      <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', gap: 10 }}>
        {idx >= 0 && steps.map((s, i) => {
          const done = i < idx, on = i === idx;
          return (
            <View key={s.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <View style={{
                width: 24, height: 24, borderRadius: 12,
                backgroundColor: done || on ? colors.accent : colors.surfaceAlt,
                borderWidth: 1, borderColor: done || on ? colors.accent : colors.border,
                alignItems: 'center', justifyContent: 'center',
              }}>
                {done
                  ? <Ionicons name="checkmark" size={14} color={colors.accentInk} />
                  : <Text style={{ fontFamily: font.extra, fontSize: 12, color: on ? colors.accentInk : colors.muted }}>{i + 1}</Text>}
              </View>
              <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: on ? colors.ink : colors.muted }}>{s.label}</Text>
            </View>
          );
        })}
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={{ fontFamily: font.bold, fontSize: 13.5, color: colors.muted, fontVariant: ['tabular-nums'] }}>
          {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </Text>
        {step !== 'welcome' && (
          <TouchableOpacity
            onPress={onHome}
            accessibilityRole="button"
            accessibilityLabel="Start over"
            style={{
              flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44,
              paddingHorizontal: 14, borderRadius: 13, borderWidth: 1, borderColor: colors.border,
            }}
          >
            <Ionicons name="close" size={16} color={colors.ink} />
            <Text style={{ fontFamily: font.bold, fontSize: 13, color: colors.ink }}>Start Over</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

/** Title block + scrolling body + a footer that always holds Back and Next. */
function Frame({ eyebrow, title, sub, children, onBack, primary, footNote, kx }: {
  eyebrow: string; title: string; sub?: string; children: React.ReactNode;
  onBack?: () => void;
  primary?: { label: string; onPress: () => void; disabled?: boolean; busy?: boolean };
  footNote?: string; kx: KioskScale;
}) {
  const lift = useNavBarLift();
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: kx.wide ? kx.s(44) : 22, paddingTop: kx.wide ? kx.s(34) : 22, paddingBottom: 14 }}>
        <Text style={{ fontFamily: font.extra, fontSize: 12, color: colors.accent, letterSpacing: 1.5 }}>
          {eyebrow.toUpperCase()}
        </Text>
        <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(40) : 28, color: colors.ink, letterSpacing: -0.8, marginTop: 8 }}>
          {title}
        </Text>
        {!!sub && (
          <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(17) : 14.5, color: colors.muted, marginTop: 8, lineHeight: kx.wide ? kx.s(25) : 21 }}>
            {sub}
          </Text>
        )}
      </View>

      <ScrollView
        contentContainerStyle={{ paddingHorizontal: kx.wide ? kx.s(44) : 22, paddingBottom: 24 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>

      <View style={{
        flexDirection: 'row', alignItems: 'center', gap: 14,
        paddingHorizontal: kx.wide ? kx.s(44) : 22, paddingTop: 14, paddingBottom: 22 + lift,
        borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface,
      }}>
        {onBack ? (
          <TouchableOpacity
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{
              flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 60,
              paddingHorizontal: 24, borderRadius: 18, borderWidth: 1, borderColor: colors.border,
            }}
          >
            <Ionicons name="arrow-back" size={20} color={colors.ink} />
            <Text style={{ fontFamily: font.extra, fontSize: 16, color: colors.ink }}>Back</Text>
          </TouchableOpacity>
        ) : <View />}

        {/* The footNote is the only thing that explains a disabled primary, so
            it cannot be the faintest text on the screen. `sub` at 14px clears
            4.5:1; `muted` at 13px was 3.69:1. */}
        <View style={{ flex: 1, alignItems: 'center' }}>
          {!!footNote && (
            <Text style={{ fontFamily: font.semibold, fontSize: 14, color: colors.sub, textAlign: 'center' }}>
              {footNote}
            </Text>
          )}
        </View>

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
              flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60,
              paddingHorizontal: 30, borderRadius: 18,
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
                  <Text style={{ fontFamily: font.extra, fontSize: 16, color: primary.disabled ? colors.sub : colors.accentInk }}>
                    {primary.label}
                  </Text>
                  <Ionicons name="arrow-forward" size={20} color={primary.disabled ? colors.sub : colors.accentInk} />
                </>
              )}
          </TouchableOpacity>
        ) : <View />}
      </View>
    </View>
  );
}

/* ─────────────────────────── screens ─────────────────────────── */

/* The first question at the door. Somebody who booked already has a place and a
   time; sending them through "pick a service" as a walk-in loses both. So the
   booking is the first card, as large as joining a line, not a small link under
   the start button. */
function Choose({ onBooking, onJoin, onBack, kx, court = false }: {
  onBooking: () => void; onJoin: () => void; onBack: () => void; kx: KioskScale;
  /** A court: people come with a case or ticket number, not a booking code. */
  court?: boolean;
}) {
  const SMS_READY = useContext(SmsReady);
  const card = (opts: {
    icon: keyof typeof Ionicons.glyphMap; title: string; body: string; onPress: () => void; primary?: boolean; label: string;
  }) => (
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
    >
      <View style={{ flexDirection: kx.wide ? 'row' : 'column', gap: kx.wide ? kx.s(24) : 16, marginTop: 8 }}>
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

function Welcome({ org, branch, onStart, kx }: {
  org: string; branch: string; onStart: () => void; kx: KioskScale;
}) {
  const SMS_READY = useContext(SmsReady);
  return (
    <TouchableOpacity
      activeOpacity={0.9}
      onPress={onStart}
      accessibilityRole="button"
      accessibilityLabel={`Welcome to ${org}, ${branch}. Touch anywhere to begin.`}
      style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 }}
    >
      <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(15) : 12.5, color: colors.accent, letterSpacing: 2.4 }}>
        WELCOME TO
      </Text>
      <Text style={{
        fontFamily: font.extra, fontSize: kx.wide ? kx.s(74) : 40, color: colors.ink,
        letterSpacing: -1.6, textAlign: 'center', marginTop: 18, lineHeight: kx.wide ? kx.s(78) : 44,
      }}>
        {org}
      </Text>
      <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(21) : 16, color: colors.muted, marginTop: 16 }}>
        {branch}
      </Text>

      <View style={{
        flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: kx.wide ? kx.s(52) : 36,
        backgroundColor: colors.accent, borderRadius: 999,
        paddingVertical: kx.wide ? kx.s(24) : 18, paddingHorizontal: kx.wide ? kx.s(46) : 32,
        ...shadow.hero,
      }}>
        <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(24) : 17, color: colors.accentInk }}>
          Touch Anywhere To Begin
        </Text>
        <Ionicons name="arrow-forward" size={kx.wide ? kx.s(26) : 20} color={colors.accentInk} />
      </View>


      <View style={{ flexDirection: 'row', gap: kx.wide ? kx.s(60) : 28, marginTop: kx.wide ? kx.s(62) : 40 }}>
        {[['3', 'Quick Steps'], ['~1', 'Minute To Join'], ['Free', SMS_READY ? 'Text Updates' : 'To Use']].map(([big, small]) => (
          <View key={small} style={{ alignItems: 'center' }}>
            <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(34) : 24, color: colors.ink }}>{big}</Text>
            <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(15) : 12.5, color: colors.muted, marginTop: 4 }}>{small}</Text>
          </View>
        ))}
      </View>

      {/* Powered by Lyne.
          The kiosk is the one screen in the product that belongs to the AGENCY
          rather than to us — it carries their name at 74pt and stands in their
          branch — so the only honest place for our mark is down here, quiet and
          underneath. It is the real logo file rather than the word set in the UI
          font: the wordmark is Cormorant italic, and a sans approximation of it
          is the thing that reads as almost-right.

          One accessibility label on the row, not two: a screen reader should say
          "Powered by Lyne" once, not read the words and then announce an image
          beside them. */}
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel="Powered by Lyne"
        style={{
          flexDirection: 'row', alignItems: 'center', gap: kx.wide ? kx.s(12) : 8,
          marginTop: kx.wide ? kx.s(56) : 36,
          opacity: 0.55,
        }}
      >
        <Text style={{
          fontFamily: font.semibold, fontSize: kx.wide ? kx.s(15) : 12,
          color: colors.muted, letterSpacing: 0.4,
        }}>
          Powered by
        </Text>
        <Image
          source={require('../../../assets/lyne-logo-dark.png')}
          /* The navy lockup, because the kiosk's background is light. The light
             file is white and would vanish completely here. */
          resizeMode="contain"
          style={{ height: kx.wide ? kx.s(26) : 18, width: kx.wide ? kx.s(68) : 47 }}
        />
      </View>
    </TouchableOpacity>
  );
}

function ChooseService({ services, onPick, onBack, kx, total = 3 }: {
  services: ServiceSummary[]; onPick: (id: string) => void; onBack: () => void; kx: KioskScale; total?: number;
}) {
  return (
    <Frame
      kx={kx}
      eyebrow={`Step 1 of ${total}`}
      title="What Are You Here For?"
      sub="Choose the service you need. The wait shown is live."
      onBack={onBack}
      footNote="Not sure? Choose General Enquiries and someone will point you the right way."
    >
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
    </Frame>
  );
}

function Confirm({ svc, onBack, onNext, kx, total = 3 }: {
  svc: ServiceSummary; onBack: () => void; onNext: () => void; kx: KioskScale; total?: number;
}) {
  const SMS_READY = useContext(SmsReady);
  const wait = waitFor(svc);
  const waiting = num(svc.waiting_count);
  const open = num(svc.active_counters);
  const seenBy = new Date(Date.now() + wait * 60000);

  const Row = ({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: React.ReactNode }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 13 }}>
      <Ionicons name={icon} size={22} color={colors.accent} />
      <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: kx.wide ? kx.s(17) : 14.5, color: colors.ink, lineHeight: 24 }}>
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
    >
      <View style={{ flexDirection: kx.wide ? 'row' : 'column', gap: 18, alignItems: 'stretch' }}>
        <View style={{
          backgroundColor: colors.dark, borderRadius: 24, padding: kx.wide ? kx.s(34) : 24,
          alignItems: 'center', justifyContent: 'center', minWidth: kx.wide ? kx.s(260) : undefined,
          ...shadow.hero,
        }}>
          <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(84) : 58, color: '#fff', letterSpacing: -2.4 }}>
            {wait}<Text style={{ fontSize: kx.wide ? kx.s(28) : 20, color: 'rgba(255,255,255,.6)' }}> min</Text>
          </Text>
          <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: 'rgba(255,255,255,.6)', letterSpacing: 1.4, marginTop: 8 }}>
            ESTIMATED WAIT
          </Text>
        </View>

        <View style={{
          flex: 1, gap: 16, backgroundColor: colors.surface, borderRadius: 24,
          borderWidth: 1, borderColor: colors.border, padding: kx.wide ? kx.s(28) : 20, justifyContent: 'center',
        }}>
          <Row icon="people-outline">
            <Text style={{ fontFamily: font.extra }}>{waiting} {waiting === 1 ? 'person' : 'people'}</Text> ahead of you
          </Row>
          <Row icon="time-outline">
            Seen at about <Text style={{ fontFamily: font.extra }}>{seenBy.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>
          </Row>
          {open > 0 && (
            <Row icon="checkmark-circle-outline">
              <Text style={{ fontFamily: font.extra }}>{open}</Text> {open === 1 ? 'window is' : 'windows are'} serving this line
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
      footNote={!ready ? 'Enter your name, then choose how you want to be told' : undefined}
    >
      <View style={{ gap: 16 }}>
        <View>
          <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: colors.muted, letterSpacing: 1.2, marginBottom: 8 }}>
            YOUR NAME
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
              <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: colors.muted, letterSpacing: 1.2, marginBottom: 8 }}>
                DATE OF BIRTH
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
              <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: colors.muted, letterSpacing: 1.2, marginBottom: 8 }}>
                REASON FOR YOUR VISIT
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
          <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: colors.muted, letterSpacing: 1.2, marginBottom: 8 }}>
            HOW SHOULD WE TELL YOU?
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
            <Text style={{ fontFamily: font.bold, fontSize: 12.5, color: colors.muted, letterSpacing: 1.2, marginBottom: 8 }}>
              MOBILE NUMBER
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
  const label = { fontFamily: font.bold, fontSize: kx.wide ? kx.s(15) : 13, color: colors.muted, marginBottom: 8 } as const;
  return (
    <Frame
      kx={kx}
      eyebrow="Here For A Hearing"
      title="Type Your Case Or Ticket Number"
      sub="It is on your summons, your notice of hearing or your traffic ticket. Spaces and dashes do not matter."
      onBack={onBack}
      primary={{ label: 'Check In', onPress: onDone, disabled: reference.trim().length < 4 || surname.trim().length < 2, busy }}
    >
      <Text style={label}>Case Or Ticket Number</Text>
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
      <Text style={[label, { marginTop: 18 }]}>Your Surname</Text>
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

function Ticket({ ticket, serviceName, notify, onDone, kx, court }: {
  ticket: WalkInTicket; serviceName: string; notify: Notify | null;
  onDone: () => void; kx: KioskScale;
  /** Set for a hearing in its own courtroom: the courtroom replaces the wait
      estimate. A shared line keeps the line's ticket, place and wait. */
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

  return (
    <ScrollView contentContainerStyle={{ padding: kx.wide ? kx.s(44) : 22, flexGrow: 1, justifyContent: 'center' }}>
      <View style={{ flexDirection: kx.wide ? 'row' : 'column', gap: 22, alignItems: 'stretch' }}>
        <View style={{
          flex: kx.wide ? kx.s(1) : undefined, backgroundColor: colors.dark, borderRadius: 28,
          padding: kx.wide ? kx.s(40) : 28, alignItems: 'center', ...shadow.hero,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Ionicons name="checkmark-circle" size={26} color={colors.accent} />
            <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(19) : 16, color: '#fff' }}>
              {court ? "You're Checked In" : "You're In The Line"}
            </Text>
          </View>

          <Text numberOfLines={1} adjustsFontSizeToFit style={{
            fontFamily: font.extra, fontSize: kx.wide ? kx.s(90) : 60, color: '#fff',
            letterSpacing: -2.6, marginTop: 18, alignSelf: 'stretch', textAlign: 'center',
          }}>
            {room ? room.room : ticket.ticket_number}
          </Text>
          {room ? (
            <Text style={{ fontFamily: font.bold, fontSize: kx.wide ? kx.s(20) : 16, color: 'rgba(255,255,255,.72)', marginTop: 6, textAlign: 'center' }}>
              {room.where.replace(`${room.room}, `, '')}
            </Text>
          ) : null}
          {!court && !!ticket.guest_name && (
            <Text style={{ fontFamily: font.bold, fontSize: kx.wide ? kx.s(22) : 17, color: 'rgba(255,255,255,.72)', marginTop: 6 }}>
              {ticket.guest_name}
            </Text>
          )}

          <View style={{ flexDirection: 'row', gap: kx.wide ? kx.s(54) : 34, marginTop: 26 }}>
            <View style={{ alignItems: 'center' }}>
              <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(34) : 26, color: '#fff' }}>
                {room ? room.matters_ahead : ticket.position}
              </Text>
              <Text style={{ fontFamily: font.semibold, fontSize: 12.5, color: 'rgba(255,255,255,.55)', marginTop: 3 }}>
                {room ? (room.matters_ahead === 1 ? 'Matter Ahead' : 'Matters Ahead') : 'Place In Line'}
              </Text>
            </View>
            <View style={{ alignItems: 'center' }}>
              <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(34) : 26, color: '#fff' }}>
                {room ? ticket.ticket_number : `~${wait} min`}
              </Text>
              <Text style={{ fontFamily: font.semibold, fontSize: 12.5, color: 'rgba(255,255,255,.55)', marginTop: 3 }}>
                {room ? 'Your Number Today' : 'Estimated Wait'}
              </Text>
            </View>
          </View>

          <Text style={{ fontFamily: font.semibold, fontSize: 13.5, color: 'rgba(255,255,255,.55)', marginTop: 22 }}>
            {serviceName}
          </Text>
        </View>

        <View style={{ flex: kx.wide ? kx.s(1) : undefined, justifyContent: 'center', gap: 16 }}>
          {ticket.triage_flag === 'possibly_urgent' && <UrgentNotice large={kx.wide} atHospital />}
          <Text style={{ fontFamily: font.extra, fontSize: kx.wide ? kx.s(32) : 24, color: colors.ink, letterSpacing: -0.6 }}>
            {room ? `Go To ${room.room} Now` : 'Keep This Number'}
          </Text>
          <Text style={{ fontFamily: font.semibold, fontSize: kx.wide ? kx.s(17) : 14.5, color: colors.muted, lineHeight: 24 }}>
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
            borderRadius: 18, padding: 18, alignItems: 'flex-start',
          }}>
            <Ionicons name="time-outline" size={20} color={colors.accent} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 13.5, color: colors.ink, lineHeight: 20 }}>
              {room
                ? 'If you have to step away, tell the courtroom clerk. A matter that is not answered may be stood down to later in the day.'
                : shared
                ? 'If you have to step away, tell the information desk. A number that is not answered when called may be moved to later in the day.'
                : "If you miss your call, go to the front desk — you won't lose your place straight away."}
            </Text>
          </View>

          <TouchableOpacity
            onPress={onDone}
            activeOpacity={0.9}
            accessibilityRole="button"
            accessibilityLabel="Done, next person"
            style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
              minHeight: 66, borderRadius: 20, backgroundColor: colors.accent,
            }}
          >
            <Ionicons name="refresh" size={20} color={colors.accentInk} />
            <Text style={{ fontFamily: font.extra, fontSize: 17, color: colors.accentInk }}>Done — Next Person</Text>
          </TouchableOpacity>

          <Text style={{ fontFamily: font.semibold, fontSize: 13, color: colors.muted, textAlign: 'center' }}>
            Returning to the start in {left}s
          </Text>
        </View>
      </View>
    </ScrollView>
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
      setError(caught instanceof Error ? caught.message : 'Could not check you in. See the front desk.');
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

  return (
    <SmsReady.Provider value={Boolean(smsStatus.data?.branch)}>
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.bg, paddingTop: topPad }}
    >
      <Chrome step={step} org={org} branch={branch} onHome={reset} withTriage={hasTriage} />

      {step === 'welcome' && (
        <Welcome org={org} branch={branch} kx={kx} onStart={() => setStep('choose')} />
      )}

      {step === 'choose' && (
        <Choose kx={kx} onBack={reset} court={courtHouse}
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
            total={healthcare ? 4 : 3}
            services={services}
            kx={kx}
            onBack={() => setStep('choose')}
            onPick={(id) => { setServiceId(id); setStep('confirm'); }}
          />
        )
      )}

      {step === 'confirm' && selected && (
        <Confirm svc={selected} kx={kx} total={hasTriage ? 4 : 3} onBack={() => setStep('service')}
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
          onDone={reset}
        />
      )}
    </KeyboardAvoidingView>
    </SmsReady.Provider>
  );
}
