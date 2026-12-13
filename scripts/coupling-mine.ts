// Mine the joint-angle coupling model from the motion library's mocap takes (docs/coupling.md).
//   npx tsx scripts/coupling-mine.ts                    -> data/coupling/model.json (model parameters + aggregate stats only)
//   npx tsx scripts/coupling-mine.ts --exclude-eval20 --out out/coupling/model-heldout.json
//        held out: without the eval20 reference takes (data/quality/eval-set.json), for the A/B (HUMANOID_COUPLING_MODEL)
// Every take (and its left/right mirror) is used at its 30 fps. Licences: Bandai Namco (CC BY-NC 4.0) and CMU; only
// regression coefficients, R^2 and aggregate timing statistics are written, never frames.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Quaternion } from 'three';
import { decodeFrame } from '../src/humanoid/motionlib/track.js';
import { eulerToQuat } from '../src/humanoid/skeleton.js';
import type { Euler, JointName } from '../src/humanoid/types.js';
import { COORD_EDGES } from '../src/humanoid/quality/coord.js';
import { findBursts } from '../src/humanoid/quality/metrics.js';
import { R2_MIN } from '../src/humanoid/coupling/layer.js';
import {
  GAIT_SPEED, GROUP_DEFS, HP_MS, LAGS_MS, accumulate, addNormal, dofSeries, dot, emptyNormal, featureMatrix, gaitWeight, highPass,
  mirrorFrameJoints, ridge, rootSpeeds, type CouplingContext, type CouplingModel, type Dof, type EdgeTiming, type Frames, type GroupFit, type Normal,
} from '../src/humanoid/coupling/model.js';

const argv = process.argv.slice(2);
const outPath = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : 'data/coupling/model.json';
const LAMBDA = argv.includes('--lambda') ? Number(argv[argv.indexOf('--lambda') + 1]) : 0.2;
const exclude = new Set<string>(argv.includes('--exclude-eval20') ? (JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string }[] }).items.map((i) => i.id) : []);
const idx = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString()) as Record<string, { fps: number; frames: number[][] }>;

const FOLDS = 5;
const CONTEXTS: CouplingContext[] = ['gait', 'still'];
interface Take { id: string; label: string; f: Frames; fold: number }
const takes: Take[] = [];
let ti = 0;
for (const c of idx.clips) {
  const t = tracks[c.id];
  if (!t || exclude.has(c.id)) continue;
  const fr = t.frames.map(decodeFrame);
  const rs = rootSpeeds(fr.map((x) => x.root), t.fps);
  const fold = ti++ % FOLDS;
  takes.push({ id: c.id, label: c.label, fold, f: { fps: t.fps, joints: fr.map((x) => x.joints), rootSpeed: rs } });
  takes.push({ id: c.id + '~m', label: c.label, fold, f: { fps: t.fps, joints: fr.map((x) => mirrorFrameJoints(x.joints)), rootSpeed: rs } });
}
const fps = takes[0].f.fps;

// ---------------- (a) conditional models ----------------
// normals[groupIndex][context][target][fold]
const normals: Normal[][][][] = GROUP_DEFS.map((g) => CONTEXTS.map(() => g.targets.map(() => Array.from({ length: FOLDS }, () => emptyNormal(g.predictors.length * LAGS_MS.length)))));
const ctxFrames: Record<CouplingContext, number> = { gait: 0, still: 0 };
const edge = Math.round(0.3 * fps);
for (const tk of takes) {
  const n = tk.f.joints.length;
  if (n < 3 * edge) continue;
  const hp: Record<string, number[]> = {};
  const need = new Set<Dof>(GROUP_DEFS.flatMap((g) => [...g.targets, ...g.predictors]));
  for (const d of need) hp[d] = highPass(dofSeries(tk.f, d), fps, HP_MS);
  const gw = gaitWeight(tk.f.rootSpeed, fps);
  if (!tk.id.endsWith('~m')) for (let i = edge; i < n - edge; i++) ctxFrames[gw[i] > 0.5 ? 'gait' : 'still']++;
  GROUP_DEFS.forEach((g, gi) => {
    const X = featureMatrix(hp, g.predictors, LAGS_MS, fps);
    for (let i = edge; i < n - edge; i++) {
      const ci = gw[i] > 0.5 ? 0 : 1;
      g.targets.forEach((t, k) => accumulate(normals[gi][ci][k][tk.fold], X[i], hp[t][i]));
    }
  });
}
const sse = (nm: Normal, b: number[]) => { const p = nm.p; let q = 0; for (let a = 0; a < p; a++) for (let c = 0; c < p; c++) q += b[a] * b[c] * nm.xtx[Math.min(a, c) * p + Math.max(a, c)]; return nm.yy - 2 * dot(b, Array.from(nm.xty)) + q; };
const groups: GroupFit[] = [];
GROUP_DEFS.forEach((g, gi) => CONTEXTS.forEach((ctx, ci) => {
  const targets = g.targets.map((dof, k) => {
    const folds = normals[gi][ci][k];
    const all = folds.reduce(addNormal);
    const coef = ridge(all, LAMBDA);
    let e = 0, s = 0;
    for (let f = 0; f < FOLDS; f++) {
      const train = folds.filter((_, i) => i !== f).reduce(addNormal);
      const b = ridge(train, LAMBDA);
      e += sse(folds[f], b); s += folds[f].yy;
    }
    return { dof, coef: coef.map((x) => Math.round(x * 1e4) / 1e4), r2cv: Math.round((1 - e / s) * 1e4) / 1e4, r2: Math.round((1 - sse(all, coef) / all.yy) * 1e4) / 1e4, std: Math.round(Math.sqrt(all.yy / all.n) * 100) / 100 };
  });
  groups.push({ name: g.name, context: ctx, predictors: g.predictors, targets });
}));

