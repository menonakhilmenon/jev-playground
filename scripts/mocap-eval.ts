// Experiments on real motion capture (converted by scripts/mocap-convert.ts) against the humanoid judge and pipeline.
//
//   npx tsx scripts/mocap-eval.ts tier1        (a) judge calibration on real motion (offline)
//   npx tsx scripts/mocap-eval.ts poses        (d) pose-library realism vs nearest real frame (offline)
//   npx tsx scripts/mocap-eval.ts tier2        (b) Tier 2 prompt retrieval matrix (Decisions API, ~$0.05)
//   npx tsx scripts/mocap-eval.ts generate     (c) prompt -> LLM planner -> router -> compileClip, + rules baseline
//   npx tsx scripts/mocap-eval.ts judge        (c) Tier 1/2/3 on real vs generated + compareClips
//   npx tsx scripts/mocap-eval.ts report       writes out/mocap/eval/report.md from the cached JSON
//   add --yes to run the paid phases after the printed estimate (otherwise they stop after estimating)
//
// Inputs: out/mocap/clips/*.json, out/mocap/sheets/*.png, data/mocap/catalog.json. Outputs: out/mocap/eval/*.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Quaternion } from 'three';
import { JOINTS, type BodyPart, type HumanoidClip, type JointName, type JointSample, type JointTrace, type SequenceDecision, type Vec3 } from '../src/humanoid/types.js';
import { fkFull, JOINT_LIMITS } from '../src/humanoid/skeleton.js';
import { sampleTrace } from '../src/humanoid/sample.js';
import { composePose } from '../src/humanoid/compile.js';
import { POSE_LIBRARY, poseMeta, PART_JOINTS } from '../src/humanoid/poses.js';
import {
  LIMITS, centerOfMass, compareClips, judgeHumanoid, recommendedSampleCount, runHumanoidChecks, runHumanoidTier2, type HumanoidCheckResult,
} from '../src/humanoid/judge/index.js';
import { supportPoints } from '../src/humanoid/judge/checks.js';
import { BONES, add, angleDeg, distToHull, distToSegment, hdist, scale, sub } from '../src/humanoid/judge/beats.js';
import { motionStats, type MotionStats } from '../src/humanoid/mocap/stats.js';
import { estimateCost } from '../src/judge/pricing.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');

const EVAL = 'out/mocap/eval';
mkdirSync(`${EVAL}/gen`, { recursive: true });
const phase = process.argv[2] ?? 'report';
const YES = process.argv.includes('--yes');

interface CatalogEntry { id: string; source: string; label: string; style: string; description: string; prompt: string; durationMs: number }
const catalog: CatalogEntry[] = JSON.parse(readFileSync('data/mocap/catalog.json', 'utf8'));
const loadClip = (id: string): HumanoidClip => JSON.parse(readFileSync(`out/mocap/clips/${id}.json`, 'utf8'));
const denseTrace = (clip: HumanoidClip) => sampleTrace(clip, recommendedSampleCount(clip));
const saveJson = (name: string, v: unknown) => writeFileSync(`${EVAL}/${name}`, JSON.stringify(v, null, 1));
const readJson = <T>(name: string): T | undefined => (existsSync(`${EVAL}/${name}`) ? (JSON.parse(readFileSync(`${EVAL}/${name}`, 'utf8')) as T) : undefined);

/** Same clip with beats re-cut into fixed windows (the judge infers move/airborne per beat when no decision). */
function windowed(clip: HumanoidClip, ms: number): HumanoidClip {
  return { ...clip, keys: clip.keys.map((k) => ({ ...k, beatIndex: Math.floor(k.tMs / ms) })) };
}

async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.round((s.length - 1) * p))] : NaN;
};

// =================================================================================================================
// (a) Tier 1 calibration
// =================================================================================================================

/** The quantities behind each Tier 1 check, measured without the check's skip logic. */
export interface Tier1Metrics {
  minJointY: number;
  /** max |lower ankle - standing ankle| (m) */
  groundDev: number;
  /** max horizontal drift of a planted ankle (planted = within plantedTolM of the standing height), whole clip */
  plantedSlide: number;
  /** same, only while the root is not travelling (root moved < 0.1 m within the surrounding 1 s window) */
  plantedSlideStationary: number;
  penetration: number;
  /** max CoM distance outside the support polygon (m) over grounded samples (excl. low-hips descents) */
  balanceOut: number;
  maxJointSpeed: number;
  maxBoneDegPerSec: number;
  maxAccel: number;
  maxYawDegPerSec: number;
}

