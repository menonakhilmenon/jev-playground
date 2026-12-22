// Decision tree (docs/tree.md): the kinematic tree of the decision nodes and the association model between their
// choices. Browser-safe (three's math only).
//
// Nodes (one per BodyPart, plus the root move): the skeleton grouped into the director's decision units.
//
//   root (pelvis travel: stay / step / turn / hop)
//    └─ legs (pelvis height + thighs, shins, feet)
//        └─ spine (spine + chest)
//            ├─ head (neck + head)
//            ├─ left_arm (shoulder, upper arm, forearm, hand)
//            └─ right_arm
//
// Associations: lift(a, b) = how much more often child choice b occurs with parent choice a than by chance.
//   - mined: co-occurrence of nearest-library-pose labels in the 174 mocap takes (data/motionlib tracks), aggregated
//     per take so a long take does not dominate (scripts/tree-assoc.ts -> data/tree/associations.json, lifts only);
//     Cyclic poses (nod, wave, march...) are not labels: a static frame cannot show them;
//   - rules: anatomy and coordination knowledge the mocap cannot show (it has few kneels, claps or salutes), below.
// The combined lift is mined^MINED_WEIGHT x rule, clamped to [LIFT_MIN, LIFT_MAX]. A pair the model knows nothing about is 1.
import { Quaternion } from 'three';
import { BODY_PARTS, ROOT_MOVES, type BodyPart, type Euler, type JointName, type RootMove } from '../types.js';
import { eulerToQuat } from '../skeleton.js';
import { PART_JOINTS, POSE_LIBRARY } from '../poses.js';

export type TreePart = BodyPart | 'root';
export const TREE_PARTS: readonly TreePart[] = ['root', 'legs', 'spine', 'head', 'left_arm', 'right_arm'];

/** Parent of each body-part node in the kinematic chain. */
export const TREE_PARENT: Record<BodyPart, TreePart> = { legs: 'root', spine: 'legs', head: 'spine', left_arm: 'spine', right_arm: 'spine' };

/** Depth below the root (pass 1 decides one depth level per request; siblings share it). */
export const TREE_DEPTH: Record<BodyPart, number> = { legs: 1, spine: 2, head: 3, left_arm: 3, right_arm: 3 };

/** Top-down levels: the parts decided together, in order. */
export const TREE_LEVELS: readonly (readonly BodyPart[])[] = [['legs'], ['spine'], ['head', 'left_arm', 'right_arm']];

/**
 * Association edges, [from, to]. The first five are the tree's parent -> child edges; the rest couple siblings and
 * cross-chain pairs (L/R arms, arm swing vs leg stride, hands vs gaze) for the sibling pass.
 */
export const TREE_EDGES: readonly (readonly [TreePart, TreePart])[] = [
  ['root', 'legs'], ['legs', 'spine'], ['spine', 'head'], ['spine', 'left_arm'], ['spine', 'right_arm'],
  ['left_arm', 'right_arm'], ['legs', 'left_arm'], ['legs', 'right_arm'], ['root', 'left_arm'], ['root', 'right_arm'],
  ['left_arm', 'head'], ['right_arm', 'head'],
];
export const edgeKey = (from: TreePart, to: TreePart) => `${from}>${to}`;

/** Neighbours of a node over all association edges (parent, children, siblings, cross-chain). */
export function treeNeighbours(part: TreePart): TreePart[] {
  const out: TreePart[] = [];
  for (const [a, b] of TREE_EDGES) {
    if (a === part) out.push(b);
    else if (b === part) out.push(a);
  }
  return out;
}

export const LIFT_MIN = 0.1;
/** Exponent on the mined lift: nearest-pose labels of mocap are coarse, so they count half (in log space) of a rule. */
export const MINED_WEIGHT = 0.5;
export const LIFT_MAX = 8;

export interface AssocTable {
  version: 1;
  /** What was mined, for the record. */
  source: string;
  takes: number;
  /** Per part: fraction of (take-weighted) frames labelled with each choice. */
  marginals: Partial<Record<TreePart, Record<string, number>>>;
  /** edgeKey -> from choice -> to choice -> mined lift (absent = 1). */
  lift: Record<string, Record<string, Record<string, number>>>;
}

