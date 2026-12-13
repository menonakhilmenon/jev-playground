// Realism features v2 (improvement #10): the v1 motion-texture features (features.ts) plus the "blandness" gaps measured
// in docs/blandness-diagnosis.md: stance / contrapposto, pelvis and lower-body amplitude, gaze shifts and head support,
// foot re-plants, wrist and hanging-elbow shape, hold and movement-segment variability, whole-pose mirror asymmetry.
// Pure and deterministic (no I/O). Several features need LOCAL joint rotations, which a JointTrace does not carry, so
// the input frames optionally have `joints` (local Euler, as sampleClip returns them). Without them the rotation-based
// features take their documented neutral value (-1).
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type Euler, type JointName, type JointSample, type Vec3 } from '../types.js';
import { eulerToQuat } from '../skeleton.js';
import { bodyFrame, computeFeatures, FEATURE_NAMES, type FeatureOptions } from './features.js';

export interface V2Frame extends JointSample { joints?: Record<JointName, Euler> }

export interface FeatureDefV2 { name: string; desc: string; v2: boolean }

const V2_ONLY: Array<[string, string]> = [
  ['knee_lr_diff_deg', 'median |left - right| knee flex (deg) over standing frames (-1 = no standing frames / no rotations)'],
  ['toe_out_deg', 'median foot toe-out (deg, both feet, + = out) over standing frames'],
  ['toe_out_lr_diff_deg', 'median |left - right| toe-out (deg): feet are not mirror images'],
  ['foot_stagger_cm', 'median fore/aft offset between the ankles (cm) over standing frames'],
  ['stance_width_cm', 'median lateral distance between the ankles (cm) over standing frames'],
  ['hips_over_feet_cm', 'median |lateral hips offset from the ankle midpoint| (cm): weight on one leg'],
  ['pelvis_roll_p95', '95th percentile |pelvis roll| (deg)'],
  ['pelvis_amp_p95', '95th percentile pelvis rotation away from its window mean (deg)'],
  ['hip_amp_p95', '95th percentile thigh-vs-pelvis rotation away from its window mean (deg), mean of both legs'],
  ['knee_amp_p95', '95th percentile knee rotation away from its window mean (deg), mean of both legs'],
  ['spine_amp_p95', '95th percentile spine+chest rotation away from its window mean (deg)'],
  ['spine_pelvis_ratio', 'spine_amp_p95 / (pelvis_amp_p95 + 1): generated bodies bend at the spine, real ones at the hips'],
  ['head_roll_med', 'median |head roll| relative to the chest (deg)'],
  ['head_pitch_range', 'p95 - p5 head pitch relative to the chest (deg)'],
  ['head_yaw_range', 'p95 - p5 head yaw relative to the chest (deg)'],
  ['gaze_shifts_per_s', 'head (neck*head) angular-speed bursts > 40 deg/s (prominence 25) per second'],
  ['head_degps_arm', 'mean head angular speed (deg/s) while a wrist moves > 0.5 m/s (-1 = no such frames)'],
  ['chest_degps_arm', 'mean spine+chest angular speed (deg/s) while a wrist moves > 0.5 m/s (-1 = none)'],
  ['pelvis_lat_cmps_arm', 'mean lateral pelvis speed over the feet (cm/s) while a wrist moves > 0.5 m/s (-1 = none)'],
  ['foot_adjust_per_s', 'ankle re-plant events (body-frame horizontal displacement > 5 cm from the last anchor) per second'],
  ['wrist_active_frac', 'fraction of wrist frames rotated > 15 deg from neutral (both wrists)'],
  ['wrist_dev_p90', '90th percentile wrist (hand vs forearm) rotation from neutral (deg)'],
  ['hang_elbow_flex', 'median elbow flex (deg) while the arm hangs (wrist below hips + 5 cm; -1 = never)'],
  ['hold_cv', 'coefficient of variation of hold durations (envelope quiet runs >= 130 ms; -1 = fewer than 2 holds)'],
  ['move_cv', 'coefficient of variation of movement-segment durations (-1 = fewer than 2 segments)'],
  ['move_segs_per_s', 'whole-body movement segments (envelope > 0.12 m/s runs >= 130 ms) per second'],
  ['wrist_peaks_per_active_s', 'wrist speed peaks (> 0.25 m/s, prominence 0.12) per second of active motion'],
  ['mirror_asym_med', 'median angle (deg) between each pose and its left/right mirror (bone directions, body frame)'],
  ['hips_vert_travel_cm', 'p95 - p5 hips height (cm)'],
];