function tier1Metrics(trace: JointTrace): Tier1Metrics {
  const S = trace.samples;
  const stand = Math.min(S[0].world.l_ankle[1], S[0].world.r_ankle[1]);
  let minJointY = Infinity, groundDev = 0, plantedSlide = 0, plantedSlideStationary = 0, penetration = 0, balanceOut = 0;
  let maxJointSpeed = 0, maxBone = 0, maxAccel = 0, maxYaw = 0;
  const travelling = (i: number) => {
    const t = S[i].t;
    const win = S.filter((s) => Math.abs(s.t - t) <= 500);
    return Math.max(...win.map((s) => hdist([s.root.x, 0, s.root.z], [win[0].root.x, 0, win[0].root.z]))) > 0.1;
  };
  for (const a of ['l_ankle', 'r_ankle'] as const) {
    let anchor: Vec3 | undefined;
    S.forEach((s, i) => {
      const p = s.world[a];
      if (p[1] > stand + LIMITS.plantedTolM) {
        anchor = undefined;
        return;
      }
      if (!anchor) {
        anchor = p;
        return;
      }
      const d = hdist(p, anchor);
      plantedSlide = Math.max(plantedSlide, d);
      if (!travelling(i)) plantedSlideStationary = Math.max(plantedSlideStationary, d);
    });
  }
  S.forEach((s, i) => {
    for (const j of JOINTS) minJointY = Math.min(minJointY, s.world[j][1]);
    groundDev = Math.max(groundDev, Math.abs(Math.min(s.world.l_ankle[1], s.world.r_ankle[1]) - stand));
    // limb penetration (same geometry as checkLimbThroughBody)
    const chest = add(s.world.chest, scale(sub(s.world.neck, s.world.chest), LIMITS.torsoTopToNeck));
    const nh = sub(s.world.head, s.world.neck);
    const nhLen = Math.hypot(...nh) || 1;
    const headC = add(s.world.head, scale(nh, LIMITS.headCenterAboveM / nhLen));
    for (const j of ['l_elbow', 'l_wrist', 'r_elbow', 'r_wrist'] as const) {
      const p = s.world[j];
      const dT = LIMITS.torsoRadiusM - distToSegment(p, s.world.hips, chest);
      const dH = LIMITS.headRadiusM - Math.hypot(p[0] - headC[0], p[1] - headC[1], p[2] - headC[2]);
      penetration = Math.max(penetration, dT, dH);
    }
    // balance
    const { feet, other } = supportPoints(s, stand);
    const pts = [...feet, ...other];
    if (pts.length && !(s.world.hips[1] < LIMITS.balanceLowHipsM && other.length === 0)) {
      const com = centerOfMass(s);
      balanceOut = Math.max(balanceOut, distToHull([com[0], com[2]], pts));
    }
    if (i === 0) return;
    const a = S[i - 1];
    const dt = (s.t - a.t) / 1000;
    if (dt <= 0) return;
    for (const j of JOINTS) maxJointSpeed = Math.max(maxJointSpeed, Math.hypot(...sub(s.world[j], a.world[j])) / dt);
    for (const [p, c] of BONES) maxBone = Math.max(maxBone, angleDeg(sub(a.world[c], a.world[p]), sub(s.world[c], s.world[p])) / dt);
    let dy = Math.abs(s.root.yaw - a.root.yaw) % 360;
    if (dy > 180) dy = 360 - dy;
    maxYaw = Math.max(maxYaw, dy / dt);
    if (i + 1 < S.length) {
      const n = S[i + 1];
      const dt2 = (n.t - s.t) / 1000;
      if (dt2 > 0)
        for (const j of JOINTS) {
          const v1 = scale(sub(s.world[j], a.world[j]), 1 / dt);
          const v2 = scale(sub(n.world[j], s.world[j]), 1 / dt2);
          maxAccel = Math.max(maxAccel, Math.hypot(...sub(v2, v1)) / ((dt + dt2) / 2));
        }
    }
  });
  return { minJointY, groundDev, plantedSlide, plantedSlideStationary, penetration, balanceOut, maxJointSpeed, maxBoneDegPerSec: maxBone, maxAccel, maxYawDegPerSec: maxYaw };
}

interface Tier1Row { id: string; label: string; checks: HumanoidCheckResult[]; checksWin: HumanoidCheckResult[]; m: Tier1Metrics; stats: MotionStats }

function runTier1(): Tier1Row[] {
  const rows: Tier1Row[] = [];
  for (const c of catalog) {
    const clip = loadClip(c.id);
    const trace = denseTrace(clip);
    const win = windowed(clip, 1000);
    rows.push({
      id: c.id,
      label: c.label,
      checks: runHumanoidChecks(clip, trace),
      checksWin: runHumanoidChecks(win, denseTrace(win)),
      m: tier1Metrics(trace),
      stats: motionStats(trace),
    });
  }
  saveJson('tier1.json', rows);
  console.log(`tier1: ${rows.length} clips`);
  return rows;
}

// =================================================================================================================
// (d) Pose-library realism
// =================================================================================================================

type PartKey = BodyPart;

/** Descriptor of one part's configuration: bone directions in the part's attachment frame, and orientations. */
interface PartDesc { dirs: Vec3[]; rot?: Quaternion }

