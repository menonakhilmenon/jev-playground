// Basic acrobatics (docs/acro.md): "do a cartwheel", "do a handstand", "do a forward roll" / "somersault", "do a
// backflip" (and a front flip) and "do the splits" play a staged, whole-body solved move instead of the beats' picks.
//
// Why: the pose library has no inverted, rolling, airborne-rotating or split pose, and the compiler grounds the lowest
// foot / knee / seat contact on the floor with the pelvis upright. The router built each move from lunge / crouch /
// squat / kick / jump_tuck legs under raise_overhead / reach arm picks, so nothing ever went upside down (audit
// 2026-12-23d and out/acro/before, seeds 3801-3806: 0/30 runs past 60 deg of trunk tilt; the cartwheel lunged and
// stood, the handstand kicked a leg from a crouch, the roll squatted, the backflip was an upright jump_tuck hop, the
// splits a wide lunge with the legs at most 73 deg apart).
//
// The staging reuses the fall pass's body model (fall.ts solveBody: the pelvis position / orientation, the trunk and
// head angles, each leg planted (gait.solveLeg) or aimed (chair.aimLeg), each arm on a hand target (floorreach.solveArm)
// or a direction pose, the anatomy projection, the body's own surface spheres out of the floor). Here the pelvis may
// turn through a full rotation (the cartwheel rolls about the facing axis, the handstand / roll / flip pitch), the
// hands are planted and bear the weight, a roll rolls on its back without slipping, and a flip flies on a ballistic
// arc (its centre of mass on the parabola, the rotation sped up by the tuck). The keys play raw in a real-motion
// window; the judge (clip.acro) skips the feet's grounding / sliding checks inside the move and its balance check in
// the dynamic part (a handstand hold and the split hold are still balance-checked, the hands counting as support).
// Reference timing / geometry: CMU mocap (49_06/07, 90_02/03, 88_07 cartwheels; 87_03, 88_01 backflips; 88_02, 89_05
// handstands), aggregate statistics only. Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName, Tempo } from './types.js';
import { JOINTS } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, OFFSETS, eulerToQuat, fkFull, groundOffset, quatToEuler, type JointPose } from './skeleton.js';
import { solveBody, surfaceClearance, type ArmDir, type ArmHand, type ArmP, type Body, type FallKey, type LegAim, type LegP, type LegPlant, type Mix } from './fall.js';

/** false = the old behaviour (the beats' picks: lunge / crouch / kick / jump_tuck; env HUMANOID_ACRO=0). */
export const ACRO_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ACRO !== '0' };

export type AcroKind = 'cartwheel' | 'handstand' | 'roll' | 'backroll' | 'backflip' | 'frontflip' | 'splits';
export interface AcroBeat {
  beatIndex: number;
  /** prep: gets ready (the wind-up / squat / crouch); move: the move itself; finish: lands / holds / stands. */
  role: 'prep' | 'move' | 'finish';
  budgetMs?: number;
  tempo?: Tempo | string;
}
export interface AcroRun {
  kind: AcroKind;
  beats: AcroBeat[];
  /** Repeats (cartwheels / rolls in a row). */
  count: number;
  /** Lead side: the cartwheel's travel side / the handstand's or split's front leg (undefined: from the seed). */
  side?: 'l' | 'r';
  /** Time the hold of a handstand / the splits asks for (ms). */
  holdMs?: number;
  /** The splits come back up (a beat stands up again). */
  rise?: boolean;
  /** A side (middle) split instead of a front split. */
  straddle?: boolean;
}

// ---------- words ----------
const CARTWHEEL = /\bcart ?-?wheel\w*/;
const HANDSTAND = /\bhand ?-?stand\w*|\bstands? on (?:his |her |their |your |my )?hands\b|\bhandstand\w*/;
const BACKFLIP = /\bback ?-?flip\w*|\bback ?tuck\w*|\bback(?:ward)? somersault\w*|\bsomersault\w* backwards?\b|\bflip\w* backwards?\b|\bbackwards? flip\w*/;
const FRONTFLIP = /\bfront ?-?flip\w*|\bfront tuck\w*|\bforward flip\w*|\bflip\w* forwards?\b|\bfront somersault\w*|\b(?:somersault|flip)\w* in the air\b|\baerial somersault\w*/;
const BACKROLL = /\bbackwards? roll\w*|\broll\w* backwards?\b|\bback roll\w*/;
const ROLL = /\bforward roll\w*|\broll\w* forwards?\b|\bsomersault\w*|\bfront roll\w*|\btuck and roll\b|\broll\w* (?:on|across|along) the (?:floor|ground|mat)\b/;
const SPLITS = /\b(?:do(?:es|ing)?|drop(?:s|ping)?(?: down)?(?: in)?to|slid(?:e|es|ing)(?: down)?(?: in)?to|sink(?:s|ing)?(?: down)? into|go(?:es|ing)? (?:down )?into|lower(?:s|ing)?(?: \w+)? into|into|a|the) (?:a |the )?(?:full |front |side |middle |straddle )?splits?\b|\b(?:front|side|middle|straddle|full) splits?\b|\bthe splits\b/;
const NOT_SPLIT = /\bsplit (?:the|a|an|it|them|up|second|decision|screen|ends?|pea|bill|check|log|wood|logs|hairs?|personality)\b|\bbanana split\b/;
const STRADDLE = /\b(?:side|middle|straddle|box|center|centre) splits?\b/;

/** The acrobatic move the text names, or undefined. */
export function acroKindOf(text: string): AcroKind | undefined {
  const s = text.toLowerCase();
  if (CARTWHEEL.test(s)) return 'cartwheel';
  if (HANDSTAND.test(s)) return 'handstand';
  if (BACKFLIP.test(s)) return 'backflip';
  if (FRONTFLIP.test(s)) return 'frontflip';
  if (BACKROLL.test(s)) return 'backroll';
  if (ROLL.test(s)) return 'roll';
  if (SPLITS.test(s.replace(NOT_SPLIT, ' '))) return 'splits';
  return undefined;
}

/** The prompt asks for an acrobatic move. */
export function namesAcro(prompt: string): boolean {
  return !!acroKindOf(prompt);
}

/** Words of a beat about the move (by kind) or its phases. */
const MOVE_W: Record<AcroKind, RegExp> = {
  cartwheel: /\bcart ?-?wheel\w*|\bwheel\w*|\bover (?:the top|onto)|\bhands? down\b|\bupside down\b|\binvert\w*|\bsideways\b|\bsweep\w*|\bthrows?\b|\brotat\w*|\btips?\b|\bflings?\b/,
  handstand: /\bhand ?-?stand\w*|\bkicks? up\b|\bkick\w*|\bupside down\b|\binvert\w*|\bon (?:his |her |their |your )?hands\b/,
  roll: /\broll\w*|\bsomersault\w*|\btumbl\w*|\bover (?:the|his|her|their|your) (?:back|shoulders?|head)\b|\btuck\w*/,
  backroll: /\broll\w*|\bsomersault\w*|\bover (?:the|his|her|their|your) (?:back|shoulders?|head)\b/,
  backflip: /\bflip\w*|\bsomersault\w*|\bjumps?\b|\bspring\w*|\bleap\w*|\btuck\w*|\brotat\w*|\bbackwards?\b|\bsprings?\b|\blaunch\w*/,
  frontflip: /\bflip\w*|\bsomersault\w*|\bjumps?\b|\bspring\w*|\bleap\w*|\btuck\w*|\brotat\w*|\blaunch\w*/,
  splits: /\bsplits?\b|\bslid\w*|\blower\w*|\bsinks?\b|\bdrops?\b|\bstretch\w*/,
};
const PREP_W = /\bset(?:s|ting)? up\b|\bwind\w* up\b|\bwinds?\b|\bload\w*|\bcrouch\w*|\bprepar\w*|\bready\b|\bread(?:ies|ying)\b|\bbrac\w*|\bsquat\w*|\bgather\w*|\bcoil\w*|\bplants?\b|\bfolds?\b|\bbends?\b|\bsteps?\b|\blunge\w*|\braises?\b|\bswings?\b|\breach\w*|\bfocus\w*|\bbreath\w*|\bpauses?\b|\blooks?\b|\beyes?\b|\bstarts?\b|\bcommits?\b|\babout to\b|\blines? up\b|\bfaces?\b|\bpositions?\b|\bstance\b/;
const FINISH_W = /\blands?\b|\blanding\b|\bstands?\b|\bstanding\b|\bupright\b|\brises?\b|\brising\b|\brecover\w*|\bsettl\w*|\bsteady\w*|\bsteadies\b|\bfinish\w*|\bpose\w*|\bpops?\b|\babsorb\w*|\bcatch\w*|\bbalanc\w*|\bcomes? (?:back )?(?:up|down|out|through)\b|\bsteps? (?:down|out)\b|\bholds?\b|\bholding\b|\bwobbl\w*|\bback to\b|\breturns?\b|\bstraighten\w*|\barms? up\b|\btriumph\w*|\bsticks?\b|\bstretch\w*|\bbreath\w*|\bsmil\w*|\bbows?\b|\bpush\w* (?:back )?up\b|\bgets? (?:back )?up\b|\bunfold\w*|\bunfurl\w*|\bon (?:his |her |their |your )?feet\b|\bregain\w*|\blower\w* (?:\w+ ){0,2}(?:out|down)\b|\bout of (?:the|it)\b|\bdismount\w*|\bcomes? down\b/;
/** A beat that does something else (it ends the run). */
const OTHER_W = /\bwav(?:e|es|ing)\b|\bwalk\w*\b|\bruns? (?:off|away)\b|\bdanc\w*|\bclap\w*|\bjog\w*|\bsits? (?:down|on)\b|\bpoint\w*|\bsalut\w*|\bwhistl\w*|\bspin\w*|\btwirl\w*/;
const HOLD_W = /\bholds?\b|\bholding\b|\bbalanc\w*|\bwobbl\w*|\bsteady\w*|\bstays?\b|\bfreez\w*|\bpauses?\b|\bstretch\w*|\bbreath\w*/;
const RISE_W = /\bstands? (?:back )?up\b|\bgets? (?:back )?up\b|\brises?\b|\brising\b|\bcomes? (?:back )?up\b|\bpush\w* (?:\w+ ){0,2}up\b|\bback to (?:a )?stand\w*|\bto (?:his|her|their|your) feet\b|\bunfold\w*|\bstraighten\w* up\b|\bslides? (?:back )?(?:up|out|together)\b|\bdraws? (?:\w+ ){0,2}(?:legs?|feet) (?:back )?(?:in|together)\b/;
const NUMS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, couple: 2, 'a couple of': 2, 'a few': 3, double: 2, triple: 3 };

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; body?: Partial<Record<string, string>> }[] } }

