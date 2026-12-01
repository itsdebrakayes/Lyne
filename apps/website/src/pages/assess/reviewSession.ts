/**
 * A reviewer's session on one assessment backend. Reviewer accounts are shared
 * across assessments; the token lives in this tab only.
 */
import * as React from 'react';
import { readReviewToken as readToken, writeReviewToken as writeToken, type Api, type ApiError } from './api';

export type Me = { email: string; displayName: string };
export type Call = <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<T>;

/* ───────────────────────── session ───────────────────────── */

/** The reviewer's token for this tab; any request that comes back 401 signs out. */
export function useReviewerSession(api: Api) {
  const [token, setToken] = React.useState<string | null>(() => readToken());
  const [me, setMe] = React.useState<Me | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const signOut = React.useCallback(async (msg?: string) => {
    const t = readToken();
    writeToken(null);
    setToken(null);
    setMe(null);
    if (msg) setNotice(msg);
    if (t) api('POST', '/review/logout', { body: {}, token: t }).catch(() => undefined);
  }, [api]);

  React.useEffect(() => {
    if (!token) return;
    api<Me>('GET', '/review/me', { token })
      .then(setMe)
      .catch((e: ApiError) => { if (e.status === 401) void signOut(e.message); });
  }, [api, token, signOut]);

  const call = React.useCallback(async <T,>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
    try {
      return await api<T>(method, path, { body, token });
    } catch (e) {
      if ((e as ApiError).status === 401) void signOut((e as ApiError).message);
      throw e;
    }
  }, [api, token, signOut]);

  const signedIn = (t: string, who: Me) => { writeToken(t); setToken(t); setMe(who); setNotice(null); };
  return { token, me, notice, setNotice, signOut, call, signedIn };
}
