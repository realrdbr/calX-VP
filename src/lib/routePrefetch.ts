const loaded = new Set<string>();

function loadOnce(key: string, loader: () => Promise<unknown>): void {
  if (loaded.has(key)) return;
  loaded.add(key);
  void loader().catch(() => {
    loaded.delete(key);
  });
}

export function prefetchAccountShell(): void {
  loadOnce('shell', () => import('../components/AccountShell'));
}

export function prefetchAccountPage(): void {
  loadOnce('account', () => import('../pages/AccountPage'));
}

export function prefetchRouteForPath(rawPath: string): void {
  const path = (rawPath.split(/[?#]/, 1)[0] || '/').toLowerCase();
  if (path === '/' || path === '/login') return;
  if (path === '/datenschutz' || path === '/impressum' || path === '/info') {
    loadOnce('legal', () => import('../pages/Legal'));
    return;
  }
  if (path === '/notes' || path.startsWith('/notes/')) {
    loadOnce('notes', () => import('../pages/NotesPage'));
    return;
  }
  const segments = path.split('/').filter(Boolean);
  if (segments.length < 2) return;
  const page = segments[1];
  if (page === 'calendar' || page === 'settings' || page === 'admin') {
    prefetchAccountShell();
    prefetchAccountPage();
  } else if (page === 'vp') {
    prefetchAccountShell();
    loadOnce('vp', () => import('../pages/VpApp'));
  } else if (page === 'notes') {
    prefetchAccountShell();
    loadOnce('notes', () => import('../pages/NotesPage'));
  } else if (page === 'converter') {
    prefetchAccountShell();
    loadOnce('converter', () => import('../pages/ConverterPage'));
  } else if (page === 'background' || page === 'background-remover' || page === 'hintergrund') {
    prefetchAccountShell();
    loadOnce('background', () => import('../pages/BackgroundPage'));
  }
}
