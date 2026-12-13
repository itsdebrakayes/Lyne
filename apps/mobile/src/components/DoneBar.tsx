/**
 * DoneBar — the way out of a flow that has just finished.
 *
 * Booking a session place or scheduling a Line Helper is several screens deep.
 * Once it is done, the only way home was the back button, which walked the
 * person back through every screen they had just completed and felt like
 * undoing it. This is the exit: "Done" goes straight to Home and clears those
 * screens off the stack, and an edit action sits beside it for the one thing
 * people want after confirming something, which is to change it.
 *
 * Done counts down and fires on its own, so someone who books and puts the
 * phone in their pocket comes back to Home rather than to a finished form.
 * The countdown stops while the screen is not in front, and for good once the
 * edit action is pressed.
 *
 * useGoHome() is exported for the screen's own back arrow and Android's
 * hardware back, so every way out of a finished flow lands in the same place.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { BackHandler, LayoutChangeEvent, Text, View } from 'react-native';
import { CommonActions, StackActions, useIsFocused, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, font, radius } from '../lib/theme';
import { Press } from './Press';
import { useInterval } from '../lib/timing';

/** Home, with everything behind it cleared, so Back cannot replay the flow. */
export function useGoHome() {
  const navigation = useNavigation<any>();
  return useCallback(() => {
    navigation.dispatch(CommonActions.reset({ index: 0, routes: [{ name: 'Main', params: { screen: 'Home' } }] }));
  }, [navigation]);
}

/** The screens of planning a visit, from the first choice to the scheduled helper. */
const PLANNING = ['Plan', 'BusyTimes', 'WeekPlanner', 'LineHelper', 'HelperHold'];

/**
 * Out of planning altogether, back to wherever it was started from (Home, or the
 * branch that offered "Later"). Back only steps one screen, and planning is
 * three or four deep, so changing your mind meant tapping back through every
 * screen you had just used.
 */
export function useLeavePlanning() {
  const navigation = useNavigation<any>();
  const goHome = useGoHome();
  return useCallback(() => {
    const state = navigation.getState();
    const first = state.routes.findIndex((r: { name: string }) => PLANNING.includes(r.name));
    if (first <= 0) { goHome(); return; }
    navigation.dispatch(StackActions.pop(state.index - first + 1));
  }, [navigation, goHome]);
}

/** While `active`, Android's hardware back goes Home instead of back a step. */
export function useBackGoesHome(active: boolean) {
  const goHome = useGoHome();
  const focused = useIsFocused();
  useEffect(() => {
    if (!active || !focused) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { goHome(); return true; });
    return () => sub.remove();
  }, [active, focused, goHome]);
}

/**
 * Pinned to the bottom of the screen: the screen above it scrolls, the way out
 * does not. Put it after the ScreenScroll and hand its height over with
 * useFooterRoom: `<DoneBar onLayout={footer.onLayout} />`, `over={footer.height}`.
 */
export default function DoneBar({ seconds = 30, editLabel, onEdit, note, onLayout }: {
  /** How long before it goes Home on its own. */
  seconds?: number;
  /** The change action, e.g. "Change Or Cancel". Omitted, only Done shows. */
  editLabel?: string;
  onEdit?: () => void;
  /** One line above the buttons, e.g. where to find this again. */
  note?: string;
  /** useFooterRoom's onLayout, so the screen above leaves exactly this much room. */
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const goHome = useGoHome();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const [left, setLeft] = useState(seconds);
  const [stopped, setStopped] = useState(false);

  useInterval(() => setLeft((s) => s - 1), focused && !stopped ? 1000 : null);

  useEffect(() => {
    if (left <= 0 && !stopped) goHome();
  }, [left, stopped, goHome]);

  return (
    <View onLayout={onLayout} style={{
      position: 'absolute', left: 0, right: 0, bottom: 0, gap: 10,
      paddingHorizontal: 20, paddingTop: 14, paddingBottom: Math.max(insets.bottom, 12) + 4,
      backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.borderSoft,
    }}>
      {note ? (
        <Text style={{ fontFamily: font.medium, fontSize: 12.5, color: colors.muted, textAlign: 'center', lineHeight: 18 }}>{note}</Text>
      ) : null}
      <Press role="button" haptic label={`Done. Back to Home${stopped ? '' : ` in ${left} seconds`}`} onPress={goHome}
        style={{ height: 56, borderRadius: radius.xl, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontFamily: font.extra, fontSize: 15.5, color: '#fff' }}>Done</Text>
        {!stopped ? (
          <Text style={{ fontFamily: font.semibold, fontSize: 11.5, color: 'rgba(255,255,255,.75)', marginTop: 2, fontVariant: ['tabular-nums'] }}>
            Back to Home in {Math.max(0, left)}s
          </Text>
        ) : null}
      </Press>
      {editLabel && onEdit ? (
        <Press role="button" label={editLabel} onPress={() => { setStopped(true); onEdit(); }}
          style={{ height: 50, borderRadius: radius.xl, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontFamily: font.extra, fontSize: 14.5, color: colors.accent }}>{editLabel}</Text>
        </Press>
      ) : null}
    </View>
  );
}