export const FEATURES_V2: FeatureDefV2[] = [
  ...FEATURE_NAMES.filter((n) => n !== 'window_s').map((name) => ({ name, desc: `v1: see features.ts FEATURES (${name})`, v2: false })),
  ...V2_ONLY.map(([name, desc]) => ({ name, desc, v2: true })),
];
export const FEATURE_NAMES_V2 = FEATURES_V2.map((f) => f.name);
export const V2_ONLY_NAMES = V2_ONLY.map(([n]) => n);
export const V1_NAMES_IN_V2 = FEATURES_V2.filter((f) => !f.v2).map((f) => f.name);

export interface WindowFeaturesV2 { values: Record<string, number>; t0: number; t1: number }

// ---------------- helpers ----------------
const DEGR = 180 / Math.PI;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
function quant(xs: number[], p: number): number {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))] : 0;
}
function cv(xs: number[]): number {
  if (xs.length < 2) return -1;
  const m = mean(xs);
  if (m <= 1e-9) return -1;
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))) / m;
}
const qAngle = (a: Quaternion, b: Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * DEGR;
const IDENT = new Quaternion();

/** Local maxima > minV with prominence > prom (both sides' lowest point until a higher value). */
function peaks(v: number[], minV: number, prom: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < v.length - 1; i++) {
    if (!(v[i] > minV && v[i] >= v[i - 1] && v[i] > v[i + 1])) continue;
    let lo = v[i], hi = v[i];
    for (let k = i - 1; k >= 0 && v[k] <= v[i]; k--) lo = Math.min(lo, v[k]);
    for (let k = i + 1; k < v.length && v[k] <= v[i]; k++) hi = Math.min(hi, v[k]);
    if (v[i] - Math.max(lo, hi) > prom) out.push(i);
  }
  return out;
}

function meanQuat(qs: Quaternion[]): Quaternion {
  const ref = qs[0];
  let x = 0, y = 0, z = 0, w = 0;
  for (const q of qs) {
    const s = q.dot(ref) < 0 ? -1 : 1;
    x += s * q.x; y += s * q.y; z += s * q.z; w += s * q.w;
  }
  return new Quaternion(x, y, z, w).normalize();
}
const ampP95 = (qs: Quaternion[]) => (qs.length ? quant(qs.map((q) => qAngle(q, meanQuat(qs))), 0.95) : 0);

