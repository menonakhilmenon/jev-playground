// The robot (docs/robot.md): "dance like a robot", "do the robot", "robot dance", "move like a robot" play a staccato
// robot routine, "walk like a robot" a mechanical march. Pure; browser-safe.
//
// Why: every robot prompt anchored the robot_dance card, so the script writer wrote the same four beats for every seed
// (ready, left / right locks, forward piston, "powers down"), the card's staged poses were soft (elbows 120-160 deg,
// wrists dropped), the dance grid moved each change over half a count (300 ms, eased) under the dance springs, a
// per-count chest pop / head bob and the footwork's knee dip (never still), and the "freeze" key pose put the chin
// 25 deg down and the trunk 10 deg forward for the last third. A robot walk did not walk at all (the dance card).
//
// The routine: a beat grid (100-120 bpm per seed). Every change is a HIT: the parts that change snap to the new pose
// in ~90-200 ms (minimum-jerk to a 5 % overshoot, then a 90 ms settle back), sized by the hand travel so the hands stay
// under ~4 m/s and 100 m/s^2, timed so the pose arrives on the count; between hits the body holds dead still (the
// keys are identical and played raw: no idle, lively, lag, secondary springs or accents). Poses are mechanical: elbows
// at 90 deg, wrists flat, the trunk upright, the knees a little bent, feet parallel. Moves are isolations: one arm at a
// time, head ticks with the body frozen, the torso turning over locked hips, weight shifts, small side steps; the
// sequence is seeded (and steered by words that name the head, the torso, steps or a weight shift). It ends with a hit
// into the neutral robot stance (forearms forward), held. The walk: one step per count, flat-footed and stiff-kneed,
// the foot lands and the body stops, the arms swing rigidly from the shoulder with the elbows locked at 90 deg, the
// head ticks to a side and back; it ends feet together in the neutral stance.
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type JointName } from './types.js';
import { eulerToQuat, fk, quatToEuler, type JointPose } from './skeleton.js';
import { leftArm, mirrorJoints } from './poses.js';
import { cloneFrame, legFrameOf, lerpFrame, reachable, solveLegs, LEG_JOINTS, type LegFrame } from './anatomy/footwork.js';
import { projectFeasible } from './anatomy/feasible.js';

/** false = the old staging (env HUMANOID_ROBOT=0). */
export const ROBOT_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ROBOT !== '0' };

export type RobotKind = 'dance' | 'walk';

const ROBOT_RE = /\b(?:robot(?:s|ic|ically|-?like)?|androids?|droids?|cyborgs?|automatons?|mechanical(?:ly)?|like a machine)\b/;
const NOT_ROBOT_RE = /\brobot(?:ic)? (?:vacuum|lawn ?mower|voice|arm (?:on|of) (?:a|the))\b/;
const ROBOT_NOUN_RE = /\b(?:robot\w*|androids?|droids?|cyborgs?|automatons?)\b/;
/** Dancing / moving as a robot. */
const ROBOT_DANCE_RE = /\b(?:danc\w*|do(?:es|ing)? (?:the|a) robot|robot(?:ic)? (?:dance|moves?|routine|style)|the robot\b|mov(?:e|es|ing)|groov\w*|pop(?:s|ping)? and lock|act(?:s|ing)? like|behav\w* like)\b/;
/** Walking words: the robot walks (a march) instead of dancing on the spot. */
const WALK_RE = /\b(?:walk\w*|march\w*|strid\w*|stroll\w*|strut\w*|pac(?:e|es|ing)|steps? (?:forward|across|ahead|around)|across the room)\b/;
/** A beat that ends the robot (relaxes, becomes human again, bows out, sits down). */
const END_RE = /\b(?:relax\w*|back to normal|returns? to normal|becomes? human|shakes? (?:it )?off|bows?|curts(?:e)?ys?|sits? down|lies? down|walks? (?:off|away) normally)\b/;

/** Robot kind of a text (a prompt or a beat's words), undefined = no robot. */
export function robotKindOf(text: string): RobotKind | undefined {
  const s = (text ?? '').toLowerCase();
  if (!ROBOT_RE.test(s) || NOT_ROBOT_RE.test(s)) return undefined;
  // "mechanical" alone is a manner ("waves mechanically"): only a robot noun, or mechanical dancing / moving, is the robot
  if (!ROBOT_NOUN_RE.test(s) && !/\b(?:danc\w*|mov(?:e|es|ing)|walk\w*|march\w*)\b/.test(s)) return undefined;
  if (WALK_RE.test(s) && !/\bdanc/.test(s)) return 'walk';
  // the routine replaces the beats: only for dancing / moving as a robot (or the bare move), not "picks up a box like a robot"
  return ROBOT_DANCE_RE.test(s) || /^\s*(?:(?:the|a) )?robot(?:ic)?\s*$/.test(s) ? 'dance' : undefined;
}

