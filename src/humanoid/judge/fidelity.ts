// Script fidelity (docs/gen-bench.md "Script fidelity"): does a beat's pose do what the script's body lines say?
// Node and browser safe.
//
// Targets: each beat's body lines (head, spine, left_arm, right_arm, legs) and weightShift are read for instructions
// that can be measured on a pose: an elbow's or a knee's angle, a straight arm, a hand's (or an elbow's) height band
// against the body's own joints, a hand forward / out to the side / across the body / on its centre line / behind the back, a trunk twist
// and its side, a lean forward or back, upright, a staggered stance and which foot is ahead, a stance's width, which
// foot carries the weight, a lifted foot, a crouch, the head down or up. A part whose line holds ("hold", "stay",
// "keep ...") keeps the targets it had.
//
// Measures (poseMeasures): in the facing frame (the root's yaw; the feet stand in it): the ankles' stagger (left ahead
// = +) and width, both knees' and elbows' flexion (deg, from the joints' positions), every joint's height, a wrist's
// forward offset from its shoulder and its side offset from the midline, the shoulders' heading against the facing
// (twist, + = left), the hips -> neck line's tilt forward (lean) and sideways, the head's pitch, the centre of mass's
// share along the right -> left ankle line (1 = over the left foot).
//
// A target is met or not (a band with its tolerance); a beat's fidelity is the share of its targets met.
import { Quaternion, Vector3 } from 'three';
import { getPoseOrDefault, PART_JOINTS, registerCustomPose } from '../poses.js';
import { sampleClip } from '../sample.js';
import { fkFull } from '../skeleton.js';
import { handClearance } from '../anatomy/surface.js';
import { JOINTS, type BeatScript, type Euler, type HumanoidClip, type JointName, type RootTransform, type SequenceDecision } from '../types.js';
import { COM_WEIGHTS } from './beats.js';
import { fitPose, poseFitOn, twistFitOn } from '../pose-fit.js';
import type { JointPose } from '../skeleton.js';

export interface PoseMeasures {
  stagger: number; width: number;
  knee: { l: number; r: number }; elbow: { l: number; r: number };
  y: Record<JointName, number>;
  /** wrist forward of its shoulder (m, facing frame), side: away from the midline on its own side (m; - = across) */
  fwd: { l: number; r: number }; side: { l: number; r: number }; elbowFwd: { l: number; r: number };
  /** wrist behind the hips (m, - = behind) */
  back: { l: number; r: number };
  twist: number; lean: number; sideLean: number; headPitch: number; headYaw: number;
  /** COM share along the right -> left ankle line (0 = right foot, 1 = left foot) */
  wL: number;
  /** The move into the beat, per hand (clipFidelity): the wrist's drop against the hips (m) and the share of it done
   *  when the hand has covered half its path (a pose stage has no path: 0.5); the wrist's side offset (PoseMeasures.side)
   *  where the stroke starts and where it ends (its lowest point), and that end's height against the body's own joints
   *  (endY: the wrist's height, endRef: the frame's joint heights; a pose stage: the arrival pose's). */
  stroke?: Partial<Record<'l' | 'r', { drop: number; half: number; side0?: number; side1?: number; endY?: number; endRef?: Record<JointName, number> }>>;
  ankleY: { l: number; r: number };
  /** The forearm's direction (elbow -> wrist, unit) in the facing frame: forward, up, out to its own side (- = in across
   *  the body); the elbow's offset from its shoulder out to its own side in the chest frame (m); the hand's gap to the
   *  torso surface (m, anatomy/surface.ts; - = into it). docs/gen-bench.md "Free arm". */
  fore: { l: { fwd: number; up: number; out: number }; r: { fwd: number; up: number; out: number } };
  elbowOut: { l: number; r: number };
  handClear: { l: number; r: number };
}

const DEG = 180 / Math.PI;
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

export function poseMeasures(joints: Partial<Record<JointName, Euler>>, root: RootTransform): PoseMeasures {
  const f = fkFull(joints, root);
  const P = (j: JointName) => f.pos[j];
  const yaw = (root.yaw * Math.PI) / 180;
  // facing frame: +z forward at yaw 0 (types.ts), +x the character's left
  const fw = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const lf = new Vector3(fw.z, 0, -fw.x);
  const along = (v: Vector3, axis: Vector3) => v.x * axis.x + v.z * axis.z;
  const la = P('l_ankle'), ra = P('r_ankle');
  const d = la.clone().sub(ra);
  const ang = (a: JointName, b: JointName, c: JointName) => 180 - P(a).clone().sub(P(b)).angleTo(P(c).clone().sub(P(b))) * DEG;
  const y = {} as Record<JointName, number>;
  for (const j of JOINTS) y[j] = P(j).y;
  const mid = P('l_shoulder').clone().add(P('r_shoulder')).multiplyScalar(0.5);
  const side = (s: 'l' | 'r') => { const w = P(`${s}_wrist` as JointName).clone().sub(mid); return (s === 'l' ? 1 : -1) * along(w, lf); };
  const fwd = (s: 'l' | 'r') => along(P(`${s}_wrist` as JointName).clone().sub(P(`${s}_shoulder` as JointName)), fw);
  const elbowFwd = (s: 'l' | 'r') => along(P(`${s}_elbow` as JointName).clone().sub(P(`${s}_shoulder` as JointName)), fw);
  const back = (s: 'l' | 'r') => along(P(`${s}_wrist` as JointName).clone().sub(P('hips')), fw);
  const sh = P('l_shoulder').clone().sub(P('r_shoulder'));
  const twist = wrap(Math.atan2(along(sh, fw), along(sh, lf)) * DEG * -1);
  const foreOf = (s: 'l' | 'r') => { const v = P(`${s}_wrist` as JointName).clone().sub(P(`${s}_elbow` as JointName)).normalize(); return { fwd: along(v, fw), up: v.y, out: (s === 'l' ? 1 : -1) * along(v, lf) }; };
  const chestInv = (f.rot.chest as Quaternion).clone().invert();
  const elbowOut = (s: 'l' | 'r') => (s === 'l' ? 1 : -1) * P(`${s}_elbow` as JointName).clone().sub(P(`${s}_shoulder` as JointName)).applyQuaternion(chestInv).x;
  const tr = P('neck').clone().sub(P('hips'));
  const lean = Math.atan2(along(tr, fw), tr.y) * DEG;
  const sideLean = Math.atan2(along(tr, lf), tr.y) * DEG;
  const hf = new Vector3(0, 0, 1).applyQuaternion(f.rot.head as Quaternion);
  const headPitch = Math.atan2(hf.y, Math.hypot(hf.x, hf.z)) * DEG;
  const headYaw = wrap(Math.atan2(along(hf, lf), along(hf, fw)) * DEG);
  let cx = 0, cz = 0, cw = 0;
  for (const j of JOINTS) { const k = COM_WEIGHTS[j]; cx += P(j).x * k; cz += P(j).z * k; cw += k; }
  const com = new Vector3(cx / cw, 0, cz / cw);
  const dd = d.x * d.x + d.z * d.z;
  const wL = dd > 1e-6 ? Math.max(0, Math.min(1, ((com.x - ra.x) * d.x + (com.z - ra.z) * d.z) / dd)) : 0.5;
  return {
    stagger: along(d, fw), width: Math.abs(along(d, lf)),
    knee: { l: ang('l_hip', 'l_knee', 'l_ankle'), r: ang('r_hip', 'r_knee', 'r_ankle') },
    elbow: { l: ang('l_shoulder', 'l_elbow', 'l_wrist'), r: ang('r_shoulder', 'r_elbow', 'r_wrist') },
    y, fwd: { l: fwd('l'), r: fwd('r') }, side: { l: side('l'), r: side('r') }, elbowFwd: { l: elbowFwd('l'), r: elbowFwd('r') },
    back: { l: back('l'), r: back('r') },
    twist, lean, sideLean, headPitch, headYaw, wL, ankleY: { l: la.y, r: ra.y },
    fore: { l: foreOf('l'), r: foreOf('r') }, elbowOut: { l: elbowOut('l'), r: elbowOut('r') },
    handClear: { l: handClearance(f.pos, f.rot, 'l'), r: handClearance(f.pos, f.rot, 'r') },
  };
}

