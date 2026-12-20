// 100STYLE gait and idle statistics per style (docs/gait-style.md). For each style the forward walk (FW) and the idle
// take (ID), trimmed with Frame_Cuts.csv, are retargeted onto our 17-joint humanoid (STYLE100_MAP) and measured in our
// skeleton's own frame, with the same code that measures the engine's walk and idle (so the ratios to the 100STYLE
// Neutral style carry over to the engine; retargeting biases cancel in the ratio).
//
// 100STYLE: "The 100STYLE Dataset - Ian Mason", CC BY 4.0 (Zenodo 8127870). Mason, Starke, Komura, "Real-Time Style
// Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases", 2022.
// The BVH files are parsed as text (src/humanoid/mocap/bvh.ts); nothing in the download is executed. Only aggregate
// per-style statistics are written to data/ (no frames, tracks or poses).
//
//   npx tsx scripts/style100-measure.ts [--raw out/mocap-raw/100style/100STYLE] [--out data/style100/stats.json]
//        [--engine out/pipeline/runs/eval20__bandai_walk_normal__now@1.json,out/pipeline/runs/eval20__cmu_113_21_standing__now@1.json]
//        [--only Neutral,Proud]
//   npx tsx scripts/style100-measure.ts --lib data/motionlib[,out/sources2/lib-v2] [--engine runs.json,...] [--compile '{...}']
//        --out out/armswing/walks.json
//     measures every forward-walk clip of the given motion libraries (label 'walk') and the engine's walk on the given
//     recorded decisions (compiled with --compile), with the same walk code; writes only --out (docs/gait-style.md "Arm swing").
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { Vector3 } from 'three';
import { parseBvh } from '../src/humanoid/mocap/bvh.js';
import { STYLE100_MAP, retargetBvh } from '../src/humanoid/mocap/retarget.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import { decodeFrame } from '../src/humanoid/motionlib/track.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { compileClipDetailed, type CompileOptions } from '../src/humanoid/compile.js';
import { computeFeatures, windowSpans, sliceSamples } from '../src/humanoid/realism/features.js';
import { JOINTS, type HumanoidClip, type JointName, type JointSample, type RootTransform, type SequenceDecision, type Vec3, type Euler } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const RAW = opt('--raw') ?? 'out/mocap-raw/100style/100STYLE';
const OUT = opt('--out') ?? 'data/style100/stats.json';
const PER_CLIP = opt('--per') ?? 'out/style100/per-clip.json';
const only = opt('--only')?.split(',');
const FPS = 30;

// ---------------- frames ----------------
interface Frame { t: number; joints: Record<JointName, Euler>; root: RootTransform }
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))] : NaN; };
const rms = (xs: number[]) => Math.sqrt(mean(xs.map((x) => x * x)));
/** Centered moving average over w samples. */
function movAvg(xs: number[], w: number): number[] {
  const h = Math.max(1, Math.round(w / 2));
  const cs = [0];
  for (const x of xs) cs.push(cs[cs.length - 1] + x);
  return xs.map((_, i) => { const a = Math.max(0, i - h), b = Math.min(xs.length - 1, i + h); return (cs[b + 1] - cs[a]) / (b - a + 1); });
}
const hp = (xs: number[], w: number) => { const m = movAvg(xs, w); return xs.map((x, i) => x - m[i]); };

interface Kin { t: number[]; P: Record<JointName, Vector3>[]; headFwd: Vector3[]; yaw: number[]; rootY: number[]; samples: JointSample[] }
function kin(frames: Frame[]): Kin {
  const out: Kin = { t: [], P: [], headFwd: [], yaw: [], rootY: [], samples: [] };
  for (const f of frames) {
    const k = fkFull(f.joints, f.root);
    out.t.push(f.t / 1000);
    out.P.push(k.pos);
    out.headFwd.push(new Vector3(0, 0, 1).applyQuaternion(k.rot.head));
    out.yaw.push(f.root.yaw);
    out.rootY.push(k.pos.hips.y);
    out.samples.push({ t: f.t, world: Object.fromEntries(JOINTS.map((j) => [j, [k.pos[j].x, k.pos[j].y, k.pos[j].z] as Vec3])) as Record<JointName, Vec3>, root: f.root });
  }
  return out;
}
/** Body-frame axes at yaw (deg): left = (cos, 0, -sin), forward = (sin, 0, cos). */
const axes = (yawDeg: number) => { const r = (yawDeg * Math.PI) / 180; return { left: new Vector3(Math.cos(r), 0, -Math.sin(r)), fwd: new Vector3(Math.sin(r), 0, Math.cos(r)) }; };