/**
 * The acro run of a decision: the beats that get ready (prep), the move, the beats that land / hold / stand (finish).
 * Undefined when the prompt names no acrobatic move.
 */
export function acroRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): AcroRun | undefined {
  if (!ACRO_STAGING.on) return undefined;
  const prompt = (d.prompt ?? '').toLowerCase();
  const kind = acroKindOf(prompt);
  if (!kind) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.length) return undefined;
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const base = (b: BeatLike) => ({ beatIndex: b.beatIndex, budgetMs: budget(b), tempo: b.tempo });
  const W = beats.map(words);
  // the move beat: the first naming the move (by name, then by its words); else the first beat that is not a set-up
  let km = W.findIndex((w) => acroKindOf(w) === kind || (kind === 'roll' && acroKindOf(w) === 'backroll' && false));
  if (km < 0) km = W.findIndex((w) => MOVE_W[kind].test(w) && !(PREP_W.test(w) && !MOVE_W[kind].test(w.replace(PREP_W, ' '))));
  if (km < 0) km = W.findIndex((w) => !PREP_W.test(w));
  if (km < 0) km = 0;
  // a set-up beat naming the move ("winds up for a cartwheel") is the prep when the next beat does it
  if (km + 1 < beats.length && PREP_W.test(W[km]) && /\bfor (?:a |the )?|\bto (?:do|throw|start)\b|\bprepar\w*|\bset(?:s|ting)? up\b|\bwinds? up\b|\bready\b|\bload\w*/.test(W[km]) && MOVE_W[kind].test(W[km + 1]) && !FINISH_W.test(W[km + 1].replace(MOVE_W[kind], ' ').replace(/\blands?\b/, ' ') + '') ) km++;
  let k0 = km;
  while (k0 > 0 && !OTHER_W.test(W[k0 - 1]) && (PREP_W.test(W[k0 - 1]) || MOVE_W[kind].test(W[k0 - 1]) || acroKindOf(W[k0 - 1]) === kind)) k0--;
  let k1 = km;
  while (k1 + 1 < beats.length && !OTHER_W.test(W[k1 + 1]) && (FINISH_W.test(W[k1 + 1]) || MOVE_W[kind].test(W[k1 + 1]))) k1++;
  const out: AcroBeat[] = [];
  for (let i = k0; i <= k1; i++) out.push({ ...base(beats[i]), role: i < km ? 'prep' : i === km ? 'move' : 'finish' });
  const all = `${prompt} ; ${W.slice(k0, k1 + 1).join(' ; ')}`;
  // repeats: "two cartwheels", "a couple of cartwheels", "cartwheels in a row"
  let count = 1;
  if (kind === 'cartwheel' || kind === 'roll' || kind === 'backroll') {
    const m = prompt.match(/\b(two|three|couple of|few|double|triple|\d)\s+(?:\w+\s+)?(?:cart ?-?wheels|forward rolls|rolls|somersaults|backward rolls)\b/);
    if (m) count = /^\d$/.test(m[1]) ? Number(m[1]) : m[1] === 'couple of' ? 2 : m[1] === 'few' ? 3 : NUMS[m[1]] ?? 1;
    else if (/\bcart ?-?wheels\b|\brolls\b|\bsomersaults\b/.test(prompt) && !/\b(?:a|one|single) (?:\w+ )?(?:cart ?-?wheel|roll|somersault)\b/.test(prompt)) count = 2;
    if (/\bin a row\b|\bseveral\b|\brepeated\w*\b/.test(prompt) && count < 2) count = 2;
    count = Math.max(1, Math.min(3, count));
  }
  // the side: the cartwheel travels to the named side; the front leg of a split / the handstand's lead leg
  const pl = prompt.match(/\b(left|right)\b/)?.[1] ?? all.match(/\b(?:to the|toward the|towards the|lead(?:ing)? with the|on the) (left|right)\b/)?.[1] ?? all.match(/\b(left|right) (?:leg|foot|hand) (?:forward|first|leads?)\b/)?.[1];
  const side = pl === 'left' ? 'l' : pl === 'right' ? 'r' : undefined;
  // a hold the words ask for (handstand / splits): the finish beats' time
  let holdMs: number | undefined;
  if (kind === 'handstand' || kind === 'splits') {
    const fin = out.filter((b) => b.role !== 'prep');
    const ms = fin.reduce((a, b) => a + (b.budgetMs ?? 0), 0);
    holdMs = Math.max(1400, Math.min(3200, ms ? ms * 0.7 : 2000));
    if (/\bhold\w*|\bbalanc\w*/.test(all)) holdMs = Math.max(holdMs, 1800);
  }
  const rise = kind === 'splits' ? out.some((b, i) => i > 0 && RISE_W.test(words(beats.find((x) => x.beatIndex === b.beatIndex)!))) || RISE_W.test(prompt) : undefined;
  return { kind, beats: out, count, ...(side ? { side } : {}), ...(holdMs ? { holdMs } : {}), ...(rise !== undefined ? { rise } : {}), ...(kind === 'splits' && STRADDLE.test(prompt) ? { straddle: true } : {}) };
}

/** Parts the acro staging drives on a beat of its run (self-correct keeps them): all of them. */
export function acroParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- helpers ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const win = (x: number, a: number, b: number) => ss((x - a) / (b - a));
/** 1 inside [a1, b0], ramping up over [a0, a1] and down over [b0, b1]. */
const band = (x: number, a0: number, a1: number, b0: number, b1: number) => win(x, a0, a1) * (1 - win(x, b0, b1));
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const FRAME_MS = 1000 / 30;
const HIPS_Y = OFFSETS.hips[1];
const HAND_Y = 0.012;
type Dir = [number, number, number];
const arr = (v: Vector3): Dir => [v.x, v.y, v.z];

/** Monotone cubic interpolation through (x, y) keys (Fritsch-Carlson; flat beyond the ends). */
export function track(keys: readonly (readonly [number, number])[]): (x: number) => number {
  const n = keys.length;
  const xs = keys.map((k) => k[0]), ys = keys.map((k) => k[1]);
  if (n === 1) return () => ys[0];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  // the ends start / stop at rest when the keys say so (a flat first / last segment)
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
/** A free leg, aimed: `dir` (pelvis frame) from the hip, the knee bent `bend` deg (the kneecap toward `knee`). */
export function legDir(s: 'l' | 'r', pelvis: Euler, dir: Vector3, bend = 6, point = 30, kneeTo: Vector3 = V(0, 0, 1)): LegAim {
  const q = eulerToQuat(pelvis);
  const d = dir.clone().normalize();
  const kf = kneeTo.clone().addScaledVector(d, -kneeTo.dot(d));
  if (kf.lengthSq() < 1e-6) kf.set(0, 0, 1).addScaledVector(d, -d.z);
  kf.normalize();
  const hip = V(sx(s) * 0.095, -0.05, 0);
  const b = bend * DEG;
  const knee = hip.clone().addScaledVector(d, 0.42);
  const shin = d.clone().multiplyScalar(Math.cos(b)).addScaledVector(kf, -Math.sin(b));
  const ankle = knee.clone().addScaledVector(shin, 0.4);
  return { kind: 'aim', knee: arr(knee.applyQuaternion(q)), ankle: arr(ankle.applyQuaternion(q)), point };
}
/** A leg spread `a` deg out to its side from straight down the body (+ `fwd` forward), in the pelvis frame. */
export const spreadDir = (s: 'l' | 'r', a: number, fwd = 0.18) => V(sx(s) * Math.sin(a * DEG), -Math.cos(a * DEG), fwd);
/** A leg swung `a` deg forward (+) / back (-) from straight down, `out` m to its side, in the pelvis frame. */
const swingDir = (s: 'l' | 'r', a: number, out = 0.06) => V(sx(s) * out, -Math.cos(a * DEG), Math.sin(a * DEG));

/** A left-convention arm direction pose: the arm raised `b` deg from hanging (out to the side, `fwd` forward), the elbow bent `bend`. */
export function armUp(b: number, fwd = 0.1, bend = 8): ArmDir {
  const up = V(Math.sin(b * DEG), -Math.cos(b * DEG), fwd).normalize();
  // the forearm bends forward / in toward the midline
  const axis = new Vector3().crossVectors(up, V(0, 0, 1));
  if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
  const fore = up.clone().applyAxisAngle(axis.normalize(), -bend * DEG);
  return { kind: 'dir', upper: arr(up), fore: arr(fore) };
}
/** A left-convention arm pointed along a chest-frame direction (elbow nearly straight). */
export function armAlong(d: Vector3, bend = 6): ArmDir {
  const up = d.clone().normalize();
  // the elbow bends about the arm's own lateral axis (+ bend: the forearm up, as in a guard; - : down)
  const axis = new Vector3().crossVectors(up, V(0, 1, 0));
  if (axis.lengthSq() < 1e-6) axis.set(-1, 0, 0);
  const fore = up.clone().applyAxisAngle(axis.normalize(), bend * DEG);
  return { kind: 'dir', upper: arr(up), fore: arr(fore) };
}
const REST_ARM: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const palmAt = (x: number, z: number, fingers: Dir, swivel = 10): ArmHand => ({ kind: 'hand', point: [x, HAND_Y, z], fingers, palm: [0, -1, 0], swivel });

/** A spec of one frame: the body, how legs / arms blend between two specs, how it is grounded. */
export interface Spec {
  B: Body;
  mix?: Partial<{ l: [LegP, LegP, number]; r: [LegP, LegP, number] }>;
  amix?: Partial<{ l: [ArmP, ArmP, number]; r: [ArmP, ArmP, number] }>;
  /** lift: the pelvis at B.hy (lowered only to keep a planted foot reachable); touch: the lowest surface on the floor. */
  ground: 'lift' | 'touch';
  /** Keep the planted hands reachable: lower (or raise) the pelvis along the arms (m of allowed correction). */
  handReach?: boolean;
}

export interface Ctx {
  feet: { l: { x: number; z: number }; r: { x: number; z: number } };
  px: number; pz: number; hyStand: number;
  restFoot: { l: { x: number; z: number }; r: { x: number; z: number } };
  rest: JointPose;
}

const yawRot = (yaw: number, v: Dir): Vector3 => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c); };