interface BeatLike { beatIndex: number }
interface PlanLike { prompt: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string }[] } }
export interface RobotRun { kind: RobotKind; /** consecutive beats the routine plays (sorted) */ beats: number[]; /** their words */ words: string[] }

/**
 * The robot run of a decision: a robot prompt's beats up to one that ends the robot (relaxes, bows, ...), else the
 * run of beats whose own words name a robot. undefined = no robot.
 */
export function robotRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): RobotRun | undefined {
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.length) return undefined;
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();
  const pk = robotKindOf(d.prompt ?? '');
  const out: number[] = [];
  const ws: string[] = [];
  let kind = pk;
  for (const b of beats) {
    const w = words(b);
    const bk = robotKindOf(w);
    if (!pk && !out.length && !bk) continue;
    if (out.length && END_RE.test(w) && !bk) break;
    if (!pk && out.length && !bk) break;
    if (!kind) kind = bk;
    out.push(b.beatIndex);
    ws.push(w);
  }
  if (!out.length || !kind) return undefined;
  // a robot dance whose beats walk (the script set the robot walking) marches those steps
  return { kind, beats: out, words: ws };
}

// ---------- body state ----------
type Dir = [number, number, number];
/** An arm shape (left-arm frame: +x out to the side, +y up, +z forward): upper-arm and forearm directions. */
interface ArmShape { u: Dir; f: Dir }
/** Mechanical arm shapes (elbows at 90 deg, wrists flat). */
export const ROBOT_ARMS = {
  /** upper arm down beside the ribs, forearm straight forward at waist height (the neutral robot arm) */
  ready: { u: [0.1, -1, 0.02], f: [0.04, 0, 1] },
  /** upper arm out to the side at shoulder height, forearm straight up (goal post) */
  up: { u: [1, 0, 0.02], f: [0, 1, 0.02] },
  /** upper arm out to the side, forearm straight down */
  down: { u: [1, 0, 0.02], f: [0, -1, 0.02] },
  /** upper arm out to the side, forearm forward at shoulder height (the piston) */
  piston: { u: [1, 0, 0], f: [0, 0, 1] },
  /** upper arm forward at shoulder height, forearm straight up */
  front_up: { u: [0.12, 0, 1], f: [0, 1, 0] },
  /** forearm level across the chest in front of the body */
  across: { u: [0.15, -0.55, 0.82], f: [-1, 0, 0.04] },
} satisfies Record<string, ArmShape>;
export type ArmName = keyof typeof ROBOT_ARMS;
/** Arm swung `deg` forward (+) / back (-) from hanging with the elbow locked at 90 deg, forearm forward (the robot walk). */
const swingArm = (deg: number): ArmShape => {
  const a = (deg * Math.PI) / 180;
  return { u: [0.1, -Math.cos(a), Math.sin(a)], f: [0.04, Math.sin(a), Math.cos(a)] };
};
type Arm = ArmName | ArmShape;
const shapeOf = (a: Arm): ArmShape => (typeof a === 'string' ? ROBOT_ARMS[a] : a);

interface Foot { x: number; z: number }
export interface RobotBody {
  l: Arm; r: Arm;
  /** head yaw (deg, + = to the character's left) relative to the chest; neck takes 40 % of it */
  head: number;
  /** head roll (deg) */
  tilt: number;
  /** torso yaw over locked hips (deg, + = left): spine 35 %, chest 65 % */
  torso: number;
  /** pelvis (body frame, m): x, z; drop below standing */
  hipX: number; hipZ: number; drop: number;
  feet: { l: Foot; r: Foot };
}

/** Numbers of the routine. */
export const ROBOT = {
  /** knees a little bent: pelvis this far below standing (m); the walk stays stiffer */
  drop: 0.028, walkDrop: 0.014,
  /** half the distance between the ankles (m) */
  footX: 0.115,
  /** overshoot of a hit (share of the change) and its settle back (ms) */
  overshoot: 0.05, settleMs: 90,
  /** hit move time (ms) bounds; the hands' peak speed / acceleration and the bones' turn rate it is sized for (m/s, m/s^2, deg/s) */
  minMs: 90, maxMs: 400, vmax: 3.2, amax: 100, degMax: 900,
  /** key spacing inside a hit (ms) */
  keyMs: 15,
  /** step: swing-foot lift (m), move time bounds (ms) */
  liftM: 0.035, stepMinMs: 340, stepMaxMs: 440,
  /** robot walk: stride (m), arm swing forward / back (deg) */
  stride: 0.27, swingF: 34, swingB: -24,
} as const;

const ssm = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Minimum-jerk 0 -> 1. */
const mj = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * u * (10 - 15 * u + 6 * u * u));
/** Hit progress at t ms after the move starts: to 1 + overshoot in T1, back to 1 over T2. */
export function snapAt(t: number, T1: number, T2: number, os: number): number {
  if (t <= 0) return 0;
  if (t < T1) return (1 + os) * mj(t / T1);
  if (t < T1 + T2) return 1 + os * (1 - mj((t - T1) / T2));
  return 1;
}