function partDesc(fkr: ReturnType<typeof fkFull>, yaw: number, part: PartKey): PartDesc {
  const inv = (q: Quaternion) => q.clone().invert();
  const yawQ = new Quaternion().setFromAxisAngle({ x: 0, y: 1, z: 0 } as never, (yaw * Math.PI) / 180);
  const dirIn = (frame: Quaternion, a: JointName, b: JointName): Vec3 => {
    const v = fkr.pos[b].clone().sub(fkr.pos[a]).normalize().applyQuaternion(inv(frame));
    return [v.x, v.y, v.z];
  };
  if (part === 'left_arm' || part === 'right_arm') {
    const s = part === 'left_arm' ? 'l' : 'r';
    return { dirs: [dirIn(fkr.rot.chest, `${s}_shoulder`, `${s}_elbow`), dirIn(fkr.rot.chest, `${s}_elbow`, `${s}_wrist`)] };
  }
  if (part === 'head') return { dirs: [], rot: inv(fkr.rot.chest).multiply(fkr.rot.head) };
  if (part === 'spine') return { dirs: [], rot: inv(fkr.rot.hips).multiply(fkr.rot.chest) };
  return {
    dirs: [dirIn(yawQ, 'l_hip', 'l_knee'), dirIn(yawQ, 'l_knee', 'l_ankle'), dirIn(yawQ, 'r_hip', 'r_knee'), dirIn(yawQ, 'r_knee', 'r_ankle'), dirIn(yawQ, 'hips', 'spine')],
  };
}

function descDist(a: PartDesc, b: PartDesc): number {
  if (a.rot && b.rot) return (a.rot.angleTo(b.rot) * 180) / Math.PI;
  let s = 0;
  a.dirs.forEach((d, i) => (s += angleDeg(d, b.dirs[i])));
  return s / a.dirs.length;
}

interface PoseRealism { part: PartKey; name: string; dist: number; nearestClip: string; nearestT: number; libJoints: Record<string, number[]>; realJoints: Record<string, number[]> }

function runPoses(): PoseRealism[] {
  // Real frames at 10 fps from every clip.
  const frames: Array<{ clip: string; t: number; joints: HumanoidClip['keys'][number]['joints']; desc: Record<PartKey, PartDesc> }> = [];
  const parts: PartKey[] = ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
  for (const c of catalog) {
    const clip = loadClip(c.id);
    clip.keys.forEach((k, i) => {
      if (i % 3) return;
      const fkr = fkFull(k.joints, k.root);
      frames.push({ clip: c.id, t: k.tMs, joints: k.joints, desc: Object.fromEntries(parts.map((p) => [p, partDesc(fkr, k.root.yaw, p)])) as Record<PartKey, PartDesc> });
    });
  }
  const out: PoseRealism[] = [];
  for (const pose of POSE_LIBRARY) {
    const { joints } = composePose({ [pose.part]: pose.name });
    const root = { x: 0, y: 0, z: 0, yaw: 0 };
    const d = partDesc(fkFull(joints, root), 0, pose.part);
    let best = { dist: Infinity, f: frames[0] };
    for (const f of frames) {
      const dd = descDist(d, f.desc[pose.part]);
      if (dd < best.dist) best = { dist: dd, f };
    }
    const own = PART_JOINTS[pose.part];
    out.push({
      part: pose.part,
      name: pose.name,
      dist: r2(best.dist),
      nearestClip: best.f.clip,
      nearestT: best.f.t,
      libJoints: Object.fromEntries(own.map((j) => [j, joints[j].map((v) => Math.round(v))])),
      realJoints: Object.fromEntries(own.map((j) => [j, best.f.joints[j].map((v) => Math.round(v))])),
    });
  }
  saveJson('poses.json', { frames: frames.length, poses: out });
  console.log(`poses: ${out.length} library poses vs ${frames.length} real frames`);
  return out;
}

// =================================================================================================================
// Paid phases: cost estimates
// =================================================================================================================

const SHEET_TOKENS = 1600; // observed input tokens for one 3x3 sheet + text (Decisions API, see docs/probes/humanoid-judge.md)
const EST = {
  tier2: estimateCost(process.env.DECISIONS_MODEL ?? 'gpt-6-luna', SHEET_TOKENS + 400, 0),
  tier3: estimateCost(process.env.JUDGE_MODEL ?? 'gpt-5.5', 2600, 500),
  compare: 2 * estimateCost(process.env.JUDGE_MODEL ?? 'gpt-5.5', 4500, 350),
  generate: estimateCost('gpt-5.5', 700, 150) + estimateCost('gpt-6-luna', 6000, 0) + 0.5 * estimateCost('gpt-5.5', 3500, 400),
};

function confirm(label: string, usd: number): boolean {
  console.log(`[estimate] ${label}: ~$${usd.toFixed(3)}`);
  if (!YES) console.log('  (dry run; add --yes to spend)');
  return YES;
}

const spendLedger = (): Record<string, number> => readJson('spend.json') ?? {};
function addSpend(k: string, v: number) {
  const l = spendLedger();
  l[k] = (l[k] ?? 0) + v;
  saveJson('spend.json', l);
}

// =================================================================================================================
// (b) Tier 2 retrieval matrix
// =================================================================================================================

export const T2_CLIPS = [
  'bandai_bye_happy', 'bandai_bow_tired', 'bandai_wave-both-hands_normal', 'bandai_raise-up-right-hand_normal', 'bandai_walk_sad',
  'cmu_113_16_shrug', 'cmu_113_23_stretch_yawn', 'cmu_143_18_sit_getup', 'cmu_143_06_jump', 'cmu_111_17_pick_up',
  'cmu_143_23_punch', 'cmu_143_33_peekaboo', 'bandai_call_normal', 'cmu_13_29_jumping_jacks', 'bandai_kick_normal',
];
/** The 12 clips used for real-vs-generated. */
export const GEN_CLIPS = T2_CLIPS.slice(0, 12);

