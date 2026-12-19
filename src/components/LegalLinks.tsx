import { useState } from 'react';
import { Link } from 'react-router-dom';
import InfoModal from './InfoModal';

export default function LegalLinks({ themeMode = 'system', className = '' }: { themeMode?: 'light' | 'dark' | 'system'; className?: string }) {
  const [infoOpen, setInfoOpen] = useState(false);
  return <>
    <nav aria-label="Informationen und Rechtliches" className={`legal-links ${className}`}>
      <button type="button" className="legal-link" onClick={() => setInfoOpen(true)}>Info</button>
      <Link className="legal-link" to="/datenschutz">Datenschutzerklärung</Link>
      <Link className="legal-link" to="/impressum">Impressum</Link>
    </nav>
    <InfoModal
      isOpen={infoOpen}
      onClose={() => setInfoOpen(false)}
      themeMode={themeMode}
    />
  </>;
}
