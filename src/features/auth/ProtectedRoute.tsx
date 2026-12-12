import { Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from './useAuth';

function AuthLoading() {
  return (
    <main className="app-shell">
      <p className="loading-state">იტვირთება...</p>
    </main>
  );
}

export function ProtectedRoute({
  children,
  requireApproved = false,
  requireAdmin = false,
  allowUnapproved = false,
}: {
  children: ReactNode;
  requireApproved?: boolean;
  requireAdmin?: boolean;
  allowUnapproved?: boolean;
}) {
  const { ready, isRegistered, isAnonymous, hasLegacySession, access, accessReady, accessError } = useAuth();
  const location = useLocation();

  if (!ready || (isRegistered && !accessReady) || (isAnonymous && hasLegacySession === null)) {
    return <AuthLoading />;
  }

  if (isAnonymous && hasLegacySession) {
    return <Navigate to="/legacy-session" replace />;
  }

  if (!isRegistered) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }

  if (accessError && !access) {
    return (
      <main className="app-shell">
        <p className="form-error" role="alert">
          {accessError}
        </p>
        <p className="auth-links">
          <a href="/login">შესვლა</a>
        </p>
      </main>
    );
  }

  if (!access) {
    return <AuthLoading />;
  }

  if (requireAdmin && !access.isAdmin) {
    return <Navigate to="/" replace />;
  }

  const approved = access.isAdmin || access.approvalStatus === 'approved';

  if (requireApproved && !approved) {
    return <Navigate to="/account-status" replace />;
  }

  if (!allowUnapproved && !requireApproved && !requireAdmin && !approved) {
    return <Navigate to="/account-status" replace />;
  }

  return children;
}

export function RoleHome() {
  const { ready, isRegistered, isAnonymous, hasLegacySession, access, accessReady } = useAuth();

  if (!ready || (isRegistered && !accessReady) || (isAnonymous && hasLegacySession === null)) {
    return <AuthLoading />;
  }

  if (isAnonymous && hasLegacySession) {
    return <Navigate to="/legacy-session" replace />;
  }

  if (!isRegistered || !access) {
    return <Navigate to="/login" replace />;
  }

  if (access.isAdmin) {
    return <Navigate to="/admin" replace />;
  }

  if (access.approvalStatus === 'approved') {
    return <Navigate to="/queue" replace />;
  }

  return <Navigate to="/account-status" replace />;
}
