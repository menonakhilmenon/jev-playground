// Judge meta-benchmark library (CLI: scripts/judge-bench.ts; docs/judges.md): known-answer clip pairs, every judge measured per category.
//
//   npx tsx scripts/judge-bench.ts build                      # data/judgebench/bench.json + clips/decisions (offline)
//   npx tsx scripts/judge-bench.ts render [--set bench]       # sheets + evidence boards -> out/judgebench/img (browser)
//   npx tsx scripts/judge-bench.ts run <judge,...> [--set bench] [--yes] [--conc 8]
//   npx tsx scripts/judge-bench.ts report                     # data/judgebench/report.{md,json}
//   npx tsx scripts/judge-bench.ts history-build              # data/judgebench/history.json (past decisions to re-judge)
//   npx tsx scripts/judge-bench.ts history-report             # data/judgebench/history-report.{md,json}
//
// Judges (per clip): tier1, realism1, realism2, scorecard, tier2, tier3, moveref, vdec (Decisions API on the rendered
// evidence board), vdec_stick (same on the browser-free stick board). Per pair (both presentation orders):
// sheetpair (the old contact-sheet VLM pairwise, gpt-5.5), vpair (evidence boards, gpt-5.5), vpair_astra
// (evidence boards, gpt-6.3-astra). Derived: reward_old, combined (src/humanoid/judge/combined.ts).
// Paid results are cached by clip hash under out/judgebench/cache/ and never re-bought.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import type { ClipTrack, MotionLibIndex } from '../src/humanoid/motionlib/types.js';
// Engine modules are loaded lazily (another agent edits the engine concurrently; report/run must not depend on it
// compiling): build-time transforms come from degrade.ts, judge-time sampling from sample.ts.
type Degrade = typeof import('../src/humanoid/judge/degrade.js');
let D: Degrade;
let compileClipDetailed: typeof import('../src/humanoid/compile.js').compileClipDetailed;
let decodeFrame: typeof import('../src/humanoid/motionlib/track.js').decodeFrame;
async function engine() {
  D ??= await import('../src/humanoid/judge/degrade.js');
  compileClipDetailed ??= (await import('../src/humanoid/compile.js')).compileClipDetailed;
  decodeFrame ??= (await import('../src/humanoid/motionlib/track.js')).decodeFrame;
}
const sampleTrace = (c: HumanoidClip, n: number) => sampler!(c, n);
let sampler: typeof import('../src/humanoid/sample.js').sampleTrace | undefined;
async function initSampler() { sampler ??= (await import('../src/humanoid/sample.js')).sampleTrace; }
import { BENCH_CATEGORIES, coin, judgeAccuracy, normPrompt, scalarVerdict, type Axis, type BenchCategory, type BenchClipMeta, type BenchPair, type BenchSet, type Verdict } from '../src/humanoid/judge/bench.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const DATA = 'data/judgebench';
const OUT = 'out/judgebench';
mkdirSync(DATA, { recursive: true });
mkdirSync(`${OUT}/img`, { recursive: true });
mkdirSync(`${OUT}/cache`, { recursive: true });

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const hashOf = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 12);
/** Same normalisation as realism/v2.ts realismGroupKey (out-of-fold scoring needs the exact key). */
const groupGen = (prompt: string) => `prompt:${prompt.toLowerCase().replace(/\s+/g, ' ').trim()}`;

// ------------------------------------------------------------------------------------------------------------
// clip sources
// ------------------------------------------------------------------------------------------------------------

type Entries = Record<string, { prompt: string; decision: SequenceDecision }>;
const entriesOf = (p: string): Entries => (readJson<{ entries: Entries }>(p)).entries;

