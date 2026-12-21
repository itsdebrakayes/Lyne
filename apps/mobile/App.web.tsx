/**
 * App.web.tsx — the web build of this app is the kiosk and nothing else.
 *
 * It is served at admin.uselyne.com/kiosk/ for Lyne Station (apps/station),
 * which loads it full screen on a paired Windows PC and gives it the device's
 * token (src/lib/station.ts). The kiosk screen is the same one the iPad kiosk
 * runs; only how it proves who it is differs. The phone app's other screens are
 * not part of this build, and in an ordinary browser, with no Station, the page
 * says what it is for and does nothing else.
 */
import React from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  useFonts,
  Manrope_400Regular,
  Manrope_500Medium,
  Manrope_600SemiBold,
  Manrope_700Bold,
  Manrope_800ExtraBold,
} from '@expo-google-fonts/manrope';
import { Cormorant_600SemiBold_Italic } from '@expo-google-fonts/cormorant';
import { createQueryClient } from './src/lib/queryClient';
import { ThemeProvider } from './src/lib/ThemeProvider';
import OfflineBanner from './src/components/OfflineBanner';
import OfflineState from './src/components/OfflineState';
import { startNetworkWatch } from './src/lib/network';
import { colors, font } from './src/lib/theme';
import { useAuth } from './src/hooks/useAuth';
import { station } from './src/lib/station';
import KioskScreen from './src/screens/kiosk/KioskScreen';

startNetworkWatch();
const queryClient = createQueryClient();

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
      <Text style={{ fontFamily: font.extra, fontSize: 28, color: colors.text, textAlign: 'center' }}>{title}</Text>
      <Text style={{ fontFamily: font.medium, fontSize: 17, lineHeight: 26, color: colors.muted, textAlign: 'center', marginTop: 12, maxWidth: 520 }}>{body}</Text>
    </View>
  );
}

function StationKiosk() {
  const { kiosk, loading, unreachable, retrySession } = useAuth();
  if (loading) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }
  if (unreachable) return <OfflineState onRetry={() => { void retrySession(); }} />;
  if (!kiosk) return <Notice title="This device is not a kiosk" body="A manager can pair it as a kiosk in Lyne Admin, under Settings, Kiosks & Screens." />;
  return <KioskScreen />;
}

export default function App() {
  const [fontsLoaded] = useFonts({
    Manrope_400Regular,
    Manrope_500Medium,
    Manrope_600SemiBold,
    Manrope_700Bold,
    Manrope_800ExtraBold,
    Cormorant_600SemiBold_Italic,
  });
  if (!fontsLoaded) return <View style={{ flex: 1, backgroundColor: '#0C1B40' }} />;
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <View style={{ flex: 1 }}>
            <OfflineBanner />
            <View style={{ flex: 1 }}>
              {station
                ? <StationKiosk />
                : <Notice title="Lyne Kiosk" body="This page runs on a kiosk set up with Lyne Station. To set one up, install Lyne Station on the kiosk's computer and pair it in Lyne Admin." />}
            </View>
          </View>
        </QueryClientProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
