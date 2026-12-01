/**
 * The candidate-side state every DKS Technologies assessment shares: this
 * browser's copy of the work, draft autosave with sequence numbers, retries,
 * and the input-integrity record. The components that show it are in ./kit.
 */
import * as React from 'react';
import { type Api, type ApiError, type IntegrityCounts } from './api';
import { type EditorGuard } from './CodeEditor';
import { COPY_NOTICE, IntegrityRecorder, mergeCounts } from './integrity';

/* ───────────────────────── local persistence ───────────────────────── */

export type LocalStore<T> = { key: string; read: () => T; write: (patch: Partial<T>) => T; clear: () => void };

/** One assessment's copy of the work in this browser, under its own key. */
export function createLocalStore<T extends object>(key: string): LocalStore<T> {
  const read = (): T => {
    try {
      return JSON.parse(localStorage.getItem(key) || '{}') as T;
    } catch {
      return {} as T;
    }
  };
  const write = (patch: Partial<T>): T => {
    const next = { ...read(), ...patch };
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Storage full or blocked: the server copy still holds the work. */
    }
    return next;
  };
  const clear = () => {
    try { localStorage.removeItem(key); } catch { /* the server copy is complete */ }
  };
  return { key, read, write, clear };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries a request that failed on the network or the server, never one the server refused. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 2, baseMs = 1200): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const err = e as ApiError;
      if ((err.status === 0 || err.status >= 500) && attempt < attempts) {
        await sleep(baseMs * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

/* ───────────────────────── draft autosave ───────────────────────── */

export type SaveState = 'saved' | 'pending' | 'saving' | 'offline';

export type DraftLocal<D> = { draft?: D; seq?: number; syncedSeq?: number };

/**
 * Every edit goes to this browser at once and to the server shortly after, each
 * with a rising sequence number; the server keeps only a higher one, so a stale
 * tab never overwrites newer work.
 */
export function useDraftSync<D extends object>({
  api, local, token, initial, savedAt: initialSavedAt, startsOffline,
}: {
  api: Api;
  local: LocalStore<DraftLocal<D>>;
  token: string;
  initial: { draft: D; seq: number; synced: number };
  savedAt: string | null;
  startsOffline: boolean;
}) {
  const [draft, setDraft] = React.useState<D>(initial.draft);
  const draftRef = React.useRef(initial.draft);
  const seqRef = React.useRef(initial.seq);
  const syncedRef = React.useRef(initial.synced);
  const [saveState, setSaveState] = React.useState<SaveState>(startsOffline ? 'offline' : initial.seq > initial.synced ? 'pending' : 'saved');
  const [savedAt, setSavedAt] = React.useState<string | null>(initialSavedAt);
  const [otherTab, setOtherTab] = React.useState(false);
  const syncTimer = React.useRef<number | undefined>(undefined);
  const inflight = React.useRef(false);
  const [closed, setClosed] = React.useState(false);

  const sync = React.useCallback(async () => {
    window.clearTimeout(syncTimer.current);
    if (inflight.current) {
      syncTimer.current = window.setTimeout(() => void sync(), 500);
      return;
    }
    const seq = seqRef.current;
    if (seq <= syncedRef.current) {
      setSaveState('saved');
      return;
    }
    inflight.current = true;
    setSaveState('saving');
    try {
      const r = await api<{ saved: boolean; savedAt: string | null }>('PUT', '/session/draft', { body: { seq, draft: draftRef.current }, token });
      if (!r.saved) {
        /* The server already holds a higher sequence (another tab). Jump past it
           so the copy in front of this person is the one kept. */
        seqRef.current += 1000;
        local.write({ seq: seqRef.current });
        syncTimer.current = window.setTimeout(() => void sync(), 50);
      } else {
        syncedRef.current = Math.max(syncedRef.current, seq);
        local.write({ syncedSeq: syncedRef.current });
        setSavedAt(r.savedAt);
        if (seqRef.current > syncedRef.current) syncTimer.current = window.setTimeout(() => void sync(), 600);
        else setSaveState('saved');
      }
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409) {
        setClosed(true);
        setSaveState('saved');
      } else {
        setSaveState('offline');
        syncTimer.current = window.setTimeout(() => void sync(), 5000);
      }
    } finally {
      inflight.current = false;
    }
  }, [api, local, token]);

  const update = React.useCallback((patch: Partial<D>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    seqRef.current += 1;
    local.write({ draft: next, seq: seqRef.current });
    setDraft(next);
    setSaveState((s) => (s === 'offline' ? 'offline' : 'pending'));
    window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(() => void sync(), 1200);
  }, [local, sync]);

  /* First sync if the local copy was ahead, plus flush on hide and a reload guard. */
  React.useEffect(() => {
    if (seqRef.current > syncedRef.current) void sync();
    const flush = () => {
      if (seqRef.current > syncedRef.current) {
        api('PUT', '/session/draft', { body: { seq: seqRef.current, draft: draftRef.current }, token, keepalive: true }).catch(() => undefined);
      }
    };
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      flush();
      e.preventDefault();
      e.returnValue = '';
    };
    const onStorage = (e: StorageEvent) => { if (e.key === local.key) setOtherTab(true); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('storage', onStorage);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('storage', onStorage);
      window.clearTimeout(syncTimer.current);
    };
  }, [api, local, sync, token]);

  const stop = React.useCallback(() => window.clearTimeout(syncTimer.current), []);
  return { draft, draftRef, update, saveState, savedAt, sync, otherTab, closed, setClosed, stop };
}

