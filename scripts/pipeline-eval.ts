// Pipeline experiments (docs/pipeline.md): a multi-seed noise floor, the subtree critique -> re-decide loop, a parameter
// sweep and pipeline changes, all through the UI server code path (HumanoidService.run), on the 32 prompts of the tree /
// coupling A/Bs (eval20 + 8 extras + 4 Gangnam seeds).
//
// Specs are `<variant>@<rep>`. A rep fixes the script namespace and the seed: every variant of rep k stages the SAME
// memoised script (out/pipeline/plans.json) with the same seed, so `loop@1` vs `base@1` is paired on the script, and
// `base@1` vs `base@2` is a fresh regeneration (new script, new seed): the noise floor.
//
//   npx tsx scripts/pipeline-eval.ts record --variants base --reps 1,2,3 [--sets eval20,extra,gangnam] [--only id] [--pool 4] [--fresh]
//   npx tsx scripts/pipeline-eval.ts judge  --specs base@1,base@2 [--pairs base@2:base@1,...]       combined per clip, astra pairs
//   npx tsx scripts/pipeline-eval.ts realism --specs base@1,...                                         eval20 scorecard per spec
//   npx tsx scripts/pipeline-eval.ts report --compare base@2:base@1,... [--out name]                    -> out/pipeline/<name>.md|json
//   npx tsx scripts/pipeline-eval.ts render --compare a@1:base@1 --only id,id                           mp4 + strips -> out/pipeline/video
//
// Virtual specs (no new generation): `k:<knob>@<rep>` recompiles base@rep's decisions with an eval compile knob
// (`k:<knob>/<variant>@<rep>`: variant@rep's decisions)
// (KNOBS); `bok<K>@<rep>` is the best of K other base reps by the combined judge (rep r excluded, so it is compared with
// base@r); `pick1@<rep>` is the first other rep (the same selection without the judge: a null control).
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { sampleTrace } from '../src/humanoid/index.js';
import { compileClipDetailed, type CompileOptions } from '../src/humanoid/compile.js';
import { STYLE100_GAIT } from '../src/humanoid/style100/style.js';
import { WALK_ARMS_SPEED } from '../src/humanoid/gait.js';
import { applyClipOps, decisionClipOps } from '../src/humanoid/critic/edits.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { HUMANOID_HARD_CHECKS, judgeHumanoid, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { leakageExclusion, loadMotionLibrary } from '../src/humanoid/motionlib/library.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import type { Capturer } from '../src/humanoid/capture.js';
import { ScriptWriter, type ScriptVariant } from '../src/humanoid/direct/script.js';
import { TimelineWriter } from '../src/humanoid/timeline/script.js';
import { callResponsesJson } from '../src/humanoid/direct/responses.js';
import { coordStats } from '../src/humanoid/quality/coord.js';
import { findPops, sampleFrames } from '../src/humanoid/quality/jitter.js';
import type { BeatPlan } from '../src/humanoid/types.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const has = (f: string) => argv.includes(f);
const only = val('--only')?.split(',');
const OUT = 'out/pipeline';
for (const d of ['runs', 'boards', 'sheets', 'video']) mkdirSync(`${OUT}/${d}`, { recursive: true });
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
const seedOf = (s: string) => parseInt(hash(s).slice(0, 8), 16) >>> 0;

// ---------------- prompts ----------------
type SetName = 'eval20' | 'extra' | 'gangnam' | 'styled';
interface Item { key: string; set: SetName; id: string; prompt: string; ref?: string; gseed?: number }
const EXTRA = [
  { id: 'walk_wave', prompt: 'Walks forward while waving with the right hand' },
  { id: 'emotional', prompt: 'Slumps down, devastated, and buries his face in his hands' },
  { id: 'bow', prompt: 'Takes a deep, respectful bow' },
  { id: 'gangnam', prompt: 'do the gangnam style' },
  { id: 'ymca', prompt: 'do the YMCA dance' },
  { id: 'jump', prompt: 'Jumps up in excitement with both arms raised' },
  { id: 'proud_walk', prompt: 'Walks forward proudly, swinging his arms' },
  { id: 'look_point', prompt: 'Looks to the left and points at something over there' },
];
/** Styled prompts (docs/gait-style.md): style words on walking and standing prompts; not in the default sets. */
const STYLED = [
  { id: 'walk_tired', prompt: 'Walks forward tiredly' },
  { id: 'sneak', prompt: 'Sneaks across the room' },
  { id: 'stand_proud', prompt: 'Stands proudly' },
  { id: 'walk_old', prompt: 'An old man walks slowly across the room' },
  { id: 'storm_angry', prompt: 'Storms off angrily' },
  { id: 'walk_happy', prompt: 'Walks forward happily' },
  { id: 'hurry', prompt: 'Hurries forward to catch the bus' },
  { id: 'stand_tired', prompt: 'Stands there, exhausted' },
  { id: 'walk_nervous', prompt: 'Walks forward nervously, glancing around' },
  { id: 'stand_sad', prompt: 'Stands alone, sad' },
];
function items(sets: SetName[] = ['eval20', 'extra', 'gangnam']): Item[] {
  const out: Item[] = [];
  if (sets.includes('eval20')) {
    const e = JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string; prompt: string }[] };
    for (const x of e.items) out.push({ key: `eval20__${x.id}`, set: 'eval20', id: x.id, prompt: x.prompt, ref: x.id });
  }
  if (sets.includes('extra')) for (const x of EXTRA) out.push({ key: `extra__${x.id}`, set: 'extra', id: x.id, prompt: x.prompt });
  if (sets.includes('styled')) for (const x of STYLED) out.push({ key: `styled__${x.id}`, set: 'styled', id: x.id, prompt: x.prompt });
  if (sets.includes('gangnam')) for (let s = 201; s <= 204; s++) out.push({ key: `gangnam__s${s}`, set: 'gangnam', id: `s${s}`, prompt: 'do the gangnam style', gseed: s });
  return out.filter((x) => !only || only.includes(x.id));
}
const seedFor = (it: Item, rep: number) => (it.gseed !== undefined ? it.gseed + (rep - 1) * 100 : seedOf(`${it.id}#${rep}`));

