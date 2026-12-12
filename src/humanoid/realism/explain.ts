// Plain-language explanations and flags for realism predictions.
// Each explanation names the feature's evidence (joints + time window) and compares with the real-mocap median.
import type { FeatureRef } from './model.js';
import type { FeatureEvidence, WindowFeatures } from './features.js';

export const REALISM_FLAGS = ['frozen_holds', 'robotic_lockstep', 'linear_snaps', 'unnatural_speed', 'lacks_weight_shift'] as const;
export type RealismFlag = (typeof REALISM_FLAGS)[number];

export interface Explanation {
  feature: string;
  /** Logit contribution (negative = looks generated). */
  contribution: number;
  text: string;
  t0?: number;
  t1?: number;
}

const s1 = (ms?: number) => (ms === undefined ? '?' : (ms / 1000).toFixed(1));
const span = (e?: FeatureEvidence) => (e?.t0 === undefined ? '' : e.t1 === undefined || Math.abs(e.t1 - e.t0) < 1 ? ` at ${s1(e.t0)} s` : ` at ${s1(e.t0)}-${s1(e.t1)} s`);
const jn = (e?: FeatureEvidence) => (e?.joints?.length ? e.joints.join(', ').replace(/_/g, ' ') : '');
const f2 = (x: number) => (Math.abs(x) >= 10 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(1) : x.toFixed(2));

/** One sentence describing feature `name` for this window. */
export function describeFeature(name: string, wf: WindowFeatures, ref?: FeatureRef): string {
  const v = wf.values[name];
  const e = wf.evidence[name];
  const real = ref ? ` (real mocap median ${f2(ref.p50)})` : '';
  const pctTxt = (x: number) => `${Math.round(x * 100)}%`;
  const groupSpeed = /^(\w+)_speed_p(\d+)$/.exec(name);
  if (groupSpeed) {
    const [, g, p] = groupSpeed;
    if (p === '10') {
      const fr = e?.value ? `${g} frozen for ${f2(e.value / 1000)} s${span(e)}` : `${g} come to a full stop`;
      return `${fr} (10th-percentile speed ${f2(v)} m/s${ref ? `; real mocap median ${f2(ref.p50)}` : ''}): real bodies keep drifting slightly`;
    }
    const dir = ref && v > ref.p50 ? 'fast' : 'slow';
    return `${g} move too ${dir}: ${p}th-percentile speed ${f2(v)} m/s${real}`;
  }
  switch (name) {
    case 'still_frac_05': case 'still_frac_10': case 'still_frac_20':
      return `whole body frozen ${pctTxt(v)} of the window (every joint < ${Number(name.slice(-2)) / 100} m/s${ref ? `; real mocap median ${pctTxt(ref.p50)}` : ''}); longest freeze ${f2(wf.values.longest_still_s)} s${span(wf.evidence.longest_still_s)}`;
    case 'longest_still_s':
      return `all joints frozen for ${f2(v)} s${span(e)}${real}`;
    case 'longest_group_freeze_s':
      return `${jn(e) || 'a joint group'} frozen for ${f2(v)} s${span(e)}${real}`;
    case 'peak_sync_frac':
    case 'onset_sync_max':
      return `onsets synchronized within 40 ms across ${e?.count ?? f2(wf.values.onset_sync_max)} joints${span(e)} (${jn(e)}); ${pctTxt(wf.values.peak_sync_frac)} of movements start and peak in lockstep${ref && name === 'peak_sync_frac' ? ` (real median ${pctTxt(ref.p50)})` : ''}`;
    case 'onset_spread_ms':
      return v < 0 ? 'no multi-joint movements to compare onsets' : `joints moving together start within ${f2(v)} ms of each other${real}: little overlapping action`;
    case 'env_corr':
      return `speed curves of ${jn(e) || 'chain-end joints'} rise and fall together (mean correlation ${f2(v)}${real})`;
    case 'lr_wrist_corr':
      return `left and right wrists move as mirror copies (speed correlation ${f2(v)}${real})`;
    case 'lr_wrist_asym': case 'lr_ankle_asym':
      return `${name.includes('wrist') ? 'wrist' : 'ankle'} left/right speed asymmetry ${f2(v)}${real}`;
    case 'snap_start_frac':
      return `linear snaps: ${pctTxt(v)} of movements jump from rest to full speed within 2 frames${e ? `, e.g. ${jn(e)}${span(e)}` : ''}`;
    case 'snap_stop_frac':
      return `dead stops: ${pctTxt(v)} of movements stop from full speed within 2 frames${e ? `, e.g. ${jn(e)}${span(e)}` : ''}`;
    case 'seg_peak_mean':
      return v < 0 ? 'no distinct movements' : `movement speed profiles are ${ref && v < ref.p50 ? 'flat-topped (linear/trapezoid)' : 'peaky'}: peak/mean ${f2(v)}${real}${e ? `; e.g. ${jn(e)}${span(e)}` : ''}`;
    case 'seg_plateau':
      return `movements cruise at constant top speed for ${pctTxt(Math.max(0, v))} of their duration${real}`;
    case 'const_vel_frac':
      return `${pctTxt(v)} of moving frames are at constant speed (linear interpolation)${real}`;
    case 'acc_kurtosis':
      return `acceleration is spiky (kurtosis ${f2(v)}${real}): velocity jumps at keyframes`;
    case 'acc_p50': case 'acc_p95': case 'jerk_p95':
      return `${name.startsWith('jerk') ? 'jerk' : 'acceleration'} ${name.endsWith('p50') ? 'median' : '95th percentile'} ${f2(v)}${real}`;
    case 'hold_rms_mm':
      return `no micro-motion in the quietest frames${span(e)}: ${f2(v)} mm RMS${real}`;
    case 'env_p10':
      return `the body comes to a complete stop (10th-percentile whole-body speed ${f2(v)} m/s${real})`;
    case 'env_cv':
      return `stop-go rhythm: whole-body speed varies ${f2(v)}x its mean${real}`;
    case 'env_peaks_per_s':
      return `${f2(v)} distinct speed bursts per second${real}`;
    case 'moves_per_s':
      return `${f2(v)} single-joint movements per joint per second${real}`;
    case 'hips_bob_cm':
      return `hips height barely changes (${f2(v)} cm std${real})`;
    case 'hips_vy_p90':
      return `hips vertical speed p90 ${f2(v)} m/s${real}`;
    case 'weight_shift_cm':
      return `no weight shift: hips over feet varies ${f2(v)} cm${real}`;
    case 'root_speed':
      return `root travels ${f2(v)} m/s${real}`;
    case 'yaw_rate':
      return `facing direction ${v < 0.5 ? 'never changes' : `changes ${f2(v)} deg/s`}${real}`;
    case 'pose_dist_med': case 'pose_dist_p90':
      return `poses are ${f2(v)} deg from the nearest real mocap pose${span(e)}${real}`;
    default:
      return `${name} = ${f2(v)}${real}`;
  }
}