/** Trunk lean (deg, + = forward) of hips -> neck and head pitch (deg, + = looking down), body frame. */
function posture(K: Kin, i: number): { lean: number; head: number } {
  const { fwd } = axes(K.yaw[i]);
  const d = K.P[i].neck.clone().sub(K.P[i].hips);
  const lean = (Math.atan2(d.dot(fwd), d.y) * 180) / Math.PI;
  const h = K.headFwd[i];
  const head = (Math.atan2(-h.y, Math.max(1e-6, h.dot(fwd))) * 180) / Math.PI;
  return { lean, head };
}

// ---------------- walk ----------------
interface WalkStats { cycle_zc_s: number; n_s: number; speed_mps: number; cycle_s: number; step_s: number; cadence_spm: number; step_m: number; bounce_m: number; sway_m: number; arm_swing_m: number; arm_swing_deg: number; lean_deg: number; head_pitch_deg: number; hip_h_m: number; knee_deg: number }
/** Contiguous runs of frames with steady forward walking (speed above half the p90, turn rate < 90 deg/s: the 100STYLE walks wander in curves, fast styles at 60-80 deg/s), >= minS. */
function walkRuns(K: Kin, minS = 1.5): [number, number][] {
  const n = K.t.length;
  const sp: number[] = [], yr: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 3), b = Math.min(n - 1, i + 3);
    const dt = K.t[b] - K.t[a] || 1;
    sp.push(Math.hypot(K.P[b].hips.x - K.P[a].hips.x, K.P[b].hips.z - K.P[a].hips.z) / dt);
    let dy = K.yaw[b] - K.yaw[a];
    while (dy > 180) dy -= 360; while (dy < -180) dy += 360;
    yr.push(Math.abs(dy) / dt);
  }
  const spS = movAvg(sp, FPS), yrS = movAvg(yr, FPS);
  const thr = 0.5 * pct(spS, 0.9);
  const ok = spS.map((v, i) => v > Math.max(0.2, thr) && yrS[i] < 90);
  const runs: [number, number][] = [];
  for (let i = 0; i < n;) {
    if (!ok[i]) { i++; continue; }
    let j = i;
    while (j + 1 < n && ok[j + 1]) j++;
    if (K.t[j] - K.t[i] >= minS) runs.push([i, j]);
    i = j + 1;
  }
  return runs;
}
/** Gait cycle period (s): the autocorrelation peak of the ankles' body-frame forward offset difference (one period per cycle). */
function cyclePeriod(sig: number[], lo = 0.6, hi = 2.6): number {
  const x = hp(sig, 2 * FPS);
  const m = mean(x);
  const y = x.map((v) => v - m);
  let best = -Infinity, bl = 0;
  const ac = (L: number) => { let s = 0; for (let i = 0; i + L < y.length; i++) s += y[i] * y[i + L]; return s / (y.length - L); };
  const vals: number[] = [];
  for (let L = Math.round(lo * FPS); L <= Math.round(hi * FPS); L++) vals.push(ac(L));
  // the first local maximum within 85 % of the highest one (multiples of the period score about as high)
  const isMax = (k: number) => (k === 0 || vals[k] >= vals[k - 1]) && (k === vals.length - 1 || vals[k] >= vals[k + 1]);
  const top = Math.max(...vals.filter((_, k) => isMax(k)));
  for (let k = 0; k < vals.length; k++) if (isMax(k) && vals[k] >= 0.85 * top && vals[k] > 0) { best = vals[k]; bl = k; break; }
  if (!Number.isFinite(best)) return NaN;
  // parabolic refinement
  const k = bl;
  const a = vals[k - 1] ?? vals[k], b = vals[k], c = vals[k + 1] ?? vals[k];
  const d = a - 2 * b + c;
  const off = d !== 0 ? (0.5 * (a - c)) / d : 0;
  return (Math.round(lo * FPS) + k + Math.max(-0.5, Math.min(0.5, off))) / FPS;
}
function walkStats(K: Kin, minS = 1.5): WalkStats | null {
  const runs = walkRuns(K, minS);
  if (!runs.length) return null;
  const acc = { zc: [] as number[], n: 0, speed: [] as number[], cyc: [] as number[], w: [] as number[], bounce: [] as number[], sway: [] as number[], arm: [] as number[], armDeg: [] as number[], lean: [] as number[], head: [] as number[], hipH: [] as number[], knee: [] as number[] };
  for (const [a, b] of runs) {
    const idx = Array.from({ length: b - a + 1 }, (_, k) => a + k);
    const dur = K.t[b] - K.t[a];
    // ankle forward-offset difference (one period per cycle)
    const diff = idx.map((i) => { const { fwd } = axes(K.yaw[i]); return K.P[i].l_ankle.clone().sub(K.P[i].r_ankle).dot(fwd); });
    const T = cyclePeriod(diff);
    if (!Number.isFinite(T)) continue;
    { const z = hp(diff, 2 * FPS); let zc = 0; for (let k = 1; k < z.length; k++) if ((z[k - 1] < 0) !== (z[k] < 0)) zc++; acc.zc.push(zc ? (2 * dur) / zc : NaN); }
    const W = Math.round(T * FPS);
    // path length of the pelvis smoothed over one cycle (the walks curve: the chord would undercount)
    const sx = movAvg(idx.map((i) => K.P[i].hips.x), W), sz = movAvg(idx.map((i) => K.P[i].hips.z), W);
    let dist = 0;
    for (let k = 1; k < sx.length; k++) dist += Math.hypot(sx[k] - sx[k - 1], sz[k] - sz[k - 1]);
    const y = hp(idx.map((i) => K.P[i].hips.y), W / 2); // vertical bounce: 2 per cycle
    const lat = hp(idx.map((i) => K.P[i].hips.dot(axes(K.yaw[i]).left)), W);
    const arm: number[] = [], armDeg: number[] = [];
    for (const s of ['l', 'r'] as const) {
      const sh = `${s}_shoulder` as JointName, wr = `${s}_wrist` as JointName, el = `${s}_elbow` as JointName;
      arm.push(2 * Math.SQRT2 * rms(hp(idx.map((i) => K.P[i][wr].clone().sub(K.P[i][sh]).dot(axes(K.yaw[i]).fwd)), W)));
      armDeg.push(2 * Math.SQRT2 * rms(hp(idx.map((i) => { const d = K.P[i][el].clone().sub(K.P[i][sh]); return (Math.atan2(d.dot(axes(K.yaw[i]).fwd), -d.y) * 180) / Math.PI; }), W)));
    }
    acc.n += dur;
    acc.w.push(dur);
    acc.speed.push(dist / dur);
    acc.cyc.push(T);
    acc.bounce.push(2 * Math.SQRT2 * rms(y));
    acc.sway.push(2 * Math.SQRT2 * rms(lat));
    acc.arm.push(mean(arm));
    acc.armDeg.push(mean(armDeg));
    const ps = idx.map((i) => posture(K, i));
    acc.lean.push(mean(ps.map((p) => p.lean)));
    acc.head.push(mean(ps.map((p) => p.head)));
    // crouch: pelvis height over the lower ankle, and knee flexion (180 - hip-knee-ankle angle, mean of both legs)
    acc.hipH.push(mean(idx.map((i) => K.P[i].hips.y - Math.min(K.P[i].l_ankle.y, K.P[i].r_ankle.y))));
    const flex = (i: number, s: 'l' | 'r') => { const h = K.P[i][`${s}_hip`], k = K.P[i][`${s}_knee`], an = K.P[i][`${s}_ankle`]; return 180 - (h.clone().sub(k).angleTo(an.clone().sub(k)) * 180) / Math.PI; };
    acc.knee.push(mean(idx.map((i) => (flex(i, 'l') + flex(i, 'r')) / 2)));
  }
  if (!acc.n) return null;
  const wm = (xs: number[]) => xs.reduce((s, x, k) => s + x * acc.w[k], 0) / acc.n;
  const cycle = wm(acc.cyc), speed = wm(acc.speed);
  return { n_s: r4(acc.n), speed_mps: r4(speed), cycle_s: r4(cycle), step_s: r4(cycle / 2), cadence_spm: r4(120 / cycle), cycle_zc_s: r4(wm(acc.zc)), step_m: r4((speed * cycle) / 2), bounce_m: r4(wm(acc.bounce)), sway_m: r4(wm(acc.sway)), arm_swing_m: r4(wm(acc.arm)), arm_swing_deg: r4(wm(acc.armDeg)), lean_deg: r4(wm(acc.lean)), head_pitch_deg: r4(wm(acc.head)), hip_h_m: r4(wm(acc.hipH)), knee_deg: r4(wm(acc.knee)) };
}