// ---------------- variants ----------------
const SC_LIGHT = { rounds: 2, allowReference: false, allowScript: false };
const UI = { mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: SC_LIGHT, realMotion: 'auto', timeline: 'auto' };
/** loopOnly: the subtree loop skips anchored moves and layered timelines, so on those prompts the variant IS base. */
interface Variant { req?: Record<string, unknown>; drop?: string[]; writer?: Partial<ScriptVariant>; staging?: boolean; loopOnly?: boolean; /** another motion-library build for generation (the judges keep data/motionlib) */ lib?: string }
const loop = (o: Record<string, unknown>): Variant => ({ loopOnly: true, req: { subtreeLoop: { passes: 1, critic: 'llm', order: 'critique', placement: 'pre_sc', ...o } } });
const loopSkips = (r: RunIdx | undefined) => !!r && !r.error && (r.anchored || r.timeline);
export const VARIANTS: Record<string, Variant> = {
  base: {},
  // step 2: subtree critique -> re-decide loop
  loop_llm1: loop({}),
  loop_llm2: loop({ passes: 2 }),
  loop_llm3: loop({ passes: 3 }),
  loop_vis1: loop({ critic: 'vision' }),
  loop_both1: loop({ critic: 'both' }),
  loop_both2: loop({ critic: 'both', passes: 2 }),
  loop_td1: loop({ order: 'topdown' }),
  loop_post1: loop({ placement: 'post_sc' }),
  loop_struct1: loop({ structural: true }),
  loop_tol1: loop({ tolerance: 0.03 }),
  loop_luna1: loop({ llmModel: 'gpt-6-luna' }),
  loop_force1: loop({ critic: 'both', force: true }),
  loop_free1: loop({ critic: 'both', force: true, gate: false }),
  loop_free_struct1: loop({ critic: 'both', structural: true, gate: false, minSeverity: 0.3 }),
  // step 3: one-at-a-time sweep (regenerating knobs)
  writer_astra: { req: { scriptMode: 'quality' } },
  beats_fewer: { writer: { beats: 'fewer' } },
  beats_more: { writer: { beats: 'more' } },
  sc_off: { drop: ['selfCorrect'] },
  sc_full: { req: { selfCorrect: { rounds: 3, allowReference: true, allowScript: true } } },
  critic_fast: { req: { actorCritic: { mode: 'fast', learn: false } } },
  critic_quality: { req: { actorCritic: { mode: 'quality', learn: false } } },
  rm_off: { req: { realMotion: 'off' } },
  rm_on: { req: { realMotion: 'on' } },
  tree: { req: { decisionTree: 'tree' } },
  coupling: { req: { coupling: 'on' } },
  // pipeline changes
  revise: { writer: { revise: true } },
  staging: { staging: true },
  // sources2: library v2 (docs/motionlib.md "Library v2"); generation only
  now: {}, // base regenerated with today's code (the paired control for lib2)
  lib2: { lib: 'out/sources2/lib-v2' },
};
/** Compile knobs swept on recorded decisions (virtual specs k:<name>@rep). */
export const KNOBS: Record<string, CompileOptions> = {
  ovl0: { overlap: 0 },
  ovl02: { overlap: 0.2 },
  ovl06: { overlap: 0.6 },
  idle0: { idle: 0 },
  idle2: { idle: 2 },
  idle15: { idle: 1.5 },
  idle3: { idle: 3 },
  idle2_sub: { idle: 2, secondary: { acting: 'subtle' } },
  idle2_ovl06: { idle: 2, overlap: 0.6 },
  idle2_ovl02: { idle: 2, overlap: 0.2 },
  idle2_ovl06_sub: { idle: 2, overlap: 0.6, secondary: { acting: 'subtle' } },
  sub_ovl06: { overlap: 0.6, secondary: { acting: 'subtle' } },
  lively_off: { noLively: true },
  sec_subtle: { secondary: { acting: 'subtle' } },
  sec_natural: { secondary: { acting: 'natural' } },
  sec_off: { noSecondary: true },
  // sources2: recompile with today's engine, generic vs measured easing (src/humanoid/ease.ts)
  cur: {},
  ease: { ease: 'measured' },
  // style100 (docs/gait-style.md): 100STYLE style words -> measured gait and idle; prompt words / + script emotions /
  // + posture / gait only / idle only
  s100: { style100: {} },
  s100s: { style100: { mode: 'script' } },
  s100p: { style100: { posture: true } },
  s100w: { style100: { idle: false } },
  s100i: { style100: { gait: false } },
  // the default since 2026-12-20 is idle-only style100 (= s100i); s100off = the engine before it
  s100off: { style100: false },
  // style100-gait (2026-12-20): gait + the default idle, ablated per part / arm mode / posture
  g_all: { style100: {} },
  g_noarm: { style100: { parts: { arm: false } } },
  g_notime: { style100: { parts: { time: false, stride: false } } },
  g_nobob: { style100: { parts: { bounce: false } } },
  g_armsq: { style100: { armMode: 'sqrt' } },
  g_armabs: { style100: { armMode: 'abs' } },
  g_post: { style100: { posture: true, crouch: false } },
  g_postc: { style100: { posture: true } },
  // round 2: ratios compressed (gaitExp), bounce about the engine's mean pelvis drop (bobMean keep), posture + crouch
  c_sqk: { style100: { gaitExp: 0.5, bobMean: 'keep' } },
  c_sqkp: { style100: { gaitExp: 0.5, bobMean: 'keep', posture: true } },
  c_t3kp: { style100: { gaitExp: 0.33, bobMean: 'keep', posture: true } },
  c_ponly: { style100: { posture: true, parts: { time: false, stride: false, bounce: false, arm: false } } },
  // round 3: posture as a target (fill: only what the writer's pose lacks), gait ratios that only enlarge
  p_fill: { style100: { posture: true, postureMode: 'fill', parts: { time: false, stride: false, bounce: false, arm: false } } },
  c_up: { style100: { gaitExp: 0.5, bobMean: 'keep', gaitUpOnly: true } },
  c_upf: { style100: { gaitExp: 0.5, bobMean: 'keep', gaitUpOnly: true, posture: true, postureMode: 'fill' } },
  // round 4 (crouch now fitted against speed): c_upf, and c_upf with the cadence only slowing
  c_upf1: { style100: { gaitExp: 0.5, bobMean: 'keep', gaitUpOnly: true, slowOnly: true, posture: true, postureMode: 'fill' } },
  // round 5: arm swing enlarges only past the engine's own amplitude (abs + up-only), posture while walking only
  c_g: { style100: { gaitExp: 0.5, bobMean: 'keep', gaitUpOnly: true, armMode: 'abs', posture: 'walk', postureMode: 'fill' } },
  c_g1: { style100: { gaitExp: 0.5, bobMean: 'keep', gaitUpOnly: true, slowOnly: true, armMode: 'abs', posture: 'walk', postureMode: 'fill' } },
  // round 6: as c_g, arm swing never shrinks (abs floored at x1: 'over')
  c_h: { style100: { gaitExp: 0.5, bobMean: 'keep', gaitUpOnly: true, armMode: 'over', posture: 'walk', postureMode: 'fill' } },
  // round 7: c_h with gait ratios within 5 % of x1 dropped
  c_hd: { style100: { gaitExp: 0.5, gaitDeadband: 0.05, bobMean: 'keep', gaitUpOnly: true, armMode: 'over', posture: 'walk', postureMode: 'fill' } },
  // round 8: c_hd, styled walks never faster than the snappy tempo (Tier 1 smoothness: storm_angry's swing foot > 5 m/s)
  c_hds: { style100: { gaitExp: 0.5, gaitDeadband: 0.05, bobMean: 'keep', gaitUpOnly: true, armMode: 'over', posture: 'walk', postureMode: 'fill', speedCap: true } },
  // the shipped opt-in styled walk v2 (request gaitStyle 'gait'; = c_hds)
  s100g2: { style100: STYLE100_GAIT },
  // arm swing (2026-12-20, docs/gait-style.md "Arm swing"): the walk's shoulder swing toward real walks (x0.5 = the
  // CMU normal median, x0.75 = halfway), and with it the forward-swing elbow bend and the chest counter-rotation
  arm50: { walkArms: { swing: 0.5 } },
  arm75: { walkArms: { swing: 0.75 } },
  // round 2: only walks slower than the normal tempo (1.15 m/s) swing less, (speed / 1.15)^p (real arm swing grows with
  // speed: 1.4 + 36.8 x speed deg over 110 real walks); ec = the elbow bend and chest counter-rotation shrink with it
  spd5: { walkArms: WALK_ARMS_SPEED }, // = WALK_ARMS_SPEED (the opt-in setting)
  spd10: { walkArms: { speedRef: 1.15, speedExp: 1 } },
  spd5ec: { walkArms: { speedRef: 1.15, speedExp: 0.5, withSpeed: true } },
};
const writerTag = (v: Variant) => (v.writer ? hash(v.writer).slice(0, 8) : 'w');

