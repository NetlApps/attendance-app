import { flushSync } from 'react-dom';

export interface ViewTransitionOrigin {
  x: number;
  y: number;
}

export type ViewTransitionDirection = 'forward' | 'back';

interface ViewTransitionOptions {
  origin?: ViewTransitionOrigin;
  direction?: ViewTransitionDirection;
}

type StartViewTransition = (
  callback: () => void,
) => { finished: Promise<void> };

/** Радиус круга, который накрывает весь экран из точки нажатия. */
function revealRadius(x: number, y: number): number {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const distance = Math.max(
    Math.hypot(x, y),
    Math.hypot(width - x, y),
    Math.hypot(x, height - y),
    Math.hypot(width - x, height - y),
  );
  return Math.ceil(distance) + 24;
}

function fallbackOrigin(): ViewTransitionOrigin {
  const active = document.activeElement;
  if (active instanceof HTMLElement) {
    const rect = active.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

/**
 * Переход «круговая шторка из точки нажатия»: новый экран раскрывается
 * кругом от пальца, старый мягко отходит назад. Для возврата круг, наоборот,
 * закрывается к точке. Если View Transitions недоступны или включено
 * уменьшение движения, обновление применяется сразу.
 */
export function runViewTransition(
  update: () => void,
  { origin, direction = 'forward' }: ViewTransitionOptions = {},
): void {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const startViewTransition = (
    document as Document & {
      startViewTransition?: StartViewTransition;
    }
  ).startViewTransition;

  if (reduceMotion || typeof startViewTransition !== 'function') {
    update();
    return;
  }

  const point = origin ?? fallbackOrigin();
  const root = document.documentElement;
  root.style.setProperty('--vt-x', `${point.x}px`);
  root.style.setProperty('--vt-y', `${point.y}px`);
  root.style.setProperty('--vt-radius', `${revealRadius(point.x, point.y)}px`);
  root.dataset.vtDirection = direction;

  const transition = startViewTransition.call(document, () => {
    flushSync(update);
  });
  transition.finished.finally(() => {
    root.style.removeProperty('--vt-x');
    root.style.removeProperty('--vt-y');
    root.style.removeProperty('--vt-radius');
    delete root.dataset.vtDirection;
  });
}