const UPPER: JointName[] = JOINTS.filter((j) => !(LEG_JOINTS as readonly string[]).includes(j));
const qa = new Quaternion(), qb = new Quaternion();
/** Joint-wise slerp a -> b at u (u > 1 extrapolates: the overshoot). */
function slerpUpper(a: JointPose, b: JointPose, u: number, out: JointPose): void {
  for (const j of UPPER) {
    if (a[j].every((v, i) => Math.abs(v - b[j][i]) < 1e-6)) { out[j] = [...a[j]] as JointPose[JointName]; continue; }
    eulerToQuat(a[j], qa);
    eulerToQuat(b[j], qb);
    // unclamped slerp (three's slerp extrapolates for u > 1)
    out[j] = quatToEuler(qa.clone().slerp(qb, u));
  }
}

function armJoints(side: 'l' | 'r', a: Arm): Partial<JointPose> {
  const s = shapeOf(a);
  const j = leftArm(s.u, s.f, [0, 0, 0], [0, 0, 1]) as Partial<JointPose>;
  return side === 'l' ? j : (mirrorJoints(j) as Partial<JointPose>);
}

export interface RobotKey { tMs: number; beatIndex: number; joints: JointPose; offset: { x: number; z: number }; /** a hit lands on this key (else a move / hold key) */ hit: boolean }
export interface RobotRoutine {
  kind: RobotKind;
  bpm: number;
  countMs: number;
  /** keys from t = 0 (the routine's start) */
  keys: RobotKey[];
  /** hit times (ms from the start; the pose arrives here) */
  hits: number[];
  /** count 0 (ms from the start) and the counts to the last hit */
  t0Ms: number;
  counts: number;
  durationMs: number;
}

/** A planned hit: on count c, these body parts change; a step moves one foot. */
interface Hit { c: number; set: Partial<Omit<RobotBody, 'feet'>>; step?: { foot: 'l' | 'r'; to: Foot } }

function rngOf(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const pick = <T,>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length) % xs.length];
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');

/** Arm shapes a single-arm tick picks from. */
const TICK_ARMS: ArmName[] = ['up', 'down', 'piston', 'front_up', 'across', 'ready'];
/** Shape pairs a half turn of the forearm apart. */
const FLIP: Record<string, ArmName> = { up: 'down', down: 'up' };

export type RobotMove = 'arm_ticks' | 'alternate' | 'head_ticks' | 'torso_turn' | 'piston' | 'weight_shift' | 'side_step';
export const ROBOT_MOVES: RobotMove[] = ['arm_ticks', 'alternate', 'head_ticks', 'torso_turn', 'piston', 'weight_shift', 'side_step'];
/** Words of a beat that ask for a move (only these steer the routine; the rest is seeded). */
const MOVE_WORDS: [RegExp, RobotMove][] = [
  [/\bhead\b|\blooks?\b|\bscan/, 'head_ticks'],
  [/\btorso\b|\btwist|\brotat|\bupper body\b|\bturns? (?:the )?(?:body|chest|shoulders|waist)\b/, 'torso_turn'],
  [/\bsteps?\b|\bslides?\b|\bshuffl|\bglide/, 'side_step'],
  [/\bweight\b|\bhips?\b|\bshift/, 'weight_shift'],
];

/**
 * One 4-count move from state `st` (the arms / head / torso / pelvis it starts from): its hits (counts 0..3.5 from the
 * move's downbeat). Moves that turn the head / torso, shift or step return to centre on their last hit.
 */