// ---------------- run index ----------------
interface RunIdx { key: string; set: SetName; id: string; prompt: string; variant: string; rep: number; file: string; ms: number; decideMs: number; costUsd: number; anchored: boolean; timeline: boolean; segments: number; loop?: { passes: number; accepted: number; changes: number; ms: number; skipped?: string }; scMs?: number; acMs?: number; error?: string }
const IDX = `${OUT}/runs.json`;
const loadIdx = (): Record<string, RunIdx> => (existsSync(IDX) ? JSON.parse(readFileSync(IDX, 'utf8')) : {});
async function pool<T>(xs: T[], n: number, f: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) await f(xs[i++]); }));
}

// ---------------- memoised writers: rep k of every variant stages the same script ----------------
const PLANS = `${OUT}/plans.json`;
const planStore: Record<string, unknown> = existsSync(PLANS) ? JSON.parse(readFileSync(PLANS, 'utf8')) : {};
const inflight = new Map<string, Promise<unknown>>();
async function memo<T>(k: string, f: () => Promise<T>): Promise<T> {
  if (k in planStore) return structuredClone(planStore[k]) as T;
  if (!inflight.has(k)) inflight.set(k, f().then((v) => { planStore[k] = v; writeFileSync(PLANS, JSON.stringify(planStore)); return v; }));
  return structuredClone(await inflight.get(k)!) as T;
}
const planKey = (p: unknown) => { const { decisionTree: _t, latencyMs: _l, costUsd: _c, ...rest } = p as Record<string, unknown>; return rest; };
class MemoWriter extends ScriptWriter {
  constructor(o: ConstructorParameters<typeof ScriptWriter>[0], readonly ns: string, readonly staging = false) { super(o); }
  override write(prompt: string, personality?: string) { return memo(`${this.ns}|w|${hash([this.mode, this.variant, prompt, personality])}`, () => super.write(prompt, personality)); }
  override writeAnchored(...a: Parameters<ScriptWriter['writeAnchored']>) { return memo(`${this.ns}|a|${hash([this.mode, this.variant, a])}`, () => super.writeAnchored(...a)); }
  override repair(plan: Parameters<ScriptWriter['repair']>[0], req: Parameters<ScriptWriter['repair']>[1]) { return memo(`${this.ns}|r|${hash([this.mode, planKey(plan), req])}`, () => super.repair(plan, req)); }
  override async plan(prompt: string, personality?: string): Promise<BeatPlan> {
    const p = await super.plan(prompt, personality);
    if (!this.staging || !p.script) return p;
    const staging = await memo(`${this.ns}|s|${hash([p.script])}`, () => stagingPlan(p));
    return { ...p, staging };
  }
}
class MemoTimelineWriter extends TimelineWriter {
  constructor(o: ConstructorParameters<typeof TimelineWriter>[0], readonly ns: string) { super(o); }
  override write(prompt: string, personality?: string) { return memo(`${this.ns}|t|${hash([prompt, personality])}`, () => super.write(prompt, personality)); }
}

/** Pipeline change (ii): an LLM blocking / staging pass between the script and the decision model. */
const STAGING_SYSTEM = [
  'You are a stage director doing the blocking pass for a short character animation, after the acting script is written and before the',
  'poses are picked. For every beat give the staging a keyframe animator needs: timing (where the move is quick or slow, where it holds,',
  'the accent), weight (which foot carries it, where the weight travels, how low the pelvis is), the lead body part and what follows it,',
  'and the one key pose that must read. Be concrete and short. Left and right are the character\'s own.',
].join(' ');
async function stagingPlan(p: BeatPlan): Promise<string> {
  const { formatScript } = await import('../src/humanoid/direct/script.js');
  const r = await callResponsesJson<{ beats: { beat: number; timing: string; weight: string; lead: string; key_pose: string }[] }>({
    developer: STAGING_SYSTEM,
    user: `Prompt: ${JSON.stringify(p.prompt)}\nScript:\n${formatScript(p.script!)}`,
    schemaName: 'blocking',
    schema: { type: 'object', additionalProperties: false, properties: { beats: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { beat: { type: 'integer' }, timing: { type: 'string' }, weight: { type: 'string' }, lead: { type: 'string' }, key_pose: { type: 'string' } }, required: ['beat', 'timing', 'weight', 'lead', 'key_pose'] } } }, required: ['beats'] },
  }, { model: 'gpt-6-luna', reasoningEffort: 'low', timeoutMs: 60_000 });
  return r.parsed.beats.map((b) => `beat ${b.beat}: timing ${b.timing}; weight ${b.weight}; lead ${b.lead}; key pose ${b.key_pose}`).join(' | ');
}

/** A pool of headless renderers shared by the services (each one serialised, round robin). */
function sharedCapturer(n = Number(val('--renderers') ?? 3)) {
  const ps: Promise<Capturer>[] = [];
  const qs: Promise<unknown>[] = [];
  let next = 0;
  const one = (i: number) => (ps[i] ??= import('../src/humanoid/capture.js').then((m) => m.createCapturer()));
  const lock = <T>(i: number, f: () => Promise<T>): Promise<T> => { const r = (qs[i] ?? Promise.resolve()).then(f); qs[i] = r.catch(() => undefined); return r; };
  const factory = async () => {
    const c0 = await one(0);
    const pick = async () => { const i = next++ % n; return { i, c: await one(i) }; };
    return { url: c0.url, sheetTimes: c0.sheetTimes.bind(c0), close: async () => {}, contactSheet: async (clip, o) => { const { i, c } = await pick(); return lock(i, () => c.contactSheet(clip, o)); }, frames: async (clip, t, o) => { const { i, c } = await pick(); return lock(i, () => c.frames(clip, t, o)); } } as Capturer;
  };
  return { factory, close: async () => { for (const p of ps) if (p) await (await p).close(); } };
}