let lib: { index: MotionLibIndex; tracks: Record<string, ClipTrack> } | undefined;
function motionlib() {
  return (lib ??= { index: readJson<MotionLibIndex>('data/motionlib/index.json'), tracks: JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8')) });
}
const performerOf = (take: string) => motionlib().index.clips.find((c) => c.id === take)?.performer ?? `unknown:${take}`;
const labelOf = (take: string) => motionlib().index.clips.find((c) => c.id === take)?.label;

/** A motionlib take (30 fps track) as a clip, optionally a [t0, t1] window (ms). */
function takeClip(take: string, prompt: string, t0 = 0, t1?: number): HumanoidClip {
  const tr = motionlib().tracks[take];
  if (!tr) throw new Error(`no track ${take}`);
  const keys = tr.frames.map((a: number[], k: number) => {
    const f = decodeFrame(a);
    return { tMs: Math.round((k * 1000) / tr.fps), beatIndex: 0, joints: f.joints, root: f.root, easing: 'linear', kind: 'pose' as const };
  }).filter((k: { tMs: number }, i: number, xs: Array<{ tMs: number }>) => i === 0 || k.tMs > xs[i - 1].tMs);
  const full: HumanoidClip = { id: take, prompt, durationMs: keys[keys.length - 1].tMs, keys };
  return t1 !== undefined || t0 > 0 ? { ...D.trimClip(full, t0, Math.min(t1 ?? full.durationMs, full.durationMs)), id: `${take}@${t0}`, prompt } : full;
}
/** Catalog real clip (out/mocap/clips), as the scorecard and old evals used it. */
const catalogClip = (id: string, prompt: string): HumanoidClip => ({ ...readJson<HumanoidClip>(`out/mocap/clips/${id}.json`), prompt, recorded: true });
const genClip = (d: SequenceDecision, id: string, opts: { noSegments?: boolean } = {}): HumanoidClip => ({ ...D.bakeClip(compileClipDetailed(d, opts).clip), id, prompt: d.prompt });

// ------------------------------------------------------------------------------------------------------------
// build
// ------------------------------------------------------------------------------------------------------------

interface Store { clips: Record<string, HumanoidClip>; decisions: Record<string, SequenceDecision>; meta: Record<string, BenchClipMeta>; pairs: BenchPair[] }
function newStore(): Store { return { clips: {}, decisions: {}, meta: {}, pairs: [] }; }

function addClip(s: Store, key: string, clip: HumanoidClip, m: Omit<BenchClipMeta, 'key' | 'hash' | 'prompt'> & { prompt?: string }, decision?: SequenceDecision) {
  if (s.clips[key]) return key;
  const c = { ...clip, id: key };
  s.clips[key] = c;
  if (decision) s.decisions[key] = decision;
  s.meta[key] = { key, prompt: m.prompt ?? clip.prompt, ...m, hash: hashOf(c.keys.map((k) => [k.tMs, k.root, k.joints])) } as BenchClipMeta;
  return key;
}
/** Adds a pair with a stable random a/b placement; `good` is the expected winner. */
function addPair(s: Store, p: { id: string; cat: BenchCategory; sub: string; prompt: string; good: string; bad: string; axis: Axis; note?: string }) {
  const flip = coin(p.id);
  s.pairs.push({ id: p.id, cat: p.cat, sub: p.sub, prompt: p.prompt, a: flip ? p.bad : p.good, b: flip ? p.good : p.bad, expected: flip ? 'b' : 'a', axis: p.axis, ...(p.note ? { note: p.note } : {}) });
}

// (b) real takes outside the old realism model's training catalog; prompts written from the take descriptions.
const NATURAL_TAKES: Array<[string, string, number, number]> = [
  ['cmu_141_16_wave', 'Waves hello', 0, 2500],
  ['cmu_141_21_shrug', 'Shrugs', 0, 2200],
  ['cmu_141_26_curtsey', 'Curtsies', 0, 3300],
  ['cmu_139_25_give_directions', 'Gives someone directions', 0, 5500],
  ['cmu_79_36_phone', 'Answers the phone', 0, 4300],
  ['cmu_79_38_drink', 'Drinks a glass of water', 0, 4500],
  ['cmu_79_28_put_on_hat', 'Puts on a cap', 0, 3400],
  ['cmu_141_13_stretch', 'Stretches and yawns', 0, 3000],
  ['cmu_141_12_dance', 'Dances the twist', 0, 4700],
  ['cmu_63_01_golf', 'Swings a golf club', 0, 3700],
  ['cmu_142_06_walk', 'Walks forward happily', 0, 4400],
  ['cmu_137_24_walk', 'Walks forward gracefully', 0, 4400],
  ['cmu_139_02_idle', 'Waits, shifting weight', 0, 5500],
  ['cmu_141_27_mope', 'Mopes', 0, 4600],
];
const NATURAL_DEGRADE: Array<[string, (c: HumanoidClip, seed: number) => HumanoidClip, string]> = [
  ['frozen', (c, s) => D.frozenClip(c, s), 'frozen segments (1-3 dead holds of 0.4-1.2 s inserted)'],
  ['lockstep', (c, s) => D.lockstepClip(c, s), 'lockstep timing (every joint on one progress curve between extremes)'],
  ['jitter', (c, s) => D.jitterClip(c, 2.5, s), 'per-frame joint jitter (sigma 2.5 deg)'],
  ['footslide', (c) => D.footSlideClip(c), 'foot sliding (root drifts +-0.28 m sideways and 0.1 m/s forward, legs unchanged)'],
  ['slow', (c) => D.slowClip(c, 2), 'played at half speed'],
  ['fast', (c) => D.fastClip(c, 2), 'played at double speed'],
  ['posed', (c, s) => D.posedKeysClip(c, s), 'posed-only: its 4-8 extreme poses re-interpolated with our easing curves'],
];
// (b) prompt axis: hand-specific takes, mirrored and arm-swapped.
const HAND_TAKES: Array<{ take: string; prompt: string; t0: number; t1?: number; catalog?: boolean }> = [
  { take: 'cmu_141_16_wave', prompt: 'Waves hello with the right hand', t0: 0, t1: 2500 },
  { take: 'cmu_79_36_phone', prompt: 'Answers the phone with the right hand', t0: 0, t1: 4300 },
  { take: 'cmu_79_38_drink', prompt: 'Drinks a glass of water with the right hand', t0: 0, t1: 4500 },
  { take: 'cmu_79_28_put_on_hat', prompt: 'Puts on a cap with the left hand', t0: 0, t1: 3400 },
  { take: 'cmu_141_22_high_five', prompt: 'Gives a high five with the right hand', t0: 0 },
  { take: 'bandai_wave-right-hand_normal', prompt: 'Waves with the right hand', t0: 0, catalog: true },
  { take: 'bandai_raise-up-right-hand_normal', prompt: 'Raises the right hand', t0: 0, catalog: true },
];
// (c) missing beat: quality-mode scripts (out/script-iter/r9) of multi-action prompts, the beat that performs a named action.
const DROP_BEAT: Array<[string, number]> = [
  ['x_spot_friend', 2], ['x_cheer_bow', 4], ['x_pick_inspect', 1], ['x_cocky_athlete', 2], ['x_walk_point', 3], ['x_knock_wait', 1],
  ['cmu_143_18_sit_getup', 3], ['cmu_113_23_stretch_yawn', 1], ['x_turn_walk_away', 1], ['bandai_kick_normal', 2], ['bandai_call_normal', 2],
];

async function build() {
  await engine();
  const s = newStore();
  const catalog = readJson<Array<{ id: string; prompt: string; label: string }>>('data/mocap/catalog.json');
  const catById = new Map(catalog.map((c) => [c.id, c]));
  const lively20 = entriesOf('data/quality/decisions-lively.json');
  const livelyBroad = entriesOf('out/blandness/decisions-broad-lively.json');

  // ---- (a) real mocap vs our generated clip (current pipeline: lively decisions), naturalness
  const aIds = [...Object.keys(lively20), ...Object.keys(livelyBroad).filter((id) => !id.startsWith('rep_') && catById.has(id)).slice(0, 30)];
  for (const id of aIds) {
    const e = lively20[id] ?? livelyBroad[id];
    const cat = catById.get(id);
    if (!cat || !existsSync(`out/mocap/clips/${id}.json`)) continue;
    const real = addClip(s, `real:${id}`, catalogClip(id, e.prompt), { kind: 'real', recipe: `mocap ${id} (catalog)`, group: `perf:${performerOf(id)}`, label: cat.label, take: id });
    const gen = addClip(s, `gen:${id}`, genClip(e.decision, `gen:${id}`), { kind: 'gen', recipe: `lively ${lively20[id] ? 'eval20' : 'broad'} ${id}`, group: groupGen(e.prompt), label: cat.label }, e.decision);
    addPair(s, { id: `a:${id}`, cat: 'a', sub: lively20[id] ? 'eval20' : 'broad', prompt: e.prompt, good: real, bad: gen, axis: 'natural' });
  }

  // ---- (b) real vs degraded copies of itself
  for (const [take, prompt, t0, t1] of NATURAL_TAKES) {
    const base = takeClip(take, prompt, t0, t1);
    const g = `perf:${performerOf(take)}`;
    const real = addClip(s, `real:${take}`, base, { kind: 'real', recipe: `mocap ${take} ${t0}-${t1}`, group: g, label: labelOf(take), take });
    for (const [sub, fn, note] of NATURAL_DEGRADE) {
      const d = addClip(s, `deg:${take}:${sub}`, fn(base, D.seedOf(`${take}:${sub}`)), { kind: 'degraded', recipe: `mocap ${take} ~${sub}`, group: g, label: labelOf(take), take });
      addPair(s, { id: `b:${take}:${sub}`, cat: 'b', sub, prompt, good: real, bad: d, axis: 'natural', note });
    }
  }
  for (const h of HAND_TAKES) {
    const base = h.catalog ? catalogClip(h.take, h.prompt) : takeClip(h.take, h.prompt, h.t0, h.t1);
    const g = `perf:${performerOf(h.take)}`;
    const real = addClip(s, `realh:${h.take}`, { ...base, prompt: h.prompt }, { kind: 'real', recipe: `mocap ${h.take}`, group: g, label: labelOf(h.take), take: h.take });
    const mir = addClip(s, `deg:${h.take}:mirror`, { ...D.mirrorClip(base), prompt: h.prompt }, { kind: 'degraded', recipe: `mocap ${h.take} ~mirror`, group: g, label: labelOf(h.take), take: h.take });
    const sw = addClip(s, `deg:${h.take}:swaparms`, { ...D.swapArmsClip(base), prompt: h.prompt }, { kind: 'degraded', recipe: `mocap ${h.take} ~swaparms`, group: g, label: labelOf(h.take), take: h.take });
    addPair(s, { id: `b:${h.take}:mirror`, cat: 'b', sub: 'mirror', prompt: h.prompt, good: real, bad: mir, axis: 'prompt', note: 'mirrored: the other hand does it' });
    addPair(s, { id: `b:${h.take}:swaparms`, cat: 'b', sub: 'wrong_limb', prompt: h.prompt, good: real, bad: sw, axis: 'prompt', note: 'arms trade motions: the other arm does it' });
  }

  // ---- (c) our clip vs broken copies
  for (const [id, e] of Object.entries(lively20)) {
    const cat = catById.get(id);
    const g = groupGen(e.prompt);
    const gen = addClip(s, `gen:${id}`, genClip(e.decision, `gen:${id}`), { kind: 'gen', recipe: `lively eval20 ${id}`, group: g, label: cat?.label }, e.decision);
    const base = s.clips[gen];
    const fr = addClip(s, `brk:${id}:frozen`, D.frozenClip(base, D.seedOf(id)), { kind: 'broken', recipe: `lively ${id} ~frozen`, group: g, label: cat?.label }, e.decision);
    addPair(s, { id: `c:${id}:frozen`, cat: 'c', sub: 'frozen', prompt: e.prompt, good: gen, bad: fr, axis: 'natural', note: 'dead holds inserted' });
    const tp = addClip(s, `brk:${id}:teleport`, D.teleportClip(base, 0.45, 0.6), { kind: 'broken', recipe: `lively ${id} ~teleport`, group: g, label: cat?.label }, e.decision);
    addPair(s, { id: `c:${id}:teleport`, cat: 'c', sub: 'teleport', prompt: e.prompt, good: gen, bad: tp, axis: 'natural', note: 'root pops 0.6 m sideways mid-clip' });
    const wd = D.wrongPoseDecision(e.decision);
    if (wd) {
      try {
        const wp = addClip(s, `brk:${id}:wrongpose`, genClip(wd, `brk:${id}:wrongpose`), { kind: 'broken', recipe: `lively ${id} with every salient pose replaced`, group: g, label: cat?.label }, wd);
        addPair(s, { id: `c:${id}:wrongpose`, cat: 'c', sub: 'wrong_pose', prompt: e.prompt, good: gen, bad: wp, axis: 'prompt', note: 'salient poses replaced (wave -> cross_chest, bow -> proud_chest, sit -> stand, ...)' });
      } catch (err) { console.warn(`[build] wrongpose ${id}: ${(err as Error).message}`); }
    }
    if (/\b(left|right)\b/i.test(e.prompt)) {
      const wh = addClip(s, `brk:${id}:mirror`, { ...D.mirrorClip(base), prompt: e.prompt }, { kind: 'broken', recipe: `lively ${id} ~mirror`, group: g, label: cat?.label }, e.decision);
      addPair(s, { id: `c:${id}:wronghand`, cat: 'c', sub: 'wrong_hand', prompt: e.prompt, good: gen, bad: wh, axis: 'prompt', note: 'mirrored: the other hand' });
    }
  }
  for (const [id, e] of Object.entries(livelyBroad)) {
    if (!/\b(left|right)\b/i.test(e.prompt) || id.startsWith('rep_')) continue;
    const g = groupGen(e.prompt);
    const gen = addClip(s, `gen:${id}`, genClip(e.decision, `gen:${id}`), { kind: 'gen', recipe: `lively broad ${id}`, group: g, label: catById.get(id)?.label }, e.decision);
    const wh = addClip(s, `brk:${id}:mirror`, { ...D.mirrorClip(s.clips[gen]), prompt: e.prompt }, { kind: 'broken', recipe: `lively ${id} ~mirror`, group: g }, e.decision);
    addPair(s, { id: `c:${id}:wronghand`, cat: 'c', sub: 'wrong_hand', prompt: e.prompt, good: gen, bad: wh, axis: 'prompt', note: 'mirrored: the other hand' });
  }
  const r9 = readJson<{ entries: Entries }>('out/script-iter/r9/decisions.json').entries;
  for (const [id, k] of DROP_BEAT) {
    const e = r9[id];
    if (!e) continue;
    const d2 = D.dropBeatDecision(e.decision, k);
    if (!d2) continue;
    try {
      const g = groupGen(e.prompt);
      const full = addClip(s, `genq:${id}`, genClip(e.decision, `genq:${id}`), { kind: 'gen', recipe: `script r9 (quality) ${id}`, group: g }, e.decision);
      const drop = addClip(s, `brk:${id}:drop${k}`, genClip(d2, `brk:${id}:drop${k}`), { kind: 'broken', recipe: `script r9 ${id} without beat ${k} ("${e.decision.plan.beats[k]?.phrase}")`, group: g }, d2);
      addPair(s, { id: `c:${id}:dropbeat`, cat: 'c', sub: 'missing_beat', prompt: e.prompt, good: full, bad: drop, axis: 'prompt', note: `beat ${k} dropped: ${e.decision.plan.beats[k]?.phrase}` });
    } catch (err) { console.warn(`[build] dropbeat ${id}: ${(err as Error).message}`); }
  }

  // ---- (d) gangnam: unanchored (what the user rejected: "looks super weird", "nothing like the original") vs anchored
  const gangnamPrompt = 'do the gangnam style';
  for (const v of ['v1', 'v2', 'v3']) {
    const rec = readJson<{ items: Array<{ id: string; prompt: string; before: { decision: SequenceDecision; clip: HumanoidClip }; after: { decision: SequenceDecision; clip: HumanoidClip }; afterSc?: { decision: SequenceDecision } }> }>(`out/anchor/record-${v}.json`).items.find((i) => i.id === 'gangnam');
    if (!rec) continue;
    const g = groupGen(rec.prompt);
    const before = addClip(s, `gang:${v}:before`, { ...D.bakeClip(rec.before.clip), prompt: rec.prompt }, { kind: 'gen', recipe: `anchor ${v} gangnam before (unanchored)`, group: g, cardId: 'gangnam_style' }, rec.before.decision);
    const after = addClip(s, `gang:${v}:after`, { ...D.bakeClip(rec.after.clip), prompt: rec.prompt }, { kind: 'gen', recipe: `anchor ${v} gangnam after (anchored)`, group: g, cardId: 'gangnam_style' }, rec.after.decision);
    addPair(s, { id: `d:${v}:after`, cat: 'd', sub: 'anchored', prompt: rec.prompt, good: after, bad: before, axis: 'prompt', note: 'anchored vs unanchored' });
    if (rec.afterSc?.decision) {
      const sc = addClip(s, `gang:${v}:aftersc`, genClip(rec.afterSc.decision, `gang:${v}:aftersc`), { kind: 'gen', recipe: `anchor ${v} gangnam after + self-correct`, group: g, cardId: 'gangnam_style' }, rec.afterSc.decision);
      addPair(s, { id: `d:${v}:aftersc`, cat: 'd', sub: 'anchored_sc', prompt: rec.prompt, good: sc, bad: before, axis: 'prompt', note: 'anchored + self-correct vs unanchored' });
    }
  }
  if (existsSync('out/anchor/reanchor-gangnam-before.json')) {
    const r = readJson<{ base: { decision: SequenceDecision; clip: HumanoidClip }; run: { decision: SequenceDecision; clip: HumanoidClip } }>('out/anchor/reanchor-gangnam-before.json');
    const g = groupGen(gangnamPrompt);
    const b = addClip(s, 'gang:reanchor:base', { ...D.bakeClip(r.base.clip), prompt: gangnamPrompt }, { kind: 'gen', recipe: 'gangnam session base (unanchored)', group: g, cardId: 'gangnam_style' }, r.base.decision);
    const a = addClip(s, 'gang:reanchor:run', { ...D.bakeClip(r.run.clip), prompt: gangnamPrompt }, { kind: 'gen', recipe: 'gangnam re-anchored after "nothing like the original"', group: g, cardId: 'gangnam_style' }, r.run.decision);
    addPair(s, { id: 'd:reanchor', cat: 'd', sub: 'reanchored', prompt: gangnamPrompt, good: a, bad: b, axis: 'prompt', note: 're-anchored revision vs the rejected base' });
  }

  // ---- (e) prompt match: right clip vs another prompt's clip (asked about the first prompt)
  const labelOfId = (id: string) => catById.get(id)?.label ?? id;
  const ids20 = Object.keys(lively20);
  const broadIds = Object.keys(livelyBroad).filter((id) => !id.startsWith('rep_') && catById.has(id));
  const pool = [...ids20, ...broadIds];
  const pickOther = (id: string, salt: string) => {
    const cands = pool.filter((o) => labelOfId(o) !== labelOfId(id) && !/walk/.test(labelOfId(o)) === !/walk/.test(labelOfId(id)) ? true : labelOfId(o) !== labelOfId(id));
    return cands[D.seedOf(`${id}:${salt}`) % cands.length];
  };
  for (const id of [...ids20, ...broadIds.slice(0, 10)]) {
    const e = lively20[id] ?? livelyBroad[id];
    const o = pickOther(id, 'gen');
    const eo = lively20[o] ?? livelyBroad[o];
    const right = addClip(s, `gen:${id}`, genClip(e.decision, `gen:${id}`), { kind: 'gen', recipe: `lively ${id}`, group: groupGen(e.prompt), label: labelOfId(id) }, e.decision);
    const wrong = addClip(s, `gen:${o}`, genClip(eo.decision, `gen:${o}`), { kind: 'gen', recipe: `lively ${o}`, group: groupGen(eo.prompt), label: labelOfId(o) }, eo.decision);
    addPair(s, { id: `e:gen:${id}`, cat: 'e', sub: 'gen', prompt: e.prompt, good: right, bad: wrong, axis: 'prompt', note: `other clip: "${eo.prompt}"` });
  }
  for (const id of ids20.slice(0, 12)) {
    const o = pickOther(id, 'real');
    const pr = catById.get(id)!.prompt, po = catById.get(o)!.prompt;
    const right = addClip(s, `real:${id}`, catalogClip(id, pr), { kind: 'real', recipe: `mocap ${id} (catalog)`, group: `perf:${performerOf(id)}`, label: labelOfId(id), take: id });
    const wrong = addClip(s, `real:${o}`, catalogClip(o, po), { kind: 'real', recipe: `mocap ${o} (catalog)`, group: `perf:${performerOf(o)}`, label: labelOfId(o), take: o });
    addPair(s, { id: `e:real:${id}`, cat: 'e', sub: 'real', prompt: pr, good: right, bad: wrong, axis: 'prompt', note: `other clip: "${po}"` });
  }

  const set: BenchSet = { version: 1, builtAt: new Date().toISOString(), clips: s.meta, pairs: s.pairs };
  writeFileSync(`${DATA}/bench.json`, JSON.stringify(set, null, 1));
  writeFileSync(`${DATA}/clips.json.gz`, gzipSync(JSON.stringify(s.clips)));
  writeFileSync(`${DATA}/decisions.json.gz`, gzipSync(JSON.stringify(s.decisions)));
  const byCat = Object.fromEntries(Object.keys(BENCH_CATEGORIES).map((c) => [c, s.pairs.filter((p) => p.cat === c).length]));
  console.log(`[judge-bench] ${s.pairs.length} pairs over ${Object.keys(s.clips).length} clips`, byCat);
  const subs = new Map<string, number>();
  for (const p of s.pairs) subs.set(`${p.cat}:${p.sub}:${p.axis}`, (subs.get(`${p.cat}:${p.sub}:${p.axis}`) ?? 0) + 1);
  console.log([...subs.entries()].map(([k, n]) => `${k}=${n}`).join(' '));
}

// ------------------------------------------------------------------------------------------------------------
// sets on disk
// ------------------------------------------------------------------------------------------------------------

interface Loaded { set: BenchSet; clips: Record<string, HumanoidClip>; decisions: Record<string, SequenceDecision>; name: string }
function loadSet(name = val('--set') ?? 'bench'): Loaded {
  const base = name === 'bench' ? DATA : `${DATA}/${name}`;
  return {
    name,
    set: readJson<BenchSet>(`${base}/${name === 'bench' ? 'bench' : 'set'}.json`),
    clips: JSON.parse(gunzipSync(readFileSync(`${base}/clips.json.gz`)).toString('utf8')),
    decisions: JSON.parse(gunzipSync(readFileSync(`${base}/decisions.json.gz`)).toString('utf8')),
  };
}
export { build, loadSet, type Loaded, type Store, newStore, addClip, hashOf, groupGen, takeClip, catalogClip, genClip, performerOf };

// ------------------------------------------------------------------------------------------------------------
// render
// ------------------------------------------------------------------------------------------------------------

const img = (m: BenchClipMeta, kind: 'sheet' | 'board' | 'stick') => `${OUT}/img/${m.key.replace(/[^a-zA-Z0-9_.-]+/g, '_')}-${m.hash}.${kind}.png`;

async function render(L: Loaded) {
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { inPlace, rootSpread } = await import('../src/humanoid/quality/series.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { denseTrace } = await import('../src/humanoid/realism/augment.js');
  const kinds = (val('--kinds') ?? 'sheet,board,stick').split(',') as Array<'sheet' | 'board' | 'stick'>;
  const todo = Object.values(L.set.clips).filter((m) => kinds.some((k) => !existsSync(img(m, k))));
  console.log(`[render] ${todo.length} clips to render`);
  const cap = await createCapturer();
  try {
    let i = 0;
    for (const m of todo) {
      const clip = L.clips[m.key];
      const show = rootSpread(clip) > 2.5 ? inPlace(clip) : clip;
      const trace = denseTrace(clip);
      if (kinds.includes('sheet') && !existsSync(img(m, 'sheet'))) writeFileSync(img(m, 'sheet'), await cap.contactSheet(show, { title: false }));
      if (kinds.includes('board') && !existsSync(img(m, 'board'))) writeFileSync(img(m, 'board'), (await evidenceBoard(clip, trace, { capturer: cap, renderClip: show })).png);
      if (kinds.includes('stick') && !existsSync(img(m, 'stick'))) writeFileSync(img(m, 'stick'), (await evidenceBoard(clip, trace)).png);
      if (++i % 20 === 0) console.log(`[render] ${i}/${todo.length}`);
    }
  } finally { await cap.close(); }
}

// ------------------------------------------------------------------------------------------------------------
// judges
// ------------------------------------------------------------------------------------------------------------

type ClipJudge = 'tier1' | 'realism1' | 'realism2' | 'scorecard' | 'tier2' | 'tier3' | 'tier3_55' | 'tier3_luna' | 'moveref' | 'vdec' | 'vdec_stick';
type PairJudge = 'sheetpair' | 'vpair' | 'vpair_astra';
const CLIP_JUDGES: ClipJudge[] = ['tier1', 'realism1', 'realism2', 'scorecard', 'tier2', 'tier3', 'tier3_55', 'tier3_luna', 'moveref', 'vdec', 'vdec_stick'];
/** Tier 3 re-runs with the current prompt (static sections first), keeping the per-beat verdicts: gpt-5.5 and gpt-6-luna. */
const TIER3_VARIANT_MODEL: Record<string, string> = { tier3_55: 'gpt-5.5', tier3_luna: 'gpt-6-luna' };
const PAIR_JUDGES: PairJudge[] = ['sheetpair', 'vpair', 'vpair_astra'];
const PAID = new Set<string>(['tier2', 'tier3', 'tier3_55', 'tier3_luna', 'moveref', 'vdec', 'vdec_stick', 'sheetpair', 'vpair', 'vpair_astra']);

const cachePath = (j: string) => `${OUT}/cache/${j}.json`;
const loadCache = (j: string): Record<string, any> => (existsSync(cachePath(j)) ? readJson(cachePath(j)) : {});
let saveTimer: Record<string, number> = {};
function saveCache(j: string, c: Record<string, unknown>, force = false) {
  const now = Date.now();
  if (!force && now - (saveTimer[j] ?? 0) < 3000) return;
  saveTimer[j] = now;
  writeFileSync(cachePath(j), JSON.stringify(c));
}

/** Cache key of a prompt-dependent per-clip judgement (the clip's own prompt keeps the plain key). */
export const promptKey = (m: BenchClipMeta, prompt: string) => (prompt === m.prompt ? `${m.key}@${m.hash}` : `${m.key}@${m.hash}|p=${prompt}`);
/** Signals of a clip as judged against a prompt. */
export const sigOf = (sig: Record<string, ClipSignals>, key: string, prompt: string) => sig[`${key}|${prompt}`] ?? {};

async function pool<T>(xs: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (next < xs.length) { const i = next++; await fn(xs[i], i); } }));
}

