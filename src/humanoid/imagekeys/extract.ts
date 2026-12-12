// Pose extraction from one image. Four methods, all returning joints on our skeleton:
//   mediapipe : MediaPipe Pose Landmarker 3D world landmarks -> retargeter (landmarks.ts). Local, free, ~0.2 s.
//   bins      : Decisions API, one angle-bin choice question per pose parameter (bins.ts); each distribution becomes a
//               probability-weighted angle + confidence.  One call per image.
//   library   : Decisions API picks the nearest LIBRARY pose per body part (baseline; quantized to the library).
//   vlm       : Responses API (vision) returns the same pose parameters as JSON numbers.
// Node-only for mediapipe (needs a PoseLandmarker); the others are plain fetch.
import type { Euler, JointName, RootTransform, BodyPart } from '../types.js';
import { BODY_PARTS } from '../types.js';
import { callDecisions, type DecisionsResult } from '../../decide/client.js';
import { composePose } from '../compile.js';
import { posesFor } from '../poses.js';
import { groundOffset } from '../skeleton.js';
import { answersToParams, decisionQuestions, jointsToParams, paramQuestions, paramsToJoints, type PoseParams } from './bins.js';
import { faceCamera, fromMediaPipe, landmarksToPoses } from './landmarks.js';
import type { PoseLandmarker } from './mediapipe.js';
import { DEFAULT_LLM_MODEL, RESPONSES_URL, extractOutputText } from '../../decide/llm-provider.js';
import { estimateCost } from '../../judge/pricing.js';

export type ExtractMethod = 'mediapipe' | 'bins' | 'library' | 'vlm' | 'hybrid';

export interface Extraction {
  method: ExtractMethod;
  joints: Record<JointName, Euler>;
  root: RootTransform;
  latencyMs: number;
  costUsd: number;
  ok: boolean;
  /** 0..1 where available (bins: mean per-question confidence; library: min choice confidence). */
  confidence?: number;
  detail?: unknown;
}

const grounded = (joints: Record<JointName, Euler>, yaw = 0): RootTransform => {
  const r = { x: 0, y: 0, z: 0, yaw };
  r.y = groundOffset(joints, r);
  return r;
};

export const IMAGE_PREAMBLE =
  'The image shows a single articulated figure (a wooden artist\'s mannequin or a 3D mannequin), facing roughly toward the viewer ' +
  '(front or three-quarter view). Answer about the figure\'s own body: its own LEFT side appears on the RIGHT of the image. ' +
  'Judge 3D directions from the whole picture (foreshortening, overlap, shadows), not just the 2D silhouette.';

export async function extractMediaPipe(png: Buffer, mp: PoseLandmarker): Promise<Extraction> {
  const t0 = performance.now();
  const det = await mp.detect(png);
  if (!det) {
    const j = composePose({}).joints;
    return { method: 'mediapipe', joints: j, root: grounded(j), latencyMs: performance.now() - t0, costUsd: 0, ok: false, detail: { error: 'no pose' } };
  }
  const { landmarks, flipped } = faceCamera(fromMediaPipe(det.world));
  const [p] = landmarksToPoses([landmarks]);
  const vis = det.world.map((w) => w.visibility ?? 1);
  return {
    method: 'mediapipe', joints: p.joints, root: p.root, latencyMs: performance.now() - t0, costUsd: 0, ok: true,
    confidence: vis.reduce((a, b) => a + b, 0) / vis.length,
    detail: { flipped, image: det.image },
  };
}