// ---------------- (b) timing: parent -> child lag per kinematic edge ----------------
const speedSeries = (joints: Record<JointName, Euler>[], j: JointName) => {
  const qs = joints.map((x) => eulerToQuat(x[j]));
  return qs.map((q, i) => (i === 0 ? 0 : 2 * Math.acos(Math.min(1, Math.abs(q.dot(qs[i - 1] as Quaternion)))) * (180 / Math.PI) * fps));
};
const MAXLAG = Math.round(0.3 * fps);
/** Movement-onset lag (docs/quality: bursts of local angular speed): child onset - nearest parent onset within 300 ms. */
function onsetLag(p: JointName, c: JointName): { onsetMedianMs: number; onsetMeanMs: number; onsetTrailFrac: number; onsetPairs: number } {
  const d: number[] = [];
  for (const tk of takes) {
    if (tk.id.endsWith('~m')) continue;
    const b = findBursts([speedSeries(tk.f.joints, p).slice(1), speedSeries(tk.f.joints, c).slice(1)], fps);
    const P = b.filter((x) => x.joint === 0).map((x) => x.onsetMs), C = b.filter((x) => x.joint === 1).map((x) => x.onsetMs);
    for (const t of C) { let best = Infinity; for (const u of P) if (Math.abs(t - u) < Math.abs(best)) best = t - u; if (Math.abs(best) <= 300) d.push(best); }
  }
  const s = [...d].sort((a, b) => a - b);
  return { onsetMedianMs: Math.round(s[Math.floor(s.length / 2)] ?? NaN), onsetMeanMs: Math.round(d.reduce((a, b) => a + b, 0) / (d.length || 1)), onsetTrailFrac: Math.round((d.filter((x) => x > 0).length / (d.length || 1)) * 100) / 100, onsetPairs: d.length };
}
const timing: EdgeTiming[] = [];
for (const [p, c] of COORD_EDGES) {
  const curve = new Float64Array(2 * MAXLAG + 1);
  let w = 0, used = 0;
  for (const tk of takes) {
    if (tk.id.endsWith('~m')) continue;
    const a = highPass(speedSeries(tk.f.joints, p), fps, 2000), b = highPass(speedSeries(tk.f.joints, c), fps, 2000);
    const n = a.length;
    if (n < 4 * MAXLAG) continue;
    const sa = Math.sqrt(a.reduce((s, x) => s + x * x, 0) / n), sb = Math.sqrt(b.reduce((s, x) => s + x * x, 0) / n);
    if (sa < 5 || sb < 5) continue; // a still joint: no timing to read
    for (let L = -MAXLAG; L <= MAXLAG; L++) {
      // corr(parent(t), child(t + L)): peak at L > 0 = the child trails
      let s = 0, m = 0;
      for (let i = MAXLAG; i < n - MAXLAG; i++) { s += a[i] * b[i + L]; m++; }
      curve[L + MAXLAG] += s / m / (sa * sb);
    }
    w++; used++;
  }
  let best = 0;
  for (let k = 0; k < curve.length; k++) if (curve[k] > curve[best]) best = k;
  // sub-frame peak (parabolic)
  const y0 = curve[Math.max(0, best - 1)], y1 = curve[best], y2 = curve[Math.min(curve.length - 1, best + 1)];
  const den = y0 - 2 * y1 + y2, off = den < 0 ? (0.5 * (y0 - y2)) / den : 0;
  timing.push({ parent: p, child: c, lagMs: Math.round(((best - MAXLAG + off) * 1000) / fps), corr: Math.round((y1 / (w || 1)) * 1000) / 1000, takes: used, ...onsetLag(p, c) });
}
for (const [p, c] of [['hips', 'chest'], ['chest', 'head'], ['chest', 'l_wrist'], ['chest', 'r_wrist'], ['l_shoulder', 'l_wrist'], ['r_shoulder', 'r_wrist']] as [JointName, JointName][]) {
  timing.push({ parent: p, child: c, lagMs: 0, corr: 0, takes: 0, ...onsetLag(p, c) }); // onset lag only (not a direct edge)
}