/** Standing on the given feet (the pelvis over them, upright, arms hanging). */
export function stand(c: Ctx, feet = c.feet, yaw = 0): Body {
  const mx = (feet.l.x + feet.r.x) / 2, mz = (feet.l.z + feet.r.z) / 2;
  const ro = yawRot(yaw, [-(c.restFoot.l.x + c.restFoot.r.x) / 2, 0, -(c.restFoot.l.z + c.restFoot.r.z) / 2]);
  return {
    px: mx + ro.x, pz: mz + ro.z, hy: c.hyStand, yaw, pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0],
    legs: { l: { kind: 'plant', x: feet.l.x, z: feet.l.z, pitch: 0, yaw }, r: { kind: 'plant', x: feet.r.x, z: feet.r.z, pitch: 0, yaw } },
    arms: { l: REST_ARM, r: REST_ARM }, ground: 'lift',
  };
}
const cloneB = (b: Body): Body => JSON.parse(JSON.stringify(b)) as Body;

/** Interpolated legs / arms between two bodies (as fall.ts frames do: planted feet slide / step, hands move on the floor). */
export function blendBodies(A: Body, B: Body, w: { t: number; o?: number; h?: number; hy?: number; l?: number; r?: number; la?: number; ra?: number }, arc = 0.06): Spec {
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const Q = cloneB(B);
  Q.px = lerp(A.px, B.px, w.t); Q.pz = lerp(A.pz, B.pz, w.t); Q.yaw = lerp(A.yaw, B.yaw, w.t);
  Q.hy = lerp(A.hy, B.hy, w.hy ?? w.t);
  const wo = w.o ?? w.t;
  Q.pelvis = slerpE(A.pelvis, B.pelvis, wo); Q.spine = slerpE(A.spine, B.spine, wo); Q.chest = slerpE(A.chest, B.chest, wo);
  const wh = w.h ?? w.t;
  Q.neck = slerpE(A.neck, B.neck, wh); Q.head = slerpE(A.head, B.head, wh);
  const mix: NonNullable<Spec['mix']> = {}, amix: NonNullable<Spec['amix']> = {};
  for (const s of ['l', 'r'] as const) {
    const wl = (s === 'l' ? w.l : w.r) ?? w.t;
    const a = A.legs[s], b = B.legs[s];
    if (a.kind === 'plant' && b.kind === 'plant') {
      const moved = Math.hypot(a.x - b.x, a.z - b.z) > 0.02;
      Q.legs[s] = { kind: 'plant', x: lerp(a.x, b.x, wl), z: lerp(a.z, b.z, wl), pitch: lerp(a.pitch, b.pitch, wl), lift: lerp(a.lift ?? 0, b.lift ?? 0, wl) + (moved ? arc * Math.sin(Math.PI * wl) : 0), yaw: lerp(a.yaw ?? A.yaw, b.yaw ?? B.yaw, wl) };
    } else if (a.kind === 'aim' && b.kind === 'aim') {
      const L = (p: Dir, q: Dir): Dir => [lerp(p[0], q[0], wl), lerp(p[1], q[1], wl), lerp(p[2], q[2], wl)];
      Q.legs[s] = { kind: 'aim', knee: L(a.knee, b.knee), ankle: L(a.ankle, b.ankle), point: lerp(a.point, b.point, wl) };
    } else mix[s] = [a, b, wl];
    const wa = (s === 'l' ? w.la : w.ra) ?? w.t;
    const p = A.arms[s], q = B.arms[s];
    if (p.kind === 'hand' && q.kind === 'hand') {
      const L = (x: Dir, y: Dir): Dir => [lerp(x[0], y[0], wa), lerp(x[1], y[1], wa), lerp(x[2], y[2], wa)];
      const moved = Math.hypot(p.point[0] - q.point[0], p.point[2] - q.point[2]) > 0.03;
      const pt = L(p.point, q.point);
      if (moved) pt[1] += 0.08 * Math.sin(Math.PI * wa);
      Q.arms[s] = { kind: 'hand', point: pt, fingers: L(p.fingers, q.fingers), palm: L(p.palm, q.palm), swivel: lerp(p.swivel ?? 10, q.swivel ?? 10, wa) };
    } else if (p.kind === 'dir' && q.kind === 'dir') {
      const L = (x: Dir, y: Dir): Dir => arr(turnDir(V(...x), V(...y), wa));
      Q.arms[s] = { kind: 'dir', upper: L(p.upper, q.upper), fore: L(p.fore, q.fore), wrist: slerpE(p.wrist ?? [0, 0, 0], q.wrist ?? [0, 0, 0], wa) };
    } else amix[s] = [p, q, wa];
  }
  return { B: Q, mix, amix, ground: B.ground };
}

/** A direction turned from `a` toward `b` by the fraction `u` of the angle between them (a great circle, even rate). */
function turnDir(a: Vector3, b: Vector3, u: number): Vector3 {
  const x = a.clone().normalize(), y = b.clone().normalize();
  const ang = x.angleTo(y);
  if (ang < 1e-4) return y;
  let axis = new Vector3().crossVectors(x, y);
  if (axis.lengthSq() < 1e-8) axis = Math.abs(x.z) < 0.9 ? new Vector3().crossVectors(x, V(0, 0, 1)) : V(1, 0, 0);
  return x.applyAxisAngle(axis.normalize(), ang * u);
}
const PALM_OFF = V(0, -0.075, 0.01);

/** Solves a spec into joints and a root (the fall pass's body solve; planted hands kept reachable). */
export function solveSpec(sp: Spec, rest: JointPose): { joints: JointPose; root: { x: number; y: number; z: number; yaw: number } } {
  const B = sp.B;
  // solveBody keeps a planted foot reachable when the plant is the mix's first spec or weighs >= 0.5 as its second:
  // put an aimed (free) leg first so a foot that is leaving the floor (weight < 0.5 planted) does not pull the pelvis down
  const legMix = (m: [LegP, LegP, number] | undefined, b: LegP): [LegP, LegP, number] => !m ? [b, b, 1] : m[0].kind === 'plant' && m[1].kind !== 'plant' ? [m[1], m[0], 1 - m[2]] : m;
  const mix: Mix = {
    legs: { l: legMix(sp.mix?.l, B.legs.l), r: legMix(sp.mix?.r, B.legs.r) },
    arms: { l: sp.amix?.l ?? [B.arms.l, B.arms.l, 1], r: sp.amix?.r ?? [B.arms.r, B.arms.r, 1] },
  };
  // a hand on its way to / from the floor: its target moves in a straight path between where the free arm would put
  // the palm and the floor point (blending the joints only would swing it through the air)
  const moving = (['l', 'r'] as const).filter((s) => { const m = mix.arms[s]; return m[0].kind !== m[1].kind && (m[0].kind === 'hand' || m[1].kind === 'hand') && m[2] > 0.001 && m[2] < 0.999; });
  if (moving.length) {
    const m0: Mix = { legs: mix.legs, arms: { ...mix.arms } };
    for (const s of moving) { const m = mix.arms[s]; m0.arms[s] = m[0].kind === 'hand' ? [m[1], m[1], 1] : [m[0], m[0], 1]; }
    const f0 = fkFull(...(Object.values(solveBody(B, rest, m0, sp.ground)) as [JointPose, { x: number; y: number; z: number; yaw: number }]));
    for (const s of moving) {
      const m = mix.arms[s];
      const hi = m[0].kind === 'hand' ? 0 : 1;
      const h = m[hi] as ArmHand;
      const w = hi === 1 ? m[2] : 1 - m[2];
      const free = PALM_OFF.clone().applyQuaternion(f0.rot[`${s}_wrist`]).add(f0.pos[`${s}_wrist`]);
      const P = free.clone().lerp(V(...h.point), ss(w));
      P.y += 0.04 * Math.sin(Math.PI * w);
      // never through the floor on the way (the free arm can point into it as the body turns past)
      P.y = Math.max(P.y, h.point[1] + 0.1 * Math.sqrt(1 - w));
      const hn: ArmHand = { ...h, point: arr(P) };
      mix.arms[s] = hi === 1 ? [m[0], hn, m[2]] : [hn, m[1], m[2]];
    }
  }
  let fr = solveBody(B, rest, mix, sp.ground);
  if (sp.ground === 'touch') {
    // the anatomy projection can move a leg after the body was set on the floor: set it down again (arms aside)
    // (a hand in the way counts: the body rests on it rather than the hand going through the floor)
    const f = fkFull(fr.joints, fr.root);
    const m = Math.min(surfaceClearance(f, (p) => p === 'arm' || p === 'hand').min, surfaceClearance(f).min);
    if (Math.abs(m) > 0.002) fr = { ...fr, root: { ...fr.root, y: fr.root.y - m } };
  }
  if (!sp.handReach) return fr;
  // planted hands stay reachable: the pelvis comes down along y so each loaded hand's shoulder is within reach
  const Bc = B;
  {
    const f = fkFull(fr.joints, fr.root);
    const need: { dy: number }[] = [];
    for (const s of ['l', 'r'] as const) {
      const m = mix.arms[s];
      const h = m[1].kind === 'hand' ? m[1] : m[0].kind === 'hand' ? m[0] : undefined;
      const w = m[1].kind === 'hand' ? m[2] : m[0].kind === 'hand' ? 1 - m[2] : 0;
      if (!h || w < 0.05) continue;
      const S = f.pos[`${s}_shoulder`];
      const D = V(h.point[0] - S.x, h.point[1] + PALM_UP - S.y, h.point[2] - S.z);
      const R = ARM_REACH, hz = D.x * D.x + D.z * D.z;
      const dy = D.length() <= R || hz >= R * R ? 0 : (-D.y - Math.sqrt(R * R - hz)) * ss(w);
      need.push({ dy });
    }
    if (!need.length) return fr;
    const dy = Math.max(...need.map((n) => n.dy));
    if (dy > 1e-4) fr = solveBody({ ...Bc, hy: Bc.hy - dy }, rest, mix, sp.ground);
    return fr;
  }
}
/** Shoulder to palm centre with the elbow nearly straight (m), and the palm centre's height over its floor point. */
const ARM_REACH = 0.55, PALM_UP = 0.02;

