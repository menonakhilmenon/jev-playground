// Beat-locked groove measures (docs/groove.md), shared by the AIST++ extraction (scripts/aist-groove.ts) and the
// measurement of our dance clips (scripts/groove-metrics.ts): pelvis bounce, lateral weight shift, knee flexion and the
// free ankle's rise, binned by the phase within the count. Points in metres, Y up. Pure.
export const BINS = 24; // per count
export type V3 = [number, number, number];
export const quantile = (xs: number[], q: number) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const p = (s.length - 1) * q, i = Math.floor(p), f = p - i;
  return i + 1 < s.length ? s[i] * (1 - f) + s[i + 1] * f : s[i];
};
export const pct = (xs: number[]) => ({ n: xs.filter(Number.isFinite).length, p10: quantile(xs, 0.1), p25: quantile(xs, 0.25), median: quantile(xs, 0.5), p75: quantile(xs, 0.75), p90: quantile(xs, 0.9) });
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
export const round = (o: unknown): unknown => typeof o === 'number' ? r4(o) : Array.isArray(o) ? o.map(round) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)])) : o;

/** Centred moving average (window w frames, clamped at the ends). */
export function movAvg(x: number[], w: number): number[] {
  const h = Math.floor(w / 2), n = x.length, c = [0];
  for (const v of x) c.push(c[c.length - 1] + v);
  return x.map((_, i) => { const a = Math.max(0, i - h), b = Math.min(n, i - h + w); return (c[b] - c[a]) / (b - a); });
}
/** Phase-binned mean of x by phase ph (in [0, P) counts), BINS per count. */
export function binMean(x: number[], ph: number[], P: number): number[] {
  const nb = BINS * P, s = new Array(nb).fill(0), k = new Array(nb).fill(0);
  x.forEach((v, i) => { let m = ph[i] % P; if (m < 0) m += P; const b = Math.min(nb - 1, Math.floor(m * BINS)); s[b] += v; k[b]++; });
  return s.map((v, b) => (k[b] ? v / k[b] : NaN));
}
/** Phase (counts, in [0, 1)) of a curve's minimum, parabolic interpolation over the bins (periodic). */
export function minPhase(c: number[]): number {
  const n = c.length;
  let j = 0;
  c.forEach((v, i) => { if (v < c[j]) j = i; });
  const a = c[(j - 1 + n) % n], b = c[j], d = c[(j + 1) % n];
  const den = a - 2 * b + d;
  const off = den > 1e-12 ? 0.5 * (a - d) / den : 0;
  return ((((j + 0.5 + off) / BINS) % 1) + 1) % 1;
}
/** Fourier component at `cyc` cycles per curve: amplitude and phase of its peak (fraction of the curve). */
export function harmonic(c: number[], cyc = 1) {
  let re = 0, im = 0;
  c.forEach((v, i) => { const a = (2 * Math.PI * cyc * (i + 0.5)) / c.length; re += v * Math.cos(a); im += v * Math.sin(a); });
  return { amp: (2 * Math.hypot(re, im)) / c.length, peak: (((Math.atan2(im, re) / (2 * Math.PI)) % 1) + 1) % 1 };
}
const angDeg = (a: V3, b: V3, c: V3) => {
  const u = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const d = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v));
  return (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
};

/** One frame of the points the groove needs (m, Y up). */
export interface GrooveFrame { lhip: V3; rhip: V3; lk: V3; rk: V3; la: V3; ra: V3 }
export interface GrooveMeasure {
  /** Beat-phase-binned means: pelvis height (detrended, m), lateral shift (2 counts, m), knee flexion (deg), free-ankle rise (m). */
  vCurve: number[]; latCurve: number[]; kneeCurve: number[]; ankleCurve: number[];
  /** Range of vCurve (m), median per-count range (m), phase of the bottom (counts after the beat). */
  depth: number; depthRaw: number; bottom: number; vPeak: number; v1amp: number; lockRatio: number;
  shift: number; shiftRaw: number; knee: number; kneeRange: number; kneeLevel: number; ankleRise: number; legLen: number;
}

