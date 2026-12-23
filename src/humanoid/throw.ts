// Throws (docs/throw.md): a beat whose words name a throw (throw / toss / hurl / pitch / lob / a chest pass / a dart)
// is staged as a real throw, not a pose to move into and hold.
//
// Why: there is no throw pose in the library. The router picked swing_back / point_back / reach_forward for the
// wind-up and swing_forward / point_forward for the throw (both at or below shoulder height), the motion library
// offered a CMU frisbee (backhand) or underhand toss for "throw a ball", and the compiler moved into each pick on a
// normal tempo and held it: no hand behind the head, no fast release, no follow-through (audit 2026-12-23: "throw a
// ball" s1701-s1703 peak wrist 3.2-4.2 m/s, wrist 0.3-0.5 m below the shoulder before the release).
//
// The staged throw (overhand, the default): the opposite foot strides out while the throwing arm cocks (elbow at
// shoulder height, hand behind the head, trunk turned away), then hips -> trunk -> arm whip forward (the forearm lays
// back, then snaps through ~60 ms to the release in front of and above the head: the beat's key moment, role 'apex'),
// the arm follows through across the body and down, the trunk flexes over the front leg, the glove arm pulls in, the
// back heel comes up and the back foot steps through to finish standing. Other forms: underhand (back-swing low, release
// at the hip, follow-through up), a two-hand chest pass (ball at the chest, both arms extend), a dart (elbow up, the
// forearm folds back by the face and flicks forward, feet planted).
//
// Calibrated on the throws in the motion library (scripts/throw-metrics.ts --mocap, aggregate only): CMU 124_01
// baseball pitch, 124_12 underhand toss, 141_10 toss and catch (mocap.cs.cmu.edu; the database was created with
// funding from NSF EIA-0196217). Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { BodyPart, JointName, Tempo } from './types.js';
import { leftArm, mirrorJoints } from './poses.js';
import { DEG, clampEuler, eulerToQuat, fkFull, quatToEuler, type JointPose } from './skeleton.js';
import { ankleFrom, monotoneCubic, solveLeg } from './gait.js';
import { slerpEuler } from './motionlib/adapt.js';
import { projectFeasible } from './anatomy/feasible.js';

export type ThrowKind = 'overhand' | 'underhand' | 'chest_pass' | 'dart';

/** false = the old staging (the beat's picks moved into and held; env HUMANOID_THROW=0). */
export const THROW_STAGING = { physical: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_THROW !== '0' };
/** false = the throw's arms as authored, even through the torso (env HUMANOID_THROW_CLEAR=0). */
export const THROW_CLEAR = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_THROW_CLEAR !== '0' };
/** Longest hold after the throw's finish (the script's hold of "the throw" is not a pose held after the release). */
export const THROW_HOLD_MAX_MS = 300;
/** Longest hold of a wind-up beat's set (a held cock read as a frozen T before the release). */
export const THROW_SET_HOLD_MAX_MS = 120;
/** Longest move into the set. */
export const THROW_SET_MOVE_MAX_MS = 450;

export interface ThrowBeat {
  /** windup: the beat before the release gathers the ball (the set; a dart / chest pass: its aim); release: the throw
   * itself, with its own continuous wind-up to the cock; settle: the beat after a release (it stands balanced, not in
   * the lunge the router picks for "settles after the throw"). */
  role: 'windup' | 'release' | 'settle';
  kind: ThrowKind;
  /** Throwing hand (chest pass: the hand whose opposite foot steps). */
  hand: 'l' | 'r';
  /** 0.5 (a gentle toss) .. 1 (as hard as you can). */
  power: number;
}