// ---------------- rules ----------------
// [from, to, from choice(s), to choice(s), lift]. '*' = any. Later rules multiply earlier ones.
type Rule = readonly [TreePart, TreePart, string | readonly string[], string | readonly string[], number];
const TRAVEL = ['step_forward', 'step_back', 'step_left', 'step_right'] as const;
const LOW_LEGS = ['crouch', 'squat', 'kneel_left', 'kneel_right', 'sit', 'lunge_left', 'lunge_right'] as const;
const ARMS_UP = ['raise_overhead', 'fist_pump', 'wave'] as const;
const NOT_CLAP = [...new Set(POSE_LIBRARY.filter((p) => p.part === 'left_arm' && p.name !== 'clap').map((p) => p.name))];

export const ASSOC_RULES: readonly Rule[] = [
  // root -> legs: travelling or turning keeps the feet under the body; a hop needs the knees
  ['root', 'legs', TRAVEL, ['kneel_left', 'kneel_right', 'sit', 'squat', 'jump_tuck'], 0.1],
  // the engine's gait plays the strides of a travelling beat; its legs pose is where the walk ARRIVES, so standing wins
  // (mocap frames mid-walk look like step poses: the mined lift favours them for the wrong reason)
  ['root', 'legs', TRAVEL, 'stand', 4],
  ['root', 'legs', TRAVEL, ['step_left_forward', 'step_right_forward', 'march'], 0.9],
  ['root', 'legs', ['turn_left', 'turn_right'], ['kneel_left', 'kneel_right', 'sit', 'squat', 'jump_tuck', 'kick_right'], 0.1],
  ['root', 'legs', 'hop', ['kneel_left', 'kneel_right', 'sit'], 0.05],
  ['root', 'legs', 'hop', ['jump_tuck', 'crouch'], 3],
  ['root', 'legs', 'stay', 'jump_tuck', 0.3],
  // legs -> spine: a low stance with a deep bow or a back lean tips the balance; sitting keeps the trunk up
  ['legs', 'spine', ['kneel_left', 'kneel_right', 'sit', 'squat'], 'lean_back', 0.4],
  ['legs', 'spine', ['sit', 'squat'], 'bow', 0.5],
  ['legs', 'spine', ['crouch', 'squat'], 'lean_forward', 1.6],
  ['legs', 'spine', 'jump_tuck', ['bow', 'slump'], 0.4],
  ['legs', 'spine', ['lunge_left', 'lunge_right', 'kick_right'], ['side_bend_left', 'side_bend_right'], 0.5],
  // spine -> head: the head finishes the trunk's line (a bow looks down, a slump hangs, a proud chest looks level/up).
  // A twisted chest is left to the mined lifts: real heads counter-rotate to keep the gaze (twist_left with look_right)
  ['spine', 'head', 'bow', 'look_down', 2.5],
  ['spine', 'head', 'bow', 'look_up', 0.15],
  ['spine', 'head', 'slump', 'look_down', 2],
  ['spine', 'head', 'slump', 'look_up', 0.3],
  ['spine', 'head', 'proud_chest', 'look_down', 0.4],
  ['spine', 'head', 'proud_chest', 'look_up', 1.4],
  ['spine', 'head', 'lean_back', 'look_up', 1.5],
  ['spine', 'head', 'side_bend_left', 'tilt_left', 1.6],
  ['spine', 'head', 'side_bend_right', 'tilt_right', 1.6],
  // spine -> arms: a slumped or bowing trunk does not punch the air; a bow keeps the hands low or on the chest
  ['spine', 'left_arm', ['slump', 'bow'], ARMS_UP, 0.35],
  ['spine', 'right_arm', ['slump', 'bow'], ARMS_UP, 0.35],
  ['spine', 'left_arm', 'bow', ['rest', 'cross_chest'], 1.4],
  ['spine', 'right_arm', 'bow', ['rest', 'cross_chest'], 1.4],
  ['spine', 'left_arm', 'proud_chest', 'hand_on_hip', 1.5],
  ['spine', 'right_arm', 'proud_chest', 'hand_on_hip', 1.5],
  ['spine', 'left_arm', 'lean_forward', 'reach_forward', 1.5],
  ['spine', 'right_arm', 'lean_forward', 'reach_forward', 1.5],
  // siblings: a clap needs both hands; walking arms swing in opposition, not together
  ['left_arm', 'right_arm', 'clap', 'clap', 6],
  ['left_arm', 'right_arm', 'clap', NOT_CLAP, 0.2],
  ['left_arm', 'right_arm', NOT_CLAP, 'clap', 0.2],
  ['left_arm', 'right_arm', 'swing_forward', 'swing_back', 3],
  ['left_arm', 'right_arm', 'swing_back', 'swing_forward', 3],
  ['left_arm', 'right_arm', 'swing_forward', 'swing_forward', 0.4],
  ['left_arm', 'right_arm', 'swing_back', 'swing_back', 0.4],
  ['left_arm', 'right_arm', 'cover_face', 'cover_face', 2],
  ['left_arm', 'right_arm', 'hand_on_hip', 'hand_on_hip', 1.8],
  ['left_arm', 'right_arm', 'shrug', 'shrug', 2.5],
  // arm swing vs leg stride: the arm opposite the forward leg swings forward
  ['legs', 'left_arm', 'step_right_forward', 'swing_forward', 2.5],
  ['legs', 'left_arm', 'step_right_forward', 'swing_back', 0.4],
  ['legs', 'left_arm', 'step_left_forward', 'swing_back', 2.5],
  ['legs', 'left_arm', 'step_left_forward', 'swing_forward', 0.4],
  ['legs', 'right_arm', 'step_left_forward', 'swing_forward', 2.5],
  ['legs', 'right_arm', 'step_left_forward', 'swing_back', 0.4],
  ['legs', 'right_arm', 'step_right_forward', 'swing_back', 2.5],
  ['legs', 'right_arm', 'step_right_forward', 'swing_forward', 0.4],
  ['legs', 'left_arm', 'sit', ['swing_forward', 'swing_back'], 0.3],
  ['legs', 'right_arm', 'sit', ['swing_forward', 'swing_back'], 0.3],
  ['legs', 'left_arm', 'jump_tuck', ['raise_overhead', 'fist_pump', 'swing_forward'], 1.6],
  ['legs', 'right_arm', 'jump_tuck', ['raise_overhead', 'fist_pump', 'swing_forward'], 1.6],
  // travel keeps the arms loose (swing / rest), not a static salute or overhead hold
  ['root', 'left_arm', TRAVEL, ['swing_forward', 'swing_back', 'rest'], 1.3],
  ['root', 'right_arm', TRAVEL, ['swing_forward', 'swing_back', 'rest'], 1.3],
  // hands vs gaze: the head follows a gesturing hand to its side, covers look down, a hand to the ear tilts toward it
  ['left_arm', 'head', ['wave', 'point_forward', 'point_side', 'point_back', 'arm_out_side', 'hand_to_ear'], 'look_right', 0.6],
  ['right_arm', 'head', ['wave', 'point_forward', 'point_side', 'point_back', 'arm_out_side', 'hand_to_ear'], 'look_left', 0.6],
  ['left_arm', 'head', 'hand_to_ear', 'tilt_left', 1.8],
  ['right_arm', 'head', 'hand_to_ear', 'tilt_right', 1.8],
  ['left_arm', 'head', 'cover_face', 'look_down', 1.8],
  ['right_arm', 'head', 'cover_face', 'look_down', 1.8],
  ['left_arm', 'head', 'cover_face', 'look_up', 0.4],
  ['right_arm', 'head', 'cover_face', 'look_up', 0.4],
  ['left_arm', 'head', 'salute', ['look_down', 'nod', 'shake'], 0.4],
  ['right_arm', 'head', 'salute', ['look_down', 'nod', 'shake'], 0.4],
  ['left_arm', 'head', 'raise_overhead', 'look_down', 0.5],
  ['right_arm', 'head', 'raise_overhead', 'look_down', 0.5],
];