interface T2Cell { clip: string; promptOf: string; probs: Record<string, number>; costUsd?: number; titled?: boolean }

/**
 * Judge sheets WITHOUT the title bar: the capturer's default title prints the clip's prompt (and here the clip id,
 * which contains the label) into the image, which would leak the answer to matches_prompt.
 */
async function ensureUntitledSheets(ids: string[], extra: Array<{ key: string; clip: HumanoidClip }> = []): Promise<void> {
  mkdirSync(`${EVAL}/sheets`, { recursive: true });
  const todo = [
    ...ids.filter((id) => !existsSync(`${EVAL}/sheets/${id}.png`)).map((id) => ({ key: id, clip: loadClip(id) })),
    ...extra.filter((e) => !existsSync(`${EVAL}/sheets/${e.key}.png`)),
  ];
  if (!todo.length) return;
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { inPlace, rootSpread, SHEET_TRAVEL_LIMIT_M } = await import('./mocap-convert.js');
  const cap = await createCapturer();
  try {
    for (const { key, clip } of todo) {
      const shown = rootSpread(clip) > SHEET_TRAVEL_LIMIT_M ? inPlace(clip) : clip;
      writeFileSync(`${EVAL}/sheets/${key}.png`, await cap.contactSheet(shown, { title: false }));
    }
  } finally {
    await cap.close();
  }
}
const untitled = (key: string) => readFileSync(`${EVAL}/sheets/${key}.png`);

async function runTier2Matrix(): Promise<void> {
  const n = T2_CLIPS.length;
  if (!confirm(`tier2 matrix ${n}x${n} untitled + ${2 * n} titled-sheet controls = ${n * n + 2 * n} Decisions calls`, (n * n + 2 * n) * EST.tier2)) return;
  await ensureUntitledSheets(T2_CLIPS);
  const prev = readJson<T2Cell[]>('tier2-matrix.json') ?? [];
  const cells: Array<{ clip: string; promptOf: string; titled: boolean }> = [];
  for (const clip of T2_CLIPS) for (const p of T2_CLIPS) if (!prev.some((c) => c.clip === clip && c.promptOf === p && !c.titled)) cells.push({ clip, promptOf: p, titled: false });
  // Control: the titled sheet (prompt + id printed in the image) with the true and the next clip's prompt.
  for (const clip of T2_CLIPS) {
    const next = T2_CLIPS[(T2_CLIPS.indexOf(clip) + 1) % n];
    for (const p of [clip, next]) if (!prev.some((c) => c.clip === clip && c.promptOf === p && c.titled)) cells.push({ clip, promptOf: p, titled: true });
  }
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const res = await pool(cells, 6, async ({ clip, promptOf, titled }) => {
    const prompt = byId.get(promptOf)!.prompt;
    const sheet = titled ? readFileSync(`out/mocap/sheets/${clip}.png`) : untitled(clip);
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await runHumanoidTier2({ prompt, beats: [{ index: 0, phrase: prompt }] }, sheet, { includeBeats: false });
        return { clip, promptOf, titled, probs: Object.fromEntries(r.results.map((x) => [x.name, x.probability])), costUsd: r.costUsd } as T2Cell;
      } catch (e) {
        if (attempt >= 2) {
          console.warn(`tier2 ${clip} x ${promptOf}: ${(e as Error).message}`);
          return { clip, promptOf, titled, probs: {} } as T2Cell;
        }
      }
    }
  });
  const all = [...prev, ...res];
  saveJson('tier2-matrix.json', all);
  const cost = res.reduce((a, c) => a + (c.costUsd ?? 0), 0);
  addSpend('tier2-matrix', cost);
  console.log(`tier2: ${res.length} calls, $${cost.toFixed(4)}`);
}

// =================================================================================================================
// (c) Generate with the pipeline
// =================================================================================================================

interface GenRecord { clipId: string; prompt: string; mode: 'llm' | 'rules'; decision: SequenceDecision; clip: HumanoidClip; costUsd: number }

async function runGenerate(): Promise<void> {
  if (!confirm(`generate ${GEN_CLIPS.length} prompts (LlmPlanner + Decisions + LLM escalation)`, GEN_CLIPS.length * EST.generate)) return;
  const { LlmPlanner, RulesPlanner, HumanoidRouter, HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRulesProvider, POSE_SLOTS } = await import('../src/humanoid/direct/index.js');
  const { compileClip } = await import('../src/humanoid/compile.js');
  const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const planner = new LlmPlanner();
  const router = new HumanoidRouter({
    primary: new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: 0 }),
    escalation: new HumanoidLlmProvider(),
    fallback: new HumanoidRulesProvider(),
    tau: 0.5,
  });
  const rulesPlanner = new RulesPlanner();
  const rules = new HumanoidRulesProvider();
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const out: GenRecord[] = [];
  let spent = 0;
  for (const id of GEN_CLIPS) {
    const prompt = byId.get(id)!.prompt;
    const plan = await planner.plan(prompt);
    const decision = await router.decide(plan, POSES);
    const clip = compileClip(decision);
    const cost = (plan.costUsd ?? 0) + (decision.costUsd ?? 0);
    spent += cost;
    out.push({ clipId: id, prompt, mode: 'llm', decision, clip, costUsd: cost });
    const rplan = rulesPlanner.planSync(prompt);
    const rdec = await rules.decide(rplan, POSES);
    out.push({ clipId: id, prompt, mode: 'rules', decision: rdec, clip: compileClip(rdec), costUsd: 0 });
    console.log(`${id}: ${plan.beats.length} beats [${plan.beats.map((b) => b.phrase).join(' | ')}] escalated=${decision.escalated} $${cost.toFixed(4)} ${clip.durationMs}ms`);
  }
  saveJson('gen/generated.json', out);
  addSpend('generate', spent);
  console.log(`generate: $${spent.toFixed(4)}`);
}

