import * as React from 'react';
import { Toaster } from '@/components/ui/toaster';
import { Toaster as Sonner } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { ThemeProvider } from 'next-themes';
import { ResponsivePage } from './components/ResponsivePage';
import { CookieConsent } from './components/lyne/CookieConsent';
import { SkipToContent } from './components/SkipToContent';

// Marketing
import MarketingHome from './pages/MarketingHome';

import About from './pages/About';
import JoinUs from './pages/JoinUs';
import Privacy from './pages/Privacy';
import Terms from './pages/Terms';
import Cookies from './pages/Cookies';
import Refunds from './pages/Refunds';
import DeleteAccount from './pages/DeleteAccount';
import Download from './pages/Download';
import GetApp from './pages/GetApp';
import NotFound from './pages/NotFound';
import AuthConfirmed from './pages/AuthConfirmed';
import { ScrollToTop } from './components/ScrollToTop';
import useSeo from './lib/useSeo';
import MobileMarketingHome from './pages/mobile/MobileMarketingHome';
import MobileAbout from './pages/mobile/MobileAbout';
import MobileJoinUs from './pages/mobile/MobileJoinUs';
import MobilePrivacy from './pages/mobile/MobilePrivacy';
import MobileTerms from './pages/mobile/MobileTerms';
import MobileCookies from './pages/mobile/MobileCookies';
import MobileRefunds from './pages/mobile/MobileRefunds';
import MobileDeleteAccount from './pages/mobile/MobileDeleteAccount';
import MobileDownload from './pages/mobile/MobileDownload';
import MobileNotFound from './pages/mobile/MobileNotFound';

// The account portal needs Supabase values that are intentionally not part of
// the public repository. Load it only for /account so missing account secrets
// can never prevent the public marketing and legal pages from starting.
const Account = React.lazy(() => import('./pages/Account'));
const StopTexts = React.lazy(() => import('./pages/StopTexts'));
/* DKS Technologies hiring assessment. Unlisted: not in the nav, footer or
   sitemap, served with noindex, and removed once hiring for the round is done. */
const AssessCandidate = React.lazy(() => import('./pages/assess/Candidate'));
const AssessReview = React.lazy(() => import('./pages/assess/Review'));
const ImplementationCandidate = React.lazy(() => import('./pages/assess/implementation/Candidate'));
const ImplementationReview = React.lazy(() => import('./pages/assess/implementation/Review'));
const accountPortalConfigured = Boolean(
  import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY,
);

/* Lyne 1.0 is free, so the Premium account portal (plan, price, Stripe
   checkout) is closed: /account is a plain 404. Mirrors PAYMENTS_ENABLED in
   apps/backend/src/lib/premium.js and apps/mobile/src/lib/features.ts. */
const PAYMENTS_ENABLED = false;

function AccountRoute() {
  if (!PAYMENTS_ENABLED || !accountPortalConfigured) {
    return <ResponsivePage desktop={<NotFound />} mobile={<MobileNotFound />} />;
  }

  return (
    <React.Suspense fallback={null}>
      <Account />
    </React.Suspense>
  );
}

/**
 * Route wrapper that sets the page's own title, description and canonical.
 *
 * Written once here rather than inside each page, because every route has a
 * desktop and a mobile component and the words describing the page are a
 * property of the ROUTE, not of which layout happened to render.
 *
 * The descriptions are written for a search result, not for the page: each one
 * has to make sense read on its own, next to nine competitors, by somebody who
 * has not seen the site. That is also what an answer engine quotes.
 */
/** The Lyne cookie banner belongs to Lyne pages; the assessment sets no cookies. */
function LyneConsent() {
  const { pathname } = useLocation();
  if (pathname === '/assess' || pathname.startsWith('/assess/')) return null;
  return <CookieConsent />;
}

function AssessFallback() {
  return <div style={{ minHeight: '100vh', background: '#0A0B0F' }} />;
}

function Seo({
  title, description, path, children,
}: { title: string; description: string; path: string; children: React.ReactNode }) {
  useSeo({ title, description, path });
  return <>{children}</>;
}

