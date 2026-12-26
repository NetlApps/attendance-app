/**
 * Пружинный движок в стиле Flutter (SpringSimulation / SpringDescription).
 * Один общий rAF-цикл на все пружины (для плавной синхронизации).
 */

export type SpringDesc = {
  mass: number;
  stiffness: number;
  damping: number;
};

export function springDurationBounce(durationMs: number, bounce = 0): SpringDesc {
  const durationSec = Math.max(Number.isFinite(durationMs) ? durationMs : 1, 1) / 1000;
  const b = Math.min(0.999, Math.max(-0.999, Number.isFinite(bounce) ? bounce : 0));
  const mass = 1;
  const stiffness = (4 * Math.PI * Math.PI * mass) / (durationSec * durationSec);
  // Близко к Flutter SpringDescription.withDurationAndBounce.
  const dampingRatio = b > 0 ? 1 - b : 1 / (b + 1);
  const damping = dampingRatio * 2 * Math.sqrt(mass * stiffness);
  return { mass, stiffness, damping };
}

export function springDampingRatio(
  mass: number,
  stiffness: number,
  dampingRatio: number,
): SpringDesc {
  const safeMass = Math.max(0.001, Number.isFinite(mass) ? mass : 1);
  const safeStiffness = Math.max(0, Number.isFinite(stiffness) ? stiffness : 100);
  const safeRatio = Math.max(0, Number.isFinite(dampingRatio) ? dampingRatio : 1);
  return {
    mass: safeMass,
    stiffness: safeStiffness,
    damping: safeRatio * 2 * Math.sqrt(safeMass * safeStiffness),
  };
}

type SpringSolution = { x: (t: number) => number; dx: (t: number) => number };

function makeSolution(desc: SpringDesc, dist: number, vel: number, end: number): SpringSolution {
  const cmk = desc.damping * desc.damping - 4 * desc.mass * desc.stiffness;
  const m = desc.mass;
  const k = desc.stiffness;
  const c = desc.damping;

  if (Math.abs(cmk) < 1e-6) {
    // Критическое демпфирование.
    const r = -c / (2 * m);
    const c1 = dist;
    const c2 = vel - r * dist;
    return {
      x: (t) => end + (c1 + c2 * t) * Math.exp(r * t),
      dx: (t) => {
        const e = Math.exp(r * t);
        return (c2 + r * (c1 + c2 * t)) * e;
      },
    };
  }

  if (cmk < 0) {
    // Underdamped (самый частый случай для UI-пружин).
    const w = Math.sqrt(m * k - (c * c) / 4) / m;
    const r = -c / (2 * m);
    const c1 = dist;
    const c2 = (vel - r * dist) / w;
    return {
      x: (t) => end + Math.exp(r * t) * (c1 * Math.cos(w * t) + c2 * Math.sin(w * t)),
      dx: (t) => {
        const e = Math.exp(r * t);
        const cos = Math.cos(w * t);
        const sin = Math.sin(w * t);
        return e * ((c2 * w + c1 * r) * cos + (c2 * r - c1 * w) * sin);
      },
    };
  }

  // Overdamped.
  const sq = Math.sqrt(cmk);
  const r1 = (-c + sq) / (2 * m);
  const r2 = (-c - sq) / (2 * m);
  const c2 = (vel - r1 * dist) / (r2 - r1);
  const c1 = dist - c2;
  return {
    x: (t) => end + c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t),
    dx: (t) => c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t),
  };
}

type SpringListener = (value: number) => void;

const activeSprings = new Set<Spring1D>();
let raf = 0;

function tickAll(now: number) {
  raf = 0;
  for (const s of Array.from(activeSprings)) s._tick(now);
  if (activeSprings.size > 0) schedule();
}

function schedule() {
  if (raf) return;
  raf = requestAnimationFrame(tickAll);
}

export class Spring1D {
  private _value: number;
  private _target: number;
  private _velocity = 0;
  private _desc: SpringDesc | null = null;
  private _solution: SpringSolution | null = null;
  private _startTime = 0;
  private _lastNow = 0;
  private readonly _onUpdate?: SpringListener;
  private readonly _restDist: number;

  constructor(initial = 0, onUpdate?: (value: number) => void, restDist = 1e-3) {
    this._value = initial;
    this._target = initial;
    this._onUpdate = onUpdate;
    this._restDist = Number.isFinite(restDist) && restDist > 0 ? restDist : 1e-3;
  }

  get value() {
    return this._value;
  }
  get velocity() {
    return this._velocity;
  }
  get target() {
    return this._target;
  }
  get running() {
    return activeSprings.has(this);
  }

  // Мгновенный рывок (используем для "желе"/follow-эффекта).
  addVelocity(dv: number) {
    if (!Number.isFinite(dv)) return;
    this._velocity += dv;
    if (this._desc) this.springTo(this._target, this._desc, this._velocity);
  }

  springTo(target: number, desc: SpringDesc, velocity?: number) {
    if (!Number.isFinite(target)) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let from = this._value;
    let vel = velocity ?? this._velocity;
    if (this._solution && this._lastNow && activeSprings.has(this)) {
      const t = Math.max(0, (this._lastNow - this._startTime) / 1000);
      from = this._solution.x(t);
      vel = velocity ?? this._solution.dx(t);
      this._value = from;
      this._velocity = vel;
      this._lastNow = now;
      this._startTime = now;
    } else {
      // Перенацеливание на лету: продолжаем от последнего кадра (без потери кадра).
      // Если пружина долго стояла, не используем устаревший _lastNow.
      if (!this._lastNow || !activeSprings.has(this)) {
        this._startTime = -999;
      } else {
        this._startTime = this._lastNow;
      }
    }
    this._target = target;
    this._desc = desc;
    this._solution = makeSolution(desc, from - target, vel, target);
    activeSprings.add(this);
    schedule();
  }

  jumpTo(value: number) {
    this._value = value;
    this._target = value;
    this._velocity = 0;
    this._solution = null;
    this._startTime = 0;
    this._lastNow = 0;
    activeSprings.delete(this);
    this._onUpdate?.(value);
  }

  dispose() {
    activeSprings.delete(this);
    this._solution = null;
    this._lastNow = 0;
  }

  /** @internal */
  _tick(now: number) {
    if (this._startTime < 0) this._startTime = now;
    if (!this._solution || !this._desc) {
      activeSprings.delete(this);
      return;
    }
    const tRaw = Math.max(0, (now - this._startTime) / 1000);
    this._lastNow = now;
    // После долгой паузы (фон/заморозка вкладки) не доскакиваем рывком — завершаем в цель.
    if (tRaw > 1) {
      this._value = this._target;
      this._velocity = 0;
      this._solution = null;
      activeSprings.delete(this);
      this._onUpdate?.(this._target);
      return;
    }
    const t = tRaw;
    const x = this._solution.x(t);
    const dx = this._solution.dx(t);
    this._value = x;
    this._velocity = dx;
    this._onUpdate?.(x);
    if (!Number.isFinite(x) || !Number.isFinite(dx) || (Math.abs(x - this._target) < this._restDist && Math.abs(dx) < this._restDist)) {
      this._value = this._target;
      this._velocity = 0;
      this._solution = null;
      activeSprings.delete(this);
      this._onUpdate?.(this._target);
    }
  }

  // Ускорение (для «желе»-эффекта по торможению, как в Prism).
  acceleration(): number {
    if (!this._desc) return 0;
    const k = this._desc.stiffness;
    const c = this._desc.damping;
    const m = this._desc.mass;
    return (-k * (this._value - this._target) - c * this._velocity) / m;
  }
}