// ---------- words ----------
const NOT_THROW_RE = /\b(?:throw\w*|toss\w*|fling\w*|flung|threw)\s+(?:(?:up|out|open|back|wide|in|down)\s+)?(?:(?:your|his|her|their|my|the|both|a|an|one|its)\s+)*(?:(?:sharp|straight|quick|hard|fast|big|wild|left|right|bent|raised|other|free|open|empty|short|long|powerful|strong|jab|cross|fake|few|couple of|series of|flurry of)\s+){0,2}(?:hands?|arms?|head|hair|fists?|punch\w*|jabs?|hooks?|uppercuts?|kicks?|fits?|tantrum|party|shade|glances?|looks?|caution|towel|kiss\w*|weight|body|self|himself|herself|themselves|yourself|shapes?|elbows?|shoulders?|combos?|combinations?|blows?)\b|\bthrow\w* up\b|\bpitch\w* (?:a |the )?tent|\bsales pitch|\bpitch[- ]black|\bhigh[- ]pitch\w*|\bpitch\w* (?:in|forward|over)\b|\b(?:the|a|an|his|her|their|my|your|that|this|after) (?:throw|toss|pitch)\b(?! (?:a|an|the|it|of)\b)|\btoss\w* and turn\w*|\btoss\w* (?:the |a )?(?:salad|coin|pancake)/;
const NOT_THROW_G = new RegExp(NOT_THROW_RE.source, 'g');
/** A body part thrown / flung ("both arms thrown overhead", "fists flung up"). */
const PASSIVE_NOT_G = /\b(?:hands?|arms?|fists?|head|hair|elbows?|shoulders?)\s+(?:\w+\s+)?(?:thrown|tossed|flung)\b/g;
const THROW_VERB_RE = /\b(?:throw(?:s|n|ing)?|threw|toss(?:es|ed|ing)?|hurl\w*|fling(?:s|ing)?|flung|chuck(?:s|ed|ing)?|pitch(?:es|ed|ing)?|lob(?:s|bed|bing)?|fastball|curveball|chest[- ]pass\w*|(?:a|the|another|his|her|their|my|your|one|three) darts?\b(?! (?:of|across|toward|towards|away|back|forward|around|through|out|off|glance|look))|plays? darts|skip(?:s|ping)? (?:a )?stones?)\b/;
const PASS_RE = /\bpass(?:es|ed|ing)?\b(?=[^.;]{0,40}\b(?:basketball|netball|ball|football|rugby ball|to (?:a |an |his |her |their |your |my )?(?:friend|teammate|partner|buddy|mate)))/;
/** Words naming a low throwing stance (a throw / wind-up beat keeps its kneel / sit / squat legs only then). */
export const THROW_LOW_RE = /\bkneel\w*|\bknelt\b|\bon (?:one|a|his|her|their) knee|\bsit\w*|\bsat\b|\bseated\b|\bsquat\w*|\bcrouch\w*|\blying\b|\bon the (?:floor|ground)\b/;
/** A beat after a throw whose words name its own leg action (it keeps its legs; otherwise it settles standing). */
const SETTLE_NOT_RE = /\blung\w*|\bcrouch\w*|\bsquat\w*|\bkneel\w*|\bknelt\b|\bsit\w*|\bsat\b|\bstep\w*|\bwalk\w*|\brun\w*|\bjog\w*|\bjump\w*|\bhop\w*|\bleap\w*|\bkick\w*|\bdanc\w*|\bspin\w*|\bturn\w*|\bbow\w*|\bwide stance|\bmarch\w*|\bstomp\w*/;
const RELEASE_RE = /\b(?:throws?|throwing|whips?|whipping|snaps?|brings?|swings?|drives?|hurls?|fires?)\s+(?:the\s+|his\s+|her\s+|their\s+|your\s+)?(?:right\s+|left\s+|throwing\s+)?arm\s+(?:forward|through|over|across|down)|\breleas\w*|\blets? (?:it|the ball|the dart|go)\b|\bfollows? through|\bsends? (?:it|the ball)|\blaunch\w*|\bfires? (?:it|the ball)|\bwhips?\b|\bsnaps? (?:the|his|her|their) (?:arm|wrist)|\bflick\w*/;
const WINDUP_RE = /\bwind\w* up\b|\bsight\w*|\bfocus\w* on the (?:target|board|dartboard)|\bwind-?ups?\b|\bcoil\w*|\bwinds\b|\bcock\w*|\b(?:draw|draws|drawing|pull|pulls|pulling|bring|brings|bringing|rear|rears|rearing|reach|reaches|swing|swings|swinging|take|takes|taking)\b[^.;]{0,30}\bback\b|\bsets? up\b|\bprepar\w*|\baim\w*|\blines? up\b|\bgets? (?:set|ready)\b|\bready\b|\bgrip\w*|\bloads?\b|\bholds? (?:up )?(?:the|a|an imaginary) (?:ball|dart)|\braises? (?:the )?(?:ball|dart)|\bbacks? ?swing|\blooks? (?:at|toward) (?:the )?(?:target|friend|teammate|board|hoop)/;
const THEN_THROW_RE = /\b(?:and|then|before|to)\s+(?:\w+\s+){0,2}(?:throw|toss|hurl|fling|pitch|lob|releas|pass|let)\w*\b(?!\s+(?:arm|hand|shoulder|side)\b)/;
const SOCCER_RE = /\bsoccer|\bkick\w*|\bfoot(?:ball)? pass|\bheader\b/;

/** The words name a throw (not "throw your hands up", "throws a punch", a sales pitch). */
const DOES_THROW_RE = /\b(?:mim\w*|mak\w*|does|doing|do|perform\w*|fak\w*|attempt\w*|tak\w*|unleash\w*|complet\w*|deliver\w*|execut\w*)\s+(?:a|an|the|one|his|her|their)\s+(?:\w+\s+)?(?:throw|toss|pitch)\b(?!\s+(?:a\s+)?(?:fit|tantrum|party|tent))/;
export function namesThrow(text: string): boolean {
  const s = text.toLowerCase();
  // the noun after a doing verb is the throw itself ("mimes a throw", "makes a quick toss", "unleashes the pitch")
  if (DOES_THROW_RE.test(s)) return true;
  // every non-throw use is struck out before looking for a throw ("throws both arms wide", "arms thrown overhead")
  const rest = s.replace(NOT_THROW_G, ' ').replace(PASSIVE_NOT_G, ' ');
  return THROW_VERB_RE.test(rest) || (PASS_RE.test(rest) && !SOCCER_RE.test(rest));
}

/** The throw's form from the words (undefined: the words do not say). */
export function throwKindOf(text: string): ThrowKind | undefined {
  const s = text.toLowerCase();
  if (/\bdarts?\b/.test(s)) return 'dart';
  if (/\bchest[- ]pass|\btwo[- ]hand\w* (?:pass|throw|toss)|\bboth hands\b|\bpass\w*\b[^.;]{0,40}\b(?:basket|net)ball|\b(?:basket|net)ball\b[^.;]{0,40}\bpass/.test(s)) return 'chest_pass';
  if (/\bover[- ]?hand|\boverarm|\bpitch|\bfastball|\bbaseball|\bfootball|\bhurl|\bas hard as|\bas far as|\bspear|\bjavelin|\bsnowball/.test(s)) return 'overhand';
  if (/\bunder[- ]?hand|\bunderarm|\blob\w*|\bbowl(?:s|ed|ing)?\b|\bcornhole|\bhorseshoe|\btoss\w*/.test(s)) return 'underhand';
  return undefined;
}

