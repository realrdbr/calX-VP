import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

export type SwipeDirection = -1 | 1;
export type SwipePhase = 'idle' | 'drag' | 'settle' | 'leave' | 'enter' | 'returning';

export interface SwipeBounds {
  left: number;
  right: number;
  top: number;
  width: number;
  height: number;
}

export interface SwipeVisualState {
  phase: SwipePhase;
  offset: number;
  direction: SwipeDirection;
  armed: boolean;
  progress: number;
  bounds: SwipeBounds | null;
}

export interface SwipeNavigationOptions {
  onNavigate: (direction: SwipeDirection) => void;
  canNavigate?: (direction: SwipeDirection) => boolean;
  disabled?: boolean;
  threshold?: number;
  maxOffset?: number;
}

export interface SwipeNavigationResult {
  targetRef: (node: HTMLDivElement | null) => void;
  state: SwipeVisualState;
  surfaceStyle: CSSProperties;
  peekStyle: CSSProperties | null;
}

interface SwipeGesture {
  startX: number;
  startY: number;
  lastX: number;
  lastTime: number;
  lastDx: number;
  velocity: number;
  decided: boolean;
  active: boolean;
  direction: SwipeDirection;
  armed: boolean;
  hapticSent: boolean;
  reduceMotion: boolean;
  bounds: SwipeBounds;
  pointerId: number;
}

const IDLE_STATE: SwipeVisualState = {
  phase: 'idle',
  offset: 0,
  direction: 1,
  armed: false,
  progress: 0,
  bounds: null,
};

const CLICK_SUPPRESS_MS = 360;
const DEFAULT_THRESHOLD = 64;

function haptic(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Haptics are optional and must never interrupt the gesture.
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function canStartHorizontal(target: EventTarget | null, capture: HTMLElement, dx: number): boolean {
  let node: Element | null = target instanceof Element ? target : null;
  while (node) {
    if (node instanceof HTMLElement) {
      if (node.dataset.noSwipe !== undefined) return false;
      const style = getComputedStyle(node);
      if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 2) {
        const maxScroll = node.scrollWidth - node.clientWidth;
        const atLeft = node.scrollLeft <= 2;
        const atRight = node.scrollLeft >= maxScroll - 2;
        if (dx < 0 ? !atRight : !atLeft) return false;
      }
    }
    if (node === capture) break;
    node = node.parentElement;
  }
  return true;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, [data-no-swipe]'));
}

function readBounds(element: HTMLElement): SwipeBounds {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, width: rect.width, height: rect.height };
}