function moveHits(m: RobotMove, r: Rng, st: RobotBody): Hit[] {
  const hits: Hit[] = [];
  // a move of the head, torso or legs over arms at the neutral (forearms forward, hard to read from the front) sets a
  // mechanical arm frame on its first count
  const frame = (): Hit['set'] => {
    if (st.l !== 'ready' || st.r !== 'ready') return {};
    const [a, b] = pick(r, [['piston', 'piston'], ['up', 'down'], ['down', 'up'], ['up', 'up'], ['front_up', 'piston']] as [ArmName, ArmName][]);
    return { l: a, r: b };
  };
  switch (m) {
    case 'arm_ticks': {
      // one arm at a time, each count a new shape; the head may tick toward the arm on the 'and'
      let side: 'l' | 'r' = r() < 0.5 ? 'l' : 'r';
      const cur = { l: st.l, r: st.r };
      const headTick = r() < 0.4;
      for (let k = 0; k < 4; k++) {
        const o = cur[other(side)];
        // no 180 deg forearm flips (up <-> down): within the speed limits they take ~370 ms, no longer a snap
        const pool = TICK_ARMS.filter((a) => a !== cur[side] && !(a === 'across' && o === 'across') && FLIP[a as string] !== cur[side]);
        const a = pick(r, pool);
        cur[side] = a;
        hits.push({ c: k, set: { [side]: a } });
        if (headTick && k < 3) hits.push({ c: k + 0.5, set: { head: k % 2 ? 0 : side === 'l' ? 30 : -30 } });
        side = other(side);
      }
      if (headTick) hits.push({ c: 3.5, set: { head: 0 } });
      break;
    }
    case 'alternate': {
      // the classic locks: one forearm up and the other down, switching on every count; the head ticks toward the up arm
      // (pairs a quarter turn apart: up / down flips the forearm a half turn, too slow for a snap)
      const pair = pick(r, [['up', 'piston'], ['down', 'piston'], ['front_up', 'ready'], ['up', 'ready']] as [ArmName, ArmName][]);
      let lUp = r() < 0.5;
      const look = r() < 0.7;
      for (let k = 0; k < 4; k++) {
        hits.push({ c: k, set: { l: lUp ? pair[0] : pair[1], r: lUp ? pair[1] : pair[0] } });
        if (look) hits.push({ c: k + 0.5, set: { head: k === 3 ? 0 : lUp ? 30 : -30 } });
        lUp = !lUp;
      }
      break;
    }
    case 'head_ticks': {
      // the body frozen, the head ticks side to side (double time on half the seeds)
      const dbl = r() < 0.5;
      const s = r() < 0.5 ? 1 : -1;
      const yaws = dbl ? [20, 40, 0, -20, -40, -20, 0, 0].map((y) => y * s) : pick(r, [[40, 0, -40, 0], [40, -40, 40, 0], [-40, 0, 40, 0]]).map((y) => y * s);
      const tilt = r() < 0.4 ? 12 * s : 0;
      const arms = frame();
      if (Object.keys(arms).length) { hits.push({ c: 0, set: arms }); yaws.forEach((y, k) => hits.push({ c: 1 + (dbl ? k * 0.5 : k * 0.75), set: { head: y, ...(tilt ? { tilt: y ? Math.sign(y) * -tilt : 0 } : {}) } })); }
      else yaws.forEach((y, k) => hits.push({ c: dbl ? k * 0.5 : k, set: { head: y, ...(tilt ? { tilt: y ? Math.sign(y) * -tilt : 0 } : {}) } }));
      break;
    }
    case 'torso_turn': {
      // the torso turns over locked hips while the head stays facing front, then the head clicks round to follow
      const s = r() < 0.5 ? 1 : -1;
      const a = 24;
      hits.push({ c: 0, set: { torso: a * s, head: -a * s, ...frame() } });
      hits.push({ c: 1, set: { head: 0 } });
      hits.push({ c: 2, set: { torso: -a * s, head: a * s } });
      hits.push({ c: 3, set: { torso: 0, head: 0 } });
      break;
    }
    case 'piston': {
      // both forearms hinge together: forward, up, forward, down (or one arm leads by half a count)
      const seq = pick(r, [['piston', 'up', 'piston', 'down'], ['piston', 'front_up', 'piston', 'ready'], ['up', 'piston', 'down', 'piston']] as ArmName[][]);
      const lead = r() < 0.4 ? (r() < 0.5 ? 'l' : 'r') : undefined;
      seq.forEach((a, k) => {
        if (lead) { hits.push({ c: k, set: { [lead]: a } }); hits.push({ c: k + 0.5, set: { [other(lead)]: a } }); }
        else hits.push({ c: k, set: { l: a, r: a } });
      });
      break;
    }
    case 'weight_shift': {
      // the pelvis shifts over one foot and the other with the knees sinking a little; one arm hinges up on each shift
      const s = r() < 0.5 ? 1 : -1;
      const arm = pick(r, ['front_up', 'up', 'piston'] as ArmName[]);
      for (let k = 0; k < 3; k++) {
        const d = (k % 2 ? -1 : 1) * s;
        const up: 'l' | 'r' = d > 0 ? 'l' : 'r';
        hits.push({ c: k, set: { hipX: 0.035 * d, drop: ROBOT.drop + 0.02, [up]: arm, [other(up)]: 'ready' } });
      }
      hits.push({ c: 3, set: { hipX: 0, drop: ROBOT.drop, l: 'ready', r: 'ready' } });
      break;
    }
    case 'side_step': {
      // a small mechanical step out to one side and the other foot closing, then back
      const s = r() < 0.5 ? 1 : -1;
      const w = 0.13 * s;
      const lead: 'l' | 'r' = s > 0 ? 'l' : 'r';
      const f = { l: { ...st.feet.l }, r: { ...st.feet.r } };
      const go = (foot: 'l' | 'r', dx: number, c: number, set: Hit['set'] = {}) => { f[foot] = { x: f[foot].x + dx, z: f[foot].z }; hits.push({ c, set, step: { foot, to: { ...f[foot] } } }); };
      go(lead, w, 0, { head: 30 * s, ...frame() });
      go(other(lead), w, 1);
      go(other(lead), -w, 2, { head: -30 * s });
      go(lead, -w, 3, { head: 0 });
      break;
    }
  }
  return hits;
}

