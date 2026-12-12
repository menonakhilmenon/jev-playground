// Image-generated keyframes, end to end:
//   prompt -> LLM plans K key poses (text, 2-5)                                     [Responses API, 1 call]
//          -> image model draws each key, EDIT-chained from our render of the previous extracted key (same mannequin,
//             camera and framing; the model sees the figure's real current state)  [Images API, K calls, sequential]
//          -> pose extraction (hybrid: MediaPipe arms + Decisions angle bins)       [local + Decisions API, K calls]
//          -> Decisions API per key: which body parts change (predicates), tempo / easing / hold / hold oscillation
//             (choices), from the previous and current key images                  [Decisions API, K calls]
//          -> assembleClip (engine in-betweens, overlap lag, idle layer)
// Node-only (needs a PoseLandmarker and a Capturer).
import { BODY_PARTS, EASINGS, HOLDS, TEMPOS, type BeatEasing, type BodyPart, type Euler, type Hold, type JointName, type Tempo } from '../types.js';
import { callDecisions, type DecisionQuestion } from '../../decide/client.js';
import { callResponsesJson } from '../direct/responses.js';
import { composePose } from '../compile.js';
import { DEFAULT_POSE } from '../poses.js';
import type { Capturer } from '../capture.js';
import type { PoseLandmarker } from './mediapipe.js';
import { editPrompt, generateImage, type ImageQuality } from './images.js';
import { extractBins, extractMediaPipe, hybridExtraction, type Extraction } from './extract.js';
import { assembleClip, CYCLES, type CycleChoice, type KeySpec } from './assemble.js';
import { poseClip } from './ledger.js';
import type { CompiledClip } from '../compile.js';

export interface PlannedKey { description: string; emotion: string }
export interface KeyPlan { prompt: string; keys: PlannedKey[]; costUsd: number; latencyMs: number }

export const PLANNER_PROMPT = [
  'You plan KEY POSES for a short full-body character animation of a wooden mannequin, the way an animator draws keys.',
  'Given a prompt, return 2-5 key poses in order (the neutral standing rest pose is implicit before the first key; do not list it).',
  'Each key is ONE held full-body pose an illustrator can draw: say what EVERY body part does (both arms with left/right from the',
  "character's own point of view, torso lean, head, legs and whether standing/sitting/kneeling). Concrete and visual, one sentence.",
  'Include extreme poses and important breakdowns only (e.g. a squat on the way down to the floor). If the action ends by returning',
  "to standing, add a final relaxed standing key. Repetitive motion (waving, nodding) is ONE key: the engine oscillates it.",
].join(' ');

export async function planKeys(prompt: string): Promise<KeyPlan> {
  const r = await callResponsesJson<{ keys: PlannedKey[] }>({
    developer: PLANNER_PROMPT,
    user: `Prompt: ${prompt}`,
    schemaName: 'key_plan',
    schema: {
      type: 'object', additionalProperties: false,
      properties: {
        keys: {
          type: 'array', minItems: 1, maxItems: 5,
          items: { type: 'object', additionalProperties: false, properties: { description: { type: 'string' }, emotion: { type: 'string' } }, required: ['description', 'emotion'] },
        },
      },
      required: ['keys'],
    },
  }, { reasoningEffort: 'low', timeoutMs: 60_000 }, 'PLANNER_MODEL');
  return { prompt, keys: r.parsed.keys.slice(0, 5), costUsd: r.costUsd, latencyMs: r.latencyMs };
}

export interface KeyDecision {
  tempo: Tempo; easing: BeatEasing; hold: Hold; cycle: CycleChoice;
  changes: Record<BodyPart, number>;
  probabilities: Record<string, { value: string; probability: number }[]>;
  costUsd: number; latencyMs: number;
}

const PART_TEXT: Record<BodyPart, string> = {
  head: 'head (looking direction)', spine: 'torso (lean, bend or twist)', left_arm: "own LEFT arm (appears on the image's right)",
  right_arm: "own RIGHT arm (appears on the image's left)", legs: 'legs / stance (standing, stepping, crouching, sitting)',
};

