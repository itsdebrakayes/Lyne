import { useState, useEffect, useRef, useCallback } from 'react';
import type { Session } from '@supabase/supabase-js';
import api, { supabase, isTransient } from '../lib/apiClient';
import { signInWithProvider, type SocialProvider, type SocialAuthResult } from '../lib/socialAuth';
import { clearAllDocuments } from '../lib/documentVault';
import { clearPendingSignup } from '../lib/pendingSignup';
import {
  clearLocalNotifications, forgetPushRegistration, refreshPushRegistration,
  retryPendingUnregister, unregisterPushDevice,
} from '../lib/notifications';
import { GOVERNMENT_TERMS, type SectorTerms } from '../lib/sectorTerms';
import { station } from '../lib/station';

/** Where the confirmation link lands; see apps/website AuthConfirmed. */
const SITE_URL = (process.env.EXPO_PUBLIC_SITE_URL || 'https://uselyne.com').replace(/\/+$/, '');

export interface UserProfile {
  id: string;
  supabase_uid?: string;
  full_name: string;
  email: string;
  phone?: string;
  national_id?: string;
  trn?: string;
  is_premium?: boolean | number;
}

// The staff record /auth/me returns. Only the kiosk_clerk role is accepted on
// the mobile app; every other staff role is rejected below.
interface StaffRecord {
  id: string;
  full_name: string;
  role_name: string;
  role_label?: string;
  branch_id?: string;
  branch_name?: string;
  business_id?: string;
  business_name?: string;
  /** What this tenant's sector calls the people it serves. /auth/me always
   *  sends it; the government wording is the server-side fallback. */
  terms?: SectorTerms;
}

interface AuthMe {
  type: 'user' | 'staff';
  record: UserProfile & StaffRecord;
}

// A logged-in kiosk clerk — the branch intake actor. Distinct from a customer:
// they don't have a queue ticket of their own, they add walk-ins for others.
export interface KioskActor {
  staffId: string;
  name: string;
  branchId: string;
  branchName: string;
  businessName: string;
  roleLabel: string;
  /** The kiosk is the one mobile screen that belongs to a single tenant, so it
   *  is the one that can — and must — speak that tenant's language. A credit
   *  union's front desk should not be asking a clerk to type in a "Customer". */
  terms: SectorTerms;
}

/** The kiosk as /auth/me describes it: a signed-in kiosk clerk, or a paired Lyne Station. */
function kioskFrom(record: StaffRecord & { branch_id: string }): KioskActor {
  return {
    staffId:      record.id,
    name:         record.full_name,
    branchId:     record.branch_id,
    branchName:   record.branch_name || 'this branch',
    businessName: record.business_name || '',
    roleLabel:    record.role_label || 'Kiosk Clerk',
    terms:        record.terms?.visitor?.many ? record.terms : GOVERNMENT_TERMS,
  };
}