/** Real takes usable as a scorecard reference: same action label, not in the pair. */
function scorecardRef(m: BenchClipMeta, exclude: Set<string>): string | undefined {
  if (!m.label) return undefined;
  const cands = motionlib().index.clips.filter((c) => c.label === m.label && !exclude.has(c.id)).map((c) => c.id).sort();
  return cands[0];
}

async function runClipJudge(L: Loaded, j: ClipJudge, conc: number) {
  const cache = loadCache(j);
  const metas = Object.values(L.set.clips);
  const pairsOf = new Map<string, BenchPair[]>();
  for (const p of L.set.pairs) for (const k of [p.a, p.b]) { if (!pairsOf.has(k)) pairsOf.set(k, []); pairsOf.get(k)!.push(p); }
  let spent = 0, done = 0;
  const ck = (m: BenchClipMeta, extra = '') => `${m.key}@${m.hash}${extra}`;
  if (j === 'tier1' || j === 'realism1' || j === 'realism2' || j === 'scorecard') {
    const { recommendedSampleCount, runHumanoidChecks } = await import('../src/humanoid/judge/index.js');
    const { judgeRealism } = await import('../src/humanoid/realism/index.js');
    for (const m of metas) {
      const clip = L.clips[m.key], d = L.decisions[m.key];
      if (j === 'tier1') {
        const r = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d);
        cache[ck(m)] = { pass: r.filter((c) => c.pass).length / r.length, failed: r.filter((c) => !c.pass).map((c) => c.name) };
      } else if (j === 'realism1') {
        const r = judgeRealism(clip, undefined, m.take ? { excludeSource: m.take } : {});
        cache[ck(m)] = { score: r.score, logit: r.logit };
      } else if (j === 'realism2') {
        let v2: typeof import('../src/humanoid/realism/v2.js');
        try { v2 = await import('../src/humanoid/realism/v2.js'); } catch { console.log('[realism2] src/humanoid/realism/v2.ts not available'); return; }
        const gk = m.group.startsWith('perf:') ? m.group : v2.realismGroupKey({ kind: 'gen', prompt: m.prompt });
        const r = v2.judgeRealismV2(clip, undefined, { groupKey: gk });
        if (r.fold === undefined) console.warn(`[realism2] ${m.key}: group ${gk} not in the CV map (full model)`);
        cache[ck(m)] = { score: r.score, logit: r.logit, fold: r.fold, group: gk };
      } else {
        // scorecard vs one reference take of the same action per pair (excluding the takes in that pair)
        for (const p of pairsOf.get(m.key) ?? []) {
          const ex = new Set([L.set.clips[p.a].take, L.set.clips[p.b].take, m.take].filter((x): x is string => !!x));
          const ref = scorecardRef(m, ex);
          if (!ref) continue;
          const key = ck(m, `|ref=${ref}|ex=${[...ex].sort().join(',')}`);
          if (cache[key]) continue;
          cache[key] = { headline: scorecardVs(clip, d, ref, ex), ref };
        }
      }
    }
    saveCache(j, cache, true);
    console.log(`[${j}] done`);
    return;
  }
  if (!has('--yes')) { console.log(`[${j}] paid judge: add --yes`); return; }
  const { readFileSync: rf } = await import('node:fs');
  const needImg = j === 'vdec' ? 'board' : j === 'vdec_stick' ? 'stick' : 'sheet';
  // Prompt-dependent judges run once per (clip, prompt it is judged against): a pair's prompt can differ from the
  // clip's own (category e: the clip made for another prompt).
  const jobs: Array<{ m: BenchClipMeta; prompt: string; key: string }> = [];
  const seen = new Set<string>();
  for (const p of L.set.pairs) for (const k of [p.a, p.b]) {
    const m = L.set.clips[k];
    const key = promptKey(m, p.prompt);
    if (seen.has(key)) continue;
    seen.add(key);
    jobs.push({ m, prompt: p.prompt, key });
  }
  const todo = jobs.filter(({ m, key }) => !cache[key] && (j !== 'moveref' || m.cardId) && existsSync(img(m, needImg)));
  console.log(`[${j}] ${todo.length} (clip, prompt) jobs to judge`);
  if (j === 'tier2' || j === 'tier3' || j === 'moveref' || j in TIER3_VARIANT_MODEL) {
    const { runHumanoidTier2, runHumanoidTier3, runMoveReference } = await import('../src/humanoid/judge/index.js');
    await pool(todo, conc, async ({ m, prompt, key }) => {
      const clip = { ...L.clips[m.key], prompt };
      const d0 = L.decisions[m.key];
      const d = d0 ? { ...d0, prompt, plan: { ...d0.plan, prompt } } : undefined;
      const sheet = rf(img(m, 'sheet'));
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          if (j === 'tier2') {
            const r = await runHumanoidTier2({ prompt, beats: d?.plan.beats ?? [] }, sheet, { timeoutMs: 60_000 });
            cache[key] = { results: r.results, goodness: r.goodness, costUsd: r.costUsd };
            spent += r.costUsd ?? 0;
          } else if (j === 'tier3') {
            const trace = sampleTrace(clip, Math.max(24, Math.ceil(clip.durationMs / 33)));
            const r = await runHumanoidTier3({ clip, trace, decision: d, sheetPng: sheet }, { timeoutMs: 180_000 });
            cache[key] = { scores: r.scores, costUsd: r.costUsd };
            spent += r.costUsd ?? 0;
          } else if (j in TIER3_VARIANT_MODEL) {
            const trace = sampleTrace(clip, Math.max(24, Math.ceil(clip.durationMs / 33)));
            const r = await runHumanoidTier3({ clip, trace, decision: d, sheetPng: sheet }, { timeoutMs: 180_000, model: TIER3_VARIANT_MODEL[j] });
            cache[key] = { scores: r.scores, beats: r.beats, bullets: r.bullets, model: r.model, latencyMs: r.latencyMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd };
            spent += r.costUsd ?? 0;
          } else {
            const card = readJson<import('../src/humanoid/anchor/types.js').MoveCard>(`data/anchor/cards/${m.cardId}.json`);
            const r = await runMoveReference({ card, prompt, sheetPng: sheet }, { call: { timeoutMs: 60_000, maxRetries: 3 } });
            cache[key] = { score: r.score, p: r.p, costUsd: r.costUsd };
            spent += r.costUsd ?? 0;
          }
          break;
        } catch (e) { if (attempt === 3) console.warn(`[${j}] ${m.key}: ${(e as Error).message}`); else await new Promise((r) => setTimeout(r, 3000 * (attempt + 1))); }
      }
      saveCache(j, cache);
      if (++done % 25 === 0) console.log(`[${j}] ${done}/${todo.length} ($${spent.toFixed(2)})`);
    });
  } else {
    const { videoAbsolute } = await import('../src/humanoid/videojudge/judge.js');
    await pool(todo, conc, async ({ m, prompt, key }) => {
      try {
        const board = rf(img(m, j === 'vdec' ? 'board' : 'stick'));
        const r = await videoAbsolute(prompt, board);
        cache[key] = { scores: r.scores, motion: r.motion, intent: r.intent, costUsd: r.costUsd };
        spent += r.costUsd;
      } catch (e) { console.warn(`[${j}] ${m.key}: ${(e as Error).message}`); }
      saveCache(j, cache);
      if (++done % 25 === 0) console.log(`[${j}] ${done}/${todo.length} ($${spent.toFixed(3)})`);
    });
  }
  saveCache(j, cache, true);
  console.log(`[${j}] done, spent ~$${spent.toFixed(2)}`);
}

