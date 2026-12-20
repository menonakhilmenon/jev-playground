// Video-guided motion, variant B: the decision model fills in only what MediaPipe reads badly.
// On each selected keyframe, one Decisions call answers the image-keys angle-bin questions (bins.ts) on the video
// frame (cropped around the person). The answers are merged INTO the video pose (joint space), part by part:
//   policy 'theory' (default): head pitch/yaw, trunk lean/side/twist and knee bend from the bins (MediaPipe is weak
//     there); any arm or leg whose landmarks are low-confidence in the video (hidden, out of frame) wholly from the
//     bins; everything else (arm directions, thigh directions, pelvis tilt, facing) stays the video's;
//   policy 'hybrid': the image-keys hybrid (bins trunk/head/legs, MediaPipe arms; pelvis tilt dropped), for reference;
//   policy 'verified': as 'theory', but a part is filled only where the decision model says our render of the video
//     pose does NOT match the person (a per-part predicate on [frame, render]); matching parts keep the video.
// Pure merge functions + Node-side callers (plain fetch to the Decisions API).
import { BODY_PARTS, JOINTS, type BodyPart, type Euler, type JointName } from '../types.js';
import { clampEuler, eulerToQuat, fkFull, quatToEuler } from '../skeleton.js';
import { callDecisions, type DecisionQuestion, type DecisionsResult } from '../../decide/client.js';
import { answersToParams, armJoints, decisionQuestions, paramQuestions, type PoseParams } from '../imagekeys/bins.js';
import { hybridJoints, IMAGE_PREAMBLE } from '../imagekeys/extract.js';

export type FillPolicy = 'theory' | 'hybrid' | 'verified';

export const PERSON_PREAMBLE =
  'The image is a frame from a video of ONE real person (cropped around them). They may face the camera, be turned ' +
  'sideways or face away. Answer about the person\'s own body: their own LEFT and RIGHT (when they face the camera ' +
  'their left side appears on the RIGHT of the image; when they face away it appears on the left). Judge 3D directions ' +
  'from the whole picture (foreshortening, overlap, shadows), not just the 2D silhouette.';

export interface BinsReading {
  params: PoseParams;
  confidence: Record<string, number>;
  costUsd: number;
  latencyMs: number;
  model?: string;
}

/** One Decisions call: the 19 angle-bin questions on one image. */
export async function readBins(png: Buffer, opts: { subject?: 'person' | 'mannequin'; model?: string } = {}): Promise<BinsReading> {
  const qs = paramQuestions();
  const pre = opts.subject === 'mannequin' ? IMAGE_PREAMBLE : PERSON_PREAMBLE;
  const r: DecisionsResult = await callDecisions(
    { input: pre + ' Estimate the pose parameter asked in each question.', questions: decisionQuestions(qs), images: [{ data: png }] },
    { timeoutMs: 60_000, maxRetries: 4, model: opts.model },
  );
  const answers: Record<string, { value: string; probability: number }[]> = {};
  for (const a of r.answers) if (a.type === 'choice') answers[a.name] = a.probabilities.length ? a.probabilities : [{ value: a.choice, probability: 1 }];
  const { params, confidence } = answersToParams(answers, qs);
  return { params, confidence, costUsd: r.costUsd, latencyMs: r.latencyMs, model: r.model };
}

const copy = (j: Record<JointName, Euler>) => Object.fromEntries(JOINTS.map((n) => [n, [...j[n]] as Euler])) as Record<JointName, Euler>;

export interface FillOptions {
  policy?: FillPolicy;
  /** Video part confidences (0..1); parts below lowConf get the full bins reading. */
  conf?: Partial<Record<BodyPart, number>>;
  lowConf?: number;
  /** 'verified' policy: P(render matches the person) per part; parts below 0.5 are filled. */
  verified?: Partial<Record<BodyPart, number>>;
  /** Which fills to apply ('theory' / 'verified'): default all four. Used for the per-part ablation. */
  parts?: FillPart[];
}

export const FILL_PARTS = ['head', 'trunk', 'knee', 'lowvis'] as const;
export type FillPart = (typeof FILL_PARTS)[number];

/** Parts that the fill-in touches under a policy (for reports). */
export function filledParts(opts: FillOptions): BodyPart[] {
  const low = opts.lowConf ?? 0.5;
  const lowParts = BODY_PARTS.filter((p) => (opts.conf?.[p] ?? 1) < low);
  if (opts.policy === 'verified') return BODY_PARTS.filter((p) => (opts.verified?.[p] ?? 1) < 0.5 || lowParts.includes(p));
  return [...new Set<BodyPart>(['head', 'spine', 'legs', ...lowParts])];
}

/**
 * Merge a bins reading into a video pose (joint space). Trunk lean is matched from VERTICAL (the bins' lean is the
 * perceived bend of the torso), keeping the video's pelvis tilt so the legs keep their world direction; knee bend is
 * set and the ankle compensates (foot pitch kept); head pitch/yaw are relative to the chest.
 */
