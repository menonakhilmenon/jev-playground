// CSS easing parsing + a cubic-bezier solver (same approach as WebKit's UnitBezier:
// Newton-Raphson on x(t), falling back to bisection). Pure, browser-safe.

export type EasingFn = (x: number) => number;

export const EASING_KEYWORDS: Record<string, [number, number, number, number] | null> = {
  linear: null,
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};

/** Returns y for progress x in [0,1] along cubic-bezier(x1,y1,x2,y2). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFn {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const sampleDX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;

  const solveT = (x: number): number => {
    const eps = 1e-7;
    // Newton-Raphson
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sampleX(t) - x;
      if (Math.abs(err) < eps) return t;
      const d = sampleDX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    // Bisection fallback (x(t) is monotonic because x1,x2 in [0,1])
    let lo = 0;
    let hi = 1;
    t = x;
    if (t < lo) return lo;
    if (t > hi) return hi;
    for (let i = 0; i < 60 && lo < hi; i++) {
      const v = sampleX(t);
      if (Math.abs(v - x) < eps) return t;
      if (x > v) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };

  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    if (x1 === y1 && x2 === y2) return x; // linear
    return sampleY(solveT(x));
  };
}

const BEZIER_RE = /^cubic-bezier\(\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*,\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*,\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*,\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*\)$/i;

/** Parses a CSS easing string. Returns null if unsupported/invalid. */
export function parseEasing(easing: string | undefined): EasingFn | null {
  const s = (easing ?? 'linear').trim().toLowerCase();
  if (s in EASING_KEYWORDS) {
    const p = EASING_KEYWORDS[s];
    return p ? cubicBezier(...p) : (x: number) => Math.min(1, Math.max(0, x));
  }
  const m = BEZIER_RE.exec(s);
  if (!m) return null;
  const [x1, y1, x2, y2] = m.slice(1, 5).map(Number);
  if ([x1, y1, x2, y2].some((v) => !Number.isFinite(v))) return null;
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return null; // CSS requires x in [0,1]
  return cubicBezier(x1, y1, x2, y2);
}

/** True if the string is a CSS easing this engine (and WAAPI) supports. */
export function isValidEasing(easing: string): boolean {
  return parseEasing(easing) !== null;
}

/** Like parseEasing but falls back to linear for invalid input. */
export function easingFn(easing: string | undefined): EasingFn {
  return parseEasing(easing) ?? ((x: number) => Math.min(1, Math.max(0, x)));
}
