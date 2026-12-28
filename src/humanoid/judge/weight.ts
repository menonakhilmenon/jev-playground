// Weight metrics (docs/gen-bench.md "Weight"): does the body carry its moves? Measured on the sampled body while it
// stands on planted feet, the same way for generated clips and the retargeted motionlib takes. Node and browser safe.
//
// Frames: 60 Hz, every layer, FK; world positions Gaussian-smoothed (sigma frames: 1 generated, 4 mocap). A frame
// counts as standing when both ankles are low (< ANKLE_HEIGHT + 3 cm) and still (< 0.2 m/s over the floor) and the hips
// are up (> 0.8 HIPS_HEIGHT); runs of standing frames shorter than 0.5 s are dropped. Per clip, over standing frames:
//   comY        vertical travel of the centre of mass (judge/beats.ts COM_WEIGHTS): p95 - p05 of COM y about each
//               standing run's median (cm); comVy: p90 |COM vertical speed| (cm/s)
//   knee        mean knee flexion (deg, both legs averaged), its sd over time, the larger knee's p95, |L - R| p50
//   lat         lateral weight shift: the COM's offset along the ankle-to-ankle axis from their midpoint, p95 - p05 (cm);
//   fore        the same along the feet's heading (cm)
//   swivel      a planted foot's yaw speed on the floor (deg/s, p95 of both feet) and the most a foot turns on its spot in
//               one standing run (deg); pelvisRel / chestRel: p95 |pelvis (chest) heading - the feet's mean heading| (deg)
//   bodyArm     the body taking part in the arms' moves: mean COM speed over mean wrist speed relative to the chest in
//               frames where a wrist moves (> 0.3 m/s relative to the chest); corr: Pearson r of the two speeds; lead:
//               the lag (ms, + = the COM leads) of their peak cross-correlation within +-300 ms
//   comVyArm    mean |COM vertical speed| in those frames (cm/s)
//   settle      after an arm move stops (wrist speed relative to the chest falls from a peak > 0.6 m/s to < 0.15 x it),
//               the COM's path over the next 400 ms (mm)
import { Quaternion, Vector3 } from 'three';
import { sampleClip } from '../sample.js';
import { ANKLE_HEIGHT, HIPS_HEIGHT, fkFull } from '../skeleton.js';
import { JOINTS, type HumanoidClip, type JointName } from '../types.js';
import { COM_WEIGHTS } from './beats.js';

export const WEIGHT_FPS = 60;
const DT = 1 / WEIGHT_FPS;

export interface ClipWeight {
  standS: number;
  comY: number; comVy: number;
  knee: number; kneeSd: number; kneeP95: number; kneeLR: number;
  lat: number; fore: number;
  footSpin: number; footTurn: number; pelvisRel: number; chestRel: number;
  bodyArm: number; corr: number; lead: number; comVyArm: number;
  settle: number;
  hipsY: number; hipsLat: number; hipsFore: number; upLat: number; upFore: number; cbLat: number; cbFore: number;
  hipsArm: number; hipsCorr: number; comOff: number; twist: number; hipsVyCorr: number; cbForeK: number; cbLatK: number;
}

function gauss(xs: ArrayLike<number>, sigma: number): Float64Array {
  const n = xs.length, out = new Float64Array(n);
  if (sigma <= 0) { for (let i = 0; i < n; i++) out[i] = xs[i]; return out; }
  const R = Math.ceil(3 * sigma);
  const w = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * sigma * sigma)));
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    for (let k = -R; k <= R; k++) { const j = Math.min(n - 1, Math.max(0, i + k)); a += w[k + R] * xs[j]; b += w[k + R]; }
    out[i] = a / b;
  }
  return out;
}
function deriv(c: ArrayLike<number>): Float64Array {
  const n = c.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); out[i] = b > a ? (c[b] - c[a]) / ((b - a) * DT) : 0; }
  return out;
}
export const quant = (xs: ArrayLike<number>, p: number): number => {
  const a = Array.from(xs).filter(Number.isFinite).sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))] : NaN;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const unwrap = (xs: number[]) => { const u = [...xs]; for (let i = 1; i < u.length; i++) { let d = u[i] - u[i - 1]; while (d > 180) { u[i] -= 360; d -= 360; } while (d < -180) { u[i] += 360; d += 360; } } return u; };
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const _f = new Vector3();
const heading = (q: Quaternion) => { _f.set(0, 0, 1).applyQuaternion(q); return (Math.atan2(_f.x, _f.z) * 180) / Math.PI; };

