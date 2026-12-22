/**
 * deviceHistory.ts — has anybody ever signed in on this device, and is it a kiosk?
 *
 * A first launch lands on sign-up rather than sign-in: someone opening Lyne
 * for the first time almost always needs an account, and the sign-in form is
 * where they were starting to type one. Once any account has signed in here,
 * the device is a returning one and opens on sign-in, as before.
 *
 * A kiosk is remembered as one, so that a tablet restarted with no connection
 * says so at the size of a lobby, before it can ask the server what it is.
 *
 * Only booleans are stored. Nothing about who signed in.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { station } from './station';

const KEY = 'lyne.device.has-signed-in';
const KIOSK_KEY = 'lyne.device.is-kiosk';

let kioskDevice = station !== null;
const watchers = new Set<() => void>();
const noteKiosk = (is: boolean) => { kioskDevice = is; watchers.forEach((tell) => tell()); };
if (!station) {
  AsyncStorage.getItem(KIOSK_KEY).then((v) => { if (v === '1') noteKiosk(true); }).catch(() => {});
}

/** Called with who is signed in, each time that is settled. */
export async function markKioskDevice(is: boolean): Promise<void> {
  if (is === kioskDevice) return;
  noteKiosk(is);
  try { await AsyncStorage.setItem(KIOSK_KEY, is ? '1' : '0'); } catch { /* a missed write only costs the size of one message */ }
}

/** This device stands in a lobby: Lyne Station, or a tablet last signed in as a kiosk. */
export function useKioskDevice(): boolean {
  return useSyncExternalStore(
    (tell) => { watchers.add(tell); return () => { watchers.delete(tell); }; },
    () => kioskDevice,
  );
}

export async function markDeviceSignedIn(): Promise<void> {
  try { await AsyncStorage.setItem(KEY, '1'); } catch { /* a missed write only costs the default screen */ }
}

/**
 * null while reading; then whether the device has seen a sign-in before.
 *
 * `signedInNow` flips the answer to true for the rest of the session the
 * moment anybody signs in. Without it the value was read once at launch, so
 * signing in and then out on a fresh install still opened Create account —
 * the device was "new" according to a reading taken before the sign-in.
 */
export function useReturningDevice(signedInNow = false): boolean | null {
  const [returning, setReturning] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(KEY)
      .then(v => { if (live) setReturning(prev => prev === true || v === '1'); })
      .catch(() => { if (live) setReturning(true); });
    return () => { live = false; };
  }, []);
  useEffect(() => { if (signedInNow) setReturning(true); }, [signedInNow]);
  return returning;
}