// ---------- the moves ----------
interface Move {
  dur: number;
  at: (t: number) => Spec;
  /** Dynamic windows (the balance check is skipped; joints may move fast): [t0, t1] ms. */
  dyn: [number, number][];
  /** Phase ends (ms): the prep ends, the move ends (the rest is the finish). */
  prepEnd: number; moveEnd: number;
  /** The run ends on the floor (a held split). */
  endsDown?: boolean;
  /** The last body (standing / down), for a repeat. */
  end: Body;
}

const TEMPO_K: Record<string, number> = { snappy: 0.9, normal: 1, slow: 1.12 };
/** Phase durations (ms, normal tempo). Cartwheel rotation 1.35 s (CMU: 1.33-1.8 s with the trunk past 45 deg). */
export const ACRO_MS = {
  cwPrep: 640, cwRot: 1400, cwLand: 520, cwFinish: 950,
} as const;

/**
 * A cartwheel to the `lead` side (k = +1: to the character's left, +x), facing the front all the way (the wheel is in
 * the frontal plane): arms up, a side lunge on the lead leg, the lead hand then the other placed on the floor in line,
 * the legs over the top in a straddle, the trail foot lands, then the lead foot, the body comes up with the arms up.
 */
function cartwheel(c: Ctx, A: Body, lead: 'l' | 'r', tk: number): Move {
  const k = sx(lead), trail = other(lead);
  const z0 = (A.legs.l.kind === 'plant' ? A.legs.l.z : c.feet.l.z) * 0.5 + (A.legs.r.kind === 'plant' ? A.legs.r.z : c.feet.r.z) * 0.5;
  const fl0 = (A.legs[lead] as LegPlant).x, fr0 = (A.legs[trail] as LegPlant).x;
  // the line of contacts (CMU: hands ~0.4 m apart, a foot ~0.6-0.7 m from the near hand)
  const FL = fl0 + k * 0.3, H1 = FL + k * 0.58, H2 = H1 + k * 0.36;
  // the landing spots: where the free feet come down (found below)
  let FR = H2 + k * 0.6, FL2 = FR + k * 0.36, phR = 272, phL = 300;
  const TP = ACRO_MS.cwPrep * tk, TR = ACRO_MS.cwRot * tk, TL = ACRO_MS.cwLand * tk, TF = ACRO_MS.cwFinish * tk;
  // the rotation: phi (deg) over time (slower over the lead leg, fastest over the top)
  const phiT = track([[0, 14], [0.27, 88], [0.52, 180], [0.76, 272], [1, 348]]);
  // the pelvis path over phi (x along the travel from the lead hand, height): about 0.8-0.9 m at the sides, 1.07 m on
  // the hands (CMU, scaled to the rig: 0.93-0.96 at 45 deg, 1.09-1.15 inverted)
  const px = track([[14, -0.7], [50, -0.6], [90, -0.36], [120, -0.04], [150, 0.12], [180, 0.18], [210, 0.3], [240, 0.52], [270, 0.76], [310, 0.98], [348, 1.14]]);
  const py = track([[14, 0.8], [50, 0.84], [90, 0.86], [120, 0.98], [150, 1.08], [180, 1.17], [210, 1.08], [240, 0.96], [270, 0.84], [300, 0.86], [348, 0.9]]);
  // the legs' spread from the body line (deg, toward each leg's own side)
  const aLead = track([[14, 30], [60, 44], [95, 40], [130, 52], [180, 68], [250, 52], [290, 28], [320, 12], [348, 6]]);
  const aTrail = track([[14, 22], [50, 52], [110, 70], [180, 70], [240, 66], [270, 60], [300, 48], [346, 24]]);
  const fingers: Dir = [k * 0.25, 0, 1];
  const lungeAt = (): Body => {
    const B = cloneB(A);
    B.px = H1 + k * px(14); B.pz = z0; B.hy = py(14);
    B.pelvis = [0, 0, -k * 14]; B.spine = [0, 0, -k * 6]; B.chest = [0, 0, -k * 4];
    B.neck = [6, k * 10, -k * 6]; B.head = [6, k * 8, 0];
    B.legs[lead] = { kind: 'plant', x: FL, z: z0, pitch: 0, yaw: k * 25 };
    B.legs[trail] = { kind: 'plant', x: fr0, z: z0, pitch: 0, yaw: 0 };
    B.arms = { l: armUp(160, 0.12), r: armUp(160, 0.12) };
    B.ground = 'lift';
    return B;
  };
  const L0 = lungeAt();
  // the body at phi during the rotation
  const rotAt = (phi: number, freeLeg?: 'l' | 'r'): Spec => {
    const B = cloneB(L0);
    B.px = H1 + k * px(phi); B.hy = py(phi); B.pz = z0;
    B.pelvis = [0, 0, -k * phi];
    const sideBend = 6 * (1 - win(phi, 40, 110)) + 0 * win(phi, 250, 330);
    B.spine = [0, 0, -k * sideBend]; B.chest = [0, 0, -k * sideBend * 0.6];
    // the head neutral between the arms, the eyes toward the hands / the floor
    B.neck = [8, k * 6 * (1 - win(phi, 60, 120)), 0]; B.head = [8, 0, 0];
    const pel = B.pelvis;
    // toes pointed over the top, the feet flatten for the landing
    const legL = legDir(lead, pel, spreadDir(lead, aLead(phi)), 6, phi < 180 ? 35 : lerp(35, 4, win(phi, 285, 318)));
    const legT = legDir(trail, pel, spreadDir(trail, aTrail(phi)), 6, phi < 180 ? 35 : lerp(35, 4, win(phi, 236, 266)));
    const mix: NonNullable<Spec['mix']> = {};
    // lead foot: on the floor at FL until it pushes off (phi ~95), lands again at FL2 (phi ~300)
    const plantL1: LegPlant = { kind: 'plant', x: FL, z: z0, pitch: 0, yaw: k * 25 };
    const plantL2: LegPlant = { kind: 'plant', x: FL2, z: z0, pitch: 0, yaw: -k * 20 };
    const plantT1: LegPlant = { kind: 'plant', x: fr0, z: z0, pitch: 0, yaw: 0 };
    const plantT2: LegPlant = { kind: 'plant', x: FR, z: z0, pitch: 0, yaw: -k * 10 };
    if (phi < 180) mix[lead] = [plantL1, legL, win(phi, 66, 112)];
    else mix[lead] = [legL, plantL2, win(phi, phL - 14, phL + 4)];
    if (phi < 180) mix[trail] = [plantT1, legT, win(phi, 18, 44)];
    else mix[trail] = [legT, plantT2, win(phi, phR - 14, phR + 4)];
    if (freeLeg) mix[freeLeg] = [freeLeg === lead ? legL : legT, freeLeg === lead ? legL : legT, 1];
    B.legs = { l: legL, r: legT } as Body['legs'];
    if (lead === 'r') B.legs = { l: legT, r: legL };
    // arms: up over the head, the lead hand down at H1 (phi ~80-205), the trail hand at H2 (phi ~122-262)
    const free = armUp(162, 0.1, 6);
    const amix: NonNullable<Spec['amix']> = {
      [lead]: [free, palmAt(H1, z0 + 0.04, fingers, 20), band(phi, 8, 84, 200, 284)],
      [trail]: [free, palmAt(H2, z0 + 0.04, fingers, 20), band(phi, 96, 166, 248, 334)],
    };
    B.arms = { l: free, r: free };
    return { B, mix, amix, ground: 'lift', handReach: true };
  };
  // the landing spots: the trail foot comes down where its free swing meets the floor, then the lead foot
  const touch = (s: 'l' | 'r', from: number): { phi: number; x: number } => {
    for (let ph = from; ph <= 346; ph += 2) {
      const fr = solveSpec(rotAt(ph, s), c.rest);
      const f = fkFull(fr.joints, fr.root);
      const a = f.pos[`${s}_ankle`];
      const sole = Math.min(...[FOOT_TOE, FOOT_HEEL].map((p) => V(...p).applyQuaternion(f.rot[`${s}_ankle`]).add(a).y));
      if (sole < 0.02) return { phi: ph, x: a.x };
    }
    return { phi: 330, x: H1 + k * 1.2 };
  };
  { const t = touch(trail, 230); phR = t.phi; FR = t.x; }
  // the lead foot comes down beside it, about hip width further on (the body is nearly upright by then)
  FL2 = FR + k * 0.3; phL = Math.max(phR + 40, 334);
  // landing: on both feet (FR, FL2), the trail knee bent; then up, arms up in a V
  const landB = (): Body => {
    const B = stand(c, lead === 'l' ? { l: { x: FL2, z: z0 }, r: { x: FR, z: z0 } } : { l: { x: FR, z: z0 }, r: { x: FL2, z: z0 } });
    (B.legs[lead] as LegPlant).yaw = -k * 20; (B.legs[trail] as LegPlant).yaw = -k * 10;
    B.px = (FR + FL2) / 2; B.hy = 0.86;
    B.pelvis = [0, 0, k * 6]; B.spine = [0, 0, k * 4]; B.chest = [0, 0, 0];
    B.arms = { l: armUp(155, 0.15), r: armUp(155, 0.15) };
    B.neck = [4, 0, 0];
    return B;
  };
  const up = stand(c, lead === 'l' ? { l: { x: FL2, z: z0 }, r: { x: FR, z: z0 } } : { l: { x: FR, z: z0 }, r: { x: FL2, z: z0 } });
  (up.legs[lead] as LegPlant).yaw = -k * 20; (up.legs[trail] as LegPlant).yaw = -k * 10;
  up.arms = { l: armUp(150, 0.2, 10), r: armUp(150, 0.2, 10) };
  up.neck = [-4, 0, 0];
  // the trail foot steps in under the hips at the end
  const fin = stand(c, lead === 'l' ? { l: { x: FL2, z: z0 }, r: { x: FL2 - k * 0.2, z: z0 } } : { l: { x: FL2 - k * 0.2, z: z0 }, r: { x: FL2, z: z0 } });
  const shift = blendBodies(up, fin, { t: 0 }).B;
  { const lf = fin.legs[lead] as LegPlant; shift.px = lf.x - k * 0.025; shift.pz = lf.z + 0.03; shift.arms = { ...up.arms }; }
  const endRot = rotAt(348);
  const LB = landB();
  const at = (t: number): Spec => {
    if (t <= TP) {
      const u = t / TP;
      // arms rise first, then the lead foot steps out and the body tips over it
      return blendBodies(A, L0, { t: ss(clamp01((u - 0.15) / 0.85)), o: ss(clamp01((u - 0.3) / 0.7)), h: ss(u), hy: ss(clamp01((u - 0.25) / 0.75)), [lead]: ss(clamp01((u - 0.2) / 0.6)), [trail]: 0, la: ss(clamp01(u / 0.95)), ra: ss(clamp01(u / 0.95)) } as never, 0.07);
    }
    if (t <= TP + TR) return rotAt(phiT((t - TP) / TR));
    if (t <= TP + TR + TL) {
      const u = (t - TP - TR) / TL;
      // from the rotation's last frame to the landing (both feet down): pelvis upright, knees absorb
      const s0 = endRot;
      const sp = blendBodies(s0.B, LB, { t: ss(u), o: 1 - Math.pow(1 - u, 2), h: ss(u), la: ss(u), ra: ss(u), l: 1, r: 1 });
      // the legs: the planted feet hold (the rotation's last spec has them mixed in)
      for (const s of ['l', 'r'] as const) { const m = s0.mix?.[s]; if (m && m[2] < 0.999) sp.mix![s] = [m[0], LB.legs[s], clamp01(m[2] + (1 - m[2]) * ss(u * 1.6))]; else delete sp.mix![s]; }
      return sp;
    }
    const u = (t - TP - TR - TL) / TF;
    if (u <= 0.35) return blendBodies(LB, up, { t: ss(u / 0.35) });
    // the weight goes over the lead foot, then the trail foot steps in; the arms come down
    const a = ss((u - 0.35) / 0.65);
    const arms = blendBodies(up, fin, { t: 0, la: a, ra: a });
    let sp: Spec;
    if (u <= 0.6) sp = blendBodies(up, shift, { t: ss((u - 0.35) / 0.25) });
    else {
      const v = (u - 0.6) / 0.4;
      const w: Parameters<typeof blendBodies>[2] = { t: ss(clamp01((v - 0.45) / 0.55)), h: ss(v) };
      w[trail] = ss(clamp01(v / 0.6)); w[lead] = 0;
      sp = blendBodies(shift, fin, w, 0.05);
    }
    sp.B.arms = arms.B.arms; sp.amix = arms.amix;
    return sp;
  };
  return { dur: TP + TR + TL + TF, at, dyn: [[TP * 0.15, TP + TR + TL * 0.7]], prepEnd: TP, moveEnd: TP + TR + TL, end: fin };
}

