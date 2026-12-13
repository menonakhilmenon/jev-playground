// Custom part poses for the self-correct pass (docs/selfcorrect.md): when no library pose stages a script direction,
// the decision model answers the imagekeys angle-bin questions (imagekeys/bins.ts) about the TEXT direction; each
// distribution becomes a probability-weighted continuous angle, the part's joints are solved on our skeleton
// (arms by direction via poses.ts leftArm, with the beat's real spine), clamped by JOINT_LIMITS, guarded against
// the arm passing through the torso/head and projected into the anatomically feasible set (anatomy/feasible.ts). The same parametrization measures a rendered pose (we know its exact
// joints) against the target, per bone, which is the verifier's angle check.
//
// Pure; browser-safe (three math only).
import { Vector3 } from 'three';
import type { DecisionQuestion } from '../decide/client.js';
import { BODY_PARTS, type BodyPart, type CustomPartPose, type Euler, type JointName } from './types.js';
import { clampEuler, type JointPose } from './skeleton.js';
import { PART_JOINTS } from './poses.js';
import { armIntrusion, hashString } from './compile.js';
import { projectFeasible } from './anatomy/feasible.js';
import {
  NEUTRAL_PARAMS, armDir, binsToAngle, getParam, jointsToParams, paramQuestions, paramsToJoints, setParam,
  type ParamQuestion, type PoseParams,
} from './imagekeys/bins.js';

/** Angle-bin questions (bins.ts names) that define each part. */
export const PART_PARAMS: Record<BodyPart, string[]> = {
  left_arm: ['left_upper_arm_elevation', 'left_upper_arm_direction', 'left_forearm_elevation', 'left_forearm_direction'],
  right_arm: ['right_upper_arm_elevation', 'right_upper_arm_direction', 'right_forearm_elevation', 'right_forearm_direction'],
  legs: ['left_thigh_flexion', 'left_thigh_outward', 'left_knee_flexion', 'right_thigh_flexion', 'right_thigh_outward', 'right_knee_flexion'],
  spine: ['torso_lean', 'torso_side_bend', 'torso_twist'],
  head: ['head_pitch', 'head_yaw'],
};
const QS = new Map(paramQuestions().map((q) => [q.name, q]));
export const paramQuestion = (name: string): ParamQuestion => QS.get(name)!;

const PART_NAME: Record<BodyPart, string> = { head: 'head', spine: 'torso', left_arm: "left arm (the character's own left)", right_arm: "right arm (the character's own right)", legs: 'legs' };
const q = (s: string) => `"${s.replace(/"/g, "'")}"`;

/**
 * Text-direction angle-bin questions for some parts of one beat (no image): "picture a person performing this note;
 * how high does the right upper arm point?". `prefix` namespaces phases of a cycle (A__ / B__).
 */
export function textParamQuestions(parts: { part: BodyPart; direction: string }[], ctx: { action: string; phase?: string; prefix?: string }): DecisionQuestion[] {
  const out: DecisionQuestion[] = [];
  for (const { part, direction } of parts) {
    for (const name of PART_PARAMS[part]) {
      const pq = paramQuestion(name);
      out.push({
        type: 'choice',
        name: `${ctx.prefix ?? ''}${name}`,
        instructions: `Beat ${q(ctx.action)}. Director's note for the ${PART_NAME[part]}: ${q(direction)}.${ctx.phase ? ` ${ctx.phase}` : ''} ` +
          `Picture a person performing exactly this note, at the moment the pose is fully reached. ${pq.instructions.replace(/\s*\(when the figure faces the viewer[^)]*\)/, '')}`,
        choices: pq.bins.map((b) => ({ value: b.value, description: b.description })),
      });
    }
  }
  return out;
}

export interface PartTarget {
  part: BodyPart;
  /** Full params: the part's own from the answers, others neutral. */
  params: PoseParams;
  /** Per-question confidence (0..1) and top bin. */
  confidence: Record<string, number>;
  top: Record<string, string>;
  /** Mean confidence over the part's questions. */
  meanConfidence: number;
}

