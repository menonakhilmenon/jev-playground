// Spins (docs/spin.md): "spin around", "twirl", "do a pirouette", "spin around twice" staged as one continuous turn
// on one foot, the full amount the words ask for.
//
// Why: a spin was a turn_* root per beat with a 45 / 90 / 180 deg answer, and plans split one spin over 2-4 beats
// ("spins halfway around", "completes the spin") with inconsistent amounts and directions: "spin around" ended facing
// away (180), "spin around twice" turned 180-720, a turn right + turn left undid itself, a turn on non-gait legs
// (tiptoe) turned a fixed 90, and a pirouette (a dance card) never turned at all.
//
// Detection (spinBeatsOf, pure): a prompt / beat that names a spin (spin, twirl, pirouette, whirl, full turn, 360, all
// the way around, in a circle). The run of turning beats is a chain: its first beat that actually turns (not "winds
// up for a spin", "gets ready to twirl") is the spin beat; the chain's other beats stay where they are (their turn
// roots are dropped: "completes the spin and settles" lands, it does not turn again). Revolutions: the prompt's count
// ("twice" = 2, "three times" = 3) or the chain's, else one. Direction: the words (right / clockwise), else the spin
// beat's root, else left. Pivot foot: the words ("on the left forefoot"), else the foot already standing, else the
// foot on the turn side.
//
// Staging (planSpin): the weight goes onto the pivot foot with a small plié and a counter-twist of the trunk (prep),
// the heel rises and the free foot pushes off and lifts (retiré for a pirouette, a small tuck otherwise), the arms
// pull in to the chest, and the body turns about the toe of the pivot foot (the toe does not move: no skating),
// accelerating and slowing down; the head spots: it stays on the front while the body turns (up to ~80 deg), whips
// round ahead of the shoulders and picks the front up again each revolution. The free foot comes down beside the pivot
// foot, the heel lowers and the knees absorb (landing) into the beat's own stance and upper body. A beat whose own
// legs stand on one foot (a pirouette card's retiré) ends the spin on the toe, the next beat lands.
// HUMANOID_SPIN=0: the old behaviour.
import { Quaternion, Vector3 } from 'three';
import type { BodyPart, JointName, Tempo } from './types.js';
import { leftArm, mirrorJoints } from './poses.js';
import { DEG, FOOT_HEEL, FOOT_TOE, OFFSETS, clampEuler, fkFull, groundOffset, type JointPose } from './skeleton.js';
import { GAIT_KEY_MS, ankleFrom, solveLeg } from './gait.js';
import { slerpEuler } from './motionlib/adapt.js';
import { JOINTS } from './types.js';

export const SPIN_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SPIN !== '0' };

/** The half-turn read in spinBeatsOf (read at call time; HUMANOID_SPIN_HALF=0 restores the old detection). */
export const spinHalfOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SPIN_HALF !== '0';

export type SpinKind = 'spin' | 'pirouette' | 'twirl';
export interface SpinBeat {
  /** spin: this beat turns; still: a beat of the chain that does not turn (its turn root is dropped). */
  role: 'spin' | 'still';
  /** Signed turn (deg, + = left / counter-clockwise from above). */
  turnDeg: number;
  kind: SpinKind;
  pivot?: 'l' | 'r';
}