// ---------- the other moves ----------
const footX = (c: Ctx, A: Body, s: 'l' | 'r') => { const g = A.legs[s]; return g.kind === 'plant' ? g.x : c.feet[s].x; };
const footZ = (c: Ctx, A: Body, s: 'l' | 'r') => { const g = A.legs[s]; return g.kind === 'plant' ? g.z : c.feet[s].z; };
/** A world direction in the pelvis frame. */
const inPelvis = (pel: Euler, w: Vector3) => w.clone().applyQuaternion(eulerToQuat(pel).invert()).normalize();
/** The pelvis-frame direction from a hip to a planted foot (for a leg that leaves the floor there). */
function hipToFoot(s: 'l' | 'r', B: Body, x: number, z: number): Vector3 {
  const q = eulerToQuat(B.pelvis);
  const hip = V(sx(s) * 0.095, -0.05, 0).applyQuaternion(q).add(V(B.px, B.hy, B.pz));
  return inPelvis(B.pelvis, V(x, 0.08, z).sub(hip));
}
const plantAt = (x: number, z: number, yaw = 0, pitch = 0): LegPlant => ({ kind: 'plant', x, z, pitch, yaw });
const feetOf = (lead: 'l' | 'r', a: { x: number; z: number }, b: { x: number; z: number }) => (lead === 'l' ? { l: a, r: b } : { l: b, r: a });

/**
 * A handstand: arms up, a lunge onto the `lead` leg, the hands on the floor ~0.6 m ahead of it, the back leg kicks up
 * (hip extension), the push leg follows, the legs meet over the hands; a hold (arms locked, legs together, the toes
 * pointed, a small wobble over the hands); then the way back down (the push leg steps down first) and up.
 */
