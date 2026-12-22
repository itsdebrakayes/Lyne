import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { ActivityIndicator, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useAuth } from '../hooks/useAuth';
import { markDeviceSignedIn, markKioskDevice, useKioskDevice, useReturningDevice } from '../lib/deviceHistory';
import { colors } from '../lib/theme';
import OfflineState from '../components/OfflineState';
import { KioskUnreachable } from '../screens/kiosk/Blocks';
import BusyTimesScreen from '../screens/main/BusyTimesScreen';
import WeekPlannerScreen from '../screens/main/WeekPlannerScreen';
import LineHelperScreen from '../screens/main/LineHelperScreen';
import HelperHoldScreen from '../screens/main/HelperHoldScreen';

// Auth screens
import AuthScreen     from '../screens/auth/AuthScreen';

// Main screens
import HomeScreen       from '../screens/main/HomeScreen';
import SearchScreen     from '../screens/main/SearchScreen';
import SavedScreen      from '../screens/main/SavedScreen';
import HistoryScreen    from '../screens/main/HistoryScreen';
import NotificationsScreen from '../screens/main/NotificationsScreen';
import ProfileScreen    from '../screens/main/ProfileScreen';
import PlanVisitScreen  from '../screens/main/PlanVisitScreen';
import SessionScreen    from '../screens/main/SessionScreen';
import CourtCheckInScreen from '../screens/main/CourtCheckInScreen';
import CourtDateScreen from '../screens/main/CourtDateScreen';
import HelpScreen       from '../screens/main/HelpScreen';
import AgencyHelpScreen from '../screens/main/AgencyHelpScreen';
import DocumentCaptureScreen from '../screens/main/DocumentCaptureScreen';
import LegalScreen from '../screens/main/LegalScreen';
import PrivacySecurityScreen from '../screens/main/PrivacySecurityScreen';
import AccountScreen from '../screens/main/AccountScreen';

// Queue flow screens
import BusinessScreen   from '../screens/queue/BusinessScreen';
import BranchScreen     from '../screens/queue/BranchScreen';
import ServiceScreen    from '../screens/queue/ServiceScreen';
import JoinQueueScreen  from '../screens/queue/JoinQueueScreen';
import QueueMapScreen   from '../screens/queue/QueueMapScreen';
import TicketScreen     from '../screens/queue/TicketScreen';

// Kiosk clerk (branch intake actor — adds walk-ins, not a customer)
import KioskScreen      from '../screens/kiosk/KioskScreen';

export type RootStackParamList = {
  Auth:       { mode?: 'signin' | 'signup' } | undefined;
  Kiosk:      undefined;
  Main:       undefined;
  History:    undefined;
  Notifications: undefined;
  Help:       undefined;
  AgencyHelp: { slug: string };
  DocumentCapture: { field: 'national_id' | 'trn' };
  PrivacySecurity: undefined;
  Account: undefined;
  Legal:      { tab?: 'privacy' | 'terms' } | undefined;
  Plan:       { businessId?: string; branchId?: string } | undefined;
  /* The Predictive Insights screens. Each carries the branch it is about rather
     than reading a global selection, so a deep link or a back-stack entry lands
     on the same data it was opened with. */
  BusyTimes:  { businessId: string; branchId: string; branchName?: string; serviceId?: string };
  WeekPlanner:{ businessId: string; branchId: string; branchName?: string; serviceId?: string; targetDow?: number };
  LineHelper: { businessId: string; branchId: string; branchName?: string; serviceId?: string; serviceName?: string; targetHour?: number; targetDow?: number;
    /** Editing: the helper this one replaces, released only once the new one is confirmed. */
    replaceHelperId?: string };
  /** justScheduled: arrived straight from booking, so show Done and Change Time. */
  HelperHold: { helperId?: string; justScheduled?: boolean; editFrom?: RootStackParamList['LineHelper'] } | undefined;
  /* A sitting you must hold a place at in advance — only reachable when one is
     actually open, so the app never shows a door that leads nowhere. */
  Session:    { sessionId: string };
  /** A court: check in with the number on the summons or ticket. */
  CourtCheckIn: { businessId?: string; businessName?: string } | undefined;
  /** A court date already set by the court: follow it, see the courtroom and the usual wait. */
  CourtDate: { businessId: string; businessName?: string };
  Business:   { businessId: string; businessName: string };
  Branch:     { businessId: string; branchId: string; branchName: string };
  Service:    { businessId: string; branchId: string };
  JoinQueue:  { businessId: string; branchId: string; serviceId: string; serviceName?: string };
  QueueMap:   { businessId: string; branchId: string; serviceId: string; serviceName?: string };
  Ticket:     { ticketId?: string; businessId?: string; branchId?: string; serviceId?: string };
};