// ---------------- idle ----------------
interface IdleStats { n_s: number; travel_mps: number; sway_lat_m: number; sway_fwd_m: number; sway_hz: number; head_yaw_deg: number; head_pitch_sd_deg: number; arm_sd_deg: number; hips_mps: number; chest_mps: number; head_mps: number; wrists_mps: number; hold_rms_mm: number; frozen: number; lean_deg: number; head_pitch_deg: number }
function idleStats(K: Kin): IdleStats {
  const n = K.t.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  const dur = K.t[n - 1] - K.t[0];
  const mid = (i: number) => K.P[i].l_ankle.clone().add(K.P[i].r_ankle).multiplyScalar(0.5);
  // pelvis over the feet, body frame; detrended over 10 s (slow drift and re-planting excluded)
  const lat = hp(idx.map((i) => K.P[i].hips.clone().sub(mid(i)).dot(axes(K.yaw[i]).left)), 10 * FPS);
  const fwd = hp(idx.map((i) => K.P[i].hips.clone().sub(mid(i)).dot(axes(K.yaw[i]).fwd)), 10 * FPS);
  // dominant sway frequency: zero crossings of the 0.5 s smoothed lateral sway
  const ls = movAvg(lat, FPS / 2);
  let zc = 0;
  for (let i = 1; i < n; i++) if ((ls[i - 1] < 0) !== (ls[i] < 0)) zc++;
  const relYaw = idx.map((i) => { const h = K.headFwd[i]; const { fwd: f, left } = axes(K.yaw[i]); return (Math.atan2(h.dot(left), h.dot(f)) * 180) / Math.PI; });
  const pitch = idx.map((i) => posture(K, i).head);
  const armAng = (s: 'l' | 'r') => idx.map((i) => { const d = K.P[i][`${s}_elbow`].clone().sub(K.P[i][`${s}_shoulder`]); return (Math.atan2(d.dot(axes(K.yaw[i]).fwd), -d.y) * 180) / Math.PI; });
  const speed = (j: JointName) => { const v: number[] = []; for (let i = 1; i < n; i++) v.push(K.P[i][j].distanceTo(K.P[i - 1][j]) / (K.t[i] - K.t[i - 1])); return pct(v, 0.5); };
  const travel = Math.hypot(K.P[n - 1].hips.x - K.P[0].hips.x, K.P[n - 1].hips.z - K.P[0].hips.z) / dur;
  // realism-judge micro features on 6 s windows (the judge's own code)
  const hold: number[] = [], frozen: number[] = [];
  for (const [t0, t1] of windowSpans(K.samples[n - 1].t, 6000, 3000)) {
    const s = sliceSamples(K.samples, t0, t1);
    if (s.length < 30) continue;
    const f = computeFeatures(s);
    hold.push(f.values.hold_rms_mm);
    frozen.push(f.values.still_frac_10);
  }
  const ps = idx.map((i) => posture(K, i));
  return {
    n_s: r4(dur), travel_mps: r4(travel),
    sway_lat_m: r4(2 * Math.SQRT2 * rms(lat)), sway_fwd_m: r4(2 * Math.SQRT2 * rms(fwd)), sway_hz: r4(zc / 2 / dur),
    head_yaw_deg: r4(rms(hp(relYaw, 10 * FPS))), head_pitch_sd_deg: r4(rms(hp(pitch, 10 * FPS))),
    arm_sd_deg: r4((rms(hp(armAng('l'), 10 * FPS)) + rms(hp(armAng('r'), 10 * FPS))) / 2),
    hips_mps: r4(speed('hips')), chest_mps: r4(speed('chest')), head_mps: r4(speed('head')), wrists_mps: r4((speed('l_wrist') + speed('r_wrist')) / 2),
    hold_rms_mm: r4(pct(hold, 0.5)), frozen: r4(pct(frozen, 0.5)),
    lean_deg: r4(mean(ps.map((p) => p.lean))), head_pitch_deg: r4(mean(ps.map((p) => p.head))),
  };
}