function handstand(c: Ctx, A: Body, lead: 'l' | 'r', tk: number, holdMs: number): Move {
  const trail = other(lead);
  const z0 = (footZ(c, A, 'l') + footZ(c, A, 'r')) / 2;
  const xm = (footX(c, A, 'l') + footX(c, A, 'r')) / 2, xl = footX(c, A, lead), xt = footX(c, A, trail);
  const ZF = z0 + 0.5, H = ZF + 0.6, HW = 0.17;
  const TP = 700 * tk, TK = 980 * tk, TH = holdMs, TD = 1000 * tk, TU = 850 * tk;
  // the pelvis over phi (pitch, deg): z from the hands, height
  const pz = track([[18, -0.82], [60, -0.5], [100, -0.22], [140, -0.06], [180, -0.01]]);
  const py = track([[18, 0.86], [60, 0.86], [100, 0.95], [140, 1.06], [180, 1.12]]);
  const L0 = cloneB(A);
  L0.px = xm; L0.pz = H + pz(18); L0.hy = py(18);
  L0.pelvis = [18, 0, 0]; L0.spine = [8, 0, 0]; L0.chest = [4, 0, 0]; L0.neck = [-8, 0, 0]; L0.head = [-4, 0, 0];
  L0.legs[lead] = plantAt(xl, ZF); L0.legs[trail] = plantAt(xt, z0);
  L0.arms = { l: armUp(172, 0.3, 6), r: armUp(172, 0.3, 6) };
  L0.ground = 'lift';
  const free = armUp(172, 0.3, 6);
  // where each leg leaves the floor, as a pelvis-frame direction
  const relL = 108, relT = 46;
  const bodyAt = (phi: number) => { const B = cloneB(L0); B.pz = H + pz(phi); B.hy = py(phi); B.pelvis = [phi, 0, 0]; return B; };
  const dL0 = hipToFoot(lead, bodyAt(relL), xl, ZF), dT0 = hipToFoot(trail, bodyAt(relT), xt, z0);
  const together = (s: 'l' | 'r') => V(-sx(s) * 0.05, -1, 0);
  const at = (phi: number, wob = 0): Spec => {
    const B = bodyAt(phi);
    const top = win(phi, 120, 178);
    B.spine = [lerp(8, -5, win(phi, 40, 150)), 0, 0]; B.chest = [lerp(4, -3, win(phi, 40, 150)), 0, 0];
    // the eyes on the floor between the hands
    B.neck = [-lerp(8, 24, win(phi, 30, 120)), 0, 0]; B.head = [-lerp(4, 14, win(phi, 30, 120)), 0, 0];
    const pel = B.pelvis;
    // the kick leg: from where it left the floor up behind (extension 40), then to the other
    const kick = turnDir(dT0, swingDir(trail, -40), win(phi, relT, 110));
    const dT = turnDir(kick, together(trail), win(phi, 110, 178));
    const dL = turnDir(dL0, together(lead), win(phi, relL, 176));
    const sway = V(0, 0, wob);
    const legT = legDir(trail, pel, dT.clone().add(sway), lerp(14, 4, top), lerp(10, 40, win(phi, relT, 120)));
    const legL = legDir(lead, pel, dL.clone().sub(sway), lerp(10, 4, top), lerp(10, 40, win(phi, relL, 150)));
    B.legs[lead] = legL; B.legs[trail] = legT;
    const mix: NonNullable<Spec['mix']> = {
      [lead]: [plantAt(xl, ZF), legL, win(phi, relL - 14, relL + 10)],
      [trail]: [plantAt(xt, z0), legT, win(phi, relT - 14, relT + 10)],
    };
    const amix: NonNullable<Spec['amix']> = {};
    for (const s of ['l', 'r'] as const) amix[s] = [free, palmAt(xm + sx(s) * HW, H, [sx(s) * 0.15, 0, 1], 10), win(phi, 20, 94)];
    B.arms = { l: free, r: free };
    return { B, mix, amix, ground: 'lift', handReach: true };
  };
  const phiUp = track([[0, 18], [0.45, 84], [0.75, 150], [1, 180]]);
  const phiDown = track([[0, 180], [0.3, 150], [0.62, 84], [1, 18]]);
  const fin = stand(c, feetOf(lead, { x: xl, z: ZF }, { x: xt, z: ZF }));
  const mid = cloneB(L0); mid.hy = 0.94; mid.pelvis = [6, 0, 0]; mid.spine = [2, 0, 0]; mid.chest = [0, 0, 0]; mid.neck = [0, 0, 0]; mid.head = [0, 0, 0];
  mid.px = xl - sx(lead) * 0.03; mid.pz = ZF - 0.03;
  const T1 = TP + TK, T2 = T1 + TH, T3 = T2 + TD;
  const atT = (t: number): Spec => {
    if (t <= TP) {
      const u = t / TP;
      return blendBodies(A, L0, { t: ss(clamp01((u - 0.15) / 0.85)), o: ss(clamp01((u - 0.3) / 0.7)), h: ss(u), [lead]: ss(clamp01((u - 0.2) / 0.55)), [trail]: 0, la: ss(clamp01(u / 0.8)), ra: ss(clamp01(u / 0.8)) } as never, 0.07);
    }
    if (t <= T1) return at(phiUp((t - TP) / TK));
    if (t <= T2) {
      // the hold: small corrections over the hands (the pitch, the legs a little apart and back)
      const h = t - T1, e = ss(clamp01(h / 300)) * (1 - ss(clamp01((h - (TH - 300)) / 300)));
      const w = e * (3 * Math.sin((2 * Math.PI * h) / 1150) + 1.4 * Math.sin((2 * Math.PI * h) / 520 + 1));
      return at(180 + w, e * 0.05 * Math.sin((2 * Math.PI * h) / 900 + 0.5));
    }
    if (t <= T3) return at(phiDown((t - T2) / TD));
    const u = (t - T3) / TU;
    // up out of the lunge, the back foot steps in beside the front one, the arms come down
    const arms = blendBodies(L0, fin, { t: 0, la: ss(u), ra: ss(u) });
    let sp: Spec;
    if (u <= 0.4) sp = blendBodies(L0, mid, { t: ss(u / 0.4) });
    else {
      const v = (u - 0.4) / 0.6;
      const w: Parameters<typeof blendBodies>[2] = { t: ss(clamp01((v - 0.3) / 0.7)) };
      w[trail] = ss(clamp01(v / 0.7)); w[lead] = 0;
      sp = blendBodies(mid, fin, w, 0.06);
    }
    sp.B.arms = arms.B.arms; sp.amix = arms.amix;
    return sp;
  };
  return { dur: T3 + TU, at: atT, dyn: [[TP * 0.3, T1], [T2, T3]], prepEnd: TP, moveEnd: T3, end: fin };
}

/**
 * A forward roll (`dir` 1) or a backward roll (-1): a squat with the hands on the floor, the chin tucked, over the
 * rounded back (the body's lowest surface on the floor, travelling as it rolls), the feet come back under, up to stand.
 */
function roll(c: Ctx, A: Body, dir: 1 | -1, tk: number): Move {
  const z0 = (footZ(c, A, 'l') + footZ(c, A, 'r')) / 2;
  const xm = (footX(c, A, 'l') + footX(c, A, 'r')) / 2;
  const fx = { l: footX(c, A, 'l'), r: footX(c, A, 'r') };
  const TP = 750 * tk, TR = 1250 * tk, TU = 850 * tk;
  // the squat: pelvis low over the heels, the trunk forward, the hands down in front (forward roll) / beside (back)
  const S0 = cloneB(A);
  S0.px = xm; S0.pz = z0 - 0.1 * dir; S0.hy = 0.5;
  S0.pelvis = [34, 0, 0]; S0.spine = [18, 0, 0]; S0.chest = [10, 0, 0]; S0.neck = [dir > 0 ? 6 : 20, 0, 0]; S0.head = [0, 0, 0];
  S0.legs = { l: plantAt(fx.l, z0, -8), r: plantAt(fx.r, z0, 8) };
  const handZ = dir > 0 ? z0 + 0.42 : z0 - 0.12;
  const palms = { l: palmAt(xm + 0.2, handZ, [0.1, 0, 1], 10), r: palmAt(xm - 0.2, handZ, [-0.1, 0, 1], 10) };
  S0.arms = { l: palms.l, r: palms.r };
  S0.ground = 'lift';
  // rolling: phi the pelvis pitch, the pelvis moves on by the tuck's rolling radius
  const R = 0.2, PH0 = 34;
  const phiOf = track(dir > 0 ? [[0, PH0], [0.22, 100], [0.5, 200], [0.78, 300], [1, 394]] : [[0, PH0], [0.2, -20], [0.5, -150], [0.8, -270], [1, -326]]);
  const tuckLeg = (s: 'l' | 'r', pel: Euler, k: number) => legDir(s, pel, swingDir(s, lerp(70, 118, k), 0.1), lerp(110, 138, k), 20, V(0, 1, 0.3));
  const armsTuck = armAlong(V(0.1, -0.55, 1), -45);
  const armsEar = armUp(176, 0.05, 120);
  const rollAt = (phi: number, plant?: { l: LegPlant; r: LegPlant }, plantW = 0): Spec => {
    const B = cloneB(S0);
    const trav = Math.abs(phi - PH0) * DEG * R;
    B.pz = z0 - 0.1 * dir + dir * trav;
    B.pelvis = [phi, 0, 0];
    const k = dir > 0 ? band(phi, PH0, 90, 280, 370) : band(-phi, -PH0, 10, 240, 320);
    B.spine = [lerp(18, 40, k), 0, 0]; B.chest = [lerp(10, 34, k), 0, 0];
    B.neck = [lerp(S0.neck[0], 42, k), 0, 0]; B.head = [lerp(0, 14, k), 0, 0];
    const lT = tuckLeg('l', B.pelvis, k), rT = tuckLeg('r', B.pelvis, k);
    B.legs = { l: lT, r: rT };
    const mix: NonNullable<Spec['mix']> = {};
    // the feet leave the floor as the hips go over, come back under at the end
    const off = dir > 0 ? win(phi, 62, 100) : win(-phi, -20, 20);
    for (const s of ['l', 'r'] as const) {
      const g = s === 'l' ? lT : rT;
      if (plant && plantW > 0) mix[s] = [g, plant[s], plantW];
      else mix[s] = [S0.legs[s], g, off];
    }
    // the hands: on the floor until the shoulders come down, then along the shins (back roll: by the ears, then push)
    const free = dir > 0 ? armsTuck : armsEar;
    const hw = dir > 0 ? 1 - win(phi, 80, 150) : 1 - win(-phi, 0, 40);
    const amix: NonNullable<Spec['amix']> = { l: [free, palms.l, hw], r: [free, palms.r, hw] };
    if (dir > 0) { const e = win(phi, 310, 394); if (e > 0) { amix.l = [armsTuck, armUp(60, 1.2, 20), e]; amix.r = [armsTuck, armUp(60, 1.2, 20), e]; } }
    B.arms = { l: free, r: free };
    return { B, mix, amix, ground: 'touch' };
  };
  // where the feet come back under: the first phi their soles reach the floor
  let phL = dir > 0 ? 330 : -300, land = { l: plantAt(fx.l, z0), r: plantAt(fx.r, z0) };
  for (let ph = dir > 0 ? 270 : -230; dir > 0 ? ph <= 360 : ph >= -326; ph += 3 * dir) {
    const fr = solveSpec(rollAt(ph), c.rest);
    const f = fkFull(fr.joints, fr.root);
    const sole = (s: 'l' | 'r') => Math.min(...[FOOT_TOE, FOOT_HEEL].map((p) => V(...p).applyQuaternion(f.rot[`${s}_ankle`]).add(f.pos[`${s}_ankle`]).y));
    if (Math.min(sole('l'), sole('r')) < 0.03) {
      phL = ph;
      land = { l: plantAt(fx.l, f.pos.l_ankle.z, -8), r: plantAt(fx.r, f.pos.r_ankle.z, 8) };
      break;
    }
  }
  const phEnd = dir > 0 ? 394 : -326;
  const zEnd = (land.l.z + land.r.z) / 2;
  const S1hy = 0.52;
  // the end of the roll: squatting on the new feet (solved under 'touch', then stood up from there)
  const endSpec = rollAt(phEnd, land, 1);
  const S1 = cloneB(endSpec.B);
  S1.legs = { l: land.l, r: land.r }; S1.hy = S1hy; S1.ground = 'lift';
  S1.arms = { l: armUp(60, 1.2, 20), r: armUp(60, 1.2, 20) };
  S1.pz = zEnd - 0.1 * dir;
  const fin = stand(c, { l: { x: fx.l, z: zEnd }, r: { x: fx.r, z: zEnd } });
  // the roll's time up to the touch-down, and the root there (the rise starts from it)
  let uL = 1;
  for (let u = 0; u <= 1; u += 0.005) if (dir > 0 ? phiOf(u) >= phL : phiOf(u) <= phL) { uL = u; break; }
  const TRl = TR * 0.72;
  const spL = rollAt(phL, land, 1); spL.ground = 'touch';
  const yL = solveSpec(spL, c.rest).root;
  const atT = (t: number): Spec => {
    if (t <= TP) {
      const u = t / TP;
      return blendBodies(A, S0, { t: ss(u), o: ss(clamp01((u - 0.1) / 0.9)), h: ss(u), hy: ss(u), la: ss(clamp01((u - 0.2) / 0.8)), ra: ss(clamp01((u - 0.2) / 0.8)) });
    }
    if (t <= TP + TRl) {
      // rolling, up to the feet touching down
      const u = ((t - TP) / TRl) * uL, phi = phiOf(u);
      const pw = dir > 0 ? win(phi, phL - 24, phL) : win(-phi, -phL - 24, -phL);
      const sp = rollAt(phi, land, pw);
      sp.ground = 'touch';
      return sp;
    }
    if (t <= TP + TR) {
      // on the feet: the hips come up and forward over them into a squat (no longer rolling)
      // (eased out only: the body arrives on its feet still moving)
      const x = clamp01((t - TP - TRl) / (TR - TRl)), e = 1 - (1 - x) * (1 - x);
      const sp = rollAt(lerp(phL, phEnd, e), land, 1);
      sp.B.hy = lerp(yL.y + HIPS_Y, S1hy, e); sp.B.pz = lerp(yL.z, zEnd - 0.1 * dir, e); sp.B.px = lerp(yL.x, xm, e);
      sp.ground = 'lift';
      return sp;
    }
    const u = (t - TP - TR) / TU;
    return blendBodies(S1, fin, { t: ss(u), o: ss(u), h: ss(u), hy: ss(clamp01(u / 0.85)), la: ss(u), ra: ss(u), l: 0, r: 0 });
  };
  return { dur: TP + TR + TU, at: atT, dyn: [[TP * 0.6, TP + TR + TU * 0.2]], prepEnd: TP, moveEnd: TP + TR, end: fin };
}