/** Words naming a whole-body spin (not "spins the wheel", "twirls her hair"). */
const SPIN_RE = /\b(?:spin(?:s|ning)?|spun|twirl(?:s|ed|ing)?|pirouett\w*|whirl(?:s|ed|ing)?|(?:full|complete|whole) (?:turn|circle|rotation|revolution)s?|360|all the way (?:a)?round|in a (?:full |small |little )?circle|revolutions?)\b/;
const OBJECT_SPIN_RE = /\b(?:spin\w*|twirl\w*|whirl\w*) (?:a|an|the|her|his|its|their|my|your|some) (?!(?:full|complete|whole|quick|fast|slow|little|small|big|happy|graceful|single|double|second|first|joyful|playful)\b)\w+/g;
/** Words of a beat that is part of a turn. */
const TURNISH_RE = /\b(?:turn\w*|spin\w*|spun|twirl\w*|pirouett\w*|pivot\w*|rotat\w*|revolution\w*|whirl\w*|around|circle)\b/;
/** Turn words that only prepare one ("winds up for a spin", "ready to twirl"). */
const PREP_PHRASE_RE = /\b(?:for|to|into|ready to|about to|preparing to|prepares to|before|then) (?:a |an |the )?(?:quick |big |little |happy |full )?(?:spin|twirl|turn|pirouette|rotation|whirl)\w*\b/g;
/** The spin verbs themselves (a half turn without them steps round). */
const SPIN_WORD_RE = /\b(?:spin\w*|spun|twirl\w*|pirouett\w*|whirl\w*)\b/;
const HALF_RE = /\bhalf\w*\b|\b180\b|\bfac(?:e|es|ing) (?:away|the back|behind|backwards?|the other way|the opposite (?:way|direction))\b|\bits back\b/;

export function namesSpin(text: string): boolean {
  return SPIN_RE.test(text.toLowerCase().replace(OBJECT_SPIN_RE, ' '));
}

/** Revolutions a text names (undefined: none named). */
export function spinCountOf(text: string): number | undefined {
  const t = text.toLowerCase();
  if (/\b(?:three times|thrice|triple|three (?:spins|turns|twirls|rotations|revolutions|full))\b/.test(t)) return 3;
  if (/\b(?:twice|two times|double|two (?:spins|turns|twirls|rotations|revolutions|full)|720)\b/.test(t)) return 2;
  if (/\b(?:once|one (?:spin|turn|twirl|full|complete|rotation|revolution)|single)\b/.test(t)) return 1;
  return undefined;
}

/** Turn direction the words name: +1 left (counter-clockwise from above), -1 right, undefined none. */
export function spinDirOf(text: string): 1 | -1 | undefined {
  const t = text.toLowerCase().replace(/\bon(?:to)? (?:the |her |his |its |their |one )?(?:left|right) (?:foot|forefoot|toes?|ball|leg|heel)\b/g, ' ');
  if (/\b(?:counter[- ]?clockwise|anti[- ]?clockwise)\b/.test(t)) return 1;
  if (/\bclockwise\b/.test(t)) return -1;
  const l = /\bleft\w*\b/.test(t), r = /\bright\w*\b/.test(t);
  return l && !r ? 1 : r && !l ? -1 : undefined;
}

export function spinPivotOf(text: string): 'l' | 'r' | undefined {
  const m = /\bon(?:to)? (?:the |her |his |its |their |one )?(left|right) (?:foot|forefoot|toes?|ball|leg|heel)\b/.exec(text.toLowerCase());
  return m ? (m[1] === 'left' ? 'l' : 'r') : undefined;
}

export function spinKindOf(text: string): SpinKind {
  const t = text.toLowerCase();
  if (/\bpirouett\w*|\bballet\b|\bretir|\brelev|\ben dehors\b|\ben dedans\b/.test(t)) return 'pirouette';
  if (/\btwirl\w*/.test(t)) return 'twirl';
  return 'spin';
}

interface BeatLike { beatIndex: number; root: string; turnDeg?: number }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; body?: Partial<Record<string, string>> }[] } }

/**
 * The spin beats of a decision (see the header): per chain, its spin beat (the whole turn) and the chain's other
 * turning beats (still). Pure.
 */
