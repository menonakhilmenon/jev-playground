// Script fidelity (docs/gen-bench.md "Script fidelity"): does a beat's pose do what the script's body lines say?
// Node and browser safe.
//
// Targets: each beat's body lines (head, spine, left_arm, right_arm, legs) and weightShift are read for instructions
// that can be measured on a pose: an elbow's or a knee's angle, a straight arm, a hand's (or an elbow's) height band
// against the body's own joints, a hand forward / out to the side / across the body / behind the back, a trunk twist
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
import { JOINTS, type BeatScript, type Euler, type HumanoidClip, type JointName, type RootTransform, type SequenceDecision } from '../types.js';
import { COM_WEIGHTS } from './beats.js';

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
  ankleY: { l: number; r: number };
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
  };
}

// ---------- targets ----------
export type TargetPart = 'head' | 'spine' | 'left_arm' | 'right_arm' | 'legs' | 'weight';
export interface FidelityTarget { part: TargetPart; kind: string; text: string; check: (m: PoseMeasures) => boolean }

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
const NUM = '(?:about |roughly |around |approximately |nearly |almost |~)?(\\d{1,3})\\s*(?:degrees|deg|°)';

function clauses(s: string): string[] {
  return s.toLowerCase().split(/[,;.]|\band\b|\bthen\b|\bwhile\b|\bwith\b/).map((x) => x.trim()).filter(Boolean);
}

function armTargets(part: 'left_arm' | 'right_arm', text: string): FidelityTarget[] {
  const s = part === 'left_arm' ? 'l' : 'r';
  const out: FidelityTarget[] = [];
  const t = text.toLowerCase();
  const add = (kind: string, src: string, check: (m: PoseMeasures) => boolean) => out.push({ part, kind, text: src, check });
  // elbow angle
  const em = t.match(new RegExp(`\\belbows?\\b[^.;,]{0,20}?${NUM}`)) ?? t.match(new RegExp(`${NUM}[^.;,]{0,12}?\\belbow`));
  if (em) {
    const n = +em[1];
    if (n >= 10 && n <= 170) add('elbow', em[0], (m) => Math.abs(m.elbow[s] - n) <= 25);
  } else if (/\b(?:nearly|almost|mostly) (?:straight|straighten\w*)\b/.test(t)) add('straight', 'nearly straight', (m) => m.elbow[s] <= 40);
  else if (/\b(?:straighten\w*|straight arm|arm straight|fully extend\w*|lock\w* the elbow|elbow (?:locked|straight))\b/.test(t)) add('straight', 'straight', (m) => m.elbow[s] <= 30);
  else if (/\b(?:bend|bent|fold\w*|flex\w*) (?:the |at the )?elbow\b|\belbow (?:bent|bends|folded|sharply)\b/.test(t)) add('bent', 'elbow bent', (m) => m.elbow[s] >= 45);
  let heightDone = false, elbowHeightDone = false, fwdDone = false, sideDone = false;
  for (const c of clauses(t)) {
    const subj = /\bupper arm\b|\belbows?\b/.test(c) && !/\b(?:hand|fist|palm|fingers?|fingertips|wrist|knuckles)\b/.test(c) ? 'elbow' : /\bforearm\b/.test(c) && !/\b(?:hand|fist|palm|fingers?|wrist)\b/.test(c) ? 'fore' : 'hand';
    if (subj === 'fore') continue;
    const j: JointName = `${s}_${subj === 'elbow' ? 'elbow' : 'wrist'}` as JointName;
    if (!(subj === 'elbow' ? elbowHeightDone : heightDone)) {
      for (const [re, band] of BANDS) {
        const mm = c.match(re);
        if (!mm) continue;
        if (/shoulder[- ]width|shoulders?\b/.test(mm[0]) && !/height|level|high/.test(mm[0])) continue;
        // "beside the hip", "on the hip" (a hand on the hip): the hip band; "at the side": below
        add(subj === 'elbow' ? 'elbowHeight' : 'height', mm[0], (m) => { const [lo, hi] = band(m); return m.y[j] >= lo && m.y[j] <= hi; });
        if (subj === 'elbow') elbowHeightDone = true; else heightDone = true;
        break;
      }
    }
    if (subj !== 'hand') continue;
    if (!heightDone && /\b(?:at|by|down at|along|beside) (?:the |his |her |their )?(?:side|sides|thigh)\b|\bhang\w*\b|\bdangl\w*\b|\barms? down\b|\bdown by\b/.test(c)) {
      add('height', 'at the side', (m) => m.y[j] <= m.y.hips + 0.05); heightDone = true;
    }
    if (!fwdDone && /\b(?:forward|ahead|in front|out front|toward the (?:viewer|camera|front))\b/.test(c) && /\b(?:extend\w*|reach\w*|point\w*|driv\w*|thrust\w*|push\w*|punch\w*|stretch\w*|straighten\w*|jab\w*|stop\w*|ahead of|in front of|out front)\b/.test(c)) {
      add('forward', c, (m) => m.fwd[s] >= (Math.abs(m.lean) > 45 || m.y.hips < 0.6 ? 0.05 : 0.15)); fwdDone = true;
    }
    if (!sideDone && /\bout (?:to the side|wide|sideways)\b|\bout to the (?:left|right)\b|\bsideways\b|\bfl[ai]re\w* (?:out|wide)\b/.test(c)) {
      add('side', c, (m) => m.side[s] >= 0.32); sideDone = true;
    }
    if (!sideDone && /\bacross (?:the |his |her |their )?(?:body|chest|torso|front)\b/.test(c)) {
      add('across', c, (m) => m.side[s] <= 0.12); sideDone = true;
    }
    if (/\bbehind (?:the |his |her |their )?(?:back|body|hips)\b/.test(c)) add('behind', c, (m) => m.back[s] <= -0.02);
  }
  return out;
}

