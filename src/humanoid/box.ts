// Boxing (docs/box.md): "box like a boxer", "throw a punch", "jab jab cross", "shadowbox", "punch the air angrily",
// "an uppercut".
//
// Why: the pose library has no guard and no punch. The router staged boxing with cross_chest (the forearms folded
// across the chest) or cover_face as the "guard", point_forward / reach_forward / fist_pump as the punches and
// swing_back as a wind-up, on stand_wide / crouch / squat legs; self-correct added custom "thrust the arm" poses and
// real-motion arm takes. So there was no guard (the fists 30-60 cm below the chin between punches), no staggered stance
// or bounce, and the punches were straight-arm swings at the beat's move time (300-600 ms out, 0.0-0.6 of them fast).
//
// The run of the decision's boxing beats on the spot is staged here, solved per frame and played raw (a real-motion
// window, like clap.ts):
//   - an orthodox stance (southpaw when asked): the left foot forward, the feet shoulder-width and staggered (~40 cm),
//     the rear heel up, the knees soft; the trunk bladed ~30 deg; the chin tucked, the eyes on the target; both fists
//     up by the cheeks, the elbows in; a light bounce on the balls of the feet (~2 Hz);
//   - punches that snap out and back (minimum-jerk, a jab 130 ms out / 140 back, a cross 150 / 170): straights in a
//     line to the target's chin, the fist turning palm-down at the extension, the shoulder up to the chin; the cross
//     turns the hips and trunk ~45 deg and pivots the rear foot on its ball; hooks swing the bent arm (elbow ~90 deg)
//     across at chin height with the trunk; uppercuts dip and drive up; the other fist stays at the guard; each punch
//     comes back to the guard; slips and ducks between combos;
//   - the program: the prompt's punches exactly ("jab jab cross", "an uppercut", "throw a punch": one cross), else
//     combos (jab, jab-cross, jab-jab-cross, jab-cross-hook, uppercut-hook, ...) filling the beats' time; angry: a
//     flurry of hard straights.
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, clampEuler, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { solveArm, type HandTarget } from './floorreach.js';
import { solveLeg } from './gait.js';
import { slerpEuler, mirrorJoints } from './motionlib/adapt.js';
import { JOINTS } from './types.js';

/** false = the old behaviour (the beat's picks; env HUMANOID_BOX=0). */
export const BOX_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_BOX !== '0' };

export type PunchKind = 'straight' | 'hook' | 'upper';
export type BoxMoveKind = PunchKind | 'slip' | 'duck';
export interface Punch { kind: PunchKind; hand: 'lead' | 'rear' }
export type BoxStyle = 'box' | 'angry';
export interface BoxSpec { style: BoxStyle; southpaw: boolean; /** Exactly these punches (the prompt names them). */ punches?: Punch[] }

// ---------- words ----------
const BOX_PROMPT = /\bshadow[- ]?box\w*|\bbox(?:es|ing|er|ers)?\b|\bspar(?:s|ring)?\b|\bpunch\w*|\bjabs?\b|\buppercuts?\b|\bone[- ]two\b|\b(?:left|right|lead|rear) (?:hooks?|cross(?:es)?)\b/;
/** A box that is a thing (carry a box, a box of), kickboxing (the kick engine), a punch that is not a blow. */
const NOT_BOX = /\b(?:a|an|the|this|that|his|her|their|my|your|its|heavy|big|small|large|little|cardboard|shoe|lunch|gift|toy|tool|music|wooden|empty|open|sand|juke|post|ballot|jury|tick|check|text|tissue)\s+box(?:es)?\b|\bbox(?:es)? (?:of|up)\b|\bout of the box|\bkick-?box\w*|\bpunch(?:line| line|card| card|bowl| bowl| in\b| a hole| holes)|\bfruit punch|\bpunch(?:es|ed)? (?:the |a )?(?:clock|ticket|numbers?|code|keys?)\b|\bpunch drunk\b/;
/** "punch the air" in triumph is a fist pump (the pose path), not boxing. */
const CELEB_W = /\bcelebrat\w*|\bjoy\w*|\btriumph\w*|\bvictor\w*|\bexcit\w*|\bhapp\w*|\byes\b|\bwins?\b|\bwon\b|\bgoal\b|\bcheer\w*|\bdelight\w*|\belat\w*|\bthrill\w*|\bproud\w*/;
const ANGRY_W = /\bangr\w*|\bfurious\w*|\bfury\b|\brage\w*|\braging\b|\bmad\b|\bfrustrat\w*|\bfuming\b|\birate\b|\blivid\b|\bvent\w*|\bwild\w*|\bfrantic\w*|\bviolent\w*|\baggressive\w*/;
const KICK_W = /\bkick\w*/;
const NUM: Record<string, number> = { a: 1, an: 1, one: 1, single: 1, two: 2, double: 2, three: 3, triple: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };

/**
 * The punches the words name, in order ("jab jab cross", "a left hook", "an uppercut", "throw a punch": one cross,
 * "three punches": jab, cross, jab), or undefined (punches unnamed or uncounted: "punches", "punch the air").
 */