function angSpeed(qs: Quaternion[], t: number[]): number[] {
  const n = qs.length;
  return qs.map((_, i) => {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const dt = t[b] - t[a];
    return dt > 0 ? qAngle(qs[a], qs[b]) / dt : 0;
  });
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const BONES: Array<[JointName, JointName]> = [
  ['hips', 'spine'], ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
  ['l_shoulder', 'l_elbow'], ['l_elbow', 'l_wrist'], ['r_shoulder', 'r_elbow'], ['r_elbow', 'r_wrist'],
  ['l_hip', 'l_knee'], ['l_knee', 'l_ankle'], ['r_hip', 'r_knee'], ['r_knee', 'r_ankle'],
];
const mirrorName = (j: JointName): JointName => (j.startsWith('l_') ? `r_${j.slice(2)}` : j.startsWith('r_') ? `l_${j.slice(2)}` : j) as JointName;

/** Compute v1 + v2 features for one window of dense (~30 Hz) frames (>= 6). */
export function computeFeaturesV2(samples: V2Frame[], opts: FeatureOptions = {}): WindowFeaturesV2 {
  const v1 = computeFeatures(samples, opts);
  const V: Record<string, number> = {};
  for (const n of V1_NAMES_IN_V2) V[n] = v1.values[n] ?? 0;

  const n = samples.length;
  const t = samples.map((s) => s.t / 1000);
  const T = Math.max(1e-3, t[n - 1] - t[0]);
  const bf = {} as Record<JointName, Vec3[]>;
  for (const j of JOINTS) bf[j] = samples.map((s) => bodyFrame(s, j));
  const spd = (tr: Vec3[]) => tr.map((_, i) => {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const dt = t[b] - t[a];
    return dt > 0 ? norm(sub(tr[b], tr[a])) / dt : 0;
  });
  const wl = spd(bf.l_wrist), wr = spd(bf.r_wrist);
  const wmax = wl.map((v, i) => Math.max(v, wr[i]));
  const armFrames = wmax.map((v, i) => (v > 0.5 ? i : -1)).filter((i) => i >= 0);
  const standing = samples.map((s) => s.world.l_ankle[1] < 0.13 && s.world.r_ankle[1] < 0.13 && s.world.hips[1] > 0.85);
  const stIdx = standing.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);

  // --- position-only features ---
  V.foot_stagger_cm = stIdx.length ? quant(stIdx.map((i) => Math.abs(bf.l_ankle[i][2] - bf.r_ankle[i][2]) * 100), 0.5) : -1;
  V.stance_width_cm = stIdx.length ? quant(stIdx.map((i) => Math.abs(bf.l_ankle[i][0] - bf.r_ankle[i][0]) * 100), 0.5) : -1;
  V.hips_over_feet_cm = stIdx.length ? quant(stIdx.map((i) => Math.abs(bf.hips[i][0] - (bf.l_ankle[i][0] + bf.r_ankle[i][0]) / 2) * 100), 0.5) : -1;
  const hipLat = bf.hips.map((p, i) => p[0] - (bf.l_ankle[i][0] + bf.r_ankle[i][0]) / 2);
  const hipLatV = hipLat.map((_, i) => {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const dt = t[b] - t[a];
    return dt > 0 ? Math.abs(hipLat[b] - hipLat[a]) / dt : 0;
  });
  V.pelvis_lat_cmps_arm = armFrames.length > 5 ? mean(armFrames.map((i) => hipLatV[i])) * 100 : -1;
  let footAdj = 0;
  for (const a of ['l_ankle', 'r_ankle'] as JointName[]) {
    const tr = bf[a];
    let anchor = tr[0];
    for (let i = 1; i < n; i++) if (Math.hypot(tr[i][0] - anchor[0], tr[i][2] - anchor[2]) > 0.05) { footAdj++; anchor = tr[i]; i += 6; }
  }
  V.foot_adjust_per_s = footAdj / T;
  const hy = samples.map((s) => s.world.hips[1]);
  V.hips_vert_travel_cm = (quant(hy, 0.95) - quant(hy, 0.05)) * 100;

  // movement segments / holds from a smoothed whole-body envelope (wrists, ankles, head, hips)
  const ACT: JointName[] = ['l_wrist', 'r_wrist', 'l_ankle', 'r_ankle', 'head', 'hips'];
  const actRaw = ACT.map((j) => spd(bf[j]));
  const act0 = t.map((_, i) => actRaw.reduce((a, v) => a + v[i], 0));
  const act = act0.map((_, i) => { let s = 0, c = 0; for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < n) { s += act0[k]; c++; } return s / c; });
  const dtMed = quant(t.slice(1).map((x, i) => x - t[i]), 0.5) || 1 / 30;
  const minRun = Math.max(2, Math.round(0.13 / dtMed));
  const runs: Array<{ on: boolean; len: number }> = [];
  for (let i = 0; i < n; i++) {
    const on = act[i] > 0.12 * ACT.length / 2; // ~0.36 m/s summed over 6 joints
    if (runs.length && runs[runs.length - 1].on === on) runs[runs.length - 1].len++;
    else runs.push({ on, len: 1 });
  }
  const moves = runs.filter((r) => r.on && r.len >= minRun).map((r) => r.len * dtMed);
  const holds = runs.filter((r, k) => !r.on && r.len >= minRun && k > 0 && k < runs.length - 1).map((r) => r.len * dtMed);
  V.move_segs_per_s = moves.length / T;
  V.move_cv = cv(moves);
  V.hold_cv = cv(holds);
  const activeS = Math.max(0.3, act.filter((a) => a > 0.36).length * dtMed);
  V.wrist_peaks_per_active_s = (peaks(wl, 0.25, 0.12).length + peaks(wr, 0.25, 0.12).length) / activeS;

  // mirror asymmetry from bone directions in the body frame
  const asym: number[] = [];
  for (let i = 0; i < n; i += 3) {
    let s = 0;
    for (const [a, b] of BONES) {
      const d = sub(bf[b][i], bf[a][i]);
      const ma = mirrorName(a), mb = mirrorName(b);
      const m0 = sub(bf[mb][i], bf[ma][i]);
      const m: Vec3 = [-m0[0], m0[1], m0[2]];
      const c = (d[0] * m[0] + d[1] * m[1] + d[2] * m[2]) / Math.max(1e-9, norm(d) * norm(m));
      s += Math.acos(Math.max(-1, Math.min(1, c))) * DEGR;
    }
    asym.push(s / BONES.length);
  }
  V.mirror_asym_med = quant(asym, 0.5);

  // --- rotation features ---
  const hasRot = samples.every((s) => !!s.joints);
  if (!hasRot) {
    for (const k of ['knee_lr_diff_deg', 'toe_out_deg', 'toe_out_lr_diff_deg', 'pelvis_roll_p95', 'pelvis_amp_p95', 'hip_amp_p95', 'knee_amp_p95', 'spine_amp_p95', 'spine_pelvis_ratio', 'head_roll_med', 'head_pitch_range', 'head_yaw_range', 'gaze_shifts_per_s', 'head_degps_arm', 'chest_degps_arm', 'wrist_active_frac', 'wrist_dev_p90', 'hang_elbow_flex']) V[k] = -1;
  } else {
    const L = (j: JointName) => samples.map((s) => eulerToQuat(s.joints![j], new Quaternion()));
    const Q = Object.fromEntries(JOINTS.map((j) => [j, L(j)])) as Record<JointName, Quaternion[]>;
    const chain = (...js: JointName[]) => samples.map((_, i) => { const q = new Quaternion(); for (const j of js) q.multiply(Q[j][i]); return q; });
    const ang = (q: Quaternion) => qAngle(q, IDENT);
    if (stIdx.length) {
      V.knee_lr_diff_deg = quant(stIdx.map((i) => Math.abs(ang(Q.l_knee[i]) - ang(Q.r_knee[i]))), 0.5);
      const FWD = new Vector3(0, 0, 1);
      const footYaw = (side: 'l' | 'r', i: number) => {
        const q = new Quaternion();
        for (const j of ['hips', `${side}_hip`, `${side}_knee`, `${side}_ankle`] as JointName[]) q.multiply(Q[j][i]);
        const f = FWD.clone().applyQuaternion(q);
        return Math.atan2(f.x, f.z) * DEGR;
      };
      const yl = stIdx.map((i) => footYaw('l', i)), yr = stIdx.map((i) => -footYaw('r', i));
      V.toe_out_deg = quant(yl.map((y, k) => (y + yr[k]) / 2), 0.5);
      V.toe_out_lr_diff_deg = quant(yl.map((y, k) => Math.abs(y - yr[k])), 0.5);
    } else { V.knee_lr_diff_deg = -1; V.toe_out_deg = -1; V.toe_out_lr_diff_deg = -1; }
    const SIDE = new Vector3(1, 0, 0);
    V.pelvis_roll_p95 = quant(Q.hips.map((q) => Math.abs(Math.asin(Math.max(-1, Math.min(1, SIDE.clone().applyQuaternion(q).y))) * DEGR)), 0.95);
    V.pelvis_amp_p95 = ampP95(Q.hips);
    V.hip_amp_p95 = (ampP95(Q.l_hip) + ampP95(Q.r_hip)) / 2;
    V.knee_amp_p95 = (ampP95(Q.l_knee) + ampP95(Q.r_knee)) / 2;
    const sc = chain('spine', 'chest');
    V.spine_amp_p95 = ampP95(sc);
    V.spine_pelvis_ratio = V.spine_amp_p95 / (V.pelvis_amp_p95 + 1);
    const hq = chain('neck', 'head');
    const FWD = new Vector3(0, 0, 1);
    const fw = hq.map((q) => FWD.clone().applyQuaternion(q));
    const yaw = fw.map((f) => Math.atan2(f.x, f.z) * DEGR);
    const pitch = fw.map((f) => Math.asin(Math.max(-1, Math.min(1, -f.y))) * DEGR);
    V.head_yaw_range = quant(yaw, 0.95) - quant(yaw, 0.05);
    V.head_pitch_range = quant(pitch, 0.95) - quant(pitch, 0.05);
    V.head_roll_med = quant(hq.map((q) => Math.abs(Math.asin(Math.max(-1, Math.min(1, SIDE.clone().applyQuaternion(q).y))) * DEGR)), 0.5);
    const headW = angSpeed(hq, t), chestW = angSpeed(sc, t);
    V.gaze_shifts_per_s = peaks(headW, 40, 25).length / T;
    V.head_degps_arm = armFrames.length > 5 ? mean(armFrames.map((i) => headW[i])) : -1;
    V.chest_degps_arm = armFrames.length > 5 ? mean(armFrames.map((i) => chestW[i])) : -1;
    const wa = [...Q.l_wrist, ...Q.r_wrist].map(ang);
    V.wrist_active_frac = wa.filter((a) => a > 15).length / wa.length;
    V.wrist_dev_p90 = quant(wa, 0.9);
    const hang: number[] = [];
    for (let i = 0; i < n; i++) for (const sd of ['l', 'r'] as const) {
      if (samples[i].world[`${sd}_wrist` as JointName][1] < samples[i].world.hips[1] + 0.05) hang.push(ang(Q[`${sd}_elbow` as JointName][i]));
    }
    V.hang_elbow_flex = hang.length ? quant(hang, 0.5) : -1;
  }

  const r4 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : 0);
  const values: Record<string, number> = {};
  for (const f of FEATURE_NAMES_V2) values[f] = r4(V[f] ?? 0);
  return { values, t0: samples[0].t, t1: samples[n - 1].t };
}
