import info from '../../public/info.json';
import * as React from 'react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import CalleLogo from '../components/CalleLogo';
import LegalLinks from '../components/LegalLinks';
import { getApiUrl } from '../lib/api';
import { readUiPreferencesCookie } from '../lib/uiPreferences';

interface LegalContact {
  controller: string;
  address: string;
  supportMail: string;
}

const EMPTY_CONTACT: LegalContact = { controller: '', address: '', supportMail: '' };

function isThemeValue(value: string | null): value is 'light' | 'dark' | 'system' {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readStoredTheme(): 'light' | 'dark' | 'system' {
  const prefs = readUiPreferencesCookie();
  if (prefs) return prefs.themeMode;
  try {
    const direct = localStorage.getItem('calle-theme');
    if (isThemeValue(direct)) return direct;
    let fallback: 'light' | 'dark' | 'system' = 'system';
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith('calle-theme:')) continue;
      const value = localStorage.getItem(key);
      if (isThemeValue(value)) fallback = value;
    }
    return fallback;
  } catch { /* localStorage nicht verfügbar */ }
  return 'system';
}

function readStoredAccent(): string | null {
  const prefs = readUiPreferencesCookie();
  if (prefs) return prefs.accentColor;
  try {
    const direct = localStorage.getItem('calle-accent');
    if (direct && /^#[0-9a-f]{3,8}$/i.test(direct)) return direct;
    let fallback: string | null = null;
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith('calle-accent:')) continue;
      const value = localStorage.getItem(key);
      if (value && /^#[0-9a-f]{3,8}$/i.test(value)) fallback = value;
    }
    return fallback;
  } catch { /* localStorage nicht verfügbar */ }
  return null;
}

export default function Legal({ imprint = false }: { imprint?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [sections, setSections] = useState<Array<[string, string]>>([]);
  const [contact, setContact] = useState<LegalContact>(EMPTY_CONTACT);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'system'>(() => readStoredTheme());
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  const [accent, setAccent] = useState<string | null>(() => readStoredAccent());

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener('change', onChange);
    const refreshTheme = () => {
      setThemeMode(readStoredTheme());
      setAccent(readStoredAccent());
    };
    window.addEventListener('storage', refreshTheme);
    window.addEventListener('focus', refreshTheme);
    return () => {
      query.removeEventListener('change', onChange);
      window.removeEventListener('storage', refreshTheme);
      window.removeEventListener('focus', refreshTheme);
    };
  }, []);
  const resolvedTheme = themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode;

  useEffect(() => {
    let active = true;
    setLoaded(false);
    setFailed(false);
    fetch(`${getApiUrl()}/api/legal`)
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(data => {
        if (!active) return;
        setSections(Array.isArray(data.sections)
          ? data.sections.filter((section: unknown): section is [string, string] => Array.isArray(section) && section.length >= 2)
          : []);
        setContact({
          controller: typeof data.controller === 'string' ? data.controller : '',
          address: typeof data.address === 'string' ? data.address : '',
          supportMail: typeof data.supportMail === 'string' ? data.supportMail : '',
        });
        setLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setFailed(true);
        setLoaded(true);
      });
    return () => { active = false; };
  }, []);

  const goBack = () => {
    if (location.key !== 'default') navigate(-1);
    else navigate('/login', { replace: true });
  };

  return (
    <div
      className="legal-page"
      data-theme={resolvedTheme}
      style={accent ? { '--accent': accent, '--accent-h': accent } as React.CSSProperties : undefined}
    >
      <header className="legal-topbar">
        <Link to="/" className="legal-logo" aria-label="calle Startseite">
          <CalleLogo />
        </Link>
        <button type="button" className="legal-back" onClick={goBack}>
          <ArrowLeft aria-hidden="true" />
          Zurück
        </button>
      </header>
      <main className="legal-shell">
        <article className="legal-card">
          <p className="legal-eyebrow">{imprint ? 'Rechtliches' : 'Datenschutz'}</p>
          <h1>{imprint ? 'Impressum' : 'Datenschutzerklärung'}</h1>
          {imprint ? (
            failed ? (
              <p className="legal-fallback" role="alert">Die Anbieterangaben konnten nicht geladen werden. Bitte lade die Seite erneut.</p>
            ) : !loaded ? (
              <p>calle lädt …</p>
            ) : (
              <>
                <section>
                  <h2>Anbieter und Kontakt</h2>
                  <p>{contact.controller}</p>
                  <p>{contact.address}</p>
                  <p>E-Mail: <a href={`mailto:${contact.supportMail}`}>{contact.supportMail}</a></p>
                </section>
                <section>
                  <h2>Hinweis</h2>
                  <p>Privat betriebenes Kalender- und Vertretungsplanprojekt. Keine offizielle Verbindung mit dem Gymnasium Olbernhau.</p>
                </section>
                <section>
                  <h2>Lizenz und Quellcode</h2>
                  <p>{info.license}</p>
                  <p>
                    <a className="legal-external" href="https://github.com/realrdbr/calX-VP" rel="noopener noreferrer">
                      Quellcode auf GitHub
                      <ExternalLink aria-hidden="true" />
                    </a>
                  </p>
                </section>
              </>
            )
          ) : failed ? (
            <p className="legal-fallback" role="alert">Die Datenschutzerklärung konnte nicht geladen werden. Bitte lade die Seite erneut.</p>
          ) : !loaded ? (
            <p>calle lädt …</p>
          ) : (
            sections.map(([title, body]) => (
              <section key={title}>
                <h2>{title}</h2>
                <p>{body}</p>
              </section>
            ))
          )}
        </article>
        <footer className="legal-page-footer">
          <LegalLinks themeMode={resolvedTheme} />
        </footer>
      </main>
    </div>
  );
}
