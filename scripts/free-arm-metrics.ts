// Free-arm metrics (docs/gen-bench.md "Free arm"): how the supporting arm sits against the body, real takes against
// generic clips. Aggregates only.
//
//   npx tsx scripts/free-arm-metrics.ts --real
//       the motionlib takes' free arms (the arm that is not the segment's working hand; both on idle segments),
//       planted / stepping atomic segments, every 3rd frame, by shape (judge/freearm.ts armShapeOf)
//   npx tsx scripts/free-arm-metrics.ts --labels q13-h1,heldout-q8off [--env-a '{"HUMANOID_FOREARM_FIT":"0"}'] [--env-b '{}']
//       the bench decisions' generic clips compiled with each env, sampled every 66 ms; the arm that is not the beat's
//       dominant hand, by the words of its line and its shape (armWordsOf / armShapeOf)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { freeArmMeasures, armShapeOf, armWordsOf, type FreeArmM } from '../src/humanoid/judge/freearm.js';
import { JOINTS, type Euler, type JointName, type SequenceDecision } from '../src/humanoid/types.js';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { sampleClip } from '../src/humanoid/sample.js';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
const share = (g: FreeArmM[], f: (m: FreeArmM) => boolean) => (g.length ? g.filter(f).length / g.length : 0).toFixed(2);

function table(title: string, groups: Map<string, FreeArmM[]>, min = 30): void {
  console.log(`\n### ${title}\n`);
  console.log('| class | n | clear p10 / p50 / p90 (cm) | hand side p50 / p90 (cm) | hand fwd p50 (cm) | forearm out p50 / p90 | forearm up p50 | elbow out p50 (cm) | wrist bend p50 / p90 | dev past 20 deg | palm up p50 | out > 0.04 | side > 25 cm |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [k, g] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    if (g.length < min) continue;
    const v = (f: (m: FreeArmM) => number, p: number, s = 100) => (q(g.map(f), p) * s).toFixed(0);
    const w = (f: (m: FreeArmM) => number, p: number) => q(g.map(f), p).toFixed(2);
    console.log(`| ${k} | ${g.length} | ${v((m) => m.clear, 0.1)} / ${v((m) => m.clear, 0.5)} / ${v((m) => m.clear, 0.9)} | ${v((m) => m.handSide, 0.5)} / ${v((m) => m.handSide, 0.9)} | ${v((m) => m.handFwd, 0.5)} | ${w((m) => m.fore.out, 0.5)} / ${w((m) => m.fore.out, 0.9)} | ${w((m) => m.fore.up, 0.5)} | ${v((m) => m.elbowOut, 0.5)} | ${v((m) => m.bend, 0.5, 1)} / ${v((m) => m.bend, 0.9, 1)} | ${share(g, (m) => Math.abs(m.dev) > 20)} | ${w((m) => m.palmUp, 0.5)} | ${share(g, (m) => m.fore.out > 0.04)} | ${share(g, (m) => m.handSide > 0.25)} |`);
  }
}
const push = (g: Map<string, FreeArmM[]>, k: string, m: FreeArmM) => { if (!g.has(k)) g.set(k, []); g.get(k)!.push(m); };

if (process.argv.includes('--real')) {
  const idx = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { segments: { clip: string; kind: string; contact: string; hand: string; startFrame: number; endFrame: number }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString()) as Record<string, { start: number; frames: number[][] }>;
  const free = new Map<string, FreeArmM[]>(), all = new Map<string, FreeArmM[]>();
  for (const sg of idx.segments) {
    if (sg.kind !== 'atomic' || !['planted', 'stepping'].includes(sg.contact)) continue;
    const tr = tracks[sg.clip]; if (!tr) continue;
    const sides: ('l' | 'r')[] = sg.hand === 'left' ? ['r'] : sg.hand === 'right' ? ['l'] : sg.hand === 'none' ? ['l', 'r'] : [];
    for (let fi = sg.startFrame; fi <= sg.endFrame; fi += 3) {
      const fr = tr.frames[fi - tr.start]; if (!fr) continue;
      const joints = {} as Record<JointName, Euler>;
      JOINTS.forEach((j, k) => { joints[j] = [fr[k * 3], fr[k * 3 + 1], fr[k * 3 + 2]]; });
      const n = JOINTS.length * 3;
      const m = freeArmMeasures(joints, { x: fr[n], y: fr[n + 1], z: fr[n + 2], yaw: fr[n + 3] });
      for (const s of ['l', 'r'] as const) { push(all, armShapeOf(m[s]), m[s]); if (sides.includes(s)) push(free, armShapeOf(m[s]), m[s]); }
    }
  }
  table('real, free arms (motionlib)', free);
  table('real, every arm (motionlib)', all);
} else {
  const labels = (arg('--labels') ?? '').split(',').filter(Boolean);
  const envs: [string, Record<string, string>][] = [['A', JSON.parse(arg('--env-a') ?? '{}')], ...(arg('--env-b') ? [['B', JSON.parse(arg('--env-b')!)] as [string, Record<string, string>]] : [])];
  const files = labels.flatMap((l) => { const d = join('out/bench', l, 'decisions'); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => join(d, f)) : []; });
  for (const [name, env] of envs) {
    const prev: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(env)) { prev[k] = process.env[k]; process.env[k] = v; }
    const byWords = new Map<string, FreeArmM[]>();
    let clips = 0;
    for (const file of files) {
      let d: SequenceDecision; let clip: ReturnType<typeof compileWithEdits>;
      try { d = JSON.parse(readFileSync(file, 'utf8')); if (!d.plan?.script?.beats || (d.plan as { staged?: unknown }).staged) continue; clip = compileWithEdits(d); } catch { continue; }
      if ((clip as { recorded?: unknown }).recorded) continue;
      clips++;
      const script = d.plan.script!.beats;
      for (let t = 0; t <= clip.durationMs; t += 66) {
        let bi = -1; for (const k of clip.keys) if (k.tMs <= t && k.beatIndex >= 0) bi = k.beatIndex;
        const b = script[bi]; if (!b) continue;
        const s = sampleClip(clip, t);
        if (s.root.y < -0.15) continue;
        const m = freeArmMeasures(s.joints, s.root);
        for (const sd of ['l', 'r'] as const) {
          const dom = b.dominantHand;
          if (dom === 'both' || dom === (sd === 'l' ? 'left' : 'right')) continue;
          const line = (b.body as Record<string, string | undefined> | undefined)?.[sd === 'l' ? 'left_arm' : 'right_arm'] ?? '';
          push(byWords, `${armWordsOf(line)} / ${armShapeOf(m[sd])}`, m[sd]);
        }
      }
    }
    table(`${name} ${JSON.stringify(env)}: ${clips} generic clips, free arms by words / shape`, byWords, 100);
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
process.exit(0);
