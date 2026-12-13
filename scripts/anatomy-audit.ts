// Anatomy audit (docs/anatomy.md), no network: how many poses / clips leave the human joint ranges.
//  - library: every library pose composed on the neutral body, raw (no projection)
//  - cards: every move card key pose that carries reviewed joints
//  - circles: the overhead-circle arm at 32 phases per size
//  - clips: every recorded decision in data/quality/decisions-*.json compiled and sampled at 30 fps; a frame counts
//    when a structural joint (shoulder, elbow, hip, knee, trunk, neck) is > TOL deg out of range, in the frames the
//    viewer sees (after the sampler's projection) and before it (raw)
// Usage: npx tsx scripts/anatomy-audit.ts [--json out/anatomy/audit.json]
// "Before" numbers: HUMANOID_ANATOMY=0 npx tsx scripts/anatomy-audit.ts (compile and sampler without projection).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { compileClip, composePose, poseMeta } from '../src/humanoid/index.js';
import { addCycles } from '../src/humanoid/compile.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { getPose, PART_JOINTS } from '../src/humanoid/poses.js';
import { CardStore } from '../src/humanoid/anchor/store.js';
import { overheadCircleArm } from '../src/humanoid/cycles.js';
import { ANATOMY, jointViolations } from '../src/humanoid/anatomy/feasible.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { BODY_PARTS, type SequenceDecision } from '../src/humanoid/types.js';
import type { JointPose } from '../src/humanoid/skeleton.js';

const TOL = 8;
const STRUCT = /shoulder|elbow|hip|knee|spine|chest|neck|head/;
const bad = (j: JointPose, tol = TOL) => jointViolations(j, tol).filter((v) => STRUCT.test(v.joint));
const args = process.argv.slice(2);
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
const out: Record<string, unknown> = { anatomy: ANATOMY.enabled, tolDeg: TOL };

// ---- library
const base = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }).joints;
const lib: string[] = [];
let nLib = 0;
for (const m of poseMeta()) {
  const p = getPose(m.part, m.name);
  if (!p) continue;
  nLib++;
  // the pose and its oscillation as compile plays it (compile.ts addCycles), 24 samples over the longest period
  const at = (tMs: number) => addCycles({ ...base, ...p.joints } as JointPose, p.cycle ?? [], tMs);
  const period = Math.max(0, ...(p.cycle ?? []).map((c) => c.periodMs));
  const frames = p.cycle?.length ? Array.from({ length: 24 }, (_, i) => at((i / 24) * period)) : [{ ...base, ...p.joints } as JointPose];
  for (const [i, fj] of frames.entries()) {
    const j = { ...base, ...fj } as JointPose;
    const v = jointViolations(j, 1).filter((x) => (PART_JOINTS[m.part] as readonly string[]).includes(x.joint));
    if (v.length) { lib.push(`${m.name}${p.cycle?.length ? ` (cycle t=${i}/24)` : ''}: ${v.map((x) => `${x.joint} ${x.excess.toFixed(1)} (${x.msg})`).join('; ')}`); break; }
  }
}
out.library = { poses: nLib, violators: lib.length, list: lib };

// ---- cards
const store = new CardStore();
const cards: string[] = [];
let nCard = 0;
for (const f of readdirSync('data/anchor/cards').filter((x) => x.endsWith('.json') && !x.startsWith('_'))) {
  const c = store.get(f.replace(/\.json$/, ''));
  for (const k of c?.keyPoses ?? []) {
    if (!k.joints) continue;
    nCard++;
    const j = { ...base } as JointPose;
    for (const part of BODY_PARTS) Object.assign(j, k.joints[part] ?? {});
    const v = jointViolations(j, 1);
    if (v.length) cards.push(`${c!.id}/${k.id}: ${v.map((x) => `${x.joint} ${x.excess.toFixed(1)}`).join('; ')}`);
  }
}
out.cards = { reviewedKeyPoses: nCard, violators: cards.length, list: cards };

// ---- circles
const circ: string[] = [];
for (const size of ['small', 'medium', 'big'] as const) {
  for (let k = 0; k < 32; k++) {
    const v = jointViolations({ ...base, ...overheadCircleArm('right_arm', k / 32, size) } as JointPose, 1);
    if (v.length) circ.push(`${size} ${k}/32: ${v.map((x) => `${x.joint} ${x.excess.toFixed(1)}`).join('; ')}`);
  }
}
out.circles = { phases: 96, violators: circ.length, list: circ.slice(0, 12) };

// ---- clips
const clips = { files: 0, clips: 0, failedCompile: 0, frames: 0, framesShown: 0, framesRaw: 0, clipsShown: 0, clipsRaw: 0, worst: [] as string[] };
for (const f of readdirSync('data/quality').filter((x) => /^decisions.*\.json$/.test(x))) {
  const entries = JSON.parse(readFileSync(`data/quality/${f}`, 'utf8')).entries as Record<string, { decision: SequenceDecision }> | undefined;
  if (!entries) continue;
  clips.files++;
  for (const [id, e] of Object.entries(entries)) {
    if (!e?.decision?.beats) continue;
    for (const b of e.decision.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
    let clip;
    try { clip = compileClip(e.decision); } catch { clips.failedCompile++; continue; }
    clips.clips++;
    let shown = 0, raw = 0, worst = 0, worstMsg = '';
    for (let t = 0; t <= clip.durationMs; t += 33) {
      clips.frames++;
      const s = sampleClip(clip, t);
      const vs = bad(s.joints);
      if (vs.length) { shown++; for (const v of vs) if (v.excess > worst) { worst = v.excess; worstMsg = `${t}ms ${v.msg}`; } }
      if (bad(sampleClip(clip, t, { anatomy: false }).joints).length) raw++;
    }
    clips.framesShown += shown;
    clips.framesRaw += raw;
    if (shown) { clips.clipsShown++; clips.worst.push(`${f.replace(/^decisions-?|\.json$/g, '') || 'decisions'}/${id}: ${shown} frames, worst ${worst.toFixed(0)} deg (${worstMsg})`); }
    if (raw) clips.clipsRaw++;
  }
}
clips.worst = clips.worst.sort((a, b) => Number(/: (\d+) frames/.exec(b)![1]) - Number(/: (\d+) frames/.exec(a)![1])).slice(0, 15);
out.clips = clips;

console.log(JSON.stringify(out, null, 1));
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(out, null, 1));