export interface WeightFrames { pos: Record<JointName, [number, number, number]>[]; knee: [number, number][]; yaw: { hips: number; chest: number; l: number; r: number }[] }

/** Sampled frames of a clip (every layer). */
export function weightFrames(clip: HumanoidClip): WeightFrames {
  const n = Math.floor((clip.durationMs / 1000) * WEIGHT_FPS) + 1;
  const out: WeightFrames = { pos: [], knee: [], yaw: [] };
  for (let i = 0; i < n; i++) {
    const s = sampleClip(clip, Math.min(clip.durationMs, (i * 1000) / WEIGHT_FPS));
    const f = fkFull(s.joints, s.root);
    const p = {} as Record<JointName, [number, number, number]>;
    for (const j of JOINTS) p[j] = [f.pos[j].x, f.pos[j].y, f.pos[j].z];
    out.pos.push(p);
    out.knee.push([s.joints.l_knee[0], s.joints.r_knee[0]]);
    out.yaw.push({ hips: heading(f.rot.hips), chest: heading(f.rot.chest), l: heading(f.rot.l_ankle), r: heading(f.rot.r_ankle) });
  }
  return out;
}

/** Weight metrics of sampled frames (NaN fields when the clip has under 1 s of standing). */
export function weightOfFrames(fr: WeightFrames, sigma: number): ClipWeight {
  const n = fr.pos.length;
  const ch = (j: JointName, a: number) => gauss(fr.pos.map((p) => p[j][a]), sigma);
  const P = {} as Record<JointName, Float64Array[]>;
  for (const j of JOINTS) P[j] = [0, 1, 2].map((a) => ch(j, a));
  const com = [0, 1, 2].map((a) => { const o = new Float64Array(n); let w = 0; for (const j of JOINTS) w += COM_WEIGHTS[j]; for (const j of JOINTS) for (let i = 0; i < n; i++) o[i] += (P[j][a][i] * COM_WEIGHTS[j]) / w; return o; });
  const vcom = com.map(deriv);
  const vel = (j: JointName) => P[j].map(deriv);
  const vl = vel('l_ankle'), vr = vel('r_ankle');
  const hs = (v: Float64Array[], i: number) => Math.hypot(v[0][i], v[2][i]);
  const stand0 = Array.from({ length: n }, (_, i) => P.l_ankle[1][i] < ANKLE_HEIGHT + 0.03 && P.r_ankle[1][i] < ANKLE_HEIGHT + 0.03 && hs(vl, i) < 0.2 && hs(vr, i) < 0.2 && P.hips[1][i] > 0.8 * HIPS_HEIGHT);
  // runs >= 0.5 s
  const runs: [number, number][] = [];
  for (let i = 0; i < n;) { if (!stand0[i]) { i++; continue; } let k = i; while (k < n && stand0[k]) k++; if (k - i >= 0.5 * WEIGHT_FPS) runs.push([i, k]); i = k; }
  const idx = runs.flatMap(([a, b]) => Array.from({ length: b - a }, (_, k) => a + k));
  const standS = idx.length * DT;
  const nan: ClipWeight = { standS, comY: NaN, comVy: NaN, knee: NaN, kneeSd: NaN, kneeP95: NaN, kneeLR: NaN, lat: NaN, fore: NaN, footSpin: NaN, footTurn: NaN, pelvisRel: NaN, chestRel: NaN, bodyArm: NaN, corr: NaN, lead: NaN, comVyArm: NaN, settle: NaN, hipsY: NaN, hipsLat: NaN, hipsFore: NaN, upLat: NaN, upFore: NaN, cbLat: NaN, cbFore: NaN, hipsArm: NaN, hipsCorr: NaN, comOff: NaN, twist: NaN, hipsVyCorr: NaN, cbForeK: NaN, cbLatK: NaN };
  if (standS < 1) return nan;
  // vertical
  const yDev: number[] = [];
  for (const [a, b] of runs) { const ys = Array.from(com[1].slice(a, b)); const m = quant(ys, 0.5); for (const y of ys) yDev.push(y - m); }
  const comY = 100 * (quant(yDev, 0.95) - quant(yDev, 0.05));
  const comVy = 100 * quant(idx.map((i) => Math.abs(vcom[1][i])), 0.9);
  // knees
  const km = idx.map((i) => (fr.knee[i][0] + fr.knee[i][1]) / 2);
  const kmu = mean(km);
  const kneeSd = Math.sqrt(mean(km.map((x) => (x - kmu) ** 2)));
  const kneeP95 = quant(idx.map((i) => Math.max(fr.knee[i][0], fr.knee[i][1])), 0.95);
  const kneeLR = quant(idx.map((i) => Math.abs(fr.knee[i][0] - fr.knee[i][1])), 0.5);
  // lateral / fore-aft over the feet
  const lat: number[] = [], fore: number[] = [], hl: number[] = [], hf: number[] = [], ul: number[] = [], uf: number[] = [], off: number[] = [];
  const UP: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const uw = UP.reduce((a, j) => a + COM_WEIGHTS[j], 0);
  const feetYaw = idx.map(() => 0);
  idx.forEach((i, k) => {
    const lx = P.l_ankle[0][i], lz = P.l_ankle[2][i], rx = P.r_ankle[0][i], rz = P.r_ankle[2][i];
    const mx = (lx + rx) / 2, mz = (lz + rz) / 2;
    let ax = lx - rx, az = lz - rz; const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
    // the feet's forward: perpendicular to the ankle axis (left foot on +x when facing +z: forward = (-az, ax)... pick the side the hips face)
    let fx = -az, fz = ax;
    const hy = (fr.yaw[i].hips * Math.PI) / 180;
    if (fx * Math.sin(hy) + fz * Math.cos(hy) < 0) { fx = -fx; fz = -fz; }
    feetYaw[k] = (Math.atan2(fx, fz) * 180) / Math.PI;
    const dx = com[0][i] - mx, dz = com[2][i] - mz;
    lat.push(dx * ax + dz * az);
    fore.push(dx * fx + dz * fz);
    off.push(Math.hypot(dx, dz));
    const hx = P.hips[0][i] - mx, hz = P.hips[2][i] - mz;
    hl.push(hx * ax + hz * az); hf.push(hx * fx + hz * fz);
    let ux = 0, uz = 0; for (const j of UP) { ux += (P[j][0][i] * COM_WEIGHTS[j]) / uw; uz += (P[j][2][i] * COM_WEIGHTS[j]) / uw; }
    ux -= P.hips[0][i]; uz -= P.hips[2][i];
    ul.push(ux * ax + uz * az); uf.push(ux * fx + uz * fz);
  });
  const slope = (xs: number[], ys: number[]) => { const mx = mean(xs), my = mean(ys); let sxy = 0, sxx = 0; for (let k = 0; k < xs.length; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; } return sxx > 1e-8 ? sxy / sxx : NaN; };
  const pear = (xs: number[], ys: number[]) => { const mx = mean(xs), my = mean(ys); let sxy = 0, sxx = 0, syy = 0; for (let k = 0; k < xs.length; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; syy += (ys[k] - my) ** 2; } return sxx > 1e-10 && syy > 1e-10 ? sxy / Math.sqrt(sxx * syy) : NaN; };
  const range = (xs: number[]) => 100 * (quant(xs, 0.95) - quant(xs, 0.05));
  // swivel
  const spin: number[] = [];
  let footTurn = 0;

  for (const [a, b] of runs) {
    for (const s of ['l', 'r'] as const) {
      const y = unwrap(Array.from({ length: b - a }, (_, k) => fr.yaw[a + k][s]));
      const ys = gauss(y, sigma), vy = deriv(ys);
      for (let k = 0; k < ys.length; k++) spin.push(Math.abs(vy[k]));
      footTurn = Math.max(footTurn, Math.max(...ys) - Math.min(...ys));
    }

  }
  const pelvisRel = quant(idx.map((i, k) => Math.abs(wrap(fr.yaw[i].hips - feetYaw[k]))), 0.95);
  const chestRel = quant(idx.map((i, k) => Math.abs(wrap(fr.yaw[i].chest - feetYaw[k]))), 0.95);
  // body and arms
  const wr = (['l', 'r'] as const).map((s) => { const w = P[`${s}_wrist`], c = P.chest; const rel = [0, 1, 2].map((a) => { const o = new Float64Array(n); for (let i = 0; i < n; i++) o[i] = w[a][i] - c[a][i]; return deriv(o); }); return Float64Array.from({ length: n }, (_, i) => Math.hypot(rel[0][i], rel[1][i], rel[2][i])); });
  const wsp = Float64Array.from({ length: n }, (_, i) => Math.max(wr[0][i], wr[1][i]));
  const csp = Float64Array.from({ length: n }, (_, i) => Math.hypot(vcom[0][i], vcom[1][i], vcom[2][i]));
  const mv = idx.filter((i) => wsp[i] > 0.3);
  const vh = vel('hips');
  const hsp = Float64Array.from({ length: n }, (_, i) => Math.hypot(vh[0][i], vh[1][i], vh[2][i]));
  const hipsArm = mv.length >= 10 ? mean(mv.map((i) => hsp[i])) / mean(mv.map((i) => wsp[i])) : NaN;
  const hipsCorr = pear(idx.map((i) => hsp[i]), idx.map((i) => wsp[i]));
  const hipsVyCorr = pear(idx.map((i) => Math.abs(vh[1][i])), idx.map((i) => wsp[i]));
  const twist = quant(idx.map((i) => Math.abs(wrap(fr.yaw[i].chest - fr.yaw[i].hips))), 0.95);
  const hyDev: number[] = [];
  for (const [a, b] of runs) { const ys = Array.from(P.hips[1].slice(a, b)); const m = quant(ys, 0.5); for (const y of ys) hyDev.push(y - m); }
  const bodyArm = mv.length >= 10 ? mean(mv.map((i) => csp[i])) / mean(mv.map((i) => wsp[i])) : NaN;
  const comVyArm = mv.length >= 10 ? 100 * mean(mv.map((i) => Math.abs(vcom[1][i]))) : NaN;
  const corrAt = (lag: number) => {
    const xs: number[] = [], ys: number[] = [];
    for (const i of idx) { const j = i + lag; if (j < 0 || j >= n || !stand0[j]) continue; xs.push(csp[j]); ys.push(wsp[i]); }
    if (xs.length < 20) return NaN;
    const mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0, syy = 0;
    for (let k = 0; k < xs.length; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; syy += (ys[k] - my) ** 2; }
    return sxx > 1e-12 && syy > 1e-12 ? sxy / Math.sqrt(sxx * syy) : NaN;
  };
  const corr = corrAt(0);
  let best = -Infinity, lead = NaN;
  const L = Math.round(0.3 * WEIGHT_FPS);
  if (Number.isFinite(corr)) for (let lag = -L; lag <= L; lag++) { const c = corrAt(lag); if (c > best) { best = c; lead = -lag * DT * 1000; } }
  // settle after an arm move stops
  const settles: number[] = [];
  const inStand = new Set(idx);
  for (let i = 1; i < n - 1; i++) {
    if (!(wsp[i] >= wsp[i - 1] && wsp[i] > wsp[i + 1] && wsp[i] > 0.6)) continue;
    let k = i; while (k < n && wsp[k] > 0.15 * wsp[i]) k++;
    if (k >= n - Math.round(0.4 * WEIGHT_FPS) || k - i > WEIGHT_FPS) continue;
    let ok = true, path = 0;
    for (let m = k; m < k + Math.round(0.4 * WEIGHT_FPS); m++) { if (!inStand.has(m)) { ok = false; break; } path += csp[m] * DT; }
    if (ok) settles.push(1000 * path);
  }
  return {
    standS, comY, comVy, knee: kmu, kneeSd, kneeP95, kneeLR, lat: range(lat), fore: range(fore),
    footSpin: quant(spin, 0.95), footTurn, pelvisRel, chestRel, bodyArm, corr, lead, comVyArm, settle: settles.length ? quant(settles, 0.5) : NaN,
    hipsY: 100 * (quant(hyDev, 0.95) - quant(hyDev, 0.05)), hipsLat: range(hl), hipsFore: range(hf), upLat: range(ul), upFore: range(uf), cbLat: pear(hl, ul), cbFore: pear(hf, uf),
    hipsArm, hipsCorr, comOff: 100 * quant(off, 0.95), twist, hipsVyCorr, cbForeK: slope(uf, hf), cbLatK: slope(ul, hl),
  };
}

