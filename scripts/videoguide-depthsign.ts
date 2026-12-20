// Depth-sign test: can a monocular depth model (Depth Anything V2 Small, Video Depth Anything Small) fix MediaPipe's
// depth-sign errors? Offline, evaluation only (docs/video-guided-results/depth-sign.md). No default changes.
//
//   npx tsx scripts/videoguide-depthsign.ts export                 # MediaPipe 2D per frame -> out/bakeoff/depth/landmarks.json
//   out/bakeoff/venv-depth/bin/python -I scripts/bakeoff/depth_run.py out/bakeoff/depth/landmarks.json <v2|vda> out/bakeoff/depth/raw/<v2|vda>
//   npx tsx scripts/videoguide-depthsign.ts curve                  # per-bone sign accuracy vs confidence on GT -> out/bakeoff/depth/curve.md
//   npx tsx scripts/videoguide-depthsign.ts apply                  # variants -> out/bakeoff/dets/<variant>/<seq>.json (MediaPipe-format)
//   npx tsx scripts/videoguide-bakeoff.ts gt --models <variants>,vision3d --res out/bakeoff/depth   (scored by the bake-off harness)
//   npx tsx scripts/videoguide-depthsign.ts overlay jjburpee 120   # depth map + sampled points PNG
//
// Depth models output relative inverse depth (disparity, affine-invariant): only orderings / differences are used, or a
// per-frame affine fit to MediaPipe's own depths. Their samples come from depth_run.py (patch medians inside a
// per-frame foreground mask, and samples along each bone's 2D segment).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import type { JointName } from '../src/humanoid/types.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import { BONE_DEFS } from '../src/humanoid/imagekeys/accuracy.js';
import type { MpLandmark } from '../src/humanoid/imagekeys/landmarks.js';
import type { FrameDet } from '../src/humanoid/videoguide/track.js';
import { applyDepthSign, DEPTH_BONES, DEPTH_SIGN_DEFAULT, type DepthSamples, type DepthSignOptions } from '../src/humanoid/videoguide/depthsign.js';
import { BO, allSeqs, inputFor } from './videoguide-bakeoff.js';
import { bootCI, fmt, fmtCI, mean } from './videoguide-lib.js';
import * as GTS from './videoguide-gt.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const DD = `${BO}/depth`;
mkdirSync(DD, { recursive: true });
const progress = (s: string) => { const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${s}`; writeFileSync(`${DD}/PROGRESS.txt`, line + '\n', { flag: 'a' }); console.log(line); };

// ---------------- export ----------------
async function exportLandmarks() {
  const rows = [];
  for (const s of await allSeqs()) {
    const v = await s.input();
    rows.push({
      name: s.name, kind: s.kind, width: s.width, height: s.height, files: v.files.map((f) => `${process.cwd()}/${f}`),
      image: v.dets.map((d) => (d.image ? d.image.map((l) => [l.x, l.y, l.visibility ?? 1]) : null)),
      bones: DEPTH_BONES.map((b) => [b.a, b.b]),
    });
  }
  writeFileSync(`${DD}/landmarks.json`, JSON.stringify(rows));
  progress(`export: ${rows.length} sequences, ${rows.reduce((a, r) => a + r.files.length, 0)} frames`);
}

export function loadSamples(model: string, seq: string): DepthSamples | undefined {
  const p = `${DD}/raw/${model}/${seq}.json`;
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as DepthSamples) : undefined;
}

// ---------------- GT truth helpers (same as scripts/videoguide-bakeoff.ts) ----------------
function camBasis(view: string) {
  const az = (view === 'front' ? 0 : view === 'side' ? -90 : -35) * (Math.PI / 180);
  const elev = view === 'side' ? 0.05 : 0.12;
  const z = new Vector3(Math.sin(az), elev, Math.cos(az)).normalize();
  const x = new Vector3(0, 1, 0).cross(z).normalize();
  const y = new Vector3().crossVectors(z, x);
  return { to: (v: Vector3) => new Vector3(v.dot(x), v.dot(y), v.dot(z)) };
}
function worldDirs(joints: Record<JointName, [number, number, number]>, yaw: number): Vector3[] {
  const { pos, rot } = fkFull(joints, { x: 0, y: 0, z: 0, yaw });
  return BONE_DEFS.map((b) => (b.to === 'head_up' ? new Vector3(0, 1, 0).applyQuaternion(rot.head) : pos[b.to].clone().sub(pos[b.from]).normalize()));
}

// ---------------- curve: per-bone sign decision accuracy vs confidence (GT) ----------------
/**
 * For each GT frame and limb bone whose true direction points > ~20 deg toward / away from the camera (|z| > 0.35, the
 * harness's rule), compare the depth model's sign decision (and its confidence) and MediaPipe's own sign with the truth.
 * Labels are the track's (its front/back choice, as the harness's "direct" uses), so "MediaPipe" here is the harness's
 * direct depth sign on the same bone-frames.
 */
async function curve() {
  const models = (val('--models', 'v2,vda')!).split(',');
  const TH = [0, 0.5, 1, 1.5, 2, 3, 4, 6];
  const L: string[] = ['# Depth-sign decisions vs GT (per bone, all 14 GT sequences)', '', 'acc = % of decided frames whose sign matches the truth; cov = % of eligible frames decided (confidence >= threshold). MediaPipe = its own world-landmark sign on the same frames (all of them).', ''];
  const boneIdx = (name: string) => BONE_DEFS.findIndex((b) => b.name === name);
  for (const model of models) {
    const rec: Array<{ bone: string; truth: number; mp: number; sign: number; conf: number; seq: string }> = [];
    for (const s of (await allSeqs()).filter((x) => x.kind === 'gt')) {
      const S = loadSamples(model, s.name);
      if (!S) continue;
      const v = (await inputFor('mediapipe', s))!;
      const gtc = GTS.loadTake(s.gt!.take);
      const cam = camBasis(s.gt!.view);
      const r = applyDepthSign(v.dets, S, v.aspect, { mode: 'decide', facing: v.track?.facing, window: Number(val('--window', '1')) });
      const dec = r.decisions;
      r.dets.forEach((d, i) => {
        if (!d.world || !d.image) return;
        const tr = sampleClip(gtc, d.tMs);
        const T = worldDirs(tr.joints as never, tr.root.yaw).map(cam.to);
        for (const b of DEPTH_BONES) {
          if (!b.gt) continue;
          const t = T[boneIdx(b.gt)];
          if (Math.abs(t.z) <= 0.35) continue;
          const dd = dec[i]?.[b.name];
          if (!dd) continue;
          const mpz = -(b.pt(d.world, 'b').z - b.pt(d.world, 'a').z); // ours: +z toward the camera
          rec.push({ bone: b.name, truth: Math.sign(t.z), mp: Math.sign(mpz), sign: dd.sign, conf: dd.conf, seq: s.name });
        }
      });
    }
    writeFileSync(`${DD}/decisions-${model}.json`, JSON.stringify(rec));
    L.push(`## ${model}`, '', `| bone | n | MediaPipe acc | ${TH.map((t) => `conf≥${t} acc / cov`).join(' | ')} |`, `|---|---|---|${TH.map(() => '---').join('|')}|`);
    const groups = [...new Set(rec.map((r) => r.bone)), 'ALL'];
    for (const g of groups) {
      const rs = rec.filter((r) => g === 'ALL' || r.bone === g);
      const mpAcc = mean(rs.map((r) => (r.mp === r.truth ? 1 : 0))) * 100;
      L.push(`| ${g} | ${rs.length} | ${fmt(mpAcc, 0)} | ${TH.map((t) => { const d = rs.filter((r) => r.conf >= t && r.sign !== 0); return `${fmt(mean(d.map((r) => (r.sign === r.truth ? 1 : 0))) * 100, 0)} / ${fmt((d.length / rs.length) * 100, 0)}`; }).join(' | ')} |`);
    }
    // where MediaPipe is wrong: how often does a confident depth decision fix it?
    L.push('', `MediaPipe wrong on ${rec.filter((r) => r.mp !== r.truth).length} of ${rec.length} eligible bone-frames. Of those, decided by depth with conf≥t and right:`, '', `| t | fixes | new errors (MediaPipe right, depth confident and wrong) | net |`, '|---|---|---|---|');
    for (const t of TH) {
      const fix = rec.filter((r) => r.mp !== r.truth && r.conf >= t && r.sign === r.truth).length;
      const brk = rec.filter((r) => r.mp === r.truth && r.conf >= t && r.sign !== 0 && r.sign !== r.truth).length;
      L.push(`| ${t} | ${fix} | ${brk} | ${fix - brk} |`);
    }
    L.push('');
  }
  writeFileSync(`${DD}/curve.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
  progress(`curve: ${models.join(',')} -> ${DD}/curve.md`);
}

// ---------------- apply: MediaPipe-format variants for the bake-off harness ----------------
const LIMBS = ['l_upper_arm', 'r_upper_arm', 'l_forearm', 'r_forearm', 'l_thigh', 'r_thigh', 'l_shin', 'r_shin'];
/** Variant name -> (depth model, options). */
export const VARIANTS: Record<string, { model: string; opts: DepthSignOptions }> = {
  'mp-dsign-v2': { model: 'v2', opts: { mode: 'sign' } },
  'mp-dsign-vda': { model: 'vda', opts: { mode: 'sign' } },
  'mp-dfit-v2': { model: 'v2', opts: { mode: 'fit' } },
  'mp-dfit-vda': { model: 'vda', opts: { mode: 'fit' } },
  // limbs only (trunk keeps MediaPipe's sign)
  'mp-dsign-v2-limbs': { model: 'v2', opts: { mode: 'sign', bones: LIMBS } },
  'mp-dsign-vda-limbs': { model: 'vda', opts: { mode: 'sign', bones: LIMBS } },
  'mp-dfit-v2-limbs': { model: 'v2', opts: { mode: 'fit', bones: LIMBS } },
  'mp-dfit-vda-limbs': { model: 'vda', opts: { mode: 'fit', bones: LIMBS } },
  // fit with one clip scale and a smoothed depth series (temporal consistency)
  'mp-dfit-v2-limbs-ts': { model: 'v2', opts: { mode: 'fit', bones: LIMBS, fitClipK: true, fitSmoothMs: 60 } },
  'mp-dfit-vda-limbs-ts': { model: 'vda', opts: { mode: 'fit', bones: LIMBS, fitClipK: true, fitSmoothMs: 60 } },
  'mp-dfit-v2-limbs-t': { model: 'v2', opts: { mode: 'fit', bones: LIMBS, fitSmoothMs: 60 } },
  'mp-dfit-v2-limbs-k': { model: 'v2', opts: { mode: 'fit', bones: LIMBS, fitClipK: true } },
  // the recommended form (DEPTH_SIGN_DEFAULT): fit, limbs, per-frame scale, depth series smoothed (sigma 200 ms)
  'mp-dsm-v2': { model: 'v2', opts: DEPTH_SIGN_DEFAULT },
  'mp-dsm-vda': { model: 'vda', opts: DEPTH_SIGN_DEFAULT },
  // the map's sign at the 2D foreshortening magnitude
  'mp-dfore-v2-limbs': { model: 'v2', opts: { mode: 'fore', bones: LIMBS } },
  'mp-dfore-vda-limbs': { model: 'vda', opts: { mode: 'fore', bones: LIMBS } },
  'mp-dfore-v2': { model: 'v2', opts: { mode: 'fore' } },
  'mp-dfore-vda': { model: 'vda', opts: { mode: 'fore' } },
};
async function apply() {
  const names = (val('--variants', Object.keys(VARIANTS).join(','))!).split(',');
  const conf = val('--conf');
  for (const s of await allSeqs()) {
    const v = (await inputFor('mediapipe', s))!;
    for (const name of names) {
      const { model, opts } = VARIANTS[name];
      const S = loadSamples(model, s.name);
      if (!S) { console.log(`[apply] ${name} ${s.name}: no samples`); continue; }
      const win = val('--window'), rel = val('--min-rel'), fo = val('--min-fore'), sw = val('--switch'), pr = val('--mp-prior'), fs = val('--fit-smooth-ms');
      const r = applyDepthSign(v.dets, S, v.aspect, { facing: v.track?.facing, ...opts, ...(conf ? { minConf: Number(conf) } : {}), ...(win ? { window: Number(win) } : {}), ...(rel ? { minRel: Number(rel) } : {}), ...(fo ? { minFore: Number(fo) } : {}), ...(sw ? { switchCost: Number(sw) } : {}), ...(pr ? { mpPrior: Number(pr) } : {}), ...(fs ? { fitSmoothMs: Number(fs) } : {}) });
      const out = `${name}${val('--tag', '')}`; // --tag: e.g. a confidence sweep (-c6) without overwriting
      mkdirSync(`${BO}/dets/${out}`, { recursive: true });
      writeFileSync(`${BO}/dets/${out}/${s.name}.json`, JSON.stringify(r.dets satisfies FrameDet[]));
      console.log(`[apply] ${name.padEnd(13)} ${s.name.padEnd(40)} flipped ${fmt(r.stats.flipped * 100, 1)}% of bone-frames, decided ${fmt(r.stats.decided * 100, 0)}%`);
    }
  }
  progress(`apply: ${names.join(',')}${conf ? ` (minConf ${conf})` : ''}`);
}

// ---------------- realism (free judges v1/v2 + Tier 1 on A+L, Commons clips) ----------------
async function realism() {
  const { sampleTrace } = await import('../src/humanoid/sample.js');
  const { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } = await import('../src/humanoid/judge/index.js');
  const { judgeRealism } = await import('../src/humanoid/realism/index.js');
  const { judgeRealismV2 } = await import('../src/humanoid/realism/v2.js');
  const { VIDEO_RETARGET, variantAL, videoMotion } = await import('../src/humanoid/videoguide/pipeline.js');
  const { VIDEO_LAYERS_DEFAULT } = await import('../src/humanoid/videoguide/layers.js');
  const models = ['mediapipe', ...(val('--models', 'mp-dsign-vda')!).split(',')];
  const rows: Array<{ model: string; clip: string; v1: number; v2: number; tier1: number; hard: number }> = [];
  for (const s of (await allSeqs()).filter((x) => x.kind === 'commons')) {
    for (const model of models) {
      const v = await inputFor(model, s);
      if (!v) continue;
      const vi = { ...v, retarget: VIDEO_RETARGET };
      const AL = variantAL(vi, videoMotion(vi), [...VIDEO_LAYERS_DEFAULT]).clip;
      const t1 = runHumanoidChecks(AL, sampleTrace(AL, recommendedSampleCount(AL)));
      let v2 = NaN;
      try { v2 = judgeRealismV2(AL).score; } catch { /* v2 model unavailable */ }
      const r = { model, clip: s.name, v1: judgeRealism(AL).score, v2, tier1: t1.filter((x) => x.pass).length / t1.length, hard: t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).length };
      rows.push(r);
      console.log(`[realism] ${s.name.padEnd(12)} ${model.padEnd(14)} v1 ${fmt(r.v1, 3)} v2 ${fmt(r.v2, 3)} tier1 ${fmt(r.tier1, 2)} hard ${r.hard}`);
    }
  }
  writeFileSync(`${DD}/realism.json`, JSON.stringify(rows, null, 1));
  const L = ['| model | realism v1 | realism v2 | Tier 1 pass | hard fails / clip |', '|---|---|---|---|---|'];
  for (const m of models) { const rs = rows.filter((r) => r.model === m); L.push(`| ${m} | ${fmt(mean(rs.map((r) => r.v1)), 3)} | ${fmt(mean(rs.map((r) => r.v2)), 3)} | ${fmt(mean(rs.map((r) => r.tier1)), 2)} | ${fmt(mean(rs.map((r) => r.hard)), 2)} |`); }
  L.push('', '| model | Δ v1 vs MediaPipe [CI] | Δ v2 | Δ Tier 1 | Δ hard fails / clip |', '|---|---|---|---|---|');
  for (const m of models.slice(1)) {
    const d = (k: 'v1' | 'v2' | 'tier1' | 'hard') => rows.filter((r) => r.model === m).map((r) => r[k] - rows.find((x) => x.model === 'mediapipe' && x.clip === r.clip)![k]);
    L.push(`| ${m} | ${(['v1', 'v2', 'tier1', 'hard'] as const).map((k) => `${fmt(mean(d(k)), k === 'hard' || k === 'tier1' ? 2 : 3)} ${fmtCI(bootCI(d(k)), k === 'hard' || k === 'tier1' ? 2 : 3)}`).join(' | ')} |`);
  }
  writeFileSync(`${DD}/realism.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
  progress(`realism: ${models.join(',')}`);
}

