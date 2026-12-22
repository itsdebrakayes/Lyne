/**
 * TriageQuestions — a department's yes/no questions, asked when joining.
 *
 * The list on the phone's join screen; the kiosk asks them one to a screen and
 * shares the types and the payload. Answering never
 * changes the line or the place in it. A "yes" to a red-flag question tags the
 * ticket "possibly urgent" for staff to review, and the person is told to go
 * to the triage desk now rather than wait (see UrgentNotice). The wording never
 * diagnoses: it is a prompt for a clinician, not a decision.
 */
import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, font } from '../lib/theme';

export interface TriageQuestion {
  id: string;
  question: string;
  detail?: string | null;
  red_flag: boolean;
}

export type TriageAnswers = Record<string, boolean>;

export const triageComplete = (questions: TriageQuestion[], answers: TriageAnswers) =>
  questions.every((q) => typeof answers[q.id] === 'boolean');

export const triageRedFlag = (questions: TriageQuestion[], answers: TriageAnswers) =>
  questions.some((q) => q.red_flag && answers[q.id] === true);

export const triagePayload = (questions: TriageQuestion[], answers: TriageAnswers) =>
  questions.map((q) => ({ question_id: q.id, answer: answers[q.id] === true }));

export function TriageQuestions({ questions, answers, onChange, onDark = false }: {
  questions: TriageQuestion[];
  answers: TriageAnswers;
  onChange: (next: TriageAnswers) => void;
  onDark?: boolean;
}) {
  const ink = onDark ? '#fff' : colors.ink;
  const sub = onDark ? 'rgba(255,255,255,.65)' : colors.muted;
  return (
    <View style={{ gap: 10 }}>
      {questions.map((q) => {
        const value = answers[q.id];
        const choice = (v: boolean) => (
          <TouchableOpacity
            key={String(v)}
            onPress={() => onChange({ ...answers, [q.id]: v })}
            accessibilityRole="radio"
            accessibilityState={{ selected: value === v }}
            accessibilityLabel={`${v ? 'Yes' : 'No'}: ${q.question}`}
            activeOpacity={0.85}
            style={{
              minWidth: 76, minHeight: 44, borderRadius: 14, paddingHorizontal: 16,
              alignItems: 'center', justifyContent: 'center', borderWidth: value === v ? 2 : 1,
              borderColor: value === v ? (v && q.red_flag ? colors.danger : colors.accent) : (onDark ? 'rgba(255,255,255,.25)' : colors.border),
              backgroundColor: value === v ? (v && q.red_flag ? 'rgba(220,38,38,.12)' : (onDark ? 'rgba(255,255,255,.12)' : colors.surfaceAlt)) : 'transparent',
            }}
          >
            <Text style={{ fontFamily: font.extra, fontSize: 15, color: ink }}>{v ? 'Yes' : 'No'}</Text>
          </TouchableOpacity>
        );
        return (
          <View key={q.id} style={{
            flexDirection: 'column', alignItems: 'stretch', gap: 10,
            paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: onDark ? 'rgba(255,255,255,.12)' : colors.borderSoft,
          }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontFamily: font.bold, fontSize: 15, color: ink, lineHeight: 21 }}>{q.question}</Text>
              {q.detail ? <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: sub, marginTop: 2 }}>{q.detail}</Text> : null}
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>{choice(true)}{choice(false)}</View>
          </View>
        );
      })}
    </View>
  );
}

/** Shown when any red-flag answer is yes: on the join screen, the ticket,
 *  and Home's in-line card (compact). The kiosk's own is screens/kiosk/Ticket. */
export function UrgentNotice({ compact = false }: {
  /** One short paragraph, for Home. */
  compact?: boolean;
}) {
  const body = compact
    ? 'Your place is being kept, but please tell a member of staff your symptoms right away. Life-threatening emergency? Call 911.'
    : 'You have joined the line and your place is being kept. Because of what you told us, please do not simply wait: tell a member of staff your symptoms right away. When you arrive, go straight to the desk rather than the waiting room. If this is a life-threatening emergency and you are not at the hospital yet, call 911.';
  return (
    <View accessibilityRole="alert" style={{
      flexDirection: 'row', gap: compact ? 10 : 12, alignItems: 'flex-start', borderRadius: compact ? 14 : 18, padding: compact ? 11 : 14,
      backgroundColor: 'rgba(220,38,38,.10)', borderWidth: 1, borderColor: 'rgba(220,38,38,.45)',
    }}>
      <Ionicons name="alert-circle" size={compact ? 18 : 22} color={colors.danger} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: font.extra, fontSize: compact ? 13.5 : 16, color: colors.danger }}>
          We recommend you go to the triage desk now
        </Text>
        <Text style={{ fontFamily: font.semibold, fontSize: compact ? 12 : 13.5, color: colors.ink, lineHeight: compact ? 16.5 : 19, marginTop: compact ? 3 : 4 }}>
          {body}
        </Text>
      </View>
    </View>
  );
}
