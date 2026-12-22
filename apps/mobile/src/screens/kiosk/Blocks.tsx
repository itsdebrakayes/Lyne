/**
 * Blocks — the three screens that are one blue block: the kiosk waiting for
 * somebody, asking whether they are still there, and saying it has lost its
 * connection.
 */
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, Pressable, View } from 'react-native';
import { useInterval } from '../../lib/timing';
import { Block, K, Stage, T, Touch, useStill, useUnit } from './kit';

/** Two rings leaving the button, half a second apart, so the screen moves when nobody is at it. */
function Rings() {
  const u = useUnit();
  const rings = [useRef(new Animated.Value(0)).current, useRef(new Animated.Value(0)).current];
  const still = useStill();
  useEffect(() => {
    if (still) return undefined;
    const useNativeDriver = Platform.OS !== 'web';
    const spread = Animated.loop(Animated.stagger(500, rings.map((ring) => Animated.sequence([
      Animated.timing(ring, { toValue: 1, duration: 1820, easing: Easing.bezier(0.2, 0.6, 0.3, 1), useNativeDriver }),
      Animated.delay(780),
      Animated.timing(ring, { toValue: 0, duration: 0, useNativeDriver }),
    ]))));
    spread.start();
    return () => spread.stop();
  }, [still]);
  if (still) return null;
  return rings.map((ring, i) => (
    <Animated.View key={i} pointerEvents="none" style={{
      position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: u(99), borderWidth: u(0.7), borderColor: K.onBlue,
      opacity: ring.interpolate({ inputRange: [0, 0.001, 1], outputRange: [0, 0.7, 0] }),
      transform: [
        { scaleX: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 1.12] }) },
        { scaleY: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 1.75] }) },
      ],
    }} />
  ));
}

function Pill({ words }: { words: string }) {
  const u = useUnit();
  return (
    <View style={{ maxWidth: '100%' }}>
      <Rings />
      <View style={{ backgroundColor: K.onBlue, borderRadius: u(99), paddingVertical: u(3.6), paddingHorizontal: u(5.6) }}>
        <T size={5.2} ls={-0.02} color={K.deep} align="center" lines={1}>{words}</T>
      </View>
    </View>
  );
}

/** The kiosk with nobody at it. The whole screen is the button. */
export function Standby({ org, branch, listOnly, onBegin }: {
  org: string; branch: string;
  /** A court with nothing to walk up to: there are no numbers to give. */
  listOnly: boolean; onBegin: () => void;
}) {
  const offer = listOnly ? 'Check In Here' : 'Check In Or Get A Number';
  return (
    <Pressable onPress={onBegin} accessibilityRole="button" accessibilityLabel={`Welcome to ${org}. Tap to begin. ${offer}.`} style={{ flex: 1 }}>
      <Block org={org} branch={branch} foot="Touch Anywhere On The Screen" top="Welcome" topSize={15} big={['Tap To', 'Begin']} bigSize={27}>
        <Pill words={offer} />
      </Block>
    </Pressable>
  );
}

/** Nobody has touched a half-finished check-in for a minute. It covers what was
    typed, so the next person at the kiosk never sees it. */
export function StillThere({ org, branch, left, onStay, onLeave }: {
  org: string; branch: string; left: number; onStay: () => void; onLeave: () => void;
}) {
  const u = useUnit();
  const answer = { height: u(18), borderRadius: u(99), alignItems: 'center', justifyContent: 'center' } as const;
  return (
    <Block org={org} branch={branch} foot="We Keep Your Place Until Then" top={`Clears In ${left} ${left === 1 ? 'Second' : 'Seconds'}`} topSize={7.6} big={['Still', 'There?']} bigSize={25}>
      <View style={{ alignSelf: 'stretch', paddingHorizontal: u(3), gap: u(3) }}>
        <Touch label="Keep going" onPress={onStay} style={[answer, { backgroundColor: K.onBlue }]}>
          <T size={7} ls={-0.03} color={K.deep} lines={1}>Keep Going</T>
        </Touch>
        <Touch label="I'm finished. Start over." onPress={onLeave} style={[answer, { borderWidth: u(0.4), borderColor: 'rgba(255,255,255,.6)' }]}>
          <T size={7} ls={-0.03} color={K.onBlue} lines={1}>I'm Finished</T>
        </Touch>
      </View>
    </Block>
  );
}

const RETRY_MS = 15_000;

/** The kiosk cannot reach Lyne. It says so at the size of the lobby and keeps
    trying by itself: nobody stands at a kiosk to press a button for it. */
export function BackSoon({ org = 'Lyne', branch = '', help = 'a member of staff', onRetry }: {
  org?: string; branch?: string; help?: string; onRetry?: () => void;
}) {
  useInterval(() => onRetry?.(), onRetry ? RETRY_MS : null);
  const who = help.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return (
    <Block org={org} branch={branch} foot="Reconnecting By Itself" top="No Connection" topSize={7.6} big={['Back', 'Soon']} bigSize={27}>
      <T size={5.6} ls={-0.03} color={K.onBlue} align="center" lines={1} style={{ alignSelf: 'stretch' }}>{`Please See ${who}`}</T>
    </Block>
  );
}

/** The same, before the kiosk knows where it is (the app or the page has only just opened). */
export function KioskUnreachable({ onRetry }: { onRetry: () => void }) {
  return <Stage><BackSoon onRetry={onRetry} /></Stage>;
}