export function useSwipeNavigation(options: SwipeNavigationOptions): SwipeNavigationResult {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const targetRef = useCallback((node: HTMLDivElement | null) => setTarget(node), []);
  const [state, setState] = useState<SwipeVisualState>(IDLE_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const gestureRef = useRef<SwipeGesture | null>(null);
  const timersRef = useRef<number[]>([]);
  const rafsRef = useRef<number[]>([]);
  const clickCleanupRef = useRef<(() => void) | null>(null);
  const disabled = Boolean(options.disabled);

  const clearScheduled = useCallback(() => {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
    for (const raf of rafsRef.current) window.cancelAnimationFrame(raf);
    rafsRef.current = [];
  }, []);

  const clearClickSuppression = useCallback(() => {
    clickCleanupRef.current?.();
    clickCleanupRef.current = null;
  }, []);

  const suppressClick = useCallback(() => {
    clearClickSuppression();
    const block = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('click', block, true);
    const timer = window.setTimeout(() => {
      window.removeEventListener('click', block, true);
      if (clickCleanupRef.current) clickCleanupRef.current = null;
    }, CLICK_SUPPRESS_MS);
    clickCleanupRef.current = () => {
      window.clearTimeout(timer);
      window.removeEventListener('click', block, true);
    };
  }, [clearClickSuppression]);

  useEffect(() => {
    if (!target) return;
    const targetElement = target;

    const onTouchStart = (event: TouchEvent) => {
      const currentOptions = optionsRef.current;
      if (currentOptions.disabled || event.touches.length !== 1) return;
      const phase = stateRef.current.phase;
      if (phase === 'leave' || phase === 'enter') return;
      if (isInteractiveTarget(event.target)) return;
      if (phase === 'settle' || phase === 'returning') {
        clearScheduled();
        setState(IDLE_STATE);
      }
      const touch = event.touches[0];
      gestureRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastTime: performance.now(),
        lastDx: 0,
        velocity: 0,
        decided: false,
        active: false,
        direction: 1,
        armed: false,
        hapticSent: false,
        reduceMotion: prefersReducedMotion(),
        bounds: readBounds(targetElement),
        pointerId: touch.identifier,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.touches.length !== 1) return;
      const touch = Array.from(event.touches).find(item => item.identifier === gesture.pointerId) ?? event.touches[0];
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (!gesture.decided) {
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX < 7 && absY < 7) return;
        if (absY >= absX * 0.9 || absX <= absY * 1.1) {
          gestureRef.current = null;
          return;
        }
        const direction: SwipeDirection = dx < 0 ? 1 : -1;
        if (optionsRef.current.canNavigate && !optionsRef.current.canNavigate(direction)) {
          gestureRef.current = null;
          return;
        }
        if (!canStartHorizontal(event.target, targetElement, dx)) {
          gestureRef.current = null;
          return;
        }
        gesture.decided = true;
        gesture.active = true;
        gesture.bounds = readBounds(targetElement);
      }
      if (!gesture.active) return;
      if (event.cancelable) event.preventDefault();
      const now = performance.now();
      const elapsed = Math.max(8, now - gesture.lastTime);
      gesture.velocity = (touch.clientX - gesture.lastX) / elapsed;
      gesture.lastX = touch.clientX;
      gesture.lastTime = now;
      gesture.lastDx = dx;

      const direction: SwipeDirection = dx < 0 ? 1 : -1;
      const allowed = !optionsRef.current.canNavigate || optionsRef.current.canNavigate(direction);
      if (direction !== gesture.direction) {
        gesture.direction = direction;
        gesture.armed = false;
        gesture.hapticSent = false;
      }
      const threshold = optionsRef.current.threshold ?? DEFAULT_THRESHOLD;
      const distance = Math.abs(dx);
      const maxOffset = Math.min(
        optionsRef.current.maxOffset ?? 190,
        Math.max(72, gesture.bounds.width * 0.34),
      );
      const resisted = distance <= threshold
        ? distance * 0.78
        : threshold * 0.78 + (distance - threshold) * 0.24;
      const offset = Math.min(maxOffset, resisted) * (dx < 0 ? -1 : 1);
      const armed = allowed && distance >= threshold;
      if (armed && !gesture.hapticSent) {
        haptic(8);
        gesture.hapticSent = true;
      } else if (!armed) {
        gesture.hapticSent = false;
      }
      gesture.armed = armed;
      gesture.direction = direction;
      setState({
        phase: 'drag',
        offset,
        direction,
        armed,
        progress: Math.min(1, distance / threshold),
        bounds: gesture.bounds,
      });
    };

    const finish = (cancelled: boolean) => {
      const gesture = gestureRef.current;
      gestureRef.current = null;
      if (!gesture || !gesture.active) return;
      const current = stateRef.current;
      if (current.phase !== 'drag') return;
      const direction = current.direction;
      const allowed = !optionsRef.current.canNavigate || optionsRef.current.canNavigate(direction);
      const rawDistance = Math.abs(gesture.lastDx);
      const velocity = Math.abs(gesture.velocity);
      const commit = !cancelled && allowed
        && (current.armed || (rawDistance >= 28 && velocity >= 0.55));
      suppressClick();
      if (commit) {
        haptic(14);
        if (gesture.reduceMotion || prefersReducedMotion()) {
          setState(IDLE_STATE);
          optionsRef.current.onNavigate(direction);
          return;
        }
        const viewportWidth = typeof window !== 'undefined' ? Math.max(320, window.innerWidth) : 1024;
        const travel = Math.min(
          Math.max(160, gesture.bounds.width * 0.38),
          viewportWidth * 0.42,
        );
        const leaveOffset = direction === 1 ? -travel : travel;
        setState({ phase: 'leave', offset: leaveOffset, direction, armed: true, progress: 1, bounds: gesture.bounds });
        const timer = window.setTimeout(() => {
          const enterOffset = direction === 1 ? travel : -travel;
          try {
            optionsRef.current.onNavigate(direction);
          } finally {
            setState({ phase: 'enter', offset: enterOffset, direction, armed: false, progress: 1, bounds: gesture.bounds });
          }
          const raf1 = window.requestAnimationFrame(() => {
            const raf2 = window.requestAnimationFrame(() => {
              setState({ phase: 'returning', offset: 0, direction, armed: false, progress: 0, bounds: gesture.bounds });
              const endTimer = window.setTimeout(() => setState(IDLE_STATE), 300);
              timersRef.current.push(endTimer);
            });
            rafsRef.current.push(raf2);
          });
          rafsRef.current.push(raf1);
        }, 130);
        timersRef.current.push(timer);
        return;
      }
      if (gesture.reduceMotion || prefersReducedMotion()) {
        setState(IDLE_STATE);
      } else {
        setState({ ...current, phase: 'settle', offset: 0, armed: false, progress: 0 });
        const timer = window.setTimeout(() => setState(IDLE_STATE), 260);
        timersRef.current.push(timer);
      }
    };

    const onTouchEnd = () => finish(false);
    const onTouchCancel = () => finish(true);

    targetElement.addEventListener('touchstart', onTouchStart, { passive: true });
    targetElement.addEventListener('touchmove', onTouchMove, { passive: false });
    targetElement.addEventListener('touchend', onTouchEnd, { passive: true });
    targetElement.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      targetElement.removeEventListener('touchstart', onTouchStart);
      targetElement.removeEventListener('touchmove', onTouchMove);
      targetElement.removeEventListener('touchend', onTouchEnd);
      targetElement.removeEventListener('touchcancel', onTouchCancel);
      gestureRef.current = null;
      clearScheduled();
      if (stateRef.current.phase !== 'idle') setState(IDLE_STATE);
    };
  }, [target, clearScheduled, suppressClick]);

  useEffect(() => {
    if (!disabled) return;
    gestureRef.current = null;
    clearScheduled();
    if (stateRef.current.phase !== 'idle') setState(IDLE_STATE);
  }, [disabled, clearScheduled]);

  useEffect(() => () => {
    clearScheduled();
    clearClickSuppression();
  }, [clearScheduled, clearClickSuppression]);

  const surfaceStyle = useMemo<CSSProperties>(() => {
    const { phase, offset } = state;
    if (phase === 'idle') return {};
    let transition = 'none';
    let scale = 1;
    let opacity = 1;
    if (phase === 'drag') {
      scale = 0.986;
    } else if (phase === 'settle') {
      transition = 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease';
    } else if (phase === 'leave') {
      scale = 0.986;
      opacity = 0.35;
      transition = 'transform 150ms cubic-bezier(0.4, 0, 1, 1), opacity 140ms ease';
    } else if (phase === 'enter') {
      scale = 0.986;
      opacity = 0.35;
      transition = 'none';
    } else if (phase === 'returning') {
      transition = 'transform 290ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease';
    }
    return {
      transform: `translate3d(${offset}px, 0, 0)${scale !== 1 ? ` scale(${scale})` : ''}`,
      opacity,
      transition,
      willChange: 'transform, opacity',
    };
  }, [state]);

  const peekStyle = useMemo<CSSProperties | null>(() => {
    const { phase, direction, bounds, armed } = state;
    if (phase === 'idle' || !bounds) return null;
    const progress = phase === 'drag' ? state.progress : (phase === 'leave' || phase === 'enter') ? 1 : 0;
    const strong = armed || phase === 'leave' || phase === 'enter';
    const shift = (1 - progress) * 16;
    const translate = direction === -1 ? -shift : shift;
    const scale = 0.9 + progress * 0.1 + (strong ? 0.04 : 0);
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
    const top = Math.max(70, Math.min(viewportHeight - 70, bounds.top + bounds.height / 2));
    const style: CSSProperties = {
      top,
      transform: `translateY(-50%) translateX(${translate}px) scale(${scale})`,
      opacity: 0.2 + progress * 0.8,
      transition: phase === 'drag' ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease',
    };
    if (direction === -1) style.left = Math.max(12, bounds.left + 10);
    else style.right = Math.max(12, viewportWidth - bounds.right + 10);
    return style;
  }, [state]);

  return { targetRef, state, surfaceStyle, peekStyle };
}
