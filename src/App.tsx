import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import * as React from 'react';
import { lazy, Suspense } from 'react';
const Legal = lazy(() => import('./pages/Legal'));
const Home = lazy(() => import('./pages/Home'));
const AccountPage = lazy(() => import('./pages/AccountPage'));
const AccountShell = lazy(() => import('./components/AccountShell'));
const VpApp = lazy(() => import('./pages/VpApp'));

class VpRenderBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  declare props: Readonly<{ children: React.ReactNode }>;
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Vertretungsplan konnte nicht gerendert werden.', error, info);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="account-page-status" role="alert">
        <h1>Der Vertretungsplan konnte nicht angezeigt werden.</h1>
        <p>Die übrige App bleibt verfügbar. Lade den Vertretungsplan erneut.</p>
        <button type="button" onClick={() => window.location.reload()}>VP erneut laden</button>
      </main>
    );
  }
}

function VpRoute() {
  const location = useLocation();
  return (
    <VpRenderBoundary key={`${location.pathname}${location.search}`}>
      <VpApp />
    </VpRenderBoundary>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="calle-loading is-page" role="status">calle lädt …</div>}>
        <Routes>
          <Route path="/datenschutz" element={<Legal />} />
          <Route path="/impressum" element={<Legal imprint />} />
          <Route path="/info" element={<Legal infoPage />} />
          <Route path="/login" element={<Home />} />
          <Route path="/" element={<Navigate to="/login" replace />} />
          <Route path="/:username" element={<AccountShell />}>
            <Route index element={<Navigate to="calendar" replace />} />
            <Route path="calendar" element={<AccountPage />} />
            <Route path="settings" element={<AccountPage />} />
            <Route path="admin" element={<AccountPage />} />
            <Route path="vp/*" element={<VpRoute />} />
          </Route>
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