const asList = (x: string | readonly string[]) => (typeof x === 'string' ? [x] : x);
const RULE_INDEX = (() => {
  const m = new Map<string, { a: readonly string[]; b: readonly string[]; lift: number }[]>();
  for (const [f, t, a, b, lift] of ASSOC_RULES) {
    const k = edgeKey(f, t);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push({ a: asList(a), b: asList(b), lift });
  }
  return m;
})();

/** The rule lift for one edge and pair of choices (product of the matching rules; 1 when none match). */
export function ruleLift(from: TreePart, to: TreePart, a: string, b: string): number {
  let l = 1;
  for (const r of RULE_INDEX.get(edgeKey(from, to)) ?? []) {
    if ((r.a.includes('*') || r.a.includes(a)) && (r.b.includes('*') || r.b.includes(b))) l *= r.lift;
  }
  return l;
}

const clampLift = (x: number) => Math.min(LIFT_MAX, Math.max(LIFT_MIN, x));

/** Combined lift of (from = a, to = b): mined x rule, clamped. Order-insensitive in the edge direction. */
export function assocLift(table: AssocTable | undefined, from: TreePart, to: TreePart, a: string, b: string): number {
  let f = from, t = to, x = a, y = b;
  if (!TREE_EDGES.some(([p, q]) => p === f && q === t)) {
    if (!TREE_EDGES.some(([p, q]) => p === t && q === f)) return 1;
    [f, t, x, y] = [to, from, b, a];
  }
  const mined = table?.lift[edgeKey(f, t)]?.[x]?.[y] ?? 1;
  return clampLift(mined ** MINED_WEIGHT * ruleLift(f, t, x, y));
}