// ---------------- summary: the named relationships (pooled correlations of the dynamic parts) ----------------
const pooled = (a: Dof, b: Dof, ctx?: CouplingContext, lagMs = 0) => {
  let sab = 0, saa = 0, sbb = 0;
  for (const tk of takes) {
    if (tk.id.endsWith('~m')) continue;
    const x = highPass(dofSeries(tk.f, a), fps), y = highPass(dofSeries(tk.f, b), fps);
    const gw = gaitWeight(tk.f.rootSpeed, fps);
    const k = Math.round((lagMs / 1000) * fps);
    for (let i = edge; i < x.length - edge; i++) {
      if (ctx && (gw[i] > 0.5 ? 'gait' : 'still') !== ctx) continue;
      const yi = y[Math.min(y.length - 1, Math.max(0, i + k))];
      sab += x[i] * yi; saa += x[i] ** 2; sbb += yi ** 2;
    }
  }
  return Math.round((sab / Math.sqrt(saa * sbb)) * 1000) / 1000;
};
const summary: Record<string, number> = {
  frames_gait: ctxFrames.gait, frames_still: ctxFrames.still,
  corr_hipsYaw_spineYaw_gait: pooled('hips.1', 'spine.1', 'gait'), corr_hipsYaw_chestYaw_gait: pooled('hips.1', 'chest.1', 'gait'),
  corr_hipsYaw_spineYaw_still: pooled('hips.1', 'spine.1', 'still'),
  corr_lShoulderFlex_rHipFlex_gait: pooled('l_shoulder.0', 'r_hip.0', 'gait'), corr_lShoulderFlex_lHipFlex_gait: pooled('l_shoulder.0', 'l_hip.0', 'gait'),
  corr_lShoulderAbd_chestBend_still: pooled('l_shoulder.2', 'chest.2', 'still'), corr_lShoulderAbd_spineBend_still: pooled('l_shoulder.2', 'spine.2', 'still'),
  corr_chestYaw_neckYaw_still: pooled('chest.1', 'neck.1', 'still'), corr_chestYaw_headYaw_still: pooled('chest.1', 'head.1', 'still'),
  corr_chestPitch_neckPitch_still: pooled('chest.0', 'neck.0', 'still'),
  corr_lShoulderFlex_lElbowFlex_still: pooled('l_shoulder.0', 'l_elbow.0', 'still'),
  corr_lKneeFlex_lHipFlex_still: pooled('l_knee.0', 'l_hip.0', 'still'),
};

const model: CouplingModel = {
  version: 1,
  source: `data/motionlib (Bandai Namco CC BY-NC 4.0 + CMU mocap), ${takes.length / 2} takes + mirrors at ${fps} fps; ridge lambda ${LAMBDA}${exclude.size ? `; without the ${exclude.size} eval20 reference takes` : ''}`,
  fps, hpMs: HP_MS, lagsMs: LAGS_MS, gaitSpeed: GAIT_SPEED, groups, timing, summary,
};
mkdirSync(outPath.replace(/\/[^/]+$/, ''), { recursive: true });
writeFileSync(outPath, JSON.stringify(model) + '\n');
// runtime subset (browser-safe module): only targets the layer can apply (take-held-out R^2 >= R2_MIN in a context)
if (argv.includes('--runtime')) {
  const keep = (g: GroupFit) => g.targets.filter((t) => groups.some((h) => h.name === g.name && h.context !== g.context && h.predictors.join() === g.predictors.join() && h.targets.some((u) => u.dof === t.dof && Math.max(u.r2cv, t.r2cv) >= R2_MIN)));
  const rt: CouplingModel = { ...model, groups: groups.map((g) => ({ ...g, targets: keep(g) })).filter((g) => g.targets.length), summary: undefined };
  writeFileSync('src/humanoid/coupling/learned.ts', `// GENERATED by scripts/coupling-mine.ts --runtime (docs/coupling.md): the runtime subset of data/coupling/model.json.\n// Aggregate regression coefficients and timing statistics of the motion library's mocap takes; no frames.\nimport type { CouplingModel } from './model.js';\n\nexport const LEARNED_COUPLING: CouplingModel = ${JSON.stringify(rt)};\n`);
  console.log('wrote src/humanoid/coupling/learned.ts');
}
console.log(`${takes.length / 2} takes; frames gait ${ctxFrames.gait} still ${ctxFrames.still} -> ${outPath}`);
for (const g of groups) console.log(`  ${g.name.padEnd(9)} ${g.context.padEnd(5)} ${g.targets.map((t) => `${t.dof} r2cv ${t.r2cv.toFixed(2)} (in ${t.r2.toFixed(2)}, sd ${t.std.toFixed(1)})`).join(' | ')}`);
console.log('timing (child lag behind parent, ms; mean xcorr at the peak):');
for (const t of timing) console.log(`  ${t.parent}->${t.child}: xcorr ${t.lagMs} ms (corr ${t.corr}, ${t.takes} takes); onsets median ${t.onsetMedianMs} mean ${t.onsetMeanMs} ms, child trails ${t.onsetTrailFrac} (${t.onsetPairs} pairs)`);
console.log('summary', summary);
