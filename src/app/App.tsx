import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AdminPage } from '../features/admin/pages/AdminPage';
import { QueuePage } from '../features/queue/pages/QueuePage';
import { LegacySessionPage } from '../features/queue/pages/LegacySessionPage';
import { AuthProvider } from '../features/auth/AuthProvider';
import { ProtectedRoute, RoleHome } from '../features/auth/ProtectedRoute';
import { LoginPage } from '../features/auth/pages/LoginPage';
import { RegisterPage } from '../features/auth/pages/RegisterPage';
import { DashboardPage } from '../features/dashboard/pages/DashboardPage';
import { CalendarPage } from '../features/reservations/pages/CalendarPage';
import { ProfilePage } from '../features/profile/pages/ProfilePage';
import { AccountStatusPage } from '../features/auth/pages/AccountStatusPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route path="/" element={<RoleHome />} />
            <Route
              path="/queue"
              element={
                <ProtectedRoute requireApproved>
                  <QueuePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin"
              element={
                <ProtectedRoute requireAdmin>
                  <AdminPage />
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/legacy-session" element={<LegacySessionPage />} />
            <Route
              path="/account-status"
              element={
                <ProtectedRoute allowUnapproved>
                  <AccountStatusPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/calendar"
              element={
                <ProtectedRoute requireApproved>
                  <CalendarPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute requireApproved>
                  <DashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/profile"
              element={
                <ProtectedRoute requireApproved>
                  <ProfilePage />
                </ProtectedRoute>
              }
            />
            <Route path="*" element={<RoleHome />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
