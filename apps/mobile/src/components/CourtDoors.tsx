/**
 * CourtDoors — the two ways into a court on Lyne, on every court page.
 *
 * A court user does not choose a time or join a courtroom's line: the court
 * set the date and listed the matter. So a court page offers what they can
 * actually do. On the day, check in with the case number. Before it, follow
 * the date to see the courtroom and the usual wait, and be reminded.
 */
import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { colors, font, shadow } from '../lib/theme';

export default function CourtDoors({ businessId, businessName, style }: {
  businessId: string;
  businessName?: string;
  style?: object;
}) {
  const nav = useNavigation<any>();
  return (
    <View style={[{ gap: 10 }, style]}>
      <TouchableOpacity
        activeOpacity={0.88}
        onPress={() => nav.navigate('CourtCheckIn', { businessId, businessName })}
        accessibilityRole="button"
        accessibilityLabel="At the courthouse. Check in with your case or ticket number."
        style={{ flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.dark, borderRadius: 22, padding: 18, ...shadow.card }}
      >
        <View style={{ width: 46, height: 46, borderRadius: 15, backgroundColor: 'rgba(255,255,255,.12)', alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="document-text-outline" size={22} color="#fff" />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontFamily: font.extra, fontSize: 16, color: '#fff', letterSpacing: -0.3 }}>At the courthouse?</Text>
          <Text style={{ fontFamily: font.medium, fontSize: 12.5, lineHeight: 18, color: 'rgba(255,255,255,.7)', marginTop: 3 }}>
            Check in with your case or ticket number and we tell you which courtroom to go to.
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color="rgba(255,255,255,.7)" />
      </TouchableOpacity>

      <TouchableOpacity
        activeOpacity={0.88}
        onPress={() => nav.navigate('CourtDate', { businessId, businessName })}
        accessibilityRole="button"
        accessibilityLabel="Court date coming up. See your courtroom and the usual wait, and get reminders."
        style={{ flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.surface, borderRadius: 22, padding: 18, ...shadow.card }}
      >
        <View style={{ width: 46, height: 46, borderRadius: 15, backgroundColor: colors.infoSoft, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="calendar-outline" size={22} color={colors.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontFamily: font.extra, fontSize: 16, color: colors.ink, letterSpacing: -0.3 }}>Court date coming up?</Text>
          <Text style={{ fontFamily: font.medium, fontSize: 12.5, lineHeight: 18, color: colors.muted, marginTop: 3 }}>
            See your courtroom and how long matters there usually wait. We remind you and keep you posted on the day.
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.chevron} />
      </TouchableOpacity>
    </View>
  );
}
