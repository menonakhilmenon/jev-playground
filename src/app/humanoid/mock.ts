// In-browser fake humanoid backend so the page runs standalone (?mock=1 or server down).
// Fabricates beat plans, per-part Decisions with distributions, PoseKey clips and async judge results.
// Pose joint values use the placeholder rig's convention (degrees, XYZ; figure faces +Z, its left is +X).
import type { CheckResult, OptionProb, Tier2Result, Tier3Result } from '../../types';
import {
  BODY_PARTS, EASINGS, HOLDS, JOINTS, ROOT_MOVES, TEMPOS,
  type Beat, type BeatDecision, type BeatEasing, type BeatPlan, type BodyPart, type Euler, type Hold, type HumanoidClip,
  type JointName, type PoseKey, type RootMove, type RootTransform, type SequenceDecision, type Tempo,
} from '../../humanoid/types';
import { compileWithEngine } from './engine-adapter';
import type { HBackend, HCompareResponse, HJudge, HMetrics, HRunRequest, HRunResponse, HStreamHandlers, PerBeatScore } from './api';

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let seq = 0;
const nid = (p: string) => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}`;

// ---------- pose library (canonical names) ----------
type J = Partial<Record<JointName, Euler>>;
const HEAD: Record<string, J> = {
  neutral: {}, look_up: { neck: [-10, 0, 0], head: [-22, 0, 0] }, look_down: { neck: [14, 0, 0], head: [24, 0, 0] },
  look_left: { neck: [0, 22, 0], head: [0, 38, 0] }, look_right: { neck: [0, -22, 0], head: [0, -38, 0] },
  tilt_left: { head: [0, 0, -22] }, tilt_right: { head: [0, 0, 22] }, nod: { neck: [12, 0, 0], head: [20, 0, 0] }, shake: { head: [0, 30, 0] },
};
const SPINE: Record<string, J> = {
  upright: {}, lean_forward: { spine: [12, 0, 0], chest: [10, 0, 0] }, lean_back: { spine: [-8, 0, 0], chest: [-12, 0, 0] },
  slump: { spine: [14, 0, 0], chest: [20, 0, 0] }, bow: { spine: [32, 0, 0], chest: [22, 0, 0] },
  twist_left: { spine: [0, 14, 0], chest: [0, 22, 0] }, twist_right: { spine: [0, -14, 0], chest: [0, -22, 0] },
  side_bend_left: { spine: [0, 0, -10], chest: [0, 0, -14] }, side_bend_right: { spine: [0, 0, 10], chest: [0, 0, 14] },
  proud_chest: { spine: [-4, 0, 0], chest: [-12, 0, 0] },
};
// left arm; right arm is mirrored (x, -y, -z)
const ARM: Record<string, [Euler, Euler, Euler?]> = {
  rest: [[0, 0, 8], [-6, 0, 0]], wave: [[0, 0, 88], [0, 0, 100], [0, 0, 12]], raise_overhead: [[0, 0, 168], [0, 0, 6]],
  point_forward: [[-88, 0, 6], [-4, 0, 0]], reach_forward: [[-72, 0, 12], [-18, 0, 0]], point_side: [[-60, 0, 70], [-4, 0, 0]], point_back: [[30, 0, 80], [-4, 0, 0]], hand_on_hip: [[10, 0, 42], [0, 0, -110]],
  cross_chest: [[-50, 0, -18], [-100, 0, 0]], cover_face: [[-80, 0, -12], [-120, 0, 0]], fist_pump: [[-15, 0, 62], [0, 0, 128]],
  shrug: [[8, 0, 22], [-78, 0, 0]], salute: [[-20, 0, 72], [0, 0, 140]], beckon: [[-55, 0, 14], [-75, 0, 0]],
  swing_forward: [[-35, 0, 6], [-18, 0, 0]], swing_back: [[30, 0, 6], [-8, 0, 0]], arm_out_side: [[0, 0, 88], [0, 0, 2]],
  hand_to_ear: [[0, 0, 68], [0, 0, 145]], clap: [[-72, 0, -16], [-32, 0, 0]],
};
const LEGS: Record<string, { j: J; drop?: number }> = {
  stand: { j: {} },
  stand_wide: { j: { l_hip: [0, 0, 10], r_hip: [0, 0, -10], l_ankle: [0, 0, -10], r_ankle: [0, 0, 10] }, drop: 0.015 },
  step_left_forward: { j: { l_hip: [-28, 0, 0], l_knee: [12, 0, 0], l_ankle: [12, 0, 0], r_hip: [14, 0, 0], r_ankle: [-10, 0, 0] }, drop: 0.04 },
  step_right_forward: { j: { r_hip: [-28, 0, 0], r_knee: [12, 0, 0], r_ankle: [12, 0, 0], l_hip: [14, 0, 0], l_ankle: [-10, 0, 0] }, drop: 0.04 },
  crouch: { j: { l_hip: [-60, 0, 6], l_knee: [100, 0, 0], l_ankle: [-40, 0, 0], r_hip: [-60, 0, -6], r_knee: [100, 0, 0], r_ankle: [-40, 0, 0] }, drop: 0.31 },
  squat: { j: { l_hip: [-90, 0, 10], l_knee: [120, 0, 0], l_ankle: [-30, 0, 0], r_hip: [-90, 0, -10], r_knee: [120, 0, 0], r_ankle: [-30, 0, 0] }, drop: 0.48 },
  kneel_left: { j: { l_hip: [0, 0, 0], l_knee: [90, 0, 0], r_hip: [-90, 0, 0], r_knee: [90, 0, 0] }, drop: 0.42 },
  kneel_right: { j: { r_hip: [0, 0, 0], r_knee: [90, 0, 0], l_hip: [-90, 0, 0], l_knee: [90, 0, 0] }, drop: 0.42 },
  sit: { j: { l_hip: [-85, 0, 4], l_knee: [10, 0, 0], r_hip: [-85, 0, -4], r_knee: [10, 0, 0] }, drop: 0.8 },
  jump_tuck: { j: { l_hip: [-70, 0, 0], l_knee: [110, 0, 0], l_ankle: [20, 0, 0], r_hip: [-70, 0, 0], r_knee: [110, 0, 0], r_ankle: [20, 0, 0] }, drop: -0.2 },
  lunge_left: { j: { l_hip: [-70, 0, 0], l_knee: [80, 0, 0], l_ankle: [-10, 0, 0], r_hip: [30, 0, 0], r_knee: [40, 0, 0], r_ankle: [10, 0, 0] }, drop: 0.24 },
  lunge_right: { j: { r_hip: [-70, 0, 0], r_knee: [80, 0, 0], r_ankle: [-10, 0, 0], l_hip: [30, 0, 0], l_knee: [40, 0, 0], l_ankle: [10, 0, 0] }, drop: 0.24 },
  tiptoe: { j: { l_ankle: [32, 0, 0], r_ankle: [32, 0, 0] }, drop: -0.07 },
  kick_right: { j: { r_hip: [-80, 0, 0], r_knee: [8, 0, 0], r_ankle: [25, 0, 0], l_knee: [8, 0, 0] }, drop: 0.02 },
  march: { j: { l_hip: [-72, 0, 0], l_knee: [82, 0, 0], l_ankle: [10, 0, 0] } },
};
const POSES: Record<BodyPart, string[]> = {
  head: Object.keys(HEAD), spine: Object.keys(SPINE), left_arm: Object.keys(ARM), right_arm: Object.keys(ARM), legs: Object.keys(LEGS),
};
const DEFAULT: Record<BodyPart, string> = { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' };

function poseJoints(part: BodyPart, name: string): J {
  if (part === 'head') return HEAD[name] ?? {};
  if (part === 'spine') return SPINE[name] ?? {};
  if (part === 'legs') return LEGS[name]?.j ?? {};
  const a = ARM[name] ?? ARM.rest!;
  const p = part === 'left_arm' ? 'l' : 'r';
  const m = (e: Euler | undefined): Euler => (!e ? [0, 0, 0] : p === 'l' ? e : [e[0], -e[1], -e[2]]);
  return { [`${p}_shoulder`]: m(a[0]), [`${p}_elbow`]: m(a[1]), [`${p}_wrist`]: m(a[2]) } as J;
}

// ---------- phrase -> intent ----------
type Intent = Partial<Record<BodyPart, string>> & { root?: RootMove; tempo?: Tempo; easing?: BeatEasing; hold?: Hold; vague?: boolean };
const RULES: [RegExp, Intent][] = [
  [/wave|hello|goodbye|greet/, { right_arm: 'wave', head: 'tilt_left', hold: 'short' }],
  [/jump|hop|spring up/, { legs: 'jump_tuck', root: 'hop', easing: 'anticipate_overshoot', tempo: 'snappy', left_arm: 'raise_overhead', right_arm: 'raise_overhead' }],
  [/cheer|celebrat|victory|joy|fists?/, { left_arm: 'fist_pump', right_arm: 'fist_pump', spine: 'proud_chest', head: 'look_up', easing: 'anticipate_overshoot' }],
  [/bow/, { spine: 'bow', head: 'look_down', tempo: 'slow', hold: 'long' }],
  [/point/, { right_arm: 'point_forward', head: 'look_right', spine: 'twist_right' }],
  [/tired|exhaust|sad|dejected|slump|sigh/, { spine: 'slump', head: 'look_down', tempo: 'slow', vague: true }],
  [/shrug|confus|unsure/, { left_arm: 'shrug', right_arm: 'shrug', head: 'tilt_right' }],
  [/crouch|duck|hide/, { legs: 'crouch', left_arm: 'cover_face', spine: 'lean_forward', tempo: 'snappy' }],
  [/cover/, { left_arm: 'cover_face', right_arm: 'cover_face', head: 'look_down', spine: 'lean_back' }],
  [/peek/, { head: 'look_right', spine: 'side_bend_right', left_arm: 'cover_face', vague: true }],
  [/\bsits?\b|sit down/, { legs: 'sit', spine: 'lean_back', tempo: 'slow' }],
  [/kneel/, { legs: 'kneel_left', spine: 'upright', head: 'look_down', tempo: 'slow', hold: 'short' }],
  [/kick/, { legs: 'kick_right', easing: 'anticipate_overshoot', tempo: 'snappy', left_arm: 'arm_out_side', right_arm: 'swing_back' }],
  [/stretch|reach up|yawn/, { left_arm: 'raise_overhead', right_arm: 'raise_overhead', legs: 'tiptoe', spine: 'lean_back', head: 'look_up', tempo: 'slow', hold: 'short' }],
  [/look around|looks around/, { head: 'look_left', spine: 'twist_left', vague: true }],
  [/step back|recoil|startl|flinch/, { root: 'step_back', spine: 'lean_back', head: 'look_up', left_arm: 'arm_out_side', right_arm: 'arm_out_side', tempo: 'snappy' }],
  [/step forward|walk|approach|sneak forward/, { root: 'step_forward', legs: 'step_left_forward', left_arm: 'swing_back', right_arm: 'swing_forward' }],
  [/tiptoe|sneak/, { legs: 'tiptoe', spine: 'lean_forward', tempo: 'slow' }],
  [/turn/, { root: 'turn_left' }],
  [/salute/, { right_arm: 'salute', spine: 'proud_chest', legs: 'stand', hold: 'long' }],
  [/listen|hear/, { right_arm: 'hand_to_ear', head: 'tilt_right' }],
  [/clap|applau/, { left_arm: 'clap', right_arm: 'clap', easing: 'ease_out', tempo: 'snappy' }],
  [/march/, { legs: 'march', left_arm: 'swing_forward', right_arm: 'swing_back', root: 'step_forward', spine: 'proud_chest' }],
  [/lunge/, { legs: 'lunge_left', left_arm: 'reach_forward', right_arm: 'swing_back', spine: 'lean_forward' }],
  [/beckon|come here|friend over/, { right_arm: 'beckon', head: 'tilt_left' }],
  [/squat/, { legs: 'squat', left_arm: 'reach_forward', right_arm: 'reach_forward' }],
  [/\bnods?\b|agree/, { head: 'nod' }],
  [/shakes? (his |her |their )?head|disagree/, { head: 'shake' }],
  [/hips|confident|sassy/, { left_arm: 'hand_on_hip', right_arm: 'hand_on_hip', legs: 'stand_wide', spine: 'proud_chest' }],
  [/cross(es|ed)? (his |her |their )?arms|annoyed|impatient/, { left_arm: 'cross_chest', right_arm: 'cross_chest', head: 'tilt_left', vague: true }],
  [/stands?( up)?\b|rises/, { legs: 'stand', spine: 'upright', tempo: 'normal' }],
];
// plausible confusions for distributions
const NEAR: Record<string, string[]> = {
  wave: ['beckon', 'raise_overhead', 'salute'], fist_pump: ['raise_overhead', 'wave', 'salute'], salute: ['hand_to_ear', 'wave', 'fist_pump'],
  cover_face: ['cross_chest', 'hand_to_ear', 'shrug'], shrug: ['arm_out_side', 'hand_on_hip', 'rest'], point_forward: ['reach_forward', 'beckon', 'arm_out_side'],
  beckon: ['wave', 'reach_forward', 'point_forward'], raise_overhead: ['fist_pump', 'wave', 'arm_out_side'], rest: ['swing_back', 'hand_on_hip', 'shrug'],
  bow: ['lean_forward', 'slump', 'upright'], slump: ['lean_forward', 'bow', 'upright'], proud_chest: ['upright', 'lean_back', 'twist_left'], upright: ['proud_chest', 'lean_forward', 'lean_back'],
  look_down: ['nod', 'neutral', 'tilt_left'], look_up: ['neutral', 'tilt_right', 'look_left'], neutral: ['look_up', 'tilt_left', 'look_down'], look_left: ['look_right', 'shake', 'tilt_left'],
  crouch: ['squat', 'kneel_left', 'stand'], jump_tuck: ['tiptoe', 'crouch', 'march'], kneel_left: ['kneel_right', 'crouch', 'squat'], stand: ['stand_wide', 'tiptoe', 'step_left_forward'],
  tiptoe: ['stand', 'step_left_forward', 'march'], march: ['step_left_forward', 'jump_tuck', 'stand'],
};
const PRESETS = [
  'A tired office worker stretches, yawns, then waves goodbye',
  'Jump for joy, pump both fists, then take a proud bow',
  'Startled by a noise: step back, cover face, then peek and point at it',
  'Sneak forward on tiptoe, crouch to hide, then spring up and cheer',
  'A knight kneels, salutes the king, then stands and marches off',
  'Shrug in confusion, look around, then beckon a friend over',
];
const EMOTIONS: [RegExp, string][] = [[/tired|yawn|exhaust/, 'tired'], [/joy|cheer|celebrat/, 'excited'], [/startl|noise|flinch/, 'startled'], [/proud|salute|knight/, 'proud'], [/confus|shrug/, 'confused'], [/sneak|hide/, 'sneaky']];

function planBeats(prompt: string): Beat[] {
  const emo = EMOTIONS.find(([r]) => r.test(prompt.toLowerCase()))?.[1];
  const chunks = prompt.split(/[,;:.]|\band then\b|\bthen\b/i).map((s) => s.trim().replace(/^(and|then)\s+/i, '')).filter((s) => s.length > 2);
  // drop scene-setting fragments ("startled by a noise", "a knight") that carry no action
  const out = chunks.filter((c, i) => !(i === 0 && chunks.length > 2 && !RULES.some(([r]) => r.test(c.toLowerCase())))).slice(0, 5);
  const beats = (out.length ? out : [prompt]).map((phrase, index) => ({ index, phrase: phrase.replace(/^(a|an|the)\s+(\w+\s+){0,3}?(?=\w+s\b)/i, ''), emotion: emo }));
  return beats;
}

function dist(chosen: string, options: readonly string[], conf: number): OptionProb[] {
  const near = (NEAR[chosen] ?? options.filter((o) => o !== chosen).sort(() => Math.random() - 0.5).slice(0, 3)).filter((o) => options.includes(o));
  const rest = options.filter((o) => o !== chosen && !near.includes(o));
  const remain = 1 - conf;
  const w = near.map((_, i) => remain * [0.55, 0.25, 0.12][i]!);
  const tail = remain - w.reduce((a, b) => a + b, 0);
  const out: OptionProb[] = [{ value: chosen, probability: conf }, ...near.map((value, i) => ({ value, probability: w[i]! }))];
  rest.forEach((value) => out.push({ value, probability: tail / Math.max(1, rest.length) }));
  return out.map((o) => ({ ...o, probability: +o.probability.toFixed(4) })).sort((a, b) => b.probability - a.probability);
}

function decideBeat(beat: Beat, mode: HRunRequest['mode'], quality: number): BeatDecision & { vague: boolean } {
  const text = beat.phrase.toLowerCase();
  const intent: Intent = {};
  let hits = 0;
  for (const [r, i] of RULES) if (r.test(text)) { hits++; for (const [k, v] of Object.entries(i)) if (!(k in intent) || k === 'vague') (intent as Record<string, unknown>)[k] = v; }
  const vague = !!intent.vague || hits === 0;
  const poses = Object.fromEntries(BODY_PARTS.map((p) => [p, intent[p] ?? DEFAULT[p]])) as Record<BodyPart, string>;
  const root = intent.root ?? 'stay', tempo = intent.tempo ?? 'normal', easing = intent.easing ?? 'ease_in_out', hold = intent.hold ?? 'none';
  const probabilities: Record<string, OptionProb[]> = {};
  let confidence = 1;
  if (mode === 'decisions') {
    for (const p of BODY_PARTS) {
      const explicit = !!intent[p];
      const c = vague && (explicit || p === 'head') ? rnd(0.3, 0.5) : explicit ? rnd(0.62, 0.93) + quality * 0.04 : rnd(0.55, 0.88);
      probabilities[p] = dist(poses[p], POSES[p], clamp01(c));
      confidence = Math.min(confidence, probabilities[p]![0]!.probability);
    }
    probabilities.root = dist(root, ROOT_MOVES, rnd(0.7, 0.95));
    probabilities.tempo = dist(tempo, TEMPOS, rnd(0.55, 0.85));
    probabilities.easing = dist(easing, EASINGS, rnd(0.5, 0.8));
    probabilities.hold = dist(hold, HOLDS, rnd(0.55, 0.9));
  }
  return { beatIndex: beat.index, poses, root, tempo, easing, hold, confidence: mode === 'decisions' ? confidence : 1, probabilities, vague };
}

// ---------- System 0 compiler (mock) ----------
const TEMPO_MS: Record<Tempo, number> = { snappy: 480, normal: 760, slow: 1150 };
const HOLD_MS: Record<Hold, number> = { none: 0, short: 300, long: 700 };
const ROOT_DELTA: Record<RootMove, Partial<RootTransform>> = {
  stay: {}, step_forward: { z: 0.32 }, step_back: { z: -0.3 }, step_left: { x: 0.3 }, step_right: { x: -0.3 }, turn_left: { yaw: 35 }, turn_right: { yaw: -35 }, hop: {},
};
const fullJoints = (): Record<JointName, Euler> => Object.fromEntries(JOINTS.map((j) => [j, [0, 0, 0] as Euler])) as Record<JointName, Euler>;

function compile(prompt: string, beats: BeatDecision[]): HumanoidClip {
  const rest = fullJoints();
  Object.assign(rest, poseJoints('left_arm', 'rest'), poseJoints('right_arm', 'rest'));
  const keys: PoseKey[] = [{ tMs: 0, beatIndex: -1, joints: rest, root: { x: 0, y: 0, z: 0, yaw: 0 }, easing: 'ease_in_out', kind: 'rest' }];
  let t = 380, prev = rest, prevRoot = { x: 0, y: 0, z: 0, yaw: 0 };
  for (const b of beats) {
    const target = fullJoints();
    for (const p of BODY_PARTS) Object.assign(target, poseJoints(p, b.poses[p]));
    const d = ROOT_DELTA[b.root];
    const drop = LEGS[b.poses.legs]?.drop ?? 0;
    const root = { x: prevRoot.x + (d.x ?? 0), y: -drop + (b.root === 'hop' ? 0.12 : 0), z: prevRoot.z + (d.z ?? 0), yaw: prevRoot.yaw + (d.yaw ?? 0) };
    const dur = TEMPO_MS[b.tempo];
    const mix = (k: number): Record<JointName, Euler> => Object.fromEntries(JOINTS.map((j) => {
      const a = prev[j], c = target[j];
      return [j, [a[0] + (c[0] - a[0]) * k, a[1] + (c[1] - a[1]) * k, a[2] + (c[2] - a[2]) * k]];
    })) as Record<JointName, Euler>;
    const rmix = (k: number, lift = 0) => ({ x: prevRoot.x + (root.x - prevRoot.x) * k, y: prevRoot.y + (root.y - prevRoot.y) * k + lift, z: prevRoot.z + (root.z - prevRoot.z) * k, yaw: prevRoot.yaw + (root.yaw - prevRoot.yaw) * k });
    const ease = b.easing === 'anticipate_overshoot' ? 'ease_out' : b.easing;
    if (b.easing === 'anticipate_overshoot' || b.root === 'hop') {
      keys[keys.length - 1]!.easing = 'ease_out';
      keys.push({ tMs: t + dur * 0.28, beatIndex: b.beatIndex, joints: mix(-0.14), root: rmix(0, b.root === 'hop' ? -0.1 : -0.02), easing: 'ease_in_out', kind: 'anticipation' });
      keys.push({ tMs: t + dur * 0.78, beatIndex: b.beatIndex, joints: mix(1.12), root: rmix(1, b.root === 'hop' ? 0.28 : 0), easing: 'ease_in_out', kind: 'overshoot' });
    }
    t += dur;
    keys.push({ tMs: Math.round(t), beatIndex: b.beatIndex, joints: target, root, easing: ease, kind: 'pose' });
    if (HOLD_MS[b.hold]) { t += HOLD_MS[b.hold]; keys.push({ tMs: Math.round(t), beatIndex: b.beatIndex, joints: target, root, easing: 'ease_in_out', kind: 'hold' }); }
    t += 120;
    prev = target; prevRoot = { ...root, y: 0 };
  }
  t += 650;
  keys.push({ tMs: Math.round(t), beatIndex: -1, joints: rest, root: { x: 0, y: 0, z: 0, yaw: 0 }, easing: 'linear', kind: 'rest' });
  for (const k of keys) k.tMs = Math.round(k.tMs);
  return { id: nid('clip'), prompt, durationMs: Math.round(t), keys };
}

// ---------- judge (mock) ----------
function judge(clip: HumanoidClip, dec: SequenceDecision, system2: boolean, quality: number): HJudge {
  const lastKey = new Map<number, number>();
  for (const k of clip.keys) if (k.beatIndex >= 0) lastKey.set(k.beatIndex, k.tMs);
  const spans = new Map<number, [number, number]>();
  let prev = 0;
  for (const b of dec.beats) { const end = lastKey.get(b.beatIndex); if (end !== undefined) { spans.set(b.beatIndex, [prev, end]); prev = end; } }
  const failP = 0.3 - quality * 0.2;
  const legsBusy = dec.beats.find((b) => ['jump_tuck', 'kick_right', 'lunge_left', 'crouch', 'kneel_left', 'march'].includes(b.poses.legs));
  const armBusy = dec.beats.find((b) => ['cover_face', 'cross_chest', 'clap', 'hand_on_hip'].some((p) => b.poses.left_arm === p || b.poses.right_arm === p));
  const span = (b?: BeatDecision): [number, number] => spans.get(b?.beatIndex ?? 0) ?? [0, clip.durationMs];
  const tier1: CheckResult[] = [];
  const add = (name: string, okDetail: string, failDetail: string, failChance: number, part: string, tr: [number, number]) => {
    const pass = Math.random() > failChance;
    tier1.push(pass ? { name, pass, detail: okDetail } : { name, pass, detail: failDetail, elementId: part, tRange: tr });
  };
  add('feet_grounded', 'stance foot within 1 cm of floor on every frame', `${legsBusy ? 'l_ankle' : 'r_ankle'} sinks 4 cm below floor`, legsBusy ? failP + 0.25 : failP * 0.4, 'legs', span(legsBusy));
  add('no_foot_slide', 'planted foot drifts < 2 cm', 'planted l_ankle slides 7 cm during root move', dec.beats.some((b) => b.root !== 'stay') ? failP + 0.1 : 0.03, 'legs', span(dec.beats.find((b) => b.root !== 'stay')));
  add('joint_limits', 'all joints within anatomical limits', 'l_elbow hyper-extends to 196°', failP * 0.5, 'left_arm', span(armBusy));
  add('self_collision', 'no limb passes through the torso', `${armBusy?.poses.left_arm === armBusy?.poses.right_arm ? 'right' : 'left'} forearm intersects chest`, armBusy ? failP + 0.2 : 0.04, armBusy?.poses.left_arm === armBusy?.poses.right_arm ? 'right_arm' : 'left_arm', span(armBusy));
  add('balance', 'centre of mass stays over the support polygon', 'COM leaves support polygon by 9 cm', legsBusy ? failP : 0.05, 'spine', span(legsBusy));
  add('beat_timing', `every beat ≥ 300 ms, total ${(clip.durationMs / 1000).toFixed(1)} s`, 'beat transition shorter than 250 ms', 0.04, 'spine', span(dec.beats[0]));

  const perBeat: PerBeatScore[] = dec.plan.beats.map((b) => {
    const d = dec.beats[b.index];
    const base = d && d.confidence < 0.5 ? rnd(0.35, 0.65) : rnd(0.62, 0.95);
    const score = clamp01(base + quality * 0.06);
    const part = d ? (['right_arm', 'left_arm', 'spine', 'head'] as BodyPart[]).find((p) => d.poses[p] !== DEFAULT[p]) ?? 'legs' : 'spine';
    return score < 0.6 && d ? { beat: b.index, score, issue: `${part} ${d.poses[part]} doesn't read as "${b.phrase}"` } : { beat: b.index, score };
  });
  const tier2: Tier2Result[] = [
    ...dec.plan.beats.map((b) => ({ name: `beat_${b.index}_shows: ${b.phrase}`, probability: perBeat[b.index]!.score, latencyMs: Math.round(rnd(180, 320)) })),
    { name: 'pose_looks_natural', probability: clamp01(rnd(0.55, 0.85) + quality * 0.1), latencyMs: Math.round(rnd(180, 320)) },
    { name: 'limbs_intersect', probability: clamp01(rnd(0.05, 0.35) - quality * 0.1 + (armBusy ? 0.15 : 0)), latencyMs: Math.round(rnd(180, 320)) },
    { name: 'character_off_balance', probability: clamp01(rnd(0.05, 0.3) + (legsBusy ? 0.12 : 0)), latencyMs: Math.round(rnd(180, 320)) },
  ];
  let tier3: Tier3Result | undefined;
  let critique: string | undefined;
  if (system2) {
    const sc = (bias = 0) => Math.max(1, Math.min(5, Math.round(rnd(2.6, 4.4) + quality * 0.9 + bias)));
    const scores = { intent_match: sc(0.2), naturalness: sc(-0.2), timing: sc(), expressiveness: sc(), physical_plausibility: sc(tier1.every((c) => c.pass) ? 0.4 : -0.6) };
    const sec = (ms: number) => (ms / 1000).toFixed(1);
    const bullets: string[] = [];
    const weak = perBeat.filter((p) => p.issue);
    for (const w of weak.slice(0, 2)) {
      const [a, b] = spans.get(w.beat) ?? [0, 0];
      bullets.push(`Beat ${w.beat + 1} (${sec(a)}–${sec(b)} s): ${w.issue}; try a clearer silhouette.`);
    }
    for (const c of tier1.filter((x) => !x.pass).slice(0, 2)) bullets.push(`${c.elementId} ${sec(c.tRange![0])}–${sec(c.tRange![1])} s: ${c.detail} — fix the ${c.name.replace(/_/g, ' ')}.`);
    const first = dec.beats[0];
    if (first) { const [a, b] = span(first); bullets.push(`spine ${sec(a)}–${sec(b)} s: ${first.tempo === 'slow' ? 'slow tempo sells the emotion' : 'transition is readable'}; anticipation before beat 1 would add weight.`); }
    if (bullets.length < 3) bullets.push(`Overall: the ${dec.plan.beats.length}-beat sequence reads clearly; hold the final pose ~300 ms longer before returning to rest.`);
    critique = bullets.map((b) => `- ${b}`).join('\n');
    tier3 = { scores, critique, model: 'claude-sonnet VLM (mock)', latencyMs: Math.round(rnd(2400, 4800)), costUsd: 0.006 + rnd(0, 0.004) };
  }
  const passFrac = tier1.filter((c) => c.pass).length / tier1.length;
  const shows = perBeat.reduce((a, b) => a + b.score, 0) / Math.max(1, perBeat.length);
  const t3 = tier3 ? (Object.values(tier3.scores).reduce((a, b) => a + b, 0) / 5 - 1) / 4 : shows;
  // mock combined-judge breakdown (docs/judges.md): 0.2 x intent + 0.8 x motion
  const intent = clamp01(shows), motion = clamp01(0.5 * passFrac + 0.5 * t3);
  const breakdown = { mode: 'combined' as const, intent, motion, gated: intent < 0.2, capped: false, parts: { matchesPrompt: intent, realism: clamp01(t3 * 0.9), videoMotion: clamp01(t3), tier1: passFrac }, legacy: clamp01(0.3 * passFrac + 0.3 * shows + 0.4 * t3) };
  return { clipId: clip.id, tier1, tier2, tier3, reward: clamp01(0.2 * intent + 0.8 * motion), perBeat, critique, breakdown };
}