export function punchesOf(text: string): Punch[] | undefined {
  const s = (text ?? '').toLowerCase().replace(/[-–]/g, ' ');
  const ctx = /\bjabs?\b|\bpunch\w*|\buppercut\w*|\bbox\w*|\bhooks?\b|\bone two\b/.test(s);
  const re = /\b(?:(a|an|one|single|two|double|three|triple|four|five|six|seven|eight|\d+)\s+)?(?:(?:quick|hard|fast|sharp|big|short|stiff|powerful|strong|straight|snappy|clean|crisp|heavy|solid|good)\s+)*(?:(left|right|lead|rear|front|back)\s+)?(?:(?:straight|short|quick|hard|big|stiff)\s+)?(one two|jabs?|cross(?:es)?|hooks?|uppercuts?|straights?|punch(?:es)?)\b/g;
  const out: Punch[] = [];
  let lastStraight: 'lead' | 'rear' = 'lead';
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const [, numW, sideW, wordRaw] = m;
    const w = /^cros/.test(wordRaw) ? 'cross' : /^jab/.test(wordRaw) ? 'jab' : /^hook/.test(wordRaw) ? 'hook' : /^uppercut/.test(wordRaw) ? 'upper' : /^straight/.test(wordRaw) ? 'straight' : wordRaw === 'one two' ? 'onetwo' : 'punch';
    const n = numW ? (/^\d+$/.test(numW) ? Number(numW) : NUM[numW]) : 1;
    const side = sideW === 'left' || sideW === 'lead' || sideW === 'front' ? 'lead' : sideW === 'right' || sideW === 'rear' || sideW === 'back' ? 'rear' : undefined;
    if ((w === 'cross' || w === 'hook') && !ctx && !side) continue; // "cross your arms", "hook a fish"
    if (w === 'punch') {
      // a counted noun ("a punch", "two punches", "throw a punch"); the verb ("punch the air") counts nothing
      if (!numW && !side && !/\bthrow\w*\s+(?:\w+\s+)?$/.test(s.slice(0, m.index))) continue;
      if (!numW && /punches$/.test(wordRaw)) continue;
    }
    if (w === 'jab' && /jabs$/.test(wordRaw) && !numW) { out.push({ kind: 'straight', hand: 'lead' }, { kind: 'straight', hand: 'lead' }); lastStraight = 'lead'; continue; }
    const cnt = Math.max(1, Math.min(8, n || 1));
    for (let i = 0; i < cnt; i++) {
      if (w === 'onetwo') { out.push({ kind: 'straight', hand: 'lead' }, { kind: 'straight', hand: 'rear' }); lastStraight = 'rear'; continue; }
      if (w === 'jab') { out.push({ kind: 'straight', hand: 'lead' }); lastStraight = 'lead'; continue; }
      if (w === 'cross') { out.push({ kind: 'straight', hand: 'rear' }); lastStraight = 'rear'; continue; }
      if (w === 'hook') { out.push({ kind: 'hook', hand: side ?? 'lead' }); continue; }
      if (w === 'upper') { out.push({ kind: 'upper', hand: side ?? 'rear' }); continue; }
      // a straight / a punch: the side's straight; unsided, one punch is the rear hand's power straight, more alternate
      const hand: 'lead' | 'rear' = side ?? (cnt === 1 && !out.length ? 'rear' : out.length || i ? (lastStraight === 'lead' ? 'rear' : 'lead') : 'lead');
      out.push({ kind: 'straight', hand });
      lastStraight = hand;
    }
  }
  return out.length ? out.slice(0, 12) : undefined;
}

/** The boxing a prompt names, or undefined. */
export function boxOf(text: string): BoxSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!BOX_PROMPT.test(s) || NOT_BOX.test(s) || KICK_W.test(s)) return undefined;
  if (/\bpunch\w* (?:the |at the )?air\b/.test(s) && CELEB_W.test(s)) return undefined;
  const style: BoxStyle = ANGRY_W.test(s) ? 'angry' : 'box';
  const punches = punchesOf(s);
  return { style, southpaw: /\bsouth ?paw\b/.test(s), ...(punches ? { punches } : {}) };
}

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string }[] } }
export interface BoxBeat { beatIndex: number; role: 'box' | 'drop'; budgetMs?: number }
export interface BoxRun { spec: BoxSpec; beats: BoxBeat[] }

