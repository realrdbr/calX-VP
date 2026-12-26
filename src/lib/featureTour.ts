import { useEffect, useState } from 'react';

export type FeatureTourVariant = 'calendar' | 'vp';

interface ActiveFeatureTour {
  variant: FeatureTourVariant;
  username: string;
}

let activeTour: ActiveFeatureTour | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of [...listeners]) listener();
}

export function getActiveFeatureTour(): ActiveFeatureTour | null {
  return activeTour;
}

export function startFeatureTour(variant: FeatureTourVariant, username: string) {
  activeTour = { variant, username: username.toLocaleLowerCase() };
  emit();
}

export function stopFeatureTour() {
  if (!activeTour) return;
  const finished = activeTour;
  activeTour = null;
  emit();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('calle-tour-finished', { detail: finished }));
  }
}

export function useFeatureTourState(): ActiveFeatureTour | null {
  const [active, setActive] = useState<ActiveFeatureTour | null>(() => activeTour);
  useEffect(() => {
    const update = () => setActive(activeTour);
    listeners.add(update);
    update();
    return () => { listeners.delete(update); };
  }, []);
  return active;
}