async function record() {
  const sets = (val('--sets') ?? 'eval20,extra,gangnam').split(',') as SetName[];
  const variants = (val('--variants') ?? 'base').split(',');
  const reps = (val('--reps') ?? '1').split(',').map(Number);
  for (const v of variants) if (!VARIANTS[v]) throw new Error(`unknown variant ${v}`);
  const idx = loadIdx();
  const lib = loadMotionLibrary();
  const libs = new Map<string, ReturnType<typeof loadMotionLibrary>>();
  const libOf = (v: Variant) => { if (!v.lib) return lib; if (!libs.has(v.lib)) libs.set(v.lib, loadMotionLibrary(v.lib)); return libs.get(v.lib)!; };
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const cap = sharedCapturer();
  const jobs = reps.flatMap((rep) => items(sets).map((it) => ({ it, rep })));
  await pool(jobs, Number(val('--pool') ?? 4), async ({ it, rep }) => {
    for (const v of variants) {
      const k = `${it.key}__${v}@${rep}`;
      if (idx[k] && !idx[k].error && !has('--fresh')) continue;
      const V = VARIANTS[v];
      if (V.loopOnly && loopSkips(idx[`${it.key}__base@${rep}`])) continue;
      const ns = `r${rep}|${writerTag(V)}`;
      const dir = mkdtempSync(join(tmpdir(), 'pipeline-eval-'));
      const L = libOf(V);
      const motionLibrary = L && it.ref && L.index.clips.some((c) => c.id === it.ref) ? L.withOptions({ exclude: leakageExclusion(it.ref, 'performer_action', L.index) }) : L;
      const svc = new HumanoidService({
        statePath: join(dir, 'state.json'), benchPath: join(dir, 'bench.json'), offlineJudge: true, capturer: cap.factory, motionLibrary,
        scriptWriter: new MemoWriter({ mode: 'fast', ...(V.writer ? { variant: V.writer } : {}) }, ns, !!V.staging),
        scriptWriterQuality: new MemoWriter({ mode: 'quality', ...(V.writer ? { variant: V.writer } : {}) }, ns, !!V.staging),
        log: (m) => { if (/failed|error|subtree/i.test(m)) console.log(`  [svc ${it.id}/${v}@${rep}] ${m}`); },
      });
      svc.timeline.writers.fast = new MemoTimelineWriter({ mode: 'fast' }, ns);
      svc.timeline.writers.quality = new MemoTimelineWriter({ mode: 'quality' }, ns);
      const req: Record<string, unknown> = { prompt: it.prompt, seed: seedFor(it, rep), ...UI, ...(V.req ?? {}) };
      for (const d of V.drop ?? []) delete req[d];
      const t0 = performance.now();
      try {
        const run = await svc.run(req as never) as Awaited<ReturnType<typeof svc.run>> & { subtree?: { passes: unknown[]; accepted: number; changes: unknown[]; latencyMs: number; skipped?: string }; selfCorrect?: { latencyMs?: number; costUsd?: number }; actorCritic?: { latencyMs?: number; costUsd?: number } };
        const d = run.decision;
        const ms = Math.round(performance.now() - t0);
        const file = `${OUT}/runs/${k}.json`;
        writeFileSync(file, JSON.stringify({ decision: d, clip: run.clip, ms, ...(run.subtree ? { subtree: run.subtree } : {}) }));
        const c = (d.costUsd ?? 0) + (d.plan.costUsd ?? 0) + (run.selfCorrect?.costUsd ?? 0) + (run.actorCritic?.costUsd ?? 0);
        idx[k] = { key: it.key, set: it.set, id: it.id, prompt: it.prompt, variant: v, rep, file, ms, decideMs: Math.round(d.latencyMs ?? 0), costUsd: c, anchored: !!planAnchor(d.plan), timeline: !!d.timeline, segments: d.beats.filter((b) => b.segment).length,
          ...(run.subtree ? { loop: { passes: run.subtree.passes.length, accepted: run.subtree.accepted, changes: run.subtree.changes.length, ms: Math.round(run.subtree.latencyMs), ...(run.subtree.skipped ? { skipped: run.subtree.skipped } : {}) } } : {}),
          ...(run.selfCorrect?.latencyMs ? { scMs: Math.round(run.selfCorrect.latencyMs) } : {}), ...(run.actorCritic?.latencyMs ? { acMs: Math.round(run.actorCritic.latencyMs) } : {}) };
        console.log(`  ${k.padEnd(48)} ${String(ms).padStart(6)} ms decide ${String(idx[k].decideMs).padStart(5)}${idx[k].loop ? ` loop ${idx[k].loop!.skipped ? 'skip' : `${idx[k].loop!.accepted}/${idx[k].loop!.passes} kept, ${idx[k].loop!.changes} ch, ${idx[k].loop!.ms} ms`}` : ''}${idx[k].anchored ? ' anchored' : ''}${idx[k].timeline ? ' timeline' : ''}${idx[k].segments ? ` seg ${idx[k].segments}` : ''}`);
      } catch (e) {
        idx[k] = { key: it.key, set: it.set, id: it.id, prompt: it.prompt, variant: v, rep, file: '', ms: 0, decideMs: 0, costUsd: 0, anchored: false, timeline: false, segments: 0, error: (e as Error).message };
        console.log(`  ${k} FAILED ${(e as Error).message}`);
      }
      writeFileSync(IDX, JSON.stringify(idx, null, 1));
      await svc.drain();
      await svc.close();
    }
  });
  writeFileSync(PLANS, JSON.stringify(planStore));
  await cap.close();
}