function powerOf(text: string, kind: ThrowKind): number {
  const s = text.toLowerCase();
  if (kind === 'dart') return 0.6;
  if (/\bas hard as|\bhard\b|\bwith all|\bfull (?:force|power|strength)|\bfastball|\bas far as|\bfar\b|\brocket|\bhurl\w*|\bfires?\b|\bpowerful\w*|\bmight\b|\bstrike\w* out/.test(s)) return 1;
  if (/\bgentl\w*|\bsoft\w*|\blight(?:ly)?\b|\beas(?:y|ily)\b|\blittle toss|\blob\w*|\bplayful\w*|\bcareful\w*|\bunderhand/.test(s)) return 0.5;
  return 0.75;
}

function handOf(text: string, hand: string | undefined): 'l' | 'r' {
  const s = text.toLowerCase();
  if (/\bleft[- ](?:hand\w*|arm)|\blefty\b|\bsouthpaw/.test(s)) return 'l';
  if (/\bright[- ](?:hand\w*|arm)/.test(s)) return 'r';
  return hand === 'left' ? 'l' : 'r';
}

interface BeatLike { beatIndex: number; hand?: string }
interface PlanLike { prompt: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }

/**
 * The throw beats of a decision: release beats (words naming a throw or, in a throw prompt, a release) and the wind-up
 * beat right before each (words naming a wind-up / aim / draw-back and no release). Pure.
 */
export function throwBeatsOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): Map<number, ThrowBeat> {
  const out = new Map<number, ThrowBeat>();
  const prompt = d.prompt ?? '';
  const promptThrow = namesThrow(prompt);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();
  const pureWindup = (w: string) => WINDUP_RE.test(w) && !RELEASE_RE.test(w) && !THEN_THROW_RE.test(w.replace(/\bwind\w* up to\b|\bready to\b|\bprepar\w* to\b|\baim\w* to\b|\bgets? ready to\b|\bsets? up to\b/g, ' ; '));
  const release = beats.map((b) => {
    const w = words(b);
    if (pureWindup(w)) return false;
    return namesThrow(w) || (promptThrow && RELEASE_RE.test(w));
  });
  // a throw prompt whose beats never release (one beat "winds up to throw"): its last throw-ish beat throws
  if (promptThrow && !release.some(Boolean)) {
    for (let i = beats.length - 1; i >= 0; i--) if (namesThrow(words(beats[i])) || WINDUP_RE.test(words(beats[i]))) { release[i] = true; break; }
  }
  beats.forEach((b, i) => {
    if (!release[i]) return;
    const nx = beats[i + 1];
    if (nx && !release[i + 1] && !SETTLE_NOT_RE.test(words(nx))) out.set(nx.beatIndex, { role: 'settle', kind: 'overhand', hand: 'r', power: 0.75 });
    const w = words(b);
    const kind = throwKindOf(w) ?? throwKindOf(prompt) ?? 'overhand';
    const ctx = `${w} ${prompt}`;
    const t: ThrowBeat = { role: 'release', kind, hand: handOf(ctx, b.hand ?? d.plan.script?.beats[b.beatIndex]?.dominantHand), power: powerOf(ctx, kind) };
    out.set(b.beatIndex, t);
    const p = beats[i - 1];
    if (p && !release[i - 1] && (!out.has(p.beatIndex) || out.get(p.beatIndex)!.role === 'settle')) {
      const pw = words(p);
      if (pureWindup(pw) && (namesThrow(pw) || promptThrow || /\bball|\bdart/.test(pw))) out.set(p.beatIndex, { ...t, role: 'windup' });
    }
  });
  return out;
}

/** Parts a throw drives (self-correct keeps them: a still frame of a whip is not the pose to re-pick). */
export function throwParts(t: ThrowBeat): BodyPart[] {
  return t.role === 'release' ? ['head', 'spine', 'left_arm', 'right_arm', 'legs'] : t.role === 'settle' ? ['legs'] : ['spine', 'left_arm', 'right_arm'];
}

// ---------- staging ----------
type V3 = [number, number, number];
interface ArmDirs { upper: V3; fore: V3 }
/** Upper-body key, authored for a LEFT-handed thrower (throwing arm = left; away from the target = + yaw). Arm
 * directions are in the character's frame (x = left, y = up, z = toward the target), not the chest's. */
interface UpperKey {
  dt: number;           // ms after the previous key
  hips: V3; spine: V3; chest: V3;
  arm?: ArmDirs; glove?: ArmDirs;   // undefined = the rest pose's arm
  apex?: boolean;
}
/** Feet / pelvis per key: pelvis forward (share of the stride), sideways (m, + = toward the back foot), drop (m). */
interface LegKey { fwd: number; side: number; drop: number }

interface Form {
  /** Wind-up time from an uncocked pose / from the cocked wind-up beat (ms). */
  windup: number; windupCocked: number;
  /** Stride (m) at power 0.5 and 1 (0 = feet planted). */
  stride: [number, number];
  keys: (A: number, p: number) => { cock: UpperKey; after: UpperKey[]; legs: LegKey[] };
  /** The wind-up beat's pose (the set: the ball in both hands at the chest). Undefined = the cock (a dart's aim, a
   * chest pass's ball at the chest are already the set). */
  set?: (A: number) => UpperKey;
}

// the set before an overhand / underhand throw: the ball in both hands in front of the chest, the trunk barely turned
const SET = (A: number): UpperKey => ({ dt: 0, hips: [0, 8 * A, 0], spine: [2, 5 * A, 0], chest: [0, 5 * A, 0], arm: { upper: [0.3, -0.9, 0.3], fore: [-0.55, 0.45, 0.7] }, glove: { upper: [-0.3, -0.9, 0.3], fore: [0.55, 0.45, 0.7] } });

