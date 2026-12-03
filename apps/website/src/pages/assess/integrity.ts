/**
 * Input integrity for the candidate workspace.
 *
 * Code has to be typed: paste and drop into a code editor are refused, and text
 * copied out of the brief or the code leaves the page as a notice instead of the
 * text. Copy and paste within the candidate's own code still works through an
 * in-page clipboard. Written answers accept paste.
 *
 * Signs of automated control are counted for the reviewer: key presses that come
 * too evenly or too fast, keys released instantly, text that arrives in a code
 * editor with no key press, script-generated events, and a pointer that jumps to
 * its target instead of travelling there. Keys typed in the code editors are
 * counted so the server can compare them with the code that is submitted. Text arriving without keys is only
 * counted in the code editors, because dictation and writing tools are allowed
 * in the written answers. Nothing here blocks the candidate or changes a score, and
 * the counts come from this browser, so they are a prompt for the interview.
 */
import type { IntegrityCounts, Moments } from './api';

export const COPY_NOTICE = 'Copying is turned off in the DKS Technologies assessment. Type your work in the assessment page.';

const GAP_LIMIT_MS = 1500;
const FAST_GAP_MS = 35;
const FAST_HOLD_MS = 12;
export const KEYLESS_WINDOW_MS = 150;

/**
 * Whether text arriving in a code editor in one piece was typed. A key press
 * yields one character, or two after a dead key, so three or more at once never
 * come from typing, and two need a key pressed just before.
 */
export function typedInsert(data: string, msSinceKey: number): boolean {
  if (data.length <= 1) return true;
  return data.length === 2 && msSinceKey <= KEYLESS_WINDOW_MS;
}
const JUMP_PX = 250;
const COLD_CLICK_PX = 40;
const MAX_SAMPLES = 40;

export function emptyCounts(): IntegrityCounts {
  const m = (): Moments => ({ n: 0, mean: 0, m2: 0, fast: 0 });
  return {
    v: 1,
    pasteBlocked: 0,
    dropBlocked: 0,
    copyBlocked: 0,
    bulkInserts: 0,
    keylessInputs: 0,
    untrusted: 0,
    editorKeys: 0,
    ownPasteChars: 0,
    keys: m(),
    holds: m(),
    pointer: { moves: 0, jumps: 0, clicks: 0, coldClicks: 0 },
    samples: [],
  };
}

/** Per-field maximum, so an older copy (another tab, a stale server row) never lowers a count. */
export function mergeCounts(a: IntegrityCounts | null | undefined, b: IntegrityCounts | null | undefined): IntegrityCounts {
  const x = { ...emptyCounts(), ...(a ?? {}) } as IntegrityCounts;
  const y = { ...emptyCounts(), ...(b ?? {}) } as IntegrityCounts;
  const max = (k: 'pasteBlocked' | 'dropBlocked' | 'copyBlocked' | 'bulkInserts' | 'keylessInputs' | 'untrusted' | 'editorKeys' | 'ownPasteChars') => Math.max(x[k] ?? 0, y[k] ?? 0);
  const px = { ...emptyCounts().pointer, ...x.pointer };
  const py = { ...emptyCounts().pointer, ...y.pointer };
  return {
    v: 1,
    pasteBlocked: max('pasteBlocked'),
    dropBlocked: max('dropBlocked'),
    copyBlocked: max('copyBlocked'),
    bulkInserts: max('bulkInserts'),
    keylessInputs: max('keylessInputs'),
    untrusted: max('untrusted'),
    editorKeys: max('editorKeys'),
    ownPasteChars: max('ownPasteChars'),
    keys: (x.keys?.n ?? 0) >= (y.keys?.n ?? 0) ? x.keys : y.keys,
    holds: (x.holds?.n ?? 0) >= (y.holds?.n ?? 0) ? x.holds : y.holds,
    pointer: {
      moves: Math.max(px.moves, py.moves),
      jumps: Math.max(px.jumps, py.jumps),
      clicks: Math.max(px.clicks, py.clicks),
      coldClicks: Math.max(px.coldClicks, py.coldClicks),
    },
    samples: (x.samples?.length ?? 0) >= (y.samples?.length ?? 0) ? x.samples ?? [] : y.samples ?? [],
  };
}

function addMoment(m: Moments, value: number, fast: boolean) {
  m.n += 1;
  const delta = value - m.mean;
  m.mean += delta / m.n;
  m.m2 += delta * (value - m.mean);
  if (fast) m.fast += 1;
}

type Point = { x: number; y: number; t: number };

const inCodeEditor = (t: EventTarget | null, editable = false) =>
  t instanceof Element && !!t.closest(editable ? '.cm-content[contenteditable="true"]' : '.cm-content');

/**
 * Listens on the whole document while the workspace is open. Event handlers do
 * constant work and never touch React state; the owner reads `counts` on its
 * own schedule.
 */
export class IntegrityRecorder {
  counts: IntegrityCounts;
  dirty = false;
  private lastKeyDown = 0;
  private lastAnyKey = 0;
  private downAt = new Map<string, number>();
  private lastMove: Point | null = null;
  private lastJumpAt = 0;
  private readonly startedMs: number;
  private readonly detach: () => void;

