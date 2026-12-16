import { useEffect, useRef, useState } from 'react';
import info from '../../public/info.json';
import { getApiUrl } from '../lib/api';

export type InfoView = 'info' | 'privacy' | 'imprint';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  themeMode?: 'light' | 'dark' | 'system';
  required?: boolean;
  onAcknowledge?: () => Promise<void>;
  view?: InfoView;
  onViewChange?: (view: InfoView) => void;
}

interface LegalData {
  controller: string;
  address: string;
  supportMail: string;
  sections: Array<[string, string]>;
}

const EMPTY_LEGAL: LegalData = { controller: '', address: '', supportMail: '', sections: [] };

export default function InfoModal({
  isOpen,
  onClose,
  themeMode = 'system',
  required = false,
  onAcknowledge,
  view = 'info',
  onViewChange,
}: Props) {
  const [legal, setLegal] = useState<LegalData>(EMPTY_LEGAL);
  const [legalLoaded, setLegalLoaded] = useState(false);
  const [legalFailed, setLegalFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (isOpen) {
      if (dialog.current && !dialog.current.open) dialog.current.showModal();
      setLegalLoaded(false);
      setLegalFailed(false);
      fetch(`${getApiUrl()}/api/legal`)
        .then(response => {
          if (!response.ok) throw new Error();
          return response.json();
        })
        .then(data => {
          setLegal({
            controller: typeof data.controller === 'string' ? data.controller : '',
            address: typeof data.address === 'string' ? data.address : '',
            supportMail: typeof data.supportMail === 'string' ? data.supportMail : '',
            sections: Array.isArray(data.sections)
              ? data.sections.filter((section: unknown): section is [string, string] => Array.isArray(section) && section.length >= 2)
              : [],
          });
          setLegalLoaded(true);
        })
        .catch(() => {
          setLegalFailed(true);
          setLegalLoaded(true);
        });
    } else if (dialog.current?.open) {
      dialog.current.close();
    }
  }, [isOpen]);

  const acknowledge = async () => {
    if (required && onAcknowledge) {
      setSaving(true);
      setError('');
      try {
        await onAcknowledge();
        onClose();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Bestätigung konnte nicht gespeichert werden.');
      } finally {
        setSaving(false);
      }
    } else {
      onClose();
    }
  };

  const heading = view === 'info' ? 'Info' : view === 'privacy' ? 'Datenschutzerklärung' : 'Impressum';
  const supportMail = legal.supportMail || (legalLoaded ? 'Kontakt derzeit nicht verfügbar' : 'calle lädt …');

  const openLegal = (target: InfoView) => {
    if (onViewChange) onViewChange(target);
  };

  return (
    <dialog
      ref={dialog}
      className="info-dialog"
      data-ui-theme={themeMode}
      aria-label={heading}
      onCancel={event => {
        if (required) event.preventDefault();
        else onClose();
      }}
      onClose={() => { if (!required) onClose(); }}
      onClick={event => { if (event.target === event.currentTarget && !required) onClose(); }}
    >
      <div className="info-head">
        <h2>{heading}</h2>
        {!required && <button type="button" className="info-close" onClick={onClose} aria-label="Schließen">✕</button>}
      </div>
      <div className="info-content">
        {view === 'info' && <>
          {info.paragraphs.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
          <p>{info.supportPrefix} {supportMail}.</p>
          <p><a href={info.repository} target="_blank" rel="noopener noreferrer">Quellcode auf GitHub</a></p>
          <p>{info.license}</p>
          <nav className="legal-links" aria-label="Rechtliches">
            {onViewChange
              ? <button type="button" className="legal-link" onClick={() => openLegal('privacy')}>Datenschutz</button>
              : <a className="legal-link" href="/datenschutz">Datenschutz</a>}
            {onViewChange
              ? <button type="button" className="legal-link" onClick={() => openLegal('imprint')}>Impressum</button>
              : <a className="legal-link" href="/impressum">Impressum</a>}
          </nav>
        </>}
        {view === 'privacy' && <>
          {!legalLoaded && <p>calle lädt …</p>}
          {legalFailed && <p>Die Datenschutzerklärung konnte nicht geladen werden. Bitte lade die Seite erneut.</p>}
          {legal.sections.map(([title, body]) => (
            <section key={title}>
              <h3>{title}</h3>
              <p>{body}</p>
            </section>
          ))}
        </>}
        {view === 'imprint' && <>
          {!legalLoaded && <p>calle lädt …</p>}
          {legalFailed && <p>Die Anbieterangaben konnten nicht geladen werden. Bitte lade die Seite erneut.</p>}
          {legalLoaded && !legalFailed && <>
            <section>
              <h3>Anbieter und Kontakt</h3>
              <p>{legal.controller}</p>
              <p>{legal.address}</p>
              <p>E-Mail: {legal.supportMail}</p>
            </section>
            <p>{info.license}</p>
            <p>Privat betriebenes Kalender- und Vertretungsplanprojekt. Keine offizielle Verbindung mit dem Gymnasium Olbernhau.</p>
            <p><a href="https://github.com/realrdbr/calX-VP" rel="noopener noreferrer">Quellcode auf GitHub</a></p>
          </>}
        </>}
      </div>
      {error && <p role="alert" className="info-error">{error}</p>}
      <button type="button" className="info-submit" disabled={saving} onClick={() => void acknowledge()}>
        {saving ? 'Wird gespeichert …' : required ? 'Als gelesen markieren' : 'Schließen'}
      </button>
    </dialog>
  );
}