// ---------- targets ----------
export type TargetPart = 'head' | 'spine' | 'left_arm' | 'right_arm' | 'legs' | 'weight';
export interface FidelityTarget {
  part: TargetPart; kind: string; text: string; check: (m: PoseMeasures) => boolean;
  /** How far the pose is from the target's inner band (cm or deg; 0 = inside with a margin): what pose-fit.ts minimises.
   *  The band is the check's, narrowed (a named amount: near the amount), so a fitted pose still passes under the layers. */
  miss?: (m: PoseMeasures) => number;
  /** A named amount (a twist of N deg, "slightly"): fitted to its inner band even when the check passes. */
  strict?: boolean;
}
/** cm / deg outside [lo, hi] (scale 100 for metres). */
const outside = (v: number, lo: number, hi: number, scale = 1) => Math.max(0, lo - v, v - hi) * scale;
/** A height band narrowed by 0.4 of its width (at most 8 cm) on each side. */
const inner = ([lo, hi]: Band): Band => { const d = Math.min(0.08, Math.max(0, hi - lo) * 0.4); return [lo + d, hi - d]; };

type Band = [number, number];
/** Height bands of a joint (wrist or elbow), from the pose's own joints. */
const BANDS: [RegExp, (m: PoseMeasures) => Band][] = [
  [/\b(?:overhead|above (?:the |his |her |their )?head|over (?:the |his |her |their )?head|high above|straight up)\b/, (m) => [m.y.head + 0.1, 9]],
  [/\b(?:ears?|temple|forehead|eye (?:level|height)|head height|brow)\b/, (m) => [m.y.neck - 0.07, m.y.head + 0.32]],
  [/\b(?:chin|mouth|lips|face|nose|cheek)\b/, (m) => [m.y.neck - 0.12, m.y.head + 0.25]],
  [/\b(?:neck|collarbone|throat)\b/, (m) => [m.y.chest + 0.08, m.y.head + 0.05]],
  [/\bshoulder (?:height|level|high)\b/, (m) => [m.y.r_shoulder - 0.12, m.y.r_shoulder + 0.12]],
  [/\blower chest\b|\bsolar plexus\b/, (m) => [m.y.spine + 0.06, m.y.chest + 0.14]],
  [/\b(?:chest|sternum|heart|breast)\b/, (m) => [m.y.chest - 0.06, m.y.r_shoulder + 0.05]],
  [/\b(?:waist|belly|stomach|navel|abdomen|belt|tummy)\b/, (m) => [m.y.hips - 0.06, m.y.chest + 0.02]],
  [/\b(?:hips?|pelvis|pocket)\b/, (m) => [m.y.hips - 0.16, m.y.spine + 0.08]],
  [/\bthighs?\b/, (m) => [m.y.l_knee + 0.05, m.y.hips - 0.02]],
  [/\bknees?\b/, (m) => [m.y.l_knee - 0.15, m.y.l_knee + 0.2]],
  [/\b(?:floor|ground|toes|feet|ankles?)\b/, (m) => [-1, Math.min(m.y.l_knee, m.y.r_knee) + 0.05]],
];
const HOLD_RE = /^\s*(?:hold|holds|stay|stays|keep|keeps|remain|remains|still|unchanged|same|as before|continue)\b/i;
const HOLD_PLACE_RE = /\b(?:out|up|down|forward|back|side|sides|across|high|low|overhead|front|behind|extended|raised|lowered|bent|straight|outward|upward|downward)\b/i;
const NUM = '(?:about |roughly |around |approximately |nearly |almost |~)?(\\d{1,3})\\s*(?:degrees|deg|°)';

function clauses(s: string): string[] {
  return s.toLowerCase().split(/[,;.]|\band\b|\bthen\b|\bwhile\b|\bwith\b/).map((x) => x.trim()).filter(Boolean);
}

/** A stroke the words send down ("drive the arm diagonally down", "chop downward", "bring the fist down"). */
export const STROKE_DOWN_RE = /\b(?:driv\w*|drove|chop\w*|cut\w*|strik\w*|struck|slic\w*|swing\w*|swung|snap\w*|bring\w*|brought|slam\w*|hammer\w*|smash\w*|thrust\w*|punch\w*|whip\w*|throw\w*|threw|stab\w*|pound\w*|karate|knife[- ]hand)\b[^.;]{0,50}?\b(?:diagonal\w* down\w*|down\w*|diagonal\w*)\b|\b(?:diagonal\w*|down\w*) (?:chop|cut|strike|slash|blow)\b/;