  constructor(startedMs: number, initial: IntegrityCounts | null | undefined) {
    this.startedMs = startedMs;
    this.counts = mergeCounts(initial, null);
    const opts = { capture: true, passive: true } as const;
    const on = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void) => {
      document.addEventListener(type, fn, opts);
      return () => document.removeEventListener(type, fn, opts);
    };
    const offs = [
      on('keydown', (e) => this.onKeyDown(e)),
      on('keyup', (e) => this.onKeyUp(e)),
      on('beforeinput', (e) => this.onBeforeInput(e)),
      on('pointermove', (e) => this.onPointerMove(e)),
      on('pointerdown', (e) => this.onPointerDown(e)),
      on('mouseout', (e) => { if (!e.relatedTarget) this.lastMove = null; }),
    ];
    const onBlur = () => { this.lastMove = null; this.downAt.clear(); };
    window.addEventListener('blur', onBlur);
    this.detach = () => {
      offs.forEach((off) => off());
      window.removeEventListener('blur', onBlur);
    };
  }

  dispose() {
    this.detach();
  }

  /** Milliseconds since the last physical key press, for callers deciding whether an insertion was typed. */
  msSinceKey(): number {
    return this.lastAnyKey ? performance.now() - this.lastAnyKey : Number.POSITIVE_INFINITY;
  }

  /** Text pasted from the candidate's own code (the in-page clipboard). */
  ownPaste(chars: number) {
    this.counts.ownPasteChars += chars;
    this.dirty = true;
  }

  note(kind: 'pasteBlocked' | 'dropBlocked' | 'copyBlocked', detail: string) {
    this.counts[kind] += 1;
    this.sample(kind, detail);
  }

  private sample(kind: string, detail: string) {
    this.dirty = true;
    if (this.counts.samples.length >= MAX_SAMPLES) return;
    const t = Math.max(0, Math.round((Date.now() - this.startedMs) / 1000));
    this.counts.samples.push({ t, kind, detail: detail.slice(0, 80) });
  }

  private untrusted(e: Event, what: string) {
    if (e.isTrusted) return false;
    this.counts.untrusted += 1;
    this.sample('untrusted', what);
    return true;
  }

  private onKeyDown(e: KeyboardEvent) {
    if (this.untrusted(e, `scripted key ${e.key}`)) return;
    const now = performance.now();
    this.lastAnyKey = now;
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && e.key.length === 1 && e.key !== ' ' && inCodeEditor(e.target, true)) {
      this.counts.editorKeys += 1;
      this.dirty = true;
    }
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.key === 'Unidentified' || e.key === 'Process') return;
    if (this.lastKeyDown) {
      const gap = now - this.lastKeyDown;
      if (gap <= GAP_LIMIT_MS) {
        addMoment(this.counts.keys, gap, gap < FAST_GAP_MS);
        this.dirty = true;
      }
    }
    this.lastKeyDown = now;
    this.downAt.set(e.code || e.key, now);
  }

  private onKeyUp(e: KeyboardEvent) {
    if (!e.isTrusted) return;
    const key = e.code || e.key;
    const at = this.downAt.get(key);
    if (at === undefined) return;
    this.downAt.delete(key);
    const hold = performance.now() - at;
    if (hold <= 2000) {
      addMoment(this.counts.holds, hold, hold < FAST_HOLD_MS);
      this.dirty = true;
    }
  }

  private onBeforeInput(e: InputEvent) {
    if (!inCodeEditor(e.target)) return;
    if (this.untrusted(e, `scripted ${e.inputType}`)) return;
    if ((e.inputType !== 'insertText' && e.inputType !== 'insertReplacementText') || !e.data) return;
    if (!typedInsert(e.data, this.msSinceKey())) {
      this.counts.bulkInserts += 1;
      this.sample('bulkInsert', `${e.data.length} characters at once`);
    } else if (this.msSinceKey() > KEYLESS_WINDOW_MS) {
      this.counts.keylessInputs += 1;
      this.dirty = true;
    }
  }

  private onPointerMove(e: PointerEvent) {
    if (e.pointerType !== 'mouse') return;
    if (this.untrusted(e, 'scripted pointer move')) return;
    const steps = e.getCoalescedEvents?.() ?? [];
    for (const step of steps.length ? steps : [e]) {
      const p = { x: step.clientX, y: step.clientY, t: performance.now() };
      const prev = this.lastMove;
      this.counts.pointer.moves += 1;
      const dist = prev ? Math.hypot(p.x - prev.x, p.y - prev.y) : 0;
      if (prev && p.t - prev.t < 1000 && dist > JUMP_PX) {
        this.counts.pointer.jumps += 1;
        this.lastJumpAt = p.t;
        if (this.counts.pointer.jumps <= 5) this.sample('jump', `pointer jumped ${Math.round(dist)} px in one step`);
      }
      this.lastMove = p;
    }
    this.dirty = true;
  }

  private onPointerDown(e: PointerEvent) {
    if (e.pointerType !== 'mouse') return;
    if (this.untrusted(e, 'scripted click')) return;
    const now = performance.now();
    const prev = this.lastMove;
    const travelled = !!prev && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= COLD_CLICK_PX;
    const afterJump = now - this.lastJumpAt < 400;
    this.counts.pointer.clicks += 1;
    if (!travelled || afterJump) this.counts.pointer.coldClicks += 1;
    this.lastMove = { x: e.clientX, y: e.clientY, t: now };
    this.dirty = true;
  }
}

/* ───────────────────────── in-page clipboard ───────────────────────── */

let inPageClip: string | null = null;

export function rememberCopy(text: string) {
  inPageClip = text;
}

/** The text to insert for a paste, or null when the paste came from outside this page. */
export function pasteFromPage(clipboardText: string): string | null {
  return clipboardText === COPY_NOTICE && inPageClip !== null ? inPageClip : null;
}