// ---------------- mining (scripts/tree-assoc.ts) ----------------

/** One frame for labelling: local joint Eulers (deg) and the root transform. */
export interface LabelFrame { joints: Record<JointName, Euler>; root: { x: number; y: number; z: number; yaw: number } }

const POSE_QUATS = (() => {
  const out: Record<BodyPart, { name: string; q: Quaternion[] }[]> = { head: [], spine: [], left_arm: [], right_arm: [], legs: [] };
  // cyclic poses (nod, shake, wave, beckon, march) are motions, not static shapes: a static frame cannot show them
  for (const p of POSE_LIBRARY) {
    if (p.cycle?.length) continue;
    out[p.part].push({ name: p.name, q: PART_JOINTS[p.part].map((j) => eulerToQuat(p.joints[j] ?? [0, 0, 0])) });
  }
  return out;
})();

/** RMS joint angle (deg) above which a frame's part counts as unlike every library pose (not labelled). */
export const LABEL_MAX_DEG = 40;

/** Nearest library pose of one part (RMS over the part's joints of the rotation angle, deg), or undefined if too far. */
export function nearestPartPose(joints: Record<JointName, Euler>, part: BodyPart): { name: string; deg: number } | undefined {
  const qs = PART_JOINTS[part].map((j) => eulerToQuat(joints[j] ?? [0, 0, 0]));
  let best: { name: string; deg: number } | undefined;
  for (const p of POSE_QUATS[part]) {
    let s = 0;
    for (let k = 0; k < qs.length; k++) {
      const ang = (2 * Math.acos(Math.min(1, Math.abs(qs[k].dot(p.q[k])))) * 180) / Math.PI;
      s += ang * ang;
    }
    const deg = Math.sqrt(s / qs.length);
    if (!best || deg < best.deg) best = { name: p.name, deg };
  }
  return best && best.deg <= LABEL_MAX_DEG ? best : undefined;
}

