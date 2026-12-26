import { flushSync } from 'react-dom';

export interface ViewTransitionOrigin {
  x: number;
  y: number;
}

/**
 * forward / back — навигация между экранами, theme — круговое раскрытие смены темы.
 */
export type ViewTransitionDirection = 'forward' | 'back' | 'theme';

interface ViewTransitionOptions {
  origin?: ViewTransitionOrigin;
  direction?: ViewTransitionDirection;
}

type StartViewTransition = (
  callback: () => void,
) => { finished: Promise<void> };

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

let vtToken = 0;

/**
 * Переход экрана.
 * - обычная навигация: быстрый fade/slide;
 * - тема: круговое раскрытие от точки нажатия.
 *
 * Если View Transitions недоступны или включено reduced-motion, обновление применяется сразу.
 */
export function runViewTransition(
  update: () => void,
  { origin, direction = 'forward' }: ViewTransitionOptions = {},
): void {
  const reduceMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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
  // Радиус до самого дальнего угла — чтобы круг точно накрыл весь экран.
  const maxX = Math.max(point.x, window.innerWidth - point.x);
  const maxY = Math.max(point.y, window.innerHeight - point.y);
  const endRadius = Math.hypot(maxX, maxY);
  const token = ++vtToken;

  root.style.setProperty('--vt-x', `${point.x}px`);
  root.style.setProperty('--vt-y', `${point.y}px`);
  root.style.setProperty('--vt-r-end', `${Math.ceil(endRadius)}px`);
  root.dataset.vtDirection = direction;
  root.dataset.vtToken = String(token);

  let applied = false;
  const run = () => {
    if (applied) return;
    applied = true;
    flushSync(update);
  };
  try {
    const transition = startViewTransition.call(document, run);
    void transition.finished.catch(() => {}).finally(() => {
      if (root.dataset.vtToken !== String(token)) return;
      root.style.removeProperty('--vt-x');
      root.style.removeProperty('--vt-y');
      root.style.removeProperty('--vt-r-end');
      delete root.dataset.vtDirection;
      delete root.dataset.vtToken;
    });
  } catch {
    if (root.dataset.vtToken === String(token)) {
      root.style.removeProperty('--vt-x');
      root.style.removeProperty('--vt-y');
      root.style.removeProperty('--vt-r-end');
      delete root.dataset.vtDirection;
      delete root.dataset.vtToken;
    }
    if (!applied) update();
  }
}