export function spinBeatsOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): Map<number, SpinBeat> {
  const out = new Map<number, SpinBeat>();
  const prompt = (d.prompt ?? '').toLowerCase();
  const promptSpin = namesSpin(prompt);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase().replace(OBJECT_SPIN_RE, ' ');
  const turnish = (b: BeatLike) => TURNISH_RE.test(words(b)) || b.root.startsWith('turn_');
  const turns = (b: BeatLike) => TURNISH_RE.test(words(b).replace(PREP_PHRASE_RE, ' ')) || b.root.startsWith('turn_');
  // chains: runs of turning beats
  const chains: BeatLike[][] = [];
  let run: BeatLike[] = [];
  for (const b of beats) {
    if (turnish(b)) run.push(b);
    else if (run.length) { chains.push(run); run = []; }
  }
  if (run.length) chains.push(run);
  const spinChains = chains.filter((c) => c.some((b) => namesSpin(words(b))) || (promptSpin && chains.length === 1));
  for (const c of spinChains) {
    const main = c.find(turns);
    if (!main) continue;
    const cw = c.map(words).join(' ; ');
    const ctx = `${cw} ; ${promptSpin ? prompt : ''}`;
    const named = (promptSpin && spinChains.length === 1 ? spinCountOf(prompt) : undefined) ?? spinCountOf(cw);
    // a chain that only ever says half a turn (and never completes / continues it) in a prompt that is not a spin
    // Half-turn read (HUMANOID_SPIN_HALF=0: off): a turn beat the decision gave an explicit 180 or less, or whose legs
    // direction says half / 180 / face away, in a prompt that names no spin, is half a turn: "spins around to flee"
    // ("turn 180 degrees on the spot", turnDeg 180) was staged as a full 360 and ran back toward the viewer.
    const halfRead = spinHalfOn() && !promptSpin && named === undefined && c.length === 1 && main.root.startsWith('turn_') && SPIN_WORD_RE.test(cw) &&
      ((main.turnDeg !== undefined && main.turnDeg <= 180) || HALF_RE.test(String(d.plan.script?.beats[main.beatIndex]?.body?.legs ?? '').toLowerCase()));
    const half = !promptSpin && named === undefined && c.length === 1 && (HALF_RE.test(cw) || halfRead);
    // half a turn named only as "all the way around" / "a full turn" ("turns all the way around to face away") is a
    // stepping turn (gait.ts), not half a spin on one foot
    if (half && !SPIN_WORD_RE.test(cw)) continue;
    const revs = named ?? (half ? 0.5 : 1);
    const dir = spinDirOf(words(main)) ?? spinDirOf(cw) ?? (promptSpin ? spinDirOf(prompt) : undefined) ?? (main.root === 'turn_right' ? -1 : 1);
    const kind = spinKindOf(ctx);
    // the pivot foot: the chain's words, else the beat before it ("rises onto the left forefoot")
    const before = beats[beats.indexOf(c[0]) - 1];
    const pivot = spinPivotOf(ctx) ?? (before ? spinPivotOf(words(before)) : undefined);
    for (const b of c) {
      if (b === main) out.set(b.beatIndex, { role: 'spin', turnDeg: dir * 360 * revs, kind, ...(pivot ? { pivot } : {}) });
      else if (b.beatIndex > main.beatIndex || b.root.startsWith('turn_')) out.set(b.beatIndex, { role: 'still', turnDeg: 0, kind });
    }
  }
  return out;
}

/** Parts a spin drives (self-correct keeps them). */
export function spinParts(s: SpinBeat): BodyPart[] {
  return s.role === 'spin' ? ['head', 'spine', 'left_arm', 'right_arm', 'legs'] : [];
}

// ---------- staging ----------
/** Seconds per revolution by kind and tempo (casual spins ~0.7-1.1 s, a single pirouette ~0.7 s). */
const REV_MS: Record<SpinKind, number> = { spin: 850, pirouette: 720, twirl: 950 };
/** A generic clip's spin (SpinInput.armPeak): its peak yaw rate (deg/s). */
const SPIN_YAW_PEAK = 640;
const TEMPO_K: Record<string, number> = { snappy: 0.82, normal: 1, slow: 1.3 };
/** Prep (weight onto the pivot, plié, counter-twist), push-off (heel up, free foot lifting), landing (ms). */
const PREP_MS = 300, PUSH_MS = 170, LAND_MS = 360;
/** Head spotting: how far the head stays behind the body before it whips round (deg, neck + head yaw). */
const SPOT_LAG: Record<SpinKind, number> = { spin: 75, pirouette: 85, twirl: 40 };
/** Pivot heel rise (deg) and pivot-leg extension (share of full leg length) while turning. */
const RELEVE: Record<SpinKind, { pitch: number; ext: number }> = { spin: { pitch: 24, ext: 0.985 }, pirouette: { pitch: 34, ext: 0.993 }, twirl: { pitch: 22, ext: 0.985 } };
const LEG_MAX = (Math.abs(OFFSETS.l_knee[1]) + Math.abs(OFFSETS.l_ankle[1])) * 0.999;