export interface RobotInput {
  kind: RobotKind;
  /** labels: the run's beats (in order) and their words */
  beats: number[];
  words: string[];
  /** per beat: its decision travels (root step_*): a walk's steps are labelled with those beats */
  moving?: boolean[];
  seed: number;
  /** pose the routine starts from and the rest pose (its head / hand joints fill the parts the robot does not set) */
  from: JointPose;
  rest: JointPose;
}

/** The neutral robot stance from a rest pose's feet. */
function neutralBody(from: JointPose, kind: RobotKind): RobotBody {
  const f = legFrameOf(from);
  const mid = { x: (f.l.pos.x + f.r.pos.x) / 2, z: (f.l.pos.z + f.r.pos.z) / 2 };
  return { l: 'ready', r: 'ready', head: 0, tilt: 0, torso: 0, hipX: mid.x, hipZ: mid.z, drop: kind === 'walk' ? ROBOT.walkDrop : ROBOT.drop, feet: { l: { x: mid.x + ROBOT.footX, z: mid.z }, r: { x: mid.x - ROBOT.footX, z: mid.z } } };
}

/** The routine's hits (counts from count 0, the stance hit) for a run. */
export function planRobot(input: Pick<RobotInput, 'kind' | 'words' | 'seed'>, start: RobotBody): { bpm: number; hits: Hit[]; counts: number; moves: RobotMove[] } {
  const r = rngOf(input.seed * 2654435761 + 17);
  const bpm = input.kind === 'walk' ? pick(r, [96, 100, 104, 108]) : pick(r, [100, 104, 108, 112, 116, 120]);
  const hits: Hit[] = [{ c: 0, set: { l: 'ready', r: 'ready', head: 0, tilt: 0, torso: 0, hipX: start.hipX, drop: start.drop } }];
  const st: RobotBody = { ...start, feet: { l: { ...start.feet.l }, r: { ...start.feet.r } } };
  const apply = (h: Hit) => { Object.assign(st, h.set); if (h.step) st.feet[h.step.foot] = { ...h.step.to }; };
  const moves: RobotMove[] = [];
  let c = 2;
  if (input.kind === 'walk') {
    // one step per count: the first step half a stride, the last closes the feet; the arms swing rigidly opposite the
    // stepping leg; the head ticks to a side and back now and then; on some seeds a stop mid-way with head ticks
    // the steps the words name ("four stiff steps"), else 6-9
    const NUM: Record<string, number> = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const said = input.words.join(' ').match(/\b(\d+|three|four|five|six|seven|eight|nine|ten)\b(?:\s+\w+){0,2}\s+steps?\b/);
    const named = said ? Number(said[1]) || NUM[said[1]] : undefined;
    const n = named ? Math.min(10, Math.max(3, named + 1)) : 6 + Math.floor(r() * 4);
    const pauseAt = r() < 0.5 ? 3 + Math.floor(r() * 2) : -1;
    let foot: 'l' | 'r' = r() < 0.5 ? 'l' : 'r';
    const tickEvery = 3 + Math.floor(r() * 2);
    const stride = ROBOT.stride + (r() - 0.5) * 0.06;
    let z = { l: st.feet.l.z, r: st.feet.r.z };
    for (let k = 0; k < n; k++) {
      const last = k === n - 1;
      const to = last ? z[other(foot)] : z[other(foot)] + stride;
      z = { ...z, [foot]: to };
      // (the last step, closing the feet, still swings: the arms snap to the neutral on the end hit)
      const arms = foot === 'l' ? { l: swingArm(ROBOT.swingB), r: swingArm(ROBOT.swingF) } : { l: swingArm(ROBOT.swingF), r: swingArm(ROBOT.swingB) };
      hits.push({ c, set: { ...arms, hipZ: (z.l + z.r) / 2 }, step: { foot, to: { x: st.feet[foot].x, z: to } } });
      if (!last && k % tickEvery === tickEvery - 1) {
        const s = r() < 0.5 ? 1 : -1;
        hits.push({ c: c + 0.5, set: { head: 35 * s } });
        hits.push({ c: c + 1.5, set: { head: 0 } });
      }
      foot = other(foot);
      c += 1;
      if (k === pauseAt) {
        // stop dead: the head ticks left and right, then walks on
        const s = r() < 0.5 ? 1 : -1;
        hits.push({ c, set: { head: 40 * s } }, { c: c + 1, set: { head: -40 * s } }, { c: c + 2, set: { head: 0 } });
        c += 3;
      }
    }
    moves.push('alternate');
    c += 1;
  } else {
    // three 4-count moves, no move twice in a row; words that name a move steer the first matching slot
    const wanted: RobotMove[] = [];
    for (const w of input.words) for (const [re, m] of MOVE_WORDS) if (re.test(w) && !wanted.includes(m)) wanted.push(m);
    const M = 3;
    for (let k = 0; k < M; k++) {
      const prev = moves[moves.length - 1];
      const want = wanted.find((m) => !moves.includes(m) && m !== prev);
      const pool = ROBOT_MOVES.filter((m) => m !== prev && !moves.includes(m));
      // the arms carry the dance: at least one arm move among the first two
      const armPool = pool.filter((m) => m === 'arm_ticks' || m === 'alternate' || m === 'piston');
      // and the legs a weight shift or a side step somewhere (a robot is not planted like a statue)
      const legPool = pool.filter((m) => m === 'weight_shift' || m === 'side_step');
      const needArm = k === 1 && !moves.some((x) => x === 'arm_ticks' || x === 'alternate' || x === 'piston');
      const needLegs = k === M - 1 && !moves.some((x) => x === 'weight_shift' || x === 'side_step');
      const m = want ?? (needArm ? pick(r, armPool) : needLegs && legPool.length ? pick(r, legPool) : pick(r, pool));
      moves.push(m);
      for (const h of moveHits(m, r, st)) { const hh = { ...h, c: c + h.c }; hits.push(hh); apply(hh); }
      c += 4;
    }
  }
  // the end: everything snaps back into the neutral stance on the count, held
  for (const h of hits) apply(h);
  const end: Hit = { c, set: { l: 'ready', r: 'ready', head: 0, tilt: 0, torso: 0, hipX: (st.feet.l.x + st.feet.r.x) / 2, drop: start.drop } };
  hits.push(end);
  hits.sort((a, b) => a.c - b.c);
  return { bpm, hits, counts: c, moves };
}

