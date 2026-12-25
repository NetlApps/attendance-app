/**
 * Пружинный движок в стиле Flutter (SpringSimulation / SpringDescription).
 * Используется для one-to-one анимаций FLClash/Prism.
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

type SpringSolution = {
  x: (t: number) => number;
  dx: (t: number) => number;
  isDone: (t: number) => boolean;
};

const TOLERANCE_DIST = 1e-3;
const TOLERANCE_VEL = 1e-3;

function nearZero(value: number, epsilon: number) {
  return Math.abs(value) < epsilon;
}


function makeSolution(desc: SpringDesc, distance: number, velocity: number, end: number): SpringSolution {
  const cmk = desc.damping * desc.damping - 4 * desc.mass * desc.stiffness;
  if (Math.abs(cmk) < 1e-6) {
    // Critically damped
    const r = -desc.damping / (2 * desc.mass);
    const c1 = distance;
    const c2 = velocity - r * distance;
    return {
      x: (t) => end + (c1 + c2 * t) * Math.exp(r * t),
      dx: (t) => {
        const power = Math.exp(r * t);
        return r * (c1 + c2 * t) * power + c2 * power;
      },
      isDone: (t) => {
        const x = (c1 + c2 * t) * Math.exp(r * t);
        const dx = (r * (c1 + c2 * t) * Math.exp(r * t) + c2 * Math.exp(r * t));
        return nearZero(x, TOLERANCE_DIST) && nearZero(dx, TOLERANCE_VEL);
      },
    };
  }
  if (cmk > 0) {
    // Overdamped
    const r1 = (-desc.damping - Math.sqrt(cmk)) / (2 * desc.mass);
    const r2 = (-desc.damping + Math.sqrt(cmk)) / (2 * desc.mass);
    const c2 = (velocity - r1 * distance) / (r2 - r1);
    const c1 = distance - c2;
    return {
      x: (t) => end + c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t),
      dx: (t) => c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t),
      isDone: (t) => {
        const x = c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t);
        const dx = c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t);
        return nearZero(x, TOLERANCE_DIST) && nearZero(dx, TOLERANCE_VEL);
      },
    };
  }
  // Underdamped
  const w = Math.sqrt(4 * desc.mass * desc.stiffness - desc.damping * desc.damping) / (2 * desc.mass);
  const r = -(desc.damping / (2 * desc.mass));
  const c1 = distance;
  const c2 = (velocity - r * distance) / w;
  return {
    x: (t) => end + Math.exp(r * t) * (c1 * Math.cos(w * t) + c2 * Math.sin(w * t)),
    dx: (t) => {
      const power = Math.exp(r * t);
      const cosine = Math.cos(w * t);
      const sine = Math.sin(w * t);
      return power * (c2 * w * cosine - c1 * w * sine) + r * power * (c2 * sine + c1 * cosine);
    },
    isDone: (t) => {
      const power = Math.exp(r * t);
      const cosine = Math.cos(w * t);
      const sine = Math.sin(w * t);
      const x = power * (c1 * cosine + c2 * sine);
      const dx = power * (c2 * w * cosine - c1 * w * sine) + r * power * (c2 * sine + c1 * cosine);
      return nearZero(x, TOLERANCE_DIST) && nearZero(dx, TOLERANCE_VEL);
    },
  };
}

export class Spring1D {
  private _value: number;
  private _target: number;
  private _velocity = 0;
  private _solution: SpringSolution | null = null;
  private _startTime = 0;
  private _lastNow = 0;
  private _running = false;
  private _raf = 0;
  private _desc: SpringDesc | null = null;
  private readonly _onUpdate: (v: number) => void;
  private readonly _restDist: number;

  constructor(initial: number, onUpdate: (v: number) => void, restDist = 1e-3) {
    this._value = initial;
    this._target = initial;
    this._onUpdate = onUpdate;
    this._restDist = restDist;
  }

  get value() { return this._value; }
  get target() { return this._solution ? this._target : this._value; }
  get velocity() { return this._velocity; }
  get running() { return this._running; }

  /** Ускорение в текущий момент (как в Prism). */
  acceleration(): number {
    if (!this._solution || !this._desc) return 0;
    return (this._desc.stiffness * (this._target - this._value) - this._desc.damping * this._velocity) / this._desc.mass;
  }

  springTo(target: number, desc: SpringDesc, velocity?: number) {
    const vel = velocity ?? this._velocity;
    this._target = target;
    this._desc = desc;
    this._solution = makeSolution(desc, this._value - target, vel, target);
    // пересчитываем isDone с restDist
    const sol = this._solution;
    const rest = this._restDist;
    const velTol = rest * Math.sqrt(desc.stiffness / desc.mass);
    this._solution = {
      x: sol.x,
      dx: sol.dx,
      isDone: (t) => {
        const x = sol.x(t) - target;
        const dx = sol.dx(t);
        return Math.abs(x) < rest && Math.abs(dx) < velTol;
      },
    };
    if (!this._running) {
      this._running = true;
      this._startTime = -999; // будет выставлен на первом тике
      this._raf = requestAnimationFrame(this._tick);
    } else {
      // Перенацеливание на лету: новый симулятор стартует с текущих value/velocity,
      // а отсчёт продолжаем от последнего кадра (без "потерянного" кадра).
      this._startTime = this._lastNow || performance.now();
    }
  }

  jumpTo(value: number) {
    this._stop();
    this._value = value;
    this._target = value;
    this._velocity = 0;
    this._solution = null;
    this._onUpdate(value);
  }

  dispose() { this._stop(); }

  private _stop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._running = false;
  }

  private readonly _tick = (now: number) => {
    if (!this._running || !this._solution) return;
    this._lastNow = now;
    if (this._startTime === -999) this._startTime = now;
    const t = Math.max(0, (now - this._startTime) / 1000);
    if (this._solution.isDone(t)) {
      this._value = this._target;
      this._velocity = 0;
      this._solution = null;
      this._running = false;
      this._raf = 0;
      this._onUpdate(this._value);
      return;
    }
    this._value = this._solution.x(t);
    this._velocity = this._solution.dx(t);
    this._onUpdate(this._value);
    this._raf = requestAnimationFrame(this._tick);
  };
}