/** Root move over a window of frames (fps): body-frame travel, turn rate and lift. */
export function rootMoveOf(frames: LabelFrame[], fps: number, standY: number): RootMove {
  const a = frames[0].root, b = frames[frames.length - 1].root;
  const dt = (frames.length - 1) / fps;
  if (dt <= 0) return 'stay';
  const lift = Math.max(...frames.map((f) => f.root.y)) - standY;
  if (lift > 0.08) return 'hop';
  const dyaw = b.yaw - a.yaw;
  if (Math.abs(dyaw) / dt > 40) return dyaw > 0 ? 'turn_left' : 'turn_right';
  const r = (a.yaw * Math.PI) / 180;
  const dx = b.x - a.x, dz = b.z - a.z;
  const fwd = (dx * Math.sin(r) + dz * Math.cos(r)) / dt, left = (dx * Math.cos(r) - dz * Math.sin(r)) / dt;
  if (Math.max(Math.abs(fwd), Math.abs(left)) < 0.25) return 'stay';
  if (Math.abs(fwd) >= Math.abs(left)) return fwd > 0 ? 'step_forward' : 'step_back';
  return left > 0 ? 'step_left' : 'step_right';
}

/** Labels of one frame per tree node (undefined = unlike every library pose). */
export type FrameLabels = Partial<Record<TreePart, string>>;

/** Label a take sampled at `fps`, every `stride` frames. */
export function labelTake(frames: LabelFrame[], fps: number, stride: number): FrameLabels[] {
  const ys = frames.map((f) => f.root.y).sort((x, y) => x - y);
  const standY = ys[Math.floor(ys.length / 2)];
  const half = Math.round(fps * 0.4);
  const out: FrameLabels[] = [];
  for (let k = 0; k < frames.length; k += stride) {
    const l: FrameLabels = {};
    for (const part of BODY_PARTS) {
      const n = nearestPartPose(frames[k].joints, part);
      if (n) l[part] = n.name;
    }
    l.root = rootMoveOf(frames.slice(Math.max(0, k - half), Math.min(frames.length, k + half + 1)), fps, standY);
    out.push(l);
  }
  return out;
}

/** Aggregate per-take label sequences into an association table (each take weighs 1). Pure. */
export function mineAssociations(takes: FrameLabels[][], source: string, pseudo = 0.5): AssocTable {
  const n = takes.length;
  const marg: Partial<Record<TreePart, Record<string, number>>> = {};
  const joint: Record<string, Record<string, Record<string, number>>> = {};
  for (const take of takes) {
    if (!take.length) continue;
    const w = 1 / take.length;
    for (const l of take) {
      for (const p of TREE_PARTS) if (l[p]) { const m = (marg[p] ??= {}); m[l[p]!] = (m[l[p]!] ?? 0) + w; }
      for (const [f, t] of TREE_EDGES) {
        const a = l[f], b = l[t];
        if (!a || !b) continue;
        const e = ((joint[edgeKey(f, t)] ??= {})[a] ??= {});
        e[b] = (e[b] ?? 0) + w;
      }
    }
  }
  // lift = (C(a,b) + m) / (E(a,b) + m), E = C(a) C(b) / N, in take units; shrinks to 1 without support
  const lift: AssocTable['lift'] = {};
  for (const [f, t] of TREE_EDGES) {
    const k = edgeKey(f, t);
    const ma = marg[f] ?? {}, mb = marg[t] ?? {};
    const out: Record<string, Record<string, number>> = {};
    for (const a of Object.keys(ma)) for (const b of Object.keys(mb)) {
      const c = joint[k]?.[a]?.[b] ?? 0;
      const e = (ma[a] * mb[b]) / n;
      const l = (c + pseudo) / (e + pseudo);
      if (Math.abs(Math.log(l)) < 0.05) continue; // keep the table small: ~1 is the default
      (out[a] ??= {})[b] = Math.round(clampLift(l) * 1000) / 1000;
    }
    lift[k] = out;
  }
  const marginals: AssocTable['marginals'] = {};
  for (const p of TREE_PARTS) {
    const m = marg[p] ?? {};
    const tot = Object.values(m).reduce((s, x) => s + x, 0) || 1;
    marginals[p] = Object.fromEntries(Object.entries(m).sort((x, y) => y[1] - x[1]).map(([kk, v]) => [kk, Math.round((v / tot) * 10000) / 10000]));
  }
  return { version: 1, source, takes: n, marginals, lift };
}

export const ROOT_CHOICES: readonly RootMove[] = ROOT_MOVES;