export const weightOfClip = (clip: HumanoidClip, sigma = 1): ClipWeight => weightOfFrames(weightFrames(clip), sigma);

export const WEIGHT_KEYS: (keyof ClipWeight)[] = ['comY', 'comVy', 'knee', 'kneeSd', 'kneeP95', 'kneeLR', 'lat', 'fore', 'footSpin', 'footTurn', 'pelvisRel', 'chestRel', 'bodyArm', 'corr', 'lead', 'comVyArm', 'settle', 'hipsY', 'hipsLat', 'hipsFore', 'upLat', 'upFore', 'cbLat', 'cbFore', 'hipsArm', 'hipsCorr', 'comOff', 'twist', 'hipsVyCorr', 'cbForeK', 'cbLatK'];
/** Per-metric medians (and p25 / p75) over the clips that stand >= 1 s. */
export function summarizeWeight(rows: ClipWeight[]): Record<string, { p25: number; p50: number; p75: number; p90: number; n: number }> {
  const ok = rows.filter((r) => r.standS >= 1);
  return Object.fromEntries(WEIGHT_KEYS.map((k) => { const xs = ok.map((r) => r[k]).filter(Number.isFinite); return [k, { p25: quant(xs, 0.25), p50: quant(xs, 0.5), p75: quant(xs, 0.75), p90: quant(xs, 0.9), n: xs.length }]; }));
}