let scCtx: { feats: Map<string, any>; phys: Map<string, any>; pool: Map<string, Float64Array[]> } | undefined;
function scorecardVs(clip: HumanoidClip, d: SequenceDecision | undefined, ref: string, exclude: Set<string>): number | undefined {
  // Lazy: same computation as src/humanoid/calibrate/scorecard.ts, but the reference is chosen per pair and the pose
  // pool (all 174 takes at 10 fps) drops the takes in the pair (no leakage).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return scorecardImpl(clip, d, ref, exclude);
}
let scorecardImpl: (clip: HumanoidClip, d: SequenceDecision | undefined, ref: string, exclude: Set<string>) => number | undefined = () => undefined;

async function initScorecard() {
  await engine();
  const { clipSeries } = await import('../src/humanoid/quality/series.js');
  const { clipFeatures, comparePrompt, nearestDistances, poseDescriptors } = await import('../src/humanoid/quality/metrics.js');
  const { promptScore } = await import('../src/humanoid/quality/scorecard.js');
  const { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } = await import('../src/humanoid/judge/index.js');
  const physics = (clip: HumanoidClip, d?: SequenceDecision) => {
    const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d);
    const fails = res.filter((c) => !c.pass).map((c) => c.name);
    return { passRate: res.filter((c) => c.pass).length / res.length, hardFails: fails.filter((n) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(n)).length, fails };
  };
  scCtx = { feats: new Map(), phys: new Map(), pool: new Map() };
  const takes = motionlib().index.clips.map((c) => c.id);
  for (const t of takes) {
    const c = takeClip(t, t, 0, Math.min(20000, motionlib().index.clips.find((x) => x.id === t)!.durationMs));
    const sr = clipSeries(c, 10);
    scCtx.pool.set(t, poseDescriptors(sr));
  }
  scorecardImpl = (clip, d, ref, exclude) => {
    const C = scCtx!;
    if (!C.feats.has(ref)) {
      const rc = takeClip(ref, ref);
      C.feats.set(ref, clipFeatures(clipSeries(rc)));
      C.phys.set(ref, physics(rc));
    }
    const gs = clipSeries(clip);
    const poolFrames = [...C.pool.entries()].filter(([id]) => !exclude.has(id) && id !== ref).flatMap(([, x]) => x);
    const m = comparePrompt(clipFeatures(gs), C.feats.get(ref), { genNearest: nearestDistances(poseDescriptors(gs), poolFrames) }, { gen: physics(clip, d), real: C.phys.get(ref) });
    const h = promptScore(m).headline;
    return Number.isFinite(h) ? h : undefined;
  };
}

