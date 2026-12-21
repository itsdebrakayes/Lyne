import React, { useLayoutEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, useWindowDimensions, type TextProps } from 'react-native';

/**
 * Text that shrinks to fit its lines rather than being cut short, on every
 * platform. Use it wherever a title must be read whole: an organisation's name,
 * a line's name, a wait.
 *
 * React Native's own adjustsFontSizeToFit does this on iOS and Android only.
 * React Native Web ignores it and ends the line with "…", which cut the
 * kiosk's titles short ("Tax Administratio…") in the web build Lyne Station
 * runs. On the web this measures the text after layout and steps the size
 * down until it fits, no smaller than minimumFontScale.
 */
export default function FitText(props: TextProps) {
  if (Platform.OS !== 'web') return <Text {...props} adjustsFontSizeToFit />;
  return <WebFitText {...props} />;
}

function WebFitText({ style, numberOfLines = 1, minimumFontScale = 0.5, children, ...rest }: TextProps) {
  const ref = useRef<HTMLElement | null>(null);
  const window = useWindowDimensions();
  const flat = StyleSheet.flatten(style) ?? {};
  const fontSize = typeof flat.fontSize === 'number' ? flat.fontSize : 14;
  const lineHeight = typeof flat.lineHeight === 'number' ? flat.lineHeight : undefined;

  /* A new text, size or window starts again from full size. */
  const words = React.Children.toArray(children).filter((c) => typeof c === 'string' || typeof c === 'number').join('');
  const measureKey = `${words}|${fontSize}|${window.width}x${window.height}`;
  const [fitted, setFitted] = useState({ key: measureKey, scale: 1 });
  const scale = fitted.key === measureKey ? fitted.scale : 1;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || scale <= minimumFontScale) return;
    const wide = el.scrollWidth - el.clientWidth > 1;
    /* Letters can stand a few pixels above or below a tight line height; only a whole hidden line is too tall. */
    const css = getComputedStyle(el);
    const line = parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.2;
    const tall = numberOfLines > 1 && el.scrollHeight - el.clientHeight > line / 2;
    if (!wide && !tall) return;
    const step = Math.min(wide ? el.clientWidth / el.scrollWidth : 1, tall ? 0.92 : 1, 0.98);
    setFitted({ key: measureKey, scale: Math.max(minimumFontScale, scale * step) });
  });

  return (
    <Text
      ref={ref as never}
      {...rest}
      numberOfLines={numberOfLines}
      style={[style, scale < 1 && { fontSize: fontSize * scale, ...(lineHeight ? { lineHeight: lineHeight * scale } : null) }]}
    >
      {children}
    </Text>
  );
}
