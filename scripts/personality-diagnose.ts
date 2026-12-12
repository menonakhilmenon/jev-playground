// Personality pass, diagnosis (offline, no API): style features of the real mocap vs the generated clips of a
// decisions file on the eval20 set, plus decision-level statistics (easing picks, twinned arm poses, neutral heads).
// Usage: npx tsx scripts/personality-diagnose.ts [decisions.json=data/quality/decisions-script.json] [--json out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { compileClip } from '../src/humanoid/compile.js';
import { styleFeatures, type StyleFeatures } from '../src/humanoid/personality/features.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const path = args.find((a) => !a.startsWith('--') && a.endsWith('.json') && args[args.indexOf(a) - 1] !== '--json') ?? 'data/quality/decisions-script.json';
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
const evalSet = JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string; prompt: string }[] };
const entries = JSON.parse(readFileSync(path, 'utf8')).entries as Record<string, { decision: SequenceDecision }>;

const rows: { id: string; real: StyleFeatures; gen: StyleFeatures }[] = [];
let beats = 0, overshoot = 0, twinned = 0, bothArms = 0, neutralHead = 0, uprightSpine = 0;
const easings: Record<string, number> = {};
for (const it of evalSet.items) {
  const e = entries[it.id];
  if (!e) continue;
  const real = JSON.parse(readFileSync(`out/mocap/clips/${it.id}.json`, 'utf8')) as HumanoidClip;
  rows.push({ id: it.id, real: styleFeatures(real), gen: styleFeatures(compileClip(e.decision)) });
  for (const b of e.decision.beats) {
    beats++;
    easings[b.easing] = (easings[b.easing] ?? 0) + 1;
    if (b.easing === 'anticipate_overshoot') overshoot++;
    const la = b.active?.left_arm !== false && b.poses.left_arm !== 'rest';
    const ra = b.active?.right_arm !== false && b.poses.right_arm !== 'rest';
    if (la && ra) { bothArms++; if (b.poses.left_arm === b.poses.right_arm) twinned++; }
    if (b.active?.head === false || b.poses.head === 'neutral') neutralHead++;
    if (b.active?.spine === false || b.poses.spine === 'upright') uprightSpine++;
  }
}

const keys = Object.keys(rows[0].gen) as (keyof StyleFeatures)[];
const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN;
};
const sd = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  const m = avg(v);
  return Math.sqrt(avg(v.map((x) => (x - m) ** 2)));
};
console.log(`decisions: ${path} (${rows.length} prompts, ${beats} beats)`);
console.log(`easing picks: ${JSON.stringify(easings)}; overshoot ${overshoot}/${beats}`);
console.log(`beats with both arms posed: ${bothArms}, of which identical (twinned) poses: ${twinned}`);
console.log(`beats with neutral/held head: ${neutralHead}/${beats}; upright/held spine: ${uprightSpine}/${beats}`);
console.log('\nfeature                 real mean (sd across prompts)   gen mean (sd across prompts)');
for (const k of keys) {
  const r = rows.map((x) => x.real[k] as number | null), g = rows.map((x) => x.gen[k] as number | null);
  console.log(`${k.padEnd(22)} ${avg(r).toFixed(3).padStart(9)} (${sd(r).toFixed(3)})          ${avg(g).toFixed(3).padStart(9)} (${sd(g).toFixed(3)})`);
}
const waves = rows.filter((r) => /bye|wav/.test(r.id));
console.log('\nwave prompts: wrist above shoulder (m), real vs gen');
for (const w of waves) console.log(`  ${w.id.padEnd(32)} ${w.real.wristAboveShoulder.toFixed(2).padStart(6)} ${w.gen.wristAboveShoulder.toFixed(2).padStart(6)}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ path, easings, overshoot, beats, bothArms, twinned, neutralHead, uprightSpine, rows }, null, 1));