export const useAuth = () => {
  const [user, setUser]     = useState<UserProfile | null>(null);
  const [kiosk, setKiosk]   = useState<KioskActor | null>(null);
  const [loading, setLoading] = useState(true);
  /* Signed in, but we could not reach the API to load the profile. Distinct
     from `!user`, which means genuinely signed out — the screens that read
     this must not offer a password box to somebody who already has a session. */
  const [unreachable, setUnreachable] = useState(false);

  // Guards against the re-entrant sync loop: track the Supabase uid we have
  // already synced, and whether a sync is currently in flight. onAuthStateChange
  // fires on every TOKEN_REFRESHED (roughly hourly, plus on focus); without these
  // guards each event would call sync-user again and, on any transient failure,
  // retry in a tight loop.
  const syncedUid = useRef<string | null>(null);
  const inFlight  = useRef(false);

  const syncMobileUser = useCallback(async (metadata?: Record<string, string>) => {
    await api.post('/auth/sync-user', metadata || {});
    const me = await api.get<AuthMe>('/auth/me');
    if (me.type === 'user') {
      setKiosk(null);
      setUser(me.record);
      refreshPushRegistration(me.record.id);
      return me.record;
    }
    // The one staff role the mobile app serves: a kiosk clerk, who logs in here
    // to add walk-in customers on the branch's behalf. Everyone else (managers,
    // executives, line staff) belongs on the admin desktop, not the phone.
    if (me.type === 'staff' && me.record?.role_name === 'kiosk_clerk') {
      if (!me.record.branch_id) {
        await supabase.auth.signOut();
        setUser(null); setKiosk(null);
        /* Carries a status so the catch in applySession reads it as a refusal
           rather than a connectivity failure. This account is genuinely not
           usable here, and no amount of signal will change that. */
        throw Object.assign(
          new Error('This kiosk account is not assigned to a branch. Ask an administrator to set one.'),
          { status: 403 },
        );
      }
      setUser(null);
      setKiosk(kioskFrom({ ...me.record, branch_id: me.record.branch_id }));
      return me.record;
    }
    await supabase.auth.signOut();
    setUser(null); setKiosk(null);
    throw Object.assign(
      new Error('This account is provisioned for admin access, not the mobile app.'),
      { status: 403 },
    );
  }, []);

  const applySession = useCallback(async (session: Session | null, force = false) => {
    const sbUser = session?.user ?? null;

    if (!sbUser) {
      syncedUid.current = null;
      retryPendingUnregister();
      setUser(null);
      setKiosk(null);
      setUnreachable(false);
      setLoading(false);
      return;
    }

    // Already synced this user and not explicitly forced (e.g. token refresh) —
    // nothing to do, so we never loop on repeated auth events.
    if (!force && syncedUid.current === sbUser.id) {
      setLoading(false);
      return;
    }
    if (inFlight.current) return;

    inFlight.current = true;
    setLoading(true);
    try {
      await syncMobileUser(sbUser.user_metadata as Record<string, string> | undefined);
      syncedUid.current = sbUser.id;
      setUnreachable(false);
    } catch (error) {
      /* Not being able to reach us is not the same as not being signed in.
         This catch used to clear the profile on ANY failure, so a dropped
         connection — a queue hall with bad signal, a phone coming back from
         the lock screen on the venue wifi — logged the person out and put a
         login form in front of somebody whose session was still perfectly
         valid. They then retype a password to fix a problem the password was
         never part of.

         A refusal still signs them out, because that one is real: the server
         looked at the token and said no. */
      /* isTransient, not isOffline. A 429 or a 5xx reached the server but says
         nothing about who the caller is, and treating either as a refusal is
         what was signing people out — see isTransient's note in apiClient. */
      if (isTransient(error)) {
        setUnreachable(true);
      } else {
        syncedUid.current = null;
        setUser(null);
        setKiosk(null);
      }
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [syncMobileUser]);

  /* A paired Lyne Station is the kiosk by its device token; nobody signs in. */
  const loadStation = useCallback(async () => {
    setLoading(true);
    try {
      const me = await api.get<AuthMe>('/auth/me');
      if (me.type === 'staff' && me.record?.role_name === 'kiosk_clerk' && me.record.branch_id) {
        setKiosk(kioskFrom({ ...me.record, branch_id: me.record.branch_id }));
      }
      setUnreachable(false);
    } catch (error) {
      setUnreachable(isTransient(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (station) { void loadStation(); return undefined; }
    let mounted = true;
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (mounted) applySession(session);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Only (re)sync the MySQL profile on real identity changes. Token refreshes
      // keep the same user, so they must not trigger another sync.
      if (event === 'SIGNED_OUT') { applySession(null); return; }
      if (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION') {
        /* A signed-in session means any sign-up waiting for its email code on
           this phone is finished, however it finished (the code, the link, or a
           plain sign-in). Left behind, the record reopened "Enter the code we
           emailed you" after the next sign-out instead of a fresh form. */
        if (session) clearPendingSignup();
        applySession(session);
      }
    });
    return () => { mounted = false; subscription.unsubscribe(); };
  }, [applySession, loadStation]);

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (!error) {
      try {
        await syncMobileUser();
        const { data: { session } } = await supabase.auth.getSession();
        syncedUid.current = session?.user?.id ?? null;
      } catch (syncError) {
        return { error: syncError as Error };
      }
    }
    return { error };
  };

  /**
   * Apple and Google, landing in exactly the state signIn leaves behind.
   *
   * The shape is deliberately the same as signIn's: get a Supabase session,
   * then immediately bootstrap the MySQL profile and record the synced uid.
   * onAuthStateChange would eventually do that by itself, but "eventually" is
   * the problem — the screen needs to know whether the profile load succeeded
   * before it stops showing a spinner, and a kiosk or admin account has to be
   * refused here rather than a moment later on a screen that already navigated.
   *
   * The metadata argument is what carries Apple's name through. Apple returns
   * it on the first authorisation only, so it goes straight into the same
   * sync-user call email sign-up uses for its full_name.
   */
  const signInWithSocial = async (provider: SocialProvider): Promise<SocialAuthResult> => {
    const result = await signInWithProvider(provider);
    if (result.status !== 'success') return result;

    try {
      await syncMobileUser(result.metadata);
      const { data: { session } } = await supabase.auth.getSession();
      syncedUid.current = session?.user?.id ?? null;
    } catch (syncError) {
      /* The provider accepted them but we could not finish. syncMobileUser has
         already signed them out of Supabase for a refusal (an admin account on
         the phone), so the message is the whole story the screen can tell. */
      const message = syncError instanceof Error
        ? syncError.message
        : 'Signed in, but your profile could not be loaded.';
      return { status: 'error', message };
    }
    return result;
  };

  const signUp = async (email: string, password: string, nameOrMeta: string | Record<string, string>): Promise<{ error: Error | null; needsConfirmation?: boolean }> => {
    const metadata: Record<string, string> = typeof nameOrMeta === 'string'
      ? { full_name: nameOrMeta }
      : nameOrMeta;
    /* The email carries a six-digit code the app takes directly, which signs
       the person in on this device with nothing to retype. Its link is the
       fallback, and lands on a page that says plainly whether it worked. */
    const { data, error } = await supabase.auth.signUp({
      email, password,
      options: { data: metadata, emailRedirectTo: `${SITE_URL}/auth/confirmed` },
    });
    if (error) return { error };
    /* An email that already belongs to a confirmed account does NOT come back
       as an error: Supabase returns a stand-in user with no identities, sends
       no email, and reports success. Without this check the person is told to
       wait for an email that never arrives. */
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return { error: new Error('An account with this email already exists. Sign in instead, reset your password, or use a different email.') };
    }
    // When the project requires email confirmation, signUp succeeds but returns
    // no session — we can't sync to the backend (it needs a token) until they
    // confirm, so surface that instead of failing on the sync call.
    if (!data.session) return { error: null, needsConfirmation: true };
    try {
      await syncMobileUser(metadata);
      syncedUid.current = data.session.user.id;
    } catch (syncError) {
      return { error: syncError as Error };
    }
    return { error: null };
  };

  /**
   * The code from the confirmation email. Supabase returns a session for it,
   * so the person is signed in on the device they signed up on without
   * typing their email or password again; the profile is then bootstrapped
   * exactly as signIn does.
   */
  const verifySignupCode = async (email: string, code: string, metadata?: Record<string, string>): Promise<{ error: Error | null }> => {
    const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'signup' });
    if (error) return { error };
    try {
      /* After an app restart the form is gone, but the profile fields went up
         with signUp as account metadata, so take them from the session. */
      const stored = (data.session?.user?.user_metadata || {}) as Record<string, unknown>;
      const fromAccount: Record<string, string> = {};
      for (const key of ['full_name', 'phone', 'date_of_birth']) {
        if (typeof stored[key] === 'string') fromAccount[key] = stored[key] as string;
      }
      await syncMobileUser(metadata ?? fromAccount);
      const { data: { session } } = await supabase.auth.getSession();
      syncedUid.current = session?.user?.id ?? null;
    } catch (syncError) {
      return { error: syncError as Error };
    }
    return { error: null };
  };

  const resendSignupCode = async (email: string): Promise<{ error: Error | null }> => {
    const { error } = await supabase.auth.resend({
      type: 'signup', email,
      options: { emailRedirectTo: `${SITE_URL}/auth/confirmed` },
    });
    return { error };
  };

  const signOut = async () => {
    syncedUid.current = null;
    /* The privacy policy promises this: "Signing out erases every
       identification number held on that device." These numbers are in the
       device keychain and nowhere else — not on our server — so if they are
       not cleared here they are not cleared anywhere, and the next person to
       sign in on this phone inherits the last person's TRN. */
    await clearAllDocuments();
    /* Nothing from a sign-up survives a sign-out (or a deleted account): the
       next person sees the fresh Sign in and Create account forms. */
    await clearPendingSignup();
    /* Before the session goes: this phone must stop receiving the account's
       alerts ("you're being called") the moment nobody is signed in on it. */
    await unregisterPushDevice();
    forgetPushRegistration();
    await clearLocalNotifications();
    await supabase.auth.signOut();
    setUser(null);
    setKiosk(null);
    setUnreachable(false);
  };

  /* Try the profile load again with the session already in hand.
     `force` matters: the guard in applySession short-circuits a uid it thinks
     is already synced, and after a failed load that is exactly the uid we need
     to retry. */
  const retrySession = useCallback(async () => {
    if (station) { await loadStation(); return; }
    const { data: { session } } = await supabase.auth.getSession();
    await applySession(session, true);
  }, [applySession, loadStation]);

  // Re-reads the profile after an edit (e.g. adding a document) so the
  // screen reflects the saved values immediately.
  const refreshProfile = useCallback(async () => {
    const me = await api.get<AuthMe>('/auth/me');
    if (me.type === 'user') setUser(me.record);
    return me.record;
  }, []);

  return { user, kiosk, loading, unreachable, signIn, signUp, verifySignupCode, resendSignupCode, signInWithSocial, signOut, refreshProfile, retrySession };
};
