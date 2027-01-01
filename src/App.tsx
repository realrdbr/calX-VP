import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import * as React from 'react';
import { lazy, Suspense, useEffect } from 'react';
import { prefetchAccountPage, prefetchAccountShell, prefetchRouteForPath } from './lib/routePrefetch';
const Legal = lazy(() => import('./pages/Legal'));
const Home = lazy(() => import('./pages/Home'));
const AccountPage = lazy(() => import('./pages/AccountPage'));
const AccountShell = lazy(() => import('./components/AccountShell'));
const VpApp = lazy(() => import('./pages/VpApp'));
const NotesPage = lazy(() => import('./pages/NotesPage'));
const ConverterPage = lazy(() => import('./pages/ConverterPage'));
const BackgroundPage = lazy(() => import('./pages/BackgroundPage'));
const NotesEntry = lazy(() => import('./pages/NotesPage').then(module => ({ default: module.NotesEntry })));
const NotesGuestPage = lazy(() => import('./pages/NotesPage').then(module => ({ default: module.NotesGuestPage })));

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
  const username = location.pathname.split('/')[1]?.toLocaleLowerCase() ?? '';
  return (
    <VpRenderBoundary key={username}>
      <VpApp />
    </VpRenderBoundary>
  );
}

export default function App() {
  useEffect(() => {
    const onIntent = (event: Event) => {
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      try {
        const url = new URL(target.href, window.location.href);
        if (url.origin === window.location.origin) prefetchRouteForPath(url.pathname);
      } catch { /* ungültige URL ignorieren */ }
    };
    document.addEventListener('pointerover', onIntent, { passive: true });
    document.addEventListener('focusin', onIntent);
    document.addEventListener('touchstart', onIntent, { passive: true });

    const path = window.location.pathname.toLowerCase();
    let removeLoginWarmup: (() => void) | null = null;
    if (path === '/' || path === '/login') {
      const warmForLogin = () => {
        removeLoginWarmup?.();
        prefetchAccountShell();
        prefetchAccountPage();
      };
      window.addEventListener('keydown', warmForLogin, { once: true });
      window.addEventListener('pointerdown', warmForLogin, { once: true });
      removeLoginWarmup = () => {
        window.removeEventListener('keydown', warmForLogin);
        window.removeEventListener('pointerdown', warmForLogin);
        removeLoginWarmup = null;
      };
    }
    return () => {
      document.removeEventListener('pointerover', onIntent);
      document.removeEventListener('focusin', onIntent);
      document.removeEventListener('touchstart', onIntent);
      removeLoginWarmup?.();
    };
  }, []);
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="calle-loading is-page" role="status">calle lädt …</div>}>
        <Routes>
          <Route path="/datenschutz" element={<Legal />} />
          <Route path="/impressum" element={<Legal imprint />} />
          <Route path="/login" element={<Home />} />
          <Route path="/notes" element={<NotesEntry />} />
          <Route path="/notes/join/:token" element={<NotesGuestPage />} />
          <Route path="/" element={<Navigate to="/login" replace />} />
          <Route path="/:username" element={<AccountShell />}>
            <Route index element={<Navigate to="calendar" replace />} />
            <Route path="calendar" element={<AccountPage />} />
            <Route path="settings" element={<AccountPage />} />
            <Route path="admin" element={<AccountPage />} />
            <Route path="notes" element={<NotesPage />} />
            <Route path="notes/:noteId" element={<NotesPage />} />
            <Route path="converter" element={<ConverterPage />} />
            <Route path="background" element={<BackgroundPage />} />
            <Route path="background-remover" element={<BackgroundPage />} />
            <Route path="hintergrund" element={<BackgroundPage />} />
            <Route path="vp/*" element={<VpRoute />} />
          </Route>
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