/**
 * A backflip (`dir` -1) or a front flip (1): the arms swing back as the knees bend, swing up as the legs drive, the
 * body leaves the floor (pelvis ~2.9 m/s up, ~0.6 s in the air: CMU 87_03 / 88_01, the hips peaking ~1.45 m), tucks
 * (the knees to the chest, the hands at the shins) and turns a full rotation about the hips, opens and lands on both
 * feet with the knees bent (a backflip slightly under-rotated, the trunk ~20 deg forward), then stands.
 */
function flip(c: Ctx, A: Body, dir: 1 | -1, tk: number): Move {
  const z0 = (footZ(c, A, 'l') + footZ(c, A, 'r')) / 2;
  const xm = (footX(c, A, 'l') + footX(c, A, 'r')) / 2;
  const fx = { l: footX(c, A, 'l'), r: footX(c, A, 'r') };
  const TP = 820 * tk, G = 9.81;
  const Y0 = 1.0, V0 = 2.95, YL = 0.94;
  // flight time to the landing height
  const TF = ((V0 + Math.sqrt(V0 * V0 - 2 * G * (YL - Y0))) / G) * 1000;
  const TL = 420, TU = 800 * tk;
  const TRAV = dir < 0 ? -0.55 : 0.6;
  const ROT = dir < 0 ? -338 : 372;
  const feet0 = { l: plantAt(fx.l, z0), r: plantAt(fx.r, z0) };
  const zL = z0 + TRAV;
  const feet1 = { l: plantAt(fx.l, zL), r: plantAt(fx.r, zL) };
  // the crouch: arms back, knees bent, the trunk forward
  const C0 = cloneB(A);
  C0.px = xm; C0.pz = z0 - 0.04; C0.hy = 0.76; C0.pelvis = [30, 0, 0]; C0.spine = [12, 0, 0]; C0.chest = [6, 0, 0]; C0.neck = [-6, 0, 0]; C0.head = [0, 0, 0];
  C0.legs = { ...feet0 };
  const back = armAlong(V(0.12, -0.75, -0.65), 10);
  C0.arms = { l: back, r: back };
  // the take-off: legs extended on the toes, the arms up
  const T0 = cloneB(C0);
  T0.hy = Y0; T0.pz = z0 + 0.02 * dir; T0.pelvis = [dir < 0 ? -6 : 10, 0, 0]; T0.spine = [dir < 0 ? -6 : 6, 0, 0]; T0.chest = [dir < 0 ? -4 : 4, 0, 0]; T0.neck = [dir < 0 ? -14 : 6, 0, 0];
  T0.legs = { l: { ...feet0.l, lift: 0.05 }, r: { ...feet0.r, lift: 0.05 } };
  const up = armUp(172, 0.25, 6);
  T0.arms = { l: up, r: up };
  const tuck = armAlong(V(0.12, -0.5, 1), -50);
  const legStraight = (s: 'l' | 'r') => V(sx(s) * 0.04, -1, 0.02);
  const flightAt = (tf: number): Spec => {
    const u = tf / TF;
    const B = cloneB(T0);
    B.hy = Y0 + V0 * (tf / 1000) - 0.5 * G * (tf / 1000) ** 2;
    B.pz = z0 + 0.02 * dir + TRAV * u;
    // the rotation: slow off the floor, fast in the tuck, slows as the body opens
    const rot = track([[0, 0], [0.15, 0.08], [0.5, 0.52], [0.8, 0.9], [1, 1]])(u);
    B.pelvis = [T0.pelvis[0] + (ROT - T0.pelvis[0] + (dir < 0 ? 18 : -10)) * rot, 0, 0];
    const k = band(u, 0.02, 0.4, 0.66, 0.94);
    B.spine = [lerp(T0.spine[0], 22, k), 0, 0]; B.chest = [lerp(T0.chest[0], 16, k), 0, 0];
    B.neck = [lerp(T0.neck[0], 18, k), 0, 0];
    const land = win(u, 0.78, 1);
    for (const s of ['l', 'r'] as const) {
      const d = turnDir(legStraight(s), swingDir(s, 112, 0.1), k);
      const landD = swingDir(s, 32, 0.08);
      B.legs[s] = legDir(s, B.pelvis, turnDir(d, landD, land * (1 - k)), lerp(lerp(6, 125, k), 48, land * (1 - k)), lerp(40, 10, land), V(0, 1, 0.3));
    }
    // the arms: overhead, down to the shins in the tuck, forward for the landing (turned along great circles)
    const a = win(u, 0.04, 0.36), late = win(u, 0.66, 1);
    const fwd = armAlong(V(0.15, 0.1, 1), 12);
    const turnArm = (p: ArmDir, q: ArmDir, w: number): ArmDir => ({ kind: 'dir', upper: arr(turnDir(V(...p.upper), V(...q.upper), w)), fore: arr(turnDir(V(...p.fore), V(...q.fore), w)) });
    const arm = late > 0 ? turnArm(tuck, fwd, late) : turnArm(up, tuck, a);
    B.arms = { l: arm, r: arm };
    return { B, ground: 'lift' };
  };
  // the landing: knees bent ~65 deg, the trunk forward, the arms forward
  const L1 = cloneB(C0);
  L1.legs = { ...feet1 }; L1.pz = zL - 0.06; L1.hy = 0.74; L1.pelvis = [dir < 0 ? 26 : 30, 0, 0]; L1.spine = [10, 0, 0]; L1.chest = [6, 0, 0]; L1.neck = [-10, 0, 0];
  const fwd = armAlong(V(0.15, 0.1, 1), 12);
  L1.arms = { l: fwd, r: fwd };
  const fin = stand(c, { l: { x: fx.l, z: zL }, r: { x: fx.r, z: zL } });
  const T1 = TP + TF;
  const lastF = flightAt(TF);
  const atT = (t: number): Spec => {
    if (t <= TP) {
      const u = t / TP;
      // the crouch with the arms swinging back, then the drive up with the arms swinging through to overhead
      if (u <= 0.62) return blendBodies(A, C0, { t: ss(u / 0.62), la: ss(u / 0.62), ra: ss(u / 0.62) });
      const v = (u - 0.62) / 0.38;
      const sp = blendBodies(C0, T0, { t: ss(v), la: ss(v), ra: ss(v), l: ss(v), r: ss(v) });
      return sp;
    }
    if (t <= T1) {
      const tf = t - TP;
      const sp = flightAt(tf);
      // the toes leave the floor over the first 40 ms
      const w = 1 - win(tf, 0, 50);
      if (w > 0) sp.mix = { l: [sp.B.legs.l, T0.legs.l, w], r: [sp.B.legs.r, T0.legs.r, w] };
      return sp;
    }
    const tl = t - T1;
    if (tl <= TL) {
      // touch-down: the feet plant, the knees absorb (down to the deepest point at ~45% of the landing), the body settles
      const u = tl / TL;
      const sp = blendBodies(lastF.B, L1, { t: ss(clamp01(u / 0.45)), o: 1 - (1 - clamp01(u / 0.6)) ** 2, la: ss(u), ra: ss(u), l: 1, r: 1 });
      sp.B.hy = lerp(YL, L1.hy, Math.sin((Math.PI / 2) * clamp01(u / 0.45)));
      sp.B.pelvis = quatToEuler(eulerToQuat(lastF.B.pelvis).slerp(eulerToQuat(L1.pelvis), 1 - (1 - clamp01(u / 0.6)) ** 2));
      sp.mix = { l: [lastF.B.legs.l, feet1.l, win(u, 0, 0.12)], r: [lastF.B.legs.r, feet1.r, win(u, 0, 0.12)] };
      sp.B.arms = { l: fwd, r: fwd }; sp.amix = {};
      return sp;
    }
    const u = (tl - TL) / TU;
    return blendBodies(L1, fin, { t: ss(u), la: ss(u), ra: ss(u) });
  };
  return { dur: T1 + TL + TU, at: atT, dyn: [[TP * 0.55, T1 + TL * 0.6]], prepEnd: TP, moveEnd: T1 + TL, end: fin };
}