/**
 * Parser options (docs/gen-bench.md "Iconic actions"). end: a move's start place is not its target ("cut the hand
 * straight down from above the head to waist height": the waist, not overhead), and a stroke the words send down gets
 * its end height ("strokeEnd": the hand's lowest point in the named band) and, said "straight down", a vertical path
 * ("strokeVertical": the hand moves sideways at most a third of its drop). front: "in front of the body / torso" is
 * the centre line, "in front of the (own) shoulder" the shoulder's line ("shoulderLine"). The metric reads both; compile's fit reads end with HUMANOID_STROKE_END and front with
 * HUMANOID_STROKE_FRONT (off = the parser as it was).
 * arm (docs/gen-bench.md "Free arm"; compile's fit with HUMANOID_FOREARM_FIT): the forearm's direction ("forearm
 * forward / up / level / down / across / out": `forearm`), the hand kept near the body ("hand near / beside the waist",
 * "fist at the hip", "tucked": `nearBody`) and the elbow by the ribs ("elbow beside the ribs", "upper arm tucked":
 * `elbowIn`), banded from the real free arms of the motionlib takes.
 */
export interface ParseOpts { end?: boolean; front?: boolean; arm?: boolean }
export const PARSE_ALL: ParseOpts = { end: true, front: true, arm: true };
/** "from <place> (to ...)": the start of a move, dropped from a clause before its height is read (ParseOpts.end). */
const FROM_RE = /\bfrom\b(?:(?!\b(?:to|into|until|toward|towards|down to|ending|stopping)\b).)*/;
/** "straight down" / "vertically down" / "plumb" in a stroke line (strokeVertical). */
export const STROKE_STRAIGHT_RE = /\b(?:straight|vertically|directly|right) down\w*\b|\bdown(?:ward)? (?:in a )?straight (?:line|path)\b/;

/** The forearm's direction word in a clause naming the forearm (not a turn of it: "forearm turned palm-up"). */
const FORE_DIR_RE = /\bforearms?\b(?:(?!\b(?:turn\w*|rotat\w*|twist\w*|roll\w*|palms?)\b)[^,;.]){0,40}?\b(out front|in front|forward|ahead|upright|upward|up|vertical\w*|raised|lifted|downward|down|level|horizontal\w*|parallel|across|inward|outward|out|sideways)\b/;
const foreDirOf = (w: string): 'forward' | 'up' | 'down' | 'level' | 'across' | 'out' => /front|forward|ahead/.test(w) ? 'forward' : /up|vertical|raised|lifted/.test(w) ? 'up' : /down/.test(w) ? 'down' : /level|horizontal|parallel/.test(w) ? 'level' : /across|inward/.test(w) ? 'across' : 'out';
/** A hand kept at the body: near / beside / at / against the waist, hip, belly, ribs ... (not "at waist height"), or tucked. */
const NEAR_BODY_RE = /\b(?:near|at|by|beside|close to|next to|against|on|to|tucked(?: in)?(?: at| by| near| against| to| into)?)\s+(?:the |his |her |their )?(?:(?:left|right|own) )?(?:waist|hips?|belly|stomach|ribs|ribcage|body|torso|belt|navel|abdomen|flank)\b(?! (?:height|level|high))|\btuck\w*\b/;
/** The elbow (or upper arm) by the ribs: beside / at / against the ribs, side, body; tucked; "elbows in". */
const ELBOW_IN_RE = /\b(?:beside|by|at|against|close to|near|next to|into|to|tucked(?: in)?(?: to| into| against| by| at)?|pinned to|glued to)\s+(?:the |his |her |their )?(?:(?:left|right|own) )?(?:ribs|ribcage|sides?|body|torso|waist|flank)\b(?! (?:height|level|high))|\btuck\w*\b|\belbows? (?:in|close|tight)\b/;

