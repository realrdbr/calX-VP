import { useState } from 'react';
import InfoModal, { type InfoView } from './InfoModal';

export default function LegalLinks({ themeMode = 'system', className = '' }: { themeMode?: 'light' | 'dark' | 'system'; className?: string }) {
  const [openView, setOpenView] = useState<InfoView | null>(null);
  return <>
    <nav aria-label="Informationen und Rechtliches" className={`legal-links ${className}`}>
      <button type="button" className="legal-link" onClick={() => setOpenView('info')}>Info</button>
      <button type="button" className="legal-link" onClick={() => setOpenView('privacy')}>Datenschutzerklärung</button>
      <button type="button" className="legal-link" onClick={() => setOpenView('imprint')}>Impressum</button>
    </nav>
    <InfoModal
      isOpen={openView !== null}
      view={openView ?? 'info'}
      onViewChange={view => setOpenView(view)}
      onClose={() => setOpenView(null)}
      themeMode={themeMode}
    />
  </>;
}
