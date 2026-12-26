import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useApp } from './store';
import { runViewTransition } from './viewTransition';
import { Spring1D, springDampingRatio, springDurationBounce } from './spring';
import { installPressEffect } from './pressEffect';
import { saveNativeBackupNow } from './storage';
import { runTopBackHandler } from './backHandler';
import { nextPairNumber, todayISO } from './utils';
import { useReminders } from './useReminders';
import {
  checkForUpdate,
  downloadUpdate,
  formatBytes,
  getOtaState,
  installUpdate,
  isAndroidApp,
  openUpdatePermission,
  useOtaState,
  type OtaState,
} from './ota';
import type { IconName } from './components/Icon';
import { Icon } from './components/Icon';
import { HomeScreen } from './screens/HomeScreen';
import { MarkSetupScreen } from './screens/MarkSetupScreen';
import { MarkScreen } from './screens/MarkScreen';
import { MarkListScreen } from './screens/MarkListScreen';
import { MarkSummaryScreen } from './screens/MarkSummaryScreen';
import { CalendarScreen } from './screens/CalendarScreen';
import { DayScreen } from './screens/DayScreen';
import { PairScreen } from './screens/PairScreen';
import { ReportsScreen } from './screens/ReportsScreen';
import { StudentsScreen } from './screens/StudentsScreen';
import { GroupsScreen } from './screens/GroupsScreen';
import { SettingsScreen } from './screens/SettingsScreen';

const PENDING_OTA_STATES = new Set<OtaState['state']>([
  'checking',
  'available',
  'downloading',
  'ready',
  'installing',
  'need_permission',
]);

/** Повторная проверка при возврате в приложение — не чаще раза в минуту. */
const AUTO_OTA_RECHECK_MS = 60_000;

type Route =
  | { name: 'home' }
  | { name: 'mark-setup'; date?: string; pair?: number }
  | { name: 'mark'; groupId: string; date: string; pairNumber: number }
  | { name: 'mark-list'; groupId: string; date: string; pairNumber: number }
  | { name: 'mark-summary'; groupId: string; date: string; pairNumber: number }
  | { name: 'calendar' }
  | { name: 'day'; groupId: string; date: string }
  | { name: 'pair'; groupId: string; date: string; pairNumber: number }
  | { name: 'reports' }
  | { name: 'students' }
  | { name: 'groups' }
  | { name: 'settings' };

const tabs: { route: Route; label: string; icon: IconName; match: Route['name'][] }[] = [
  { route: { name: 'home' }, label: 'Главная', icon: 'home', match: ['home'] },
  {
    route: { name: 'calendar' },
    label: 'Календарь',
    icon: 'calendar',
    match: ['calendar', 'day', 'pair'],
  },
  { route: { name: 'reports' }, label: 'Отчёты', icon: 'chart', match: ['reports'] },
  {
    route: { name: 'students' },
    label: 'Студенты',
    icon: 'users',
    match: ['students', 'groups'],
  },
  { route: { name: 'settings' }, label: 'Настройки', icon: 'settings', match: ['settings'] },
];

function isMarkRoute(route: Route): boolean {
  return (
    route.name === 'mark-setup' ||
    route.name === 'mark' ||
    route.name === 'mark-list' ||
    route.name === 'mark-summary'
  );
}

function hapticTick(): void {
  try {
    if (window.AndroidApp?.vibrate) {
      window.AndroidApp.vibrate(8);
      return;
    }
    navigator.vibrate?.(8);
  } catch {
    // Тактильный отклик не критичен.
  }
}

interface NavCursorState {
  x: number;
  y: number;
  width: number;
  height: number;
  snapping: boolean;
  pressed: boolean;
  dragging: boolean;
  stretching: number;
  litIndex: number;
}

interface NavDragState {
  pointerId: number;
  startX: number;
  startY: number;
  startIndex: number;
  active: boolean;
  moved: boolean;
  lastIndex: number;
  lastX: number;
  lastTime: number;
}

interface NavPoint {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  overshoot: number;
}

/**
 * Нижняя панель в стиле FLClash: плавающий стеклянный док и «линза»,
 * которая перетекает к выбранной вкладке. Нажатие приподнимает линзу,
 * перетаскивание ведёт её за пальцем с пружинным растяжением, а отпускание
 * доводит до ближайшей вкладки с пружинным доводчиком.
 */