function armTargets(part: 'left_arm' | 'right_arm', text: string, o: ParseOpts = {}): FidelityTarget[] {
  const s = part === 'left_arm' ? 'l' : 'r';
  const res: FidelityTarget[] = [];
  const t = text.toLowerCase();
  const add = (kind: string, src: string, check: (m: PoseMeasures) => boolean, miss?: (m: PoseMeasures) => number) => res.push({ part, kind, text: src, check, ...(miss ? { miss } : {}) });
  // elbow angle
  const em = t.match(new RegExp(`\\belbows?\\b[^.;,]{0,20}?${NUM}`)) ?? t.match(new RegExp(`${NUM}[^.;,]{0,12}?\\belbow`));
  if (em) {
    const n = +em[1];
    if (n >= 10 && n <= 170) add('elbow', em[0], (m) => Math.abs(m.elbow[s] - n) <= 25, (m) => outside(m.elbow[s], n - 10, n + 10));
  } else if (/\b(?:nearly|almost|mostly) (?:straight|straighten\w*)\b/.test(t)) add('straight', 'nearly straight', (m) => m.elbow[s] <= 40, (m) => outside(m.elbow[s], -1, 28));
  else if (/\b(?:straighten\w*|straight arm|arm straight|fully extend\w*|lock\w* the elbow|elbow (?:locked|straight))\b/.test(t)) add('straight', 'straight', (m) => m.elbow[s] <= 30, (m) => outside(m.elbow[s], -1, 18));
  else if (/\b(?:bend|bent|fold\w*|flex\w*) (?:the |at the )?elbow\b|\belbow (?:bent|bends|folded|sharply)\b/.test(t)) add('bent', 'elbow bent', (m) => m.elbow[s] >= 45, (m) => outside(m.elbow[s], 55, 180));
  let heightDone = false, elbowHeightDone = false, fwdDone = false, sideDone = false, foreDone = false, nearDone = false, elbowInDone = false;
  let endBand: ((m: PoseMeasures) => Band) | undefined, endText = '';
  // end: a stroke the words send down reaches its named height: the hand's fit band is the lower half of it
  const downStroke = !!o.end && STROKE_DOWN_RE.test(t) && !/\bdown (?:at|by|to) (?:the |his |her |their )?sides?\b/.test(t);
  for (const c0 of clauses(t)) {
    const c = o.end ? c0.replace(FROM_RE, ' ').replace(/\s+/g, ' ').trim() : c0;
    // (end: "extending the elbow to stop at chest height": where a move stops is the hand's place)
    const subj = /\bupper arm\b|\belbows?\b/.test(c) && !/\b(?:hand|fist|palm|fingers?|fingertips|wrist|knuckles)\b/.test(c) && !(o.end && /\b(?:stop\w*|end\w*|finish\w*|land\w*)\b/.test(c)) ? 'elbow' : /\bforearm\b/.test(c) && !/\b(?:hand|fist|palm|fingers?|wrist)\b/.test(c) ? 'fore' : 'hand';
    if (o.arm) {
      // the forearm's direction (real free arms at the waist: forward with the hand ~20 deg in toward the midline, out
      // p50 -0.36, p90 +0.04, the hand 7-20 cm from the midline (p50 15; held 11-22 so two tucked hands don't meet); the fit aims at that, not straight ahead or out, nor
      // across to the navel, nor drooping past 27 deg as a hanging forearm)
      const fd = !foreDone ? c.match(FORE_DIR_RE) : null;
      if (fd) {
        const dir = foreDirOf(fd[1]); foreDone = true;
        const F = (m: PoseMeasures) => m.fore[s];
        // (a forearm straight ahead or out, real p75 -0.08, fails: the fit takes it in toward the real band; one pointing
        // up past 24 deg is not forward)
        if (dir === 'forward') add('forearm', `forearm ${dir}`, (m) => F(m).fwd >= 0.5 && F(m).out <= -0.08 && F(m).up <= 0.4, (m) => (outside(F(m).fwd, 0.6, 9) + outside(F(m).out, -0.55, -0.22) + outside(F(m).up, -0.4, 0.4) + (m.y[`${s}_wrist` as JointName] < m.y.chest ? 2 * outside(m.side[s], 0.11, 0.22) : 0)) * 100);
        else if (dir === 'up') add('forearm', `forearm ${dir}`, (m) => F(m).up >= 0.5, (m) => outside(F(m).up, 0.65, 9) * 100);
        else if (dir === 'down') add('forearm', `forearm ${dir}`, (m) => F(m).up <= -0.5, (m) => outside(F(m).up, -9, -0.65) * 100);
        else if (dir === 'level') add('forearm', `forearm ${dir}`, (m) => Math.abs(F(m).up) <= 0.35, (m) => outside(F(m).up, -0.25, 0.25) * 100);
        else if (dir === 'across') add('forearm', `forearm ${dir}`, (m) => F(m).out <= -0.4, (m) => outside(F(m).out, -9, -0.5) * 100);
        else add('forearm', `forearm ${dir}`, (m) => F(m).out >= 0.45, (m) => outside(F(m).out, 0.55, 9) * 100);
      }
      // the elbow by the ribs (real: the elbow 0.03-0.09 m out from its shoulder, p90 0.125)
      if (subj === 'elbow' && !elbowInDone && ELBOW_IN_RE.test(c)) { add('elbowIn', c, (m) => m.elbowOut[s] <= 0.125, (m) => outside(m.elbowOut[s], -9, 0.08, 100)); elbowInDone = true; }
      // the hand kept at the body: a few cm off the torso and not out past the hip (real: 4-19 cm, the hand 7-20 cm
      // from the midline, p90 25 cm); "on" / "against" the body: touching
      const nb = subj !== 'elbow' && !nearDone ? c.match(NEAR_BODY_RE) : null;
      // (a hanging arm "lowered beside the body" is the plain hang, not a hand kept at the body)
      const hangLine = /\b(?:lower\w*|hang\w*|drops?|dropping|let|rests?|relax\w*|dangl\w*|fall\w*|straighten\w*)\b/.test(c) && !/\b(?:tuck\w*|bend|bent|forearm)\b/.test(c);
      if (nb && !hangLine && (subj === 'hand' || /\b(?:hand|fist|palm|wrist)\b/.test(c) || /\btuck/.test(nb[0]))) {
        nearDone = true;
        const touch = /^(?:on|against)\b/.test(nb[0]);
        if (touch) add('nearBody', nb[0], (m) => m.handClear[s] <= 0.08 && m.handClear[s] >= -0.03, (m) => outside(m.handClear[s], -0.01, 0.04, 100));
        else add('nearBody', nb[0], (m) => m.handClear[s] >= -0.01 && m.handClear[s] <= 0.19 && m.side[s] <= 0.25, (m) => outside(m.handClear[s], 0.03, 0.17, 100) + outside(m.side[s], -9, 0.2, 100));
      }
    }
    if (subj === 'fore') continue;
    const j: JointName = `${s}_${subj === 'elbow' ? 'elbow' : 'wrist'}` as JointName;
    if (!(subj === 'elbow' ? elbowHeightDone : heightDone)) {
      for (const [re, band] of BANDS) {
        const mm = c.match(re);
        if (!mm) continue;
        if (/shoulder[- ]width|shoulders?\b/.test(mm[0]) && !/height|level|high/.test(mm[0])) continue;
        // "beside the hip", "on the hip" (a hand on the hip): the hip band; "at the side": below
        add(subj === 'elbow' ? 'elbowHeight' : 'height', mm[0], (m) => { const [lo, hi] = band(m); return m.y[j] >= lo && m.y[j] <= hi; }, (m) => { const [lo, hi] = inner(band(m)); return outside(m.y[j], lo, downStroke && subj === 'hand' ? Math.max(lo, (band(m)[0] + band(m)[1]) / 2) : hi, 100); });
        if (subj === 'hand') { endBand = band; endText = mm[0]; if (downStroke) res[res.length - 1].strict = true; }
        if (subj === 'elbow') elbowHeightDone = true; else heightDone = true;
        break;
      }
    }
    if (subj !== 'hand') continue;
    if (!heightDone && /\b(?:at|by|down at|along|beside) (?:the |his |her |their )?(?:side|sides|thigh)\b|\bhang\w*\b|\bdangl\w*\b|\barms? down\b|\bdown by\b/.test(c)) {
      add('height', 'at the side', (m) => m.y[j] <= m.y.hips + 0.05, (m) => outside(m.y[j], -9, m.y.hips + 0.02, 100)); heightDone = true;
    }
    if (!fwdDone && /\b(?:forward|ahead|in front|out front|toward the (?:viewer|camera|front))\b/.test(c) && /\b(?:extend\w*|reach\w*|point\w*|driv\w*|thrust\w*|push\w*|punch\w*|stretch\w*|straighten\w*|jab\w*|stop\w*|ahead of|in front of|out front)\b/.test(c)) {
      add('forward', c, (m) => m.fwd[s] >= (Math.abs(m.lean) > 45 || m.y.hips < 0.6 ? 0.05 : 0.15), (m) => outside(m.fwd[s], (Math.abs(m.lean) > 45 || m.y.hips < 0.6 ? 0.05 : 0.15) + 0.05, 9, 100)); fwdDone = true;
    }
    if (!sideDone && /\bout (?:to the side|wide|sideways)\b|\bout to the (?:left|right)\b|\bsideways\b|\bfl[ai]re\w* (?:out|wide)\b/.test(c)) {
      add('side', c, (m) => m.side[s] >= 0.32, (m) => outside(m.side[s], 0.36, 9, 100)); sideDone = true;
    }
    if (!sideDone && /\bacross (?:the |his |her |their )?(?:body|chest|torso|front)\b/.test(c)) {
      add('across', c, (m) => m.side[s] <= 0.12, (m) => outside(m.side[s], -9, 0.08, 100)); sideDone = true;
    }
    // "ahead of the sternum", "in front of the face": the hand on the body's centre line (within a chest's half width)
    if (!sideDone && (/\b(?:ahead of|in front of|before|centred (?:on|in front of)|centered (?:on|in front of))\b (?:the |his |her |their )?(?:sternum|breastbone|solar plexus|chest|face|nose|chin|mouth|navel|belly|stomach|midline|centre ?line|center ?line)\b/.test(c) || (!!o.front && /\b(?:in front of|ahead of)\b (?:the |his |her |their )?(?:body|torso)\b/.test(c)))) {
      add('centre', c, (m) => m.side[s] <= 0.2, (m) => outside(m.side[s], -9, 0.14, 100)); sideDone = true;
    }
    // front: "in front of the (own) shoulder": the hand on its shoulder's line (a straight-down stroke there stays vertical)
    const shm = o.front && !sideDone ? c.match(/\b(?:in front of|ahead of|straight out from)\b (?:the |his |her |their )?(?:(left|right) )?shoulder\b(?! (?:height|level|high|width))/) : null;
    if (shm && (!shm[1] || shm[1][0] === s)) { add('shoulderLine', c, (m) => m.side[s] >= 0.1 && m.side[s] <= 0.32, (m) => outside(m.side[s], 0.16, 0.26, 100)); sideDone = true; }
    if (/\bbehind (?:the |his |her |their )?(?:back|body|hips)\b/.test(c)) add('behind', c, (m) => m.back[s] <= -0.02, (m) => outside(m.back[s], -9, -0.05, 100));
  }
  // a stroke the words send down (the whole line: "drive the arm forward and diagonally down"): the hand comes down at
  // least 10 cm, and a third of the way by half its path (not across first, then down)
  const sd = t.match(STROKE_DOWN_RE);
  if (sd && !/\bdown (?:at|by|to) (?:the |his |her |their )?sides?\b/.test(t)) {
    add('strokeDown', sd[0], (m) => !!m.stroke?.[s] && m.stroke[s]!.drop >= 0.1 && m.stroke[s]!.half >= 0.3);
    // where the stroke ends (its lowest point inside the named band, 4 cm of slack) and, said straight down, a
    // vertical path (sideways at most a third of the drop, at least 8 cm allowed)
    if (o.end && endBand) {
      const band = endBand;
      add('strokeEnd', endText, (m) => { const k = m.stroke?.[s]; if (!k?.endRef || k.endY === undefined) return false; const [lo, hi] = band({ ...m, y: k.endRef }); return k.endY >= lo - 0.04 && k.endY <= hi + 0.04; });
    }
    if (o.end && STROKE_STRAIGHT_RE.test(t)) add('strokeVertical', 'straight down', (m) => { const k = m.stroke?.[s]; return !!k && k.side0 !== undefined && k.side1 !== undefined && k.drop >= 0.1 && Math.abs(k.side1 - k.side0) <= Math.max(0.08, k.drop / 3); });
  }
  return res;
}