const side2 = (w: string): 'l' | 'r' => (w === 'left' ? 'l' : 'r');

function spineTargets(text: string): FidelityTarget[] {
  const out: FidelityTarget[] = [];
  const t = text.toLowerCase();
  const add = (kind: string, src: string, check: (m: PoseMeasures) => boolean) => out.push({ part: 'spine', kind, text: src, check });
  const tw = t.match(/\b(?:twist\w*|turn\w*|rotat\w*|swivel\w*|coil\w*)\b[^.;]{0,50}?\b(left|right)\b/);
  if (tw && !/\b(?:nearly|almost) square\b|\bsquare\b/.test(tw[0])) {
    const n = tw[0].match(/(\d{1,2})\s*(?:degrees|deg|°)/);
    const sgn = tw[1] === 'left' ? 1 : -1;
    const want = n ? +n[1] : /\bslight\w*|\ba little\b|\bbit\b/.test(tw[0]) ? 8 : 15;
    const cap = n || /\bslight\w*|\ba little\b|\bbit\b/.test(tw[0]) ? want * 2 + 12 : 90;
    add('twist', tw[0], (m) => m.twist * sgn >= Math.max(4, want * 0.5) && m.twist * sgn <= cap);
  } else if (/\b(?:square|squared|face forward|facing forward)\b/.test(t) && !/\btwist\w*|\bturn\w* (?:left|right)\b/.test(t)) {
    add('square', 'square', (m) => Math.abs(m.twist) <= 15);
  }
  const lf = t.match(new RegExp(`\\b(?:lean\\w*|tilt\\w*|tip\\w*|pitch\\w*|incline\\w*)\\b[^.;]{0,20}?\\bforward\\b(?:[^.;]{0,12}?${NUM})?`));
  const lb = /\b(?:lean\w*|tilt\w*|arch\w*|rock\w*) (?:\w+ )?back\w*\b|\bbackward\b/.test(t);
  if (lf) { const n = lf[1] ? +lf[1] : 12; add('lean', lf[0], (m) => m.lean >= Math.max(4, n * 0.5)); }
  else if (/\b(?:bow\w*|bend\w* forward|bent forward|fold\w* forward|hunch\w*|stoop\w*|double\w* over|curl\w* forward|hinge\w* forward)\b/.test(t)) add('lean', 'bow', (m) => m.lean >= 12);
  else if (lb) add('leanBack', 'lean back', (m) => m.lean <= -3);
  else if (/\bupright\b|\bstand\w* tall\b|\bstraight back\b|\bvertical\b/.test(t)) add('upright', 'upright', (m) => Math.abs(m.lean) <= 10);
  const sl = t.match(/\b(?:lean\w*|tilt\w*|bend\w*|sway\w*) (?:\w+ )?(?:to (?:the |his |her |their )?)?(left|right)\b/);
  if (sl && !tw) { const sgn = sl[1] === 'left' ? 1 : -1; add('sideLean', sl[0], (m) => m.sideLean * sgn >= 3); }
  return out;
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
  const out: FidelityTarget[] = [];
  const add = (kind: string, src: string, check: (m: PoseMeasures) => boolean) => out.push({ part: 'head', kind, text: src, check });
  if (/\blook\w* down\b|\bchin (?:down|dropped|to the chest|lowered|tucked to)\b|\b(?:bow|drop|hang|lower)\w* the head\b|\bhead (?:down|bowed|hung|drops?)\b|\bgaze down\b/.test(t)) add('headDown', 'head down', (m) => m.headPitch <= -8);
  else if (/\blook\w* up\b|\bchin (?:up|raised|lifted)\b|\btilt\w* the head back\b|\bhead (?:back|up|tipped back)\b|\bgaze up\b/.test(t)) add('headUp', 'head up', (m) => m.headPitch >= 6);
  return out;
}

