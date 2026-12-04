import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import Legal from './pages/Legal';
import Home from './pages/Home';
import UserDashboard from './pages/UserDashboard';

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
        <Route path="/:username/calendar" element={<UserDashboard />} />
        <Route path="/:username/vp/*" element={<Suspense fallback={<div className="vp-loading-inline">Vertretungsplan wird geladen …</div>}><VpApp /></Suspense>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
