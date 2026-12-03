import { Routes, Route, Navigate } from 'react-router-dom';
import { useAdminAuth } from './hooks/useAdminAuth';
import LoginPage from './pages/Login';
import StaffDashboard from './pages/StaffDashboard';
import SupervisorDashboard from './pages/SupervisorDashboard';
import ManagerDashboard from './pages/ManagerDashboard';
import ExecutiveDashboard from './pages/ExecutiveDashboard';
import LoadingScreen from './components/LoadingScreen';
import IdleGuard from './components/IdleGuard';
import DesignPreview from './pages/DesignPreview';
import BoardPreview from './pages/BoardPreview';
import RedesignPreview from './pages/redesign/RedesignPreview';
import KioskApp from './kiosk/KioskApp';
import SetupWizard, { SETUP_LATER_KEY } from './pages/SetupWizard';
import DesktopSetup from './pages/DesktopSetup';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '@/lib/apiClient';

function ProtectedRoute({ children, roles }: { children: React.ReactNode; roles?: string[] }) {
  const { admin, loading, logout } = useAdminAuth();
  if (loading) return <LoadingScreen />;
  if (!admin) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(admin.role)) return <Navigate to="/" replace />;
  // Every signed-in screen is signed out when it has been left unattended.
  return <IdleGuard onIdle={logout}>{children}</IdleGuard>;
}

function RoleRouter() {
  const { admin, loading } = useAdminAuth();
  /* A business with no branches has nothing any dashboard can show, and no
     screen that would let you fix it — so an executive lands in setup instead
     of on an empty overview. Only executives can create the first branch, so
     nobody else is sent here. */
  const branches = useQuery({
    queryKey: ['setup-branches', admin?.staffRecord.business_id],
    queryFn: () => api.get<any[]>(`/branches?business_id=${admin!.staffRecord.business_id}`),
    enabled: !!admin?.staffRecord.business_id && admin?.role === 'executive',
    staleTime: 60_000,
  });

  if (loading) return <LoadingScreen />;
  if (!admin) return <Navigate to="/login" replace />;
  if (admin.role === 'executive') {
    if (branches.isLoading) return <LoadingScreen />;
    if (branches.data && branches.data.length === 0 && !finishingLater()) return <Navigate to="/setup" replace />;
  }
  switch (admin.role) {
    case 'executive':  return <Navigate to="/executive"  replace />;
    case 'manager':    return <Navigate to="/manager"    replace />;
    case 'supervisor': return <Navigate to="/supervisor" replace />;
    case 'line_staff': return <Navigate to="/staff"      replace />;
    /* A role with no dashboard. useAdminAuth refuses these at sign-in, so this
       is the safety net: sending them to /staff bounced back here forever and
       left a black window. */
    default:           return <SignOutUnknownRole />;
  }
}

/* "Save & Finish Later" in setup: the executive chose the empty dashboard for
   this sitting, and its Overview offers to finish. */
function finishingLater() {
  try { return sessionStorage.getItem(SETUP_LATER_KEY) === '1'; } catch { return false; }
}

function SignOutUnknownRole() {
  const { logout } = useAdminAuth();
  useEffect(() => { logout(); }, [logout]);
  return <LoadingScreen />;
}

export default function App() {
  /* Desktop first-launch setup runs BEFORE anything else — it is about this
     machine (licence, where downloads go, start-with-the-computer), not about
     a signed-in user, so it sits outside the auth routes entirely. Web builds
     have no electronAPI and skip it. */
  const [needsDesktopSetup, setNeedsDesktopSetup] = useState<boolean | null>(null);
  useEffect(() => {
    const api = (window as any).electronAPI;
    if (!api?.getSettings) { setNeedsDesktopSetup(false); return; }
    api.getSettings()
      .then((s: any) => setNeedsDesktopSetup(!s?.setupCompleted))
      .catch(() => setNeedsDesktopSetup(false));
  }, []);

  if (needsDesktopSetup === null) return <LoadingScreen />;
  if (needsDesktopSetup) return <DesktopSetup onFinish={() => setNeedsDesktopSetup(false)} />;

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/" element={<RoleRouter />} />
      <Route
        path="/setup"
        element={
          <ProtectedRoute roles={['executive']}>
            <SetupWizard onDone={() => { window.location.hash = '#/executive'; window.location.reload(); }} />
          </ProtectedRoute>
        }
      />

      {/* Design harness — dev builds only, so it can never ship. Lets the layout
          be reviewed without a linked Supabase login. */}
      {import.meta.env.DEV ? <Route path="/design-preview" element={<DesignPreview />} /> : null}
      {import.meta.env.DEV ? <Route path="/board-preview" element={<BoardPreview />} /> : null}
      {import.meta.env.DEV ? <Route path="/redesign-preview" element={<RedesignPreview />} /> : null}
      {import.meta.env.DEV ? <Route path="/kiosk-preview" element={<KioskApp />} /> : null}
      {/* First-run setup is auth-gated and only appears for a business with no
          branches, so it is otherwise impossible to review. */}
      {import.meta.env.DEV ? <Route path="/setup-preview" element={<SetupWizard />} /> : null}
      {/* The desktop wizard only runs on first launch in Electron, so this is
          the only way to review it in a browser. */}
      {import.meta.env.DEV ? <Route path="/desktop-setup-preview" element={<DesktopSetup />} /> : null}

      <Route
        path="/staff"
        element={
          <ProtectedRoute roles={['line_staff']}>
            <StaffDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/supervisor"
        element={
          <ProtectedRoute roles={['supervisor']}>
            <SupervisorDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/manager"
        element={
          <ProtectedRoute roles={['manager']}>
            <ManagerDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/executive"
        element={
          <ProtectedRoute roles={['executive']}>
            <ExecutiveDashboard />
          </ProtectedRoute>
        }
      />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
