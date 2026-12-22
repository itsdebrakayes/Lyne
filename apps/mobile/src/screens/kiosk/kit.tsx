/**
 * kit — the pieces every kiosk screen is drawn from.
 *
 * A kiosk stands upright. Everything on it is measured in one unit, a
 * hundred-and-eighth of its width (or a hundred-and-ninety-second of its
 * height, whichever is smaller), so the same drawing fills a floor stand, an
 * iPad and a computer window: in a wide window it keeps its shape, stands in
 * the middle and uses the full height. The design is the approved canvas of
 * 22 December 2026, in these same units.
 *
 * It is always light. It stands in a lit lobby, next to a lobby screen of the
 * same look, whatever the tablet's own appearance setting.
 */
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, Animated, Easing, Image, Platform, Pressable, Text, View, useWindowDimensions, type StyleProp, type TextProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import FitText from '../../components/FitText';
import { useSafeAreaInsets } from '../../lib/insets';
import { font } from '../../lib/theme';
import { useNow } from '../../lib/timing';
import type { KioskIcon } from '../../lib/kioskFlow';

export const K = {
  ink: '#0C1826',
  sub: '#5C6779',
  ground: '#F1F3F7',
  around: '#D5DBE5',
  tile: '#FFFFFF',
  blue: '#1B4B8F',
  deep: '#143A6E',
  soft: '#E6EDF8',
  key: '#E9EDF4',
  line: '#E2E7F0',
  onBlue: '#FFFFFF',
  onBlueSoft: 'rgba(255,255,255,.86)',
  /** Words that say something went wrong. */
  wrong: '#A62B25',
  wrongSoft: '#FDECEB',
} as const;

const Unit = createContext(10);
/** Turns the design's units into points. */
export const useUnit = () => {
  const one = useContext(Unit);
  return (n: number) => one * n;
};

const Edges = createContext({ top: 0, bottom: 0, width: 0 });
/** How wide the upright kiosk is, in points, from edge to edge. */
export const useStageWidth = () => useContext(Edges).width;

/** The upright kiosk, in the middle of whatever screen it is given. */
export function Stage({ children }: { children: React.ReactNode }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const w = width >= height ? height * 0.5625 : Math.min(width, height * 0.75);
  const one = Math.min(w / 108, height / 192);
  return (
    <Unit.Provider value={one}>
      <Edges.Provider value={{ top: insets.top, bottom: insets.bottom, width: w }}>
        <View style={{ flex: 1, alignItems: 'center', backgroundColor: K.around }}>
          <StatusBar hidden />
          <View style={{ flex: 1, width: w, backgroundColor: K.ground, overflow: 'hidden' }}>{children}</View>
        </View>
      </Edges.Provider>
    </Unit.Provider>
  );
}

/** One screen's outer margin, clear of a tablet's camera and home bar. */
export function Page({ gap, children }: { gap: number; children: React.ReactNode }) {
  const u = useUnit();
  const edges = useContext(Edges);
  return (
    <View style={{
      flex: 1, gap: u(gap), paddingHorizontal: u(6),
      paddingTop: Math.max(u(6), edges.top + u(2)), paddingBottom: Math.max(u(6), edges.bottom + u(1)),
    }}>
      {children}
    </View>
  );
}

let motionOff = false;
/** The device is set to reduce motion. Standby asks first, so later screens know from their first frame. */
export function useStill() {
  const [still, setStill] = useState(motionOff);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then((v) => { motionOff = v; setStill(v); }).catch(() => {});
  }, []);
  return still;
}