export function keyDecisionQuestions(): DecisionQuestion[] {
  const qs: DecisionQuestion[] = BODY_PARTS.map((p) => ({
    type: 'predicate' as const,
    name: `${p}_changes`,
    instructions: `Between the PREVIOUS key (first image) and THIS key (second image), does the figure's ${PART_TEXT[p]} move to a clearly different position? Small drawing differences do not count.`,
  }));
  qs.push(
    { type: 'choice', name: 'tempo', instructions: 'How fast should the move INTO this key be, given the prompt and mood?', choices: TEMPOS.map((v) => ({ value: v, description: { snappy: 'quick, energetic', normal: 'natural speed', slow: 'slow, heavy, tired or careful' }[v] })) },
    { type: 'choice', name: 'easing', instructions: 'Motion character of the move into this key.', choices: EASINGS.map((v) => ({ value: v, description: { linear: 'even, mechanical', ease_in_out: 'smooth start and stop (most natural moves)', ease_out: 'fast start, gentle landing', anticipate_overshoot: 'wind-up, then a lively overshoot and settle (cartoony, energetic)' }[v] })) },
    { type: 'choice', name: 'hold', instructions: 'How long should the pose be held once reached?', choices: HOLDS.map((v) => ({ value: v, description: { none: 'no hold, flow on', short: 'brief hold (~0.5 s)', long: 'long hold (~1 s), e.g. a bow or a final pose' }[v] })) },
    { type: 'choice', name: 'cycle', instructions: 'Does the action at this key repeat in place while held (e.g. a waving hand)?', choices: CYCLES.map((v) => ({ value: v, description: v === 'none' ? 'no repetition' : v.replace(/_/g, ' ') })) },
  );
  return qs;
}

export async function decideKey(prompt: string, plan: KeyPlan, index: number, prevImage: Buffer, curImage: Buffer): Promise<KeyDecision> {
  const k = plan.keys[index];
  const text = [
    `Animation prompt: "${prompt}". Key ${index + 1} of ${plan.keys.length}: ${k.description} (mood: ${k.emotion}).`,
    `All keys: ${plan.keys.map((x, i) => `${i + 1}. ${x.description}`).join(' ')}`,
    'First image: the previous key pose. Second image: this key pose. The figure faces the viewer; its own left appears on the image right.',
  ].join('\n');
  const r = await callDecisions({ input: text, questions: keyDecisionQuestions(), images: [{ data: prevImage }, { data: curImage }] }, { timeoutMs: 60_000 });
  const choice = <T extends string>(name: string, allowed: readonly T[], dflt: T): T => {
    const a = r.byName[name];
    return a?.type === 'choice' && (allowed as readonly string[]).includes(a.choice) ? (a.choice as T) : dflt;
  };
  const changes = {} as Record<BodyPart, number>;
  for (const p of BODY_PARTS) {
    const a = r.byName[`${p}_changes`];
    changes[p] = a?.type === 'predicate' ? a.probability : 1;
  }
  const probabilities: KeyDecision['probabilities'] = {};
  for (const a of r.answers) if (a.type === 'choice') probabilities[a.name] = a.probabilities;
  return {
    tempo: choice('tempo', TEMPOS, 'normal'), easing: choice('easing', EASINGS, 'ease_in_out'), hold: choice('hold', HOLDS, 'short'), cycle: choice('cycle', CYCLES, 'none'),
    changes, probabilities, costUsd: r.costUsd, latencyMs: r.latencyMs,
  };
}

export interface ImageKeysContext {
  mp: PoseLandmarker;
  capturer: Capturer;
  imageModel?: string;
  imageQuality?: ImageQuality;
  imageSize?: string;
  /** Called after every paid call (for a spend ledger). */
  onSpend?: (kind: string, model: string, costUsd: number, latencyMs: number, note: string) => void;
  log?: (msg: string) => void;
}

export interface KeyRun {
  plan: PlannedKey;
  /** Our render of the previous key, the image-edit input. */
  inputRender: Buffer;
  image: Buffer;
  imageCostUsd: number;
  imageLatencyMs: number;
  extraction: Extraction;
  /** Our render of the extracted pose (next key's edit input). */
  render: Buffer;
  decision: KeyDecision;
}