// key times: cock, then each `after` key; legs: one entry per key (cock + after), the finish last
const FORMS: Record<ThrowKind, Form> = {
  overhand: {
    windup: 520, windupCocked: 300, stride: [0.34, 0.5], set: SET,
    keys: (A, p) => ({
      // the cock: an L-shaped throwing arm (upper arm out and back at shoulder height, forearm straight up, the hand
      // behind and above the head) and the glove arm reaching toward the target, elbow bent (not a T: both arms
      // straight along the target line read as arms wide from every camera)
      cock: { dt: 0, hips: [0, 33 * A, 0], spine: [-3, 16 * A, 4], chest: [-5, 21 * A, 0], arm: { upper: [0.78, 0.1, -0.62], fore: [-0.05, 0.99, 0.12] }, glove: { upper: [-0.3, -0.3, 0.9], fore: [0.35, 0.25, 0.9] } },
      after: [
        // layback: hips square, the elbow comes forward at shoulder height, the forearm lags back
        { dt: 130 - 30 * p, hips: [0, 0, 0], spine: [2, 8 * A, 0], chest: [0, 10 * A, 0], arm: { upper: [0.88, 0.4, -0.12], fore: [0.1, 0.4, -0.91] }, glove: { upper: [-0.3, -0.3, 0.9], fore: [0.2, 0, 0.98] } },
        // the forearm comes over the top (up beside the head): the whip goes over the shoulder, not around the side
        { dt: 120 - 50 * p, hips: [2, -12 * A, 0], spine: [5 * A, 0, 0], chest: [3 * A, -2 * A, 0], arm: { upper: [0.6, 0.55, 0.58], fore: [0.12, 0.98, 0.1] }, glove: { upper: [-0.3, -0.6, 0.72], fore: [0.45, 0.05, 0.9] } },
        // release: in front of and above the head, elbow nearly straight
        { dt: 115 - 50 * p, hips: [3, -22 * A, 0], spine: [8 * A, -8 * A, 0], chest: [6 * A, -10 * A, 0], arm: { upper: [0.3, 0.6, 0.74], fore: [0.1, 0.4, 0.91] }, glove: { upper: [-0.3, -0.8, 0.35], fore: [0.6, 0.1, 0.8] }, apex: true },
        // follow-through: across the body and down, trunk over the front leg, glove arm tucked
        { dt: 220, hips: [6, -38 * A, 0], spine: [22 * A, -15 * A, 0], chest: [18 * A, -18 * A, 0], arm: { upper: [-0.58, -0.68, 0.45], fore: [-0.5, -0.84, -0.2] }, glove: { upper: [-0.25, -0.92, -0.25], fore: [0.7, 0.15, 0.7] } },
        // finish: standing up, arms relaxing
        { dt: 480, hips: [0, -6 * A, 0], spine: [4, -3 * A, 0], chest: [2, -3 * A, 0], arm: { upper: [0.05, -0.97, 0.25], fore: [0.0, -0.85, 0.52] } },
      ],
      legs: [{ fwd: 0.18, side: 0.03, drop: 0.02 }, { fwd: 0.36, side: 0.01, drop: 0.035 * A }, { fwd: 0.47, side: 0, drop: 0.045 * A }, { fwd: 0.58, side: -0.02, drop: 0.055 * A }, { fwd: 0.85, side: -0.035, drop: 0.07 * A }, { fwd: 1, side: 0, drop: 0 }],
    }),
  },
  underhand: {
    windup: 460, windupCocked: 260, stride: [0.22, 0.32], set: SET,
    keys: (A) => ({
      cock: { dt: 0, hips: [0, 12 * A, 0], spine: [10, 8 * A, 0], chest: [5, 8 * A, 0], arm: { upper: [0.15, -0.78, -0.6], fore: [0.12, -0.7, -0.7] }, glove: { upper: [-0.12, -0.55, 0.83], fore: [-0.05, -0.3, 0.95] } },
      after: [
        // the arm swings through low beside the hip (a pendulum in the sagittal plane, not out to the side)
        { dt: 170, hips: [1, 3 * A, 0], spine: [9, 2 * A, 0], chest: [4, 2 * A, 0], arm: { upper: [0.12, -0.99, 0.06], fore: [0.1, -0.97, 0.2] }, glove: { upper: [-0.14, -0.75, 0.6], fore: [0.1, -0.5, 0.86] } },
        { dt: 150, hips: [2, -5 * A, 0], spine: [6, -4 * A, 0], chest: [2, -5 * A, 0], arm: { upper: [0.08, -0.62, 0.78], fore: [0.05, -0.45, 0.89] }, glove: { upper: [-0.15, -0.92, 0.15], fore: [0.2, -0.65, 0.73] }, apex: true },
        { dt: 220, hips: [0, -10 * A, 0], spine: [0, -6 * A, 0], chest: [-3, -6 * A, 0], arm: { upper: [0.08, 0.2, 0.97], fore: [0.05, 0.35, 0.94] } },
        { dt: 520, hips: [0, -3 * A, 0], spine: [2, -2 * A, 0], chest: [0, -2 * A, 0], arm: { upper: [0.05, -0.97, 0.25], fore: [0.0, -0.85, 0.52] } },
      ],
      legs: [{ fwd: 0.15, side: 0.02, drop: 0.05 }, { fwd: 0.35, side: 0.01, drop: 0.045 }, { fwd: 0.55, side: 0, drop: 0.035 }, { fwd: 0.8, side: -0.02, drop: 0.01 }, { fwd: 1, side: 0, drop: 0 }],
    }),
  },
  chest_pass: {
    windup: 380, windupCocked: 220, stride: [0.25, 0.36],
    keys: () => ({
      cock: { dt: 0, hips: [0, 0, 0], spine: [8, 0, 0], chest: [4, 0, 0], arm: { upper: [0.32, -0.88, -0.25], fore: [-0.35, 0.3, 0.88] }, glove: { upper: [-0.32, -0.88, -0.25], fore: [0.35, 0.3, 0.88] } },
      after: [
        // the push: elbows come out from the ribs with the hands level in front of the chest (not up past the face)
        { dt: 80, hips: [1, 0, 0], spine: [9, 0, 0], chest: [4, 0, 0], arm: { upper: [0.28, -0.6, 0.75], fore: [-0.25, -0.02, 0.97] }, glove: { upper: [-0.28, -0.6, 0.75], fore: [0.25, -0.02, 0.97] } },
        { dt: 80, hips: [2, 0, 0], spine: [10, 0, 0], chest: [4, 0, 0], arm: { upper: [0.12, -0.05, 0.99], fore: [0.0, 0.02, 1] }, glove: { upper: [-0.12, -0.05, 0.99], fore: [0.0, 0.02, 1] }, apex: true },
        { dt: 180, hips: [3, 0, 0], spine: [12, 0, 0], chest: [5, 0, 0], arm: { upper: [0.14, -0.14, 0.98], fore: [0.04, -0.08, 1] }, glove: { upper: [-0.14, -0.14, 0.98], fore: [-0.04, -0.08, 1] } },
        { dt: 560, hips: [0, 0, 0], spine: [3, 0, 0], chest: [0, 0, 0] },
      ],
      legs: [{ fwd: 0.1, side: 0, drop: 0.05 }, { fwd: 0.35, side: 0, drop: 0.045 }, { fwd: 0.55, side: 0, drop: 0.04 }, { fwd: 0.85, side: 0, drop: 0.035 }, { fwd: 1, side: 0, drop: 0 }],
    }),
  },
  dart: {
    windup: 420, windupCocked: 150, stride: [0, 0],
    keys: () => ({
      cock: { dt: 0, hips: [0, 4, 0], spine: [3, 4, 0], chest: [2, 5, 0], arm: { upper: [0.18, 0.22, 0.96], fore: [-0.08, 0.6, -0.8] } },
      after: [
        { dt: 125, hips: [0, 2, 0], spine: [4, 2, 0], chest: [3, 2, 0], arm: { upper: [0.16, 0.26, 0.95], fore: [0.05, 0.28, 0.96] }, apex: true },
        { dt: 160, hips: [0, 1, 0], spine: [6, 1, 0], chest: [4, 1, 0], arm: { upper: [0.13, 0.12, 0.98], fore: [0.05, -0.1, 0.99] } },
        // the arm stays pointing at the board a moment
        { dt: 380, hips: [0, 1, 0], spine: [5, 1, 0], chest: [3, 1, 0], arm: { upper: [0.13, 0.1, 0.99], fore: [0.05, -0.12, 0.99] } },
        { dt: 520, hips: [0, 0, 0], spine: [2, 0, 0], chest: [0, 0, 0] },
      ],
      legs: [{ fwd: 0, side: 0, drop: 0 }, { fwd: 0, side: 0, drop: 0 }, { fwd: 0, side: 0, drop: 0 }, { fwd: 0, side: 0, drop: 0 }, { fwd: 0, side: 0, drop: 0 }],
    }),
  },
};

