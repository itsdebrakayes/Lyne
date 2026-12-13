/**
 * CourtCheckInScreen — "I'm at the courthouse", from the person's own phone.
 *
 * A court user is already on the day's list, so there is nothing to book and
 * no code to remember: the number on their summons, notice or traffic ticket
 * and their surname find the matter (POST /sessions/check-in-by-case). The
 * reply is an ordinary ticket, and the Ticket screen then says which courtroom,
 * where in the building, and how many matters are ahead.
 *
 * Nothing here says whether a number is listed: a wrong number and a wrong
 * surname get the same answer from the API, so the screen cannot be used to
 * find out who is in court today.
 */
import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Text, TouchableOpacity, View } from 'react-native';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import api from '../../lib/apiClient';
import { colors, font, shadow, sp } from '../../lib/theme';
import { useTopPad } from '../../lib/insets';
import { haptics } from '../../lib/haptics';
import Icon from '../../components/Icon';
import { Press } from '../../components/Press';
import { Field, Problem, c } from './SessionScreen';
import { RootStackParamList } from '../../navigation/AppNavigator';
import ScreenScroll from '../../components/ScreenScroll';

type Params = RouteProp<RootStackParamList, 'CourtCheckIn'>;

export default function CourtCheckInScreen() {
  const navigation = useNavigation<any>();
  const { params } = useRoute<Params>();
  const topPad = useTopPad(12);
  const queryClient = useQueryClient();
  const [reference, setReference] = useState('');
  const [surname, setSurname] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = reference.trim().length >= 4 && surname.trim().length >= 2;

  const checkIn = async () => {
    if (!ready || busy) return;
    setBusy(true); setError('');
    try {
      const res = await api.post<{ ticket: { id: string } }>('/sessions/check-in-by-case', {
        reference: reference.trim(), surname: surname.trim(),
      });
      haptics.success();
      queryClient.invalidateQueries({ queryKey: ['active-ticket'] });
      queryClient.invalidateQueries({ queryKey: ['my-sessions'] });
      navigation.replace('Ticket', { ticketId: res.ticket.id });
    } catch (caught) {
      haptics.error();
      setError(caught instanceof Error ? caught.message : 'Could not check you in. Ask at the courthouse.');
    } finally {
      setBusy(false);
    }
  };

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
            <Text style={{ fontFamily: font.extra, fontSize: 22, color: colors.ink, letterSpacing: -0.5 }}>Check in for court</Text>
            {params?.businessName ? (
              <Text numberOfLines={1} style={{ fontFamily: font.semibold, fontSize: 12.5, color: colors.muted, marginTop: 2 }}>{params.businessName}</Text>
            ) : null}
          </View>
        </View>

        <View style={[c.card, { gap: 14 }]}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <View style={{ width: 42, height: 42, borderRadius: 14, backgroundColor: colors.infoSoft, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="document" size={20} color={colors.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontFamily: font.extra, fontSize: 16, color: colors.ink, letterSpacing: -0.3 }}>You're at the courthouse</Text>
              <Text style={{ fontFamily: font.medium, fontSize: 13, lineHeight: 19, color: colors.muted, marginTop: 3 }}>
                Type the number on your summons, notice of hearing or traffic ticket. We tell you which courtroom to go to, and you are called when the court is ready.
              </Text>
            </View>
          </View>
          <Field label="Case or ticket number" value={reference} onChange={(v) => setReference(v.slice(0, 40))}
            placeholder="e.g. SU2026CV01234" autoCapitalize="characters" />
          <Field label="Your surname" value={surname} onChange={(v) => setSurname(v.slice(0, 60))}
            placeholder="As it appears on the list" autoCapitalize="words" />
          {error ? <Problem text={error} /> : null}
          <Press role="button" haptic label="Check in" disabled={!ready || busy} onPress={checkIn}
            style={[c.button, { backgroundColor: ready ? colors.dark : colors.fieldBg }]}>
            {busy ? <ActivityIndicator color="#fff" /> : (
              <Text style={[c.buttonText, { color: ready ? '#fff' : colors.faint }]}>Check in</Text>
            )}
          </Press>
        </View>

        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', marginTop: 18, paddingHorizontal: 4 }}>
          <Icon name="lock" size={15} color={colors.muted} />
          <Text style={{ flex: 1, fontFamily: font.medium, fontSize: 12, lineHeight: 18, color: colors.muted }}>
            Check in only once you are in the building, or online for a video hearing. Your number is called, never your name.
          </Text>
        </View>
      </ScreenScroll>
    </KeyboardAvoidingView>
  );
}
