/**
 * Choosing — Touch What You Need, and What Do You Need Today? when a place has
 * more lines than fit as big choices.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, View, type ScrollView } from 'react-native';
import Rail from '../../components/Rail';
import { pagesOf, type Kind, type Line } from '../../lib/kioskFlow';
import { Icon, K, T, Touch, tileShadow, useStageWidth, useStill, useUnit } from './kit';

/** The blue tile for somebody who is already expected. */
export function Expected({ title, note, onPress, slim }: { title: string; note: string; onPress: () => void; slim: boolean }) {
  const u = useUnit();
  return (
    <Touch label={`${title}. ${note}.`} onPress={onPress} style={{
      minHeight: u(slim ? 26 : 46), borderRadius: u(4), backgroundColor: K.blue, padding: u(5), justifyContent: 'space-between', gap: u(3),
    }}>
      <Icon name="date" size={11} color={K.onBlue} stroke={1.5} />
      <View>
        <T size={9} lh={1} ls={-0.045} color={K.onBlue} lines={slim ? 1 : 2}>{title}</T>
        <T size={3.6} lh={1.3} w="semi" color={K.onBlueSoft} mt={1.2}>{note}</T>
      </View>
    </Touch>
  );
}

/** The icon stands above the name, or beside it when a card is not tall enough for both. */
type Fit = 'big' | 'side';

function Tile({ line, fit, busy, onPress }: { line: Line; fit: Fit; busy: boolean; onPress: () => void }) {
  const u = useUnit();
  const title = line.unsure ? "I'm Not Sure" : line.name;
  const under = line.unsure ? line.name : line.people;
  const icon = (size: number) => (busy
    ? <View style={{ width: u(size), height: u(size), alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={K.blue} size="large" /></View>
    : <View><Icon name={line.icon} size={size} /></View>);
  const box = { flex: 1, minWidth: 0, borderRadius: u(4), backgroundColor: K.tile, ...tileShadow(u) } as const;
  const label = `${title}. ${line.wait}. ${under}.`;

  const side = fit === 'side';
  return (
    <Touch label={label} onPress={onPress} disabled={busy} style={[box, { padding: u(side ? 3.6 : 4.2), justifyContent: 'space-between', gap: u(side ? 1.4 : 2) }]}>
      {side ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: u(2.4) }}>
          {icon(7.6)}
          <T size={4.6} lh={1.05} ls={-0.035} lines={3} style={{ flex: 1 }}>{title}</T>
        </View>
      ) : (
        <>
          {icon(9)}
          <T size={5.3} lh={1.05} ls={-0.035} lines={2}>{title}</T>
        </>
      )}
      <View style={{
        borderTopWidth: u(0.3), borderTopColor: K.line, paddingTop: u(2), gap: u(side ? 1.6 : 0.4),
        ...(side ? { flexDirection: 'row' as const, alignItems: 'baseline' as const, justifyContent: 'space-between' as const } : null),
      }}>
        <T size={side ? 5.2 : 6.4} lh={1} ls={-0.04} color={K.blue} lines={1}>{line.wait}</T>
        <T size={side ? 2.8 : 3} w="semi" color={K.sub} lines={1} style={side ? { flexShrink: 1 } : undefined}>{under}</T>
      </View>
    </Touch>
  );
}

/** An icon, two lines of name and the wait, one above the other. */
const TALL_ENOUGH = 44;

interface Choice { busyId: string | null; onPick: (l: Line) => void }

/** One screen of cards, two across; an odd last one takes the whole width. */
function Cards({ lines, busyId, onPick }: { lines: Line[] } & Choice) {
  const u = useUnit();
  const rows = Array.from({ length: Math.ceil(lines.length / 2) }, (_, i) => lines.slice(i * 2, i * 2 + 2));
  const [cardHeight, setCardHeight] = useState(Infinity);
  const fit: Fit = rows.length > 2 || cardHeight < u(TALL_ENOUGH) ? 'side' : 'big';
  return (
    <View
      onLayout={(e) => setCardHeight((e.nativeEvent.layout.height - u(3) * (rows.length - 1)) / rows.length)}
      style={{ flex: 1, minHeight: 0, gap: u(3) }}
    >
      {rows.map((row) => (
        <View key={row[0].id} style={{ flex: 1, minHeight: 0, flexDirection: 'row', gap: u(3) }}>
          {row.map((l) => <Tile key={l.id} line={l} fit={fit} busy={busyId === l.id} onPress={() => onPick(l)} />)}
        </View>
      ))}
    </View>
  );
}

/** The lines as cards. More than fit on one screen turn like pages, by a swipe or by the arrows. */
export function Tiles({ lines, from, ...choice }: { lines: Line[]; /** The line to open at, after Back. */ from?: string } & Choice) {
  const pages = pagesOf(lines);
  return pages.length === 1 ? <Cards lines={lines} {...choice} /> : <Turning pages={pages} from={from} {...choice} />;
}