// ---------------- clips of a spec ----------------
interface Got { clip: HumanoidClip; decision: SequenceDecision; prompt: string; ms: number; r?: RunIdx }
const idx0 = loadIdx();
const runCache = new Map<string, { decision: SequenceDecision; clip: HumanoidClip }>();
const readRun = (r: RunIdx) => { if (!runCache.has(r.file)) runCache.set(r.file, JSON.parse(readFileSync(r.file, 'utf8'))); return runCache.get(r.file)!; };
/** "a:b" pair of specs (specs may contain ':' themselves, e.g. k:ovl0@1:base@1). */
/** "a:b" where either side may itself be a virtual k:<knob>[/variant]@rep spec. */
const splitPair = (p: string): [string, string] => {
  const spec = /^(k:)?[^:@]+@\d+$/;
  for (let i = p.indexOf(':'); i >= 0; i = p.indexOf(':', i + 1)) if (spec.test(p.slice(0, i)) && spec.test(p.slice(i + 1))) return [p.slice(0, i), p.slice(i + 1)];
  const i = p.lastIndexOf(':'); return [p.slice(0, i), p.slice(i + 1)];
};
const parseSpec = (s: string) => { const [v, rep] = s.split('@'); return { v, rep: Number(rep ?? 1) }; };
function compileKnob(d: SequenceDecision, o: CompileOptions): HumanoidClip {
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  const clip = compileClipDetailed(d, o).clip;
  const ops = decisionClipOps(d);
  return ops.length ? { ...applyClipOps(clip, ops), id: `${clip.id}~c${hash(ops).slice(0, 8)}` } : clip;
}
// combined judge cache (also used for best-of-K selection)
interface ClipJudge { combined: number; intent?: number; motion?: number }
const JC = `${OUT}/judge-cache.json`;
const jc: Record<string, ClipJudge[]> = existsSync(JC) ? JSON.parse(readFileSync(JC, 'utf8')) : {};
const jmean = (id: string, m: keyof ClipJudge = 'combined') => mean((jc[id] ?? []).map((x) => x[m] as number));

/** Virtual k: specs recompile on every call; memoised per process (the report asks for each clip many times). */
const knobMemo = new Map<string, Got | undefined>();
function get(key: string, spec: string): Got | undefined {
  const { v, rep } = parseSpec(spec);
  if (v.startsWith('k:')) {
    const mk = `${key}|${spec}`;
    if (knobMemo.has(mk)) return knobMemo.get(mk);
    const [kn, on = 'base'] = v.slice(2).split('/');
    const o = KNOBS[kn];
    const g = o ? get(key, `${on}@${rep}`) : undefined;
    const out = o && g ? { ...g, clip: compileKnob(g.decision, o) } : undefined;
    knobMemo.set(mk, out);
    return out;
  }
  const bok = /^bok(\d+)$/.exec(v), pick = /^pick(\d+)$/.exec(v);
  if (bok || pick) {
    // the other base reps (rep excluded), in order; best of the first K by the combined judge (pickK: the K-th, no judge)
    const reps = Object.values(idx0).filter((r) => r.key === key && r.variant === 'base' && r.rep !== rep && !r.error).map((r) => r.rep).sort((a, b) => a - b);
    const K = Number((bok ?? pick)![1]);
    if (reps.length < K) return undefined;
    const cands = reps.slice(0, K).map((r) => get(key, `base@${r}`)!).filter(Boolean);
    if (pick) return cands[K - 1];
    const scored = cands.map((c) => ({ c, s: jmean(c.clip.id) }));
    if (scored.some((x) => !Number.isFinite(x.s))) return undefined;
    const best = scored.sort((a, b) => b.s - a.s)[0].c;
    // latency of best-of-K: the K generations run in parallel (max) + one combined judging (measured separately)
    return { ...best, ms: Math.max(...cands.map((c) => c.ms)) };
  }
  const r = idx0[`${key}__${v}@${rep}`];
  if ((!r || r.error) && VARIANTS[v]?.loopOnly && loopSkips(idx0[`${key}__base@${rep}`])) return get(key, `base@${rep}`);
  if (!r || r.error) return undefined;
  const run = readRun(r);
  return { clip: run.clip, decision: run.decision, prompt: r.prompt, ms: r.ms, r };
}
/** --sets filters the keys of the judging / report commands too (record uses it to pick the prompts). */
const setsF = cmd !== 'record' ? val('--sets')?.split(',') : undefined;
const allKeys = () => [...new Set(Object.values(idx0).map((r) => r.key))].filter((k) => (!only || only.includes(k.split('__')[1])) && (!setsF || setsF.includes(k.split('__')[0])));

// ---------------- statistics ----------------
function mean(xs: number[]) { const f = xs.filter(Number.isFinite); return f.length ? f.reduce((a, b) => a + b, 0) / f.length : NaN; }
function bootCI(diffs: number[], n = 4000): [number, number] {
  const d = diffs.filter(Number.isFinite);
  if (d.length < 2) return [NaN, NaN];
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const ms: number[] = [];
  for (let i = 0; i < n; i++) { let t = 0; for (let k = 0; k < d.length; k++) t += d[Math.floor(rnd() * d.length)]; ms.push(t / d.length); }
  ms.sort((a, b) => a - b);
  return [ms[Math.floor(0.025 * n)], ms[Math.floor(0.975 * n)]];
}
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const q = (xs: number[], p: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

// ---------------- per-clip metrics (free) ----------------
interface ClipMetrics { pops60: number; hard: number; counterRot: number; armLegOpp: number; pcCorr: number; guards?: Record<string, number> }
const MC = `${OUT}/metrics-cache.json`;
const mc: Record<string, ClipMetrics> = existsSync(MC) ? JSON.parse(readFileSync(MC, 'utf8')) : {};
async function metricsOf(key: string, g: Got): Promise<ClipMetrics> {
  const k = `${g.clip.id}|${g.clip.keys.length}`;
  if (mc[k]) return mc[k];
  const c = coordStats(g.clip);
  const pops = findPops(sampleFrames(g.clip, 60).s, 60);
  const t1 = runHumanoidChecks(g.clip, sampleTrace(g.clip, recommendedSampleCount(g.clip)), g.decision);
  const hard = t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).length;
  let guards: Record<string, number> | undefined;
  if (key.includes('gangnam')) {
    const { structuralMetrics } = await import('./structural-metrics.js');
    const m = structuralMetrics(g.clip as never, g.decision);
    guards = { reinsFront: m.reins?.front ?? NaN, lassoR: m.lasso?.radius ?? NaN, lassoTurns: m.lasso?.turns ?? NaN, bounce: m.gallop?.pelvisAmp ?? NaN, kneeLift: mean([m.gallop?.liftL ?? NaN, m.gallop?.liftR ?? NaN]), offHand: m.offHand?.height ?? NaN, impossible: m.impossible };
  }
  mc[k] = { pops60: pops.length / (g.clip.durationMs / 1000), hard, counterRot: c.counterRot, armLegOpp: c.armLegOpp, pcCorr: c.pcCorr, ...(guards ? { guards } : {}) };
  return mc[k];
}

// ---------------- judges ----------------
const PC = `${OUT}/pair-cache.json`;
const pc: Record<string, { verdicts: Record<string, string>; costUsd: number }> = existsSync(PC) ? JSON.parse(readFileSync(PC, 'utf8')) : {};
const saveJ = () => { writeFileSync(JC, JSON.stringify(jc)); writeFileSync(PC, JSON.stringify(pc)); };
const pairKey = (a: HumanoidClip, b: HumanoidClip, prompt: string) => `astra:${hash([a.id, b.id, prompt])}`;