// arms pulled in (chest frame directions, leftArm): elbows bent, hands in front of the lower chest
const ARMS_IN: Record<SpinKind, Partial<Record<JointName, [number, number, number]>>> = {
  spin: { ...leftArm([0.28, -0.78, 0.52], [-0.72, 0.22, 0.62]), ...mirrorJoints(leftArm([0.28, -0.78, 0.52], [-0.72, 0.22, 0.62])) },
  // first position: rounded in front of the stomach, hands nearly meeting
  pirouette: { ...leftArm([0.38, -0.62, 0.7], [-0.82, 0.02, 0.55]), ...mirrorJoints(leftArm([0.38, -0.62, 0.7], [-0.82, 0.02, 0.55])) },
  twirl: { ...leftArm([0.42, -0.62, 0.62], [-0.45, 0.45, 0.75]), ...mirrorJoints(leftArm([0.42, -0.62, 0.62], [-0.45, 0.45, 0.75])) },
};
// prep: the arms open a little (casual spins wind up with them)
const ARMS_OPEN = { ...leftArm([0.82, -0.45, 0.35], [0.55, -0.2, 0.8]), ...mirrorJoints(leftArm([0.82, -0.45, 0.35], [0.55, -0.2, 0.8])) };
const ARM_JOINTS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const LEG_JOINTS: JointName[] = ['l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'];

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const Y = new Vector3(0, 1, 0);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const toWorld = (lx: number, lz: number, yaw: number): [number, number] => { const r = yaw * DEG; return [lx * Math.cos(r) + lz * Math.sin(r), -lx * Math.sin(r) + lz * Math.cos(r)]; };
const yawOfQ = (q: Quaternion) => { const f = new Vector3(0, 0, 1).applyQuaternion(q); return Math.atan2(f.x, f.z) / DEG; };

function blend(a: JointPose, b: JointPose, u: number, only?: JointName[]): JointPose {
  const out = { ...a } as JointPose;
  for (const j of only ?? JOINTS) out[j] = clampEuler(j, slerpEuler(a[j], b[j], Math.min(1, Math.max(0, u))));
  return out;
}

/** A foot lifted off the floor (its lowest contact > 4 cm up), at the joints' own grounding. */
export function liftedFoot(j: JointPose): 'l' | 'r' | undefined {
  const f = fkFull(j, { x: 0, y: groundOffset(j, ZERO), z: 0, yaw: 0 });
  const low = (s: 'l' | 'r') => Math.min(...[FOOT_HEEL, FOOT_TOE].map((c) => new Vector3(...c).applyQuaternion(f.rot[`${s}_ankle`]).add(f.pos[`${s}_ankle`]).y));
  const l = low('l'), r = low('r');
  return l > 0.04 && l - r > 0.03 ? 'l' : r > 0.04 && r - l > 0.03 ? 'r' : undefined;
}

/** Head yaw relative to the body for spotting at body phase m (deg turned since the spot, >= 0) and lag L. */
export function spotRel(m: number, L: number): number {
  const p = ((m % 360) + 360) % 360;
  if (p <= L) return -p;
  if (p >= 360 - L) return 360 - p;
  // the whip: the head goes round 360 while the body does 360 - 2L (smoothstep: fastest mid-whip)
  const u = (p - L) / (360 - 2 * L);
  return -p + 360 * ss(u);
}