// ---------------- pairwise judges ----------------

const SHEET_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    alive: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more alive and human, less like a stiff, bland mannequin?' },
    natural: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more natural and physically plausible?' },
    matches_prompt: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which performs the prompt better (right action, hand, emotion)?' },
    overall: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which would an animation director rather ship?' },
    reason: { type: 'string' },
  },
  required: ['alive', 'natural', 'matches_prompt', 'overall', 'reason'],
};

async function runPairJudge(L: Loaded, j: PairJudge, conc: number) {
  if (!has('--yes')) { console.log(`[${j}] paid judge: add --yes`); return; }
  const cache = loadCache(j);
  const { callVision } = await import('../src/judge/tier3.js');
  const { estimateCost } = await import('../src/judge/pricing.js');
  const { videoPairOnce } = await import('../src/humanoid/videojudge/judge.js');
  const pk = (p: BenchPair) => `${p.prompt}|${L.set.clips[p.a].key}@${L.set.clips[p.a].hash}|${L.set.clips[p.b].key}@${L.set.clips[p.b].hash}`;
  const kind = j === 'sheetpair' ? 'sheet' : 'board';
  const todo = L.set.pairs.filter((p) => !cache[pk(p)] && existsSync(img(L.set.clips[p.a], kind)) && existsSync(img(L.set.clips[p.b], kind)));
  console.log(`[${j}] ${todo.length} pairs to judge (x2 orders)`);
  let spent = 0, done = 0;
  const sheetAsk = async (prompt: string, a: Buffer, b: Buffer) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const v = await callVision({ system: 'You are a senior character animator comparing two humanoid animations of the same prompt.', text: `Prompt: "${prompt}". Two candidate animations of the same prompt on a plain wooden mannequin. Image 1 is candidate 1, image 2 is candidate 2; each is a 3x3 contact sheet, time runs left to right, top to bottom. Judge as a character animator. Answer "tie" only when genuinely equivalent.`, images: [a, b], schemaName: 'alive_pref', schema: SHEET_SCHEMA }, { timeoutMs: 180_000 });
        spent += estimateCost('gpt-5.5', v.inputTokens ?? 0, v.outputTokens ?? 0);
        return v.json as Record<string, string>;
      } catch (e) { if (attempt >= 4) throw e; await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); }
    }
  };
  await pool(todo, conc, async (p) => {
    const ma = L.set.clips[p.a], mb = L.set.clips[p.b];
    try {
      if (j === 'sheetpair') {
        const a = readFileSync(img(ma, 'sheet')), b = readFileSync(img(mb, 'sheet'));
        const [ab, ba] = await Promise.all([sheetAsk(p.prompt, a, b), sheetAsk(p.prompt, b, a)]);
        cache[pk(p)] = { ab, ba };
      } else {
        const a = readFileSync(img(ma, 'board')), b = readFileSync(img(mb, 'board'));
        const model = j === 'vpair' ? 'gpt-5.5' : 'gpt-6.3-astra';
        const [ab, ba] = await Promise.all([videoPairOnce(p.prompt, a, b, { model }), videoPairOnce(p.prompt, b, a, { model })]);
        spent += ab.costUsd + ba.costUsd;
        cache[pk(p)] = { ab: ab.json, ba: ba.json };
      }
    } catch (e) { console.warn(`[${j}] ${p.id}: ${(e as Error).message}`); }
    saveCache(j, cache);
    if (++done % 20 === 0) console.log(`[${j}] ${done}/${todo.length} (~$${spent.toFixed(2)})`);
  });
  saveCache(j, cache, true);
  console.log(`[${j}] done (~$${spent.toFixed(2)})`);
}
export { CLIP_JUDGES, PAIR_JUDGES, PAID, runClipJudge, runPairJudge, render, img, loadCache, initScorecard, pool };

