/**
 * Rail — a row that scrolls sideways: chips, cards, a wide grid.
 *
 * React Native gives every ScrollView flexGrow 1. Inside a ScreenScroll, whose
 * content stretches to the screen, a sideways row would take the spare height
 * and push everything under it down the page. A rail is only as tall as its
 * row.
 */
import React from 'react';
import { ScrollView, ScrollViewProps } from 'react-native';

export default function Rail({ style, children, ...rest }: Omit<ScrollViewProps, 'horizontal'>) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} {...rest} style={[{ flexGrow: 0 }, style]}>
      {children}
    </ScrollView>
  );
}