/** Slides up into place: the first screen's answer to the touch that woke the kiosk. */
export function Arrive({ on, after = 0, style, children }: { on: boolean; after?: number; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const u = useUnit();
  const [moves] = useState(on && !motionOff);
  const at = useRef(new Animated.Value(moves ? 0 : 1)).current;
  useEffect(() => {
    if (!moves) return;
    Animated.timing(at, { toValue: 1, duration: 500, delay: after, easing: Easing.bezier(0.16, 1, 0.3, 1), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [at, moves, after]);
  return (
    <Animated.View style={[style, { opacity: at, transform: [{ translateY: at.interpolate({ inputRange: [0, 1], outputRange: [u(5), 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

const WEIGHT = { semi: font.semibold, bold: font.bold, extra: font.extra } as const;
/* Manrope's own line is 1.37 of its size; a box shorter than that cuts the tail
   off a "g" on iOS and on the web. So one line of words always gets a box this
   tall, and gives back the difference in margin. */
const WHOLE = 1.4;

/** Words, sized in units. `lines` shrinks them to fit that many lines whole. */
export function T({ size, lh = 1.2, ls = 0, w = 'extra', color = K.ink, lines, align, mt = 0, mb = 0, style, children, ...rest }: {
  size: number; lh?: number; ls?: number; w?: keyof typeof WEIGHT; color?: string; lines?: number;
  align?: TextStyle['textAlign']; /** Space above and below, in units. */ mt?: number; mb?: number;
  style?: StyleProp<TextStyle>; children: React.ReactNode;
} & Omit<TextProps, 'style' | 'numberOfLines'>) {
  const u = useUnit();
  const px = u(size);
  const one = lines === 1;
  const room = one ? ((WHOLE - lh) / 2) * px : px * 0.16;
  const base: TextStyle = {
    fontFamily: WEIGHT[w], fontSize: px, letterSpacing: px * ls, color, textAlign: align,
    lineHeight: px * (one ? WHOLE : lh), marginTop: u(mt) - room, marginBottom: u(mb) - room, paddingVertical: one ? 0 : room,
  };
  return lines
    ? <FitText allowFontScaling={false} numberOfLines={lines} minimumFontScale={0.5} style={[base, style]} {...rest}>{children}</FitText>
    : <Text allowFontScaling={false} style={[base, style]} {...rest}>{children}</Text>;
}

/** A thing to touch. It gives a little under the finger. */
export function Touch({ label, onPress, disabled, dim, style, children }: {
  label: string; onPress: () => void; disabled?: boolean;
  /** Not ready yet: faded, still in its place. */
  dim?: boolean;
  style?: StyleProp<ViewStyle>; children: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed }) => [style, dim && { opacity: 0.4 }, pressed && { transform: [{ scale: 0.98 }] }]}
    >
      {children}
    </Pressable>
  );
}

const PATHS = {
  date: 'M4 6h16v14H4z M4 10.5h16 M8 3v4 M16 3v4 M9 15l2 2 4-4',
  card: 'M3 6h18v12H3z M3 10h18 M7 14.5h3',
  file: 'M6 3h8l4 4v14H6z M14 3v4h4 M9 12h6 M9 16h6',
  folder: 'M3 6h6l2 2h10v11H3z',
  ask: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z M9.6 9.4a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1.1.9-1.1 1.8 M12 16.6v.01',
  line: 'M5 8.2a1.9 1.9 0 1 0 0-3.8a1.9 1.9 0 0 0 0 3.8z M12 8.2a1.9 1.9 0 1 0 0-3.8a1.9 1.9 0 0 0 0 3.8z M19 8.2a1.9 1.9 0 1 0 0-3.8a1.9 1.9 0 0 0 0 3.8z M2.8 19.5v-6a2.2 2.2 0 0 1 4.4 0v6 M9.8 19.5v-6a2.2 2.2 0 0 1 4.4 0v6 M16.8 19.5v-6a2.2 2.2 0 0 1 4.4 0v6',
  text: 'M4 5h16v11H10l-4 4v-4H4z M8 9h8 M8 12h5',
  screen: 'M3 5h18v12H3z M8 21h8 M12 17v4',
  yes: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z M8 12.4l2.8 2.8L16 9.6',
  no: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z M9 9l6 6 M15 9l-6 6',
  next: 'M9 5l7 7-7 7',
  back: 'M15 5l-7 7 7 7',
  check: 'M5 12.5l4.5 4.5L19 7.5',
} satisfies Record<KioskIcon | 'text' | 'screen' | 'yes' | 'no' | 'next' | 'back' | 'check', string>;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size, color = K.blue, stroke = 1.6 }: { name: IconName; size: number; color?: string; stroke?: number }) {
  const u = useUnit();
  return (
    <Svg width={u(size)} height={u(size)} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d={PATHS[name]} stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

const LOGO_SHAPE = 900 / 344;
export function Logo({ height }: { height: number }) {
  const u = useUnit();
  return (
    <Image
      source={require('../../../assets/lyne-logo-dark.png')}
      accessibilityLabel="Lyne"
      resizeMode="contain"
      style={{ height: u(height), width: u(height) * LOGO_SHAPE }}
    />
  );
}

export const tileShadow = (u: (n: number) => number) => ({ boxShadow: `0px ${u(0.4)}px ${u(2.4)}px rgba(12,24,38,0.07)` });

/* ── the one big block: Tap To Begin, Still There?, Back Soon ─────────── */

/* iOS writes "10:52 AM" with a narrow space, which closes up at this size. */
const clock = (now: Date) => now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, '\u00a0');

/** The lobby screen's Now Calling block, standing on the kiosk. */
export function Block({ org, branch, foot, top, topSize, big, bigSize, children }: {
  org: string; branch: string; foot: string;
  top: string; topSize: number;
  /** Two lines, one or two words each. */
  big: readonly [string, string]; bigSize: number;
  children: React.ReactNode;
}) {
  const u = useUnit();
  const now = useNow(1000);
  return (
    <Page gap={5}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: u(4) }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size={6.2} lh={1.1} ls={-0.03} lines={2}>{org}</T>
          {!!branch && <T size={3.6} lh={1.1} w="semi" color={K.sub} lines={1} mt={0.8}>{branch}</T>}
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <T size={6.2} lh={1.1} ls={-0.03}>
            {clock(now)}
          </T>
          <T size={3} lh={1.1} w="semi" color={K.sub} mt={0.8}>
            {now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
          </T>
        </View>
      </View>

      <View style={{ flex: 1, minHeight: 0, borderRadius: u(4), boxShadow: `0px ${u(2.4)}px ${u(5.4)}px rgba(10,20,17,0.28)` }}>
        <LinearGradient
          colors={['#1F56A3', K.blue, K.deep]}
          locations={[0, 0.45, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{
            flex: 1, borderRadius: u(4), paddingTop: u(14), paddingBottom: u(12), paddingHorizontal: u(4),
            alignItems: 'center', justifyContent: 'space-between',
          }}
        >
          <T size={topSize} lh={1} ls={-0.045} color={K.onBlue} align="center" lines={1} style={{ alignSelf: 'stretch', fontVariant: ['tabular-nums'] }}>{top}</T>
          <View accessible accessibilityRole="header" accessibilityLabel={big.join(' ')} style={{ alignSelf: 'stretch' }}>
            {big.map((words) => (
              <T key={words} size={bigSize} lh={0.94} ls={-0.05} color={K.onBlue} align="center" lines={1}>{words}</T>
            ))}
          </View>
          {children}
        </LinearGradient>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: u(4) }}>
        <T size={3.4} w="semi" color={K.sub} lines={1} style={{ flex: 1 }}>{foot}</T>
        <Logo height={6.4} />
      </View>
    </Page>
  );
}

/* ── typing ────────────────────────────────────────────────────────────── */

export type KeyboardKind = 'number and letters' | 'letters' | 'digits';
type KeyDef = { label: string; says: string; grow: number; press: string | 'delete'; small?: boolean } | null;

const letter = (c: string): KeyDef => ({ label: c, says: c, grow: 1, press: c });
const del = (grow: number): KeyDef => ({ label: 'Delete', says: 'Delete the last one', grow, press: 'delete', small: true });
const space: KeyDef = { label: 'Space', says: 'Space', grow: 6, press: ' ', small: true };
const rowOf = (t: string) => [...t].map(letter);
const LETTERS: KeyDef[][] = [rowOf('QWERTYUIOP'), rowOf('ASDFGHJKL'), [...rowOf('ZXCVBNM'), del(2.4)]];
const KEYBOARDS: Record<KeyboardKind, KeyDef[][]> = {
  'number and letters': [rowOf('1234567890'), ...LETTERS],
  letters: [...LETTERS, [letter("'"), letter('-'), space]],
  digits: [rowOf('123'), rowOf('456'), rowOf('789'), [null, letter('0'), del(1)]],
};
const KEYS_TYPED: Record<KeyboardKind, RegExp> = {
  'number and letters': /^[a-z0-9]$/i, letters: /^[a-z' -]$/i, digits: /^[0-9]$/,
};

/** The kiosk's own keys, always in the same place, with nothing to raise or hide.
    On a kiosk computer a keyboard plugged into it types as well. */
export function Keys({ kind, onKey, onDelete, onEnter }: {
  kind: KeyboardKind; onKey: (c: string) => void; onDelete: () => void; onEnter: () => void;
}) {
  const u = useUnit();
  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const typed = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Backspace') onDelete();
      else if (e.key === 'Enter') { if (!e.repeat) onEnter(); } else if (KEYS_TYPED[kind].test(e.key)) onKey(e.key.toUpperCase());
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', typed, true);
    return () => window.removeEventListener('keydown', typed, true);
  });
  const tall = kind === 'digits' ? 14.4 : 12;
  return (
    <View style={{ gap: u(1.2), flexShrink: 1, minHeight: 0 }}>
      {KEYBOARDS[kind].map((row, r) => (
        <View key={r} style={{ height: u(tall), flexShrink: 1, minHeight: u(9), flexDirection: 'row', gap: u(1.2), paddingHorizontal: row.length === 9 ? '5%' : 0 }}>
          {row.map((k, i) => (k ? (
            <Pressable
              key={k.label}
              onPress={() => (k.press === 'delete' ? onDelete() : onKey(k.press))}
              accessibilityRole="button"
              accessibilityLabel={k.says}
              style={({ pressed }) => ({
                flexGrow: k.grow, flexShrink: 1, flexBasis: 0, minWidth: 0, borderRadius: u(1.8),
                alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? '#D3DBE8' : K.key,
              })}
            >
              <T size={k.small ? 2.67 : 4.3} w="bold">{k.label}</T>
            </Pressable>
          ) : <View key={`gap${i}`} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0 }} />))}
        </View>
      ))}
    </View>
  );
}