export interface ImageKeysRun {
  prompt: string;
  plan: KeyPlan;
  keys: KeyRun[];
  clip: CompiledClip;
  held: BodyPart[][];
  cost: { plan: number; images: number; extraction: number; decisions: number; total: number };
  latencyMs: { plan: number; images: number; extraction: number; decisions: number; wall: number };
}

export const RENDER_SIZE = { width: 512, height: 768 };

export async function renderPose(cap: Capturer, joints: Record<JointName, Euler>, id: string): Promise<Buffer> {
  const [png] = await cap.frames(poseClip(id, joints), [0], { view: 'front34', ...RENDER_SIZE });
  return png;
}

export async function runImageKeys(prompt: string, ctx: ImageKeysContext): Promise<ImageKeysRun> {
  const log = ctx.log ?? (() => {});
  const spend = ctx.onSpend ?? (() => {});
  const t0 = performance.now();
  const plan = await planKeys(prompt);
  spend('plan', 'llm', plan.costUsd, plan.latencyMs, prompt);
  log(`plan (${Math.round(plan.latencyMs)} ms): ${plan.keys.map((k) => k.description).join(' | ')}`);
  const lat = { plan: plan.latencyMs, images: 0, extraction: 0, decisions: 0, wall: 0 };
  const cost = { plan: plan.costUsd, images: 0, extraction: 0, decisions: 0, total: 0 };
  let prevJoints = composePose(DEFAULT_POSE).joints;
  let prevRender = await renderPose(ctx.capturer, prevJoints, 'rest');
  let prevImage = prevRender;
  const runs: KeyRun[] = [];
  for (const [i, pk] of plan.keys.entries()) {
    const img = await generateImage({ model: ctx.imageModel ?? 'gpt-image-2.5-flare', prompt: editPrompt(pk.description), images: [prevRender], size: ctx.imageSize ?? '1024x1536', quality: ctx.imageQuality ?? 'low' });
    spend('image-edit', img.model, img.costUsd, img.latencyMs, `${prompt} #${i}`);
    cost.images += img.costUsd;
    lat.images += img.latencyMs;
    const [mp, bins] = await Promise.all([extractMediaPipe(img.png, ctx.mp), extractBins(img.png)]);
    spend('extract-bins', 'decisions', bins.costUsd, bins.latencyMs, `${prompt} #${i}`);
    const ex = hybridExtraction(mp, bins);
    cost.extraction += ex.costUsd;
    lat.extraction += ex.latencyMs;
    const dec = await decideKey(prompt, plan, i, prevImage, img.png);
    spend('key-decision', 'decisions', dec.costUsd, dec.latencyMs, `${prompt} #${i}`);
    cost.decisions += dec.costUsd;
    lat.decisions += dec.latencyMs;
    const render = await renderPose(ctx.capturer, ex.joints, `${prompt}-${i}`);
    log(`key ${i + 1}: image ${Math.round(img.latencyMs)} ms $${img.costUsd.toFixed(4)}; mediapipe ${mp.ok ? 'ok' : 'FAILED'}; ${dec.tempo}/${dec.easing}/${dec.hold}/${dec.cycle}; changes ${BODY_PARTS.map((p) => `${p}=${dec.changes[p].toFixed(2)}`).join(' ')}`);
    runs.push({ plan: pk, inputRender: prevRender, image: img.png, imageCostUsd: img.costUsd, imageLatencyMs: img.latencyMs, extraction: ex, render, decision: dec });
    prevJoints = ex.joints;
    prevRender = render;
    prevImage = img.png;
  }
  const specs: KeySpec[] = runs.map((r) => ({ description: r.plan.description, joints: r.extraction.joints, tempo: r.decision.tempo, easing: r.decision.easing, hold: r.decision.hold, cycle: r.decision.cycle, changes: r.decision.changes }));
  const { clip, held } = assembleClip(prompt, specs);
  cost.total = cost.plan + cost.images + cost.extraction + cost.decisions;
  lat.wall = performance.now() - t0;
  return { prompt, plan, keys: runs, clip, held, cost, latencyMs: lat };
}
