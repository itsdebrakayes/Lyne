/**
 * The court half of a ticket (TicketScreen): where to go before the matter is
 * heard, and what happened once it has been.
 *
 * The room leads because it is the question people ask at the door. A video
 * sitting says so plainly, and shows its link only when the API sent one, which
 * it does only to the person holding the ticket.
 */
import React from 'react';
import { Linking, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, font, shadow } from '../lib/theme';
import type { CourtTicket } from '../lib/mobileData';

const placeOnly = (court: CourtTicket) => court.where.replace(`${court.room}, `, '').replace(court.room, '').trim();

export function CourtWhere({ court, status }: { court: CourtTicket; status: string }) {
  const called = status === 'called' || status === 'in_service';
  const video = court.hearing_mode !== 'in_person';
  const place = placeOnly(court);
  return (
    <View style={{
      backgroundColor: called ? colors.accent : colors.surface, borderRadius: 22, padding: 18, marginBottom: 14,
      ...shadow.card,
    }}>
      <Text style={{ fontFamily: font.bold, fontSize: 11, letterSpacing: 1, color: called ? 'rgba(255,255,255,.75)' : colors.muted }}>
        {status === 'in_service' ? 'BEING HEARD NOW' : called ? (court.shared_line ? 'NOW CALLING · HEAD TO' : 'NOW CALLING · GO IN NOW')
          : video ? 'YOUR HEARING' : court.shared_line ? 'YOUR LINE' : 'WHERE TO GO'}
      </Text>
      <Text style={{ fontFamily: font.extra, fontSize: 30, letterSpacing: -0.9, color: called ? '#fff' : colors.ink, marginTop: 6 }}>
        {court.room}
      </Text>
      {place ? (
        <Text style={{ fontFamily: font.semibold, fontSize: 14, color: called ? 'rgba(255,255,255,.85)' : colors.sub, marginTop: 3 }}>
          {place}
        </Text>
      ) : null}

      <View style={{ flexDirection: 'row', gap: 18, marginTop: 14, flexWrap: 'wrap' }}>
        <Fact light={called} label="Matter" value={court.reference} mono />
        {!called ? <Fact label={court.matters_ahead === 1 ? 'Matter ahead' : 'Matters ahead'} value={String(court.matters_ahead)} /> : null}
        {court.presiding ? <Fact light={called} label="Before" value={court.presiding} /> : null}
      </View>

      {video ? (
        <View style={{ marginTop: 14, gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 9, alignItems: 'flex-start' }}>
            <Ionicons name="videocam-outline" size={18} color={called ? '#fff' : colors.accent} />
            <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 13, lineHeight: 19, color: called ? '#fff' : colors.ink }}>
              {court.hearing_mode === 'remote'
                ? 'This sitting is by video. Be on the link before your matter is called; we tell you when you are nearly up.'
                : 'This sitting is in the courtroom and by video. Join the link if the court allowed you to attend remotely.'}
            </Text>
          </View>
          {court.meeting_url ? (
            <TouchableOpacity
              onPress={() => Linking.openURL(court.meeting_url as string)}
              accessibilityRole="link"
              accessibilityLabel="Join the video hearing"
              style={{
                minHeight: 50, borderRadius: 16, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center',
                backgroundColor: called ? '#fff' : colors.dark,
              }}
            >
              <Ionicons name="videocam" size={18} color={called ? colors.accent : '#fff'} />
              <Text style={{ fontFamily: font.extra, fontSize: 15, color: called ? colors.accent : '#fff' }}>Join the video hearing</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : called ? (
        <Text style={{ fontFamily: font.semibold, fontSize: 13, lineHeight: 19, color: '#fff', marginTop: 14 }}>
          {court.shared_line
            ? `${court.room} is ready for you. Head there now and tell the courtroom clerk your ticket number.`
            : `The court is ready for your matter. Go into ${court.room} now and tell the courtroom clerk your case number.`}
        </Text>
      ) : court.shared_line ? (
        <Text style={{ fontFamily: font.medium, fontSize: 12.5, lineHeight: 18, color: colors.muted, marginTop: 14 }}>
          Every courtroom calls from this one line, in the order people checked in. When one is ready for you, this screen tells you which courtroom to go to.
        </Text>
      ) : (
        <Text style={{ fontFamily: font.medium, fontSize: 12.5, lineHeight: 18, color: colors.muted, marginTop: 14 }}>
          Wait near {court.room}. Your matter is called by its number when the court is ready, and this screen changes the moment it is.
        </Text>
      )}
    </View>
  );
}

export function CourtOutcome({ court }: { court: CourtTicket }) {
  const o = court.outcome;
  if (!o) return null;
  const next = o.next_date_label;
  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: 22, padding: 18, marginTop: 16, ...shadow.card }}>
      <Text style={{ fontFamily: font.bold, fontSize: 11, letterSpacing: 1, color: colors.muted }}>
        {next ? 'YOUR NEXT DATE' : 'TODAY’S HEARING'}
      </Text>
      {next ? (
        <>
          <Text style={{ fontFamily: font.extra, fontSize: 24, letterSpacing: -0.6, color: colors.ink, marginTop: 6 }}>{next}</Text>
          <Text style={{ fontFamily: font.semibold, fontSize: 14.5, color: colors.sub, marginTop: 4 }}>
            {[o.next_time_label, o.next_where].filter(Boolean).join(' · ') || 'Time and courtroom to follow'}
          </Text>
        </>
      ) : (
        <Text style={{ fontFamily: font.extra, fontSize: 22, letterSpacing: -0.5, color: colors.ink, marginTop: 6 }}>{o.label}</Text>
      )}
      <View style={{ flexDirection: 'row', gap: 9, alignItems: 'flex-start', marginTop: 14, padding: 12, borderRadius: 14, backgroundColor: colors.surfaceAlt }}>
        <Ionicons name="document-text-outline" size={17} color={colors.accent} />
        <Text style={{ flex: 1, fontFamily: font.semibold, fontSize: 12.5, lineHeight: 18, color: colors.ink }}>
          {o.outcome === 'adjourned'
            ? `Matter ${court.reference} was adjourned${o.reason_label ? ` (${o.reason_label.toLowerCase()})` : ''}. Come back on the date above. It stays on this ticket, in your visit history.`
            : o.outcome === 'continued'
              ? `Matter ${court.reference} moves to its next stage${o.reason_label ? `: ${o.reason_label.toLowerCase()}` : ''}. Come back on the date above. It stays on this ticket, in your visit history.`
              : `Matter ${court.reference} was dealt with today. You do not need to come back for it.`}
        </Text>
      </View>
    </View>
  );
}

function Fact({ label, value, light = false, mono = false }: { label: string; value: string; light?: boolean; mono?: boolean }) {
  return (
    <View style={{ minWidth: 0 }}>
      <Text style={{ fontFamily: font.bold, fontSize: 10.5, letterSpacing: 0.6, color: light ? 'rgba(255,255,255,.7)' : colors.faint }}>
        {label.toUpperCase()}
      </Text>
      <Text numberOfLines={1} style={{
        fontFamily: font.extra, fontSize: 14.5, color: light ? '#fff' : colors.ink, marginTop: 2,
        letterSpacing: mono ? 0.6 : -0.2,
      }}>
        {value}
      </Text>
    </View>
  );
}
