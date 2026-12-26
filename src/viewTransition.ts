import { flushSync } from 'react-dom';

export interface ViewTransitionOrigin {
  x: number;
  y: number;
}

/**
 * forward / back �������� �������� UniStore, theme - ������� ᬥ��
 * 梥⮢ ��ଫ����.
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
 * ���室� ��� � UniStore:
 * - �����: fade 220 �� + scale 0.821 �� 340 ��, ���� ��࠭
 *   fade 140 �� + scale 10.97 �� 220 ��;
 * - �����: fade 200 �� + scale 0.861 �� 320 ��, ���� ��࠭
 *   fade 150 �� + scale 10.92 �� 240 ��;
 * - ⥬�: ������� ��४��⨥ 梥⮢ �� 460 ��.
 *
 * ��窠 ��� - 業�� ����⮣� ������� (��� PointOriginState � UniStore).
 * �᫨ View Transitions ������㯭� ��� ����祭� 㬥��襭�� ��������,
 * ���������� �ਬ������ �ࠧ�.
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
  const token = ++vtToken;

  root.style.setProperty('--vt-x', `${point.x}px`);
  root.style.setProperty('--vt-y', `${point.y}px`);
  root.style.setProperty('--vt-r-end', `${Math.ceil(endRadius)}px`);
  root.dataset.vtDirection = direction;
  root.dataset.vtToken = String(token);

  try {
    const transition = startViewTransition.call(document, () => {
      flushSync(update);
    });
    transition.finished.finally(() => {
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
    update();
  }
}
