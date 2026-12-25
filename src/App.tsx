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
  const dragRef = useRef<NavDragState | null>(null);
  const longPressRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const syncedRef = useRef(false);
  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.route.name === activeName),
  );
  const [settleId, setSettleId] = useState(0);
  const [cursor, setCursor] = useState<NavCursorState>({
    x: 0,
    y: 0,
    width: 64,
    height: 54,
    snapping: false,
    pressed: false,
    dragging: false,
    stretching: 0,
    litIndex: activeIndex,
  });

  const clearLongPress = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const suppressNextClick = () => {
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 400);
  };

  const cursorForIndex = (index: number): NavPoint | null => {
    const nav = navRef.current;
    if (!nav) return null;
    const items = nav.querySelectorAll<HTMLButtonElement>('.bottom-nav-item');
    const item = items[index];
    if (!item) return null;
    const navRect = nav.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    return {
      index,
      x: rect.left + rect.width / 2 - navRect.left,
      y: rect.top + rect.height / 2 - navRect.top,
      width: rect.width,
      height: rect.height,
      overshoot: 0,
    };
  };

  /**
   * Точка под пальцем: линза едет за указателем непрерывно между центрами
   * вкладок (как _positionAt в NavigationDock), а за краями дока упирается.
   */
  const pointAt = (clientX: number): NavPoint | null => {
    const nav = navRef.current;
    if (!nav) return null;
    const items = Array.from(
      nav.querySelectorAll<HTMLButtonElement>('.bottom-nav-item'),
    );
    if (items.length === 0) return null;
    const navRect = nav.getBoundingClientRect();
    const rects = items.map((item) => item.getBoundingClientRect());
    const centers = rects.map((rect) => rect.left + rect.width / 2 - navRect.left);
    const rawX = clientX - navRect.left;
    const first = centers[0];
    const last = centers[centers.length - 1];
    const x = Math.min(last, Math.max(first, rawX));
    const overshoot = rawX < first ? rawX - first : rawX > last ? rawX - last : 0;
    let index = 0;
    let best = Number.POSITIVE_INFINITY;
    centers.forEach((center, itemIndex) => {
      const distance = Math.abs(center - rawX);
      if (distance < best) {
        best = distance;
        index = itemIndex;
      }
    });
    const rect = rects[index];
    return {
      index,
      x,
      y: rect.top + rect.height / 2 - navRect.top,
      width: rect.width,
      height: rect.height,
      overshoot,
    };
  };

  // Линза всегда стоит на активной вкладке; при смене раздела она
  // перетекает туда с пружиной, при изменении размеров — встаёт на место.
  useLayoutEffect(() => {
    const sync = (animate: boolean) => {
      const point = cursorForIndex(activeIndex);
      if (!point) return;
      setCursor((current) => ({
        ...current,
        x: point.x,
        y: point.y,
        width: point.width,
        height: point.height,
        snapping: animate,
        pressed: false,
        dragging: false,
        stretching: 0,
        litIndex: activeIndex,
      }));
    };
    sync(syncedRef.current);
    syncedRef.current = true;
    const nav = navRef.current;
    if (!nav) return;
    const observer = new ResizeObserver(() => sync(false));
    observer.observe(nav);
    let alive = true;
    document.fonts?.ready.then(() => {
      if (alive) sync(false);
    });
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [activeIndex]);

  const startDragging = (drag: NavDragState, clientX: number) => {
    if (drag.active) return;
    drag.active = true;
    clearLongPress();
    const point = pointAt(clientX);
    if (point) {
      drag.lastIndex = point.index;
      drag.lastX = clientX;
      drag.lastTime = performance.now();
      setCursor((current) => ({
        ...current,
        x: point.x,
        y: point.y,
        width: point.width,
        height: point.height,
        snapping: false,
        pressed: true,
        dragging: true,
        stretching: 0,
        litIndex: point.index,
      }));
    }
    hapticTick();
  };

  const handlePointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    clearLongPress();
    suppressClickRef.current = false;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Захват указателя не обязателен для работы нажатия.
    }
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
    };
    // Нажатие приподнимает линзу и подтягивает её к нажатой вкладке.
    const point = cursorForIndex(index);
    if (point) {
      setCursor((current) => ({
        ...current,
        x: point.x,
        y: point.y,
        width: point.width,
        height: point.height,
        snapping: true,
        pressed: true,
        dragging: false,
        stretching: 0,
        litIndex: index,
      }));
    }
    longPressRef.current = window.setTimeout(() => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      startDragging(drag, drag.startX);
    }, 180);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (!drag.active) {
      if (Math.hypot(dx, dy) > 9) clearLongPress();
      // Горизонтальный свайп по меню включает «листание» сразу, без удержания.
      if (Math.abs(dx) > 7 && Math.abs(dx) > Math.abs(dy)) {
        drag.moved = true;
        startDragging(drag, event.clientX);
      } else {
        return;
      }
    }

    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
    const point = pointAt(event.clientX);
    if (!point) return;
    const now = performance.now();
    const dt = Math.max(8, now - drag.lastTime);
    const velocity = (event.clientX - drag.lastX) / dt;
    drag.lastX = event.clientX;
    drag.lastTime = now;
    if (point.index !== drag.lastIndex) {
      drag.lastIndex = point.index;
      hapticTick();
    }
    const stretching = Math.min(
      0.085,
      Math.abs(velocity) * 0.022 + Math.abs(point.overshoot) * 0.0018,
    );
    setCursor((current) => ({
      ...current,
      x: point.x,
      y: point.y,
      width: point.width,
      height: point.height,
      snapping: false,
      pressed: true,
      dragging: true,
      stretching,
      litIndex: point.index,
    }));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    clearLongPress();
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;

    if (!drag.active) {
      // Короткое нажатие: вкладка выбирается в момент отпускания, как в доке FLClash.
      suppressNextClick();
      const point = cursorForIndex(drag.startIndex);
      setSettleId((id) => id + 1);
      if (point) {
        setCursor((current) => ({
          ...current,
          x: point.x,
          y: point.y,
          width: point.width,
          height: point.height,
          snapping: true,
          pressed: false,
          dragging: false,
          stretching: 0,
          litIndex: drag.startIndex,
        }));
      }
      const tab = tabs[drag.startIndex];
      if (tab) onSelect(tab.route);
      if (drag.startIndex !== activeIndex) hapticTick();
      return;
    }

    event.preventDefault();
    suppressNextClick();
    const dx = event.clientX - drag.startX;
    const releasePoint = pointAt(event.clientX);
    let targetIndex = releasePoint ? releasePoint.index : drag.startIndex;
    // Короткий «флик» в пределах одной вкладки листает на соседнюю.
    if (
      drag.moved &&
      drag.startIndex >= 0 &&
      targetIndex === drag.startIndex &&
      Math.abs(dx) >= 14
    ) {
      targetIndex = Math.min(
        tabs.length - 1,
        Math.max(0, drag.startIndex + (dx < 0 ? 1 : -1)),
      );
    }

    const point = cursorForIndex(targetIndex);
    setSettleId((id) => id + 1);
    if (point) {
      setCursor((current) => ({
        ...current,
        x: point.x,
        y: point.y,
        width: point.width,
        height: point.height,
        snapping: true,
        pressed: false,
        dragging: false,
        stretching: 0,
        litIndex: targetIndex,
      }));
    }
    if (targetIndex !== drag.startIndex) hapticTick();
    const tab = tabs[targetIndex];
    if (tab) onSelect(tab.route);
  };

  const handlePointerCancel = () => {
    clearLongPress();
    dragRef.current = null;
    const point = cursorForIndex(activeIndex);
    setCursor((current) => ({
      ...current,
      ...(point ?? {}),
      snapping: true,
      pressed: false,
      dragging: false,
      stretching: 0,
      litIndex: activeIndex,
    }));
  };

  const moveLensTo = (index: number, animate = true) => {
    const point = cursorForIndex(index);
    setSettleId((id) => id + 1);
    if (!point) return;
    setCursor((current) => ({
      ...current,
      x: point.x,
      y: point.y,
      width: point.width,
      height: point.height,
      snapping: animate,
      pressed: false,
      dragging: false,
      stretching: 0,
      litIndex: index,
    }));
  };

  const cursorStyle = {
    '--cursor-x': `${cursor.x}px`,
    '--cursor-y': `${cursor.y}px`,
    '--cursor-w': `${cursor.width}px`,
    '--cursor-h': `${cursor.height}px`,
    '--lens-sx': `${1 + cursor.stretching}`,
    '--lens-sy': `${1 - cursor.stretching * 0.55}`,
  } as CSSProperties;

  return (
    <nav
      ref={navRef}
      className={`bottom-nav no-print${cursor.dragging ? ' is-dragging' : ''}${
        cursor.pressed ? ' is-pressing' : ''
      }`}
      aria-label="Основная навигация"
      onContextMenu={(event) => event.preventDefault()}
    >
      {tabs.map((tab, index) => {
        const active = activeName === tab.route.name;
        const lit = cursor.litIndex === index;
        return (
          <button
            key={tab.label}
            type="button"
            className={`bottom-nav-item${active ? ' is-active' : ''}${
              lit ? ' is-lit' : ''
            }`}
            onClick={(event) => {
              if (suppressClickRef.current) {
                event.preventDefault();
                event.stopPropagation();
                return;
              }
              // Клавиатура, программы и вспомогательные технологии.
              moveLensTo(index);
              onSelect(tab.route);
            }}
            onPointerDown={(event) => handlePointerDown(event, index)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            aria-current={active ? 'page' : undefined}
          >
            <Icon name={tab.icon} size={24} />
            <span>{tab.label}</span>
          </button>
        );
      })}
      <div
        className={`nav-cursor is-visible${cursor.snapping ? ' is-snapping' : ''}${
          cursor.pressed ? ' is-pressed' : ''
        }${cursor.dragging ? ' is-dragging' : ''}${
          settleId > 0 ? ' is-settling' : ''
        }`}
        style={cursorStyle}
        aria-hidden="true"
      >
        <span key={settleId} className="nav-cursor-lens">
          <span className="nav-cursor-glow" />
          <span className="nav-cursor-shine" />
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
  return <AppContent />;
}