function App() {
  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <ScrollToTop />
          <SkipToContent />
          {/* Before <Routes> on purpose: a keyboard user meets the outstanding
              consent question on their second Tab rather than after the whole
              page. It is positioned at the bottom of the viewport visually. */}
          <LyneConsent />
          <Routes>
            <Route path="/" element={
              <Seo
                path="/"
                title="Lyne — Skip the Wait, Hold Your Spot From Your Phone"
                description="See how long the wait is before you leave home, join the line from your phone, and arrive when you are nearly up. Live queue times for agencies, banks and credit unions in Jamaica.">
                <ResponsivePage desktop={<MarketingHome />} mobile={<MobileMarketingHome />} />
              </Seo>} />
            <Route path="/about" element={
              <Seo
                path="/about"
                title="About Lyne — Why We Built a Better Queue"
                description="Lyne is a Jamaican queue management platform built to end the waiting room. Learn who we are, the problem we set out to fix, and how virtual queueing works.">
                <ResponsivePage desktop={<About />} mobile={<MobileAbout />} />
              </Seo>} />
            <Route path="/join-us" element={
              <Seo
                path="/join-us"
                title="Bring Lyne to Your Branch"
                description="Give your customers live wait times and let them hold their place from their phone, while your staff work from a live queue dashboard. Talk to us about your branches.">
                <ResponsivePage desktop={<JoinUs />} mobile={<MobileJoinUs />} />
              </Seo>} />
            <Route path="/privacy" element={
              <Seo
                path="/privacy"
                title="Privacy Policy"
                description="How Lyne collects, uses and protects your personal information, what we keep, and the choices you have.">
                <ResponsivePage desktop={<Privacy />} mobile={<MobilePrivacy />} />
              </Seo>} />
            <Route path="/terms" element={
              <Seo
                path="/terms"
                title="Terms of Service"
                description="The terms that apply when you use Lyne to join a queue or manage one.">
                <ResponsivePage desktop={<Terms />} mobile={<MobileTerms />} />
              </Seo>} />
            <Route path="/cookies" element={
              <Seo
                path="/cookies"
                title="Cookie Policy"
                description="Lyne sets no cookies and runs no trackers. See exactly what is stored on your device, what it is for, and how to change your choice.">
                <ResponsivePage desktop={<Cookies />} mobile={<MobileCookies />} />
              </Seo>} />
            <Route path="/refunds" element={
              <Seo
                path="/refunds"
                title="Refund and Cancellation Policy"
                description="How to cancel a Lyne subscription and when a refund is available. Cancelling is always as easy as subscribing.">
                <ResponsivePage desktop={<Refunds />} mobile={<MobileRefunds />} />
              </Seo>} />
            <Route path="/download" element={
              <Seo
                path="/download"
                title="Download Lyne Admin for Desktop"
                description="Install the Lyne Admin console on a Windows or Mac computer at your branch. Requires an account issued by Lyne under an active agreement — there is no sign-up.">
                <ResponsivePage desktop={<Download />} mobile={<MobileDownload />} />
              </Seo>} />
            <Route path="/get-the-app" element={
              <Seo
                path="/get-the-app"
                title="Get the Lyne app"
                description="Lyne is free on Google Play and the App Store. Join a line from your phone, see your live place, and get a notification when it is your turn.">
                <ResponsivePage desktop={<GetApp />} mobile={<GetApp mobile />} />
              </Seo>} />
            <Route path="/delete-account" element={
              <Seo
                path="/delete-account"
                title="Delete Your Account"
                description="How to delete your Lyne account and everything on it, from inside the app or without it. What is removed, what is kept, and how to ask us.">
                <ResponsivePage desktop={<DeleteAccount />} mobile={<MobileDeleteAccount />} />
              </Seo>} />
            {/* Where the link in a text lands. No index entry: it is one person's. */}
            <Route path="/stop/:code" element={<StopTexts />} />
            {/* Where the confirmation email's link lands. One layout serves
                both widths; it is a single card. */}
            <Route path="/auth/confirmed" element={
              <Seo
                path="/auth/confirmed"
                title="Email confirmation — Lyne"
                description="Confirms the email address for a new Lyne account and returns you to the app.">
                <AuthConfirmed />
              </Seo>} />
            {/* Deliberately absent from the nav, the footer and the sitemap.
                Typing the URL renders <NotFound /> unless the visitor arrived
                from the app with a valid handoff — see pages/Account.tsx. */}
            <Route
              path="/account"
              element={<AccountRoute />}
            />
            <Route path="/assess" element={<React.Suspense fallback={<AssessFallback />}><AssessCandidate /></React.Suspense>} />
            <Route path="/assess/review" element={<React.Suspense fallback={<AssessFallback />}><AssessReview /></React.Suspense>} />
            <Route path="/assess/implementation" element={<React.Suspense fallback={<AssessFallback />}><ImplementationCandidate /></React.Suspense>} />
            <Route path="/assess/implementation/review" element={<React.Suspense fallback={<AssessFallback />}><ImplementationReview /></React.Suspense>} />
            <Route path="*" element={<ResponsivePage desktop={<NotFound />} mobile={<MobileNotFound />} />} />
          </Routes>
        </BrowserRouter>
      </TooltipProvider>
    </ThemeProvider>
  );
}

export default App;