const side2 = (w: string): 'l' | 'r' => (w === 'left' ? 'l' : 'r');

function spineTargets(text: string): FidelityTarget[] {
  const res: FidelityTarget[] = [];
  const t = text.toLowerCase();
  const add = (kind: string, src: string, check: (m: PoseMeasures) => boolean, miss?: (m: PoseMeasures) => number) => res.push({ part: 'spine', kind, text: src, check, ...(miss ? { miss } : {}) });
  const tw = t.match(/\b(?:twist\w*|turn\w*|rotat\w*|swivel\w*|coil\w*)\b[^.;]{0,50}?\b(left|right)\b/);
  // "rotate left until the shoulders are nearly square": a turn back to square, not a twist to the left
  const toSquare = !!tw && /^[^.;]*?\b(?:until|till|to|back to|toward|towards|into)\b[^.;]{0,30}?\bsquare\w*\b/.test(t.slice((tw.index ?? 0) + tw[0].length));
  if (tw && !/\b(?:nearly|almost) square\b|\bsquare\b/.test(tw[0]) && !toSquare) {
    const n = tw[0].match(/(\d{1,2})\s*(?:degrees|deg|°)/);
    const sgn = tw[1] === 'left' ? 1 : -1;
    const want = n ? +n[1] : /\bslight\w*|\ba little\b|\bbit\b/.test(tw[0]) ? 8 : 15;
    const cap = n || /\bslight\w*|\ba little\b|\bbit\b/.test(tw[0]) ? want * 2 + 12 : 90;
    // the fit aims at the named amount (a number: within a fifth of it; "slightly": 5-14 deg; unsized: 12-45 deg)
    const [flo, fhi] = n ? [want - Math.max(4, want * 0.2), want + Math.max(4, want * 0.2)] : /\bslight\w*|\ba little\b|\bbit\b/.test(tw[0]) ? [5, 14] : [12, 45];
    add('twist', tw[0], (m) => m.twist * sgn >= Math.max(4, want * 0.5) && m.twist * sgn <= cap, (m) => outside(m.twist * sgn, flo, fhi));
    if (n || /\bslight\w*|\ba little\b|\bbit\b/.test(tw[0])) res[res.length - 1].strict = true;
  } else if (toSquare || (/\b(?:square|squared|face forward|facing forward)\b/.test(t) && !/\btwist\w*|\bturn\w* (?:left|right)\b/.test(t))) {
    add('square', 'square', (m) => Math.abs(m.twist) <= 15, (m) => outside(Math.abs(m.twist), -1, 8));
  }
  const lf = t.match(new RegExp(`\\b(?:lean\\w*|tilt\\w*|tip\\w*|pitch\\w*|incline\\w*)\\b[^.;]{0,20}?\\bforward\\b(?:[^.;]{0,12}?${NUM})?`));
  const lb = /\b(?:lean\w*|tilt\w*|arch\w*|rock\w*) (?:\w+ )?back\w*\b|\bbackward\b/.test(t);
  if (lf) { const n = lf[1] ? +lf[1] : 12; add('lean', lf[0], (m) => m.lean >= Math.max(4, n * 0.5), (m) => outside(m.lean, lf[1] ? Math.max(6, n * 0.75) : 9, lf[1] ? n + Math.max(5, n * 0.3) : 90)); }
  else if (/\b(?:bow\w*|bend\w* forward|bent forward|fold\w* forward|hunch\w*|stoop\w*|double\w* over|curl\w* forward|hinge\w* forward)\b/.test(t)) add('lean', 'bow', (m) => m.lean >= 12, (m) => outside(m.lean, 16, 90));
  else if (lb) add('leanBack', 'lean back', (m) => m.lean <= -3, (m) => outside(m.lean, -90, -6));
  else if (/\bupright\b|\bstand\w* tall\b|\bstraight back\b|\bvertical\b/.test(t)) {
    // (a lifted, proud chest arches back: "stand tall with the chest thrust forward" is upright up to 18 deg back)
    const proud = /\bproud\w*|\bchest (?:\w+ )?(?:lifted|lift\w*|up|out|high|open\w*|thrust\w*|pushed|puffed|forward)|\b(?:lift|lifts|lifting|open|opens|puff\w*|push\w*|thrust\w*) (?:the |his |her |their )?chest\b|\bshoulders (?:\w+ )?(?:back|open)\b|\barch\w*/.test(t);
    const back = proud ? 18 : 10;
    add('upright', 'upright', (m) => m.lean <= 10 && m.lean >= -back, (m) => outside(m.lean, -back + 4, 6));
  }
  const sl = t.match(/\b(?:lean\w*|tilt\w*|bend\w*|sway\w*) (?:\w+ )?(?:to (?:the |his |her |their )?)?(left|right)\b/);
  if (sl && !tw) { const sgn = sl[1] === 'left' ? 1 : -1; add('sideLean', sl[0], (m) => m.sideLean * sgn >= 3, (m) => outside(m.sideLean * sgn, 5, 90)); }
  return res;
}

