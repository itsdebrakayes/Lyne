/**
 * station.ts — this app's web build running inside Lyne Station (apps/station),
 * the app that turns a Windows PC into a kiosk.
 *
 * Station's preload script hands the page the device's own token, and only on
 * Lyne's own origin. With it the kiosk calls the API as the paired device
 * (`Authorization: Station <token>`), so nobody signs in on a machine the public
 * can touch. Everywhere else (the phone app, a browser) this is null and the
 * app signs in with Supabase as it always has.
 */
import { Platform } from 'react-native';

export interface StationBridge {
  /** The device token, as Station stored it when the device was paired. */
  token: string;
  /** Station's version, for support. */
  version: string;
  /** The API says this device is no longer paired: Station shows a new code. */
  unpaired: () => void;
}

export const station: StationBridge | null = Platform.OS === 'web'
  && typeof window !== 'undefined'
  && typeof (window as { lyneStation?: StationBridge }).lyneStation?.token === 'string'
  ? (window as unknown as { lyneStation: StationBridge }).lyneStation
  : null;