const PUNCH_W = /\bpunch\w*|\bjab\w*|\bcross\w*|\bhooks?\b|\buppercut\w*|\bstraights?\b|\bone[- ]two\b|\bcombo\w*|\bcombination\w*|\bflurry\b|\bstrik\w*|\bswing\w*|\bthrows?\b|\bthrowing\b|\bfires?\b|\bdrives?\b|\blaunch\w*/;
const BOX_W = new RegExp(`${PUNCH_W.source}|\\bbox\\w*|\\bguard\\b|\\bstance\\b|\\bfists?\\b|\\bbounc\\w*|\\bbob\\w*|\\bweav\\w*|\\bslip\\w*|\\bduck\\w*|\\bshuffl\\w*|\\bsquares? up\\b|\\bfootwork\\b|\\bfeint\\w*|\\bparr\\w*|\\bblock\\w*|\\bwinds? up\\b|\\bwinding up\\b|\\bdraws? back\\b|\\bcock\\w*|\\bsets?\\b|\\bsettl\\w*|\\bready\\b|\\bair\\b|\\bshadow\\w*|\\bspar\\w*|\\bfight\\w*|\\bresets?\\b|\\bvent\\w*|\\btense\\w*|\\bglar\\w*|\\bhands? up\\b`);
const OTHER_W = /\bkick\w*|\bjump\w*|\bhop(?:s|ping|ped)?\b|\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bdanc\w*|\bspin\w*|\bsits?\b|\bsitting\b|\bkneel\w*|\bbow(?:s|ing)?\b|\bwav(?:e|es|ing)\b|\bclap\w*|\bstomp\w*|\bmarch\w*|\blies? down\b|\bfalls?\b|\bturns? around\b|\bpick\w* up\b/;
const DROP_W = /\b(?:lowers?|lowering|drops?|dropping|lets?|letting|relax\w*|returns?|rests?|shakes? out|unclench\w*)\b[^.;]{0,30}\b(?:arms?|hands?|fists?|sides?|rest|down|guard|out)\b|\bback (?:to|at) (?:the |his |her |their |your )?sides?\b|\barms? (?:fall|drop)\w*|\brelax\w*|\bexhal\w*/;
const NOT_STANDING = /^(?:squat|kneel_left|kneel_right|sit|jump_tuck|kick_right|march)$/;
const wordsOf = (d: { plan: PlanLike }, b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();

/**
 * The boxing run of a decision: from the first beat on its feet whose words box (a stance, a guard, a punch, a wind-up)
 * through the following beats, and a beat that lowers the fists / relaxes after them; a beat that does something else
 * (kicks, walks, jumps, dances, sits, ...) ends it.
 */
export function boxRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): BoxRun | undefined {
  if (!BOX_STAGING.on || !d.plan) return undefined;
  const spec = boxOf(d.prompt);
  if (!spec) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const onFeet = (b: BeatLike) => (b.root ?? 'stay') !== 'hop' && !/^turn_/.test(b.root ?? '') && !NOT_STANDING.test(b.poses?.legs ?? 'stand');
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const out: BoxBeat[] = [];
  for (const b of beats) {
    const w = wordsOf(d, b);
    if (!out.length) {
      if (onFeet(b) && BOX_W.test(w) && !OTHER_W.test(w)) out.push({ beatIndex: b.beatIndex, role: 'box', budgetMs: budget(b) });
      continue;
    }
    if (!onFeet(b) || OTHER_W.test(w)) break;
    if (DROP_W.test(w) && !PUNCH_W.test(w)) { out.push({ beatIndex: b.beatIndex, role: 'drop', budgetMs: budget(b) }); break; }
    out.push({ beatIndex: b.beatIndex, role: 'box', budgetMs: budget(b) });
  }
  if (!out.some((b) => b.role === 'box')) return undefined;
  return { spec, beats: out };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function boxParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Per move (ms): pre = the load (a hook's cock, an uppercut's dip), ext = out to the extension, hold, ret = back to the
 * guard. Trunk (deg, orthodox; + yaw = toward the left: the rear side forward): hips / chest yaw at the extension,
 * chest roll (+ = the left shoulder up), pitch forward; lift = the punching shoulder up to the chin (m); pivot = the
 * foot's turn on its ball (deg) and its heel up (deg); dip = the knees' drop (m) at the load.
 */
export const MOVE = {
  straight_lead: { pre: 0, ext: 130, hold: 30, ret: 140, hips: -7, chest: -8, roll: 5, pitch: 3, lift: 0.03, pivot: 0, heel: 0, dip: 0, loadHips: 0 },
  straight_rear: { pre: 25, ext: 150, hold: 40, ret: 170, hips: 30, chest: 14, roll: -6, pitch: 4, lift: 0.03, pivot: 28, heel: 22, dip: 0, loadHips: 0 },
  hook_lead: { pre: 80, ext: 160, hold: 40, ret: 190, hips: -17, chest: -16, roll: 4, pitch: 2, lift: 0.015, pivot: -26, heel: 14, dip: 0.01, loadHips: 7 },
  hook_rear: { pre: 80, ext: 170, hold: 40, ret: 200, hips: 30, chest: 14, roll: -4, pitch: 2, lift: 0.015, pivot: 26, heel: 20, dip: 0.01, loadHips: -6 },
  upper_lead: { pre: 150, ext: 150, hold: 50, ret: 200, hips: -12, chest: -10, roll: 5, pitch: -3, lift: 0.01, pivot: -12, heel: 8, dip: 0.09, loadHips: 4 },
  upper_rear: { pre: 150, ext: 150, hold: 50, ret: 200, hips: 26, chest: 10, roll: -5, pitch: -3, lift: 0.01, pivot: 22, heel: 18, dip: 0.09, loadHips: -4 },
  slip: { pre: 0, ext: 210, hold: 80, ret: 230, hips: 8, chest: 4, roll: -9, pitch: 6, lift: 0, pivot: 0, heel: 0, dip: 0.045, loadHips: 0 },
  duck: { pre: 0, ext: 230, hold: 60, ret: 260, hips: 0, chest: 0, roll: 0, pitch: 14, lift: 0, pivot: 0, heel: 0, dip: 0.12, loadHips: 0 },
} as const;
type MoveKey = keyof typeof MOVE;
/**
 * The stance (orthodox, m / deg, the zero root): the lead / rear ankle (x = left, z = forward of the pelvis), the feet
 * turned (deg, + = toes to the left), the heels up (deg); the trunk bladed (hips / spine / chest yaw), pitched forward;
 * the neck / head tuck (deg); the knee bend (deg) and the bounce (Hz, the pelvis rise m, the heels' extra lift deg).
 */
export const STANCE = { lead: [0.12, 0.19], rear: [-0.13, -0.2], leadYaw: -14, rearYaw: -44, leadHeel: 4, rearHeel: 16, hips: -22, spine: -4, chest: -6, pitch: 4, chestPitch: 4, neck: 12, head: -5, knee: 22, bounceHz: 2.0, bounceY: 0.025, bounceHeel: 6, stepMs: 560, stepLift: 0.045 };
/** Fists at the guard (chest frame, m from the chest joint; the chin is ~+0.25, the shoulders +0.18 / +-0.185). */
const GUARD = { lead: [0.11, 0.25, 0.3], rear: [-0.1, 0.27, 0.21] } as const;
/** Angry: a squarer, hunched stance, a lower guard, the punches harder and a little up ("at the air"), no bounce. */
const ANGRY = { hips: -12, pitch: 8, neck: 18, head: -4, guardDrop: 0.04, up: 0.12, speed: 0.92, turn: 1.25, hunch: 0.03 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Minimum-jerk 0 -> 1 (a punch's bell-shaped speed: peak 1.875x the mean). */
const mj = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 - 15 * x + 6 * x * x));
interface Frame { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
function chestFrame(g: FkResult): Frame {
  return { o: g.pos.chest.clone(), r: V(1, 0, 0).applyQuaternion(g.rot.chest), u: V(0, 1, 0).applyQuaternion(g.rot.chest), f: V(0, 0, 1).applyQuaternion(g.rot.chest) };
}
const at = (F: Frame, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Frame, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
const toF = (F: Frame, p: Vector3) => { const d = p.clone().sub(F.o); return V(d.dot(F.r), d.dot(F.u), d.dot(F.f)); };
const ortho = (fingers: Vector3, palm: Vector3) => { const f = fingers.clone().normalize(); const p = palm.clone().addScaledVector(f, -palm.dot(f)).normalize(); return { fingers: f, palm: p }; };
/** The fist's centre (the palm point, face.ts PALM). */
export function fistOf(g: FkResult, s: 'l' | 'r'): Vector3 { return V(0, -0.06, 0.005).applyQuaternion(g.rot[`${s}_wrist`]).add(g.pos[`${s}_wrist`]); }

/** The fist reaches this far from its shoulder at a straight's extension (m; the arm + fist centre is 0.605). */
const STRAIGHT_REACH = 0.575;
/** A hook's fist from its shoulder at the strike (m): the elbow ~90 deg. */
const HOOK_R = 0.44;

// ---------- the program ----------
export interface BoxMove { kind: BoxMoveKind; hand: 'lead' | 'rear'; t0: number; key: MoveKey; pre: number; ext: number; hold: number; ret: number }
const keyOf = (kind: BoxMoveKind, hand: 'lead' | 'rear'): MoveKey => (kind === 'slip' || kind === 'duck' ? kind : (`${kind}_${hand}` as MoveKey));
const J: Punch = { kind: 'straight', hand: 'lead' }, C: Punch = { kind: 'straight', hand: 'rear' };
const LH: Punch = { kind: 'hook', hand: 'lead' }, RH: Punch = { kind: 'hook', hand: 'rear' };
const LU: Punch = { kind: 'upper', hand: 'lead' }, RU: Punch = { kind: 'upper', hand: 'rear' };
/** Combos for a program (orthodox). */
const COMBOS: Punch[][] = [[J, C], [J, J, C], [J, C, LH], [J, C, LH, C], [RU, LH], [J, RU, LH], [LH, C], [J, J], [J, C, RH], [LU, C]];
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

/** One combo laid out from t (ms): the next punch starts as the last one is half way back (the same hand: all the way). */
function layCombo(c: Punch[], t: number, speed: number, out: BoxMove[]): number {
  let tt = t;
  let end = t;
  c.forEach((p, i) => {
    const key = keyOf(p.kind, p.hand);
    const m = MOVE[key];
    const mv: BoxMove = { kind: p.kind, hand: p.hand, t0: Math.round(tt), key, pre: m.pre * speed, ext: m.ext * speed, hold: m.hold * speed, ret: m.ret * speed };
    out.push(mv);
    const done = tt + mv.pre + mv.ext + mv.hold + mv.ret;
    end = Math.max(end, done);
    const nx = c[i + 1];
    if (nx) {
      const nm = MOVE[keyOf(nx.kind, nx.hand)];
      // the next punch's extension starts as this one is half way back (its load, if any, before that)
      const startNext = nx.hand === p.hand ? done + 30 : tt + mv.pre + mv.ext + mv.hold + 0.5 * mv.ret - nm.pre * speed;
      tt = Math.max(tt + mv.pre + mv.ext, startNext);
    }
  });
  return end;
}

export interface BoxProgram { moves: BoxMove[]; total: number; guardUp: number; lowerAt?: number }
/** The guard is up (ms) and the stance stepped into by then; the lowering at the end (ms). */
const RAISE_MS = 420, LOWER_MS = 650, SETTLE_MS = 380;

/**
 * The moves of a run: the prompt's punches (one combo, guard before and after), else combos filling the beats' time
 * (box: mixed, a slip / duck between some; angry: flurries of straights).
 */
export function boxProgram(run: BoxRun, seed: number, opts: { endDown: boolean }): BoxProgram {
  const spec = run.spec;
  const angry = spec.style === 'angry';
  const speed = angry ? ANGRY.speed : 1;
  const R = rng(seed * 7919 + 17);
  const budget = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
  const guardUp = Math.max(STANCE.stepMs, RAISE_MS) + SETTLE_MS;
  const moves: BoxMove[] = [];
  let t = guardUp;
  if (spec.punches) {
    t = layCombo(spec.punches, t, speed, moves);
    const tail = Math.max(650, Math.min(1500, budget - t - (opts.endDown ? LOWER_MS : 0)));
    t += tail;
  } else {
    // a boxing showcase gets the time for a few combos (the beats' budgets are acting time: ~1 s a beat)
    const span: [number, number] = angry ? [3600, 5200] : [5800, 7200];
    const end = Math.max(span[0], Math.min(span[1], budget * 1.5)) - (opts.endDown ? LOWER_MS : 0) - 420;
    const used = new Set<number>();
    let k = 0;
    while (true) {
      let c: Punch[];
      if (angry) {
        const n = 4 + Math.floor(R() * 3);
        c = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? C : J));
        if (k > 0 && R() < 0.6) c.push(R() < 0.5 ? LH : RH, C);
      } else if (k === 0) c = R() < 0.5 ? [J] : [J, J];
      else if (k === 1) c = R() < 0.5 ? [J, C] : [J, J, C];
      else {
        // a hook and an uppercut combo in the mix when there is time for them
        const pool = COMBOS.map((_, i) => i).filter((i) => !used.has(i));
        const wantHook = !moves.some((m) => m.kind === 'hook'), wantUpper = !moves.some((m) => m.kind === 'upper');
        const pref = pool.filter((i) => (wantHook ? COMBOS[i].some((p) => p.kind === 'hook') && !COMBOS[i].some((p) => p.kind === 'upper') : wantUpper && COMBOS[i].some((p) => p.kind === 'upper')));
        const from = pref.length ? pref : pool.length ? pool : COMBOS.map((_, i) => i);
        const i = from[Math.floor(R() * from.length)];
        used.add(i);
        c = COMBOS[i];
      }
      let trial: BoxMove[] = [];
      let e = layCombo(c, t, speed, trial);
      // the time is nearly up: a shorter combo, or stop
      for (const alt of angry ? [[C, J, C], [C]] : [[J, C], [J]]) {
        if (k === 0 || e <= end) break;
        trial = [];
        e = layCombo(alt, t, speed, trial);
      }
      if (k > 0 && e > end) break;
      moves.push(...trial);
      t = e;
      k++;
      // between combos: the guard and the bounce; sometimes a slip or a duck (box)
      const gap = angry ? 320 + R() * 220 : 330 + R() * 250;
      if (!angry && k >= 3 && R() < 0.5 && t + gap + 1500 < end) {
        const mk = R() < 0.6 ? 'slip' : 'duck';
        const m = MOVE[mk];
        moves.push({ kind: mk, hand: 'lead', t0: Math.round(t + 160), key: mk, pre: 0, ext: m.ext, hold: m.hold, ret: m.ret });
        t += 160 + m.ext + m.hold + m.ret;
      }
      t += gap;
      if (k > 12) break;
    }
    t += 260;
  }
  const lowerAt = opts.endDown ? Math.round(t) : undefined;
  const total = Math.round(t + (opts.endDown ? LOWER_MS : 0));
  return { moves, total, guardUp, ...(lowerAt !== undefined ? { lowerAt } : {}) };
}

// ---------- the routine ----------
export interface BoxKey { tMs: number; joints: JointPose; beatIndex: number; kind: 'pose' | 'hold'; shoulders?: [number, number] }
export interface BoxRoutine {
  keys: BoxKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  moves: BoxMove[];
  /** The extension peaks (ms from the run's start). */
  peaksMs: number[];
  /** The run ends with the fists up in the stance (the clip's last beat): the window plays to the clip's end. */
  endsUp: boolean;
}
export interface BoxInput { run: BoxRun; from: JointPose; rest: JointPose; seed?: number; /** The run is not the clip's end: lower the guard and step back (default: a drop beat does). */ endDown?: boolean }

const FRAME_MS = 1000 / 30;
const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];