export type TabParamList = {
  Home:    undefined;
  Search:  undefined;
  Saved:   undefined;
  Profile: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab   = createBottomTabNavigator<TabParamList>();

function MainTabs() {
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarStyle: { display: 'none' },
        tabBarActiveTintColor:   '#15151a',
        tabBarInactiveTintColor: '#8b8b93',
        tabBarIcon: ({ focused, color, size }) => {
          const icons: Record<string, [string, string]> = {
            Home:    ['home',           'home-outline'],
            Search:  ['search',         'search-outline'],
            Saved:   ['bookmark',       'bookmark-outline'],
            Profile: ['person-circle',  'person-circle-outline'],
          };
          const [active, inactive] = icons[route.name] || ['help', 'help-outline'];
          return <Ionicons name={(focused ? active : inactive) as any} size={size} color={color} />;
        },
      })}
    >
      <Tab.Screen name="Home"    component={HomeScreen}    />
      <Tab.Screen name="Search"  component={SearchScreen}  />
      <Tab.Screen name="Saved"   component={SavedScreen}   />
      <Tab.Screen name="Profile" component={ProfileScreen} />
    </Tab.Navigator>
  );
}

function AuthStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="Auth" component={AuthScreen} />
    </Stack.Navigator>
  );
}

export default function AppNavigator({ onReady }: { onReady?: () => void } = {}) {
  const { user, kiosk, loading, unreachable, retrySession } = useAuth();
  const returning = useReturningDevice(Boolean(user || kiosk));
  const kioskDevice = useKioskDevice();
  React.useEffect(() => {
    if (!user && !kiosk) return;
    void markDeviceSignedIn();
    void markKioskDevice(Boolean(kiosk));
  }, [user, kiosk]);
  /* Tells the launch animation it may fade: the session is settled, so what
     sits underneath is the real first screen, not this spinner. */
  const settled = !loading && returning !== null;
  React.useEffect(() => { if (settled) onReady?.(); }, [settled, onReady]);

  /* Signed in, but the profile could not be loaded because we could not reach
     the API. The old behaviour fell through to the auth stack, which asks for
     a password to solve a connectivity problem — and implies the session was
     lost when it is sitting intact on the device. Say what is actually wrong
     and offer the only thing that helps, which is trying again. A kiosk
     tries by itself, and keeps saying so while it does. */
  if (unreachable && !user && !kiosk && kioskDevice) return <KioskUnreachable onRetry={retrySession} />;
  if (!loading && unreachable && !user && !kiosk) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <OfflineState onRetry={() => { void retrySession(); }} />
      </View>
    );
  }

  if (loading || returning === null) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  return (
    <NavigationContainer>
      {/* One transition for the whole stack. The native stack default varies by
          platform and by how a screen is pushed, so screens arrived
          inconsistently — some sliding, some fading. `slide_from_right` is the
          iOS convention and, crucially, it is the gesture users already expect
          to reverse with a swipe back. */}
      <Stack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
        {kiosk ? (
          // A kiosk clerk gets a single-purpose console — no customer tabs, no
          // queue-joining flow. Their whole job is adding walk-ins for others.
          <Stack.Screen name="Kiosk" component={KioskScreen} />
        ) : !user ? (
          /* Sign in and create account are one screen; a device nobody has
             signed in on opens it in Create account (lib/deviceHistory.ts). */
          <>
            <Stack.Screen name="Auth" component={AuthScreen} initialParams={{ mode: returning ? 'signin' : 'signup' }} />
            {/* Readable before an account exists: sign-up asks people to accept them. */}
            <Stack.Screen name="Legal" component={LegalScreen} />
          </>
        ) : (
          <>
            <Stack.Screen name="Main"      component={MainTabs}        />
            <Stack.Screen name="History"   component={HistoryScreen}   />
            <Stack.Screen name="Notifications" component={NotificationsScreen} />
            <Stack.Screen name="Help"      component={HelpScreen}      />
            <Stack.Screen name="AgencyHelp" component={AgencyHelpScreen} />
            <Stack.Screen name="DocumentCapture" component={DocumentCaptureScreen} />
            <Stack.Screen name="PrivacySecurity" component={PrivacySecurityScreen} />
            <Stack.Screen name="Account"   component={AccountScreen}   />
            <Stack.Screen name="Legal"     component={LegalScreen}     />
            <Stack.Screen name="Plan"      component={PlanVisitScreen} />
            <Stack.Screen name="Session"   component={SessionScreen}   />
            <Stack.Screen name="CourtCheckIn" component={CourtCheckInScreen} />
            <Stack.Screen name="CourtDate" component={CourtDateScreen} />
      <Stack.Screen name="BusyTimes" component={BusyTimesScreen} />
      <Stack.Screen name="WeekPlanner" component={WeekPlannerScreen} />
      <Stack.Screen name="LineHelper" component={LineHelperScreen} />
      <Stack.Screen name="HelperHold" component={HelperHoldScreen} />
            <Stack.Screen name="Business"  component={BusinessScreen}  />
            <Stack.Screen name="Branch"    component={BranchScreen}    />
            <Stack.Screen name="Service"   component={ServiceScreen}   />
            <Stack.Screen name="QueueMap"  component={QueueMapScreen}  />
            <Stack.Screen name="JoinQueue" component={JoinQueueScreen} />
            <Stack.Screen name="Ticket"    component={TicketScreen}    options={{ gestureEnabled: false }} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
