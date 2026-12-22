/**
 * Asking — one question to a screen. What was chosen stays in blue at the top;
 * the question, the answer and the keys share the white panel under it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Platform, View } from 'react-native';
import { Icon, K, Keys, T, Touch, tileShadow, useUnit, type IconName, type KeyboardKind } from './kit';

/** The tile that was touched, kept in sight until the ticket. */
export function Kept({ icon, title, note }: { icon: IconName; title: string; note: string }) {
  const u = useUnit();
  return (
    <View style={{
      minHeight: u(24), borderRadius: u(4), backgroundColor: K.blue, paddingVertical: u(4), paddingHorizontal: u(5),
      flexDirection: 'row', alignItems: 'center', gap: u(4),
    }}>
      <Icon name={icon} size={11} color={K.onBlue} stroke={1.5} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T size={6.6} lh={1.04} ls={-0.04} color={K.onBlue} lines={title.length > 24 ? 2 : 1}>{title}</T>
        <T size={3.4} lh={1.3} w="semi" color={K.onBlueSoft} mt={0.8} lines={2}>{note}</T>
      </View>
    </View>
  );
}

/** The question. When the last answer was refused, why stands where the hint was. */
export function Panel({ ask, hint, error, children }: { ask: string; hint: string; error?: string; children: React.ReactNode }) {
  const u = useUnit();
  return (
    <View style={{ flex: 1, minHeight: 0, borderRadius: u(4), backgroundColor: K.tile, padding: u(5), justifyContent: 'space-between', gap: u(2.4), ...tileShadow(u) }}>
      <View>
        <T size={6.4} lh={1.06} ls={-0.04} accessibilityRole="header">{ask}</T>
        {error ? (
          <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ marginTop: u(1.6), borderRadius: u(2.4), backgroundColor: K.wrongSoft, paddingVertical: u(2), paddingHorizontal: u(3) }}>
            <T size={3.4} lh={1.35} w="bold" color={K.wrong}>{error}</T>
          </View>
        ) : <T size={3.2} lh={1.35} w="semi" color={K.sub} mt={1}>{hint}</T>}
      </View>
      {children}
    </View>
  );
}

function Caret() {
  const u = useUnit();
  const on = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const useNativeDriver = Platform.OS !== 'web';
    const blink = Animated.loop(Animated.sequence([
      Animated.delay(550), Animated.timing(on, { toValue: 0, duration: 0, useNativeDriver }),
      Animated.delay(550), Animated.timing(on, { toValue: 1, duration: 0, useNativeDriver }),
    ]));
    blink.start();
    return () => blink.stop();
  }, [on]);
  return <Animated.View style={{ width: u(0.6), height: u(7.6), marginLeft: u(0.8), borderRadius: u(0.4), backgroundColor: K.blue, opacity: on }} />;
}

/** What has been typed. A long answer gets smaller, then shows its end, where the typing is. */
function Field({ label, value, placeholder }: { label: string; value: string; placeholder?: string }) {
  const u = useUnit();
  const size = Math.min(7, Math.max(3.4, 118 / Math.max(1, value.length)));
  return (
    <View
      accessible accessibilityLabel={label} accessibilityValue={{ text: value || 'Empty' }} accessibilityLiveRegion="polite"
      style={{
        height: u(14), borderWidth: u(0.5), borderColor: K.blue, borderRadius: u(3), paddingHorizontal: u(4), overflow: 'hidden',
        flexDirection: 'row', alignItems: 'center', justifyContent: value.length > 34 ? 'flex-end' : 'flex-start',
      }}
    >
      {!!value && <T size={size} ls={-0.02} style={{ flexShrink: 0, ...(Platform.OS === 'web' ? { whiteSpace: 'pre' as never } : null) }}>{value}</T>}
      <Caret />
      {!value && !!placeholder && <T size={5} ls={-0.02} w="semi" color="#A8B1BF" lines={1} style={{ marginLeft: u(1) }}>{placeholder}</T>}
    </View>
  );
}

export function Typing({ label, value, placeholder, kind, next, ready, busy, onKey, onDelete, onNext }: {
  label: string; value: string; placeholder?: string; kind: KeyboardKind;
  next: string; ready: boolean; busy: boolean;
  onKey: (c: string) => void; onDelete: () => void; onNext: () => void;
}) {
  const u = useUnit();
  return (
    <>
      <Field label={label} value={value} placeholder={placeholder} />
      <Keys kind={kind} onKey={onKey} onDelete={onDelete} onEnter={onNext} />
      <Touch label={next} onPress={onNext} disabled={!ready || busy} dim={!ready} style={{
        height: u(13), borderRadius: u(3), backgroundColor: K.blue, alignItems: 'center', justifyContent: 'center',
      }}>
        {busy ? <ActivityIndicator color={K.onBlue} size="large" /> : <T size={5} ls={-0.02} color={K.onBlue} lines={1}>{next}</T>}
      </Touch>
    </>
  );
}

export interface Answer { key: string; icon: IconName; title: string; note?: string; chosen?: boolean; onPress: () => void }

/** Two large answers that share the panel. Touching one moves on. */
export function Answers({ answers, busyKey }: { answers: Answer[]; busyKey: string | null }) {
  const u = useUnit();
  return (
    <View style={{ flex: 1, minHeight: 0, gap: u(3), paddingTop: u(2) }}>
      {answers.map((a) => (
        <Touch key={a.key} label={a.note ? `${a.title}. ${a.note}` : a.title} onPress={a.onPress} disabled={busyKey !== null} dim={busyKey !== null && busyKey !== a.key} style={{
          flex: 1, minHeight: 0, borderRadius: u(4), backgroundColor: K.soft, padding: u(4.5), justifyContent: 'space-between', gap: u(2),
          borderWidth: u(0.5), borderColor: a.chosen ? K.blue : K.soft,
        }}>
          {busyKey === a.key
            ? <View style={{ width: u(12), height: u(12), alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={K.blue} size="large" /></View>
            : <Icon name={a.icon} size={12} stroke={1.5} />}
          <View>
            <T size={7.4} lh={1.02} ls={-0.04} color={K.blue} lines={1}>{a.title}</T>
            {!!a.note && <T size={3.4} lh={1.3} w="semi" color={K.sub} mt={1.2}>{a.note}</T>}
          </View>
        </Touch>
      ))}
    </View>
  );
}

export function BackAndOver({ onBack, onOver, disabled }: { onBack: () => void; onOver: () => void; disabled: boolean }) {
  const u = useUnit();
  const box = { height: u(10), paddingHorizontal: u(4.4), borderRadius: u(2.6), backgroundColor: K.tile, flexDirection: 'row', alignItems: 'center', gap: u(1.4) } as const;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: u(3) }}>
      <Touch label="Back" onPress={onBack} disabled={disabled} dim={disabled} style={box}>
        <Icon name="back" size={3.6} color={K.ink} stroke={2.4} />
        <T size={3.3} w="bold" lines={1}>Back</T>
      </Touch>
      <Touch label="Start over" onPress={onOver} disabled={disabled} dim={disabled} style={box}>
        <T size={3.3} w="bold" lines={1}>Start Over</T>
      </Touch>
    </View>
  );
}