export interface BeatTargets { beat: number; targets: FidelityTarget[] }

/** The measurable targets of every beat of a script (held parts keep theirs). */
export function scriptTargets(beats: readonly BeatScript[]): BeatTargets[] {
  const prev: Partial<Record<TargetPart, FidelityTarget[]>> = {};
  const stance: FidelityTarget[][] = [];
  return beats.map((b, i) => {
    const per: Partial<Record<TargetPart, FidelityTarget[]>> = {};
    const body = (b.body ?? {}) as Record<string, string | undefined>;
    for (const part of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) {
      const text = body[part] ?? '';
      if (!text || HOLD_RE.test(text)) { per[part] = prev[part] ?? []; continue; }
      per[part] = part === 'head' ? headTargets(text) : part === 'spine' ? spineTargets(text) : part === 'legs' ? [...legsTargets(text), ...weightTargets(text, 'legs')] : armTargets(part, text);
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
 * `keys` the compiled keys (no overlap lag, no layers, no foot lock); `lag` + the overlap lag; `lively` + the lively
 * layers, secondary motion and hand-to-face windows; `final` the clip as rendered (+ the foot lock and the anatomy
 * projection). The sampled stages take the beat's best frame from its arrival key to the next beat's first key (at
 * most 300 ms after its last key), every 33 ms.
 */
export const FIDELITY_STAGES = ['decisions', 'staged', 'keys', 'lag', 'lively', 'final'] as const;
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
    const chk = (j: Partial<Record<JointName, Euler>>, r: RootTransform) => checkTargets(targets, poseMeasures(j, r)).map((x) => x.ok);
    const st = composed(b.poses as unknown as Record<string, string>);
    const rb = raw.find((x) => x.beatIndex === b.beatIndex);
    const ok = { staged: chk(st.joints, st.root) } as Record<FidelityStage, boolean[]>;
    if (rb) { const c = composed(rb.poses); ok.decisions = chk(c.joints, c.root); } else ok.decisions = ok.staged;
    let tBest = ta;
    for (const [name, c] of variants) {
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