// ---------- backend ----------
export function createMockBackend(): HBackend {
  const subs = new Set<HStreamHandlers>();
  const s = { quality: 0.25, tau: 0.5, cost: 0, reward: [] as number[], escal: [] as number[], agree: [] as number[], lat: {} as Record<string, number[]> };
  const pctl = (xs: number[], p: number) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))]! : 0; };
  const roll = (xs: number[]) => xs.slice(-20).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(20, xs.length));
  const snapshot = (): HMetrics => ({
    rollingReward: roll(s.reward), escalationRate: roll(s.escal), agreementRate: roll(s.agree), cumulativeCostUsd: s.cost,
    latency: Object.fromEntries(Object.entries(s.lat).map(([k, v]) => [k, { p50: pctl(v, 0.5), p95: pctl(v, 0.95) }])),
    series: {
      reward: s.reward.map((_, i) => roll(s.reward.slice(0, i + 1))),
      escalation: s.escal.map((_, i) => roll(s.escal.slice(0, i + 1))),
    },
  });
  const record = (src: string, lat: number, escalated: boolean, reward: number, cost: number) => {
    (s.lat[src] ??= []).push(lat);
    s.escal.push(escalated ? 1 : 0); s.reward.push(reward); s.agree.push(Math.random() < 0.55 + s.quality * 0.35 ? 1 : 0);
    s.cost += cost; s.quality = Math.min(1, s.quality + 0.012);
  };

  async function run(req: HRunRequest, opts: { sleep: boolean; emit: boolean }): Promise<HRunResponse> {
    const useLlmPlanner = req.system2 && req.mode !== 'rules';
    const beats = planBeats(req.prompt);
    const plan: BeatPlan = { prompt: req.prompt, beats, source: useLlmPlanner ? 'llm' : 'rules', latencyMs: useLlmPlanner ? Math.round(rnd(650, 1150)) : +rnd(0.2, 1.4).toFixed(2), costUsd: useLlmPlanner ? 0.0011 : 0 };
    let decided = beats.map((b) => decideBeat(b, req.mode, s.quality));
    const tau = s.tau;
    let latencyMs: number, source: SequenceDecision['source'], costUsd: number, inputTokens: number | undefined, escalated = false, raw: unknown;
    if (req.mode === 'decisions') {
      latencyMs = Math.round(rnd(230, 420)); source = 'decisions_api'; inputTokens = Math.round(1400 + beats.length * 620 + rnd(0, 200)); costUsd = inputTokens * 0.1e-6;
      const low = decided.filter((b) => b.confidence < tau).map((b) => b.beatIndex);
      if (low.length && req.system2) {
        escalated = true; source = 'llm_escalation';
        raw = { primary: { beats: decided.map((b) => ({ beatIndex: b.beatIndex, confidence: b.confidence, probabilities: b.probabilities, poses: { ...b.poses } })) }, escalatedBeats: low };
        decided = decided.map((b) => {
          if (!low.includes(b.beatIndex)) return b;
          // System 2 re-decides: swaps the least-confident part to its runner-up or a better match
          const weakest = BODY_PARTS.reduce((w, p) => (b.probabilities[p]![0]!.probability < b.probabilities[w]![0]!.probability ? p : w), 'head' as BodyPart);
          const alt = b.probabilities[weakest]![1]!.value;
          return { ...b, poses: { ...b.poses, [weakest]: alt } };
        });
        latencyMs += Math.round(rnd(1200, 1900)); costUsd += 0.0042;
      }
    } else if (req.mode === 'llm') {
      latencyMs = Math.round(rnd(1800, 3200)); source = 'llm_escalation'; inputTokens = Math.round(2600 + beats.length * 400); costUsd = 0.0095;
    } else {
      latencyMs = +rnd(0.05, 0.4).toFixed(2); source = 'rules'; costUsd = 0;
    }
    const conf = Math.min(...decided.map((b) => b.confidence));
    const beatsOut: BeatDecision[] = decided.map(({ vague: _v, ...b }) => b);
    const decision: SequenceDecision = { prompt: req.prompt, plan, beats: beatsOut, source, confidence: conf, latencyMs, costUsd, inputTokens, escalated, raw };
    if (opts.sleep) await sleep(Math.min(plan.latencyMs + latencyMs, 3500));
    const clip = compileWithEngine(decision) ?? compile(req.prompt, beatsOut);
    const j = judge(clip, decision, req.system2, s.quality);
    const totalCost = costUsd + (plan.costUsd ?? 0) + (j.tier3?.costUsd ?? 0) + 0.0003;
    const finish = () => {
      record(source, latencyMs, escalated, j.reward, totalCost);
      if (opts.emit) { subs.forEach((h) => h.onJudge({ clipId: clip.id, judge: j })); subs.forEach((h) => h.onMetrics(snapshot())); }
    };
    if (opts.sleep) setTimeout(finish, (j.tier3?.latencyMs ?? 1400) * 0.6 + rnd(200, 700)); else finish();
    return { prompt: req.prompt, decision, clip, ts: Date.now(), tau };
  }

  // seed some history so charts aren't empty
  for (let i = 0; i < 28; i++) void run({ prompt: PRESETS[i % PRESETS.length]!, mode: 'decisions', system2: true }, { sleep: false, emit: false });

  return {
    mock: true,
    async getPresets() { return [...PRESETS]; },
    run: (req) => run(req, { sleep: true, emit: true }),
    stream(h) { subs.add(h); h.onStatus?.(true); setTimeout(() => h.onMetrics(snapshot()), 50); return () => subs.delete(h); },
    async getCompare(): Promise<HCompareResponse> {
      const q = s.quality;
      return {
        rows: [
          { mode: 'decisions', p50LatencyMs: Math.round(pctl([...(s.lat.decisions_api ?? []), ...(s.lat.llm_escalation ?? [])], 0.5) || 320), costPer1kUsd: +(0.4 + roll(s.escal) * 4.2).toFixed(2), meanReward: +(0.7 + q * 0.12).toFixed(3), goldAgreement: +(0.78 + q * 0.08).toFixed(2) },
          { mode: 'rules', p50LatencyMs: 0.3, costPer1kUsd: 0, meanReward: 0.61, goldAgreement: 0.64 },
          { mode: 'llm', p50LatencyMs: 2480, costPer1kUsd: 10.6, meanReward: 0.79, goldAgreement: 0.83 },
        ],
      };
    },
  };
}