export function fillPose(video: Record<JointName, Euler>, bins: PoseParams, opts: FillOptions = {}): Record<JointName, Euler> {
  if (opts.policy === 'hybrid') return hybridJoints(video, bins);
  const low = opts.lowConf ?? 0.5;
  const isLow = (p: BodyPart) => (opts.conf?.[p] ?? 1) < low;
  const parts = new Set<FillPart>(opts.parts ?? FILL_PARTS);
  const lowOk = parts.has('lowvis');
  const want = (p: BodyPart) => (opts.policy === 'verified' ? (opts.verified?.[p] ?? 1) < 0.5 || (lowOk && isLow(p)) : true);
  const out = copy(video);
  if (want('spine') && parts.has('trunk')) {
    const h = out.hips;
    const R = bins.spine.lean - h[0];
    const sx = R >= 0 ? Math.min(50, 0.7 * R) : Math.max(-25, 0.55 * R);
    out.spine = [sx, 0.4 * bins.spine.twist, 0.5 * bins.spine.side];
    out.chest = [R - sx, 0.6 * bins.spine.twist, 0.5 * bins.spine.side];
  }
  if (want('head') && parts.has('head')) {
    out.neck = [0.4 * bins.head.pitch, 0.45 * bins.head.yaw, 0];
    out.head = [0.6 * bins.head.pitch, 0.55 * bins.head.yaw, 0];
  }
  for (const [s, leg] of [['l', bins.leftLeg], ['r', bins.rightLeg]] as const) {
    if (!want('legs') || !(parts.has('knee') || (lowOk && isLow('legs')))) break;
    const sg = s === 'l' ? 1 : -1;
    const hip = `${s}_hip` as JointName, knee = `${s}_knee` as JointName, ankle = `${s}_ankle` as JointName;
    const before = out[hip][0] + out[knee][0];
    if (lowOk && isLow('legs')) out[hip] = [-leg.thighFlex, 0, sg * Math.max(0, leg.thighOut)];
    out[knee] = [Math.max(0, leg.kneeFlex), 0, 0];
    // keep the foot's pitch: hip + knee + ankle (all about X) unchanged
    out[ankle] = [out[ankle][0] + before - (out[hip][0] + out[knee][0]), out[ankle][1], out[ankle][2]];
  }
  // clamp only what the fill-in wrote (the video's own joints, e.g. a deep pelvis tilt, stay as retargeted)
  for (const j of JOINTS) if (out[j].some((x, i) => x !== video[j][i])) out[j] = clampEuler(j, out[j]);
  // arms: hidden ones wholly from the bins; the others keep the VIDEO's world rotation at the shoulder (so a trunk fill
  // does not swing the arms with it): shoulder' = chest'^-1 * chest * shoulder; elbows / wrists are unchanged
  const trunkChanged = (['spine', 'chest'] as JointName[]).some((j) => out[j].some((x, i) => x !== video[j][i]));
  const lowArms = lowOk ? (['left', 'right'] as const).filter((s) => isLow(`${s}_arm` as BodyPart)) : [];
  const verifiedArms = opts.policy === 'verified' ? (['left', 'right'] as const).filter((s) => (opts.verified?.[`${s}_arm` as BodyPart] ?? 1) < 0.5) : [];
  const arms = [...new Set([...lowArms, ...verifiedArms])];
  if (arms.length || trunkChanged) {
    const chestNew = fkFull(out, { x: 0, y: 0, z: 0, yaw: 0 }).rot.chest;
    const chestOld = fkFull(video, { x: 0, y: 0, z: 0, yaw: 0 }).rot.chest;
    const carry = chestNew.clone().invert().multiply(chestOld);
    for (const s of ['left', 'right'] as const) {
      if (arms.includes(s)) {
        const aj = armJoints(s === 'left' ? bins.leftArm : bins.rightArm, s, chestNew);
        for (const [j, e] of Object.entries(aj) as Array<[JointName, Euler]>) out[j] = clampEuler(j, e);
      } else if (trunkChanged) {
        const sh = `${s[0]}_shoulder` as JointName;
        out[sh] = clampEuler(sh, quatToEuler(carry.clone().multiply(eulerToQuat(video[sh]))));
      }
    }
  }
  return out;
}

// ---------------- 'verified': does our render of the video pose match the person? ----------------

const PART_Q: Record<BodyPart, string> = {
  head: 'head (tilt up/down and turn left/right relative to the chest)',
  spine: 'torso (forward/backward lean, sideways bend, twist)',
  left_arm: "own LEFT arm (upper arm and forearm directions)",
  right_arm: "own RIGHT arm (upper arm and forearm directions)",
  legs: 'legs (thigh directions, knee bend, stance)',
};

export function verifyQuestions(): DecisionQuestion[] {
  return BODY_PARTS.map((p) => ({
    type: 'predicate' as const,
    name: `${p}_matches`,
    instructions: `Image 1 is the real person; image 2 is a 3D mannequin posed from an automatic reading of image 1 (the mannequin may be shown from a slightly different angle). Does the mannequin's ${PART_Q[p]} match the person's within about 20 degrees? Answer from the person's and the mannequin's OWN left/right.`,
  }));
}

export async function verifyParts(frame: Buffer, render: Buffer, opts: { model?: string } = {}): Promise<{ matches: Record<BodyPart, number>; costUsd: number; latencyMs: number }> {
  const r = await callDecisions({ input: 'Compare the pose of the person in image 1 with the mannequin in image 2, part by part.', questions: verifyQuestions(), images: [{ data: frame }, { data: render }] }, { timeoutMs: 60_000, maxRetries: 4, model: opts.model });
  const matches = {} as Record<BodyPart, number>;
  for (const p of BODY_PARTS) {
    const a = r.byName[`${p}_matches`];
    matches[p] = a?.type === 'predicate' ? a.probability : 1;
  }
  return { matches, costUsd: r.costUsd, latencyMs: r.latencyMs };
}
