/**
 * ChangingText — a title that says one thing, then a few seconds later another.
 *
 * Lyne is one app for agencies, courts, hospitals and banks, so no single noun
 * is right for a title that covers them all. This turns through them. The words
 * come from lib/placeKinds.
 *
 * It rests while its screen is not in front, and does not turn at all under
 * Reduce Motion: `still` is what it says then.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { StyleProp, Text, TextStyle, View, ViewStyle } from 'react-native';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useIsFocused } from '@react-navigation/native';
import { duration, easing, useReducedMotion } from '../lib/motion';
import { useInterval } from '../lib/timing';

const EVERY_MS = 3200;

export default function ChangingText({ phrases, prefix, still, style, containerStyle }: {
  phrases: string[];
  /** Stays put while the words after it change: "Search ". */
  prefix?: string;
  still?: string;
  style?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const focused = useIsFocused();
  const reduced = useReducedMotion();
  const [turn, setTurn] = useState(0);
  /* 0 = in place, -1 = gone upwards, 1 = waiting below. */
  const at = useSharedValue(0);
  const next = useCallback(() => setTurn(n => n + 1), []);

  useInterval(() => {
    at.value = withTiming(-1, { duration: duration.quick, easing: easing.exit }, () => {
      at.value = 1;
      runOnJS(next)();
    });
  }, focused && !reduced && phrases.length > 1 ? EVERY_MS : null);

  /* The new words arrive only once they are the ones drawn. */
  useEffect(() => {
    if (turn > 0) at.value = withTiming(0, { duration: duration.base, easing: easing.enter });
  }, [turn, at]);

  const moving = useAnimatedStyle(() => ({
    opacity: 1 - Math.abs(at.value),
    transform: [{ translateY: at.value * 8 }],
  }));

  const words = reduced && phrases.length > 1 && still ? still : phrases[turn % phrases.length];

  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', overflow: 'hidden' }, containerStyle]}>
      {!!prefix && <Text style={style}>{prefix}</Text>}
      <Animated.Text
        numberOfLines={1}
        style={[style, { flexShrink: 1 }, moving]}
      >
        {words}
      </Animated.Text>
    </View>
  );
}
