/**
 * TodayForecast — the dark card at the top of "Plan your visit".
 *
 * Screen 01 of the Predictive Insights design: today's wait, hour by hour, with
 * NOW marked where you are in the day and BEST on the hour worth aiming for.
 *
 * It is the hero of the screen because it is the only question most people
 * actually have — "when should I go today" — and the answer is one glance at a
 * shape rather than a number to interpret. The week strip and the heatmap below
 * answer the same question across more time, which is what the subscription
 * buys; this one is free, and deliberately so. A paywall in front of the thing
 * that demonstrates the product sells nothing.
 *
 * Bars are sized from the server's `intensity` rather than from the maximum of
 * whatever happens to be on screen, so two phones showing the same branch draw
 * the same chart — and a branch whose quiet hour is 7 minutes does not render
 * identically to one whose quiet hour is 40.
 */
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { font } from '../lib/theme';

export interface ForecastHour {
  hour: number;
  hour_label: string;
  avg_wait: number;
  visits: number;
  level: 1 | 2 | 3;
  /** 0–1, this hour's wait against the worst hour of the day. */
  intensity: number;
  is_best: boolean;
}

export interface TodayForecastProps {
  dayName: string;
  /** False when the branch has no history for today and this is another day's
      pattern. The heading changes; it must never be labelled as today. */
  isToday?: boolean;
  /** The hour worth aiming for, already chosen server-side on real evidence. */
  bestLabel?: string;
  bestWait?: number;
  hours: ForecastHour[];
  /** Take the height left on the screen: the bars grow with the card, so the
      chart is what fills the page rather than empty canvas under it. */
  grow?: boolean;
}

/* Values from the design, not approximations of it. */
const CARD = '#0c1826';
const BEST_BAR = '#2e6bff';
const BEST_INK = '#7da3e0';
const NOW_BAR = 'rgba(255,255,255,.6)';
const IDLE_BAR = 'rgba(255,255,255,.14)';
const MAX_BAR = 72;
/** The chart's height when it does not grow; the tallest bar is MAX_BAR of it. */
const CHART_H = 96;

/** "8 AM", "4 PM" — for the closed-now line. */
const fmtHour = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;

/** v2 axis: "8 am · 10 · 12 pm · 2 · 4 pm" — the meridiem only where it
    changes meaning (the ends and noon), bare numbers between. */
const axisLabel = (h: number, edge: boolean) => {
  const n = h % 12 === 0 ? 12 : h % 12;
  return edge || h === 12 ? `${n} ${h < 12 ? 'am' : 'pm'}` : `${n}`;
};

