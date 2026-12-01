import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { DashboardPage } from './pages/DashboardPage';
import {
  ForgotPasswordPage,
  LoginPage,
  ResetPasswordPage,
  SignupPage,
  VerifyEmailPage,
} from './pages/auth/AccountPages';
import { PrivacyPage, TermsPage } from './pages/LegalPages';

const FullScreenSpinner: React.FC = () => (
  <div className="min-h-screen bg-slate-950 flex items-center justify-center" role="status" aria-label="Loading">
    <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
  </div>
);

/** Logged-in users only; others go to /login and come back here afterwards. */
const RequireAuth: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { user } = useAuth();
  const location = useLocation();
  if (user === undefined) return <FullScreenSpinner />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return children;
};

/** Login/sign-up pages make no sense when already logged in. */
const GuestOnly: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { user } = useAuth();
  if (user === undefined) return <FullScreenSpinner />;
  return user ? <Navigate to="/" replace /> : children;
};

const AppRoutes: React.FC = () => {
  const { user } = useAuth();
  return (
    <Routes>
      <Route
        path="/"
        element={
          <RequireAuth>
            {/* keyed by user: switching accounts starts from a clean dashboard and chat */}
            <DashboardPage key={user?.id} />
          </RequireAuth>
        }
      />
      <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
      <Route path="/signup" element={<GuestOnly><SignupPage /></GuestOnly>} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
};

export const App: React.FC = () => (
  <BrowserRouter>
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  </BrowserRouter>
);

export default App;