// ---------------- sources ----------------
function framesOfClip(clip: HumanoidClip, t0 = 0, t1 = clip.durationMs): Frame[] {
  const out: Frame[] = [];
  for (let t = t0; t <= t1; t += 1000 / FPS) { const s = sampleClip(clip, t); out.push({ t: t - t0, joints: s.joints, root: s.root }); }
  return out;
}
function loadTake(style: string, kind: string, cuts: Map<string, Record<string, string>>): Frame[] | null {
  const f = join(RAW, style, `${style}_${kind}.bvh`);
  if (!existsSync(f)) return null;
  const bvh = parseBvh(readFileSync(f, 'utf8'));
  const c = cuts.get(style);
  const a = Number(c?.[`${kind}_START`]), b = Number(c?.[`${kind}_STOP`]);
  const fps = 1 / bvh.frameTime;
  const { clip } = retargetBvh(bvh, { map: STYLE100_MAP, fps: FPS, ...(Number.isFinite(a) && Number.isFinite(b) ? { startS: a / fps, endS: b / fps } : {}) });
  return clip.keys.map((k) => ({ t: k.tMs, joints: k.joints, root: k.root }));
}

function main() {
  const cutsTxt = readFileSync(join(RAW, 'Frame_Cuts.csv'), 'utf8').trim().split(/\r?\n/);
  const head = cutsTxt[0].split(',');
  const cuts = new Map(cutsTxt.slice(1).map((l) => { const v = l.split(','); return [v[0], Object.fromEntries(head.map((h, i) => [h.replace(/^STYLE_NAME$/, 'name').trim(), v[i]?.trim()]))] as const; }));
  const listTxt = readFileSync(join(RAW, 'Dataset_List.csv'), 'utf8').trim().split(/\r?\n/).slice(1);
  const desc = new Map(listTxt.map((l) => { const v = l.split(','); return [v[0], v[1]] as const; }));
  const styles = [...cuts.keys()].filter((s) => !only || only.includes(s));
  const per: Record<string, { walk: WalkStats | null; idle: IdleStats | null; desc?: string }> = {};
  for (const s of styles) {
    const t0 = performance.now();
    let walk: WalkStats | null = null, idle: IdleStats | null = null;
    try { const fw = loadTake(s, 'FW', cuts); if (fw) walk = walkStats(kin(fw)); } catch (e) { console.log(`  ${s} FW failed: ${(e as Error).message}`); }
    try { const id = loadTake(s, 'ID', cuts); if (id) idle = idleStats(kin(id)); } catch (e) { console.log(`  ${s} ID failed: ${(e as Error).message}`); }
    per[s] = { walk, idle, desc: desc.get(s) };
    console.log(`${s.padEnd(18)} ${walk ? `walk cad ${walk.cadence_spm.toFixed(0)} step ${walk.step_m.toFixed(2)} bounce ${(walk.bounce_m * 100).toFixed(1)}cm arm ${walk.arm_swing_deg.toFixed(0)}deg lean ${walk.lean_deg.toFixed(1)} head ${walk.head_pitch_deg.toFixed(1)}` : 'walk -'} | ${idle ? `idle sway ${(idle.sway_lat_m * 100).toFixed(1)}cm ${idle.sway_hz.toFixed(2)}Hz hold ${idle.hold_rms_mm.toFixed(2)}mm frozen ${idle.frozen.toFixed(2)} travel ${idle.travel_mps.toFixed(2)}` : 'idle -'} (${Math.round(performance.now() - t0)} ms)`);
  }
  // the engine, measured with the same code (its walk and its idle at strength 1 and 1.5)
  const engine: Record<string, unknown> = {};
  const eng = (opt('--engine') ?? 'out/pipeline/runs/eval20__bandai_walk_normal__now@1.json,out/pipeline/runs/eval20__cmu_113_21_standing__now@1.json').split(',');
  for (const f of eng) {
    if (!existsSync(f)) continue;
    const d = JSON.parse(readFileSync(f, 'utf8')).decision as SequenceDecision;
    // a walk is lengthened to 8 steps so the steady part is measurable
    for (const b of d.beats) if (b.root === 'step_forward') b.steps = 8;
    for (const [tag, o] of [['idle1', {}], ['idle1.5', { idle: 1.5 }]] as [string, CompileOptions][]) {
      const clip = compileClipDetailed(d, o).clip;
      const K = kin(framesOfClip(clip));
      const name = `${f.split('/').pop()!.replace(/\.json$/, '')}#${tag}`;
      engine[name] = { walk: walkStats(K, 1.5), idle: idleStats(K), prompt: d.prompt };
      console.log(`engine ${name}: ${JSON.stringify(engine[name])}`);
    }
  }
  mkdirSync(dirname(PER_CLIP), { recursive: true });
  writeFileSync(PER_CLIP, JSON.stringify({ per, engine }, null, 1));
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({
    source: 'The 100STYLE Dataset - Ian Mason (CC BY 4.0, Zenodo 8127870); Mason, Starke, Komura 2022',
    note: 'Aggregate statistics per style, measured on our 17-joint skeleton after retargeting (scripts/style100-measure.ts). walk = the forward-walk take (FW), steady straight segments; idle = the idle take (ID). One performer, one take per style and kind.',
    units: { speed_mps: 'm/s', cycle_s: 's (gait cycle)', step_s: 's', cadence_spm: 'steps/min', step_m: 'm (step length)', bounce_m: 'm pelvis vertical peak-to-peak', sway_m: 'm pelvis lateral p2p', arm_swing_m: 'm wrist fwd p2p', arm_swing_deg: 'deg upper-arm sagittal p2p', lean_deg: 'deg trunk lean (+ fwd)', head_pitch_deg: 'deg head pitch (+ down)', sway_lat_m: 'idle pelvis-over-feet lateral p2p (10 s detrended)', sway_hz: 'idle lateral sway zero-crossing frequency', hold_rms_mm: 'realism feature, 6 s windows, median', frozen: 'still_frac_10, 6 s windows, median' },
    styles: per,
    engine,
  }, null, 1));
  // runtime table: the few numbers the engine uses (src/humanoid/style100/style.ts)
  const TS = opt('--ts') ?? 'src/humanoid/style100/data.ts';
  const r3 = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
  const rows = Object.entries(per).filter(([, v]) => v.walk && v.idle).map(([k, v]) => {
    const w = v.walk!, i = v.idle!;
    return `  ${k}: ${JSON.stringify({ cycle_s: r3(w.cycle_s), step_m: r3(w.step_m), bounce_m: r3(w.bounce_m), arm_deg: r3(w.arm_swing_deg), lean_deg: r3(w.lean_deg), head_deg: r3(w.head_pitch_deg), hip_h_m: r3(w.hip_h_m), knee_deg: r3(w.knee_deg), idle_mps: [i.hips_mps, i.chest_mps, i.head_mps, i.wrists_mps].map((x) => r3(x * 100)), sway_m: r3(i.sway_lat_m), sway_hz: r3(i.sway_hz), idle_lean_deg: r3(i.lean_deg), idle_head_deg: r3(i.head_pitch_deg) })},`;
  });
  mkdirSync(dirname(TS), { recursive: true });
  writeFileSync(TS, `// GENERATED by scripts/style100-measure.ts from 100STYLE ("The 100STYLE Dataset - Ian Mason", CC BY 4.0, Zenodo 8127870;
// Mason, Starke, Komura 2022): aggregate per-style statistics measured on our skeleton after retargeting, no frames
// (docs/gait-style.md). Do not edit.
//   cycle_s   gait cycle (s) of the forward walk     step_m    step length (m)       bounce_m  pelvis vertical p2p (m)
//   arm_deg   upper-arm sagittal swing p2p (deg)     lean_deg  trunk lean (+ fwd)    head_deg  head pitch (+ down; biased, use deltas)
//   idle_mps  idle median speed (cm/s) of hips, chest, head, wrists   sway_m / sway_hz  idle pelvis-over-feet lateral sway p2p / rate
//   hip_h_m   walk pelvis height over the lower ankle (m)   knee_deg  walk mean knee flexion (deg)
//   idle_lean_deg / idle_head_deg  idle posture
export interface Style100Stats { cycle_s: number; step_m: number; bounce_m: number; arm_deg: number; lean_deg: number; head_deg: number; hip_h_m: number; knee_deg: number; idle_mps: number[]; sway_m: number; sway_hz: number; idle_lean_deg: number; idle_head_deg: number }
export const STYLE100: Record<string, Style100Stats> = {
${rows.join('\n')}
};
`);
  console.log(`wrote ${OUT}, ${TS} and ${PER_CLIP}`);
}