async function renderAll(specs: string[], cap: Capturer, keys: string[]) {
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const out = new Map<string, { g: Got; sheet: () => Buffer; board: () => Buffer }>();
  for (const k of keys) for (const s of specs) {
    const g = get(k, s);
    if (!g) continue;
    const id = g.clip.id;
    const sp = `${OUT}/sheets/${id}.png`, bp = `${OUT}/boards/${id}.png`;
    if (!existsSync(sp)) writeFileSync(sp, await cap.contactSheet(g.clip, { title: false }));
    if (!existsSync(bp)) writeFileSync(bp, (await evidenceBoard(g.clip, sampleTrace(g.clip, Math.max(48, recommendedSampleCount(g.clip))), { capturer: cap })).png);
    out.set(`${k}|${s}`, { g, sheet: () => readFileSync(sp), board: () => readFileSync(bp) });
  }
  return out;
}

async function judge() {
  const specs = (val('--specs') ?? '').split(',').filter(Boolean);
  const pairs = (val('--pairs') ?? '').split(',').filter(Boolean).map(splitPair);
  // best-of-K specs need their candidates judged first
  const expand = (s: string) => { const { v, rep } = parseSpec(s); const m = /^bok(\d+)$/.exec(v); return m ? Object.values(idx0).filter((r) => r.variant === 'base' && r.rep !== rep).map((r) => `base@${r.rep}`) : [s]; };
  const direct = [...new Set([...specs, ...pairs.flat()].flatMap(expand))];
  const keys = allKeys();
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  const cap = await createCapturer();
  let rend: Awaited<ReturnType<typeof renderAll>>;
  try { rend = await renderAll(direct, cap, keys); } finally { await cap.close(); }
  console.log(`[pipeline] rendered ${rend.size}`);
  const seen = new Set<string>();
  const jobs = [...rend.values()].filter((x) => { if (seen.has(x.g.clip.id)) return false; seen.add(x.g.clip.id); return !(jc[x.g.clip.id]?.length); });
  await pool(jobs, 6, async ({ g, sheet }) => {
    const anchor = planAnchor(g.decision.plan);
    try {
      const d = await judgeHumanoid({ clip: g.clip, trace: sampleTrace(g.clip, recommendedSampleCount(g.clip)), decision: g.decision, sheetPng: sheet(), ...(anchor ? { moveCard: anchor.card } : {}) }, { tier2: true, tier3: false, video: true, rewardMode: 'combined' });
      for (const e of d.errors) console.log(`  judge ${g.clip.id} ${e.tier}: ${e.message}`);
      (jc[g.clip.id] ??= []).push({ combined: d.combined.score, ...(d.combined.intent !== undefined ? { intent: d.combined.intent } : {}), ...(d.combined.motion !== undefined ? { motion: d.combined.motion } : {}) });
      saveJ();
    } catch (e) { console.log(`  judge ${g.clip.id} failed: ${(e as Error).message}`); }
  });
  console.log(`[pipeline] combined judged ${jobs.length} new clips`);
  if (pairs.length) {
    // virtual best-of-K specs resolve after judging; render them too
    const cap2 = await createCapturer();
    let rend2: Awaited<ReturnType<typeof renderAll>>;
    try { rend2 = await renderAll([...new Set(pairs.flat())], cap2, keys); } finally { await cap2.close(); }
    const pj = keys.flatMap((k) => pairs.map(([a, b]) => ({ k, A: rend2.get(`${k}|${a}`), B: rend2.get(`${k}|${b}`) }))).filter((x) => x.A && x.B && x.A.g.clip.id !== x.B.g.clip.id && !pc[pairKey(x.A.g.clip, x.B.g.clip, x.A.g.prompt)]);
    await pool(pj, 6, async ({ A, B }) => {
      try {
        const [ab, ba] = await Promise.all([videoPairOnce(A!.g.prompt, A!.board(), B!.board(), { model: 'gpt-6.3-astra' }), videoPairOnce(A!.g.prompt, B!.board(), A!.board(), { model: 'gpt-6.3-astra' })]);
        pc[pairKey(A!.g.clip, B!.g.clip, A!.g.prompt)] = { verdicts: combineOrders(ab.json, ba.json, PAIR_KEYS), costUsd: ab.costUsd + ba.costUsd };
        saveJ();
      } catch (e) { console.log(`  astra failed: ${(e as Error).message}`); }
    });
    console.log(`[pipeline] astra judged ${pj.length} new pairs`);
  }
  saveJ();
}

// ---------------- eval20 realism (quality scorecard on each spec's eval20 decisions) ----------------
const RC = `${OUT}/realism.json`;
const rc: Record<string, Record<string, number>> = existsSync(RC) ? JSON.parse(readFileSync(RC, 'utf8')) : {};
function realism() {
  const specs = (val('--specs') ?? '').split(',').filter(Boolean);
  for (const s of specs) {
    if (rc[s] && !has('--fresh')) continue;
    const { v } = parseSpec(s);
    const entries: Record<string, unknown> = {};
    for (const k of allKeys().filter((x) => x.startsWith('eval20__'))) {
      const g = get(k, s);
      if (g) entries[k.slice('eval20__'.length)] = { prompt: g.prompt, decision: g.decision, costUsd: 0, stats: {} };
    }
    const file = `${OUT}/decisions-${s.replace(/[:@/]/g, '_')}.json`;
    writeFileSync(file, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), models: { spec: s }, tau: 0.5, entries }) + '\n');
    const label = `pipeline-${s.replace(/[:@/]/g, '_')}`;
    const env = { ...process.env, ...(v.startsWith('k:') ? { HUMANOID_COMPILE: JSON.stringify(KNOBS[v.slice(2).split('/')[0]]) } : {}) };
    const r = spawnSync('npx', ['tsx', 'scripts/quality-scorecard.ts', '--decisions', file, '--label', label, '--no-sheets', '--no-history'], { env, encoding: 'utf8', maxBuffer: 64 << 20 });
    if (r.status !== 0) { console.log(`scorecard ${s} failed: ${r.stderr.slice(-800)}`); continue; }
    const sc = JSON.parse(readFileSync(`out/quality/${label}.json`, 'utf8')) as { headline: number; prompts: { id: string; headline: number }[] };
    rc[s] = Object.fromEntries([['__mean', sc.headline], ...sc.prompts.map((p) => [p.id, p.headline])]);
    writeFileSync(RC, JSON.stringify(rc, null, 1));
    console.log(`realism ${s}: ${sc.headline.toFixed(3)} (${Object.keys(entries).length} prompts)`);
  }
}

