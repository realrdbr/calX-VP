import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import './color-picker.css';

interface HsvColor {
  h: number;
  s: number;
  v: number;
}

interface ColorPickerProps {
  value: string;
  onChange: (color: string) => void;
  label: string;
  title?: string;
  className?: string;
  disabled?: boolean;
}

const FALLBACK_COLOR = '#f42b6a';
const HEX_ERROR = 'Bitte gib eine Hex-Farbe wie #f42b6a ein.';
const PRESET_COLORS = [
  '#f42b6a', '#ef4444', '#f97316', '#f59e0b', '#10b981',
  '#14b8a6', '#3b82f6', '#6366f1', '#8b5cf6', '#ec4899',
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeHexColor(value: string): string | null {
  const raw = value.trim().replace(/^#/, '');
  const expanded = raw.length === 3 ? raw.split('').map(character => character + character).join('') : raw;
  if (!/^[0-9a-f]{6}$/i.test(expanded)) return null;
  return `#${expanded.toLowerCase()}`;
}

function hexToHsv(hex: string): HsvColor {
  const normalized = normalizeHexColor(hex) ?? FALLBACK_COLOR;
  const r = parseInt(normalized.slice(1, 3), 16) / 255;
  const g = parseInt(normalized.slice(3, 5), 16) / 255;
  const b = parseInt(normalized.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === r) h = ((g - b) / delta + 6) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

function hsvToHex({ h, s, v }: HsvColor): string {
  const hue = ((h % 360) + 360) % 360;
  const saturation = clamp(s, 0, 1);
  const brightness = clamp(v, 0, 1);
  const chroma = brightness * saturation;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = brightness - chroma;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [chroma, x, 0];
  else if (hue < 120) [r, g, b] = [x, chroma, 0];
  else if (hue < 180) [r, g, b] = [0, chroma, x];
  else if (hue < 240) [r, g, b] = [0, x, chroma];
  else if (hue < 300) [r, g, b] = [x, 0, chroma];
  else [r, g, b] = [chroma, 0, x];
  const toHex = (channel: number) => Math.round((channel + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export default function ColorPicker({
  value,
  onChange,
  label,
  title,
  className = '',
  disabled = false,
}: ColorPickerProps) {
  const safeValue = normalizeHexColor(value) ?? FALLBACK_COLOR;
  const [open, setOpen] = useState(false);
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(safeValue));
  const [hexDraft, setHexDraft] = useState(safeValue);
  const [hexError, setHexError] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const hsvRef = useRef(hsv);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const hexInputRef = useRef<HTMLInputElement>(null);
  const draggingRef = useRef(false);
  const titleId = useId();
  const hexId = useId();

  const previewHex = hsvToHex(hsv);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => dialogRef.current?.focus(), 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ));
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown, true);
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  const openPicker = () => {
    const initialHsv = hexToHsv(safeValue);
    hsvRef.current = initialHsv;
    setHsv(initialHsv);
    setHexDraft(safeValue);
    setHexError('');
    const themedAncestor = triggerRef.current?.closest('[data-theme]')?.getAttribute('data-theme');
    const resolvedTheme = themedAncestor
      || document.documentElement.dataset.theme
      || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    setTheme(resolvedTheme === 'dark' ? 'dark' : 'light');
    setOpen(true);
  };

  const closePicker = () => {
    draggingRef.current = false;
    setOpen(false);
  };

  const applyHsv = (next: HsvColor) => {
    hsvRef.current = next;
    setHsv(next);
    setHexDraft(hsvToHex(next));
    setHexError('');
  };

  const applyColor = () => {
    const normalized = normalizeHexColor(hexDraft);
    if (!normalized) {
      setHexError(HEX_ERROR);
      hexInputRef.current?.focus();
      return;
    }
    onChange(normalized);
    setOpen(false);
  };

  const handleHexChange = (raw: string) => {
    setHexDraft(raw);
    setHexError('');
    const normalized = normalizeHexColor(raw);
    if (!normalized) return;
    const next = hexToHsv(normalized);
    hsvRef.current = next;
    setHsv(next);
  };

  const handleHexBlur = () => {
    if (!normalizeHexColor(hexDraft)) setHexError(HEX_ERROR);
  };

  const updateAreaFromPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const area = areaRef.current;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const s = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const v = 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1);
    applyHsv({ ...hsvRef.current, s, v });
  };

  const handleAreaPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    updateAreaFromPointer(event);
  };

  const handleAreaPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateAreaFromPointer(event);
  };

  const handleAreaPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleAreaKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    const current = hsvRef.current;
    let { s, v } = current;
    if (event.key === 'ArrowLeft') s = clamp(s - step, 0, 1);
    else if (event.key === 'ArrowRight') s = clamp(s + step, 0, 1);
    else if (event.key === 'ArrowUp') v = clamp(v + step, 0, 1);
    else if (event.key === 'ArrowDown') v = clamp(v - step, 0, 1);
    else return;
    event.preventDefault();
    applyHsv({ ...current, s, v });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`color-picker-trigger${className ? ` ${className}` : ''}`}
        style={{ backgroundColor: safeValue }}
        onClick={openPicker}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title ?? label}
      />
      {open && createPortal(
        <div
          className="color-picker-backdrop"
          data-theme={theme}
          role="presentation"
          onPointerDown={event => {
            if (event.target !== event.currentTarget) return;
            event.preventDefault();
            closePicker();
          }}
        >
          <div
            ref={dialogRef}
            className="color-picker-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
          >
            <header className="color-picker-head">
              <h2 id={titleId}>Farbe wählen</h2>
              <button type="button" className="color-picker-close" onClick={closePicker} aria-label="Schließen">
                <X aria-hidden="true" />
              </button>
            </header>

            <div
              ref={areaRef}
              className="color-picker-area"
              style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
              role="group"
              aria-label="Sättigung und Helligkeit. Mit den Pfeiltasten ändern."
              tabIndex={0}
              onPointerDown={handleAreaPointerDown}
              onPointerMove={handleAreaPointerMove}
              onPointerUp={handleAreaPointerEnd}
              onPointerCancel={handleAreaPointerEnd}
              onKeyDown={handleAreaKeyDown}
            >
              <span className="color-picker-area-white" aria-hidden="true" />
              <span className="color-picker-area-black" aria-hidden="true" />
              <span
                className="color-picker-thumb"
                style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, backgroundColor: previewHex }}
                aria-hidden="true"
              />
            </div>

            <input
              type="range"
              min={0}
              max={360}
              step={1}
              value={Math.round(hsv.h)}
              onChange={event => applyHsv({ ...hsvRef.current, h: Number(event.target.value) })}
              className="color-picker-hue"
              style={{ '--cp-hue': hsv.h } as CSSProperties}
              aria-label="Farbton"
            />

            <div className="color-picker-value-row">
              <span className="color-picker-preview" style={{ backgroundColor: previewHex }} aria-hidden="true" />
              <label className="color-picker-hex-field" htmlFor={hexId}>
                <span>Hex</span>
                <input
                  ref={hexInputRef}
                  id={hexId}
                  className="color-picker-hex"
                  type="text"
                  value={hexDraft}
                  onChange={event => handleHexChange(event.target.value)}
                  onBlur={handleHexBlur}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      applyColor();
                    }
                  }}
                  maxLength={7}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="text"
                  placeholder="#f42b6a"
                  aria-invalid={hexError ? true : undefined}
                />
              </label>
            </div>
            {hexError && <p className="color-picker-error" role="alert">{hexError}</p>}

            <div className="color-picker-presets" role="group" aria-label="Farbvorschläge">
              {PRESET_COLORS.map(preset => {
                const active = previewHex === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    className={`color-picker-preset${active ? ' is-on' : ''}`}
                    style={{ backgroundColor: preset }}
                    onClick={() => {
                      const next = hexToHsv(preset);
                      hsvRef.current = next;
                      setHsv(next);
                      setHexDraft(preset);
                      setHexError('');
                    }}
                    aria-label={`Farbe ${preset}`}
                    aria-pressed={active}
                  />
                );
              })}
            </div>

            <div className="color-picker-actions">
              <button type="button" className="color-picker-btn" onClick={closePicker}>Abbrechen</button>
              <button type="button" className="color-picker-btn is-primary" onClick={applyColor}>Übernehmen</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