function Turning({ pages, from, ...choice }: { pages: Line[][]; from?: string } & Choice) {
  const u = useUnit();
  const width = useStageWidth();
  const still = useStill();
  const strip = useRef<ScrollView>(null);
  const [first] = useState(() => Math.max(0, pages.findIndex((p) => p.some((l) => l.id === from))));
  const [seen, setSeen] = useState(first);
  const [tall, setTall] = useState<number>();
  const at = Math.min(seen, pages.length - 1);
  useLayoutEffect(() => { if (first) strip.current?.scrollTo({ x: first * width, animated: false }); }, [first, width]);
  const turn = (to: number) => { strip.current?.scrollTo({ x: to * width, animated: !still }); };

  const arrow = (to: number, icon: 'back' | 'next', label: string) => (pages[to] ? (
    <Touch label={label} onPress={() => turn(to)} style={{
      width: u(12), height: u(12), borderRadius: u(6), alignItems: 'center', justifyContent: 'center', backgroundColor: K.blue,
    }}>
      <Icon name={icon} size={7} color={K.onBlue} stroke={2.4} />
    </Touch>
  ) : <View style={{ width: u(12), height: u(12) }} />);

  return (
    <View style={{ flex: 1, minHeight: 0, gap: u(3) }}>
      <Rail
        ref={strip} pagingEnabled scrollEventThrottle={16}
        contentOffset={{ x: first * width, y: 0 }}
        onLayout={(e) => setTall(e.nativeEvent.layout.height)}
        onScroll={(e) => setSeen(Math.round(e.nativeEvent.contentOffset.x / width))}
        style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, marginHorizontal: -u(6), marginVertical: -u(2) }}
      >
        {pages.map((p, i) => (
          <View key={i} style={{ width, height: tall, paddingHorizontal: u(6), paddingVertical: u(2) }}>
            <Cards lines={p} {...choice} />
          </View>
        ))}
      </Rail>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        {arrow(at - 1, 'back', 'The choices before')}
        <View accessible accessibilityLabel={`Page ${at + 1} of ${pages.length}`} style={{ alignItems: 'center', gap: u(2.4) }}>
          <T size={3.6} w="bold" color={K.sub} lines={1}>{at < pages.length - 1 ? 'Swipe For More' : 'Swipe Back'}</T>
          <View style={{ flexDirection: 'row', gap: u(2) }}>
            {pages.map((_, i) => (
              <View key={i} style={{ width: u(i === at ? 6 : 2.4), height: u(2.4), borderRadius: u(1.2), backgroundColor: i === at ? K.blue : '#C3CCDA' }} />
            ))}
          </View>
        </View>
        {arrow(at + 1, 'next', 'More choices')}
      </View>
    </View>
  );
}

/** What Do You Need Today?: the kinds of errand, then the line for not being sure. */
export function Kinds({ kinds, unsure, busyId, onKind, onUnsure }: {
  kinds: Kind[]; unsure: Line | null; busyId: string | null; onKind: (k: Kind) => void; onUnsure: (l: Line) => void;
}) {
  const u = useUnit();
  const row = (key: string, icon: Kind['icon'], title: string, note: string, onPress: () => void, busy = false) => (
    <Touch key={key} label={`${title}. ${note}.`} onPress={onPress} disabled={busy} style={{
      flex: 1, minHeight: 0, borderRadius: u(4), backgroundColor: K.tile, paddingVertical: u(3), paddingHorizontal: u(5),
      flexDirection: 'row', alignItems: 'center', gap: u(4.4), ...tileShadow(u),
    }}>
      <Icon name={icon} size={10} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T size={6.4} lh={1.04} ls={-0.04} lines={1}>{title}</T>
        <T size={3.4} lh={1.3} w="semi" color={K.sub} mt={1} lines={2}>{note}</T>
      </View>
      {busy ? <ActivityIndicator color={K.blue} /> : <Icon name="next" size={5} stroke={2.4} />}
    </Touch>
  );
  return (
    <View style={{ flex: 1, minHeight: 0, gap: u(3) }}>
      {kinds.map((k) => row(k.title, k.icon, k.title, k.note, () => onKind(k)))}
      {unsure && row('unsure', 'ask', "I'm Not Sure", `Get a number for ${/\b(desk|counter|office|reception)$/i.test(unsure.name) ? 'the ' : ''}${unsure.name}`, () => onUnsure(unsure), busyId === unsure.id)}
    </View>
  );
}

/** Holds the tiles' place while the lines are being read. */
export function TilesLoading() {
  const u = useUnit();
  return (
    <View accessible accessibilityLabel="Loading the lines" style={{ flex: 1, gap: u(3) }}>
      {[0, 1].map((r) => (
        <View key={r} style={{ flex: 1, flexDirection: 'row', gap: u(3) }}>
          {[0, 1].map((c) => <View key={c} style={{ flex: 1, borderRadius: u(4), backgroundColor: K.tile, opacity: 0.6 }} />)}
        </View>
      ))}
    </View>
  );
}

/** In the middle of the tiles' place when there is nothing to choose, or it could not be read. */
export function Instead({ title, body, action }: { title: string; body: string; action?: { label: string; onPress: () => void; busy: boolean } }) {
  const u = useUnit();
  return (
    <View style={{ flex: 1, justifyContent: 'center' }}>
      <View accessibilityRole="alert" style={{
        borderRadius: u(4), backgroundColor: K.tile, paddingVertical: u(8), paddingHorizontal: u(6), alignItems: 'center', gap: u(5), ...tileShadow(u),
      }}>
        <Icon name="line" size={13} />
        <View style={{ alignSelf: 'stretch' }}>
          <T size={6.8} lh={1.06} ls={-0.04} align="center">{title}</T>
          <T size={4} lh={1.4} w="semi" color={K.sub} align="center" mt={2}>{body}</T>
        </View>
        {action && (
          <Touch label={action.label} onPress={action.onPress} disabled={action.busy} style={{
            alignSelf: 'stretch', height: u(13), borderRadius: u(3), backgroundColor: K.blue, alignItems: 'center', justifyContent: 'center',
          }}>
            {action.busy ? <ActivityIndicator color={K.onBlue} /> : <T size={5} ls={-0.02} color={K.onBlue} lines={1}>{action.label}</T>}
          </Touch>
        )}
      </View>
    </View>
  );
}