/** A move's phases at t: load (0..1..0 over pre and ext), arm (0..1 out, 1 held, ..0 back), body (leads / lags the arm). */
function phaseOf(m: BoxMove, t: number): { load: number; arm: number; body: number; uExt: number; inPre: boolean; back: boolean } | undefined {
  const a = t - m.t0;
  const tot = m.pre + m.ext + m.hold + m.ret;
  if (a < -40 || a > tot + 80) return undefined;
  const load = a < 0 ? 0 : a < m.pre ? ss(a / Math.max(1, m.pre)) : 1 - ss((a - m.pre) / (m.ext * 0.8));
  const uExt = (a - m.pre) / m.ext;
  const arm = a < m.pre ? 0 : a < m.pre + m.ext ? mj(uExt) : a < m.pre + m.ext + m.hold ? 1 : 1 - mj((a - m.pre - m.ext - m.hold) / m.ret);
  // the hips / trunk start 25 ms before the arm and come back 60 ms after it
  const b0 = m.pre - 25, bE = m.ext + 25, bR = m.ret + 60;
  const body = a < b0 ? 0 : a < b0 + bE ? ss((a - b0) / bE) : a < m.pre + m.ext + m.hold ? 1 : 1 - ss((a - m.pre - m.ext - m.hold) / bR);
  return { load, arm, body, uExt, inPre: a < m.pre, back: a >= m.pre + m.ext + m.hold };
}