/**
 * Measure the groove of a track: `frames` at `fps`, `phase(i)` = counts from a beat at frame i (continuous), `cpf` =
 * counts per frame (tempo). Returns null when the track is shorter than 4 counts or has non-finite points.
 */
export function measureGroove(frames: GrooveFrame[], fps: number, phase: (i: number) => number, cpf: number): GrooveMeasure | null {
  if (frames.length * cpf < 4) return null;
  const pelY: number[] = [], lat: number[] = [], knee: number[] = [], ph: number[] = [], legs: number[] = [];
  const la: number[] = [], ra: number[] = [];
  for (let f = 0; f < frames.length; f++) {
    const { lhip: lh, rhip: rh, lk, rk, la: lA, ra: rA } = frames[f];
    if (![lh, rh, lk, rk, lA, rA].every((p) => p.every(Number.isFinite))) return null;
    const pel: V3 = [(lh[0] + rh[0]) / 2, (lh[1] + rh[1]) / 2, (lh[2] + rh[2]) / 2];
    // lateral axis: the dancer's left (right hip -> left hip), horizontal
    let ax = lh[0] - rh[0], az = lh[2] - rh[2];
    const L = Math.hypot(ax, az) || 1; ax /= L; az /= L;
    const mx = (lA[0] + rA[0]) / 2, mz = (lA[2] + rA[2]) / 2;
    pelY.push(pel[1]);
    lat.push((pel[0] - mx) * ax + (pel[2] - mz) * az);
    knee.push((180 - angDeg(lh, lk, lA) + 180 - angDeg(rh, rk, rA)) / 2);
    la.push(lA[1]); ra.push(rA[1]);
    ph.push(phase(f));
    legs.push((Math.hypot(lh[0] - lk[0], lh[1] - lk[1], lh[2] - lk[2]) + Math.hypot(lk[0] - lA[0], lk[1] - lA[1], lk[2] - lA[2]) + Math.hypot(rh[0] - rk[0], rh[1] - rk[1], rh[2] - rk[2]) + Math.hypot(rk[0] - rA[0], rk[1] - rA[1], rk[2] - rA[2])) / 2);
  }
  const cntF = 1 / cpf;
  const w2 = Math.round(2 * cntF), w4 = Math.round(4 * cntF);
  const vMA = movAvg(pelY, w2), vDet = pelY.map((v, i) => v - vMA[i]);
  const latMA = movAvg(lat, w4), latDet = lat.map((v, i) => v - latMA[i]);
  const kMA = movAvg(knee, w2), kDet = knee.map((v, i) => v - kMA[i]);
  const floorL = quantile(la, 0.05), floorR = quantile(ra, 0.05);
  const free = la.map((v, i) => Math.max(v - floorL, ra[i] - floorR));
  // per-count raw ranges (every full count in the window)
  const perCount = (x: number[], span = 1) => {
    const out: number[] = [];
    const c0 = Math.ceil(ph[0]), c1 = Math.floor(ph[ph.length - 1]);
    for (let c = c0; c + span <= c1; c += span) {
      const xs = x.filter((_, i) => ph[i] >= c && ph[i] < c + span);
      if (xs.length > 3) out.push(Math.max(...xs) - Math.min(...xs));
    }
    return quantile(out, 0.5);
  };
  const vCurve = binMean(vDet, ph, 1);
  const kneeCurve = binMean(kDet, ph, 1);
  const ankleCurve = binMean(free, ph, 1);
  let latCurve = binMean(latDet, ph, 2);
  // align the 2-count shift so count 1 is the left side (whole-count rotation only: keeps the beat phase)
  const m1 = latCurve.slice(0, BINS).reduce((a, b) => a + b, 0), m2 = latCurve.slice(BINS).reduce((a, b) => a + b, 0);
  if (m2 > m1) latCurve = [...latCurve.slice(BINS), ...latCurve.slice(0, BINS)];
  const h = harmonic(vCurve, 1);
  // lock check: the beat-frequency component at the true tempo vs at +-7 % detuned tempos
  const detuned = [0.93, 1.07].map((s) => harmonic(binMean(vDet, ph.map((p) => p * s), 1), 1).amp);
  const span = (c: number[]) => Math.max(...c) - Math.min(...c);
  return {
    vCurve, latCurve, kneeCurve, ankleCurve,
    depth: span(vCurve), depthRaw: perCount(vDet), bottom: minPhase(vCurve), vPeak: h.peak, v1amp: h.amp,
    lockRatio: h.amp / Math.max(1e-6, (detuned[0] + detuned[1]) / 2),
    shift: span(latCurve), shiftRaw: perCount(latDet, 2), knee: span(kneeCurve), kneeRange: perCount(kDet), kneeLevel: quantile(knee, 0.5),
    ankleRise: span(ankleCurve), legLen: quantile(legs, 0.5),
  };
}