export function TodayForecast({ dayName, isToday = true, bestLabel, bestWait, hours, grow }: TodayForecastProps) {
  /* Grown, the chart starts from its usual height and takes the spare room,
     and the bars are drawn against the height it ends up with. Its basis is
     fixed so the bars never feed back into the chart's own size. */
  const [chartH, setChartH] = useState(CHART_H);
  const tallest = MAX_BAR * (chartH / CHART_H);
  if (!hours.length) return null;

  const nowHour = new Date().getHours();
  /* "Now" is only meaningful inside opening hours AND on an actual today.
     Outside them no BAR is highlighted, rather than clamping to the first or
     last bar and telling somebody at 9pm that they are standing in the 4pm
     slot — and a typical-Monday card has no "now" at all. Where it cannot be
     drawn it is said in words instead, below. */
  const showNow = isToday && hours.some((h) => h.hour === nowHour);

  /* Where "now" actually is, when it is not on the chart. Without this the
     card simply omits the marker and the reader is left looking for something
     that is not there — which is exactly how this was reported: "it's 10pm,
     I'm not seeing the NOW highlight". At 10pm the branch is shut and there is
     no 10pm bar to mark, so the card has to say so. */
  const firstHour = hours[0].hour;
  const lastHour = hours[hours.length - 1].hour;
  const nowNote = !isToday
    ? null
    : showNow
      ? null
      : nowHour < firstHour
        ? `Closed now · opens ${fmtHour(firstHour)}`
        : `Closed now · today's last hour was ${fmtHour(lastHour)}`;

  /* Five labels under nine bars, as the design has it — one per bar is a wall
     of text at this width. Every other hour, always including the last. */
  const axis = hours.filter((_, i) => i % 2 === 0 || i === hours.length - 1);

  return (
    <View
      style={{
        flexGrow: grow ? 1 : 0,
        backgroundColor: CARD,
        borderRadius: 24,
        padding: 20,
        shadowColor: '#0c1826',
        shadowOpacity: 0.6,
        shadowRadius: 40,
        shadowOffset: { width: 0, height: 18 },
        elevation: 8,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1 }}>
          {/* v2: sentence case, no tracking. The day still says which day it
              is when it is not today, which must never read as today. */}
          <Text style={{ fontFamily: font.medium, fontSize: 13, color: 'rgba(255,255,255,.6)' }}>
            {isToday ? 'Best time today' : `A typical ${dayName}`}
          </Text>
          <Text style={{ fontFamily: font.semibold, fontSize: 28, letterSpacing: -0.6, color: '#fff', marginTop: 4 }}>
            {bestLabel || 'No clear best hour'}
          </Text>
        </View>
        {typeof bestWait === 'number' && (
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={{ fontFamily: font.semibold, fontSize: 28, color: BEST_INK, lineHeight: 32, marginTop: 21 }}>
              {Math.round(bestWait)}<Text style={{ fontFamily: font.medium, fontSize: 15 }}> min</Text>
            </Text>
          </View>
        )}
      </View>

      {/* The bars. accessibilityRole="image" with one summary label, rather
          than nine unlabelled views a screen reader would read as nothing —
          the chart is one fact, not nine. */}
      <View
        accessibilityRole="image"
        accessibilityLabel={
          `${isToday ? 'Wait by hour today' : `Wait by hour on a typical ${dayName}`}. Quietest at ${bestLabel || 'no clear hour'}`
          + (typeof bestWait === 'number' ? `, about ${Math.round(bestWait)} minutes.` : '.')
        }
        onLayout={grow ? (e) => setChartH(Math.round(e.nativeEvent.layout.height)) : undefined}
        style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 6, marginTop: 20, ...(grow ? { flexGrow: 1, flexBasis: CHART_H, minHeight: CHART_H } : { height: CHART_H }) }}
      >
        {hours.map((h) => {
          const isNow = showNow && h.hour === nowHour;
          /* NOW BEFORE BEST, deliberately. These collide whenever the quietest
             hour of the day happens to be the hour you are in — which is not a
             rare edge, it is the single most useful moment the card has. With
             BEST winning, the one thing the reader cannot get anywhere else on
             this card (where am I in the day?) was dropped in favour of the one
             thing the heading already states in words two lines above
             ("BEST TIME TODAY · SATURDAY, 4:00 PM – 5 PM").

             The BAR still carries the best-hour blue, so nothing is lost: a
             blue bar wearing the NOW ring reads as "this is the best hour, and
             it is now", which is the whole message. */
          const tag = isNow ? 'NOW' : h.is_best ? 'BEST' : '';
          return (
            <View key={h.hour} style={{ flex: 1, height: '100%', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
              {/* An EMPTY VIEW holds the space when there is no tag, rather
                  than a transparent "NOW". opacity:0 leaves the word in the
                  tree — it is read aloud, and it lands in the page text — so
                  the card announced "NOW NOW NOW BEST NOW NOW NOW". Invisible
                  is not the same as absent. */}
              {tag ? (
                <Text
                  style={{
                    fontFamily: font.semibold, fontSize: 10, lineHeight: 12,
                    color: isNow ? '#fff' : BEST_INK,
                  }}
                >
                  {tag}
                </Text>
              ) : (
                <View style={{ height: 12 }} />
              )}
              <View
                style={{
                  width: '100%',
                  height: Math.max(10, Math.round(h.intensity * tallest)),
                  borderRadius: 4,
                  backgroundColor: h.is_best ? BEST_BAR : isNow ? NOW_BAR : IDLE_BAR,
                  borderWidth: isNow ? 1.5 : 0,
                  borderColor: 'rgba(255,255,255,.85)',
                }}
              />
            </View>
          );
        })}
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
        {axis.map((h, i) => (
          <Text key={h.hour} style={{ fontFamily: font.medium, fontSize: 11, color: 'rgba(255,255,255,.45)' }}>
            {axisLabel(h.hour, i === 0 || i === axis.length - 1)}
          </Text>
        ))}
      </View>

      {/* Said in words when it cannot be drawn on a bar. Brighter than the
          provenance line below it because it is about right now, not about
          where the numbers came from. */}
      {!!nowNote && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 14 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: 'rgba(255,255,255,.35)' }} />
          <Text style={{ fontFamily: font.bold, fontSize: 11.5, color: 'rgba(255,255,255,.75)' }}>
            {nowNote}
          </Text>
        </View>
      )}

      <View style={{ height: 1, backgroundColor: 'rgba(255,255,255,.1)', marginTop: 16 }} />
      <Text style={{ fontFamily: font.medium, fontSize: 12, lineHeight: 17, color: 'rgba(255,255,255,.5)', marginTop: 14 }}>
        {isToday
          ? 'Typical wait · based on 90 days of visits at this branch'
          : `Typical wait · this branch has no history for today, so this is its busiest day. Based on 90 days of visits.`}
      </Text>
    </View>
  );
}

export default TodayForecast;