const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const UPPER: JointName[] = ['hips', 'spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const LEGJ: JointName[] = ['l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'];
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const mirror = (j: JointPose): JointPose => ({ ...j, ...mirrorJoints(j) }) as JointPose;

/** Arm joints for directions in the character frame, given the chest's rotation in the character frame. */
function armJoints(side: 'l' | 'r', d: ArmDirs, chestQ: Quaternion): Partial<JointPose> {
  const inv = chestQ.clone().invert();
  const toChest = (v: V3) => {
    const w = new Vector3(...v).normalize().applyQuaternion(inv);
    return (side === 'l' ? [w.x, w.y, w.z] : [-w.x, w.y, w.z]) as V3;
  };
  const j = leftArm(toChest(d.upper), toChest(d.fore), [0, 0, 0], [0, 1, 0]);
  return (side === 'l' ? j : mirrorJoints(j)) as Partial<JointPose>;
}

/** An upper-body key's joints (left-handed authoring): trunk, the head facing the target, both arms. */
function upperPose(k: UpperKey, base: JointPose, rest: JointPose): JointPose {
  const j = { ...base } as JointPose;
  j.hips = clampEuler('hips', [k.hips[0], k.hips[1], k.hips[2]]);
  j.spine = clampEuler('spine', [k.spine[0], k.spine[1], k.spine[2]]);
  j.chest = clampEuler('chest', [k.chest[0], k.chest[1], k.chest[2]]);
  // the head keeps facing the target (eyes on it through the wind-up and the release)
  const yaw = j.hips[1] + j.spine[1] + j.chest[1];
  const pitch = j.hips[0] + j.spine[0] + j.chest[0];
  j.neck = clampEuler('neck', [-0.3 * pitch, -0.4 * yaw, -0.4 * (j.spine[2] + j.chest[2])]);
  j.head = clampEuler('head', [-0.25 * pitch, -0.55 * yaw, -0.3 * (j.spine[2] + j.chest[2])]);
  const chestQ = fkFull(j, ZERO).rot.chest;
  for (const [side, d] of [['l', k.arm], ['r', k.glove]] as const) {
    const jj = d ? armJoints(side, d, chestQ) : Object.fromEntries((side === 'l' ? ['l_shoulder', 'l_elbow', 'l_wrist'] : ['r_shoulder', 'r_elbow', 'r_wrist']).map((n) => [n, [...rest[n as JointName]]]));
    Object.assign(j, jj);
  }
  // a key a human shoulder can make (the anatomy pass would otherwise re-solve the dense frames one by one: jumps)
  return projectFeasible(j);
}

/** A wind-up beat's target: `target` with the throw's set (overhand / underhand: the ball in both hands at the chest;
 * the release then winds up from there in one go) or its cock (a dart's aim, a chest pass's ball at the chest). */
export function throwWindupPose(target: JointPose, t: ThrowBeat, rest: JointPose): JointPose {
  const L = t.hand === 'r';
  const A = 0.6 + 0.4 * t.power;
  const F = FORMS[t.kind];
  const key = F.set ? F.set(A) : F.keys(A, t.power).cock;
  const tgt = L ? mirror(target) : target;
  const r = L ? mirror(rest) : rest;
  const u = upperPose(key, tgt, r);
  const out = { ...tgt } as JointPose;
  for (const n of UPPER) out[n] = u[n];
  return L ? mirror(out) : out;
}

/** Torso capsule (hips -> 40% of chest->neck, r 0.13 m: the limb_through_body check's) and the clearance kept (m). */
const TORSO = { r: 0.13, top: 0.4, clear: 0.005 };
/** How far (m, > 0 = inside) a point is into the torso capsule of a solved pose. */
function torsoDepth(f: ReturnType<typeof fkFull>, p: Vector3): { d: number; out: Vector3 } {
  const P = f.pos;
  const top = P.chest.clone().lerp(P.neck, TORSO.top);
  const ab = top.clone().sub(P.hips);
  const u = Math.max(0, Math.min(1, p.clone().sub(P.hips).dot(ab) / (ab.lengthSq() || 1)));
  const c = P.hips.clone().addScaledVector(ab, u);
  const off = p.clone().sub(c);
  const dist = off.length();
  // (a point on the axis goes out to the front of the chest)
  const out = dist > 1e-4 ? off.divideScalar(dist) : new Vector3(0, 0, 1).applyQuaternion(f.rot.chest);
  return { d: TORSO.r - dist, out };
}
/**
 * Clearance projection (the glove arm's tuck, the throwing arm across the body): an arm whose elbow or wrist is inside
 * the torso capsule swings out about its shoulder, in small steps, until both are clear of it. The rest of the pose is
 * not touched; an arm already clear is returned as it was.
 *
 * Why: the overhand follow-through authors the glove arm's tuck in the character frame while the trunk has turned
 * ~60 deg toward the glove side, so the forearm pointed straight across the chest and the wrist went 8-9 cm into it
 * (limb_through_body, "throw a ball" s4401-s4406, docs/greet.md).
 */
export function clearArmsOfTorso(j: JointPose): JointPose {
  let out = j;
  for (const s of ['l', 'r'] as const) {
    const sh = `${s}_shoulder` as const, el = `${s}_elbow` as const, wr = `${s}_wrist` as const;
    for (let it = 0; it < 30; it++) {
      const f = fkFull(out, ZERO);
      const de = torsoDepth(f, f.pos[el]), dw = torsoDepth(f, f.pos[wr]);
      const worst = de.d >= dw.d ? { ...de, p: f.pos[el] } : { ...dw, p: f.pos[wr] };
      if (worst.d <= -TORSO.clear) break;
      // rotate the arm about the shoulder so the deepest point moves straight out of the capsule
      const arm = worst.p.clone().sub(f.pos[sh]);
      const axis = new Vector3().crossVectors(arm, worst.out);
      if (axis.lengthSq() < 1e-8) break;
      axis.normalize();
      const step = Math.min(6, Math.max(1.5, ((worst.d + TORSO.clear) / Math.max(0.1, arm.length())) / DEG));
      const qc = f.rot.chest;
      const qW = new Quaternion().setFromAxisAngle(axis, step * DEG);
      // local' = chest^-1 * R * chest * local
      const ql = qc.clone().invert().multiply(qW).multiply(qc).multiply(eulerToQuat(out[sh]));
      out = projectFeasible({ ...out, [sh]: quatToEuler(ql) } as JointPose);
    }
  }
  return out;
}

/** Deepest the pelvis may sink under the key drop to keep the back foot planted before it steps through early (m). */
const BACK_SINK_MAX = 0.06;

export interface ThrowFrame { t: number; joints: JointPose; base: { x: number; z: number; yaw: number }; apex?: boolean }
export interface ThrowPlan {
  frames: ThrowFrame[];
  landed: JointPose;
  endBase: { x: number; z: number; yaw: number };
  /** The release (the beat's key moment) and the end, ms after the start. */
  releaseMs: number;
  durationMs: number;
  /** Swing windows per foot (ms after the start), for the lively stance's foot hand-off. */
  swings: { foot: 'l' | 'r'; t0: number; t1: number }[];
}

/**
 * A staged throw from `from` (feet planted on `base`) as dense frames (ms from the start): wind-up (with the stride),
 * the whip to the release, the follow-through and the finish standing (the back foot steps through when the front
 * foot strode). `step`: false keeps both feet where they are (sitting, kneeling: upper body only). Pure.
 */
export function planThrow(from: JointPose, base: { x: number; z: number; yaw: number }, t: ThrowBeat, rest: JointPose, opts: { step?: boolean; tempo?: Tempo | string } = {}): ThrowPlan {
  const R = t.hand === 'r';
  const F = FORMS[t.kind];
  const A = 0.6 + 0.4 * t.power;
  const k = F.keys(A, t.power);
  // left-handed authoring: mirror in, mirror out
  const fromA = R ? mirror(from) : from;
  const restA = R ? mirror(rest) : rest;
  const cockJ = upperPose(k.cock, fromA, restA);
  // already cocked (a wind-up beat before): the wrist within 15 cm of where the cock puts it
  const wristAt = (j: JointPose) => fkFull(j, ZERO).pos.l_wrist;
  const maxArm = wristAt(fromA).distanceTo(wristAt(cockJ));
  const cocked = maxArm < 0.15;
  const tempoK = opts.tempo === 'slow' ? 1.2 : opts.tempo === 'snappy' ? 0.9 : 1;
  const W = Math.round((cocked ? F.windupCocked : F.windup) * tempoK);
  const step = opts.step !== false && F.stride[1] > 0;
  const S = step ? F.stride[0] + (F.stride[1] - F.stride[0]) * Math.min(1, Math.max(0, (t.power - 0.5) / 0.5)) : 0;
  // key times / poses: start, cock, after...
  const ups = [fromA, cockJ];
  const times = [0, W];
  let apexMs = W;
  for (const a of k.after) {
    times.push(times[times.length - 1] + Math.round(a.dt));
    ups.push(upperPose(a, fromA, restA));
    if (a.apex) apexMs = times[times.length - 1];
  }
  const tEnd = times[times.length - 1];
  // the finish's arms / head: the rest pose's where the key leaves them, the head level
  // the cock is the hand's turning point (back -> forward): the progress comes to rest there, then runs through the
  // whip, the release and the follow-through without stopping
  const progIn = monotoneCubic([0, W], [0, 1]), progOut = monotoneCubic(times.slice(1), times.slice(1).map((_, i) => i + 1));
  const prog = (tt: number) => (tt <= W ? progIn(tt) : progOut(tt));
  const upperAt = (tt: number): JointPose => {
    const u = Math.min(ups.length - 1, Math.max(0, prog(tt)));
    const i = Math.min(ups.length - 2, Math.floor(u));
    const f = u - i;
    const out = { ...ups[i] } as JointPose;
    for (const n of UPPER) out[n] = slerpEuler(ups[i][n], ups[i + 1][n], f);
    return out;
  };
  // ---- feet (left-handed authoring: the front foot is the right foot, the back foot the left) ----
  const fr = fkFull(fromA, { x: 0, y: 0, z: 0, yaw: 0 });
  const yaw0 = base.yaw;
  // character frame (lx = left, lz = forward) -> world, on the start base
  const toW = (lx: number, lz: number) => {
    const r = yaw0 * DEG;
    const lxA = R ? -lx : lx; // mirror out
    return { x: base.x + lxA * Math.cos(r) + lz * Math.sin(r), z: base.z - lxA * Math.sin(r) + lz * Math.cos(r) };
  };
  const front0 = { lx: fr.pos.r_ankle.x, lz: fr.pos.r_ankle.z }, back0 = { lx: fr.pos.l_ankle.x, lz: fr.pos.l_ankle.z };
  const legK = k.legs;
  const keyT = times.slice(1); // per leg key (cock + after)
  const fwd = monotoneCubic([0, ...keyT], [0, ...legK.map((x) => x.fwd)]);
  const side = monotoneCubic([0, ...keyT], [0, ...legK.map((x) => x.side)]);
  const drop = monotoneCubic([0, ...keyT], [0, ...legK.map((x) => x.drop)]);
  // the front foot strides over the wind-up and lands just before the cock; the back foot pivots out (toes away from
  // the target), its heel rises after the release, and it steps through beside the front foot over the finish
  const fLift0 = cocked ? 0 : W * 0.2, fLand = W * 0.92;
  const iFollow = k.after.findIndex((a) => a.apex) + 1;
  const tFollow = times[Math.min(times.length - 1, 2 + iFollow)];
  let bOff = tFollow + 60, bLand = Math.min(tEnd - 60, bOff + 300);
  const pivot = t.kind === 'overhand' ? 35 * A : t.kind === 'underhand' ? 12 : 0;
  type Foot = { ankle: Vector3; q: Quaternion; planted: boolean };
  const contact = (lx: number, lz: number, yaw: number) => {
    const w = toW(lx, lz);
    return { x: w.x, z: w.z, yaw: yaw0 + (R ? -yaw : yaw) };
  };
  const swingFoot = (c0: ReturnType<typeof contact>, c1: ReturnType<typeof contact>, u: number, lift: number, pitch0 = 0): Foot => {
    const h = 0.35 * u + 0.65 * ss(u);
    const a0 = ankleFrom(c0, pitch0), a1 = ankleFrom(c1, 0);
    const pos = a0.pos.clone().lerp(a1.pos, h);
    pos.y += lift * Math.sin(Math.PI * u);
    const q = a0.q.clone().slerp(a1.q, h);
    return { ankle: pos, q, planted: false };
  };
  // landing widths: at most a hip-width stance about the start's middle (a wide wind-up stance would otherwise end the
  // throw in a held straddle)
  const midX = (front0.lx + back0.lx) / 2;
  const narrow = (lx: number) => midX + Math.sign(lx - midX) * Math.min(Math.abs(lx - midX), 0.11);
  const frontLx = step ? narrow(front0.lx) : front0.lx, backLx = step ? narrow(back0.lx) : back0.lx;
  const frontAt = (tt: number): Foot => {
    const c0 = contact(front0.lx, front0.lz, 0), c1 = contact(frontLx, front0.lz + S, -8 * (S > 0 ? 1 : 0));
    if (!step || tt <= fLift0) { const a = ankleFrom(c0, 0); return { ankle: a.pos, q: a.q, planted: true }; }
    if (tt < fLand) return swingFoot(c0, c1, (tt - fLift0) / (fLand - fLift0), 0.07);
    // the landed front foot turns back to straight as the back foot comes up
    const yawBack = ss((tt - bOff) / (bLand - bOff));
    const a = ankleFrom(contact(frontLx, front0.lz + S, -8 * (1 - yawBack)), 0);
    return { ankle: a.pos, q: a.q, planted: true };
  };
  const backAt = (tt: number): Foot => {
    const piv = pivot * ss(tt / Math.max(1, W));
    const heel = step ? 22 * A * ss((tt - apexMs) / Math.max(1, tFollow - apexMs)) : 0;
    const c = contact(back0.lx, back0.lz, piv);
    if (!step || tt <= bOff) { const a = ankleFrom(c, heel); return { ankle: a.pos, q: a.q, planted: true }; }
    // it lands beside the front foot (a staggered wind-up stance would otherwise end the throw still staggered)
    const c1 = contact(backLx, Math.max(back0.lz, front0.lz - 0.04) + S, 0);
    if (tt < bLand) return swingFoot(c, c1, (tt - bOff) / (bLand - bOff), 0.06, heel);
    const a = ankleFrom(c1, 0);
    return { ankle: a.pos, q: a.q, planted: true };
  };
  const LEG_MAX = (0.42 + 0.4) * 0.999;
  const frameAt = (tt: number): { joints: JointPose; base: { x: number; z: number; yaw: number } } => {
    const j = upperAt(tt);
    for (const n of LEGJ) j[n] = [...fromA[n]];
    const pb = toW(side(tt), S * fwd(tt));
    const b = { x: pb.x, z: pb.z, yaw: yaw0 };
    const fl = backAt(tt), frt = frontAt(tt);
    // pelvis: the key drop, limited so the planted legs reach their feet
    let y = -drop(tt);
    const root = { x: b.x, y: 0, z: b.z, yaw: yaw0 };
    const f0 = fkFull(R ? mirror(j) : j, root);
    for (const [hipJ, ft] of [[R ? 'r_hip' : 'l_hip', fl], [R ? 'l_hip' : 'r_hip', frt]] as const) {
      if (!ft.planted) continue;
      const hp = f0.pos[hipJ as JointName];
      const horiz = Math.hypot(hp.x - ft.ankle.x, hp.z - ft.ankle.z);
      const yMax = ft.ankle.y - hp.y + Math.sqrt(Math.max(0, LEG_MAX * LEG_MAX * 0.99 - horiz * horiz));
      y = Math.min(y, yMax);
    }
    // solve in world space on the real (mirrored-out) pose
    const jw = R ? mirror(j) : j;
    const rootY = { ...root, y };
    solveLeg(jw, rootY, R ? 'r' : 'l', fl.ankle, fl.q);
    solveLeg(jw, rootY, R ? 'l' : 'r', frt.ankle, frt.q);
    return { joints: THROW_CLEAR.on ? clearArmsOfTorso(jw) : jw, base: b };
  };
  // the back foot steps through early when the pelvis runs out of its reach (a wide or staggered wind-up stance: the
  // pelvis would otherwise sink into a deep lunge to keep it planted)
  if (step) {
    for (let tt = W; tt < bOff; tt += 1000 / 60) {
      const j = upperAt(tt);
      for (const n of LEGJ) j[n] = [...fromA[n]];
      const pb = toW(side(tt), S * fwd(tt));
      const hp = fkFull(R ? mirror(j) : j, { x: pb.x, y: 0, z: pb.z, yaw: yaw0 }).pos[R ? 'r_hip' : 'l_hip'];
      const ft = backAt(tt);
      const horiz = Math.hypot(hp.x - ft.ankle.x, hp.z - ft.ankle.z);
      const yMax = ft.ankle.y - hp.y + Math.sqrt(Math.max(0, LEG_MAX * LEG_MAX * 0.99 - horiz * horiz));
      if (yMax < -drop(tt) - BACK_SINK_MAX) { bOff = Math.max(apexMs - 40, Math.round(tt)); bLand = Math.min(tEnd - 60, bOff + 300); break; }
    }
  }
  const swings: ThrowPlan['swings'] = step ? [{ foot: R ? 'l' : 'r', t0: Math.round(fLift0), t1: Math.round(fLand) }, { foot: R ? 'r' : 'l', t0: Math.round(bOff), t1: Math.round(bLand) }] : [];
  // frames: 60 fps around the whip, 30 fps elsewhere, plus the key times
  const fine0 = W - 60, fine1 = tFollow + 40;
  const grid: number[] = [];
  for (let tt = 0; tt < tEnd;) { tt += tt >= fine0 && tt < fine1 ? 1000 / 60 : 1000 / 30; grid.push(Math.min(tEnd, Math.round(tt))); }
  const ts = [...new Set([...grid, ...times.slice(1)])].sort((a, b) => a - b).filter((x, i, a) => i === a.length - 1 || a[i + 1] - x >= 8 || times.includes(x));
  const frames: ThrowFrame[] = ts.map((tt) => ({ t: tt, ...frameAt(tt), ...(tt === apexMs ? { apex: true } : {}) }));
  const last = frames[frames.length - 1];
  return { frames, landed: last.joints, endBase: last.base, releaseMs: apexMs, durationMs: tEnd, swings };
}
