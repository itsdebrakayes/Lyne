/**
 * targetState — is a target met, missed, or not judged yet?
 *
 * `now` is null while nobody has visited in the period. A branch opened this
 * morning has not missed "85% completed": there is nothing to judge, so no
 * screen may show a zero in red for it. Every Targets screen and the report
 * ask here.
 */
export type Measured = { now: number | null; goodWhen: 'up' | 'down' };
export type TargetState = 'met' | 'missed' | 'unjudged';

export const targetState = (t: Measured, target: number | null | undefined): TargetState => {
  if (t.now === null || Number.isNaN(t.now) || target === null || target === undefined) return 'unjudged';
  return (t.goodWhen === 'down' ? t.now <= target : t.now >= target) ? 'met' : 'missed';
};

export const stateColour: Record<TargetState, string> = { met: 'var(--c-good)', missed: 'var(--c-bad)', unjudged: 'var(--c-faint)' };

/** How full the bar beside a target is, 0 to 100: full once it is met. */
export const targetFill = (t: Measured, target: number): number => {
  if (t.now === null) return 0;
  const share = t.goodWhen === 'down' ? target / Math.max(0.1, t.now) : t.now / Math.max(0.1, target);
  return Math.max(0, Math.min(100, share * 100));
};

/** What the chip beside a target says. */
export const targetWords = (t: Measured, target: number, unit: string, missedWord: 'Over' | 'Off'): string => {
  const state = targetState(t, target);
  if (state === 'unjudged') return 'No Visits Yet';
  if (state === 'met') return 'Meeting Target';
  const gap = `${Math.abs(+(t.now! - target).toFixed(1))}${unit === '%' ? '%' : ` ${unit}`}`;
  return `${gap} ${t.goodWhen === 'up' ? 'Under' : missedWord}`;
};