function BottomNav({
  activeName,
  onSelect,
}: {
  activeName?: Route['name'];
  onSelect: (route: Route) => void;
}) {
  const navRef = useRef<HTMLElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const lensRef = useRef<HTMLSpanElement | null>(null);
  const glowRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<
    | (NavDragState & {
        lastVx: number;
        liftValue: number;
      })
    | null
  >(null);
  const longPressRef = useRef<number | null>(null);
  const dragVisualRef = useRef({ dragging: false, pressing: false });
  const suppressClickRef = useRef(false);
  const syncedRef = useRef(false);
  const layoutRef = useRef({ centers: [] as number[], widths: [] as number[], heights: [] as number[], ys: [] as number[], navW: 0, navH: 0, navLeft: 0 });

  const activeIndex = Math.max(0, tabs.findIndex((tab) => tab.route.name === activeName));
  const [litIndex, setLitIndex] = useState(activeIndex);
  const litRef = useRef(activeIndex);
  const activeRef = useRef(activeIndex);
  activeRef.current = activeIndex;

  // Пружины как в prism_ui/lib/navigation_dock.dart (one-to-one).
  const TRACK = springDurationBounce(120, 0);
  const PRESS = springDampingRatio(1, 420, 0.72);
  const FOLLOW = springDampingRatio(1, 1024, 0.9);
  const LIFT = springDurationBounce(160, 0);
  const TRAVEL = springDurationBounce(240, 0.04);
  const JELLY_SPRING = springDampingRatio(1, 100, 0.4);
  const PRESS_RELEASE = PRESS;
  const GLOW_IN = springDurationBounce(100, 0);
  const GLOW_OUT = springDurationBounce(220, 0);

  const LENS_GROWTH = 8;
  const LENS_MAGNIFY = 0.16;
  const LIFT_SNAP = 0.975;
  const LIFT_RELEASE_DIST = 0.04;
  const JELLY_SPEED = 3;
  const JELLY_STRETCH = 0.2;
  const JELLY_BRAKE = 25;
  const JELLY_SQUASH = 0.15;
  const JELLY_ASPECT = 1.4;
  const PULL_LIMIT_RATIO = 7 / 32;
  const PULL_STRETCH = 0.5;
  const PRESS_GROWTH = 1 / 8;
  const MAX_PRESS_GROWTH = 16;
  const OVERDRAG = 0.35;
  const FLING_PROJECTION = 0.1; // seconds

  const springsRef = useRef<{
    lens: Spring1D;
    lift: Spring1D;
    stretch: Spring1D;
    jelly: Spring1D;
    swell: Spring1D;
    glow: Spring1D;
  } | null>(null);
  const droppingRef = useRef(false);
  const pointerRef = useRef<number | null>(null);
  const internalNavRef = useRef(false);
  const mountedRef = useRef(true);
  const suppressClickTimerRef = useRef<number | null>(null);

  const setLit = (index: number) => {
    if (litRef.current === index) return;
    litRef.current = index;
    if (mountedRef.current) setLitIndex(index);
  };

  const getLayout = () => {
    const nav = navRef.current;
    if (!nav) return null;
    // Меряем базовую геометрию без drag-transform, иначе pointer mapping "плывёт".
    const prevTransform = nav.style.transform;
    const prevOrigin = nav.style.transformOrigin;
    nav.style.transform = 'translateX(-50%)';
    nav.style.transformOrigin = '50% 50%';
    const items = Array.from(nav.querySelectorAll<HTMLButtonElement>('.bottom-nav-item'));
    if (items.length === 0) {
      nav.style.transform = prevTransform;
      nav.style.transformOrigin = prevOrigin;
      return null;
    }
    const navRect = nav.getBoundingClientRect();
    const centers: number[] = [];
    const widths: number[] = [];
    const heights: number[] = [];
    const ys: number[] = [];
    for (const item of items) {
      const r = item.getBoundingClientRect();
      centers.push(r.left + r.width / 2 - navRect.left);
      widths.push(r.width);
      heights.push(r.height);
      ys.push(r.top + r.height / 2 - navRect.top);
    }
    nav.style.transform = prevTransform;
    nav.style.transformOrigin = prevOrigin;
    const layout = { centers, widths, heights, ys, navW: navRect.width, navH: navRect.height, navLeft: navRect.left };
    if (layout.navW <= 0 || layout.widths.some((w) => w <= 0)) return null;
    layoutRef.current = layout;
    return layout;
  };

  const layoutOrRead = () => getLayout() ?? (layoutRef.current.centers.length ? layoutRef.current : null);

  const clampIndex = (v: number) => Math.min(tabs.length - 1, Math.max(0, v));

  const centerAt = (pos: number, centers: number[]) => {
    if (centers.length === 0) return 0;
    if (centers.length === 1) return centers[0] + pos * 1;
    const i = Math.floor(Math.min(centers.length - 2, Math.max(0, pos)));
    const t = pos - i;
    return centers[i] + (centers[i + 1] - centers[i]) * t;
  };

  const indexAtPosition = (pos: number) => clampIndex(Math.round(pos));

  const positionAtX = (clientX: number) => {
    const nav = navRef.current;
    const layout = layoutRef.current.centers.length ? layoutRef.current : layoutOrRead();
    if (!nav || !layout || layout.centers.length === 0) return null;
    const left = (Number.isFinite((layout as any).navLeft) && (layout as any).navW > 0) ? (layout as any).navLeft : nav.getBoundingClientRect().left;
    const centers = layout.centers;
    const rawX = clientX - left;
    const first = centers[0];
    const last = centers[centers.length - 1];
    const x = Math.min(last, Math.max(first, rawX));
    const overshoot = rawX < first ? rawX - first : rawX > last ? rawX - last : 0;
    // index as float by segment
    let pos = 0;
    if (centers.length === 1) pos = 0;
    else if (rawX <= first) pos = (rawX - first) / Math.max(1, centers[1] - first);
    else if (rawX >= last) pos = (centers.length - 1) + (rawX - last) / Math.max(1, last - centers[centers.length - 2]);
    else {
      let i = 0;
      while (i < centers.length - 2 && rawX > centers[i + 1]) i++;
      pos = i + (rawX - centers[i]) / Math.max(1, centers[i + 1] - centers[i]);
    }
    // clamp to overdrag
    let clampedPos = pos;
    if (pos < 0) clampedPos = -rubberBand(-pos, OVERDRAG);
    if (pos > centers.length - 1) clampedPos = (centers.length - 1) + rubberBand(pos - (centers.length - 1), OVERDRAG);
    const nearest = indexAtPosition(Math.min(centers.length - 1, Math.max(0, pos)));
    return { pos: clampedPos, rawPos: pos, overshoot, nearest, x: rawX };
  };

  const rubberBand = (overshoot: number, limit: number) => {
    const safeLimit = Math.max(1, Math.abs(limit));
    const pull = 1 - 1 / ((Math.abs(overshoot) * 0.55) / safeLimit + 1);
    return safeLimit * pull * Math.sign(overshoot);
  };

  const saturate = (value: number) => 1 - 2 / (Math.exp(2 * value) + 1);

  const applyFrame = () => {
    const nav = navRef.current;
    const cursor = cursorRef.current;
    const lens = lensRef.current;
    const glow = glowRef.current;
    const springs = springsRef.current;
    const layout = layoutRef.current;
    if (!nav || !cursor || !lens || !springs || layout.centers.length === 0) {
      if (cursor) cursor.style.opacity = '0';
      return;
    }
    if (layout.navW <= 0 || layout.widths.some((w) => w <= 0)) {
      cursor.style.opacity = '0';
      return;
    }

    const pos = springs.lens.value;
    const lift = Math.max(0, Math.min(1, springs.lift.value));
    const jelly = springs.jelly.value;
    const stretch = springs.stretch.value; // px pull
    const swell = Math.max(0, springs.swell.value);
    const glowV = Math.max(0, Math.min(1, springs.glow.value));

    const centers = layout.centers;
    const widths = layout.widths;
    const heights = layout.heights;
    const ys = layout.ys;
    const i = Math.floor(Math.min(centers.length - 2, Math.max(0, pos)));
    const tpos = pos - i;
    const cx = centers.length === 1 ? centers[0] : centers[i] + (centers[Math.min(i + 1, centers.length - 1)] - centers[i]) * Math.max(0, Math.min(1, tpos));
    const cy = ys.length === 1 ? ys[0] : ys[i] + (ys[Math.min(i + 1, ys.length - 1)] - ys[i]) * Math.max(0, Math.min(1, tpos));
    const baseW = widths.length === 1 ? widths[0] : widths[i] + (widths[Math.min(i + 1, widths.length - 1)] - widths[i]) * Math.max(0, Math.min(1, tpos));
    const baseH = heights.length === 1 ? heights[0] : heights[i] + (heights[Math.min(i + 1, heights.length - 1)] - heights[i]) * Math.max(0, Math.min(1, tpos));

    const growth = LENS_GROWTH * 2 * lift;
    const w = (baseW + growth) * (1 + jelly);
    const h = (baseH + growth) * (1 - jelly * JELLY_ASPECT);

    // База по ближайшей вкладке (стабильная форма), динамика — только transform scale.
    const nearestIdx = indexAtPosition(clampIndex(pos));
    const refW = Math.max(1, widths[nearestIdx] ?? baseW);
    const refH = Math.max(1, heights[nearestIdx] ?? baseH);
    const wStr = refW.toFixed(2) + 'px';
    const hStr = refH.toFixed(2) + 'px';
    if (cursor.style.width !== wStr) cursor.style.width = wStr;
    if (cursor.style.height !== hStr) cursor.style.height = hStr;
    const cursorScaleX = w / refW;
    const cursorScaleY = h / refH;
    cursor.style.transform = `translate3d(${cx.toFixed(2)}px,${cy.toFixed(2)}px,0) translate(-50%,-50%) scale(${cursorScaleX.toFixed(5)},${cursorScaleY.toFixed(5)})`;
    if (cursor.style.opacity !== '1') cursor.style.opacity = '1';

    // Содержимое внутри линзы чуть увеличивается при подъёме (как Prism lens magnify).
    const magnify = 1 + LENS_MAGNIFY * lift;
    lens.style.transform = `scale(${magnify.toFixed(4)})`;

    // Свечение под пальцем (как glow в Prism: усиливается при нажатии).
    if (glow) {
      glow.style.opacity = String(Math.min(1, glowV * 0.9));
      glow.style.transform = `scale(${(0.82 + 0.22 * glowV).toFixed(3)})`;
    }

    // Сжатие/растяжение всего дока при нажатии (ElasticPress из Prism).
    const navW = layout.navW || nav.offsetWidth;
    const navH = layout.navH || nav.offsetHeight;
    const side = Math.max(navW, navH);
    const swellScale = 1 + swell * Math.min(PRESS_GROWTH * 2, MAX_PRESS_GROWTH / Math.max(1, side));
    const scaleX = swellScale * (1 + Math.abs(stretch) / Math.max(1, navW) * PULL_STRETCH);
    const scaleY = swellScale; // горизонтальный pull
    const pullX = stretch;
    nav.style.transform = `translateX(-50%) translate(${pullX.toFixed(2)}px,0px) scale(${scaleX.toFixed(5)},${scaleY.toFixed(5)})`;
    nav.style.transformOrigin = '50% 50%';

    // Подсветка иконки под линзой.
    const nearest = indexAtPosition(clampIndex(pos));
    setLit(nearest);

    // Jelly: цель зависит от скорости/торможения линзы (как _wobble() в Prism).
    const velocity = springs.lens.velocity; // index units / sec
    const accel = springs.lens.acceleration();
    const braking = Math.max(0, -accel * Math.sign(velocity));
    const jellyTarget = JELLY_STRETCH * saturate(Math.abs(velocity) / JELLY_SPEED) - JELLY_SQUASH * saturate(braking / JELLY_BRAKE);
    const currentJellyTarget = springs.jelly.target;
    if (Math.abs(jellyTarget - currentJellyTarget) > 0.0005 || (Math.abs(jellyTarget) < 0.001 && Math.abs(springs.jelly.value) > 0.001)) {
      springs.jelly.springTo(jellyTarget, JELLY_SPRING);
    }

    // Отпускание лифта: после отпускания ждём, пока линза дошла и lift почти поднят.
    if (droppingRef.current && pointerRef.current === null) {
      const near = Math.abs(springs.lens.target - springs.lens.value) <= LIFT_RELEASE_DIST;
      if (springs.lift.value >= LIFT_SNAP && near) {
        droppingRef.current = false;
        springs.lift.springTo(0, LIFT);
      }
    }
  };

    // Вызывается из spring onUpdate; пружины тикаются в одном общем rAF (spring.ts).
  // Батчим в 1 проход за кадр (микротаск после tickAll), без лишнего rAF и без 6 вызовов.
  const navDirtyRef = useRef(false);
  const scheduleApply = () => {
    if (navDirtyRef.current) return;
    navDirtyRef.current = true;
    queueMicrotask(() => {
      navDirtyRef.current = false;
      if (!mountedRef.current) return;
      applyFrame();
    });
  };

  const ensureSprings = () => {
    if (springsRef.current) return springsRef.current;
    const mk = (v: number) => new Spring1D(v, scheduleApply);
    springsRef.current = {
      lens: mk(activeIndex),
      lift: mk(0),
      stretch: mk(0),
      jelly: mk(0),
      swell: mk(0),
      glow: mk(0),
    };
    return springsRef.current;
  };

  useEffect(() => {
    mountedRef.current = true;
    ensureSprings();
    const cancelNavPress = () => {
      clearLongPress();
      suppressClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      dragRef.current = null;
      pointerRef.current = null;
      droppingRef.current = false;
      internalNavRef.current = false;
      const springs = springsRef.current;
      if (springs) {
        springs.lens.jumpTo(activeRef.current);
        springs.stretch.springTo(0, PRESS_RELEASE);
        springs.lift.springTo(0, LIFT);
        springs.swell.springTo(0, PRESS_RELEASE);
        springs.glow.springTo(0, GLOW_OUT);
        springs.jelly.jumpTo(0);
      }
      const nav = navRef.current;
      const cursor = cursorRef.current;
      if (nav) { nav.classList.remove('is-dragging', 'is-pressing'); }
      if (cursor) { cursor.classList.remove('is-dragging', 'is-pressed', 'is-snapping'); }
      setLit(activeRef.current);
    };
    const onVis = () => { if (document.visibilityState !== 'visible') cancelNavPress(); };
    window.addEventListener('blur', cancelNavPress);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('blur', cancelNavPress);
      document.removeEventListener('visibilitychange', onVis);
      clearLongPress();
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      const s = springsRef.current;
      if (s) {
        s.lens.dispose();
        s.lift.dispose();
        s.stretch.dispose();
        s.jelly.dispose();
        s.swell.dispose();
        s.glow.dispose();
      }
      springsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const springs = ensureSprings();
    const internal = internalNavRef.current;
    internalNavRef.current = false;
    const sync = (animate: boolean) => {
      const layout = getLayout();
      if (!layout) return;
      const idx = clampIndex(activeIndex);
      if (animate && syncedRef.current) {
        springs.lens.springTo(idx, TRAVEL);
      } else {
        springs.lens.jumpTo(idx);
        springs.jelly.jumpTo(0);
        springs.stretch.jumpTo(0);
      }
      // Не обрываем собственное отпускание после тапа/drag: оно само дойдёт до цели.
      if (!(internal && pointerRef.current === null)) {
        springs.lift.springTo(0, LIFT);
        springs.swell.springTo(0, PRESS_RELEASE);
        droppingRef.current = false;
      }
      setLit(idx);
      applyFrame();
    };
    sync(syncedRef.current);
    syncedRef.current = true;
    const nav = navRef.current;
    if (!nav) return;
    const observer = new ResizeObserver(() => {
      getLayout();
      applyFrame();
    });
    observer.observe(nav);
    let alive = true;
    document.fonts?.ready.then(() => {
      if (alive) {
        getLayout();
        applyFrame();
      }
    });
    return () => {
      alive = false;
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex]);

  const clearLongPress = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const suppressNextClick = () => {
    suppressClickRef.current = true;
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 250);
  };

  const setCursorClass = (dragging: boolean, pressing: boolean) => {
    const prev = dragVisualRef.current;
    if (prev.dragging === dragging && prev.pressing === pressing) return;
    prev.dragging = dragging;
    prev.pressing = pressing;
    const nav = navRef.current;
    const cursor = cursorRef.current;
    if (nav) {
      nav.classList.toggle('is-dragging', dragging);
      nav.classList.toggle('is-pressing', pressing);
    }
    if (cursor) {
      cursor.classList.toggle('is-dragging', dragging);
      cursor.classList.toggle('is-snapping', !dragging);
    }
  };

  const pressAt = (clientX: number, index: number) => {
    const springs = ensureSprings();
    getLayout();
    droppingRef.current = false;
    springs.swell.springTo(1, PRESS);
    springs.lift.springTo(1, LIFT);
    springs.lens.springTo(index, TRAVEL);
    springs.glow.jumpTo(0);
    springs.glow.springTo(1, GLOW_IN);

    setLit(index);
    setCursorClass(false, true);
  };

  const slideTo = (clientX: number) => {
    const springs = ensureSprings();
    const nav = navRef.current;
    const info = positionAtX(clientX);
    if (!info || !nav) return;
    const layout = layoutRef.current.centers.length ? layoutRef.current : getLayout();
    const navW = layout?.navW || nav.offsetWidth;
    const overshoot = info.x < 0 ? info.x : info.x > navW ? info.x - navW : 0;
    const limit = navW * PULL_LIMIT_RATIO;
    const pull = rubberBand(overshoot, limit);
    // During drag: follow finger 1:1 (no spring lag). Spring is used only on release/settle.
    springs.stretch.jumpTo(pull);
    springs.lens.jumpTo(info.pos);
    springs.jelly.jumpTo(0);
    const nearest = clampIndex(info.nearest);
    const drag = dragRef.current;
    if (drag && nearest !== drag.lastIndex) {
      drag.lastIndex = nearest;
      hapticTick();
    }

    setCursorClass(true, true);
  };

  const startDragging = (drag: NavDragState & { lastVx: number; liftValue: number }, clientX: number) => {
    if (drag.active) return;
    drag.active = true;
    clearLongPress();
    const info = positionAtX(clientX);
    if (info) {
      drag.lastIndex = clampIndex(info.nearest);
      drag.lastX = clientX;
      drag.lastTime = performance.now();
      setLit(drag.lastIndex);
    }
    setCursorClass(true, true);
    hapticTick();
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (pointerRef.current !== null) return;
    clearLongPress();
    suppressClickRef.current = false;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startIndex: index,
      active: false,
      moved: false,
      lastIndex: index,
      lastX: event.clientX,
      lastTime: performance.now(),
      lastVx: 0,
      liftValue: 0,
    };
    pointerRef.current = event.pointerId;
    pressAt(event.clientX, index);
    longPressRef.current = window.setTimeout(() => {
      const d = dragRef.current;
      if (!d || d.pointerId !== event.pointerId) return;
      startDragging(d, d.startX);
    }, 120);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== event.pointerId) return;
    const dx = event.clientX - d.startX;
    const dy = event.clientY - d.startY;
    const now = performance.now();
    const dt = Math.max(8, now - d.lastTime);
    d.lastVx = (event.clientX - d.lastX) / dt * 1000; // px/sec
    d.lastX = event.clientX;
    d.lastTime = now;

    if (!d.active) {
      if (Math.hypot(dx, dy) > 9) clearLongPress();
      if (Math.abs(dx) > 7 && Math.abs(dx) > Math.abs(dy)) {
        d.moved = true;
        startDragging(d, event.clientX);
      } else {
        return;
      }
    }
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) d.moved = true;
    slideTo(event.clientX);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    clearLongPress();
    if (!d || d.pointerId !== event.pointerId) return;
    dragRef.current = null;

    if (!d.active) {
      // Короткое нажатие: выбираем на отпускании (как в Prism/FLClash).
      suppressNextClick();
      const springs = ensureSprings();
      springs.stretch.springTo(0, PRESS_RELEASE);
      springs.lens.springTo(d.startIndex, TRAVEL);
      springs.swell.springTo(0, PRESS_RELEASE);
      springs.glow.springTo(0, GLOW_OUT);
      springs.lift.springTo(0, LIFT);
      droppingRef.current = false;
      pointerRef.current = null;
      setCursorClass(false, false);
      const tab = tabs[d.startIndex];
      internalNavRef.current = true;
      if (tab) onSelect(tab.route);
      if (d.startIndex !== activeIndex) hapticTick();
      return;
    }

    event.preventDefault();
    suppressNextClick();
    const info = positionAtX(event.clientX);
    const rawNearest = info ? clampIndex(info.nearest) : d.startIndex;
    // вычисляем флик
    const layout = layoutOrRead();
    let target = rawNearest;
    if (layout && d.moved && Math.abs(event.clientX - d.startX) >= 14 && rawNearest === d.startIndex) {
      // Small horizontal fling: move in the direction of the finger movement.
      target = clampIndex(d.startIndex + ((event.clientX - d.startX) > 0 ? 1 : -1));
    } else if (layout) {
      // fling projection
      const centers = layout.centers;
      const springs = ensureSprings();
      const pos = springs.lens.value;
      const i = Math.floor(Math.min(centers.length - 2, Math.max(0, pos)));
      const extent = centers.length > 1 ? Math.max(1, Math.abs(centers[Math.min(i + 1, centers.length - 1)] - centers[i])) : 1;
      const velIndex = (d.lastVx / extent);
      const lead = velIndex * FLING_PROJECTION;
      const projected = Math.round(pos + lead);
      target = clampIndex(Math.min(rawNearest + 1, Math.max(rawNearest - 1, projected)));
    }
    const springs = ensureSprings();
    springs.stretch.springTo(0, PRESS_RELEASE);
    springs.lens.springTo(target, TRAVEL);
    springs.swell.springTo(0, PRESS_RELEASE);
    springs.glow.springTo(0, GLOW_OUT);
    springs.lift.springTo(0, LIFT);
    droppingRef.current = false;
    pointerRef.current = null;
    setCursorClass(false, false);
    // Подсветка переключится естественно, когда линза «докрутится» (через applyFrame),
    // чтобы не было рывка при резком перетягивании.
    if (target !== d.startIndex) hapticTick();
    const tab = tabs[target];
    internalNavRef.current = true;
    if (tab) onSelect(tab.route);
  };

  const handlePointerCancel = (event?: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (event && d && d.pointerId !== event.pointerId) return;
    clearLongPress();
    dragRef.current = null;
    pointerRef.current = null;
    suppressClickRef.current = false;
    const springs = ensureSprings();
    springs.stretch.springTo(0, PRESS_RELEASE);
    springs.lens.springTo(activeRef.current, TRAVEL);
    springs.swell.springTo(0, PRESS_RELEASE);
    springs.glow.springTo(0, GLOW_OUT);
    springs.lift.springTo(0, LIFT);
    droppingRef.current = false;
    setCursorClass(false, false);
    setLit(activeRef.current);
  };

  const moveLensTo = (index: number) => {
    const springs = ensureSprings();
    getLayout();
    springs.lens.springTo(index, TRAVEL);
    springs.stretch.springTo(0, PRESS_RELEASE);
    springs.swell.springTo(0, PRESS_RELEASE);
    springs.lift.springTo(0, LIFT);
    springs.glow.springTo(0, GLOW_OUT);
    droppingRef.current = false;
    setLit(index);
    setCursorClass(false, false);
  };

  return (
    <nav
      ref={navRef}
      className="bottom-nav no-print"
      aria-label="Основная навигация"
      onContextMenu={(event) => event.preventDefault()}
    >
      {tabs.map((tab, index) => {
        const active = activeName === tab.route.name;
        const lit = litIndex === index;
        return (
          <button
            key={tab.label}
            type="button"
            className={`bottom-nav-item${active ? ' is-active' : ''}${lit ? ' is-lit' : ''}`}
            onClick={(event) => {
              if (suppressClickRef.current) {
                // keyboard/AT click обычно имеет detail === 0 — не подавляем его.
                if (event.detail !== 0) {
                  event.preventDefault();
                  event.stopPropagation();
                  suppressClickRef.current = false;
                  return;
                }
                suppressClickRef.current = false;
              }
              moveLensTo(index);
              onSelect(tab.route);
            }}
            onPointerDown={(event) => handlePointerDown(event, index)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onLostPointerCapture={handlePointerCancel}
            aria-current={active ? 'page' : undefined}
          >
            <Icon name={tab.icon} size={24} />
            <span>{tab.label}</span>
          </button>
        );
      })}
      <div ref={cursorRef} className="nav-cursor is-visible" style={{ opacity: 0 }} aria-hidden="true">
        <span ref={lensRef} className="nav-cursor-lens">
          <span ref={glowRef} className="nav-cursor-glow" />
          <span className="nav-cursor-shine" />
          <span className="nav-cursor-specular" />
        </span>
      </div>
    </nav>
  );
}