/** --lib mode: real forward walks of motion libraries and the engine's walks, measured with walkStats (no other output). */
function measureLibs() {
  const out: { real: Record<string, unknown>; engine: Record<string, unknown> } = { real: {}, engine: {} };
  const seen = new Set<string>();
  for (const dir of opt('--lib')!.split(',')) {
    const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as { fps: number; clips: { id: string; label: string; style: string; performer: string; source: string; description: string }[] };
    const tracks = JSON.parse(gunzipSync(readFileSync(join(dir, 'tracks.json.gz'))).toString('utf8')) as Record<string, { start: number; frames: number[][] }>;
    for (const c of index.clips) {
      if (c.label !== 'walk' || seen.has(c.id) || !tracks[c.id]) continue;
      seen.add(c.id);
      const frames: Frame[] = tracks[c.id].frames.map((a, k) => { const f = decodeFrame(a); return { t: (k * 1000) / index.fps, joints: f.joints, root: f.root }; });
      const w = walkStats(kin(frames), 1.5);
      out.real[c.id] = { source: c.source, performer: c.performer, style: c.style, description: c.description, walk: w };
      if (w) console.log(`${c.id.padEnd(34)} ${c.style.padEnd(10)} speed ${w.speed_mps.toFixed(2)} step ${w.step_m.toFixed(2)} cycle ${w.cycle_s.toFixed(2)} arm ${w.arm_swing_deg.toFixed(1)}deg wrist ${(w.arm_swing_m * 100).toFixed(0)}cm`);
    }
  }
  const o = JSON.parse(opt('--compile') ?? '{}') as CompileOptions;
  for (const f of (opt('--engine') ?? '').split(',').filter(Boolean)) {
    const d = JSON.parse(readFileSync(f, 'utf8')).decision as SequenceDecision;
    const K = kin(framesOfClip(compileClipDetailed(d, o).clip));
    const w = walkStats(K, 1.5);
    out.engine[f.split('/').pop()!.replace(/\.json$/, '')] = { prompt: d.prompt, walk: w };
    if (w) console.log(`engine ${f.split('/').pop()!.padEnd(44)} speed ${w.speed_mps.toFixed(2)} step ${w.step_m.toFixed(2)} arm ${w.arm_swing_deg.toFixed(1)}deg wrist ${(w.arm_swing_m * 100).toFixed(0)}cm`);
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ compile: o, ...out }, null, 1));
  console.log(`wrote ${OUT}`);
}
if (opt('--lib')) measureLibs(); else main();