// ---------------- report ----------------
interface Cmp { a: string; b: string; n: number; same: number; combined: { wl: string; diff: number; ci: [number, number]; a: number; b: number }; intent: string; motion: string; astra: Record<string, string>; astraN: number; realism?: { a: number; b: number; diff: number; ci: [number, number]; n: number }; pops: { diff: number; ci: [number, number] }; hard: [number, number]; guards?: Record<string, [number, number]>; latency: { a50: number; a95: number; b50: number; b95: number }; sets: Record<string, { combined: string; astra: string }>; perKey?: Record<string, string> }
async function compare(a: string, b: string, keys: string[]): Promise<Cmp> {
  const ks = keys.filter((k) => get(k, a) && get(k, b));
  const A = (k: string) => get(k, a)!, B = (k: string) => get(k, b)!;
  const wl = (m: keyof ClipJudge, sub = ks) => { const t = [0, 0, 0]; for (const k of sub) { const x = jmean(A(k).clip.id, m), y = jmean(B(k).clip.id, m); if (!Number.isFinite(x) || !Number.isFinite(y)) continue; if (x - y > 0.01) t[0]++; else if (y - x > 0.01) t[1]++; else t[2]++; } return `${t[0]}-${t[1]} (${t[2]})`; };
  const av = (key: string, sub = ks) => { const t = [0, 0, 0]; for (const k of sub) { const x = A(k), y = B(k); if (x.clip.id === y.clip.id) { t[2]++; continue; } const v = pc[pairKey(x.clip, y.clip, x.prompt)]?.verdicts[key]; if (v === 'a') t[0]++; else if (v === 'b') t[1]++; else if (v) t[2]++; } return `${t[0]}-${t[1]} (${t[2]})`; };
  const d = ks.map((k) => jmean(A(k).clip.id) - jmean(B(k).clip.id));
  const ra = rc[a], rb = rc[b];
  let realismC: Cmp['realism'];
  if (ra && rb) {
    const ids = Object.keys(ra).filter((x) => x !== '__mean' && rb[x] !== undefined);
    const rd = ids.map((x) => ra[x] - rb[x]);
    realismC = { a: ra.__mean, b: rb.__mean, diff: mean(rd), ci: bootCI(rd), n: ids.length };
  }
  const ma = await Promise.all(ks.map(async (k) => metricsOf(k, A(k)))), mb = await Promise.all(ks.map(async (k) => metricsOf(k, B(k))));
  const pd = ks.map((_, i) => ma[i].pops60 - mb[i].pops60);
  let guards: Cmp['guards'];
  const gi = ks.map((k, i) => i).filter((i) => ma[i].guards && mb[i].guards);
  if (gi.length) guards = Object.fromEntries(Object.keys(ma[gi[0]].guards!).map((g) => [g, [mean(gi.map((i) => ma[i].guards![g])), mean(gi.map((i) => mb[i].guards![g]))] as [number, number]]));
  const sets: Cmp['sets'] = {};
  for (const set of ['eval20', 'extra', 'gangnam', 'styled']) { const sub = ks.filter((k) => k.startsWith(`${set}__`)); if (sub.length) sets[set] = { combined: wl('combined', sub), astra: av('overall', sub) }; }
  const la = ks.map((k) => A(k).ms), lb = ks.map((k) => B(k).ms);
  // per prompt: astra overall/natural/prompt as W/L/t (a's view), '=' = identical clips
  const vch = (v?: string) => (v === 'a' ? 'W' : v === 'b' ? 'L' : 't');
  const perKey = Object.fromEntries(ks.map((k) => { const x = A(k), y = B(k); if (x.clip.id === y.clip.id) return [k, '=']; const v = pc[pairKey(x.clip, y.clip, x.prompt)]?.verdicts; return [k, v ? ['overall', 'natural', 'matches_prompt'].map((q) => vch(v[q])).join('') : '?']; }));
  return {
    a, b, n: ks.length, same: ks.filter((k) => A(k).clip.id === B(k).clip.id).length,
    combined: { wl: wl('combined'), diff: mean(d), ci: bootCI(d), a: mean(ks.map((k) => jmean(A(k).clip.id))), b: mean(ks.map((k) => jmean(B(k).clip.id))) },
    intent: wl('intent'), motion: wl('motion'),
    astra: Object.fromEntries(['overall', 'natural', 'matches_prompt'].map((x) => [x, av(x)])), astraN: ks.filter((k) => A(k).clip.id !== B(k).clip.id && pc[pairKey(A(k).clip, B(k).clip, A(k).prompt)]).length,
    ...(realismC ? { realism: realismC } : {}), pops: { diff: mean(pd), ci: bootCI(pd) }, hard: [ma.filter((m) => m.hard > 0).length, mb.filter((m) => m.hard > 0).length], ...(guards ? { guards } : {}),
    latency: { a50: q(la, 0.5), a95: q(la, 0.95), b50: q(lb, 0.5), b95: q(lb, 0.95) }, sets, perKey,
  };
}