function legsTargets(text: string): FidelityTarget[] {
  const out: FidelityTarget[] = [];
  const t = text.toLowerCase();
  const add = (kind: string, src: string, check: (m: PoseMeasures) => boolean) => out.push({ part: 'legs', kind, text: src, check });
  const st = t.match(/\b(left|right) (?:foot|leg)\b[^.;,]{0,40}?\b(forward|ahead|in front|back|behind)\b/) ?? t.match(/\b(?:step\w*|slide\w*) (?:\w+ ){0,4}?(forward|back)\w* (?:with|on) the (left|right)\b/);
  if (st) {
    const [sideW, dir] = st[1] === 'left' || st[1] === 'right' ? [st[1], st[2]] : [st[2], st[1]];
    const sgn = (sideW === 'left' ? 1 : -1) * (/back|behind/.test(dir) ? -1 : 1);
    add('stagger', st[0], (m) => m.stagger * sgn >= 0.14);
  } else if (/\bstagger\w*\b|\blunge\w*\b|\bsplit stance\b|\bfighting stance\b|\bfront foot\b/.test(t)) add('stagger', 'staggered', (m) => Math.abs(m.stagger) >= 0.14);
  if (/\bshoulder[- ]width\b/.test(t)) add('width', 'shoulder-width', (m) => m.width >= 0.24);
  else if (/\bwide\b|\bwider\b|\bstraddle\w*\b|\bfeet (?:far )?apart\b/.test(t)) add('width', 'wide', (m) => m.width >= 0.32);
  else if (/\bfeet together\b|\bheels together\b/.test(t)) add('width', 'together', (m) => m.width <= 0.16);
  const kn = t.match(new RegExp(`\\b(?:flex\\w*|bend\\w*|bent|soften\\w*|sink\\w* into) (?:the |both |his |her |their )?(left|right) knee\\b(?:[^.;,]{0,12}?${NUM})?`)) ?? t.match(new RegExp(`\\b(left|right) knee\\b[^.;,]{0,12}?(?:bent|flexed|bends)(?:[^.;,]{0,12}?${NUM})?`));
  if (kn) {
    const s = side2(kn[1]), o = s === 'l' ? 'r' : 'l';
    const n = kn[2] ? +kn[2] : 20;
    add('knee', kn[0], (m) => m.knee[s] >= Math.max(10, n * 0.6) && m.knee[s] - m.knee[o] >= Math.min(12, n * 0.4));
  } else if (/\b(?:deep (?:knee )?bend|crouch\w*|squat\w*|deeply bent)\b/.test(t)) add('crouch', 'crouch', (m) => (m.knee.l + m.knee.r) / 2 >= 45);
  else if (/\b(?:bend\w*|flex\w*|soften\w*) (?:the |both )?knees\b|\bknees? (?:slightly |softly )?(?:bent|flexed|soft)\b|\bsoft knees\b|\bbent knees\b/.test(t)) add('knees', 'knees bent', (m) => Math.min(m.knee.l, m.knee.r) >= 8);
  else if (/\b(?:straight(?:en)? (?:the )?legs|legs straight|knees? (?:straight|locked)|lock\w* the knees)\b/.test(t)) add('straightLegs', 'legs straight', (m) => Math.max(m.knee.l, m.knee.r) <= 18);
  const lift = t.match(/\b(?:lift\w*|rais\w*|pick\w* up|kick\w*|stomp\w*|draw\w* up|tuck\w*)\b (?:the |his |her |their )?(left|right) (?:knee|foot|leg|heel)\b/);
  if (lift) { const s = side2(lift[1]); add('lift', lift[0], (m) => m.ankleY[s] >= 0.15); }
  if (/\bkneel\w*|\bon (?:one|both|the) knees?\b|\bknelt\b/.test(t)) add('kneel', 'kneel', (m) => Math.min(m.y.l_knee, m.y.r_knee) <= 0.2);
  return out;
}

function weightTargets(text: string, src: TargetPart): FidelityTarget[] {
  const t = text.toLowerCase();
  const w = t.match(/\b(?:weight|shift\w*|lean\w*|transfer\w*|sink\w*|settl\w*|rock\w*|press\w*)\b[^.;,]{0,30}?\b(?:onto|on|to|over|into|toward|towards) (?:the )?(left|right) (?:foot|leg|hip|side|heel)\b/);
  if (w) { const want = w[1] === 'left'; return [{ part: 'weight', kind: 'weight', text: w[0], check: (m) => (want ? m.wL >= 0.58 : m.wL <= 0.42) }]; }
  if (src === 'weight' && /\b(?:even\w*|cent(?:er|re)\w*|balanced|both feet|equally)\b/.test(t)) return [{ part: 'weight', kind: 'weightEven', text: 'even', check: (m) => m.wL >= 0.28 && m.wL <= 0.72 }];
  return [];
}