export interface SpinInput {
  startJoints: JointPose;
  startBase: { x: number; z: number; yaw: number };
  /** The beat's pose: its upper body after the spin, its legs the landing stance. */
  target: JointPose;
  turnDeg: number;
  kind: SpinKind;
  pivot?: 'l' | 'r';
  tempo?: Tempo | string;
  /** Tempo scale (personality). */
  tempoK?: number;
  /** The arms come in no faster than this peak hand speed (m/s; a generic clip, docs/gen-bench.md "Smooth clearance"):
   *  over 30% of the turn, arms out at the sides came in to the chest in 160 ms, the hands at 17 m/s. Absent: 30% of the turn. */
  armPeak?: number;
}
export interface SpinFrame { tMs: number; joints: JointPose; base: { x: number; z: number; yaw: number } }
export interface SpinPlan {
  frames: SpinFrame[];
  durationMs: number;
  endBase: { x: number; z: number; yaw: number };
  /** The turn's window (ms from the start): body yaw moving. */
  turnMs: [number, number];
  /** The free foot's swing (push-off to landing), ms from the start. */
  swings: { foot: 'l' | 'r'; t0: number; t1: number }[];
  pivot: 'l' | 'r';
  /** Ends on both feet (false: on the pivot toe, the beat's own legs stand on one foot). */
  landed: boolean;
}

