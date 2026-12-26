/**
 * Пружинный движок в стиле Flutter (SpringSimulation / SpringDescription).
 * Один общий rAF-цикл на все пружины (без лишних перерисовок).
 */

export type SpringDesc = {
  mass: number;
  stiffness: number;
  damping: number;
};

export function springDurationBounce(durationMs: number, bounce = 0): SpringDesc {
  const durationSec = Math.max(durationMs, 1) / 1000;
  const mass = 1;
  const stiffness = (4 * Math.PI * Math.PI * mass) / (durationSec * durationSec);
  const dampingRatio = bounce > 0 ? 1 - bounce : 1 / (bounce + 1);
  const damping = dampingRatio * 2 * Math.sqrt(mass * stiffness);
  return { mass, stiffness, damping };
}

export function springDampingRatio(
  mass: number,
  stiffness: number,
  ratio: number,
): SpringDesc {
  return { mass, stiffness, damping: ratio * 2 * Math.sqrt(mass * stiffness) };
}

type SpringSolution = { x: (t: number) => number; dx: (t: number) => number };

function makeSolution(desc: SpringDesc, distance: number, velocity: number, end: number): SpringSolution {
  const cmk = desc.damping * desc.damping - 4 * desc.mass * desc.stiffness;
  if (Math.abs(cmk) < 1e-6) {
    const r = -desc.damping / (2 * desc.mass);
    const c1 = distance;
    const c2 = velocity - r * distance;
    return {
      x: (t) => end + (c1 + c2 * t) * Math.exp(r * t),
      dx: (t) => {
        const p = Math.exp(r * t);
        return r * (c1 + c2 * t) * p + c2 * p;
      },
    };
  }
  if (cmk > 0) {
    const r1 = (-desc.damping - Math.sqrt(cmk)) / (2 * desc.mass);
    const r2 = (-desc.damping + Math.sqrt(cmk)) / (2 * desc.mass);
    const c2 = (velocity - r1 * distance) / (r2 - r1);
    const c1 = distance - c2;
    return {
      x: (t) => end + c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t),
      dx: (t) => c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t),
    };
  }
  const w = Math.sqrt(4 * desc.mass * desc.stiffness - desc.damping * desc.damping) / (2 * desc.mass);
  const r = -(desc.damping / (2 * desc.mass));
  const c1 = distance;
  const c2 = (velocity - r * distance) / w;
  return {
    x: (t) => end + Math.exp(r * t) * (c1 * Math.cos(w * t) + c2 * Math.sin(w * t)),
    dx: (t) => {
      const p = Math.exp(r * t);
      const cos = Math.cos(w * t);
      const sin = Math.sin(w * t);
      return p * (c2 * w * cos - c1 * w * sin) + r * p * (c2 * sin + c1 * cos);
    },
  };
}

const activeSprings = new Set<Spring1D>();
let rafId = 0;

function schedule() {
  if (rafId || activeSprings.size === 0) return;
  rafId = requestAnimationFrame(tickAll);
}

function tickAll(now: number) {
  rafId = 0;
  // Копия, т.к. колбэки могут добавлять/удалять пружины.
  for (const s of Array.from(activeSprings)) s._tick(now);
  if (activeSprings.size > 0) schedule();
}

export class Spring1D {
  private _value: number;
  private _target: number;
  private _velocity = 0;
  private _solution: SpringSolution | null = null;
  private _startTime = 0;
  private _lastNow = 0;
  private _desc: SpringDesc | null = null;
  private readonly _restDist: number;
  private readonly _onUpdate?: (v: number) => void;

  constructor(initial: number, onUpdate?: (v: number) => void, restDist = 1e-3) {
    this._value = initial;
    this._target = initial;
    this._onUpdate = onUpdate;
    this._restDist = restDist;
  }

  get value() { return this._value; }
  get target() { return this._solution ? this._target : this._value; }
  get velocity() { return this._velocity; }
  get running() { return this._solution !== null; }

  acceleration(): number {
    if (!this._solution || !this._desc) return 0;
    return (this._desc.stiffness * (this._target - this._value) - this._desc.damping * this._velocity) / this._desc.mass;
  }

  springTo(target: number, desc: SpringDesc, velocity?: number) {
    const vel = velocity ?? this._velocity;
    this._target = target;
    this._desc = desc;
    this._solution = makeSolution(desc, this._value - target, vel, target);
    // Перенацеливание на лету: продолжаем от последнего кадра (без потери кадра).
    // Если пружина долго стояла, не используем устаревший _lastNow.
    if (!this._lastNow || !activeSprings.has(this)) {
      this._startTime = -999;
    } else {
      this._startTime = this._lastNow;
    }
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
    if (!this._solution || !this._desc) {
      activeSprings.delete(this);
      return;
    }
    this._lastNow = now;
    if (this._startTime === -999) this._startTime = now;
    const t = Math.max(0, (now - this._startTime) / 1000);
    const x = this._solution.x(t);
    const dx = this._solution.dx(t);
    const restVel = this._restDist * Math.sqrt(this._desc.stiffness / this._desc.mass);
    if (Math.abs(x - this._target) < this._restDist && Math.abs(dx) < restVel) {
      this._value = this._target;
      this._velocity = 0;
      this._solution = null;
      activeSprings.delete(this);
      this._onUpdate?.(this._value);
      return;
    }
    this._value = x;
    this._velocity = dx;
    this._onUpdate?.(this._value);
  }
}
