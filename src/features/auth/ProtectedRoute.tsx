import { Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from './useAuth';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { ready, isRegistered } = useAuth();
  const location = useLocation();

  if (!ready) {
    return (
      <main className="app-shell">
        <p className="loading-state">იტვირთება...</p>
      </main>
    );
  }

  if (!isRegistered) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }

  return children;
}
