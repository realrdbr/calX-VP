import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, MousePointerClick, Sparkles, X } from 'lucide-react';
import type { FeatureTourVariant } from '../lib/featureTour';
import './featureTour.css';

export type { FeatureTourVariant };

interface Props {
  variant: FeatureTourVariant;
  username?: string;
  mode: 'ask' | 'tour';
  onStart?: () => void;
  onDismiss?: () => void;
  onClose?: () => void;
}

interface TourStep {
  id: string;
  text: string;
  target?: () => Element | null;
  cta?: { label: string };
}

interface TargetRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface BubbleBox {
  width: number;
  height: number;
}

type Placement = 'top' | 'bottom' | 'left' | 'right';

function normalizedText(element: Element): string {
  return (element.textContent || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('de');
}

function isRendered(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  if (element.getClientRects().length === 0) return false;
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function firstRendered<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T | null {
  for (const element of root.querySelectorAll<T>(selector)) {
    if (isRendered(element)) return element;
  }
  return null;
}

function renderedMatching(selector: string, match: (element: HTMLElement) => boolean, root: ParentNode = document): HTMLElement | null {
  for (const element of root.querySelectorAll<HTMLElement>(selector)) {
    if (isRendered(element) && match(element)) return element;
  }
  return null;
}

function navTarget(kind: 'vp' | 'notifications' | 'settings'): HTMLElement | null {
  const sideLabel = kind === 'vp' ? 'vertretungsplan' : kind === 'notifications' ? 'mitteilungen' : 'optionen';
  const dockLabel = kind === 'vp' ? 'plan' : kind === 'notifications' ? 'mitteilungen' : 'optionen';
  const side = renderedMatching('.app-shell > .side a.nav-btn', element => normalizedText(element).includes(sideLabel));
  if (side) return side;
  return renderedMatching('.app-shell .dock button.dock-btn', element => normalizedText(element).includes(dockLabel));
}

interface StepWithNavigation extends TourStep {
  to?: string;
}

function buildNavSteps(variant: FeatureTourVariant, username: string): StepWithNavigation[] {
  const base = `/${encodeURIComponent(username)}`;
  const steps: StepWithNavigation[] = [];
  if (variant === 'calendar') {
    steps.push(
      {
        id: 'calendar-new',
        text: 'Tippe auf „Neu“, um einen Termin anzulegen.',
        target: () => renderedMatching('.cal-toolbar button', element => normalizedText(element).includes('neu'))
          ?? firstRendered('.mcal-new'),
      },
      {
        id: 'calendar-close-modal',
        text: 'Hier trägst du Termine ein. Für die Einführung schließen wir das Fenster wieder.',
        target: () => firstRendered('.event-modal-close'),
      },
      {
        id: 'calendar-category-off',
        text: 'Blende eine Kategorie aus.',
        target: () => firstRendered('.calendar-legend-item[aria-pressed="true"]')
          ?? firstRendered('.mcal-filters button[aria-pressed="true"]'),
      },
      {
        id: 'calendar-category-on',
        text: 'Und wieder einblenden.',
        target: () => firstRendered('.calendar-legend-item.is-off')
          ?? firstRendered('.mcal-filters button.is-off'),
      },
      {
        id: 'calendar-vp-nav',
        text: 'Weiter zum Vertretungsplan.',
        target: () => navTarget('vp'),
      },
    );
  }
  steps.push(
    {
      id: 'vp-filter-open',
      text: 'Öffne deine Fächer-Filter.',
      target: () => firstRendered('.vp-preset-button'),
    },
    {
      id: 'vp-filter-pick',
      text: 'Tippe auf dein Preset.',
      target: () => firstRendered('.vp-preset-menu-main.is-active'),
    },
    {
      id: 'vp-day',
      text: 'Wähle einen Tag.',
      target: () => firstRendered('.vp-mobile-tab:not(.is-active)')
        ?? firstRendered('.vp-mobile-tab')
        ?? firstRendered('.vp-plan-day-btn:not(.is-active)')
        ?? renderedMatching('.vp-view-toggle button', element => normalizedText(element) === 'tag'),
    },
    {
      id: 'vp-rooms-cta',
      text: 'Räume und Lehrkräfte findest du im Plan.',
      cta: { label: 'Räume öffnen' },
      to: `${base}/vp/raeume`,
    },
    {
      id: 'vp-rooms-free',
      text: 'Öffne die freien Räume.',
      target: () => renderedMatching('.vp-free-rooms-link, .vp-room-mode-toggle button', element => normalizedText(element).includes('freie räume'))
        ?? firstRendered('.vp-free-room-hero button'),
    },
    {
      id: 'vp-notifications-nav',
      text: 'Weiter zu den Mitteilungen.',
      target: () => navTarget('notifications'),
    },
    {
      id: 'vp-notify-open',
      text: 'Hier verbindest du ntfy.',
      target: () => renderedMatching('.vmsg-row.vmsg-chev', element => normalizedText(element).includes('ntfy'))
        ?? renderedMatching('.vp-card-heading.vp-collapse-trigger', element => normalizedText(element).includes('app verbinden')),
    },
    {
      id: 'vp-notify-close',
      text: 'Schließen und weiter.',
      target: () => {
        const sheet = firstRendered('.vmsg-sheet');
        if (sheet) {
          const close = renderedMatching('.vmsg-sheet-top button', element => normalizedText(element).includes('fertig'), sheet);
          if (close) return close;
        }
        return renderedMatching('.vp-card-heading.vp-collapse-trigger', element => normalizedText(element).includes('app verbinden'));
      },
    },
    {
      id: 'vp-options-nav',
      text: variant === 'calendar'
        ? 'Kurse, Farben und Design findest du hier.'
        : 'Design und Stundenplan stellst du hier ein.',
      target: () => navTarget('settings'),
    },
    {
      id: 'vp-finish',
      text: 'Fertig! Die Einführung findest du jederzeit in den Optionen.',
      cta: { label: 'Fertig' },
    },
  );
  return steps;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function rectsDiffer(a: TargetRect | null, b: TargetRect): boolean {
  if (!a) return true;
  return Math.abs(a.top - b.top) > 0.5
    || Math.abs(a.left - b.left) > 0.5
    || Math.abs(a.width - b.width) > 0.5
    || Math.abs(a.height - b.height) > 0.5;
}

export default function FeatureTour({ variant, username = '', mode, onStart, onDismiss, onClose }: Props) {
  const navigate = useNavigate();
  const vpOnly = variant === 'vp';
  const lastCategoryLabelRef = useRef<string | null>(null);
  const steps = useMemo(() => {
    const list = buildNavSteps(variant, username);
    const categoryOn = list.find(item => item.id === 'calendar-category-on');
    if (categoryOn) {
      categoryOn.target = () => {
        const label = lastCategoryLabelRef.current;
        const off = [
          ...document.querySelectorAll<HTMLElement>('.calendar-legend-item.is-off, .mcal-filters button.is-off'),
        ].filter(isRendered);
        if (label) {
          const matching = off.find(element => normalizedText(element) === label);
          if (matching) return matching;
        }
        return off[0] ?? null;
      };
    }
    return list;
  }, [variant, username]);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const [targetFound, setTargetFound] = useState(false);
  const [bubbleHeight, setBubbleHeight] = useState(128);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window === 'undefined' ? 1200 : window.innerWidth,
    height: typeof window === 'undefined' ? 800 : window.innerHeight,
  }));

  const bubbleRef = useRef<HTMLElement | null>(null);
  const targetElementRef = useRef<Element | null>(null);
  const stepIndexRef = useRef(0);
  const finishedRef = useRef(false);
  const completedStepRef = useRef<number | null>(null);
  const stepsRef = useRef(steps);
  const onCloseRef = useRef(onClose);
  stepsRef.current = steps;
  onCloseRef.current = onClose;
  stepIndexRef.current = stepIndex;

  const step = steps[Math.min(stepIndex, steps.length - 1)]!;
  const isLastStep = stepIndex >= steps.length;
  const isAsk = mode === 'ask';
  const exit = isAsk ? (onDismiss ?? onClose ?? onStart) : (onClose ?? onDismiss ?? onStart);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onCloseRef.current?.();
  }, []);

  const advance = useCallback((fromIndex: number) => {
    if (finishedRef.current) return;
    const next = fromIndex + 1;
    if (next >= stepsRef.current.length) {
      finish();
      return;
    }
    stepIndexRef.current = next;
    setStepIndex(next);
  }, [finish]);

  const completeStep = useCallback((index = stepIndexRef.current) => {
    if (completedStepRef.current === index) return;
    completedStepRef.current = index;
    advance(index);
  }, [advance]);

  const nudge = useCallback(() => {
    const bubble = bubbleRef.current;
    if (bubble && typeof bubble.animate === 'function') {
      bubble.animate([
        { transform: 'translateX(0)' },
        { transform: 'translateX(-5px)' },
        { transform: 'translateX(5px)' },
        { transform: 'translateX(-3px)' },
        { transform: 'translateX(0)' },
      ], { duration: 260, easing: 'ease-out' });
    }
  }, []);

  useEffect(() => {
    if (isAsk) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        exit?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [exit, isAsk]);

  useEffect(() => {
    if (isAsk) return;
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, [isAsk]);

  // Track the target element for the active step.
  useEffect(() => {
    if (isAsk || isLastStep) return;
    targetElementRef.current = null;
    setTargetFound(false);
    setTargetRect(null);
    const activeStep = stepsRef.current[stepIndex];
    if (!activeStep?.target) return;
    const startedAt = performance.now();
    let frame = 0;
    let cancelled = false;
    const tick = (now: number) => {
      if (cancelled) return;
      const element = activeStep.target!();
      if (element) {
        if (targetElementRef.current !== element) {
          targetElementRef.current = element;
          setTargetFound(true);
          const initial = element.getBoundingClientRect();
          const mobile = window.innerWidth <= 900;
          const safeBottom = mobile ? 104 : 12;
          const outside = initial.top < 10
            || initial.bottom > window.innerHeight - safeBottom
            || initial.left < 0
            || initial.right > window.innerWidth;
          const fixedChrome = element.closest('aside.side, .dock, .rail, .mobile-top');
          if (outside && !fixedChrome) {
            element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
          }
        }
        const raw = element.getBoundingClientRect();
        const rect: TargetRect = {
          top: raw.top,
          left: raw.left,
          right: raw.right,
          bottom: raw.bottom,
          width: raw.width,
          height: raw.height,
        };
        setTargetRect(previous => (rectsDiffer(previous, rect) ? rect : previous));
      } else if (targetElementRef.current) {
        targetElementRef.current = null;
        setTargetFound(false);
        setTargetRect(null);
      } else if (now - startedAt > 2500) {
        completeStep(stepIndex);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [completeStep, isAsk, isLastStep, stepIndex]);

  // Advance when the highlighted element is clicked.
  useEffect(() => {
    if (isAsk) return;
    const onClick = (event: MouseEvent) => {
      const activeStep = stepsRef.current[stepIndexRef.current];
      if (!activeStep?.target) return;
      const element = targetElementRef.current;
      const node = event.target as Node | null;
      if (element && node && (element === node || element.contains(node))) {
        if (activeStep.id === 'calendar-category-off') {
          lastCategoryLabelRef.current = normalizedText(element);
        }
        completeStep(stepIndexRef.current);
      }
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [completeStep, isAsk]);

  // Keep the bubble height measurement current.
  useLayoutEffect(() => {
    if (isAsk || isLastStep) return;
    const bubble = bubbleRef.current;
    if (!bubble) return;
    const measure = () => setBubbleHeight(current => {
      const next = bubble.offsetHeight;
      return Math.abs(current - next) > 0.5 ? next : current;
    });
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(bubble);
    return () => observer?.disconnect();
  }, [isAsk, isLastStep, stepIndex, targetFound]);

  if (isAsk) {
    return (
      <div className="ft-ask-overlay" role="dialog" aria-modal="true" aria-labelledby="ft-ask-title">
        <section className="ft-ask-bubble">
          <button type="button" className="ft-close ft-ask-close" onClick={exit} aria-label="Einführung schließen">
            <X size={17} aria-hidden="true" />
          </button>
          <span className="ft-ask-icon" aria-hidden="true"><Sparkles size={20} /></span>
          <h1 id="ft-ask-title">Kurze Einführung?</h1>
          <p>Ich zeige dir in ein paar Klicks, wo alles ist.</p>
          <div className="ft-ask-actions">
            <button type="button" className="ft-btn ft-btn-quiet" onClick={onDismiss ?? onClose}>Später</button>
            <button type="button" className="ft-btn ft-btn-primary" onClick={onStart ?? onClose}>
              Los geht&apos;s
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (isLastStep) return null;

  const width = viewport.width;
  const height = viewport.height;
  const mobile = width <= 900;
  const safeTop = 12;
  const safeBottom = mobile ? 98 : 14;
  const safeSide = 10;
  const bubbleWidth = Math.min(330, width - safeSide * 2);
  const bubbleGap = 16;
  const activeStep = steps[stepIndex]!;
  const hasTarget = Boolean(activeStep.target);
  const ready = hasTarget && targetFound && targetRect !== null;
  const waiting = hasTarget && !ready;

  let bubbleLeft = (width - bubbleWidth) / 2;
  let bubbleTop = clamp((height - bubbleHeight) / 2, safeTop, height - safeBottom - bubbleHeight);
  let placement: Placement | null = null;
  let tailX: number | null = null;
  let tailY: number | null = null;

  const ringPad = 5;
  const ringRect = ready && targetRect
    ? {
        top: targetRect.top - ringPad,
        left: targetRect.left - ringPad,
        width: targetRect.width + ringPad * 2,
        height: targetRect.height + ringPad * 2,
      }
    : null;
  const holeRect = ready && targetRect
    ? {
        top: clamp(targetRect.top, 0, height),
        left: clamp(targetRect.left, 0, width),
        right: clamp(targetRect.right, 0, width),
        bottom: clamp(targetRect.bottom, 0, height),
      }
    : null;

  if (ready && targetRect) {
    const target = targetRect;
    const belowSpace = height - safeBottom - (target.bottom + bubbleGap);
    const aboveSpace = target.top - bubbleGap - safeTop;
    const rightSpace = width - safeSide - (target.right + bubbleGap);
    const leftSpace = target.left - bubbleGap - safeSide;
    const fits: Record<Placement, boolean> = {
      bottom: belowSpace >= bubbleHeight,
      top: aboveSpace >= bubbleHeight,
      right: rightSpace >= bubbleWidth,
      left: leftSpace >= bubbleWidth,
    };
    const element = targetElementRef.current;
    const inSidebar = Boolean(element?.closest('aside.side'));
    const inDock = Boolean(element?.closest('.dock'));
    const targetCenterX = target.left + target.width / 2;
    const targetCenterY = target.top + target.height / 2;
    let order: Placement[];
    if (inSidebar) order = ['right', 'bottom', 'top', 'left'];
    else if (inDock) order = ['top', 'bottom', 'left', 'right'];
    else {
      const vertical: Placement[] = targetCenterY < height * 0.56 ? ['bottom', 'top'] : ['top', 'bottom'];
      const horizontal: Placement[] = targetCenterX < width / 2 ? ['right', 'left'] : ['left', 'right'];
      order = [...vertical, ...horizontal];
    }
    placement = order.find(candidate => fits[candidate]) ?? null;
    if (!placement) {
      const ratios: Record<Placement, number> = {
        bottom: belowSpace / Math.max(bubbleHeight, 1),
        top: aboveSpace / Math.max(bubbleHeight, 1),
        right: rightSpace / Math.max(bubbleWidth, 1),
        left: leftSpace / Math.max(bubbleWidth, 1),
      };
      placement = (Object.keys(ratios) as Placement[]).sort((a, b) => ratios[b] - ratios[a])[0]!;
    }

    if (placement === 'bottom' || placement === 'top') {
      bubbleLeft = clamp(target.left + target.width / 2 - bubbleWidth / 2, safeSide, width - bubbleWidth - safeSide);
      bubbleTop = placement === 'bottom'
        ? target.bottom + bubbleGap
        : target.top - bubbleGap - bubbleHeight;
      tailX = clamp(targetCenterX - bubbleLeft, 24, bubbleWidth - 24);
    } else {
      bubbleLeft = placement === 'right'
        ? target.right + bubbleGap
        : target.left - bubbleGap - bubbleWidth;
      bubbleTop = clamp(targetCenterY - bubbleHeight / 2, safeTop, height - safeBottom - bubbleHeight);
      tailY = clamp(targetCenterY - bubbleTop, 22, Math.max(22, bubbleHeight - 22));
    }
    bubbleLeft = clamp(bubbleLeft, safeSide, width - bubbleWidth - safeSide);
    bubbleTop = clamp(bubbleTop, safeTop, Math.max(safeTop, height - safeBottom - bubbleHeight));
  }

  const bubbleStyle: CSSProperties & Record<string, string | number | undefined> = {
    left: bubbleLeft,
    top: bubbleTop,
    width: bubbleWidth,
    '--ft-tail-x': tailX === null ? undefined : `${Math.round(tailX)}px`,
    '--ft-tail-y': tailY === null ? undefined : `${Math.round(tailY)}px`,
  };

  const handleBlockClick = (event: ReactMouseEvent) => {
    event.stopPropagation();
    nudge();
  };

  const handleCta = (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (step.id === 'vp-finish') {
      finish();
      return;
    }
    if (step.to) {
      navigate(step.to);
    }
    completeStep(stepIndex);
  };

  return (
    <div className="ft-root" role="dialog" aria-modal="true" aria-label="Einführung">
      {holeRect ? (
        <>
          <div className="ft-block" style={{ top: 0, left: 0, width: '100%', height: Math.max(0, holeRect.top) }} onClick={handleBlockClick} />
          <div className="ft-block" style={{ top: holeRect.bottom, left: 0, width: '100%', bottom: 0 }} onClick={handleBlockClick} />
          <div className="ft-block" style={{ top: holeRect.top, left: 0, width: Math.max(0, holeRect.left), height: holeRect.bottom - holeRect.top }} onClick={handleBlockClick} />
          <div className="ft-block" style={{ top: holeRect.top, left: holeRect.right, right: 0, height: holeRect.bottom - holeRect.top }} onClick={handleBlockClick} />
        </>
      ) : (
        <div className="ft-block ft-block-full" onClick={handleBlockClick} />
      )}

      {ringRect && (
        <div
          className="ft-ring"
          style={{ top: ringRect.top, left: ringRect.left, width: ringRect.width, height: ringRect.height }}
          aria-hidden="true"
        />
      )}

      <section
        key={waiting ? `waiting-${stepIndex}` : stepIndex}
        ref={bubbleRef}
        className={`ft-bubble${waiting ? ' is-waiting' : ''}${placement ? ' has-tail' : ''}`}
        data-side={placement ?? undefined}
        style={bubbleStyle}
        aria-live="polite"
      >
        {placement && <span className="ft-tail" aria-hidden="true" />}
        <div className="ft-bubble-top">
          <span className="ft-progress">{waiting ? 'Einen Moment …' : `${stepIndex + 1} / ${steps.length}`}</span>
          <button type="button" className="ft-close" onClick={exit} aria-label="Einführung beenden">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        {waiting ? (
          <p className="ft-text ft-waiting-text">Einen Moment …</p>
        ) : (
          <>
            <p className="ft-text">{step.text}</p>
            {step.cta ? (
              <div className="ft-actions">
                <button type="button" className="ft-btn ft-btn-primary" onClick={handleCta}>
                  {step.cta.label}
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <span className="ft-tap-hint" aria-hidden="true"><MousePointerClick size={14} /></span>
            )}
          </>
        )}
      </section>
    </div>
  );
}