export function planSpin(inp: SpinInput): SpinPlan {
  const { kind } = inp;
  const dir = Math.sign(inp.turnDeg) || 1;
  const total = Math.abs(inp.turnDeg);
  const b0 = inp.startBase;
  const y0 = groundOffset(inp.startJoints, ZERO);
  const f0 = fkFull(inp.startJoints, { x: b0.x, y: y0, z: b0.z, yaw: b0.yaw });
  const lifted0 = liftedFoot(inp.startJoints);
  const pivot: 'l' | 'r' = lifted0 ? (lifted0 === 'l' ? 'r' : 'l') : inp.pivot ?? (dir > 0 ? 'l' : 'r');
  const free: 'l' | 'r' = pivot === 'l' ? 'r' : 'l';
  const fs = free === 'l' ? 1 : -1; // character-frame x sign of the free side
  // the pivot toe: fixed on the floor for the whole turn
  const toeW = new Vector3(...FOOT_TOE).applyQuaternion(f0.rot[`${pivot}_ankle`]).add(f0.pos[`${pivot}_ankle`]);
  const P = { x: toeW.x, z: toeW.z };
  const footYaw0 = yawOfQ(f0.rot[`${pivot}_ankle`]);
  const freeAnk0 = f0.pos[`${free}_ankle`].clone();
  const freeQ0 = f0.rot[`${free}_ankle`].clone();
  const rel = RELEVE[kind];
  const landOnOne = !!liftedFoot(inp.target);
  // timing
  const tk = (TEMPO_K[inp.tempo ?? 'normal'] ?? 1) * (inp.tempoK ?? 1);
  const revs = total / 360;
  // (armPeak, a generic clip: the turn's peak yaw rate, 1.27x its mean, stays under SPIN_YAW_PEAK: a snappy 360 in
  // 520 ms peaked at 880 deg/s, past the judge's 720 for a root yaw snap)
  const S = Math.round(Math.max(520, REV_MS[kind] * tk * (revs <= 1 ? revs : 1 + (revs - 1) * 0.9), inp.armPeak ? (1270 * Math.abs(inp.turnDeg)) / SPIN_YAW_PEAK : 0));
  const prep = Math.round((lifted0 ? 0.6 : 1) * PREP_MS * Math.min(1.2, tk));
  const tS0 = prep, tS1 = prep + S;
  const land = landOnOne ? 200 : Math.round(LAND_MS * Math.min(1.2, tk));
  const dur = tS1 + land;
  // yaw progress over the turn: accelerate over the first ~18%, slow over the last ~25%
  const NT = 240;
  const cum: number[] = [0];
  for (let i = 1; i <= NT; i++) { const u = (i - 0.5) / NT; cum.push(cum[i - 1] + ss(u / 0.18) * ss((1 - u) / 0.25)); }
  const prog = (u: number) => { if (u <= 0) return 0; if (u >= 1) return 1; const x = u * NT, i = Math.floor(x); return (cum[i] + (cum[Math.min(NT, i + 1)] - cum[i]) * (x - i)) / cum[NT]; };
  const yawAt = (t: number) => b0.yaw + inp.turnDeg * prog((t - tS0) / S);
  // poses
  const upright = (j: JointPose): JointPose => {
    const o = { ...j };
    o.hips = [0, 0, 0];
    o.spine = [Math.max(-4, Math.min(6, j.spine[0])), 0, 0];
    o.chest = [Math.max(-6, Math.min(6, j.chest[0])), 0, 0];
    o.neck = [Math.max(-8, Math.min(10, j.neck[0])), 0, 0];
    o.head = [Math.max(-8, Math.min(10, j.head[0])), 0, 0];
    return o;
  };
  const armsIn = { ...inp.target, ...ARMS_IN[kind] } as JointPose;
  const restArms = ARM_JOINTS.every((jn) => Math.abs(inp.startJoints[jn][0]) + Math.abs(inp.startJoints[jn][2]) < 25);
  const prepUpper = (() => {
    let j = upright(inp.startJoints);
    if (kind !== 'pirouette' && restArms) j = blend(j, { ...j, ...ARMS_OPEN } as JointPose, 0.6, ARM_JOINTS);
    // counter-twist away from the turn (the wind-up), pelvis square
    j.spine = [j.spine[0], -dir * 7, 0];
    j.chest = [j.chest[0], -dir * 10, 0];
    return j;
  })();
  const spinUpper = upright(armsIn);
  // (the smoothstep's peak speed is 1.5x its mean; the hands' straight travel from the prep's arms to the arms in)
  const armsMs = (() => {
    if (!inp.armPeak) return S * 0.3;
    const fa = fkFull(prepUpper, ZERO), fb = fkFull(spinUpper, ZERO);
    const d = Math.max(...(['l_wrist', 'r_wrist'] as const).map((w) => fa.pos[w].distanceTo(fb.pos[w])));
    return Math.max(S * 0.3, (1500 * d) / inp.armPeak);
  })();
  /** armPeak: the arms' progress in, from the start of the prep to armsMs into the turn (at most 0.6 of it). */
  const armsAt = (t: number) => ss(t / Math.max(1, tS0 + Math.min(S * 0.6, Math.max(S * 0.25, armsMs - tS0))));
  const endUpper = inp.target;
  const SPOT = SPOT_LAG[kind];
  const spotPhase = (t: number) => (yawAt(t) - b0.yaw) * dir;
  // the free foot while turning, character frame (x left, y up from the floor, z forward) and its pitch / turn-out
  const freeLocal = kind === 'pirouette' ? { x: fs * 0.13, y: 0.4, z: 0.07, pitch: 55, out: 40 } : kind === 'twirl' ? { x: fs * 0.12, y: 0.23, z: -0.1, pitch: 30, out: 10 } : { x: fs * 0.13, y: 0.25, z: -0.1, pitch: 32, out: 8 };
  // the end stance: the target legs' foot homes about the end base (the pivot foot stays where it is)
  const endYaw = b0.yaw + inp.turnDeg;
  const tgtF = fkFull(inp.target, ZERO);
  const home = (s: 'l' | 'r') => [tgtF.pos[`${s}_ankle`].x, tgtF.pos[`${s}_ankle`].z] as [number, number];
  const pivotFootYawEnd = footYaw0 + inp.turnDeg;
  const [tx, tz] = toWorld(0, FOOT_TOE[2], pivotFootYawEnd);
  const pivotFlat = { x: P.x - tx, z: P.z - tz }; // flat-foot ankle (xz) at the end
  const [hx, hz] = toWorld(home(pivot)[0], home(pivot)[1], endYaw);
  const endBase = landOnOne ? { x: P.x, z: P.z, yaw: endYaw } : { x: pivotFlat.x - hx, z: pivotFlat.z - hz, yaw: endYaw };
  const [fx, fz] = toWorld(home(free)[0], home(free)[1], endYaw);
  const freeLand = new Vector3(endBase.x + fx, 0, endBase.z + fz);
  const freeLandYaw = endYaw + yawOfQ(tgtF.rot[`${free}_ankle`]);
  const freeLandAnk = ankleFrom({ x: freeLand.x, z: freeLand.z, yaw: freeLandYaw }, 0);
  // the prep base: 60% of the way over the pivot toe
  const prepBase = { x: lerp(b0.x, P.x, 0.6), z: lerp(b0.z, P.z, 0.6) };

  const freeTurnTarget = (base: { x: number; z: number }, yaw: number) => {
    const [ox, oz] = toWorld(freeLocal.x, freeLocal.z, yaw);
    const q = new Quaternion().setFromAxisAngle(Y, (yaw + fs * freeLocal.out) * DEG).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), freeLocal.pitch * DEG));
    // the ankle sits freeLocal.y up, the foot hanging pointed below it
    return { pos: new Vector3(base.x + ox, freeLocal.y, base.z + oz), q };
  };

  const frameAt = (t: number): SpinFrame => {
    let j: JointPose;
    let base: { x: number; z: number };
    const yaw = t <= tS0 ? b0.yaw : t >= tS1 ? endYaw : yawAt(t);
    let pivotPitch: number, pivotYaw: number;
    let freeAnk: Vector3, freeQ: Quaternion;
    let ext: number | undefined; // pivot leg extension (undefined: as low as the plié asks)
    let drop = 0;
    if (t <= tS0) {
      // prep: weight toward the pivot, plié, counter-twist, arms open
      const u = ss(t / Math.max(1, tS0));
      j = blend(inp.startJoints, prepUpper, u, [...JOINTS].filter((x) => !LEG_JOINTS.includes(x)) as JointName[]);
      // (armPeak: the arms start coming in with the prep, before the turn swings them round)
      if (inp.armPeak) j = blend(j, spinUpper, armsAt(t), ARM_JOINTS);
      base = { x: lerp(b0.x, prepBase.x, u), z: lerp(b0.z, prepBase.z, u) };
      pivotPitch = lifted0 ? rel.pitch : 0;
      pivotYaw = footYaw0;
      drop = lifted0 ? 0 : 0.035 * Math.sin((Math.PI / 2) * u);
      if (lifted0) { const ft = freeTurnTarget(base, yaw); freeAnk = freeAnk0.clone().lerp(ft.pos, u); freeQ = freeQ0.clone().slerp(ft.q, u); ext = rel.ext; }
      else { freeAnk = freeAnk0.clone(); freeQ = freeQ0.clone(); }
    } else if (t < tS1 || landOnOne) {
      // the turn: on the pivot toe, the free foot lifted, the arms in, the head spotting
      const tt = Math.min(t, tS1);
      const up = ss((tt - tS0) / PUSH_MS); // push-off: heel up, free foot lifting, weight over the toe
      const u = (tt - tS0) / S;
      const arms = ss((tt - tS0) / (S * 0.3));
      j = blend(prepUpper, spinUpper, arms, [...JOINTS].filter((x) => !LEG_JOINTS.includes(x)) as JointName[]);
      if (inp.armPeak) { const a = blend(prepUpper, spinUpper, armsAt(tt), ARM_JOINTS); for (const x of ARM_JOINTS) j[x] = a[x]; }
      // counter-twist released over the push-off; the trunk lags a touch while accelerating
      const lagTw = -dir * 4 * ss(u / 0.15) * (1 - ss((u - 0.15) / 0.3));
      j.spine = [j.spine[0], lerp(-dir * 7, 0, up) + lagTw * 0.4, 0];
      j.chest = [j.chest[0], lerp(-dir * 10, 0, up) + lagTw * 0.6, 0];
      // head spotting (neck + head yaw relative to the chest)
      const h = spotRel(spotPhase(tt), SPOT) * dir - (j.spine[1] + j.chest[1]);
      j.neck = [j.neck[0], h * 0.55, 0];
      j.head = [j.head[0], h * 0.45, 0];
      base = { x: lerp(prepBase.x, P.x, up), z: lerp(prepBase.z, P.z, up) };
      pivotPitch = lerp(lifted0 ? rel.pitch : 0, rel.pitch, up);
      pivotYaw = footYaw0 + (yaw - b0.yaw);
      const ft = freeTurnTarget(base, yaw);
      const lift = lifted0 ? 1 : ss((tt - tS0) / (PUSH_MS * 1.3));
      freeAnk = freeAnk0.clone().lerp(ft.pos, lift);
      if (!lifted0) freeAnk.y += 0.04 * Math.sin(Math.PI * lift); // clears the floor on the way up
      freeQ = freeQ0.clone().slerp(ft.q, lift);
      drop = lifted0 ? 0 : 0.035 * (1 - up);
      ext = lerp(lifted0 ? rel.ext : 0.94, rel.ext, up);
    } else {
      // landing: the free foot down beside the pivot, the heel lowers, the knees absorb, into the beat's pose
      const u = (t - tS1) / land;
      const uf = ss(u / 0.6), uh = ss(u / 0.75), ub = ss(u), uu = ss(u / 0.85);
      j = blend(spinUpper, endUpper, uu, [...JOINTS].filter((x) => !LEG_JOINTS.includes(x)) as JointName[]);
      // the head comes off the spot (rel 0 at a whole turn) to the pose's own yaw
      const h0 = spotRel(spotPhase(tS1), SPOT) * dir;
      j.neck = [j.neck[0], lerp(h0 * 0.55, endUpper.neck[1], uu), j.neck[2]];
      j.head = [j.head[0], lerp(h0 * 0.45, endUpper.head[1], uu), j.head[2]];
      base = { x: lerp(P.x, endBase.x, ub), z: lerp(P.z, endBase.z, ub) };
      pivotPitch = rel.pitch * (1 - uh);
      pivotYaw = pivotFootYawEnd;
      const ft = freeTurnTarget(P, endYaw);
      // over the landing spot first, then down (the toe touches with no horizontal speed)
      freeAnk = ft.pos.clone().lerp(freeLandAnk.pos, ss(u / 0.48));
      freeAnk.y = lerp(ft.pos.y, freeLandAnk.pos.y, uf);
      freeQ = ft.q.clone().slerp(freeLandAnk.q, uf);
      drop = 0.025 * Math.sin(Math.PI * Math.min(1, u * 1.2));
      ext = uh < 1 ? lerp(rel.ext, 0.97, uh) : undefined;
    }
    // pivot ankle from its toe contact (the toe stays at P)
    const [px, pz] = toWorld(0, FOOT_TOE[2], pivotYaw);
    const pa = ankleFrom({ x: P.x - px, z: P.z - pz, yaw: pivotYaw }, pivotPitch);
    // pelvis height: the planted legs reach their feet; on the toe the pivot leg is (nearly) straight
    const yNom = -drop;
    const fz0 = fkFull(j, { x: base.x, y: 0, z: base.z, yaw });
    const reach = (side: 'l' | 'r', ank: Vector3, k: number) => {
      const hp = fz0.pos[`${side}_hip`];
      const horiz = Math.hypot(hp.x - ank.x, hp.z - ank.z);
      return ank.y - hp.y + Math.sqrt(Math.max(0, (LEG_MAX * k) ** 2 - horiz * horiz));
    };
    let y = Math.min(yNom, reach(pivot, pa.pos, 0.995));
    if (ext !== undefined) y = reach(pivot, pa.pos, ext) - (t <= tS0 ? 0 : drop);
    if (freeAnk.y < 0.02) y = Math.min(y, reach(free, freeAnk, 0.995));
    const root = { x: base.x, y, z: base.z, yaw };
    solveLeg(j, root, pivot, pa.pos, pa.q);
    solveLeg(j, root, free, freeAnk, freeQ);
    return { tMs: Math.round(t), joints: j, base: { x: base.x, z: base.z, yaw } };
  };

  const frames: SpinFrame[] = [];
  for (let t = GAIT_KEY_MS; t < dur - GAIT_KEY_MS * 0.5; t += GAIT_KEY_MS) frames.push(frameAt(t));
  frames.push(frameAt(dur));
  return {
    frames, durationMs: dur, endBase, turnMs: [tS0, tS1],
    swings: lifted0 ? [] : [{ foot: free, t0: tS0, t1: landOnOne ? dur : tS1 + Math.round(land * 0.6) }],
    pivot, landed: !landOnOne,
  };
}