function headTargets(text: string): FidelityTarget[] {
  const t = text.toLowerCase();
  const res: FidelityTarget[] = [];
  const add = (kind: string, src: string, check: (m: PoseMeasures) => boolean, miss?: (m: PoseMeasures) => number) => res.push({ part: 'head', kind, text: src, check, ...(miss ? { miss } : {}) });
  if (/\blook\w* down\b|\bchin (?:down|dropped|to the chest|lowered|tucked to)\b|\b(?:bow|drop|hang|lower)\w* the head\b|\bhead (?:down|bowed|hung|drops?)\b|\bgaze down\b/.test(t)) add('headDown', 'head down', (m) => m.headPitch <= -8, (m) => outside(m.headPitch, -90, -12));
  else if (/\blook\w* up\b|\bchin (?:up|raised|lifted)\b|\btilt\w* the head back\b|\bhead (?:back|up|tipped back)\b|\bgaze up\b/.test(t)) add('headUp', 'head up', (m) => m.headPitch >= 6, (m) => outside(m.headPitch, 10, 90));
  return res;
}

export interface BeatTargets { beat: number; targets: FidelityTarget[] }

/** The measurable targets of every beat of a script (held parts keep theirs). */
export function scriptTargets(beats: readonly BeatScript[], o: ParseOpts = PARSE_ALL): BeatTargets[] {
  const prev: Partial<Record<TargetPart, FidelityTarget[]>> = {};
  const stance: FidelityTarget[][] = [];
  return beats.map((b, i) => {
    const per: Partial<Record<TargetPart, FidelityTarget[]>> = {};
    const body = (b.body ?? {}) as Record<string, string | undefined>;
    for (const part of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) {
      const text = body[part] ?? '';
      if (!text) { per[part] = prev[part] ?? []; continue; }
      const own = part === 'head' ? headTargets(text) : part === 'spine' ? spineTargets(text) : part === 'legs' ? [...legsTargets(text), ...weightTargets(text, 'legs')] : armTargets(part, text, o);
      // a held line keeps the previous targets unless it names a place of its own ("hold the left arm out for balance":
      // its own targets, none if they are not measurable)
      per[part] = HOLD_RE.test(text) && !own.length && !HOLD_PLACE_RE.test(text.replace(HOLD_RE, '')) ? prev[part] ?? [] : own;
    }
    const ws = weightTargets(b.weightShift ?? '', 'weight');
    // the legs line's weight words, else the weightShift's; held legs keep the stance, not the weight
    const legsW = (per.legs ?? []).filter((x) => x.part === 'weight');
    if (!legsW.length && ws.length) per.legs = [...(per.legs ?? []), ...ws];
    for (const k of Object.keys(per) as TargetPart[]) prev[k] = per[k] ?? [];
    // held legs: keep their stance targets, drop the previous beat's weight (a new weightShift sets it)
    prev.legs = (per.legs ?? []).filter((x) => x.part !== 'weight');
    // a new legs line that names no stance keeps the stance it stood in (unless it stands up / brings the feet back)
    const lt = (body.legs ?? '').toLowerCase();
    if (lt && !HOLD_RE.test(lt) && !per.legs?.some((x) => x.kind === 'stagger' || x.kind === 'width') && !/\b(?:stand\w*|return\w*|together|bring\w*|back to|reset\w*|recover\w*|walk\w*|run\w*|jump\w*|hop\w*|step\w*|squat\w*|kneel\w*|sit\w*|crouch\w*)\b/.test(lt)) {
      const keep = (stance[i - 1] ?? []);
      per.legs = [...(per.legs ?? []), ...keep];
      prev.legs = [...prev.legs, ...keep];
    }
    stance[i] = (prev.legs ?? []).filter((x) => x.kind === 'stagger' || x.kind === 'width');
    return { beat: i, targets: Object.values(per).flat() as FidelityTarget[] };
  });
}

export interface TargetResult { kind: string; part: TargetPart; text: string; ok: boolean }
export function checkTargets(targets: readonly FidelityTarget[], m: PoseMeasures): TargetResult[] {
  return targets.map((t) => ({ kind: t.kind, part: t.part, text: t.text, ok: t.check(m) }));
}

// ---------- per stage ----------
/**
 * The stages a beat's targets are checked at: `decisions` the decision model's own picks (raw.primary), composed into
 * a standing body; `staged` the final decision's picks (after the anchor card and self-correct), composed the same way;
 * `fitted` the staged pose adjusted to the beat's targets (pose-fit.ts, when HUMANOID_POSE_FIT / HUMANOID_TWIST_FIT are on;
 * else the staged pose);
 * `keys` the compiled keys (no overlap lag, no layers, no foot lock); `lag` + the overlap lag; `lively` + the lively
 * layers, secondary motion and hand-to-face windows; `final` the clip as rendered (+ the foot lock and the anatomy
 * projection). The sampled stages take the beat's best frame from its arrival key to the next beat's first key (at
 * most 300 ms after its last key), every 33 ms.
 */
export const FIDELITY_STAGES = ['decisions', 'staged', 'fitted', 'keys', 'lag', 'lively', 'final'] as const;
export type FidelityStage = (typeof FIDELITY_STAGES)[number];
export interface BeatFidelity { beat: number; targets: { part: TargetPart; kind: string; text: string }[]; ok: Record<FidelityStage, boolean[]>; t: number }

function composed(poses: Record<string, string>): { joints: Record<JointName, Euler>; root: RootTransform } {
  const joints = {} as Record<JointName, Euler>;
  for (const j of JOINTS) joints[j] = [0, 0, 0];
  for (const part of Object.keys(PART_JOINTS) as (keyof typeof PART_JOINTS)[]) {
    const pose = getPoseOrDefault(part, poses[part] ?? '');
    for (const j of PART_JOINTS[part]) if (pose.joints[j]) joints[j] = pose.joints[j] as Euler;
  }
  const f = fkFull(joints, { x: 0, y: 0, z: 0, yaw: 0 });
  return { joints, root: { x: 0, y: 0.08 - Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y), z: 0, yaw: 0 } };
}
const without = (clip: HumanoidClip, drop: string[]): HumanoidClip => { const c = { ...clip } as Record<string, unknown>; for (const k of drop) delete c[k]; return c as unknown as HumanoidClip; };

