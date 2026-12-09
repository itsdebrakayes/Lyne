/**
 * ScreenScroll — the scroll view a whole phone screen sits in.
 *
 * It keeps two promises, so no screen ends in bare canvas:
 *
 * 1. The content is always at least as tall as the screen (flexGrow 1). A
 *    screen whose content is short gives the spare height to the part it marks
 *    with `flex: 1` (a card that stretches, a chart that grows, a calendar
 *    whose hours get taller) instead of stacking everything at the top.
 * 2. The room after the last item is what actually floats over it, and no
 *    more: the tab bar, a pinned footer that has been measured, or nothing but
 *    the home indicator and Android's buttons. It used to be guessed per screen
 *    (40, 56, 140, 148, 150, 190), so a screen with nothing over it could end
 *    in 150pt of empty canvas.
 *
 * A screen with a pinned footer measures it with useFooterRoom and passes the
 * height in; the footer itself sits at bottom 0 and pads for the device below.
 *
 * Mark the stretching part with flexGrow: 1, not flex: 1. flex: 1 also sets a
 * zero basis, so once the content is taller than the screen that part can be
 * squeezed below its own content. And a horizontal ScrollView placed directly
 * in here needs flexGrow: 0, because React Native gives every ScrollView
 * flexGrow 1 and a row of chips would otherwise take the spare height.
 */
import React, { useCallback, useState } from 'react';
import { LayoutChangeEvent, ScrollView, ScrollViewProps, StyleProp, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TAB_BAR_CLEARANCE, sp } from '../lib/theme';
import { useNavBarLift } from '../lib/insets';

/** What floats over the bottom of the screen. A number is a footer's measured height. */
export type ScreenBottom = 'tabBar' | 'nothing' | number;

/** The gap between the last item and whatever is below it. */
const END_GAP = sp.xl;

export function useScreenEnd(over: ScreenBottom): number {
  const { bottom } = useSafeAreaInsets();
  const lift = useNavBarLift();
  if (over === 'tabBar') return TAB_BAR_CLEARANCE + lift;
  if (over === 'nothing') return bottom + END_GAP;
  return over + END_GAP;
}

/** The height of a footer pinned at bottom 0, for ScreenScroll's `over`. */
export function useFooterRoom() {
  const [height, setHeight] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    setHeight((was) => (was === h ? was : h));
  }, []);
  return { height, onLayout };
}

type Props = Omit<ScrollViewProps, 'contentContainerStyle'> & {
  over: ScreenBottom;
  contentContainerStyle?: StyleProp<ViewStyle>;
  scrollRef?: React.Ref<ScrollView>;
};

export default function ScreenScroll({ over, contentContainerStyle, scrollRef, children, ...rest }: Props) {
  const end = useScreenEnd(over);
  return (
    <ScrollView
      ref={scrollRef}
      showsVerticalScrollIndicator={false}
      {...rest}
      contentContainerStyle={[contentContainerStyle, { flexGrow: 1, paddingBottom: end }]}
    >
      {children}
    </ScrollView>
  );
}