export function boxRoutine(inp: BoxInput): BoxRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const angry = spec.style === 'angry';
  const endDown = inp.endDown ?? run.beats.some((b) => b.role === 'drop');
  const prog = boxProgram(run, inp.seed ?? 0, { endDown });
  const { moves, total } = prog;
  const lowerAt = prog.lowerAt;
  const hipsBase = angry ? ANGRY.hips : STANCE.hips;
  const pitchBase = angry ? ANGRY.pitch : STANCE.pitch;

  // ---- feet: rest -> the stance (a step each: the lead foot forward, then the rear foot back), and back at the end ----
  const fr = fkFull(rest, ZERO);
  const restAnk = { l: fr.pos.l_ankle.clone(), r: fr.pos.r_ankle.clone() };
  const hipY = fr.pos.l_hip.y;
  // the floor below the pelvis for the knee bend (the lead leg: its ankle under-and-forward of the hip)
  const legLen = (deg: number) => { const T = 0.42, S = 0.4, b = deg * DEG; return Math.sqrt(T * T + S * S + 2 * T * S * Math.cos(b)); };
  const leadX = STANCE.lead[0], leadZ = STANCE.lead[1];
  const ankY0 = hipY - Math.sqrt(Math.max(0.2, legLen(STANCE.knee) ** 2 - (leadX - 0.09) ** 2 - (leadZ - 0.03) ** 2));
  const lowOf = (q: Quaternion) => Math.min(V(...FOOT_HEEL).applyQuaternion(q).y, V(...FOOT_TOE).applyQuaternion(q).y);
  const footQ = (yaw: number, pitch: number) => new Quaternion().setFromAxisAngle(V(0, 1, 0), yaw * DEG).multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), pitch * DEG));
  /** The floor height (the zero-root frame) of the stance: the lead foot down with the knee bent. */
  const floor0 = ankY0 + lowOf(footQ(STANCE.leadYaw, STANCE.leadHeel));
  const flatLow = lowOf(new Quaternion());
  const floorRest = restAnk.l.y + flatLow; // where the rest pose's soles are
  /** Step progress of each foot into the stance (0 = the rest stance, 1 = boxing) at t, and its lift (m). */
  const stepAt = (t: number, side: 'lead' | 'rear'): { u: number; lift: number } => {
    const [a, b] = side === 'lead' ? [60, 60 + 300] : [260, STANCE.stepMs];
    const inU = ss((t - a) / (b - a));
    let u = inU, lift = Math.sin(Math.PI * Math.min(1, Math.max(0, (t - a) / (b - a)))) * STANCE.stepLift;
    if (lowerAt !== undefined && t > lowerAt) {
      const [c, d] = side === 'rear' ? [lowerAt + 40, lowerAt + 330] : [lowerAt + 260, lowerAt + LOWER_MS - 30];
      const v = (t - c) / (d - c);
      u = 1 - ss(v);
      lift = v > 0 && v < 1 ? Math.sin(Math.PI * v) * STANCE.stepLift : 0;
    }
    if (t < a || (t > b && (lowerAt === undefined || t <= lowerAt))) lift = 0;
    return { u, lift };
  };
  /** The stance in (0..1: the trunk, the knees, the bounce, the guard). */
  const stanceAt = (t: number) => Math.min(ss(t / (STANCE.stepMs + 120)), lowerAt !== undefined ? 1 - ss((t - lowerAt) / LOWER_MS) : 1);
  const upAt = (t: number) => Math.min(ss((t - 80) / RAISE_MS), lowerAt !== undefined ? 1 - ss((t - lowerAt - 60) / (LOWER_MS - 60)) : 1);
  // the bounce: the heels and the pelvis up and down on the balls of the feet, quieter in the power punches
  const bounceAt = (t: number, power: number) => {
    if (angry) return 0;
    const env = Math.min(ss((t - prog.guardUp + 200) / 300), lowerAt !== undefined ? 1 - ss((t - lowerAt + 200) / 250) : 1 - ss((t - total + 400) / 350));
    const ph = ((t - prog.guardUp) / 1000) * STANCE.bounceHz;
    return env * (1 - 0.85 * power) * (0.5 - 0.5 * Math.cos(2 * Math.PI * ph));
  };

  // ---- the target: the opponent's chin straight ahead of the pelvis (the zero root) ----
  const tgtOf = (F: Frame) => V(0, F.o.y + 0.24 + (angry ? ANGRY.up : 0), 1.6);

  // ---- the guard / strike targets ----
  const guardT = (F: Frame, side: 'l' | 'r', drop: number): HandTarget => {
    const lead = side === 'l';
    const k = lead ? 1 : -1;
    const g = lead ? GUARD.lead : GUARD.rear;
    const o = ortho(dir(F, -k * 0.12, 0.82, 0.55), dir(F, -k * 0.85, 0, -0.5));
    return { side, point: at(F, g[0], g[1] - drop, g[2]), at: 'palm', fingers: o.fingers, palm: o.palm };
  };
  const strikeT = (F: Frame, g: FkResult, m: BoxMove, side: 'l' | 'r'): HandTarget => {
    const k = side === 'l' ? 1 : -1;
    const sh = g.pos[`${side}_shoulder`];
    if (m.kind === 'straight') {
      const d = tgtOf(F).sub(sh).normalize();
      const o = ortho(d, V(0, -1, 0));
      return { side, point: sh.clone().addScaledVector(d, STRAIGHT_REACH), at: 'palm', fingers: o.fingers, palm: o.palm };
    }
    if (m.kind === 'hook') {
      // the fist across in front of the chin, the forearm level, the elbow up at the shoulder's height
      const p = toF(F, sh);
      const fx = k * 0.03, fz = 0.4;
      const yy = p.y + 0.02;
      const dd = Math.hypot(fx - p.x, fz - p.z);
      const s = HOOK_R / Math.max(0.2, dd);
      const pt = at(F, p.x + (fx - p.x) * s, yy, p.z + (fz - p.z) * s);
      const o = ortho(dir(F, -k * 0.9, 0, 0.42), F.u.clone().negate());
      return { side, point: pt, at: 'palm', fingers: o.fingers, palm: o.palm };
    }
    // the uppercut: up in front of the chin, the palm to the face
    const o = ortho(dir(F, k * 0.05, 1, 0.3), dir(F, 0, 0.1, -1));
    return { side, point: at(F, k * 0.05, 0.3, 0.38), at: 'palm', fingers: o.fingers, palm: o.palm };
  };
  /** The point / grip of a punching hand at its phase. */
  const punchT = (F: Frame, g: FkResult, m: BoxMove, side: 'l' | 'r', ph: NonNullable<ReturnType<typeof phaseOf>>, G: HandTarget): HandTarget => {
    const S = strikeT(F, g, m, side);
    const k = side === 'l' ? 1 : -1;
    const lerpT = (a: HandTarget, b: HandTarget, u: number, rotU = u): HandTarget => {
      const o = ortho(a.fingers.clone().lerp(b.fingers, rotU), a.palm.clone().lerp(b.palm, rotU));
      return { side, point: a.point.clone().lerp(b.point, u), at: 'palm', fingers: o.fingers, palm: o.palm };
    };
    if (m.kind === 'straight') {
      // the fist turns over late in the extension (palm down at the end)
      return lerpT(G, S, ph.arm, ss((ph.arm - 0.3) / 0.7));
    }
    if (m.kind === 'hook') {
      // the load: the fist a little out and the elbow up; the swing: a level arc across (a Bezier through the side)
      const Lp = at(F, toF(F, G.point).x + k * 0.05, toF(F, G.point).y - 0.02, toF(F, G.point).z + 0.03);
      const Ld: HandTarget = { ...G, point: Lp };
      if (ph.inPre || ph.arm <= 0) return lerpT(G, Ld, ph.load);
      if (!ph.back) {
        const u = ph.arm;
        const ctl = at(F, k * 0.36, toF(F, S.point).y, 0.36);
        const p = Lp.clone().multiplyScalar((1 - u) * (1 - u)).addScaledVector(ctl, 2 * u * (1 - u)).addScaledVector(S.point, u * u);
        const o = lerpT(Ld, S, u, ss(u * 1.3));
        return { ...o, point: p };
      }
      return lerpT(G, S, ph.arm);
    }
    // the uppercut: down to the dip in the load, then up through a forward bulge
    const D: HandTarget = { ...G, point: at(F, k * 0.13, -0.04, 0.2) };
    const Dg = lerpT(G, D, 1, 0.5);
    if (ph.inPre || ph.arm <= 0) return lerpT(G, Dg, ph.load);
    if (!ph.back) {
      const u = ph.arm;
      const ctl = at(F, k * 0.09, 0.02, 0.4);
      const p = Dg.point.clone().multiplyScalar((1 - u) * (1 - u)).addScaledVector(ctl, 2 * u * (1 - u)).addScaledVector(S.point, u * u);
      return { ...lerpT(Dg, S, u), point: p };
    }
    return lerpT(G, S, ph.arm);
  };

  // ---- the body at t: trunk, legs ----
  const bodyAt = (t: number) => {
    const st = stanceAt(t);
    let hips = hipsBase * st, chest = STANCE.chest * st, spine = STANCE.spine * st, roll = 0, pitch = pitchBase * st, dip = 0, power = 0, slipRoll = 0;
    // the shoulders up a little in the guard (hunched with anger)
    const sh0 = (angry ? ANGRY.hunch : 0.012) * upAt(t);
    const lift: [number, number] = [sh0, sh0];
    const pivot = { lead: 0, rear: 0 }, heel = { lead: 0, rear: 0 };
    for (const m of moves) {
      const ph = phaseOf(m, t);
      if (!ph) continue;
      const P = MOVE[m.key];
      const b = ph.body;
      // angry: the trunk thrown harder into each punch
      const big = angry ? ANGRY.turn : 1;
      hips += P.hips * b * big + P.loadHips * ph.load * (1 - b);
      chest += P.chest * b * big;
      roll += P.roll * b;
      pitch += P.pitch * b;
      dip += m.kind === 'upper' ? P.dip * ph.load - 0.01 * b : P.dip * (m.kind === 'slip' || m.kind === 'duck' ? b : ph.load);
      if (m.kind === 'slip') slipRoll += P.roll * b;
      if (m.kind !== 'slip' && m.kind !== 'duck') {
        power = Math.max(power, m.key === 'straight_lead' ? 0.3 * b : b);
        const side = m.hand === 'lead' ? 0 : 1;
        lift[side] += P.lift * ph.arm;
        const foot = P.pivot > 0 ? 'rear' : 'lead';
        if (P.pivot) { pivot[foot] += Math.abs(P.pivot) * b; heel[foot] += P.heel * b; }
      }
    }
    return { st, hips, chest, spine, roll, pitch, dip, power, slipRoll, lift, pivot, heel };
  };

  const pose = (t: number): { j: JointPose; lift: [number, number] } => {
    const B = bodyAt(t);
    const j = { ...rest } as JointPose;
    j.hips = clampEuler('hips', [rest.hips[0] + 2 * B.st, rest.hips[1] + B.hips, rest.hips[2]]);
    j.spine = clampEuler('spine', [rest.spine[0] + B.pitch * 0.5, rest.spine[1] + B.spine + B.chest * 0.25, rest.spine[2] + B.slipRoll * 0.5]);
    j.chest = clampEuler('chest', [rest.chest[0] + B.pitch * 0.5 + STANCE.chestPitch * B.st - 2, rest.chest[1] + B.chest * 0.75, rest.chest[2] + B.roll - B.slipRoll * 0.4]);
    // ---- the legs: each foot on the floor (the heel up, turned), stepped into the stance ----
    const bnc = bounceAt(t, B.power);
    const floor = floorRest + (floor0 - floorRest) * B.st + B.dip * B.st + (-STANCE.bounceY * bnc);
    for (const sd of ['lead', 'rear'] as const) {
      const s = sd === 'lead' ? 'l' : 'r';
      const { u, lift } = stepAt(t, sd);
      const base = sd === 'lead' ? STANCE.lead : STANCE.rear;
      const yawS = (sd === 'lead' ? STANCE.leadYaw : STANCE.rearYaw) * u;
      // the pivot on the ball of the foot (the heel turns out): rear foot toward the left (+), lead toward the right (-)
      const pv = sd === 'rear' ? B.pivot.rear : -B.pivot.lead;
      const heelD = ((sd === 'lead' ? STANCE.leadHeel : STANCE.rearHeel) + STANCE.bounceHeel * bnc) * u * B.st + (sd === 'lead' ? B.heel.lead : B.heel.rear);
      const q0 = footQ(yawS, heelD);
      const q = footQ(yawS + pv, heelD);
      const ankStance = V(base[0], 0, base[1]);
      const a0 = restAnk[s].clone().setY(0).lerp(ankStance, u);
      // keep the ball of the foot where it was before the pivot
      const toe0 = V(...FOOT_TOE).applyQuaternion(q0).setY(0), toe1 = V(...FOOT_TOE).applyQuaternion(q).setY(0);
      const a = a0.add(toe0).sub(toe1);
      a.y = floor - lowOf(q) + lift;
      solveLeg(j, ZERO, s, a, q, 0);
    }
    // ---- the head: facing the target, the chin tucked ----
    const trunkYaw = j.hips[1] + j.spine[1] + j.chest[1];
    const tuckN = (angry ? ANGRY.neck : STANCE.neck) * B.st, tuckH = (angry ? ANGRY.head : STANCE.head) * B.st;
    j.neck = clampEuler('neck', [rest.neck[0] + tuckN + (B.pitch - pitchBase * B.st) * -0.6, -0.5 * trunkYaw, -0.5 * (j.chest[2] + j.spine[2])]);
    j.head = clampEuler('head', [rest.head[0] + tuckH, -0.45 * trunkYaw, -0.4 * (j.chest[2] + j.spine[2])]);
    // ---- the arms ----
    const w = upAt(t);
    if (w > 0.001) {
      const g = fkFull(j, ZERO);
      const F = chestFrame(g);
      const drop = angry ? ANGRY.guardDrop : 0;
      for (const s of ['l', 'r'] as const) {
        const hand = s === 'l' ? 'lead' : 'rear';
        const G = guardT(F, s, drop);
        let T = G, sw = swivel[s].guard;
        for (const m of moves) {
          if (m.hand !== hand || m.kind === 'slip' || m.kind === 'duck') continue;
          const ph = phaseOf(m, t);
          if (!ph || (ph.arm <= 0 && ph.load <= 0)) continue;
          T = punchT(F, g, m, s, ph, G);
          const ksw = swivel[s][m.kind];
          sw = swivel[s].guard + (ksw - swivel[s].guard) * Math.max(ph.arm, m.kind === 'straight' ? 0 : ph.load * 0.6);
          break;
        }
        const r = solveArm(j, ZERO, T, [sw]);
        for (const a of ARMS.filter((x) => x.startsWith(s))) {
          const solved = (r.arm[a] ?? j[a]) as Euler;
          j[a] = w >= 0.999 ? solved : slerpEuler(rest[a], solved, w);
        }
      }
    }
    return { j, lift: [B.lift[0] * w, B.lift[1] * w] };
  };

  // ---- the swivel of each arm per move kind (one per run: the elbow never flips) ----
  const swivel: Record<'l' | 'r', Record<'guard' | PunchKind, number>> = { l: { guard: 0, straight: 0, hook: 0, upper: 0 }, r: { guard: 0, straight: 0, hook: 0, upper: 0 } };
  {
    const full = { ...rest } as JointPose;
    full.hips = [rest.hips[0] + 2, rest.hips[1] + hipsBase, rest.hips[2]];
    full.spine = [rest.spine[0] + pitchBase * 0.5, rest.spine[1] + STANCE.spine + STANCE.chest * 0.25, rest.spine[2]];
    full.chest = [rest.chest[0] + pitchBase * 0.5 + STANCE.chestPitch - 2, rest.chest[1] + STANCE.chest * 0.75, rest.chest[2]];
    const g = fkFull(full, ZERO);
    const F = chestFrame(g);
    const SW = [-90, -75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75, 90];
    for (const s of ['l', 'r'] as const) {
      const k = s === 'l' ? 1 : -1;
      const hand = s === 'l' ? 'lead' : 'rear';
      const pick = (T: HandTarget, shape: (e: Vector3, sh: Vector3, fist: Vector3) => number) => {
        let best = { sw: 0, v: Infinity };
        for (const sw of SW) {
          const r = solveArm(full, ZERO, T, [sw]);
          const gg = fkFull({ ...full, ...r.arm } as JointPose, ZERO);
          const e = toF(F, gg.pos[`${s}_elbow`]), sh = toF(F, gg.pos[`${s}_shoulder`]), fist = toF(F, fistOf(gg, s));
          const v = r.err * 60 + Math.max(0, r.clash) * 80 + shape(e, sh, fist) + Math.abs(sw) / 500;
          if (v < best.v) best = { sw, v };
        }
        return best.sw;
      };
      const G = guardT(F, s, angry ? ANGRY.guardDrop : 0);
      // the guard: the elbow down by the ribs, a little in front, not flared
      swivel[s].guard = pick(G, (e, sh) => Math.max(0, e.y - (sh.y - 0.2)) * 6 + Math.max(0, k * (e.x - sh.x) - 0.02) * 8 + Math.max(0, -0.06 - k * (e.x - sh.x)) * 4 + Math.max(0, 0.02 - e.z) * 4);
      const mk = (kind: PunchKind): BoxMove => ({ kind, hand, t0: 0, key: keyOf(kind, hand), pre: 0, ext: 1, hold: 1, ret: 1 });
      // a straight: the elbow under the line, in (not flared)
      swivel[s].straight = pick(strikeT(F, g, mk('straight'), s), (e, sh, fist) => { const u = Math.max(0, Math.min(1, (e.z - sh.z) / Math.max(0.05, fist.z - sh.z))); const ly = sh.y + (fist.y - sh.y) * u, lx = sh.x + (fist.x - sh.x) * u; return Math.max(0, e.y - ly + 0.01) * 6 + Math.max(0, k * (e.x - lx) - 0.03) * 6; });
      // a hook: the elbow up at the shoulder's height, out to the side
      swivel[s].hook = pick(strikeT(F, g, mk('hook'), s), (e, sh) => Math.abs(e.y - (sh.y - 0.02)) * 6 + Math.max(0, 0.08 - k * (e.x - sh.x)) * 6);
      // an uppercut: the elbow down under the fist, in front of the ribs
      swivel[s].upper = pick(strikeT(F, g, mk('upper'), s), (e, sh, fist) => Math.max(0, e.y - (fist.y - 0.2)) * 6 + Math.max(0, k * (e.x - sh.x) - 0.04) * 6);
    }
  }

  // ---- frames (30 fps, plus a key at every extension's start, peak and hold end) ----
  const times = new Set<number>();
  for (let i = 0; i <= Math.ceil(total / FRAME_MS); i++) times.add(Math.min(total, Math.round(i * FRAME_MS)));
  const peaks: number[] = [];
  for (const m of moves) {
    const a = m.t0 + m.pre, p = a + m.ext, h = p + m.hold;
    for (const x of [a, a + m.ext * 0.5, p, h, h + m.ret * 0.5]) if (x < total) times.add(Math.round(x));
    if (m.kind !== 'slip' && m.kind !== 'duck') peaks.push(Math.round(p));
  }
  const ts = [...times].sort((a, b) => a - b).filter((x, i, a) => i === 0 || x > a[i - 1]);
  const beatMs = new Map<number, [number, number]>();
  {
    const bx = run.beats.filter((b) => b.role === 'box');
    const drop = run.beats.find((b) => b.role === 'drop');
    const boxEnd = drop && lowerAt !== undefined ? lowerAt : total;
    const sum = bx.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
    let a = 0;
    for (const b of bx) { const z = a + (boxEnd * (b.budgetMs ?? 1300)) / sum; beatMs.set(b.beatIndex, [Math.round(a), Math.round(z)]); a = z; }
    if (drop) beatMs.set(drop.beatIndex, [Math.round(boxEnd), total]);
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const blendIn = 260;
  const keys: BoxKey[] = [];
  for (const [ki, tt] of ts.entries()) {
    const { j, lift } = pose(tt);
    let out: JointPose = j;
    let sh: [number, number] = lift;
    if (spec.southpaw) { out = mirrorJoints(out) as JointPose; sh = [lift[1], lift[0]]; }
    if (tt < blendIn) {
      const u = ss(tt / blendIn);
      out = Object.fromEntries(JOINTS.map((n2) => [n2, slerpEuler(inp.from[n2], out[n2], u)])) as JointPose;
    }
    keys.push({ tMs: tt, joints: out, beatIndex: beatAt(tt), kind: ki === ts.length - 1 ? 'pose' : 'hold', ...(sh[0] > 0.0005 || sh[1] > 0.0005 ? { shoulders: [Math.round(sh[0] * 1e4) / 1e4, Math.round(sh[1] * 1e4) / 1e4] as [number, number] } : {}) });
  }
  return { keys, durationMs: total, beatMs, moves, peaksMs: peaks, endsUp: lowerAt === undefined };
}