// ------------------------------------------------------------------------------------------------------------
// verdicts + report
// ------------------------------------------------------------------------------------------------------------

/** Per-clip scalar values from the caches (undefined = judge did not run / not applicable). */
export interface ClipSignals {
  tier1?: number; tier1HardFail?: boolean; realism1?: number; realism2?: number; realism2Logit?: number;
  match?: number; t2good?: number; t3mean?: number; t3nat?: number; t3adh?: number; moveref?: number;
  vdecMotion?: number; vdecIntent?: number; vdecNatural?: number; vstickMotion?: number; vstickIntent?: number;
  rewardOld?: number;
}

export async function clipSignals(L: Loaded): Promise<Record<string, ClipSignals>> {
  const { combineHumanoidReward, HUMANOID_HARD_CHECKS } = await import('../src/humanoid/judge/index.js');
  const { meanHumanoidRubric } = await import('../src/humanoid/judge/tier3.js');
  const c: Record<string, Record<string, any>> = Object.fromEntries(CLIP_JUDGES.map((j) => [j, loadCache(j)]));
  const out: Record<string, ClipSignals> = {};
  const combos = new Map<string, { m: BenchClipMeta; prompt: string }>();
  for (const m of Object.values(L.set.clips)) combos.set(`${m.key}|${m.prompt}`, { m, prompt: m.prompt });
  for (const p of L.set.pairs) for (const k of [p.a, p.b]) combos.set(`${k}|${p.prompt}`, { m: L.set.clips[k], prompt: p.prompt });
  for (const [outKey, { m, prompt }] of combos) {
    const k = `${m.key}@${m.hash}`, pk = promptKey(m, prompt);
    const t1 = c.tier1[k], r1 = c.realism1[k], r2 = c.realism2[k], t2 = c.tier2[pk], t3 = c.tier3[pk], mr = c.moveref[pk], vd = c.vdec[pk], vs = c.vdec_stick[pk];
    const s: ClipSignals = {};
    if (t1) { s.tier1 = t1.pass; s.tier1HardFail = (t1.failed as string[]).some((n) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(n)); }
    if (r1) s.realism1 = r1.logit;
    if (r2) { s.realism2 = r2.score; s.realism2Logit = r2.logit; }
    if (t2) { s.match = t2.results.find((r: { name: string }) => r.name === 'matches_prompt')?.probability; s.t2good = t2.goodness; }
    if (t3) { s.t3mean = meanHumanoidRubric(t3.scores); s.t3nat = t3.scores.naturalness; s.t3adh = t3.scores.prompt_adherence; }
    if (mr) s.moveref = mr.score;
    if (vd) { s.vdecMotion = vd.motion; s.vdecIntent = vd.intent; s.vdecNatural = vd.scores.natural; }
    if (vs) { s.vstickMotion = vs.motion; s.vstickIntent = vs.intent; }
    if (t1) {
      const tier1 = (t1.failed as string[]);
      const fake = Array.from({ length: Math.round(tier1.length / Math.max(1e-9, 1 - t1.pass)) || 10 }, (_, i) => ({ name: i < tier1.length ? tier1[i] : `ok${i}`, pass: i >= tier1.length }));
      // exact pass fraction matters, not the list length: rebuild with the right ratio
      const total = t1.pass < 1 ? Math.round(tier1.length / (1 - t1.pass)) : 10;
      const checks = Array.from({ length: total }, (_, i) => ({ name: i < tier1.length ? tier1[i] : `ok${i}`, pass: i >= tier1.length, value: 0, detail: '' }));
      void fake;
      s.rewardOld = combineHumanoidReward(checks as never, t2?.results, t3 ? { scores: t3.scores } : undefined, { moveReference: mr?.score });
    }
    out[outKey] = s;
  }
  return out;
}