export async function extractBins(png: Buffer, opts: { model?: string } = {}): Promise<Extraction> {
  const qs = paramQuestions();
  const r: DecisionsResult = await callDecisions(
    { input: IMAGE_PREAMBLE + ' Estimate the pose parameter asked in each question.', questions: decisionQuestions(qs), images: [{ data: png }] },
    { timeoutMs: 60_000, model: opts.model },
  );
  const answers: Record<string, { value: string; probability: number }[]> = {};
  for (const a of r.answers) if (a.type === 'choice') answers[a.name] = a.probabilities.length ? a.probabilities : [{ value: a.choice, probability: 1 }];
  const { params, confidence, top } = answersToParams(answers, qs);
  const joints = paramsToJoints(params);
  const confs = Object.values(confidence);
  return {
    method: 'bins', joints, root: grounded(joints), latencyMs: r.latencyMs, costUsd: r.costUsd, ok: true,
    confidence: confs.reduce((a, b) => a + b, 0) / Math.max(1, confs.length),
    detail: { params, confidence, top, usage: r.usage, model: r.model },
  };
}

export async function extractLibrary(png: Buffer, opts: { model?: string } = {}): Promise<Extraction> {
  const questions = BODY_PARTS.map((part) => ({
    type: 'choice' as const,
    name: part,
    instructions: `Which ${part.replace('_', ' ')} pose (the figure's own ${part.includes('left') ? 'LEFT' : part.includes('right') ? 'RIGHT' : ''} side) best matches the image?`,
    choices: posesFor(part).map((p) => ({ value: p.name, description: p.description })),
  }));
  const r = await callDecisions({ input: IMAGE_PREAMBLE + ' Pick the closest library pose for each body part.', questions, images: [{ data: png }] }, { timeoutMs: 60_000, model: opts.model });
  const poses = {} as Record<BodyPart, string>;
  let conf = 1;
  for (const part of BODY_PARTS) {
    const a = r.byName[part];
    poses[part] = a?.type === 'choice' ? a.choice : '';
    conf = Math.min(conf, a?.type === 'choice' ? a.confidence : 0);
  }
  const joints = composePose(poses).joints;
  return { method: 'library', joints, root: grounded(joints), latencyMs: r.latencyMs, costUsd: r.costUsd, ok: true, confidence: conf, detail: { poses, usage: r.usage } };
}

const num = (d: string) => ({ type: 'number', description: d });
const ARM_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    upperElev: num('upper arm (shoulder->elbow) elevation, degrees: 0 straight down, 90 horizontal, 180 straight up'),
    upperAz: num("upper arm horizontal direction, degrees: 0 forward, 90 out to the arm's own side, 180 backward, -45 across the body"),
    foreElev: num('forearm (elbow->wrist) elevation, same convention'),
    foreAz: num('forearm horizontal direction, same convention'),
  },
  required: ['upperElev', 'upperAz', 'foreElev', 'foreAz'],
};
const LEG_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    thighFlex: num('hip flexion, degrees: 0 thigh in line with the torso, 90 thigh at a right angle forward (sitting), negative = behind'),
    thighOut: num('thigh spread out to its own side, degrees (0..60)'),
    kneeFlex: num('knee bend, degrees: 0 straight .. 150 fully folded'),
  },
  required: ['thighFlex', 'thighOut', 'kneeFlex'],
};
export const PARAMS_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    leftArm: ARM_SCHEMA, rightArm: ARM_SCHEMA, leftLeg: LEG_SCHEMA, rightLeg: LEG_SCHEMA,
    spine: {
      type: 'object', additionalProperties: false,
      properties: { lean: num('torso forward bend from the hips, degrees (negative = backward)'), side: num("sideways bend, + toward the figure's own right"), twist: num("shoulders twisted, + toward the figure's own left") },
      required: ['lean', 'side', 'twist'],
    },
    head: {
      type: 'object', additionalProperties: false,
      properties: { pitch: num('head pitch relative to the torso, + looking down'), yaw: num("head turn relative to the chest, + toward the figure's own left") },
      required: ['pitch', 'yaw'],
    },
  },
  required: ['leftArm', 'rightArm', 'leftLeg', 'rightLeg', 'spine', 'head'],
};