/** Fourier fit (harmonics 1..H) of a binned periodic curve. */
export function fourier(c: number[], H: number) {
  const n = c.length, c0 = c.reduce((a, b) => a + b, 0) / n, a: number[] = [], b: number[] = [];
  for (let h = 1; h <= H; h++) {
    let re = 0, im = 0;
    c.forEach((v, i) => { const t = (2 * Math.PI * h * (i + 0.5)) / n; re += v * Math.cos(t); im += v * Math.sin(t); });
    a.push((2 * re) / n); b.push((2 * im) / n);
  }
  return { c0, a, b };
}
export const evalF = (f: { c0: number; a: number[]; b: number[] }, x: number) => f.a.reduce((s, ah, k) => s + ah * Math.cos(2 * Math.PI * (k + 1) * x) + f.b[k] * Math.sin(2 * Math.PI * (k + 1) * x), f.c0);
/**
 * The bounce template: the drop shape (1 = bottom) smoothed to 3 harmonics per count and rescaled to exactly [0, 1];
 * top / bottom = phases (counts after the beat) of its 0 and 1.
 */
export function dropTemplate(shape: number[]) {
  const f = fourier(shape, 3);
  const G = 480, xs = Array.from({ length: G }, (_, i) => i / G), ys = xs.map((x) => evalF(f, x));
  const lo = Math.min(...ys), hi = Math.max(...ys), sc = 1 / (hi - lo);
  return { c0: (f.c0 - lo) * sc, a: f.a.map((v) => v * sc), b: f.b.map((v) => v * sc), top: xs[ys.indexOf(lo)], bottom: xs[ys.indexOf(hi)] };
}
/**
 * The weight-shift timing from the 2-count lateral curve (count 1 = left): odd harmonics 1 and 3 of the 2-count period
 * (antisymmetric, left then right), then the rising zero crossing (the transfer's centre, counts from the beat) and its
 * 10-90 % rise time; a smoothstep with the same 10-90 % time lasts dur = rise / 0.608.
 */
export function shiftTemplate(shape: number[]) {
  const f = fourier(shape, 3);
  f.a[1] = 0; f.b[1] = 0; f.c0 = 0;
  const G = 960, xs = Array.from({ length: G }, (_, i) => (2 * i) / G), ys = xs.map((x) => evalF(f, x / 2));
  const hi = Math.max(...ys);
  // the rising crossing nearest the start of count 1
  let best = 0, bestD = Infinity;
  for (let i = 0; i < G; i++) {
    const y0 = ys[i], y1 = ys[(i + 1) % G];
    if (y0 < 0 && y1 >= 0) { let x = xs[i] + (2 / G) * (-y0 / (y1 - y0)); if (x > 1) x -= 2; if (Math.abs(x) < bestD) { bestD = Math.abs(x); best = x; } }
  }
  const at = (lvl: number, dir: 1 | -1) => {
    // first crossing of lvl * hi walking from the centre in direction dir
    for (let k = 0; k < G / 2; k++) {
      const x = best + dir * (2 * k) / G, i = Math.round(((((x % 2) + 2) % 2) / 2) * G) % G;
      if (dir > 0 ? ys[i] >= lvl * hi : ys[i] <= lvl * hi) return x;
    }
    return best + dir * 0.5;
  };
  const rise = at(0.8, 1) - at(-0.8, -1);
  return { center: best, rise, dur: Math.min(1, Math.max(0.3, rise / 0.608)) };
}