// ---------------- oracle: the GT sign through the same code (upper bound of the method) ----------------
async function oracle() {
  const boneIdx = (name: string) => BONE_DEFS.findIndex((b) => b.name === name);
  for (const s of (await allSeqs()).filter((x) => x.kind === 'gt')) {
    const v = (await inputFor('mediapipe', s))!;
    const S = loadSamples('v2', s.name)!;
    const gtc = GTS.loadTake(s.gt!.take);
    const cam = camBasis(s.gt!.view);
    const truth = v.dets.map((d) => { const tr = sampleClip(gtc, d.tMs); return worldDirs(tr.joints as never, tr.root.yaw).map(cam.to); });
    const override = truth.map((T) => Object.fromEntries(DEPTH_BONES.filter((b) => b.gt).map((b) => { const z = T[boneIdx(b.gt!)].z; return [b.name, { sign: Math.sign(z), conf: 99, slope: z }]; })));
    for (const [name, mode] of [['mp-oracle-sign', 'sign'], ['mp-oracle-fore', 'fore']] as const) {
      const r = applyDepthSign(v.dets, S, v.aspect, { mode, facing: v.track?.facing, bones: LIMBS, override });
      mkdirSync(`${BO}/dets/${name}`, { recursive: true });
      writeFileSync(`${BO}/dets/${name}/${s.name}.json`, JSON.stringify(r.dets));
    }
  }
  progress('oracle: mp-oracle-sign, mp-oracle-fore (GT limb signs; evaluation upper bound)');
}

const main = { export: exportLandmarks, curve, apply, realism, oracle }[cmd as 'export'];
if (/videoguide-depthsign\.ts$/.test(process.argv[1] ?? '')) {
  if (!main) { console.log('usage: export | curve | apply | realism'); process.exit(1); }
  Promise.resolve().then(main).catch((e) => { console.error(e); progress(`FAILED ${cmd}: ${(e as Error).message}`); process.exit(1); });
}
export type { MpLandmark };