export async function extractVlm(png: Buffer, opts: { model?: string; effort?: 'none' | 'low' | 'medium' } = {}): Promise<Extraction> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set');
  const model = opts.model ?? process.env.LLM_MODEL ?? DEFAULT_LLM_MODEL;
  const body = {
    model,
    input: [
      { role: 'developer', content: IMAGE_PREAMBLE + ' Measure the figure\'s pose as joint direction angles (degrees). Arm directions are in the body frame (as the arm points in space relative to the pelvis facing direction). Respond only with the JSON object.' },
      { role: 'user', content: [{ type: 'input_text', text: 'Pose parameters for this figure:' }, { type: 'input_image', image_url: `data:image/png;base64,${png.toString('base64')}` }] },
    ],
    text: { format: { type: 'json_schema', name: 'pose_params', strict: true, schema: PARAMS_SCHEMA } },
    reasoning: { effort: opts.effort ?? 'low' },
    store: false,
  };
  const t0 = performance.now();
  const res = await fetch(RESPONSES_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const json: any = await res.json().catch(() => undefined);
  const latencyMs = performance.now() - t0;
  if (!res.ok) throw new Error(`Responses API ${res.status}: ${json?.error?.message ?? 'error'}`);
  const text = extractOutputText(json);
  if (!text) throw new Error('Responses API returned no output_text');
  const params = JSON.parse(text) as PoseParams;
  const joints = paramsToJoints(params);
  const costUsd = estimateCost(model, json?.usage?.input_tokens ?? 0, json?.usage?.output_tokens ?? 0);
  return { method: 'vlm', joints, root: grounded(joints), latencyMs, costUsd, ok: true, detail: { params, usage: json?.usage, model: json?.model } };
}

export async function extractPose(method: ExtractMethod, png: Buffer, ctx: { mp?: PoseLandmarker; model?: string } = {}): Promise<Extraction> {
  switch (method) {
    case 'mediapipe':
      if (!ctx.mp) throw new Error('mediapipe extraction needs a PoseLandmarker');
      return extractMediaPipe(png, ctx.mp);
    case 'bins':
      return extractBins(png, { model: ctx.model });
    case 'library':
      return extractLibrary(png, { model: ctx.model });
    case 'vlm':
      return extractVlm(png, { model: ctx.model });
    case 'hybrid': {
      if (!ctx.mp) throw new Error('hybrid extraction needs a PoseLandmarker');
      const [m, b] = await Promise.all([extractMediaPipe(png, ctx.mp), extractBins(png, { model: ctx.model })]);
      return hybridExtraction(m, b);
    }
  }
}

/**
 * Hybrid: arms from MediaPipe (geometric, best on arm directions), trunk / head / legs from the decision model's
 * angle bins (best on lean, head and leg flexion, and immune to MediaPipe's front/back confusion on faceless heads).
 * Arm directions are carried over in the body frame (jointsToParams), so they stay put when the bins change the lean.
 */
export function hybridJoints(mpJoints: Record<JointName, Euler>, binParams: PoseParams): Record<JointName, Euler> {
  const mp = jointsToParams(mpJoints);
  return paramsToJoints({ ...binParams, leftArm: mp.leftArm, rightArm: mp.rightArm });
}

export function hybridExtraction(mp: Extraction, bins: Extraction): Extraction {
  const params = (bins.detail as { params: PoseParams }).params;
  const joints = mp.ok ? hybridJoints(mp.joints, params) : bins.joints;
  return {
    method: 'hybrid', joints, root: grounded(joints), latencyMs: Math.max(mp.latencyMs, bins.latencyMs), costUsd: mp.costUsd + bins.costUsd, ok: mp.ok || bins.ok,
    confidence: bins.confidence, detail: { params: { ...params, ...(mp.ok ? { leftArm: jointsToParams(mp.joints).leftArm, rightArm: jointsToParams(mp.joints).rightArm } : {}) }, mediapipeOk: mp.ok },
  };
}