// =================================================================================================================
// (c) Judge real vs generated
// =================================================================================================================

interface JudgeRow {
  clipId: string;
  kind: 'real' | 'llm' | 'rules';
  tier1Fails: string[];
  tier1Reward: number;
  t2?: Record<string, number>;
  t2Goodness?: number;
  t3?: Record<string, number>;
  t3Critique?: string;
  reward: number;
  costUsd: number;
  stats: MotionStats;
  m: Tier1Metrics;
  durationMs: number;
}

interface PairRow { clipId: string; winner: string; orders: string[]; reasons: string[]; costUsd: number }

async function runJudge(): Promise<void> {
  const gens = readJson<GenRecord[]>('gen/generated.json');
  if (!gens) throw new Error('run "generate" first');
  const n = GEN_CLIPS.length;
  const est = n * (2 * EST.tier3 + 3 * EST.tier2 + EST.compare);
  if (!confirm(`judge: Tier 2 x ${3 * n}, Tier 3 x ${2 * n}, compareClips x ${n}`, est)) return;
  const { combineHumanoidReward } = await import('../src/humanoid/judge/index.js');
  const byId = new Map(catalog.map((c) => [c.id, c]));
  await ensureUntitledSheets(GEN_CLIPS, gens.map((g) => ({ key: `${g.clipId}.${g.mode}`, clip: g.clip })));
  const rows: JudgeRow[] = readJson<JudgeRow[]>('judge.json') ?? [];
  const pairs: PairRow[] = readJson<PairRow[]>('pairs.json') ?? [];
  try {
    for (const id of GEN_CLIPS) {
      const prompt = byId.get(id)!.prompt;
      const real = { ...loadClip(id), prompt };
      const realSheet = untitled(id);
      const gen = gens.find((g) => g.clipId === id && g.mode === 'llm')!;
      const rul = gens.find((g) => g.clipId === id && g.mode === 'rules')!;
      const genSheet = untitled(`${id}.llm`);
      const rulSheet = untitled(`${id}.rules`);
      const items: Array<{ kind: JudgeRow['kind']; clip: HumanoidClip; decision?: SequenceDecision; sheet: Buffer; tier3: boolean }> = [
        { kind: 'real', clip: real, sheet: realSheet, tier3: true },
        { kind: 'llm', clip: gen.clip, decision: gen.decision, sheet: genSheet, tier3: true },
        { kind: 'rules', clip: rul.clip, decision: rul.decision, sheet: rulSheet, tier3: false },
      ];
      for (const it of items) {
        if (rows.some((r) => r.clipId === id && r.kind === it.kind)) continue;
        const trace = denseTrace(it.clip);
        const j = await judgeHumanoid({ clip: it.clip, trace, decision: it.decision, sheetPng: it.sheet, poseLibrary: undefined }, { tier2: true, tier3: it.tier3 });
        for (const e of j.errors) console.warn(`${id}/${it.kind} ${e.tier}: ${e.message}`);
        rows.push({
          clipId: id,
          kind: it.kind,
          tier1Fails: j.tier1.filter((c) => !c.pass).map((c) => c.name),
          tier1Reward: combineHumanoidReward(j.tier1),
          t2: j.tier2 ? Object.fromEntries(j.tier2.map((r) => [r.name, r.probability])) : undefined,
          t2Goodness: j.tier2Run?.globalGoodness,
          t3: j.tier3?.scores,
          t3Critique: j.tier3?.critique,
          reward: j.reward,
          costUsd: j.costUsd,
          stats: motionStats(trace),
          m: tier1Metrics(trace),
          durationMs: it.clip.durationMs,
        });
        addSpend('judge', j.costUsd);
        saveJson('judge.json', rows);
      }
      if (!pairs.some((p) => p.clipId === id)) {
        // Motion only: no decisions (they would reveal which clip is generated), same prompt, 3D sheets.
        const res = await compareClips(
          { clip: real, trace: denseTrace(real), sheetPng: realSheet },
          { clip: { ...gen.clip, prompt }, trace: denseTrace(gen.clip), sheetPng: genSheet },
        );
        pairs.push({ clipId: id, winner: res.winner === 'A' ? 'real' : res.winner === 'B' ? 'generated' : 'tie', orders: res.orders.map((o) => (o === 'A' ? 'real' : o === 'B' ? 'generated' : 'tie')), reasons: res.reasons, costUsd: res.costUsd });
        addSpend('compare', res.costUsd);
        saveJson('pairs.json', pairs);
      }
      console.log(`${id}: judged; spend so far $${Object.values(spendLedger()).reduce((a, b) => a + b, 0).toFixed(3)}`);
    }
  } finally {
    saveJson('judge.json', rows);
  }
}