/**
 * The splits: the hands down at the sides, the front (`lead`) leg slides forward and the back leg back, the pelvis
 * sinks to the floor (front split: the legs ~150 deg apart, the pelvis tipped forward ~35 deg and the trunk raised back
 * up; a side split: the legs out to the sides), a hold with a breath, then (when asked) back up.
 */
function splits(c: Ctx, A: Body, lead: 'l' | 'r', tk: number, holdMs: number, rise: boolean, straddle: boolean): Move {
  const trail = other(lead);
  const z0 = (footZ(c, A, 'l') + footZ(c, A, 'r')) / 2;
  const xm = (footX(c, A, 'l') + footX(c, A, 'r')) / 2;
  const TI = 1700 * tk, TH = holdMs, TU = 1500 * tk;
  const P = straddle ? 34 : 35;
  const downAt = (s0: number, breath = 0): Spec => {
    const sp = ss(s0);
    const B = cloneB(A);
    B.px = xm; B.pz = z0; B.hy = 0.9;
    B.pelvis = [P * sp, 0, 0];
    B.spine = [lerp(0, straddle ? 8 : 4, sp) + breath * 0.6, 0, 0]; B.chest = [lerp(0, straddle ? 8 : 20, sp) + breath * 0.4, 0, 0];
    B.neck = [lerp(0, straddle ? -10 : 2, sp), 0, 0]; B.head = [0, 0, 0];
    const legs = {} as Body['legs'];
    for (const s of ['l', 'r'] as const) {
      let d: Vector3;
      if (straddle) d = spreadDir(s, 80 * sp, lerp(0.02, 0.62, sp));
      else d = s === lead ? swingDir(s, 110 * sp, 0.05) : swingDir(s, -40 * sp, 0.05);
      const front = !straddle && s === lead;
      legs[s] = legDir(s, B.pelvis, d, lerp(4, front ? 2 : 4, sp), lerp(0, front ? 10 : 50, sp), straddle ? V(0, 0.8, 0.6) : V(0, 0, 1));
    }
    B.legs = legs;
    // the hands come down to the floor beside the hips (front split) / in front (side split)
    const hz = straddle ? 0.36 : 0.38;
    const hw = straddle ? 0.22 : 0.26;
    const amix: NonNullable<Spec['amix']> = {};
    const hand = win(s0, 0.05, 0.45);
    for (const s of ['l', 'r'] as const) amix[s] = [REST_ARM, palmAt(xm + sx(s) * hw, z0 + hz + 0.25 * (1 - sp), [sx(s) * 0.3, 0, 1], 10), hand];
    B.arms = { l: REST_ARM, r: REST_ARM };
    return { B, amix, ground: 'touch' };
  };
  const T1 = TI, T2 = T1 + TH;
  const stand0 = cloneB(A);
  stand0.px = xm; stand0.pz = z0;
  const atT = (t: number): Spec => {
    if (t <= T1) {
      // the first ~150 ms: from standing on the feet ('lift') into the slide ('touch': the legs spread, the body sinks)
      return downAt(track([[0, 0], [0.5, 0.55], [1, 1]])(t / TI));
    }
    if (t <= T2 || !rise) {
      const h = t - T1;
      // the hold: a breath, and a stretch forward over the front leg (the chest down toward the knee) and back up
      const st = Math.sin(Math.PI * clamp01((h - 300) / Math.max(600, TH - 700)));
      return downAt(1, 2.2 * Math.sin((2 * Math.PI * h) / 3200) * ss(clamp01(h / 400)) + 16 * st * st);
    }
    const u = (t - T2) / TU;
    return downAt(1 - track([[0, 0], [0.5, 0.45], [1, 1]])(u));
  };
  const endB = rise ? stand(c) : downAt(1).B;
  return { dur: rise ? T2 + TU : T2, at: atT, dyn: [[0, TI * 0.8], ...(rise ? [[T2 + TU * 0.2, T2 + TU]] as [number, number][] : [])], prepEnd: TI * 0.3, moveEnd: TI, endsDown: !rise, end: endB };
}

// ---------- the routine ----------
export interface AcroRoutine {
  keys: FallKey[];
  durationMs: number;
  endsDown: boolean;
  /** The move's window (ms from the run's start) and its dynamic parts. */
  win: [number, number];
  dyn: [number, number][];
  beatMs: Map<number, [number, number]>;
}
export interface AcroInput { run: AcroRun; from: JointPose; rest: JointPose; seed?: number }

/** Plans the acro run's frames. Pure. */
export function acroRoutine(inp: AcroInput): AcroRoutine {
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const side: 'l' | 'r' = run.side ?? (seed % 2 ? 'r' : 'l');
  const g = groundOffset(inp.from, { x: 0, y: 0, z: 0, yaw: 0 });
  const f0 = fkFull(inp.from, { x: 0, y: g, z: 0, yaw: 0 });
  const restG = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const rf = fkFull(rest, { x: 0, y: restG, z: 0, yaw: 0 });
  const C: Ctx = {
    feet: { l: { x: f0.pos.l_ankle.x, z: f0.pos.l_ankle.z }, r: { x: f0.pos.r_ankle.x, z: f0.pos.r_ankle.z } },
    px: f0.pos.hips.x, pz: f0.pos.hips.z, hyStand: restG + HIPS_Y,
    restFoot: { l: { x: rf.pos.l_ankle.x - rf.pos.hips.x, z: rf.pos.l_ankle.z - rf.pos.hips.z }, r: { x: rf.pos.r_ankle.x - rf.pos.hips.x, z: rf.pos.r_ankle.z - rf.pos.hips.z } },
    rest,
  };
  const tk = TEMPO_K[String(run.beats.find((b) => b.role === 'move')?.tempo ?? 'normal')] ?? 1;
  const moves: Move[] = [];
  let cur = stand(C);
  for (let i = 0; i < run.count; i++) {
    const hold = run.holdMs ?? 2000;
    const m = run.kind === 'cartwheel' ? cartwheel(C, cur, side, tk)
      : run.kind === 'handstand' ? handstand(C, cur, side, tk, hold)
      : run.kind === 'roll' ? roll(C, cur, 1, tk)
      : run.kind === 'backroll' ? roll(C, cur, -1, tk)
      : run.kind === 'backflip' ? flip(C, cur, -1, tk)
      : run.kind === 'frontflip' ? flip(C, cur, 1, tk)
      : splits(C, cur, side, tk, hold, !!run.rise, !!run.straddle);
    moves.push(m);
    cur = m.end;
  }
  // frames
  const keys: FallKey[] = [];
  const dyn: [number, number][] = [];
  let t0 = 0;
  const total = moves.reduce((a, m) => a + m.dur, 0);
  // the beats' windows: the prep beats share the first move's prep, the move beat the moves, the finish beats the end
  const beatMs = new Map<number, [number, number]>();
  const prepB = run.beats.filter((b) => b.role === 'prep'), moveB = run.beats.find((b) => b.role === 'move')!, finB = run.beats.filter((b) => b.role === 'finish');
  const prepEnd = moves[0].prepEnd, moveEnd = total - (moves[moves.length - 1].dur - moves[moves.length - 1].moveEnd);
  const split = (bs: AcroBeat[], a: number, b: number) => bs.forEach((x, i) => beatMs.set(x.beatIndex, [a + ((b - a) * i) / bs.length, a + ((b - a) * (i + 1)) / bs.length]));
  if (prepB.length) split(prepB, 0, prepEnd);
  beatMs.set(moveB.beatIndex, [prepB.length ? prepEnd : 0, finB.length ? moveEnd : total]);
  if (finB.length) split(finB, moveEnd, total);
  const beatAt = (t: number) => { for (const [bi, [a, b]] of beatMs) if (t >= a - 1e-6 && t <= b + 1e-6) return bi; return moveB.beatIndex; };
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  for (const m of moves) {
    const n = Math.max(1, Math.round(m.dur / FRAME_MS));
    for (const w of m.dyn) dyn.push([t0 + w[0], t0 + w[1]]);
    for (let i = 1; i <= n; i++) {
      const tt = (m.dur * i) / n;
      const fr = solveSpec(m.at(tt), rest);
      let j = fr.joints;
      // the first frames blend the upper body out of the run's start pose
      if (m === moves[0] && tt < 300) {
        const bw = ss(tt / 300);
        const j2 = { ...j } as JointPose;
        for (const nm of ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) j2[nm] = slerpE(inp.from[nm], j[nm], bw);
        j = j2;
      }
      const T = t0 + tt;
      keys.push({ tMs: Math.round(T), joints: j, root: { ...fr.root }, beatIndex: beatAt(T), kind: i === n ? 'pose' : 'hold' });
    }
    t0 += m.dur;
  }
  const endsDown = !!moves[moves.length - 1].endsDown;
  if (!endsDown && keys.length) {
    const last = keys[keys.length - 1];
    last.joints = { ...rest };
    last.root = { ...last.root, y: groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 }) };
  }
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  const w0 = Math.min(prepEnd * 0.5, moves[0].dyn[0]?.[0] ?? Infinity);
  return { keys, durationMs: Math.round(t0), endsDown, win: [Math.round(w0), Math.round(moveEnd)], dyn, beatMs };
}

/** World surface clearance of a solved frame (for tests / metrics). */
export function frameClearance(joints: JointPose, root: { x: number; y: number; z: number; yaw: number }): number {
  return surfaceClearance(fkFull(joints, root)).min;
}
