/**
 * CourtDoors — the two ways into a court on Lyne, on every court page.
 *
 * A court user does not choose a time or join a courtroom's line: the court
 * set the date and listed the matter. So a court page offers what they can
 * actually do. On the day, check in with the case number. Before it, follow
 * the date to see the courtroom and the usual wait, and be reminded.
 *
 * Each door is a full card: what it is for, what happens step by step, and the
 * action at its foot. With `fill`, the two share the height left on the screen
 * (the court's own page, where they are the whole offer); without it they take
 * their natural height inside a longer page.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { colors, font, radius, shadow, sp, type } from '../lib/theme';
import { Press } from './Press';

type Door = {
  eyebrow: string;
  title: string;
  lead: string;
  steps: string[];
  action: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  dark: boolean;
  onPress: () => void;
};

export default function CourtDoors({ businessId, businessName, fill, style }: {
  businessId: string;
  businessName?: string;
  fill?: boolean;
  style?: object;
}) {
  const nav = useNavigation<any>();
  const doors: Door[] = [
    {
      eyebrow: 'On the day',
      title: 'At the courthouse?',
      lead: 'Check in from your phone and we tell you which courtroom to go to.',
      steps: [
        'Enter the number on your summons, notice or ticket, and your surname',
        'We find your matter on today’s list',
        'See your courtroom and how many matters are ahead of yours',
      ],
      action: 'Check in',
      icon: 'document-text-outline',
      label: 'At the courthouse. Check in with your case or ticket number and we tell you which courtroom to go to.',
      dark: true,
      onPress: () => nav.navigate('CourtCheckIn', { businessId, businessName }),
    },
    {
      eyebrow: 'Before the day',
      title: 'Court date coming up?',
      lead: 'Follow your date and we keep you posted until you are called.',
      steps: [
        'Your courtroom and the time the court sits',
        'How long matters there have waited lately',
        'A reminder the evening before and that morning',
      ],
      action: 'Follow my date',
      icon: 'calendar-outline',
      label: 'Court date coming up. See your courtroom and the usual wait, and get reminders.',
      dark: false,
      onPress: () => nav.navigate('CourtDate', { businessId, businessName }),
    },
  ];

  return (
    <View style={[{ gap: sp.m }, fill ? { flexGrow: 1 } : null, style]}>
      {doors.map((d) => {
        const ink = d.dark ? colors.onDark : colors.ink;
        const soft = d.dark ? 'rgba(255,255,255,.72)' : colors.sub;
        return (
          <Press
            key={d.title}
            label={d.label}
            weight="firm"
            onPress={d.onPress}
            style={{
              flexGrow: fill ? 1 : 0,
              backgroundColor: d.dark ? colors.dark : colors.surface,
              borderRadius: radius.xxl, padding: sp.xl,
              borderWidth: d.dark ? 0 : 1, borderColor: colors.border,
              ...shadow.card,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: sp.m }}>
              <View style={{
                width: 52, height: 52, borderRadius: radius.l,
                backgroundColor: d.dark ? 'rgba(255,255,255,.12)' : colors.infoSoft,
                alignItems: 'center', justifyContent: 'center',
              }}>
                <Ionicons name={d.icon} size={26} color={d.dark ? colors.onDark : colors.accent} />
              </View>
              <Text style={{ ...type.overline, color: d.dark ? colors.accentOnDark : colors.accent }}>{d.eyebrow}</Text>
            </View>

            <Text style={{ ...type.title, color: ink, marginTop: sp.l }}>{d.title}</Text>
            <Text style={{ ...type.body, fontSize: 16, lineHeight: 23, color: soft, marginTop: sp.s }}>{d.lead}</Text>

            <View style={{ gap: sp.m, marginTop: sp.xl }}>
              {d.steps.map((s, i) => (
                <View key={s} style={{ flexDirection: 'row', gap: sp.m, alignItems: 'flex-start' }}>
                  <View style={{
                    width: 26, height: 26, borderRadius: 13, marginTop: -1,
                    backgroundColor: d.dark ? 'rgba(255,255,255,.14)' : colors.surfaceAlt,
                    alignItems: 'center', justifyContent: 'center',
                  }}>
                    <Text style={{ fontFamily: font.extra, fontSize: 13, color: d.dark ? colors.onDark : colors.accent }}>{i + 1}</Text>
                  </View>
                  <Text style={{ flex: 1, ...type.body, color: ink }}>{s}</Text>
                </View>
              ))}
            </View>

            <View style={{ flexGrow: 1, minHeight: sp.xl }} />

            <View style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              minHeight: 54, borderRadius: radius.l, paddingLeft: sp.xl, paddingRight: sp.s,
              backgroundColor: d.dark ? colors.onDark : colors.accent,
            }}>
              <Text style={{ fontFamily: font.extra, fontSize: 16, color: d.dark ? colors.dark : colors.accentInk }}>{d.action}</Text>
              <View style={{
                width: 38, height: 38, borderRadius: 19,
                backgroundColor: d.dark ? colors.dark : 'rgba(255,255,255,.18)',
                alignItems: 'center', justifyContent: 'center',
              }}>
                <Ionicons name="arrow-forward" size={19} color={colors.onDark} />
              </View>
            </View>
          </Press>
        );
      })}
    </View>
  );
}