export function explain(wf: WindowFeatures, features: string[], contrib: number[], refs: Record<string, FeatureRef>, k = 4): Explanation[] {
  const order = features.map((f, i) => [f, contrib[i]] as const).sort((a, b) => a[1] - b[1]);
  const neg = order.filter(([, c]) => c < -0.05);
  const picked = neg.length ? neg.slice(0, k + 2) : [...order].reverse().slice(0, k);
  // One sentence per topic (several features can describe the same evidence).
  const seen = new Set<string>();
  const out: Explanation[] = [];
  const p10 = picked.filter(([f]) => /_speed_p10$/.test(f));
  if (p10.length > 1) {
    // One sentence for all "never drifts" groups.
    const parts = p10.map(([f]) => describeFeature(f, wf, refs[f]).split(' (')[0]);
    const c = p10.reduce((a, [, x]) => a + x, 0);
    out.push({ feature: p10.map(([f]) => f).join('+'), contribution: c, text: `${parts.join('; ')}: no idle drift (real mocap keeps moving slightly)`, t0: wf.evidence[p10[0][0]]?.t0, t1: wf.evidence[p10[0][0]]?.t1 });
    for (const [f] of p10) seen.add(f);
  }
  for (const [f, c] of picked) {
    if (seen.has(f)) continue;
    const text = (c >= 0 && !neg.length ? 'looks real: ' : '') + describeFeature(f, wf, refs[f]);
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ feature: f, contribution: c, text, t0: wf.evidence[f]?.t0, t1: wf.evidence[f]?.t1 });
  }
  return out.slice(0, k);
}

/** Rule flags from the real-mocap reference distribution (thresholds documented in docs/realism.md). */
export function flagsFor(wf: WindowFeatures, refs: Record<string, FeatureRef>): Record<RealismFlag, boolean> {
  const v = wf.values;
  const r = (f: string) => refs[f] ?? { p05: 0, p10: 0, p50: 0, p90: 0, p95: 0 };
  return {
    frozen_holds: v.longest_still_s >= Math.max(0.5, r('longest_still_s').p90) || v.still_frac_05 >= Math.max(0.15, r('still_frac_05').p90) || (v.env_p10 < 0.01 && v.longest_still_s >= 0.3),
    robotic_lockstep: v.peak_sync_frac >= Math.max(0.5, r('peak_sync_frac').p90) || (v.onset_sync_max >= 6 && v.onset_spread_ms >= 0 && v.onset_spread_ms < 20),
    linear_snaps: v.snap_start_frac + v.snap_stop_frac >= Math.max(0.3, r('snap_start_frac').p90 + r('snap_stop_frac').p90),
    unnatural_speed: v.wrists_speed_p90 > r('wrists_speed_p90').p95 * 1.2 || v.acc_p95 > r('acc_p95').p95 * 1.5 || (v.env_p10 < 0.005 && v.wrists_speed_p90 < r('wrists_speed_p90').p05),
    lacks_weight_shift: v.weight_shift_cm < Math.max(1, r('weight_shift_cm').p05) && v.hips_bob_cm < Math.max(0.3, r('hips_bob_cm').p10),
  };
}