/** Decisions answers (name -> distribution) -> the part's probability-weighted target params. Pure. */
export function partTargetFromAnswers(part: BodyPart, answers: Record<string, { value: string; probability: number }[] | undefined>, prefix = ''): PartTarget {
  const params = structuredClone(NEUTRAL_PARAMS);
  const confidence: Record<string, number> = {};
  const top: Record<string, string> = {};
  for (const name of PART_PARAMS[part]) {
    const pq = paramQuestion(name);
    const a = answers[`${prefix}${name}`];
    if (!a?.length) { confidence[name] = 0; continue; }
    const est = binsToAngle(pq, a);
    setParam(params, pq.path, est.angle);
    confidence[name] = est.confidence;
    top[name] = est.top;
  }
  const cs = PART_PARAMS[part].map((n) => confidence[n] ?? 0);
  return { part, params, confidence, top, meanConfidence: cs.reduce((x, y) => x + y, 0) / cs.length };
}

/** Copy one part's params from `src` into a copy of `base`. */
export function withPartParams(base: PoseParams, src: PoseParams, part: BodyPart): PoseParams {
  const out = structuredClone(base);
  for (const name of PART_PARAMS[part]) {
    const path = paramQuestion(name).path;
    setParam(out, path, getParam(src, path));
  }
  return out;
}

/** The part's joints only (clamped by JOINT_LIMITS). */
export function pickPart(part: BodyPart, joints: Partial<Record<JointName, Euler>>): Partial<Record<JointName, Euler>> {
  const out: Partial<Record<JointName, Euler>> = {};
  for (const j of PART_JOINTS[part]) if (joints[j]) out[j] = clampEuler(j, joints[j]!);
  return out;
}

/**
 * Solve a part's joints for target params in the context of the beat's whole pose (`base`: the rest of the body as
 * staged, so an arm direction is measured against the real torso lean). Arms then pass the self-collision guard.
 */
export function solvePart(part: BodyPart, target: PoseParams, base: JointPose): Partial<Record<JointName, Euler>> {
  const t = part === 'legs' ? capStance(target) : target;
  const merged = withPartParams(jointsToParams(base), t, part);
  const full = paramsToJoints(merged);
  // keep the base's own joints for everything but this part (paramsToJoints re-derives them approximately)
  let joints = pickPart(part, full);
  if (part === 'left_arm' || part === 'right_arm') joints = guardArm(part, joints, base);
  // anatomy (docs/anatomy.md): the solved part is projected into what a human body can do, in the beat's context
  // (angle bins pick each bone's direction independently: the twist that joins them can be impossible)
  return pickPart(part, projectFeasible({ ...base, ...joints } as JointPose));
}

/**
 * The angle bins were written for reading pictures: "spread wide" is 45 degrees, a split when both legs do it. From a
 * text direction ("stand wide", "feet apart") a standing leg is capped at STANCE_MAX_OUT degrees of abduction.
 */
export const STANCE_MAX_OUT = 22;
export function capStance(p: PoseParams): PoseParams {
  const out = structuredClone(p);
  for (const l of [out.leftLeg, out.rightLeg]) if (l.kneeFlex < 60 && l.thighFlex < 45) l.thighOut = Math.min(STANCE_MAX_OUT, l.thighOut);
  return out;
}

/** Steps tried (forward flexion deg, abduction deg) when a solved arm intrudes into the torso / head. */
const GUARD_STEPS: [number, number][] = [[0, 10], [15, 0], [15, 10], [30, 0], [0, 20], [30, 15], [45, 0], [0, 35], [45, 25]];
/** Max allowed intrusion (m) of the elbow / wrist into the torso or head capsules (the library's cross_chest sits ~0.01). */
export const INTRUSION_LIMIT = 0.02;

