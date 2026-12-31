import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useParams } from 'react-router-dom';
import { Upload } from 'lucide-react';
import { getApiUrl } from '../lib/api';
import './converter.css';

function triggerDownload(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolvePromise(reader.result);
      else reject(new Error('Datei konnte nicht gelesen werden.'));
    };
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

// Große Bilder verkleinern, damit Upload, Base64-Umwandlung und Download
// deutlich schneller werden. Die Modell-Eingabe ist ohnehin 512 px.
async function prepareImage(file: File): Promise<string> {
  try {
    const bitmap = await createImageBitmap(file);
    const maxDimension = 1600;
    let width = bitmap.width;
    let height = bitmap.height;
    if (width > maxDimension || height > maxDimension) {
      const scale = maxDimension / Math.max(width, height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas nicht verfügbar.');
    // Kein weißer Hintergrund: Transparenz des Originals bleibt erhalten.
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    let dataUrl = canvas.toDataURL('image/webp', 0.9);
    if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/png');
    if (!dataUrl.startsWith('data:image/')) throw new Error('Konvertierung fehlgeschlagen.');
    return dataUrl;
  } catch {
    return readFileAsDataUrl(file);
  }
}

export default function BackgroundPage() {
  const { username = '' } = useParams<{ username: string }>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [resultUrl, setResultUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      if (resultUrl) URL.revokeObjectURL(resultUrl);
    };
  }, [previewUrl, resultUrl]);

  const handleFileInput = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) return;
    if (!selected.type.startsWith('image/')) {
      setError('Bitte wähle ein Bild aus.');
      return;
    }
    if (selected.size > 10 * 1024 * 1024) {
      setError('Das Bild ist zu groß (maximal 10 MB).');
      return;
    }
    setError('');
    setNotice('');
    if (resultUrl) {
      URL.revokeObjectURL(resultUrl);
      setResultUrl('');
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(selected);
    setPreviewUrl(URL.createObjectURL(selected));
  }, [previewUrl, resultUrl]);

  const remove = useCallback(async () => {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const dataUrl = await prepareImage(file);
      const response = await fetch(`${getApiUrl()}/api/background/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ image: dataUrl }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || 'Hintergrund konnte nicht entfernt werden.');
      }
      const payload = await response.json() as { image: string };
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      const commaIndex = payload.image.indexOf(',');
      const meta = commaIndex >= 0 ? payload.image.slice(0, commaIndex) : '';
      const base64 = commaIndex >= 0 ? payload.image.slice(commaIndex + 1) : payload.image;
      const mimeType = /^data:([^;]+)/.exec(meta)?.[1] || 'image/png';
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      setResultUrl(URL.createObjectURL(new Blob([bytes], { type: mimeType })));
      setNotice('Hintergrund entfernt. Du kannst das Bild jetzt herunterladen.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Hintergrund konnte nicht entfernt werden.');
    } finally {
      setBusy(false);
    }
  }, [busy, file, resultUrl]);

  const download = useCallback(() => {
    if (!resultUrl) return;
    const baseName = file ? file.name.replace(/\.[^.]+$/, '') : 'bild';
    triggerDownload(resultUrl, `${baseName}-ohne-hintergrund.png`);
  }, [file, resultUrl]);

  const clear = useCallback(() => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    setFile(null);
    setPreviewUrl('');
    setResultUrl('');
    setError('');
    setNotice('');
  }, [previewUrl, resultUrl]);

  return (
    <div className="converter-page">
      <header className="page-header cal-page-header converter-page-header">
        <h1>Hintergrundentferner</h1>
      </header>
      <div className="converter-scroll">
        <div className="converter-container">
          {error && (
            <div className="converter-banner is-error" role="alert">
              <span>{error}</span>
              <button type="button" className="converter-banner-close" onClick={() => setError('')} aria-label="Hinweis schließen">×</button>
            </div>
          )}
          {notice && (
            <div className="converter-banner is-success" role="status">
              <span>{notice}</span>
              <button type="button" className="converter-banner-close" onClick={() => setNotice('')} aria-label="Hinweis schließen">×</button>
            </div>
          )}

          <section className="converter-drop" aria-label="Bild auswählen">
            <input
              ref={fileInputRef}
              className="converter-file-input"
              type="file"
              accept="image/*"
              onChange={handleFileInput}
              tabIndex={-1}
              aria-hidden="true"
            />
            <button type="button" className="converter-drop-btn" onClick={() => fileInputRef.current?.click()} disabled={busy}>
              <span className="converter-drop-icon" aria-hidden="true"><Upload size={24} /></span>
              <span className="converter-drop-copy">
                <strong>Bild auswählen</strong>
                <small>PNG, JPG, WebP · maximal 10 MB</small>
              </span>
              <span className="converter-drop-action">Datei wählen</span>
            </button>
          </section>

          {file && (
            <section className="converter-queue background-preview" aria-label="Bildvorschau">
              <div className="background-preview-grid" style={{ gridTemplateColumns: resultUrl ? '1fr 1fr' : '1fr' }}>
                <figure className="background-preview-card">
                  <figcaption>Original</figcaption>
                  <img src={previewUrl} alt="Original" />
                </figure>
                {resultUrl && (
                  <figure className="background-preview-card background-preview-card--result">
                    <figcaption>Ohne Hintergrund</figcaption>
                    <img src={resultUrl} alt="Ergebnis" />
                  </figure>
                )}
              </div>
              <div className="converter-queue-tools" style={{ marginTop: 16 }}>
                <button type="button" className="converter-btn is-primary" onClick={() => void remove()} disabled={busy}>
                  {busy ? 'Wird verarbeitet …' : 'Hintergrund entfernen'}
                </button>
                {resultUrl && (
                  <button type="button" className="converter-btn is-ghost" onClick={download}>
                    PNG herunterladen
                  </button>
                )}
                <button type="button" className="converter-btn is-ghost" onClick={clear} disabled={busy}>
                  Zurücksetzen
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}