/* ───────────────────────── input integrity ───────────────────────── */

/** Clipboard guards for the editors: "edit" for the candidate's code, "brief" for read-only material. */
export const GuardContext = React.createContext<{ edit: EditorGuard; brief: EditorGuard } | null>(null);

/**
 * Typed code, no copying out of the brief, and the input record reviewers see.
 * Counts are kept in this browser and sent to the server every 20 seconds and
 * when the page is hidden.
 */
export function useIntegrity({
  api, local, token, startedMs, serverIntegrity,
}: {
  api: Api;
  local: LocalStore<{ integrity?: IntegrityCounts }>;
  token: string;
  startedMs: number;
  serverIntegrity: IntegrityCounts | null;
}) {
  const recorderRef = React.useRef<IntegrityRecorder | null>(null);
  const [blocked, setBlocked] = React.useState<'paste' | 'drop' | 'bulk' | null>(null);
  const [copyToast, setCopyToast] = React.useState(false);
  const toastTimer = React.useRef<number | undefined>(undefined);
  const showCopyToast = React.useCallback(() => {
    setCopyToast(true);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setCopyToast(false), 3200);
  }, []);

  React.useEffect(() => {
    const rec = new IntegrityRecorder(startedMs, mergeCounts(local.read().integrity, serverIntegrity));
    recorderRef.current = rec;
    let unsent = false;
    let tick = 0;
    const save = () => {
      if (!rec.dirty) return;
      rec.dirty = false;
      local.write({ integrity: rec.counts });
      unsent = true;
    };
    const send = (keepalive: boolean) => {
      save();
      if (!unsent) return;
      unsent = false;
      api('PUT', '/session/integrity', { body: { counts: rec.counts }, token, keepalive }).catch(() => { unsent = true; });
    };
    const timer = window.setInterval(() => {
      tick += 1;
      save();
      if (tick % 4 === 0) send(false);
    }, 5000);
    const onHide = () => { if (document.visibilityState === 'hidden') send(true); };
    const onPageHide = () => send(true);
    const inField = (t: EventTarget | null) => {
      const el = t instanceof Element ? t : t instanceof Node ? t.parentElement : null;
      return !!el?.closest('textarea, input');
    };
    const onCopy = (e: ClipboardEvent) => {
      if (e.defaultPrevented || inField(e.target)) return;
      const text = window.getSelection()?.toString() ?? '';
      if (!text.trim()) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', COPY_NOTICE);
      rec.note('copyBlocked', `${text.length} characters from the brief`);
      showCopyToast();
    };
    const onDragStart = (e: DragEvent) => {
      if (!inField(e.target)) e.preventDefault();
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('dragstart', onDragStart, true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('dragstart', onDragStart, true);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      send(true);
      rec.dispose();
      recorderRef.current = null;
    };
  }, [api, local, startedMs, serverIntegrity, token, showCopyToast]);

  const guards = React.useMemo(() => {
    const msSinceKey = () => recorderRef.current?.msSinceKey() ?? Number.POSITIVE_INFINITY;
    const onBlocked = (kind: 'paste' | 'drop' | 'bulk') => {
      if (kind === 'paste') recorderRef.current?.note('pasteBlocked', 'paste into a code editor');
      if (kind === 'drop') recorderRef.current?.note('dropBlocked', 'text dropped on a code editor');
      setBlocked(kind);
    };
    const onCopyOut = () => {
      recorderRef.current?.note('copyBlocked', 'copy from read-only code');
      showCopyToast();
    };
    const onOwnPaste = (chars: number) => recorderRef.current?.ownPaste(chars);
    const edit: EditorGuard = { mode: 'edit', msSinceKey, onBlocked, onCopyOut, onOwnPaste };
    const brief: EditorGuard = { mode: 'brief', msSinceKey, onBlocked, onCopyOut, onOwnPaste };
    return { edit, brief };
  }, [showCopyToast]);

  const counts = () => recorderRef.current?.counts ?? local.read().integrity ?? null;
  return { guards, blocked, setBlocked, copyToast, counts };
}