export function pairVerdicts(L: Loaded, j: PairJudge, key: 'natural' | 'matches_prompt' | 'overall' | 'axis'): Record<string, Verdict | undefined> {
  const cache = loadCache(j);
  const out: Record<string, Verdict | undefined> = {};
  for (const p of L.set.pairs) {
    const pk = `${p.prompt}|${L.set.clips[p.a].key}@${L.set.clips[p.a].hash}|${L.set.clips[p.b].key}@${L.set.clips[p.b].hash}`;
    const v = cache[pk];
    if (!v) continue;
    const q = key === 'axis' ? (p.axis === 'natural' ? 'natural' : 'matches_prompt') : key;
    const o1: Verdict = v.ab[q] === '1' ? 'a' : v.ab[q] === '2' ? 'b' : 'tie';
    const o2: Verdict = v.ba[q] === '1' ? 'b' : v.ba[q] === '2' ? 'a' : 'tie';
    out[p.id] = o1 === o2 ? o1 : 'tie';
  }
  return out;
}

export function scalarVerdicts(L: Loaded, sig: Record<string, ClipSignals>, f: (s: ClipSignals, p: BenchPair, side: 'a' | 'b') => number | undefined, eps = 1e-6): Record<string, Verdict | undefined> {
  const out: Record<string, Verdict | undefined> = {};
  for (const p of L.set.pairs) out[p.id] = scalarVerdict(f(sigOf(sig, p.a, p.prompt), p, 'a'), f(sigOf(sig, p.b, p.prompt), p, 'b'), eps);
  return out;
}


export { engine, initSampler, cmd, argv, has, val };