/** Every beat's targets checked at every stage (a generic or anchored clip's decision and its compiled clip). */
export function clipFidelity(d: SequenceDecision, clip: HumanoidClip): BeatFidelity[] {
  const script = d.plan?.script?.beats;
  if (!script) return [];
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  const tg = scriptTargets(script);
  const raw = ((d as { raw?: { primary?: { beats?: { beatIndex: number; poses: Record<string, string> }[] } } }).raw?.primary?.beats) ?? [];
  const layers = ['lagMs', 'lively', 'secondary', 'face', 'footlock'];
  const variants: [FidelityStage, HumanoidClip][] = [['keys', without(clip, layers)], ['lag', without(clip, layers.filter((k) => k !== 'lagMs'))], ['lively', without(clip, ['footlock'])], ['final', clip]];
  const out: BeatFidelity[] = [];
  for (const b of d.beats) {
    const targets = tg[b.beatIndex]?.targets ?? [];
    if (!targets.length) continue;
    const ks = clip.keys.filter((k) => k.beatIndex === b.beatIndex);
    if (!ks.length) continue;
    const hi = ks.findIndex((k) => k.kind === 'hold');
    const arr = hi > 0 ? ks[hi - 1] : ks[ks.length - 1];
    const nextK = clip.keys.find((k) => k.beatIndex > b.beatIndex && k.tMs > arr.tMs);
    const te = Math.min(nextK ? nextK.tMs : clip.durationMs, ks[ks.length - 1].tMs + 300, clip.durationMs);
    const ta = Math.max(0, arr.tMs - 50);
    let stroke: PoseMeasures['stroke'];
    const chk = (j: Partial<Record<JointName, Euler>>, r: RootTransform) => checkTargets(targets, { ...poseMeasures(j, r), ...(stroke ? { stroke } : {}) }).map((x) => x.ok);
    const strokeSides = (['l', 'r'] as const).filter((s) => targets.some((t) => t.kind === 'strokeDown' && t.part === (s === 'l' ? 'left_arm' : 'right_arm')));
    const sideOf = (p: Record<JointName, Vector3>, yawDeg: number, s: 'l' | 'r') => {
      const yaw = (yawDeg * Math.PI) / 180, lfx = Math.cos(yaw), lfz = -Math.sin(yaw);
      const mx = (p.l_shoulder.x + p.r_shoulder.x) / 2, mz = (p.l_shoulder.z + p.r_shoulder.z) / 2;
      return (s === 'l' ? 1 : -1) * ((p[`${s}_wrist`].x - mx) * lfx + (p[`${s}_wrist`].z - mz) * lfz);
    };
    const yOf = (p: Record<JointName, Vector3>) => { const y = {} as Record<JointName, number>; for (const j of JOINTS) y[j] = p[j].y; return y; };
    const pb = d.beats[d.beats.indexOf(b) - 1];
    /** a pose stage's stroke: the drop from the previous beat's pose to this one (no path) */
    const poseStroke = (a?: { joints: Partial<Record<JointName, Euler>>; root: RootTransform }, z?: { joints: Partial<Record<JointName, Euler>>; root: RootTransform }) => {
      if (!strokeSides.length || !a || !z) return undefined;
      const fa = fkFull(a.joints, a.root).pos, fz = fkFull(z.joints, z.root).pos;
      return Object.fromEntries(strokeSides.map((s) => [s, { drop: (fa[`${s}_wrist`].y - fa.hips.y) - (fz[`${s}_wrist`].y - fz.hips.y), half: 0.5, side0: sideOf(fa, a.root.yaw, s), side1: sideOf(fz, z.root.yaw, s), endY: fz[`${s}_wrist`].y, endRef: yOf(fz) }]));
    };
    const st = composed(b.poses as unknown as Record<string, string>);
    const tgPrev = pb ? tg[pb.beatIndex]?.targets ?? [] : [];
    const stPrev = pb ? composed(pb.poses as unknown as Record<string, string>) : undefined;
    const rb = raw.find((x) => x.beatIndex === b.beatIndex), rbPrev = pb ? raw.find((x) => x.beatIndex === pb.beatIndex) : undefined;
    stroke = poseStroke(stPrev, st);
    const ok = { staged: chk(st.joints, st.root) } as Record<FidelityStage, boolean[]>;
    if (rb) { const c = composed(rb.poses); stroke = poseStroke(rbPrev ? composed(rbPrev.poses) : stPrev, c); ok.decisions = chk(c.joints, c.root); } else ok.decisions = ok.staged;
    if (poseFitOn() || twistFitOn()) {
      const fz = { joints: fitPose(st.joints as JointPose, targets).joints, root: st.root };
      stroke = poseStroke(stPrev ? { joints: fitPose(stPrev.joints as JointPose, tgPrev).joints, root: stPrev.root } : undefined, fz);
      ok.fitted = chk(fz.joints, fz.root);
    } else ok.fitted = ok.staged;
    let tBest = ta;
    // a sampled stage's stroke: the move from the previous beat's last key to this beat's arrival (+ 150 ms), every 10 ms
    const kPrev = [...clip.keys].reverse().find((k) => k.tMs < ks[0].tMs && k.beatIndex !== b.beatIndex);
    const sampledStroke = (c: HumanoidClip): PoseMeasures['stroke'] => {
      if (!strokeSides.length || !kPrev) return undefined;
      const t1 = Math.min(clip.durationMs, arr.tMs + 150);
      const fr: Record<JointName, Vector3>[] = [], yaws: number[] = [];
      for (let t = kPrev.tMs; t <= t1; t += 10) { const sm = sampleClip(c, t); fr.push(fkFull(sm.joints, sm.root).pos); yaws.push(sm.root.yaw); }
      return Object.fromEntries(strokeSides.map((s) => {
        const W = `${s}_wrist` as JointName;
        const rel = fr.map((p) => p[W].clone().sub(p.hips));
        // the stroke ends where the hand is lowest
        let iz = 0; for (let i = 1; i < rel.length; i++) if (rel[i].y < rel[iz].y) iz = i;
        const cum = [0]; for (let i = 1; i <= iz; i++) cum.push(cum[i - 1] + rel[i].distanceTo(rel[i - 1]));
        const drop = rel[0].y - rel[iz].y;
        const ih = cum.findIndex((x) => x >= cum[iz] / 2);
        return [s, { drop, half: drop > 1e-3 && ih >= 0 ? (rel[0].y - rel[ih].y) / drop : 0, side0: sideOf(fr[0], yaws[0], s), side1: sideOf(fr[iz], yaws[iz], s), endY: fr[iz][W].y, endRef: yOf(fr[iz]) }];
      }));
    };
    for (const [name, c] of variants) {
      stroke = sampledStroke(c);
      let best: boolean[] = [], bs = -1;
      for (let t = ta; t <= te + 1; t += 33) {
        const s = sampleClip(c, Math.min(t, clip.durationMs));
        const o = chk(s.joints, s.root);
        const sc = o.filter(Boolean).length;
        if (sc > bs) { bs = sc; best = o; if (name === 'final') tBest = t; }
      }
      ok[name] = best;
    }
    out.push({ beat: b.beatIndex, targets: targets.map((t) => ({ part: t.part, kind: t.kind, text: t.text })), ok, t: tBest });
  }
  return out;
}