// =================================================================================================================
// Report
// =================================================================================================================

function table(head: string[], rows: (string | number)[][]): string {
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

function report(): void {
  const md: string[] = [];
  const t1 = readJson<Tier1Row[]>('tier1.json');
  if (t1) {
    const names = t1[0].checks.map((c) => c.name);
    md.push(`## (a) Tier 1 on ${t1.length} real clips`, '');
    md.push(
      table(
        ['check', 'fail rate (single beat)', 'fail rate (1 s windows)', 'failing clips (single beat)'],
        names.map((n) => {
          const f1 = t1.filter((r) => !r.checks.find((c) => c.name === n)!.pass);
          const f2 = t1.filter((r) => !r.checksWin.find((c) => c.name === n)!.pass);
          return [n, `${f1.length}/${t1.length} (${pct(f1.length / t1.length)})`, `${f2.length}/${t1.length} (${pct(f2.length / t1.length)})`, f1.map((r) => r.id.replace(/^(bandai|cmu)_/, '')).join(', ')];
        }),
      ),
      '',
    );
    const keys = Object.keys(t1[0].m) as (keyof Tier1Metrics)[];
    const lim: Partial<Record<keyof Tier1Metrics, string>> = {
      minJointY: `>= ${LIMITS.floorTolM}`,
      groundDev: `<= ${LIMITS.groundedTolM}`,
      plantedSlide: `<= ${LIMITS.footSlideM}`,
      plantedSlideStationary: `<= ${LIMITS.footSlideM}`,
      penetration: `<= ${LIMITS.penetrationTolM}`,
      balanceOut: `<= ${LIMITS.balanceMarginM}`,
      maxJointSpeed: `<= ${LIMITS.maxJointSpeed}`,
      maxBoneDegPerSec: `<= ${LIMITS.maxBoneDegPerSec}`,
      maxAccel: `<= ${LIMITS.maxAccel}`,
      maxYawDegPerSec: `<= ${LIMITS.maxYawDegPerSec}`,
    };
    md.push('Per-clip maxima of the quantities behind each check (distribution over clips):', '');
    md.push(table(['metric', 'limit', 'p10', 'p50', 'p90', 'max', 'clips beyond limit'], keys.map((k) => {
      const xs = t1.map((r) => r.m[k]);
      const L = lim[k] ?? '';
      const thr = Number(L.replace(/[^\d.-]/g, ''));
      const beyond = L.startsWith('>=') ? xs.filter((x) => x < thr).length : xs.filter((x) => x > thr).length;
      return [k, L, r2(q(xs, 0.1)), r2(q(xs, 0.5)), r2(q(xs, 0.9)), r2(Math.max(...xs)), beyond];
    })), '');
    md.push('Failure details (single beat):', '');
    for (const r of t1) {
      const f = r.checks.filter((c) => !c.pass);
      if (f.length) md.push(`- **${r.id}**: ${f.map((c) => `${c.name}: ${c.detail.slice(0, 160)}`).join(' / ')}`);
    }
    md.push('');
  }
  const conv = existsSync('out/mocap/convert.json') ? (JSON.parse(readFileSync('out/mocap/convert.json', 'utf8')) as Array<{ id: string; info: { limitViolations: Record<string, number>; limitExcess: Record<string, number> } }>) : undefined;
  if (conv) {
    md.push('## Joint limits vs real motion', '');
    const js = [...new Set(conv.flatMap((c) => Object.keys(c.info.limitViolations)))];
    md.push(table(['joint', 'limits [x],[y],[z]', 'clips with >5% keys outside', 'median worst excess (deg)', 'max excess'], js.map((j) => {
      const hit = conv.filter((c) => (c.info.limitViolations[j] ?? 0) > 0.05);
      const ex = conv.map((c) => c.info.limitExcess[j]).filter((v): v is number => v !== undefined);
      return [j, JSON.stringify(JOINT_LIMITS[j as JointName]), `${hit.length}/${conv.length}`, q(ex, 0.5), Math.max(...ex)];
    })), '');
  }
  const pm = readJson<{ frames: number; poses: PoseRealism[] }>('poses.json');
  if (pm) {
    md.push(`## (d) Pose library vs nearest real frame (${pm.frames} frames)`, '');
    const sorted = [...pm.poses].sort((a, b) => b.dist - a.dist);
    md.push(table(['part', 'pose', 'nearest dist (deg)', 'nearest real frame', 'library joints', 'nearest real joints'], sorted.map((p) => [p.part, p.name, p.dist, `${p.nearestClip} @${p.nearestT}ms`, JSON.stringify(p.libJoints), JSON.stringify(p.realJoints)])), '');
  }
  const mat = readJson<T2Cell[]>('tier2-matrix.json');
  if (mat?.length) {
    md.push('## (b) Tier 2 matches_prompt retrieval', '');
    const rows = T2_CLIPS.map((clip) => {
      const cells = mat.filter((c) => c.clip === clip && !c.titled && c.probs.matches_prompt !== undefined);
      const t = cells.find((c) => c.promptOf === clip)?.probs.matches_prompt ?? NaN;
      const others = cells.filter((c) => c.promptOf !== clip).map((c) => c.probs.matches_prompt);
      const best = [...cells].sort((a, b) => b.probs.matches_prompt - a.probs.matches_prompt)[0];
      const rank = 1 + others.filter((o) => o > t).length;
      // "mismatched prompt": the next clip's prompt (fixed derangement)
      const mis = cells.find((c) => c.promptOf === T2_CLIPS[(T2_CLIPS.indexOf(clip) + 1) % T2_CLIPS.length])?.probs.matches_prompt ?? NaN;
      return { clip, t, mis, meanOther: others.reduce((a, b) => a + b, 0) / others.length, maxOther: Math.max(...others), rank, top: best?.promptOf, pu: cells.find((c) => c.promptOf === clip)?.probs };
    });
    md.push(table(['clip', 'P(match | true prompt)', 'P(match | next clip prompt)', 'mean P over 14 wrong prompts', 'max wrong', 'rank of true prompt (of 15)', 'pose_unnatural', 'off_balance', 'limb_through_body'], rows.map((r) => [r.clip, r2(r.t), r2(r.mis), r2(r.meanOther), r2(r.maxOther), r.rank, r2(r.pu?.pose_unnatural ?? NaN), r2(r.pu?.off_balance ?? NaN), r2(r.pu?.limb_through_body ?? NaN)])), '');
    const top1 = rows.filter((r) => r.rank === 1).length;
    const pairwise = rows.filter((r) => r.t > r.mis).length;
    const tc = (clip: string, p: string) => mat.find((c) => c.titled && c.clip === clip && c.promptOf === p)?.probs.matches_prompt;
    const titledRows = rows.map((r) => ({ t: tc(r.clip, r.clip), m: tc(r.clip, T2_CLIPS[(T2_CLIPS.indexOf(r.clip) + 1) % T2_CLIPS.length]), ut: r.t, um: r.mis })).filter((x) => x.t !== undefined && x.m !== undefined);
    if (titledRows.length) {
      const mean = (xs: number[]) => r2(xs.reduce((a, b) => a + b, 0) / xs.length);
      md.push(`Title-leak control (${titledRows.length} clips; titled sheet prints the true prompt and clip id): mean P(match | true) titled ${mean(titledRows.map((x) => x.t!))} vs untitled ${mean(titledRows.map((x) => x.ut))}; mean P(match | wrong) titled ${mean(titledRows.map((x) => x.m!))} vs untitled ${mean(titledRows.map((x) => x.um))}.`, '');
    }
    md.push(`True vs next-clip prompt: true wins ${pairwise}/${rows.length}; mean gap ${r2(rows.reduce((a, r) => a + r.t - r.mis, 0) / rows.length)}. Top-1 retrieval among 15 prompts: ${top1}/${rows.length}; mean rank ${r2(rows.reduce((a, r) => a + r.rank, 0) / rows.length)}. Mean P(true) ${r2(rows.reduce((a, r) => a + r.t, 0) / rows.length)} vs mean P(wrong) ${r2(rows.reduce((a, r) => a + r.meanOther, 0) / rows.length)}.`, '');
  }
  const jr = readJson<JudgeRow[]>('judge.json');
  const pr = readJson<PairRow[]>('pairs.json');
  const gens = readJson<GenRecord[]>('gen/generated.json');
  if (jr?.length) {
    md.push('## (c) Real vs generated', '');
    md.push(table(['clip', 'kind', 'dur (s)', 'Tier 1 fails', 'T2 matches_prompt', 'T2 pose_unnatural', 'T2 goodness (fixed)', 'T3 adh/nat/wgt/tim/exp', 'reward'], jr.map((r) => [
      r.clipId, r.kind, r2(r.durationMs / 1000), r.tier1Fails.join(', ') || '-', r2(r.t2?.matches_prompt ?? NaN), r2(r.t2?.pose_unnatural ?? NaN), r2(r.t2Goodness ?? NaN),
      r.t3 ? ['prompt_adherence', 'naturalness', 'weight_and_balance', 'timing_and_spacing', 'expressiveness'].map((k) => r.t3![k]).join('/') : '-', r2(r.reward),
    ])), '');
    const agg = (kind: string, f: (r: JudgeRow) => number | undefined) => {
      const xs = jr.filter((r) => r.kind === kind).map(f).filter((v): v is number => v !== undefined && Number.isFinite(v));
      return xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : '-';
    };
    const kinds = ['real', 'llm', 'rules'];
    const rubric = (k: string) => (r: JudgeRow) => r.t3?.[k];
    md.push('Means:', '');
    md.push(table(['metric', ...kinds], [
      ['Tier 1 checks failed (count)', ...kinds.map((k) => agg(k, (r) => r.tier1Fails.length))],
      ['T2 matches_prompt', ...kinds.map((k) => agg(k, (r) => r.t2?.matches_prompt))],
      ['T2 pose_unnatural', ...kinds.map((k) => agg(k, (r) => r.t2?.pose_unnatural))],
      ['T2 off_balance', ...kinds.map((k) => agg(k, (r) => r.t2?.off_balance))],
      ...['prompt_adherence', 'naturalness', 'weight_and_balance', 'timing_and_spacing', 'expressiveness'].map((k) => [`T3 ${k}`, ...kinds.map((kk) => agg(kk, rubric(k)))]),
      ['combined reward', ...kinds.map((k) => agg(k, (r) => r.reward))],
      ['duration (s)', ...kinds.map((k) => agg(k, (r) => r.durationMs / 1000))],
      ['limb speed p50 (m/s, root-relative)', ...kinds.map((k) => agg(k, (r) => r.stats.limbSpeed.p50))],
      ['limb speed p95', ...kinds.map((k) => agg(k, (r) => r.stats.limbSpeed.p95))],
      ['limb speed max', ...kinds.map((k) => agg(k, (r) => r.stats.limbSpeed.max))],
      ['still fraction (all joints < 0.1 m/s)', ...kinds.map((k) => agg(k, (r) => r.stats.stillFrac))],
      ['hips height range (m)', ...kinds.map((k) => agg(k, (r) => r.stats.hipsHeight.range))],
      ['wrist height range (m)', ...kinds.map((k) => agg(k, (r) => r.stats.wristHeight.range))],
      ['root travel (m)', ...kinds.map((k) => agg(k, (r) => r.stats.rootTravel))],
      ['max accel (m/s^2)', ...kinds.map((k) => agg(k, (r) => r.m.maxAccel))],
    ]), '');
    md.push('Per clip motion stats (real / llm / rules):', '');
    md.push(table(['clip', 'duration s', 'limb p95 m/s', 'still frac', 'hips range m', 'wrist range m', 'root travel m'], GEN_CLIPS.map((id) => {
      const g = (k: string) => jr.find((r) => r.clipId === id && r.kind === k);
      const tri = (f: (r: JudgeRow) => number) => kinds.map((k) => (g(k) ? r2(f(g(k)!)) : '-')).join(' / ');
      return [id, tri((r) => r.durationMs / 1000), tri((r) => r.stats.limbSpeed.p95), tri((r) => r.stats.stillFrac), tri((r) => r.stats.hipsHeight.range), tri((r) => r.stats.wristHeight.range), tri((r) => r.stats.rootTravel)];
    })), '');
  }
  if (gens?.length) {
    md.push('Generated plans (LLM pipeline):', '');
    for (const g of gens.filter((x) => x.mode === 'llm')) {
      md.push(`- **${g.clipId}** "${g.prompt}": ${g.decision.beats.map((b) => `[${g.decision.plan.beats.find((x) => x.index === b.beatIndex)?.phrase}] ${(['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const).map((p) => b.poses[p]).join('/')} ${b.root} ${b.tempo}`).join(' → ')} (${g.clip.durationMs} ms, $${g.costUsd.toFixed(4)})`);
    }
    md.push('');
  }
  if (pr?.length) {
    const realWins = pr.filter((p) => p.winner === 'real').length;
    const genWins = pr.filter((p) => p.winner === 'generated').length;
    const ordersReal = pr.flatMap((p) => p.orders).filter((o) => o === 'real').length;
    md.push(`### compareClips (both orders; inconsistent = tie)`, '', `Real preferred ${realWins}/${pr.length}, generated ${genWins}/${pr.length}, tie ${pr.length - realWins - genWins}/${pr.length}. Single-order verdicts favoring real: ${ordersReal}/${pr.length * 2}.`, '');
    md.push(table(['clip', 'winner', 'order 1 / order 2', 'reason (order 1)'], pr.map((p) => [p.clipId, p.winner, p.orders.join(' / '), p.reasons[0].replace(/\|/g, '/').slice(0, 220)])), '');
  }
  const spend = spendLedger();
  md.push(`Estimated live spend (ledger): ${Object.entries(spend).map(([k, v]) => `${k} $${v.toFixed(4)}`).join(', ')}; total $${Object.values(spend).reduce((a, b) => a + b, 0).toFixed(4)}.`);
  writeFileSync(`${EVAL}/report.md`, md.join('\n') + '\n');
  console.log(`wrote ${EVAL}/report.md`);
}

async function main() {
  console.log(`[estimates per call] tier2 $${EST.tier2.toFixed(5)}, tier3 $${EST.tier3.toFixed(4)}, compareClips $${EST.compare.toFixed(4)}, generate $${EST.generate.toFixed(4)}`);
  if (phase === 'tier1') runTier1();
  else if (phase === 'poses') runPoses();
  else if (phase === 'tier2') await runTier2Matrix();
  else if (phase === 'generate') await runGenerate();
  else if (phase === 'judge') await runJudge();
  else if (phase === 'estimate') {
    const n = T2_CLIPS.length;
    const g = GEN_CLIPS.length;
    const total = n * n * EST.tier2 + g * EST.generate + g * (2 * EST.tier3 + 3 * EST.tier2 + EST.compare);
    console.log(`total planned: ~$${total.toFixed(3)}`);
  }
  if (phase !== 'estimate') report();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export type { JointSample };
