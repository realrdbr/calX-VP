import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { escapeHtml } from './web-utils.ts';
import { renderLegalText } from '../../legalText.ts';

export interface LegalSection {
  title: string;
  body: string;
}

export interface LegalPageOptions {
  info?: boolean;
  imprint?: boolean;
  infoAckRequired?: boolean;
  infoCsrfToken?: string;
  env?: Record<string, string | undefined>;
  sections?: readonly LegalSection[];
  infoData?: {
    paragraphs: readonly string[];
    supportPrefix: string;
    repository: string;
    license: string;
  };
  defaults?: Record<string, string>;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(resolve(process.cwd(), 'public', path), 'utf8')) as T;
const DEFAULTS = readJson<Record<string, string>>('legal-defaults.json');
const SECTIONS = readJson<Array<[string, string]>>('privacy.json');
const INFO = readJson<LegalPageOptions['infoData']>('info.json')!;

export function legalData(options: Pick<LegalPageOptions, 'env' | 'sections' | 'defaults'> = {}): LegalSection[] {
  const env = options.env ?? process.env;
  const defaults = options.defaults ?? DEFAULTS;
  const values = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [
    key, env[key]?.trim() || fallback,
  ]));
  const sections = options.sections ?? SECTIONS.map(([title, body]) => ({ title, body }));
  return sections.map(section => ({
    title: section.title,
    body: renderLegalText(section.body, values),
  }));
}

export function renderLegalPage(options: LegalPageOptions = {}): string {
  const env = options.env ?? process.env;
  const info = options.info ?? false;
  const imprint = options.imprint ?? false;
  const infoAckRequired = options.infoAckRequired ?? false;
  const title = imprint ? 'Anbieterkennzeichnung gemäß § 5 DDG' : info ? 'Info' : 'Datenschutzerklärung';
  let content: string;
  if (imprint) {
    content = `<h2>Anbieter und Kontakt</h2><p>${escapeHtml(env.PRIVACY_CONTROLLER ?? 'Vom Betreiber noch zu ergänzen')}</p><p>${escapeHtml(env.PRIVACY_ADDRESS ?? 'Vom Betreiber noch zu ergänzen')}</p><p>E-Mail: ${escapeHtml(env.SUPPORT_MAIL ?? 'support@calle.de')}</p><p>Die Projektsoftware steht unter der European Union Public Licence (EUPL) 1.2. Eingebundene Bibliotheken unterliegen ihren jeweiligen Lizenzen.</p><p>Privat betriebenes Kalender- und Vertretungsplanprojekt. Keine offizielle Verbindung mit dem Gymnasium Olbernhau.</p><p><a href="https://github.com/realrdbr/calX-VP" rel="noopener noreferrer">Quellcode auf GitHub</a></p>`;
  } else if (info || infoAckRequired) {
    const data = options.infoData ?? INFO;
    content = data.paragraphs.map(paragraph => `<p>${escapeHtml(paragraph)}</p>`).join('');
    content += `<p>${escapeHtml(data.supportPrefix)} ${escapeHtml(env.SUPPORT_MAIL ?? 'support@calle.de')}.</p>`;
    content += `<p><a href="${escapeHtml(data.repository)}" rel="noopener noreferrer">Quellcode auf GitHub</a></p><p>${escapeHtml(data.license)}</p>`;
  } else {
    content = legalData(options).map(({ title: heading, body }) =>
      `<section><h2>${escapeHtml(heading)}</h2><p>${escapeHtml(body)}</p></section>`).join('');
  }
  if (infoAckRequired) {
    return `<div class="required-info-overlay" role="presentation"><section class="info-dialog required-info-dialog" role="dialog" aria-modal="true" aria-labelledby="required-info-title" data-ui-theme="system"><div class="info-head"><h2 id="required-info-title">Info</h2></div><div class="info-content">${content}</div><form method="post" action="/info/gelesen"><input type="hidden" name="csrf_token" value="${escapeHtml(options.infoCsrfToken ?? '')}"><button class="info-submit" type="submit">Als gelesen markieren</button></form></section></div>`;
  }
  const themeScript = `<script>(()=>{const root=document.documentElement;const resolve=value=>{const system=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;return value==='dark'||(value!=='light'&&system)?'dark':'light'};let saved='';try{saved=localStorage.getItem('calle-theme')||'';if(saved!=='light'&&saved!=='dark'&&saved!=='system'){saved='';for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(!key||!key.startsWith('calle-theme:'))continue;const value=localStorage.getItem(key);if(value==='light'||value==='dark'||value==='system')saved=value}}}catch{}root.dataset.theme=resolve(saved)}();</script>`;
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${themeScript}<style>:root[data-theme="light"]{--bg:#f4f4f6;--surface:#fff;--line:#dcdce3;--text:#18181b;--muted:#6b6b78;--accent:#f42b6a;color-scheme:light}:root[data-theme="dark"]{--bg:#131317;--surface:#1d1d22;--line:#2c2c35;--text:#fff;--muted:#8a8a96;--accent:#f42b6a;color-scheme:dark}*{box-sizing:border-box}body{font:16px/1.6 'Space Grotesk',system-ui,sans-serif;margin:0;padding:0;color:var(--text);background:var(--bg)}main{max-width:850px;margin:0 auto;padding:24px}h1{margin:0 0 20px;font-size:1.8rem}h2{font-size:1.2rem}a{color:var(--accent)}footer{margin-top:32px;padding:20px;border-top:1px solid var(--line);color:var(--muted)}.legal-footer .legal-links{justify-content:center}.legal-links .legal-link{color:var(--muted)}</style></head><body><main><a href="/">Zur Startseite</a><h1>${title}</h1>${content}</main></body></html>`;
}

export { renderLegalText };
