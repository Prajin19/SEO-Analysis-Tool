import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import { PublicOnly, RequireAuth } from './auth/RouteGuards';
import { AuthLayout, Layout } from './components/Layout';
import { LoadingState } from './components/States';
import { DashboardPage } from './pages/DashboardPage';
import { KeywordsPage } from './pages/KeywordsPage';
import { LoginPage } from './pages/LoginPage';
import { NewScanPage } from './pages/NewScanPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { ScanDetailPage } from './pages/ScanDetailPage';
import { ScanHistoryPage } from './pages/ScanHistoryPage';

// The ranking chart (Recharts) is most of the bundle and only this page uses it, so it is
// loaded on demand instead of with the first page.
const KeywordDetailPage = lazy(() =>
  import('./pages/KeywordDetailPage').then((m) => ({ default: m.KeywordDetailPage })),
);

export function App() {
  return (
    <Routes>
      <Route element={<PublicOnly />}>
        <Route element={<AuthLayout />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Route>
      </Route>
      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/scans/new" element={<NewScanPage />} />
          <Route path="/scans" element={<ScanHistoryPage />} />
          <Route path="/scans/:id" element={<ScanDetailPage />} />
          <Route path="/keywords" element={<KeywordsPage />} />
          <Route
            path="/keywords/:id"
            element={
              <Suspense fallback={<LoadingState label="Loading…" />}>
                <KeywordDetailPage />
              </Suspense>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
