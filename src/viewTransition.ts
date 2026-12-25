import { flushSync } from 'react-dom';

export interface ViewTransitionOrigin {
  x: number;
  y: number;
}

/**
 * forward / back повторяют навигацию UniStore, theme — плавную смену
 * цветов оформления.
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

/**
 * Переходы как в UniStore:
 * — вперёд: fade 220 мс + scale 0.82→1 за 340 мс, старый экран
 *   fade 140 мс + scale 1→0.97 за 220 мс;
 * — назад: fade 200 мс + scale 0.86→1 за 320 мс, старый экран
 *   fade 150 мс + scale 1→0.92 за 240 мс;
 * — тема: плавное перекрытие цветов за 460 мс.
 *
 * Точка роста — центр нажатого элемента (как PointOriginState в UniStore).
 * Если View Transitions недоступны или включено уменьшение движения,
 * обновление применяется сразу.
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
  // Радиус до самого дальнего угла — чтобы круг точно накрыл весь экран.
  const maxX = Math.max(point.x, window.innerWidth - point.x);
  const maxY = Math.max(point.y, window.innerHeight - point.y);
  const endRadius = Math.hypot(maxX, maxY);

  root.style.setProperty('--vt-x', `${point.x}px`);
  root.style.setProperty('--vt-y', `${point.y}px`);
  root.style.setProperty('--vt-r-end', `${Math.ceil(endRadius)}px`);
  root.dataset.vtDirection = direction;

  const transition = startViewTransition.call(document, () => {
    flushSync(update);
  });
  transition.finished.finally(() => {
    root.style.removeProperty('--vt-x');
    root.style.removeProperty('--vt-y');
    root.style.removeProperty('--vt-r-end');
    delete root.dataset.vtDirection;
  });
}