function UpdateBanner({
  state,
  onDismiss,
}: {
  state: OtaState;
  onDismiss: () => void;
}) {
  const { data } = useApp();
  const prepareUpdate = () => {
    if (isAndroidApp()) saveNativeBackupNow(data);
  };

  if (
    state.state !== 'available' &&
    state.state !== 'downloading' &&
    state.state !== 'ready' &&
    state.state !== 'need_permission'
  ) {
    return null;
  }

  const version = state.versionName ? ` ${state.versionName}` : '';
  const progress = state.progress ?? 0;
  const size = formatBytes(state.size);
  const firstNote =
    state.notes
      ?.split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? '';

  let title = `Доступно обновление${version}`;
  let detail = [size, firstNote].filter(Boolean).join(' · ');
  let actionLabel = 'Обновить';
  let action: (() => void) | null = () => {
    prepareUpdate();
    downloadUpdate(true);
  };
  let disabled = false;

  if (state.state === 'downloading') {
    title = `Скачивание обновления${version}`;
    detail = `Загружено ${progress}%${size ? ` из ${size}` : ''}`;
    actionLabel = 'Скачивание…';
    action = null;
    disabled = true;
  } else if (state.state === 'ready') {
    title = `Обновление${version} готово`;
    detail = 'Файл проверен по SHA-256 и подписи. Осталось подтвердить установку.';
    actionLabel = 'Установить';
    action = () => {
      prepareUpdate();
      installUpdate();
    };
  } else if (state.state === 'need_permission') {
    title = 'Нужно разрешение на установку';
    detail = 'Разрешите приложению устанавливать обновления, затем нажмите «Установить».';
    actionLabel = 'Разрешить';
    action = () => openUpdatePermission();
  }

  return (
    <div className={`update-banner no-print is-${state.state}`} role="status">
      <span className="update-banner-icon">
        <Icon name="download" size={20} />
      </span>
      <div className="update-banner-text">
        <strong>{title}</strong>
        <span>{detail}</span>
        {state.state === 'downloading' && (
          <span className="update-progress" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </span>
        )}
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        onClick={action ?? undefined}
        disabled={disabled}
      >
        {actionLabel}
      </button>
      <button
        type="button"
        className="icon-button small"
        onClick={onDismiss}
        aria-label="Скрыть уведомление об обновлении"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function AppContent() {
  const { data, activeGroup, toasts, dismissToast, notify } = useApp();
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [stack, setStack] = useState<Route[]>([]);
  const transitionOrigin = useRef({ x: 0, y: 0, hasPointer: false });
  const historyReady = useRef(false);

  // Один раз после запуска переносим старые JSON-копии из «Загрузок» в
  // приватное хранилище приложения, чтобы они не мешались в проводнике.
  useEffect(() => {
    const bridge = window.AndroidApp;
    if (!bridge?.migrateLegacyBackups) return;
    const timer = window.setTimeout(() => {
      try {
        const raw = bridge.migrateLegacyBackups?.();
        if (!raw) return;
        const result = JSON.parse(raw) as { moved?: number };
        if ((result.moved ?? 0) > 0) {
          notify(
            `Старые копии перенесены в приложение: ${result.moved}. Из «Загрузок» они удалены.`,
            'info',
          );
        }
      } catch {
        // Перенос не критичен: приложение продолжает работать с обычными копиями.
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [notify]);

  const pushHistory = () => {
    window.history.pushState({ attendanceApp: true }, '');
  };

  useEffect(() => {
    if (!historyReady.current) {
      window.history.replaceState(
        { ...(window.history.state ?? {}), attendanceApp: true },
        '',
      );
      historyReady.current = true;
    }
    const handlePopState = () => {
      if (route.name === 'home' && stack.length === 0) return;
      back();
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [route, stack]);

  useEffect(() => {
    const rememberOrigin = (event: PointerEvent) => {
      // UniStore запоминает центр нажатого элемента, а не точку касания:
      // так переход одинаково раскрывается из кнопки, карточки или вкладки.
      const element = (event.target as Element | null)?.closest?.(
        'button, a, [role="button"], .bottom-nav-item',
      ) as HTMLElement | null;
      if (element) {
        const rect = element.getBoundingClientRect();
        transitionOrigin.current = {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          hasPointer: true,
        };
        return;
      }
      transitionOrigin.current = {
        x: event.clientX,
        y: event.clientY,
        hasPointer: true,
      };
    };
    // pointerup важен для свайпа: если палец отпущен вне кнопки, берём
    // точку отпускания, чтобы переход стартовал из-под пальца.
    window.addEventListener('pointerdown', rememberOrigin, { passive: true, capture: true });
    window.addEventListener('pointerup', rememberOrigin, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', rememberOrigin, { capture: true });
      window.removeEventListener('pointerup', rememberOrigin, { capture: true });
    };
  }, []);

  /**
   * Переход как в UniStore: новый экран — fade 220 мс и scale 0.82→1 за
   * 340 мс, старый — fade 140 мс и scale 1→0.97 за 220 мс. Назад —
   * fade 200/150 мс и scale 0.86→1 / 1→0.92 за 320/240 мс.
   * Если View Transitions недоступны или включено уменьшение движения,
   * экран меняется сразу.
   */
  const runTransition = (update: () => void, direction: 'forward' | 'back' = 'forward') => {
    const origin = transitionOrigin.current.hasPointer
      ? { x: transitionOrigin.current.x, y: transitionOrigin.current.y }
      : undefined;
    // Одноразовая точка: иначе старый pointer-координаты "залипают" на клавиатурных/программных переходах.
    transitionOrigin.current.hasPointer = false;
    runViewTransition(update, { origin, direction });
  };

  const today = todayISO();
  const hasAttendanceToday = Boolean(
    activeGroup &&
      data.attendance.some(
        (record) => record.groupId === activeGroup.id && record.date === today,
      ),
  );
  const { due, dismiss } = useReminders(
    data.settings.reminders,
    hasAttendanceToday,
    activeGroup?.name ?? 'Моя группа',
  );
  const ota = useOtaState();
  const [dismissedOtaVersion, setDismissedOtaVersion] = useState<string | null>(null);
  const lastAutoCheckUrl = useRef<string | null>(null);
  const lastAutoCheckEnabled = useRef<boolean | null>(null);
  const lastOtaCheckAt = useRef(0);

  useEffect(() => {
    const enabled = data.settings.autoUpdateCheck !== false;
    const url = data.settings.updateUrl ?? '';
    const shouldCheckNow =
      lastAutoCheckEnabled.current !== enabled || lastAutoCheckUrl.current !== url;
    lastAutoCheckEnabled.current = enabled;
    lastAutoCheckUrl.current = url;

    if (!isAndroidApp() || !url || !enabled) return;

    const checkIfIdle = (force: boolean) => {
      // Не перебиваем уже найденное, скачанное или устанавливаемое обновление.
      if (PENDING_OTA_STATES.has(getOtaState().state)) return;
      const now = Date.now();
      if (!force && now - lastOtaCheckAt.current < AUTO_OTA_RECHECK_MS) return;
      lastOtaCheckAt.current = now;
      checkForUpdate(url);
    };

    // При каждом запуске проверяем сразу, без шестичасовой паузы.
    if (shouldCheckNow) checkIfIdle(true);

    const onVisible = () => {
      if (document.visibilityState === 'visible') checkIfIdle(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [data.settings.updateUrl, data.settings.autoUpdateCheck]);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [route]);

  const navigate = (next: Route) => {
    runTransition(() => {
      if (next.name !== route.name) pushHistory();
      setStack((current) => [...current, route]);
      setRoute(next);
    });
  };

  const resetTo = (next: Route) => {
    if (next.name === route.name && stack.length === 0) return;
    runTransition(() => {
      if (next.name !== route.name) pushHistory();
      setStack([]);
      setRoute(next);
    });
  };

  const back = () => {
    if (stack.length === 0) {
      runTransition(() => setRoute({ name: 'home' }), 'back');
      return;
    }
    const previous = stack[stack.length - 1];
    runTransition(() => {
      setRoute(previous);
      setStack(stack.slice(0, -1));
    }, 'back');
  };

  useEffect(() => {
    window.__androidBack = () => {
      if (runTopBackHandler()) return true;
      if (route.name === 'home' && stack.length === 0) return false;
      back();
      return true;
    };
    return () => {
      delete window.__androidBack;
    };
  }, [route, stack]);

  const replace = (next: Route) => {
    runTransition(() => {
      window.history.replaceState({ attendanceApp: true }, '');
      setRoute(next);
    });
  };

  const activeTab = tabs.find((tab) => tab.match.includes(route.name));

  let screen: ReactNode = null;

  if (route.name === 'home') {
    screen = (
      <HomeScreen
        onMark={() => navigate({ name: 'mark-setup' })}
        onReports={() => resetTo({ name: 'reports' })}
        onStudents={() => resetTo({ name: 'students' })}
        onSettings={() => resetTo({ name: 'settings' })}
        onGroups={() => navigate({ name: 'groups' })}
        onOpenPair={(date, pairNumber) => {
          if (!activeGroup) return;
          navigate({ name: 'pair', groupId: activeGroup.id, date, pairNumber });
        }}
      />
    );
  } else if (route.name === 'mark-setup') {
    screen = (
      <MarkSetupScreen
        initialDate={route.date}
        initialPair={route.pair}
        onBack={back}
        onStart={(date, pairNumber, mode) => {
          if (!activeGroup) return;
          if (mode === 'list') {
            navigate({
              name: 'mark-list',
              groupId: activeGroup.id,
              date,
              pairNumber,
            });
            return;
          }
          navigate({
            name: 'mark',
            groupId: activeGroup.id,
            date,
            pairNumber,
          });
        }}
        onSummary={(date, pairNumber) => {
          if (!activeGroup) return;
          navigate({
            name: 'mark-summary',
            groupId: activeGroup.id,
            date,
            pairNumber,
          });
        }}
        onStudents={() => resetTo({ name: 'students' })}
        onGroups={() => navigate({ name: 'groups' })}
      />
    );
  } else if (route.name === 'mark') {
    screen = (
      <MarkScreen
        groupId={route.groupId}
        date={route.date}
        pairNumber={route.pairNumber}
        onExit={back}
        onSummary={() =>
          replace({
            name: 'mark-summary',
            groupId: route.groupId,
            date: route.date,
            pairNumber: route.pairNumber,
          })
        }
      />
    );
  } else if (route.name === 'mark-list') {
    screen = (
      <MarkListScreen
        groupId={route.groupId}
        date={route.date}
        pairNumber={route.pairNumber}
        onExit={back}
        onSummary={() =>
          replace({
            name: 'mark-summary',
            groupId: route.groupId,
            date: route.date,
            pairNumber: route.pairNumber,
          })
        }
      />
    );
  } else if (route.name === 'mark-summary') {
    screen = (
      <MarkSummaryScreen
        groupId={route.groupId}
        date={route.date}
        pairNumber={route.pairNumber}
        onBack={back}
        onHome={() => resetTo({ name: 'home' })}
        onAnotherPair={() =>
          resetTo({
            name: 'mark-setup',
            date: route.date,
            pair: nextPairNumber(route.pairNumber),
          })
        }
      />
    );
  } else if (route.name === 'calendar') {
    screen = (
      <CalendarScreen
        onDay={(date) => {
          if (!activeGroup) return;
          navigate({ name: 'day', groupId: activeGroup.id, date });
        }}
        onGroups={() => navigate({ name: 'groups' })}
      />
    );
  } else if (route.name === 'day') {
    screen = (
      <DayScreen
        groupId={route.groupId}
        date={route.date}
        onBack={back}
        onOpenPair={(date, pairNumber) =>
          navigate({ name: 'pair', groupId: route.groupId, date, pairNumber })
        }
        onMark={(date) => navigate({ name: 'mark-setup', date })}
      />
    );
  } else if (route.name === 'pair') {
    screen = (
      <PairScreen
        groupId={route.groupId}
        date={route.date}
        pairNumber={route.pairNumber}
        onBack={back}
        onMark={() =>
          navigate({
            name: 'mark',
            groupId: route.groupId,
            date: route.date,
            pairNumber: route.pairNumber,
          })
        }
      />
    );
  } else if (route.name === 'reports') {
    screen = (
      <ReportsScreen
        onMark={() => navigate({ name: 'mark-setup' })}
        onGroups={() => navigate({ name: 'groups' })}
      />
    );
  } else if (route.name === 'students') {
    screen = <StudentsScreen onGroups={() => navigate({ name: 'groups' })} />;
  } else if (route.name === 'groups') {
    screen = (
      <GroupsScreen
        onBack={back}
        onSelected={() => resetTo({ name: 'home' })}
        onStudents={() => resetTo({ name: 'students' })}
      />
    );
  } else if (route.name === 'settings') {
    screen = <SettingsScreen />;
  }

  return (
    <>
      <div className={`app-shell${route.name === 'reports' ? ' app-shell-wide' : ''}`}>
        {!isMarkRoute(route) && dismissedOtaVersion !== (ota.versionName ?? '') && (
          <UpdateBanner state={ota} onDismiss={() => setDismissedOtaVersion(ota.versionName ?? '')} />
        )}

        {due && !isMarkRoute(route) && (
          <div className="reminder-banner no-print" role="status">
            <span className="reminder-icon">
              <Icon name="bell" size={20} />
            </span>
            <div className="reminder-text">
              <strong>Пора отметить посещаемость</strong>
              <span>
                Напоминание на {due.time}
                {activeGroup ? ` · ${activeGroup.name}` : ''}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => navigate({ name: 'mark-setup' })}
            >
              Отметить
            </button>
            <button
              type="button"
              className="icon-button small"
              onClick={dismiss}
              aria-label="Скрыть напоминание"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        {screen}

        {!isMarkRoute(route) && (
          <BottomNav activeName={activeTab?.route.name} onSelect={resetTo} />
        )}
      </div>

      <div className="toast-stack no-print" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.kind}`}>
            <Icon
              name={toast.kind === 'error' ? 'alert' : toast.kind === 'info' ? 'info' : 'check'}
              size={18}
            />
            <span>{toast.message}</span>
            <button
              type="button"
              className="toast-close"
              onClick={() => dismissToast(toast.id)}
              aria-label="Закрыть"
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

export default function App() {
  useEffect(() => installPressEffect(), []);

  return <AppContent />;
}