/** Compile a robot run to keys (from t = 0) for compile.ts. */
export function robotRoutine(input: RobotInput): RobotRoutine & { moves: RobotMove[] } {
  const start = neutralBody(input.from, input.kind);
  const { bpm, hits, counts, moves } = planRobot(input, start);
  const countMs = 60000 / bpm;
  const base: JointPose = { ...input.rest };
  const standY = legFrameOf(input.rest).hips.y;
  const fromF = legFrameOf(input.from);

  const legsOf = (b: RobotBody, liftFoot?: 'l' | 'r', lift = 0, hipBias = 0): LegFrame => {
    const f = cloneFrame(fromF);
    f.pelvis.identity();
    for (const s of ['l', 'r'] as const) {
      f[s].pos.set(b.feet[s].x, fromF[s].pos.y + (s === liftFoot ? lift : 0), b.feet[s].z);
      f[s].yaw = 0; f[s].pitch = 0;
      f[s].knee.set(s === 'l' ? 0.06 : -0.06, 0, 1).normalize();
    }
    f.hips.set(b.hipX + hipBias, standY - b.drop, b.hipZ);
    return reachable(f);
  };
  const upperOf = (b: RobotBody): JointPose => {
    const j = { ...base } as JointPose;
    Object.assign(j, armJoints('l', b.l), armJoints('r', b.r));
    j.spine = [0, 0.35 * b.torso, 0];
    j.chest = [0, 0.65 * b.torso, 0];
    j.neck = [0, 0.4 * b.head, 0.4 * b.tilt];
    j.head = [0, 0.6 * b.head, 0.6 * b.tilt];
    j.l_wrist = [0, 0, 0];
    j.r_wrist = [0, 0, 0];
    return projectFeasible(j);
  };
  const fkW = (j: JointPose) => fk(j, { x: 0, y: 0, z: 0, yaw: 0 });
  const PTS = ['l_wrist', 'r_wrist', 'l_elbow', 'r_elbow', 'head'] as const;
  const BONES = [['l_shoulder', 'l_elbow'], ['l_elbow', 'l_wrist'], ['r_shoulder', 'r_elbow'], ['r_elbow', 'r_wrist'], ['neck', 'head'], ['hips', 'neck']] as const;
  /** Path of a -> b (slerped in 8 steps): the longest point path (m) and the largest bone turn (deg). */
  const travel = (a: JointPose, b: JointPose) => {
    const len = PTS.map(() => 0), turn = BONES.map(() => 0);
    const u = { ...a } as JointPose;
    let prev = fkW(a);
    const dir = (w: ReturnType<typeof fkW>, [p, c]: readonly [JointName, JointName]) => new Vector3(w[c][0] - w[p][0], w[c][1] - w[p][1], w[c][2] - w[p][2]);
    for (let k = 1; k <= 8; k++) {
      slerpUpper(a, b, k / 8, u);
      const w = fkW(u);
      PTS.forEach((n, i) => { len[i] += Math.hypot(w[n][0] - prev[n][0], w[n][1] - prev[n][1], w[n][2] - prev[n][2]); });
      BONES.forEach((bn, i) => { turn[i] += (dir(prev, bn).angleTo(dir(w, bn)) * 180) / Math.PI; });
      prev = w;
    }
    return { d: Math.max(...len), deg: Math.max(...turn) };
  };
  /** Hit move time (ms) for a path: peak hand speed, acceleration and bone turn rate under the limits. */
  const moveMs = (p: { d: number; deg: number }) => {
    const k = 1 + 2 * ROBOT.overshoot;
    const s = p.d * k;
    return Math.min(ROBOT.maxMs, Math.max(ROBOT.minMs, 1000 * Math.max((1.875 * s) / ROBOT.vmax, Math.sqrt((5.77 * s) / ROBOT.amax), (1.875 * p.deg * k) / ROBOT.degMax)));
  };

  // count 0 lands after the entry move from the start pose (from rest, the forearms come up)
  const lead = 380;
  const keys: RobotKey[] = [];
  // beat labels: hits split evenly over the beats in order; a walk's steps go to the beats that travel (when some do),
  // the hits before / after them to the beats before / after
  const even = (i: number, n: number, bs: number[]) => bs[Math.min(bs.length - 1, Math.floor((i / Math.max(1, n)) * bs.length))];
  const labelOf = (i: number) => {
    const mv = input.moving ?? [];
    const k0 = mv.indexOf(true), k1 = mv.lastIndexOf(true);
    const stepIdx = merged.map((h, j) => (h.step ? j : -1)).filter((j) => j >= 0);
    if (input.kind !== 'walk' || k0 < 0 || !stepIdx.length) return even(i, merged.length, input.beats);
    const s0 = stepIdx[0], s1 = stepIdx[stepIdx.length - 1];
    const pre = input.beats.slice(0, k0), mid = input.beats.slice(k0, k1 + 1), post = input.beats.slice(k1 + 1);
    if (i < s0) return pre.length ? even(i, s0, pre) : mid[0];
    if (i <= s1) return even(i - s0, s1 - s0 + 1, mid);
    return post.length ? even(i - s1 - 1, merged.length - s1 - 1, post) : mid[mid.length - 1];
  };
  let cur: RobotBody = { ...start, l: start.l, r: start.r, feet: { l: { ...start.feet.l }, r: { ...start.feet.r } } };
  let curU = { ...input.from } as JointPose;
  let curF = fromF;
  const emit = (tMs: number, u: JointPose, f: LegFrame, beatIndex: number, hit: boolean) => {
    const legs = solveLegs(f);
    keys.push({ tMs: Math.round(tMs * 10) / 10, beatIndex, joints: projectFeasible({ ...u, ...legs.joints } as JointPose), offset: legs.offset, hit });
  };
  emit(0, curU, curF, input.beats[0], false);
  const hitTimes: number[] = [];
  let prevAt: ((t: number) => { u: JointPose; f: LegFrame }) | undefined;
  let prevEnd = -Infinity, prevFree = -Infinity;
  // hits on the same count merge (one move)
  const merged: Hit[] = [];
  for (const h of hits) {
    const m = merged[merged.length - 1];
    if (m && Math.abs(m.c - h.c) < 1e-6) { m.set = { ...m.set, ...h.set }; if (h.step) m.step = h.step; continue; }
    merged.push({ ...h, set: { ...h.set } });
  }
  merged.forEach((h, i) => {
    const tc = lead + h.c * countMs;
    const next: RobotBody = { ...cur, ...h.set, feet: { l: { ...cur.feet.l }, r: { ...cur.feet.r } } };
    if (h.step) {
      next.feet[h.step.foot] = { ...h.step.to };
      // the pelvis travels with the feet (centred over the new stance)
      if (h.set.hipX === undefined) next.hipX = (next.feet.l.x + next.feet.r.x) / 2;
      if (h.set.hipZ === undefined) next.hipZ = (next.feet.l.z + next.feet.r.z) / 2;
    }
    const nu = upperOf(next);
    const nf = legsOf(next);
    let T1 = i === 0 ? Math.max(moveMs(travel(curU, nu)), 260) : moveMs(travel(curU, nu));
    const T2 = ROBOT.settleMs;
    const stepping = !!h.step || Math.hypot(nf.hips.x - curF.hips.x, nf.hips.z - curF.hips.z) > 0.01 || Math.abs(nf.hips.y - curF.hips.y) > 0.005;
    const moved = h.step ? Math.hypot(h.step.to.x - cur.feet[h.step.foot].x, h.step.to.z - cur.feet[h.step.foot].z) : 0;
    const TL = h.step ? Math.min(ROBOT.stepMaxMs, Math.max(ROBOT.stepMinMs, 0.6 * countMs, moved * 800)) : stepping ? Math.max(T1, 160) : 0;
    // the pose arrives on the count: the upper body's 90 % point and the foot's landing are on it
    let tu0 = tc - 0.72 * T1;
    let tl0 = tc - TL;
    let ts = Math.min(tu0, tl0);
    const label = labelOf(i);
    // hits never overlap: one that would start before the previous has stopped (its overshoot peak, its foot down)
    // starts there, from where that one is, a little late
    let fromU = curU, fromLegs = curF;
    if (prevAt && ts < prevEnd) {
      const shift = Math.max(0, prevFree - ts);
      tu0 += shift; tl0 += shift; ts += shift;
      const p = prevAt(ts);
      fromU = p.u; fromLegs = p.f;
      T1 = moveMs(travel(fromU, nu));
      while (keys.length > 1 && keys[keys.length - 1].tMs >= ts) keys.pop();
    }
    const te = Math.max(tu0 + T1 + T2, tl0 + TL);
    // the stance foot: the pelvis leans over it while the other foot is in the air
    const stanceX = h.step ? cur.feet[other(h.step.foot)].x : 0;
    const at = (tt: number) => {
      const pu = snapAt(tt - tu0, T1, T2, ROBOT.overshoot);
      const u = { ...fromU } as JointPose;
      slerpUpper(fromU, nu, pu, u);
      const ul = TL ? Math.min(1, Math.max(0, (tt - tl0) / TL)) : 1;
      // a step: the pelvis moves over the stance foot (0-15 % of the window), the foot is in the air 15-70 %, the pelvis
      // centres over the new stance after it lands
      const pl = h.step ? mj(ul / 0.85) : TL ? mj(ul) : 1;
      let f = lerpFrame(fromLegs, nf, pl);
      if (h.step) {
        const v = Math.min(1, Math.max(0, (ul - 0.15) / 0.55));
        const sw = Math.sin(Math.PI * v);
        const g = cloneFrame(f);
        // the foot goes straight up, across and straight down: it travels only while it is off the floor (a flat,
        // mechanical step; no slide in or out of the landing)
        const ft = h.step.foot, ph = mj(v);
        g[ft].pos.x = fromLegs[ft].pos.x + (nf[ft].pos.x - fromLegs[ft].pos.x) * ph;
        g[ft].pos.z = fromLegs[ft].pos.z + (nf[ft].pos.z - fromLegs[ft].pos.z) * ph;
        g[ft].pos.y += ROBOT.liftM * Math.min(1, 3 * sw);
        // the pelvis comes over the stance foot (within 5 cm of it) before the other foot leaves the floor
        const off = g.hips.x - stanceX, need = Math.max(0, Math.abs(off) - 0.05);
        g.hips.x -= Math.sign(off) * need * ssm(ul / 0.15) * ssm((1 - ul) / 0.3);
        // the stance knee straightens under the swing (the pelvis rises to standing): a stiff-legged step
        g.hips.y += cur.drop * sw;
        f = reachable(g);
      }
      return { u, f };
    };
    for (let t = ts; t < te + 1e-6; t += ROBOT.keyMs) {
      const tt = Math.min(t, te);
      const p = at(tt);
      emit(tt, p.u, p.f, label, false);
      if (tt >= te) break;
    }
    if (te - (keys[keys.length - 1].tMs) > 1e-3) { const p = at(te); emit(te, p.u, p.f, label, false); }
    prevAt = at; prevEnd = te; prevFree = Math.max(tu0 + T1, tl0 + TL);
    keys[keys.length - 1].hit = true;
    hitTimes.push(tc);
    cur = next; curU = nu; curF = nf;
  });
  // hold the neutral stance two counts
  const tEnd = keys[keys.length - 1].tMs + 2 * countMs;
  emit(tEnd, curU, curF, input.beats[input.beats.length - 1], false);
  // keys are time-ordered (a step's lead-in may start before the previous hit settled: keep the later key)
  const out: RobotKey[] = [];
  for (const k of keys) {
    while (out.length && out[out.length - 1].tMs >= k.tMs) out.pop();
    out.push(k);
  }
  return { kind: input.kind, bpm, countMs, keys: out, hits: hitTimes, t0Ms: lead, counts, durationMs: tEnd, moves };
}

/** Elbow flexion (deg) of a pose (for tests / metrics). */
export function elbowFlex(j: JointPose, side: 'l' | 'r'): number {
  const w = fk(j, { x: 0, y: 0, z: 0, yaw: 0 });
  const s = new Vector3(...w[`${side}_shoulder`]), e = new Vector3(...w[`${side}_elbow`]), h = new Vector3(...w[`${side}_wrist`]);
  return (e.clone().sub(s).angleTo(h.clone().sub(e)) * 180) / Math.PI;
}
