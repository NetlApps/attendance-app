import { Spring1D, springDampingRatio, springDurationBounce } from './spring';

/**
 * Глобальный пружинный press-эффект в стиле Prism ElasticPress.
 * Даёт «живое» нажатие кнопкам/карточкам: рост под пальцем + пружинный возврат.
 */
const PRESS = springDampingRatio(1, 420, 0.72);
const TRACK = springDurationBounce(120, 0);
const PRESS_GROWTH = 1 / 8;
const MAX_PRESS_GROWTH = 16;
const PULL_LIMIT_RATIO = 7 / 32;
const PULL_STRETCH = 0.5;
const LIFT_SNAP = 0.975;

const PRESSABLE = [
  'button:not(.bottom-nav-item):not(.nav-cursor):not([disabled])',
  '.status-pick',
  '.pair-option',
  '.calendar-day',
  '.group-switcher-card',
  '.action-tile',
  '.share-option',
  '.weekday-toggle',
  '.back-button',
  '.student-badge',
  '.summary-card',
].join(',');

type Active = {
  el: HTMLElement;
  pointerId: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
  lift: Spring1D;
  pullX: Spring1D;
  pullY: Spring1D;
  dropping: boolean;
  lastTransform: string;
  lastTransition: string;
  lastWillChange: string;
  dropTimer: number | null;
  token: number;
};

let active: Active | null = null;
let activeToken = 0;
let dirty = false;

function rubberBand(overshoot: number, limit: number) {
  const pull = 1 - 1 / ((Math.abs(overshoot) * 0.55) / limit + 1);
  return limit * pull * Math.sign(overshoot);
}

function applyFrame() {
  if (!active) return;
  if (!active.el.isConnected) {
    cleanup(active);
    active = null;
    return;
  }
  const lift = Math.max(0, active.lift.value);
  const pullX = active.pullX.value;
  const pullY = active.pullY.value;
  const { width, height } = active;
  const g = Math.min(PRESS_GROWTH * 2, MAX_PRESS_GROWTH / Math.max(1, Math.max(width, height)));
  const swell = 1 + lift * g;
  const sx = swell * (1 + Math.abs(pullX) / Math.max(1, width) * PULL_STRETCH);
  const sy = swell * (1 + Math.abs(pullY) / Math.max(1, height) * PULL_STRETCH);
  active.el.style.transform = `translate(${pullX.toFixed(2)}px,${pullY.toFixed(2)}px) scale(${sx.toFixed(5)},${sy.toFixed(5)})`;

  if (active.dropping && active.lift.value >= LIFT_SNAP && Math.abs(active.pullX.value) < 0.2 && Math.abs(active.pullY.value) < 0.2) {
    active.lift.springTo(0, PRESS);
    active.dropping = false;
  }

  const done = !active.lift.running && !active.pullX.running && !active.pullY.running
    && active.lift.value <= 0.001 && Math.abs(active.pullX.value) < 0.1 && Math.abs(active.pullY.value) < 0.1;
  if (done) {
    cleanup(active);
    active = null;
  }
}

function scheduleFrame() {
  if (dirty) return;
  dirty = true;
  queueMicrotask(() => {
    dirty = false;
    applyFrame();
  });
}

function clearDropTimer(a: Active) {
  if (a.dropTimer !== null) {
    window.clearTimeout(a.dropTimer);
    a.dropTimer = null;
  }
}

function cleanup(a: Active) {
  clearDropTimer(a);
  a.lift.dispose();
  a.pullX.dispose();
  a.pullY.dispose();
  a.el.style.transform = a.lastTransform;
  a.el.style.transition = a.lastTransition;
  a.el.style.willChange = a.lastWillChange;
}

function findPressable(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest(PRESSABLE);
  return el instanceof HTMLElement ? el : null;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  if (active) {
    const prev = active;
    active = null;
    cleanup(prev);
  }
  const el = findPressable(event.target);
  if (!el) return;
  if (el.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (prefersReducedMotion()) return;

  const rect = el.getBoundingClientRect();
  const a: Active = {
    el,
    pointerId: event.pointerId,
    originX: event.clientX,
    originY: event.clientY,
    width: rect.width,
    height: rect.height,
    lift: new Spring1D(0, scheduleFrame),
    pullX: new Spring1D(0, scheduleFrame),
    pullY: new Spring1D(0, scheduleFrame),
    dropping: false,
    lastTransform: el.style.transform,
    lastTransition: el.style.transition,
    lastWillChange: el.style.willChange,
    dropTimer: null,
    token: ++activeToken,
  };
  active = a;
  el.style.willChange = 'transform';
  el.style.transition = 'none';
  a.lift.springTo(1, PRESS);
  applyFrame();
}

function onPointerMove(event: PointerEvent) {
  if (!active || event.pointerId !== active.pointerId) return;
  const dx = event.clientX - active.originX;
  const dy = event.clientY - active.originY;
  const limit = Math.max(8, Math.min(active.width, active.height) * PULL_LIMIT_RATIO);
  active.pullX.springTo(rubberBand(dx * 0.18, limit), TRACK);
  active.pullY.springTo(rubberBand(dy * 0.18, limit), TRACK);
}

function releaseActive(force = false) {
  if (!active) return;
  clearDropTimer(active);
  const token = active.token;
  active.pullX.springTo(0, PRESS);
  active.pullY.springTo(0, PRESS);
  active.dropping = !force;
  if (force) {
    active.lift.springTo(0, PRESS);
    applyFrame();
    return;
  }
  applyFrame();
  if (active && active.lift.value >= LIFT_SNAP) {
    active.lift.springTo(0, PRESS);
    active.dropping = false;
  } else if (active) {
    active.dropTimer = window.setTimeout(() => {
      if (!active || active.token !== token) return;
      if (!active.dropping) return;
      active.dropping = false;
      active.lift.springTo(0, PRESS);
    }, 120);
  }
}

function onPointerUp(event: PointerEvent) {
  if (!active || event.pointerId !== active.pointerId) return;
  releaseActive();
}

function onPointerCancel(event: PointerEvent) {
  if (!active || event.pointerId !== active.pointerId) return;
  releaseActive(true);
}

function releaseIfAny() {
  if (active) releaseActive(true);
}

export function installPressEffect() {
  if (typeof window === 'undefined') return () => {};
  const opts: AddEventListenerOptions = { capture: true, passive: true };
  window.addEventListener('pointerdown', onPointerDown, opts);
  window.addEventListener('pointermove', onPointerMove, opts);
  window.addEventListener('pointerup', onPointerUp, opts);
  window.addEventListener('pointercancel', onPointerCancel, opts);
  window.addEventListener('blur', releaseIfAny);
  document.addEventListener('visibilitychange', releaseIfAny);
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, opts);
    window.removeEventListener('pointermove', onPointerMove, opts);
    window.removeEventListener('pointerup', onPointerUp, opts);
    window.removeEventListener('pointercancel', onPointerCancel, opts);
    window.removeEventListener('blur', releaseIfAny);
    document.removeEventListener('visibilitychange', releaseIfAny);
    if (active) { cleanup(active); active = null; }
  };
}