async function report() {
  const cmps = (val('--compare') ?? '').split(',').filter(Boolean).map(splitPair);
  const name = val('--out') ?? 'report';
  const keys = allKeys();
  const rows: Cmp[] = [];
  for (const [a, b] of cmps) rows.push(await compare(a, b, keys));
  writeFileSync(MC, JSON.stringify(mc));
  const md: string[] = [`# Pipeline eval: ${name}`, '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/pipeline-eval.ts report\`. Combined W-L needs a margin > 0.01; astra = gpt-6.3-astra pairwise on evidence boards, both orders, disagreement = tie; identical clips = ties. Realism = eval20 quality scorecard (per-prompt paired diff). Pops per second at 60 fps. Latency = end-to-end service run (ms).`, ''];
  md.push('| a vs b | n | same | combined W-L (T) | combined a / b | diff [95% CI] | intent W-L | motion W-L | astra overall | astra natural | astra prompt | realism a / b | realism diff [CI] | pops diff [CI] | hard-fail clips a/b | p50 a / b | p95 a / b |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) md.push(`| ${r.a} vs ${r.b} | ${r.n} | ${r.same} | ${r.combined.wl} | ${f(r.combined.a)} / ${f(r.combined.b)} | ${f(r.combined.diff)} [${f(r.combined.ci[0])}, ${f(r.combined.ci[1])}] | ${r.intent} | ${r.motion} | ${r.astra.overall} | ${r.astra.natural} | ${r.astra.matches_prompt} | ${r.realism ? `${f(r.realism.a)} / ${f(r.realism.b)}` : '–'} | ${r.realism ? `${f(r.realism.diff)} [${f(r.realism.ci[0])}, ${f(r.realism.ci[1])}]` : '–'} | ${f(r.pops.diff, 2)} [${f(r.pops.ci[0], 2)}, ${f(r.pops.ci[1], 2)}] | ${r.hard[0]}/${r.hard[1]} | ${f(r.latency.a50, 0)} / ${f(r.latency.b50, 0)} | ${f(r.latency.a95, 0)} / ${f(r.latency.b95, 0)} |`);
  md.push('', '## Per set (combined W-L / astra overall)', '', '| a vs b | eval20 | extra | gangnam |', '|---|---|---|---|');
  for (const r of rows) md.push(`| ${r.a} vs ${r.b} | ${['eval20', 'extra', 'gangnam'].map((s) => (r.sets[s] ? `${r.sets[s].combined} / ${r.sets[s].astra}` : '–')).join(' | ')} |`);
  md.push('', '## Gangnam guards (a / b)', '', '| a vs b | reins front | lasso radius | lasso turns | bounce | knee lift | off-hand | impossible |', '|---|---|---|---|---|---|---|---|');
  for (const r of rows) if (r.guards) md.push(`| ${r.a} vs ${r.b} | ${['reinsFront', 'lassoR', 'lassoTurns', 'bounce', 'kneeLift', 'offHand', 'impossible'].map((g) => `${f(r.guards![g][0])} / ${f(r.guards![g][1])}`).join(' | ')} |`);
  writeFileSync(`${OUT}/${name}.md`, md.join('\n') + '\n');
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(rows, null, 1));
  console.log(md.join('\n'));
}

/** Per-prompt spread of the baseline over its reps: combined score and realism (the noise floor). */
function spread() {
  const reps = (val('--reps') ?? '1,2,3').split(',').map(Number);
  const keys = allKeys();
  const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)) * xs.length / Math.max(1, xs.length - 1)); };
  const rows = keys.map((k) => {
    const cs = reps.map((r) => get(k, `base@${r}`)).map((g) => (g ? jmean(g.clip.id) : NaN)).filter(Number.isFinite);
    const id = k.split('__')[1];
    const rs = reps.map((r) => rc[`base@${r}`]?.[id]).filter((x): x is number => Number.isFinite(x));
    const ids = new Set(reps.map((r) => get(k, `base@${r}`)?.clip.id).filter(Boolean));
    return { k, cMean: mean(cs), cSd: sd(cs), cRange: Math.max(...cs) - Math.min(...cs), rMean: mean(rs), rSd: rs.length > 1 ? sd(rs) : NaN, distinct: ids.size };
  });
  const md = ['# Baseline noise floor (per prompt over reps ' + reps.join(',') + ')', '', '| prompt | distinct clips | combined mean | combined sd | combined range | realism mean | realism sd |', '|---|---|---|---|---|---|---|'];
  for (const r of rows) md.push(`| ${r.k} | ${r.distinct} | ${f(r.cMean)} | ${f(r.cSd)} | ${f(r.cRange)} | ${f(r.rMean)} | ${f(r.rSd)} |`);
  md.push(`| **mean** | ${f(mean(rows.map((r) => r.distinct)), 2)} | ${f(mean(rows.map((r) => r.cMean)))} | ${f(mean(rows.map((r) => r.cSd)))} | ${f(mean(rows.map((r) => r.cRange)))} | ${f(mean(rows.map((r) => r.rMean)))} | ${f(mean(rows.map((r) => r.rSd)))} |`);
  const means = reps.map((r) => mean(keys.map((k) => { const g = get(k, `base@${r}`); return g ? jmean(g.clip.id) : NaN; })));
  md.push('', `Rep means (combined): ${means.map((x, i) => `r${reps[i]} ${f(x)}`).join(', ')}; spread of rep means ${f(Math.max(...means) - Math.min(...means))}.`);
  md.push(`Realism rep means: ${reps.map((r) => `r${r} ${f(rc[`base@${r}`]?.__mean ?? NaN)}`).join(', ')}.`);
  writeFileSync(`${OUT}/noise-floor.md`, md.join('\n') + '\n');
  console.log(md.join('\n'));
}

/** Side-by-side MP4 + strips (a top, b bottom) for a few prompts. */
async function render() {
  const [a, b] = splitPair(val('--compare') ?? 'base@1:base@2');
  const keys = allKeys();
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { labelledStrip } = await import('../src/humanoid/critic/context.js');
  const cap = await createCapturer();
  try {
    for (const k of keys) {
      const A = get(k, a), B = get(k, b);
      if (!A || !B) continue;
      const tag = `${k}__${a.replace(/[:@/]/g, '_')}_vs_${b.replace(/[:@/]/g, '_')}`;
      const strip = async (g: Got) => { const n = 8; const ts = Array.from({ length: n }, (_, i) => Math.round((g.clip.durationMs * (i + 0.5)) / n)); return labelledStrip(await cap.frames(g.clip, ts, { view: 'front34', width: 220, height: 264 }), ts.map((t) => `${(t / 1000).toFixed(1)}s`), { cols: n, tile: [220, 264] }); };
      const sharp = (await import('sharp')).default;
      const [sa, sb] = [await strip(A), await strip(B)];
      const ma = await sharp(sa).metadata(), mb = await sharp(sb).metadata();
      await sharp({ create: { width: Math.max(ma.width!, mb.width!), height: ma.height! + mb.height!, channels: 3, background: '#ffffff' } }).composite([{ input: sa, top: 0, left: 0 }, { input: sb, top: ma.height!, left: 0 }]).png().toFile(`${OUT}/video/${tag}__strip.png`);
      // mp4: frames at 30 fps from both clips, stacked, via ffmpeg
      const dir = mkdtempSync(join(tmpdir(), 'pipe-vid-'));
      const dur = Math.max(A.clip.durationMs, B.clip.durationMs);
      const ts = Array.from({ length: Math.ceil(dur / 33.33) }, (_, i) => Math.round(i * 33.33));
      const fa = await cap.frames(A.clip, ts.map((t) => Math.min(t, A.clip.durationMs)), { view: 'front34', width: 360, height: 432 });
      const fb = await cap.frames(B.clip, ts.map((t) => Math.min(t, B.clip.durationMs)), { view: 'front34', width: 360, height: 432 });
      for (let i = 0; i < ts.length; i++) await sharp({ create: { width: 720, height: 432, channels: 3, background: '#ffffff' } }).composite([{ input: fa[i], left: 0, top: 0 }, { input: fb[i], left: 360, top: 0 }]).png().toFile(join(dir, `f${String(i).padStart(4, '0')}.png`));
      spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-i', join(dir, 'f%04d.png'), '-pix_fmt', 'yuv420p', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', `${OUT}/video/${tag}.mp4`]);
      console.log(`  ${tag} (left/top = ${a}, right/bottom = ${b})`);
    }
  } finally { await cap.close(); }
}

if (cmd === 'record') await record();
else if (cmd === 'judge') await judge();
else if (cmd === 'realism') realism();
else if (cmd === 'report') await report();
else if (cmd === 'spread') spread();
else if (cmd === 'render') await render();
else console.error('usage: pipeline-eval.ts record | judge | realism | report | spread | render (see the header)');
process.exit(0);