/** Self-collision guard: nudge the shoulder forward / outward until the arm clears the body (or the best try). */
export function guardArm(part: 'left_arm' | 'right_arm', joints: Partial<Record<JointName, Euler>>, base: JointPose): Partial<Record<JointName, Euler>> {
  const side = part === 'left_arm' ? 'l' : 'r';
  const sh = `${side}_shoulder` as JointName;
  const full = { ...base, ...joints } as JointPose;
  const d0 = armIntrusion(full, side);
  if (d0 <= INTRUSION_LIMIT) return joints;
  let best = { j: joints, d: d0 };
  for (const [fwd, ab] of GUARD_STEPS) {
    const s = full[sh];
    const cand = { ...joints, [sh]: clampEuler(sh, [s[0] - fwd, s[1], s[2] + (side === 'l' ? ab : -ab)]) };
    const d = armIntrusion({ ...base, ...cand } as JointPose, side);
    if (d <= INTRUSION_LIMIT) return cand;
    if (d < best.d) best = { j: cand, d };
  }
  return best.j;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'pose';
const r1 = (x: number) => Math.round(x * 10) / 10 + 0;

/** A named custom pose (name = content hash, so the same joints always get the same name). */
export function makeCustomPose(part: BodyPart, joints: Partial<Record<JointName, Euler>>, label: string, source: 'custom' | 'reference' = 'custom'): CustomPartPose {
  const rounded: Partial<Record<JointName, Euler>> = {};
  for (const j of PART_JOINTS[part]) if (joints[j]) rounded[j] = joints[j]!.map(r1) as Euler;
  const name = `c_${slug(label)}_${hashString(JSON.stringify([part, rounded]))}`;
  return { name, part, description: `${source === 'reference' ? 'reference image' : 'custom'}: ${label}`.slice(0, 160), joints: rounded, source };
}

// ---------------------------------------------------------------------------------------------------------------
// Measurement: rendered joints vs target params
// ---------------------------------------------------------------------------------------------------------------

export interface AngleItem { name: string; target: number; measured: number; errorDeg: number; confidence: number }
export interface PartAngleError {
  part: BodyPart;
  items: AngleItem[];
  /** Confidence-weighted mean error over confident items (deg); NaN when nothing is confident. */
  errorDeg: number;
  /** Max error among confident items. */
  worstDeg: number;
  /** Mean confidence of the items used. */
  confidence: number;
  /** 0..1 pass score: 1 at <= tolerance, 0 at tolerance + span. */
  score: number;
}

const angleBetween = (a: [number, number, number], b: [number, number, number]) => {
  const va = new Vector3(...a).normalize(), vb = new Vector3(...b).normalize();
  return (Math.acos(Math.max(-1, Math.min(1, va.dot(vb)))) * 180) / Math.PI;
};
/** Angle errors below this pass fully; the score falls to 0 over ANGLE_SPAN more degrees. */
export const ANGLE_TOLERANCE = 25;
export const ANGLE_SPAN = 40;
/** Items whose target confidence is below this are not used (the direction does not pin them down). */
export const MIN_ANGLE_CONFIDENCE = 0.35;
export const angleScore = (err: number) => (Number.isFinite(err) ? Math.min(1, Math.max(0, 1 - (err - ANGLE_TOLERANCE) / ANGLE_SPAN)) : 1);

/**
 * Per-bone error of a measured pose against a part target. Arms: angle between the target and measured bone
 * directions (upper arm, forearm), confidence = min of that bone's elevation/azimuth confidence (azimuth confidence is
 * ignored when the target points nearly straight up or down, where azimuth does not matter). Legs / spine / head:
 * absolute angle differences. Pure.
 */
export function partAngleError(target: PartTarget, measured: PoseParams): PartAngleError {
  const items: AngleItem[] = [];
  const c = target.confidence;
  const t = target.params;
  if (target.part === 'left_arm' || target.part === 'right_arm') {
    const s = target.part === 'left_arm' ? 'left' : 'right';
    const arm = s === 'left' ? 'leftArm' : 'rightArm';
    for (const bone of ['upper', 'fore'] as const) {
      const ek = bone === 'upper' ? 'upperElev' : 'foreElev', ak = bone === 'upper' ? 'upperAz' : 'foreAz';
      const en = `${s}_${bone === 'upper' ? 'upper_arm' : 'forearm'}_elevation`, an = `${s}_${bone === 'upper' ? 'upper_arm' : 'forearm'}_direction`;
      const te = getParam(t, `${arm}.${ek}`), ta = getParam(t, `${arm}.${ak}`);
      const me = getParam(measured, `${arm}.${ek}`), ma = getParam(measured, `${arm}.${ak}`);
      const vertical = te < 25 || te > 155;
      const conf = vertical ? c[en] ?? 0 : Math.min(c[en] ?? 0, c[an] ?? 0);
      // compare in a common (left-arm) frame: armDir mirrors nothing, both are measured the same way
      items.push({ name: `${s}_${bone === 'upper' ? 'upper_arm' : 'forearm'}`, target: te, measured: me, errorDeg: angleBetween(armDir(te, ta), armDir(me, ma)), confidence: conf });
    }
  } else {
    for (const name of PART_PARAMS[target.part]) {
      const path = paramQuestion(name).path;
      const tv = getParam(t, path), mv = getParam(measured, path);
      items.push({ name, target: tv, measured: mv, errorDeg: Math.abs(tv - mv), confidence: c[name] ?? 0 });
    }
  }
  const used = items.filter((i) => i.confidence >= MIN_ANGLE_CONFIDENCE);
  const w = used.reduce((a, i) => a + i.confidence, 0);
  const errorDeg = w > 0 ? used.reduce((a, i) => a + i.confidence * i.errorDeg, 0) / w : NaN;
  const worstDeg = used.length ? Math.max(...used.map((i) => i.errorDeg)) : NaN;
  return { part: target.part, items, errorDeg, worstDeg, confidence: used.length ? w / used.length : 0, score: angleScore(Number.isFinite(worstDeg) ? (errorDeg + worstDeg) / 2 : NaN) };
}

/** Measured params of a full pose (exact joints from our own clip). */
export const measureParams = (joints: JointPose): PoseParams => jointsToParams(joints);

// ---------------------------------------------------------------------------------------------------------------
// Words: targets / measurements as short phrases (feature predicates and mismatch evidence)
// ---------------------------------------------------------------------------------------------------------------

function elevWord(e: number): string {
  if (e < 25) return 'hanging down';
  if (e < 70) return 'low, angled down';
  if (e < 110) return 'at shoulder height';
  if (e < 155) return 'raised above shoulder height';
  return 'straight up overhead';
}
function azWord(a: number): string {
  const x = ((a + 540) % 360) - 180;
  if (Math.abs(x) <= 30) return 'forward';
  if (x > 30 && x <= 65) return 'diagonally forward and out';
  if (x > 65 && x <= 115) return 'out to the side';
  if (x > 115) return 'back';
  if (x < -30 && x >= -70) return 'forward and across the body';
  if (x < -70 && x >= -115) return 'across the body';
  return 'back and in';
}

/** "right arm raised straight up overhead", "left arm pointing forward at shoulder height", ... */
export function armPhrase(side: 'left' | 'right', p: PoseParams): string {
  const a = side === 'left' ? p.leftArm : p.rightArm;
  const e = elevWord(a.upperElev);
  const bent = angleBetween(armDir(a.upperElev, a.upperAz), armDir(a.foreElev, a.foreAz));
  const elbow = bent > 60 ? `, elbow bent with the forearm ${a.foreElev > 110 ? 'pointing up' : a.foreElev < 50 ? 'pointing down' : azWord(a.foreAz) === 'across the body' || azWord(a.foreAz) === 'forward and across the body' ? 'across the body' : `pointing ${azWord(a.foreAz)}`}` : '';
  if (e === 'hanging down' && !elbow) return `${side} arm hanging down at the side`;
  if (e === 'straight up overhead') return `${side} arm raised straight up overhead${elbow}`;
  return `${side} arm pointing ${azWord(a.upperAz)} ${e}${elbow}`;
}
export function legsPhrase(p: PoseParams): string {
  const leg = (s: 'left' | 'right', l: PoseParams['leftLeg']) =>
    l.thighFlex > 50 && l.kneeFlex > 60 ? `${s} knee lifted` : l.kneeFlex > 50 ? `${s} knee bent` : l.thighFlex < -15 ? `${s} leg back` : l.thighFlex > 20 ? `${s} leg forward` : '';
  const parts = [leg('left', p.leftLeg), leg('right', p.rightLeg)].filter(Boolean);
  const wide = p.leftLeg.thighOut + p.rightLeg.thighOut > 25 ? 'feet wide apart' : '';
  return [...parts, wide].filter(Boolean).join(', ') || 'standing straight';
}
export function spinePhrase(p: PoseParams): string {
  const s = p.spine;
  const w = [s.lean > 25 ? 'torso bent forward' : s.lean > 8 ? 'torso leaning slightly forward' : s.lean < -8 ? 'torso leaning back' : 'torso upright'];
  if (Math.abs(s.side) > 8) w.push(`bent to the ${s.side > 0 ? 'right' : 'left'}`);
  if (Math.abs(s.twist) > 10) w.push(`twisted to the ${s.twist > 0 ? 'left' : 'right'}`);
  return w.join(', ');
}
export function headPhrase(p: PoseParams): string {
  const h = p.head;
  const w = [h.pitch > 12 ? 'looking down' : h.pitch < -12 ? 'looking up' : ''];
  if (Math.abs(h.yaw) > 15) w.push(`turned to the ${h.yaw > 0 ? 'left' : 'right'}`);
  return w.filter(Boolean).join(', ') || 'facing straight ahead';
}
export function partPhrase(part: BodyPart, p: PoseParams): string {
  switch (part) {
    case 'left_arm': return armPhrase('left', p);
    case 'right_arm': return armPhrase('right', p);
    case 'legs': return legsPhrase(p);
    case 'spine': return spinePhrase(p);
    case 'head': return headPhrase(p);
  }
}

export { BODY_PARTS };