/** The motionlib takes' per-metric medians over clips (scripts/weight-metrics.ts --real; aggregates only; CMU and the
 *  Bandai Namco Research Motion Dataset, CC BY-NC 4.0, docs/motionlib.md). */
// (174 takes, 101 of them with >= 1 s standing; `_p90` = the 90th percentile over those clips)
export const REAL_WEIGHT: Record<string, number> = {
  comY: 2.369, comY_p90: 8.878, comVy: 4.958, comVy_p90: 25.312, knee: 22.186, knee_p90: 34.76, kneeSd: 2.691, kneeSd_p90: 13.06, kneeP95: 32.4, kneeP95_p90: 61.348, kneeLR: 5.4, kneeLR_p90: 19.5, lat: 4.235, lat_p90: 12.15, fore: 3.68, fore_p90: 7.509, footSpin: 9.77, footSpin_p90: 33.053, footTurn: 5.185, footTurn_p90: 16.93, pelvisRel: 12.585, pelvisRel_p90: 53.717, chestRel: 15.913, chestRel_p90: 63.901, bodyArm: 0.094, bodyArm_p90: 0.424, corr: 0.494, corr_p90: 0.829, lead: 16.667, lead_p90: 250, comVyArm: 2.712, comVyArm_p90: 14.766, settle: 15.972, settle_p90: 48.443, hipsY: 1.207, hipsY_p90: 4.762, hipsLat: 4.259, hipsLat_p90: 13.224, hipsFore: 5.078, hipsFore_p90: 12.31, upLat: 3.12, upLat_p90: 12.23, upFore: 6.446, upFore_p90: 23.519, cbLat: 0.152, cbLat_p90: 0.752, cbFore: -0.641, cbFore_p90: 0.133, hipsArm: 0.1, hipsArm_p90: 0.44, hipsCorr: 0.393, hipsCorr_p90: 0.829, comOff: 10.025, comOff_p90: 17.277, twist: 6.155, twist_p90: 20.148, hipsVyCorr: 0.249, hipsVyCorr_p90: 0.628, cbForeK: -0.405, cbForeK_p90: 0.129, cbLatK: 0.125, cbLatK_p90: 1.756,
};
