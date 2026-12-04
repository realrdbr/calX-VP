import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import Legal from './pages/Legal';
import Home from './pages/Home';
import AccountPage from './pages/AccountPage';
import AccountShell from './components/AccountShell';

const VpApp = lazy(() => import('./pages/VpApp'));

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/datenschutz" element={<Legal />} />
        <Route path="/impressum" element={<Legal imprint />} />
        <Route path="/info" element={<Navigate to="/" replace />} />
        <Route path="/login" element={<Home />} />
        <Route path="/" element={<Home />} />
        <Route path="/:username" element={<AccountShell />}>
          <Route index element={<Navigate to="calendar" replace />} />
          <Route path="calendar" element={<AccountPage />} />
          <Route path="settings" element={<AccountPage />} />
          <Route path="admin" element={<AccountPage />} />
          <Route path="vp/*" element={<Suspense fallback={<div className="vp-loading-inline">Vertretungsplan wird geladen …</div>}><VpApp /></Suspense>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
