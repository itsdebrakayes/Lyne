/**
 * Ticket — the end of a check-in: where to go or the number to keep, three
 * facts, and what happens next. It clears itself for the next person.
 */
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useInterval } from '../../lib/timing';
import type { Fact, TicketWords } from '../../lib/kioskFlow';
import { Icon, K, T, Touch, tileShadow, useUnit } from './kit';

/** How long the finished ticket stays up before the kiosk starts over. */
const CLEARS_AFTER = 25;

function FactTile({ fact, wide = false }: { fact: Fact; wide?: boolean }) {
  const u = useUnit();
  return (
    <View accessible accessibilityLabel={`${fact.label}: ${fact.value}`} style={{
      flex: 1, minWidth: 0, borderRadius: u(4), backgroundColor: K.tile, padding: u(4), justifyContent: 'space-between', gap: u(1.4), ...tileShadow(u),
    }}>
      <T size={3.2} lh={1.25} w="semi" color={K.sub} lines={1}>{fact.label}</T>
      <T size={wide ? 6.4 : 9} lh={1} ls={-0.04} lines={1}>{fact.value}</T>
    </View>
  );
}

export function Ticket({ words, onDone }: { words: TicketWords; onDone: () => void }) {
  const u = useUnit();
  const [left, setLeft] = useState(CLEARS_AFTER);
  useInterval(() => setLeft((s) => Math.max(0, s - 1)), left > 0 ? 1000 : null);
  useEffect(() => { if (left === 0) onDone(); }, [left, onDone]);
  const longRoom = words.room && words.big.length > 16;
  return (
    <>
      <View accessible accessibilityRole="summary" accessibilityLabel={`${words.done}. ${words.lead} ${words.big}.`} style={{
        minHeight: u(62), borderRadius: u(4), backgroundColor: K.blue, paddingTop: u(5), paddingHorizontal: u(5), paddingBottom: u(5.6),
        justifyContent: 'space-between', gap: u(3),
      }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: u(2) }}>
          <Icon name="check" size={5} color={K.onBlue} stroke={2.8} />
          <T size={3.8} w="bold" color={K.onBlue} lines={1}>{words.done}</T>
        </View>
        <View>
          <T size={6} lh={1} w="bold" color={K.onBlueSoft} lines={1}>{words.lead}</T>
          <T size={words.room ? 16.6 : 27} lh={longRoom ? 1.05 : 0.94} ls={-0.055} color={K.onBlue} mt={1.4} lines={longRoom ? 2 : 1}>{words.big}</T>
        </View>
      </View>

      <View style={{ flex: 1, minHeight: 0, gap: u(3) }}>
        <View style={{ flex: 1, minHeight: 0, flexDirection: 'row', gap: u(3) }}>{words.facts.map((f) => <FactTile key={f.label} fact={f} />)}</View>
        {words.urgent ? (
          <View accessibilityRole="alert" style={{ borderRadius: u(4), backgroundColor: K.wrongSoft, padding: u(4) }}>
            <T size={5} lh={1.1} ls={-0.03} color={K.wrong}>Go To The Triage Desk Now</T>
            <T size={3.6} lh={1.4} w="semi" mt={1.4}>
              Your place in line is kept. Because of what you told us, please do not wait: tell a member of staff your symptoms right away.
            </T>
          </View>
        ) : (
          <>
            <View style={{ flex: 0.8, minHeight: 0, flexDirection: 'row' }}><FactTile fact={words.wide} wide /></View>
            <T size={3.8} lh={1.4} w="semi" mt={1} mb={1}>{words.then}</T>
          </>
        )}
        <Touch label="Done" onPress={onDone} style={{ height: u(15), borderRadius: u(3.4), backgroundColor: K.ink, alignItems: 'center', justifyContent: 'center' }}>
          <T size={5} ls={-0.02} color={K.onBlue} lines={1}>Done</T>
        </Touch>
      </View>
      <T size={3} w="semi" color={K.sub} lines={1}>{`This screen clears in ${left} ${left === 1 ? 'second' : 'seconds'}.`}</T>
    </>
  );
}
