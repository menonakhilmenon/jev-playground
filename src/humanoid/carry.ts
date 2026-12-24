// Carrying a load (docs/carry.md): "carry a heavy suitcase", "carry a bucket of water", "carry a heavy box across the
// room", "pick up a box and carry it", "carry groceries in both hands", "lug a sack over your shoulder".
//
// Why: the library has no loaded arm. The router composed the carry from reach_forward (the arm held straight out in
// front), arm_out_side, cross_chest, swing_forward and lean_back / side_bend picks, and the walk swung resting arms
// like an empty-handed walk; a suitcase was a two-handed "box" pick-up, so the figure stood up with both hands in front.
//
// The carry, from the pick-up to the put-down (or the end):
//   - side (suitcase, bucket, bag): the loaded arm hangs straight down at the side, the hand at hip level a little
//     out from the thigh; the trunk leans away from the load, the free arm lifts out for balance; no swing on the
//     loaded arm; slower, shorter steps with more side sway and a pelvic drop.
//   - both (groceries in both hands, two bags): both arms hang loaded a little out from the thighs; no swing.
//   - front (box, crate, basket): the hands at the sides of an implied box at waist-to-chest height, elbows bent and
//     close; the trunk leans back a little to counter it; slower steps.
//   - shoulder (a sack over the shoulder): one hand up at the shoulder holding the sack, the trunk a little forward
//     and away from it.
// The pick-up is a floor reach (floorreach.ts: one hand to a handle beside the foot, both hands to a box's sides) that
// rises into the carry; a held prop is drawn at the hand (props.ts heldLayer, clip.held). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { clampEuler, fkFull, type JointPose } from './skeleton.js';
import { solveArm } from './floorreach.js';

/** false = the old staging (env HUMANOID_CARRY=0). */
export const CARRY_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_CARRY !== '0' };

export type CarryKind = 'side' | 'both' | 'front' | 'shoulder';
export type CarryObject = 'suitcase' | 'bucket' | 'bag' | 'box' | 'basket' | 'sack';
export interface CarrySpec {
  kind: CarryKind;
  object: CarryObject;
  /** The loaded hand (side / shoulder; both / front: 'r', unused). */
  side: 'l' | 'r';
  /** 0 = light, 1 = heavy (lean, step slowing). */
  heavy: number;
}

const CARRY_VERB = /\b(?:carr(?:y|ies|ying|ied)|lug(?:s|ging|ged)?|haul(?:s|ing|ed)?|tot(?:e|es|ing|ed)|heft(?:s|ing|ed)?|hoist(?:s|ing|ed)?|sling(?:s|ing)?|slung|lift(?:s|ing|ed)?|holding|holds?)\b/;
const NOT_CARRY = /\bcarr(?:y|ies|ying|ied) (?:on|out|away|over)\b(?! (?:your|his|her|their|my|the|one|a) shoulder)|\bcarried away\b|\bcarry (?:yourself|himself|herself|themselves)\b|\blift(?:s|ing)? (?:your|his|her|their|the|both|one|a)? ?(?:arms?|hands?|legs?|knees?|feet|foot|head|chin|eyes|leg|weights?|heels?|toes)\b/;
const SHOULDER_RE = /\b(?:over|on(?:to)?|across) (?:your |his |her |their |my |one |the |a )?(?:left |right )?shoulders?\b|\bshoulder(?:s|ing)? (?:a|the|his|her|their|your) (?:sack|bag|log|load)/;
const OBJECTS: [RegExp, CarryObject, CarryKind][] = [
  [/\bsacks?\b|\bsandbags?\b|\bsack of\b/, 'sack', 'shoulder'],
  [/\bsuitcases?\b|\bluggage\b|\bbriefcases?\b|\btoolbox\w*|\bcarry-?on\b|\bduffel\w*|\btravel(?:ling)? bag/, 'suitcase', 'side'],
  [/\bbuckets?\b|\bpails?\b|\bwatering can\b|\bjerry ?cans?\b|\bjugs?\b|\bkettlebells?\b/, 'bucket', 'side'],
  [/\bgrocer\w*|\bshopping\b|\bbags?\b|\btotes?\b(?! (?:a|the|it))/, 'bag', 'side'],
  [/\blaundry\b|\bbaskets?\b|\bhampers?\b/, 'basket', 'front'],
  [/\bbox\w*|\bcrates?\b|\bcartons?\b|\bpackages?\b|\bparcels?\b|\bchest\b(?= of)|\bstack of\b|\bfirewood\b|\blogs?\b/, 'box', 'front'],
];
const HEAVY_RE = /\bheav\w*|\blug\w*|\bhaul\w*|\bstrain\w*|\bstruggl\w*|\blabou?r\w*|\bfull\b|\bof water\b|\bweigh\w*|\bbulky\b|\bhuge\b|\bbig\b|\bsack\b|\bgrocer\w*/;
const BOTH_RE = /\b(?:both|two|each|either) hands?\b|\bin each hand\b|\btwo (?:bags|buckets|suitcases|pails)\b|\bbags\b|\bbuckets\b|\bgrocer\w*/;

/** The carry a prompt (or a beat's words) names, or undefined. */
export function carryOf(text: string, hand?: string): CarrySpec | undefined {
  const s = text.toLowerCase();
  if (!CARRY_VERB.test(s.replace(NOT_CARRY, ' '))) return undefined;
  const hit = OBJECTS.find(([re]) => re.test(s));
  if (!hit) return undefined;
  let [, object, kind] = hit;
  // a verb of carrying names this object (not "lift your arms ... a box nearby")
  if (!/\bcarr|\blug|\bhaul|\btot|\bheft|\bhoist|\bsling|\bslung|\bpick\w* up|\blift\w* (?:a|an|the|it|up)|\bhold\w* (?:a|an|the)/.test(s.replace(NOT_CARRY, ' '))) return undefined;
  if (SHOULDER_RE.test(s)) { kind = 'shoulder'; object = 'sack'; }
  else if (kind === 'side' && BOTH_RE.test(s) && !/\bwith both hands\b/.test(s)) kind = 'both';
  else if (kind === 'side' && /\bwith both hands\b/.test(s) && (object === 'bag' || /\bgrocer/.test(s))) kind = 'both';
  else if (kind === 'shoulder' && /\bin (?:both|his|her|their|your) arms\b|\bin front\b|\bwith both hands\b/.test(s)) kind = 'front';
  const side: 'l' | 'r' = /\bleft (?:hand|arm|shoulder)\b/.test(s) ? 'l' : /\bright (?:hand|arm|shoulder)\b/.test(s) ? 'r' : hand === 'left' ? 'l' : 'r';
  return { kind, object, side, heavy: HEAVY_RE.test(s) ? 1 : 0.5 };
}

interface BeatLike { beatIndex: number; hand?: string; root?: string; poses?: Partial<Record<string, string>> }
interface PlanLike { prompt: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }

export type CarryRole = 'pick' | 'hold' | 'put';
export interface CarryBeat { role: CarryRole; spec: CarrySpec; /** The beat's words name a free-hand gesture (its free arm's pick is kept). */ freeHand: boolean }

/** Words of a pick-up: the hands go down to the load (a "prepares to lift" is not one). */
const PICK_STRONG = /\bbend\w*|\breach\w* (?:down|low)|\bstoop\w*|\bsquat\w*|\bcrouch\w*|\bgrasp\w*|\bgrip\w*|\btakes? (?:a )?hold\b|\btaking hold\b|\bgrab\w*|\bpick\w* (?:\w+ ){0,3}?up\b|\bpick\w* up\b|\bscoop\w*|\bhinge\w*/;
const PICK_LIFT = /\blift\w*|\bhoist\w*|\bheav(?:e|es|ing)\b|\bheft\w*|\bbrac\w* to lift/;
const NOT_PICK = /\bprepar\w*|\bgets? ready|\bready to\b|\blooks? (?:down )?at\b(?![^.;]*\b(?:bend|reach|grasp|grip))/;
/** Words of a put-down / release. */
const PUT_W = /\b(?:sets?|setting|puts?|putting|places?|placing|lowers?|lowering|drops?|dropping|dumps?|deposits?|rests?|resting)\b[^.;]{0,40}?\b(?:down|floor|ground|it|the (?:box|suitcase|bucket|bag|bags|sack|basket|load|crate|groceries))\b|\blets? go\b|\breleas\w*|\bunload\w*|\bshrugs? (?:it|the sack) off/;
/** Free-hand gestures the carry keeps (the free arm's own pick). */
const FREE_HAND_RE = /\bwav\w*|\bpoint\w*|\bwip\w* (?:the |his |her |their |your )?(?:brow|forehead|sweat)|\bknock\w*|\bopens? the door|\bscratch\w*|\bcheck\w* (?:the |his |her |their |a )?(?:watch|phone)|\bshields? (?:the |his |her |their )?eyes/;

const wordsOf = (d: { plan: PlanLike }, b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();

/**
 * The carry beats of a decision: the pick-up beat (a stay beat whose words take hold of the load before any carrying
 * beat), every beat after it holding the load, and the beat that puts it down (then nothing). A carry prompt with no
 * pick-up beat holds the load from the first beat. Pure.
 */
export function carryBeatsOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): Map<number, CarryBeat> {
  const out = new Map<number, CarryBeat>();
  if (!CARRY_STAGING.on) return out;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const hand = beats.map((b) => b.hand ?? d.plan.script?.beats[b.beatIndex]?.dominantHand).find((h) => h === 'left' || h === 'right');
  const spec0 = carryOf(d.prompt ?? '', hand);
  if (!spec0) return out;
  const ws = beats.map((b) => wordsOf(d, b));
  // the loaded side the beats name when the prompt does not ("heaves the sack up onto the left shoulder")
  const named = /\b(?:left|right) (?:hand|arm|shoulder|leg|side)\b/.test(d.prompt.toLowerCase()) ? undefined : ws.map((w) => /\b(left|right) (?:hand|arm|shoulder)\b/.exec(w)?.[1]).find(Boolean);
  const spec: CarrySpec = named ? { ...spec0, side: named === 'left' ? 'l' : 'r' } : spec0;
  // the pick-up: the first stay beat (before a stepping one) that takes hold of the load; else one that lifts it from
  // a crouch / squat / lean pick
  let pick = -1;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i], w = ws[i];
    if ((b.root ?? 'stay') !== 'stay') break;
    if (NOT_PICK.test(w) && !PICK_STRONG.test(w.replace(NOT_PICK, ' '))) continue;
    const lowPick = /^(?:crouch|squat|kneel\w*|c_.*)$/.test(b.poses?.legs ?? '') || /^(?:lean_forward|bow|slump)$/.test(b.poses?.spine ?? '');
    if (PICK_STRONG.test(w) || (PICK_LIFT.test(w) && lowPick)) { pick = i; break; }
  }
  // else the first stay beat that lifts / heaves the load ("heaves the sack up onto the shoulder")
  if (pick < 0) for (let i = 0; i < beats.length; i++) {
    if ((beats[i].root ?? 'stay') !== 'stay') break;
    if (PICK_LIFT.test(ws[i]) && !NOT_PICK.test(ws[i])) {
      // a low beat just before it is the grasp ("gathers it low" on a crouch, then "heaves it up"): the lift rises
      const p = beats[i - 1]?.poses;
      pick = i > 0 && (/^(?:crouch|squat|c_.*)$/.test(p?.legs ?? '') || (/^(?:lean_forward|bow)$/.test(p?.spine ?? '') && /reach/.test(`${p?.left_arm} ${p?.right_arm}`))) ? i - 1 : i;
      break;
    }
  }
  let on = pick < 0;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i], w = ws[i];
    if (i === pick) { out.set(b.beatIndex, { role: 'pick', spec, freeHand: false }); on = true; continue; }
    if (!on) continue;
    if (i > Math.max(0, pick) && PUT_W.test(w) && !(i === pick + 1 && PICK_LIFT.test(w) && !/\bdown\b|\bfloor|\bground/.test(w))) {
      out.set(b.beatIndex, { role: 'put', spec, freeHand: false });
      on = false;
      continue;
    }
    out.set(b.beatIndex, { role: 'hold', spec, freeHand: FREE_HAND_RE.test(w) });
  }
  return out;
}

/** Words of a beat that carries the load somewhere (its root steps). */
const CARRY_WALK_RE = /\b(?:carr(?:y|ies|ying)|walks?|walking|steps?|stepping|trudg\w*|haul\w*|lug\w*|heads?|moves?|shuffl\w*|stagger\w*|tot(?:e|es|ing)|brings?|lumber\w*|plod\w*)\b[^.;]{0,40}?\b(?:forward|across|ahead|along|toward|towards|steps?|the room|away|off|through|over to|onward)\b/;
const CARRY_STOP_RE = /\b(?:paus\w*|stops?|halts?|stands? still|waits?|catch\w* (?:a |his |her |their )?breath|shifts? (?:the |his |her |their )?grip|adjusts?)\b/;
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const STEPS_RE = /\b(\d|one|two|three|four|five|six|seven|eight)\b(?: \w+){0,2} steps?\b/;

/**
 * The roots of a carry follow its words: a holding beat that carries the load across the room / forward on a stay
 * root walks (the script wrote "lifts the box and carries it across the room in four heavy steps" on a stay beat and
 * put its steps on "sets the box down"), and a put-down on a stepping root sets it down on the spot. Pure.
 */
export function carryRootDecision<T extends { prompt: string; plan: PlanLike; beats: readonly (BeatLike & { root: string; steps?: number })[] }>(d: T): T {
  const info = carryBeatsOf(d);
  if (!info.size) return d;
  let changed = false;
  const beats = d.beats.map((b) => {
    const c = info.get(b.beatIndex);
    if (!c) return b;
    const w = wordsOf(d, b);
    if (c.role === 'hold' && (b.root ?? 'stay') === 'stay' && CARRY_WALK_RE.test(w) && !CARRY_STOP_RE.test(w)) {
      changed = true;
      const n = STEPS_RE.exec(w)?.[1];
      return { ...b, root: 'step_forward', steps: b.steps ?? (n ? Math.max(2, Math.min(8, NUM[n] ?? Number(n))) : 4) };
    }
    if (c.role === 'put' && (b.root ?? '').startsWith('step_') && !CARRY_WALK_RE.test(w.replace(PUT_W, ' '))) {
      changed = true;
      const { steps: _s, ...rest } = b;
      return { ...rest, root: 'stay' };
    }
    return b;
  });
  return changed ? { ...d, beats } : d;
}

/** Parts a carry beat drives (self-correct keeps them: a re-pick of reach_forward / lean_back is not the carry). */
export function carryParts(c: CarryBeat): ('spine' | 'left_arm' | 'right_arm')[] {
  if (c.role !== 'hold') return [];
  const loaded = loadedSides(c.spec);
  const arms = (['l', 'r'] as const).filter((s) => loaded.includes(s) || !c.freeHand).map((s) => (s === 'l' ? 'left_arm' : 'right_arm') as 'left_arm' | 'right_arm');
  return ['spine', ...arms];
}

/** The hands holding the load. */
export function loadedSides(c: CarrySpec): ('l' | 'r')[] {
  return c.kind === 'side' || c.kind === 'shoulder' ? [c.side] : ['l', 'r'];
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);

/** Posture numbers (deg / m) at heavy = 1 (light loads scale the lean and the free arm by ~0.6). */
export const CARRY = {
  /** side: lateral trunk lean away from the load; the loaded arm's angle out from vertical; free arm abduction. */
  sideLean: 9, hangOut: 11, freeAbd: 15,
  /** a bucket hangs further out (it clears the leg). */
  bucketOut: 15,
  /** both: arms out from vertical. */
  bothOut: 10,
  /** front: back lean; the box's hand points (from the pelvis: up, forward, half width). */
  backLean: 9, boxUp: 0.2, boxFwd: 0.32, boxHalf: 0.2,
  /** shoulder: forward lean, lean away from the sack. */
  shoulderFwd: 5, shoulderLean: 6,
} as const;

function setArm(j: JointPose, s: 'l' | 'r', arm: Partial<Record<JointName, Euler>>): void {
  for (const n of ['shoulder', 'elbow', 'wrist'] as const) {
    const jn = `${s}_${n}` as JointName;
    if (arm[jn]) j[jn] = arm[jn] as Euler;
  }
}

/** The trunk's frontal / sagittal tilt (deg: + = toward the right / forward), the sum of the pelvis, spine and chest. */
const tiltOf = (j: JointPose) => ({ roll: j.hips[2] + j.spine[2] + j.chest[2], pitch: j.hips[0] + j.spine[0] + j.chest[0] });

/**
 * A straight arm hanging `outDeg` out from the world vertical (the load pulls it plumb whatever the trunk's lean), the
 * hand at the side with the palm toward the thigh (closed on a handle).
 */
function hangArm(j: JointPose, s: 'l' | 'r', outDeg: number): void {
  const k = k_(s);
  const { roll, pitch } = tiltOf(j);
  const sh = `${s}_shoulder` as JointName, el = `${s}_elbow` as JointName;
  // (+z abducts the left arm, -z the right: the world angle is the trunk roll plus the shoulder's)
  j[sh] = clampEuler(sh, [-pitch - 2, 0, k * outDeg - roll]);
  j[el] = clampEuler(el, [-4, 0, 0]);
  j[`${s}_wrist` as JointName] = [0, 0, 0];
}

/** The free arm out to the side for balance (`abd` deg from the world vertical, the elbow a little bent). */
function freeArm(j: JointPose, s: 'l' | 'r', abd: number): void {
  const k = k_(s);
  const { roll, pitch } = tiltOf(j);
  const sh = `${s}_shoulder` as JointName, el = `${s}_elbow` as JointName;
  j[sh] = clampEuler(sh, [-pitch - 4, 0, k * abd - roll]);
  j[el] = clampEuler(el, [-14, 0, 0]);
  j[`${s}_wrist` as JointName] = [0, 0, 0];
}

/** The arm on a hand target, the swivel chosen by `score` (lower is better) among solutions that reach it. */
function solveArmBy(j: JointPose, t: Parameters<typeof solveArm>[2], swivels: number[], score: (f: ReturnType<typeof fkFull>) => number): void {
  let best: { arm: Partial<Record<JointName, Euler>>; v: number } | undefined;
  for (const sw of swivels) {
    const r = solveArm(j, ZERO, t, [sw]);
    const v = score(fkFull({ ...j, ...r.arm } as JointPose, ZERO)) + r.err * 50 + Math.max(0, r.clash) * 100;
    if (!best || v < best.v) best = { arm: r.arm, v };
  }
  setArm(j, t.side, best!.arm);
}

/**
 * The carry posture on a beat's target (its legs and head kept): the trunk lean and the arms of the carry kind. The
 * free arm of a side / shoulder carry keeps its pick when `keepFree` (a gesture the words name). Pure.
 */
export function carryHoldPose(target: JointPose, c: CarrySpec, keepFree = false): JointPose {
  const j = { ...target } as JointPose;
  const h = 0.6 + 0.4 * c.heavy;
  const set = (jn: JointName, v: Euler) => { j[jn] = clampEuler(jn, v); };
  // the trunk: the pose's own lean / twist / side bend replaced by the carry's (the router's lean_back / side_bend /
  // slump for "a heavy load" folded or tipped it the wrong way)
  for (const n of ['hips', 'spine', 'chest'] as const) set(n, [0, j[n][1] * 0.5, 0]);
  const free = c.side === 'l' ? 'r' : 'l';
  if (c.kind === 'side') {
    // lean away from the load (+z leans toward the character's right: a load in the right hand leans left, -z)
    const lean = k_(c.side) * CARRY.sideLean * h;
    set('hips', [0, j.hips[1], 0.2 * lean]);
    set('spine', [1, j.spine[1], 0.45 * lean]);
    set('chest', [1, j.chest[1], 0.35 * lean]);
    // the head stays near level: it tilts back toward the load
    set('neck', [j.neck[0], j.neck[1], -0.35 * lean]);
    set('head', [j.head[0], j.head[1], -0.25 * lean]);
    hangArm(j, c.side, c.object === 'bucket' ? CARRY.bucketOut : CARRY.hangOut);
    if (!keepFree) freeArm(j, free, CARRY.freeAbd * h);
  } else if (c.kind === 'both') {
    set('spine', [2, j.spine[1], 0]);
    set('chest', [1, j.chest[1], 0]);
    hangArm(j, 'l', CARRY.bothOut);
    hangArm(j, 'r', CARRY.bothOut);
  } else if (c.kind === 'front') {
    // lean back against the load in front (the pelvis over the feet, the trunk behind it)
    const back = -CARRY.backLean * h;
    set('hips', [0.25 * back, j.hips[1], 0]);
    set('spine', [0.45 * back, j.spine[1], 0]);
    set('chest', [0.3 * back, j.chest[1], 0]);
    set('neck', [j.neck[0] - 0.3 * back, j.neck[1], 0]);
    const f = fkFull(j, ZERO);
    const hips = f.pos.hips;
    const fw = V(0, 0, 1).applyQuaternion(f.rot.hips);
    fw.y = 0; fw.normalize();
    for (const s of ['l', 'r'] as const) {
      const k = k_(s);
      // the palms on the box's sides, low (under its centre: the fingers forward and curled under)
      const point = hips.clone().addScaledVector(fw, CARRY.boxFwd).add(V(k * CARRY.boxHalf, CARRY.boxUp, 0));
      // (the elbows down and in by the ribs, not flared)
      solveArmBy(j, { side: s, point, at: 'palm', fingers: V(-k * 0.15, -0.35, 1), palm: V(-k, 0.35, 0) }, [-100, -90, -80, -70, -60, -40], (g) => Math.abs(g.pos[`${s}_elbow`].x - g.pos[`${s}_shoulder`].x) * 10 + g.pos[`${s}_elbow`].y);
    }
  } else {
    // shoulder: a little forward under the sack and away from it; the hand up at the shoulder holding it
    const lean = k_(c.side) * CARRY.shoulderLean * h;
    set('hips', [0.3 * CARRY.shoulderFwd, j.hips[1], 0.2 * lean]);
    set('spine', [0.4 * CARRY.shoulderFwd, j.spine[1], 0.45 * lean]);
    set('chest', [0.3 * CARRY.shoulderFwd, j.chest[1], 0.35 * lean]);
    set('neck', [j.neck[0], j.neck[1], -0.4 * lean]);
    const f = fkFull(j, ZERO);
    const s = c.side, k = k_(s);
    const up = V(0, 1, 0).applyQuaternion(f.rot.chest), fw = V(0, 0, 1).applyQuaternion(f.rot.chest);
    // the palm on the sack's neck at the front of the shoulder, the elbow down in front of the chest
    const point = f.pos[`${s}_shoulder`].clone().addScaledVector(up, 0.05).addScaledVector(fw, 0.1).add(V(-k * 0.04, 0, 0));
    solveArmBy(j, { side: s, point, at: 'palm', fingers: V(0, 0.3, -1), palm: V(0, -0.6, -0.8) }, [-120, -100, -80, -60, -40, -20, 0, 20], (g) => g.pos[`${s}_elbow`].y * 3 + Math.abs(g.pos[`${s}_elbow`].x - g.pos[`${s}_shoulder`].x) * 2);
    if (!keepFree) freeArm(j, free, CARRY.freeAbd * 0.6 * h);
  }
  return j;
}

/** Gait options of a carrying walk. */
export interface CarryGait {
  /** Step time / stride scale (slower, shorter steps). */
  stepK: number; strideK: number;
  /** Pelvis side sway (m) and roll (deg, the pelvic drop on the swing side). */
  swayM: number; rollDeg: number;
  /** Arm swing scale of the free arm(s); loaded arms do not swing. */
  freeSwing: number;
}

export function carryGait(c: CarrySpec): CarryGait {
  const h = c.heavy;
  if (c.kind === 'side') return { stepK: 1.12 + 0.13 * h, strideK: 0.86 - 0.08 * h, swayM: 0.032 + 0.01 * h, rollDeg: 5 + 2 * h, freeSwing: 0.45 };
  if (c.kind === 'both') return { stepK: 1.12 + 0.13 * h, strideK: 0.86 - 0.08 * h, swayM: 0.03 + 0.008 * h, rollDeg: 4.5 + 1.5 * h, freeSwing: 0 };
  if (c.kind === 'front') return { stepK: 1.12 + 0.15 * h, strideK: 0.84 - 0.1 * h, swayM: 0.03 + 0.01 * h, rollDeg: 4 + 2 * h, freeSwing: 0 };
  return { stepK: 1.12 + 0.13 * h, strideK: 0.86 - 0.08 * h, swayM: 0.03 + 0.01 * h, rollDeg: 4.5 + 2 * h, freeSwing: 0.5 };
}

/** Held instruments (instrument.ts: drawn on the body's instrument frame / in the hand, props.ts). */
export type InstrumentObject = 'guitar' | 'violin' | 'bow' | 'trumpet' | 'stick';
/** A held prop of the clip (props.ts heldLayer): drawn at the hand(s) from t0 to t1 (ms; -1 = to the end). A phone ('palm') and a book ('open', handlook.ts) are in the hand(s) throughout; the book is shown only while it is up (t0..t1). */
/** Tool work's held props (tool.ts): a shaft tool in both hands (side = the top hand), an oar per hand, the shovel's load. */
export type ToolObject = 'broom' | 'mop' | 'rake' | 'shovel' | 'roller' | 'oar' | 'dirt';
/** Gym props (gym.ts): a dumbbell per hand, a barbell through both grips. */
export type GymObject = 'dumbbell' | 'barbell';
/** Table-task props (table.ts): a fork / knife / spoon / ladle / pen in the hand, a cup / mug / glass. */
export type TableObject = 'fork' | 'knife' | 'spoon' | 'ladle' | 'pen' | 'cup' | 'mug' | 'glass';
/** Swung implements and a disc (swing.ts): a bat / club / racket in the butt hand ('swing'), a frisbee ('disc': in the hand to t1, then on its flight). */
export type SwingHeldObject = 'bat' | 'club' | 'racket' | 'frisbee';
export interface ClipHeld { object: CarryObject | 'phone' | 'book' | InstrumentObject | ToolObject | GroomObject | GymObject | TableObject | SwingHeldObject | ChoreObject | 'vacuum' | 'hammer' | 'chef_knife' | 'handsaw' | 'pole' | 'rod' | 'bow' | 'arrow' | 'quiver' | 'ball' | 'key' | 'peace' | 'point' | 'jacket' | 'foil' | 'laces' | 'binoculars' | 'camera' | 'baby' | 'gamepad' | 'cart' | 'stroller' | 'dog' | 'hoop' | 'whiteboard' | 'marker' | 'baton' | 'musicstand' | 'cards' | 'magictable' | 'wand' | 'rabbit' | 'coin' | 'vanity' | 'handmirror' | 'lipstick' | 'mascara' | 'makeupbrush'; kind: CarryKind | 'palm' | 'open' | 'call' | 'selfie' | 'peace' | 'point' | InstrumentObject | 'shaft' | 'oar' | 'dirt' | 'groom' | 'hat_on' | 'hat_off' | 'ball' | GymObject | 'table' | 'swing' | 'disc' | 'key' | 'chore' | 'handtool' | 'fishbow' | 'jacket' | 'fence' | 'mlb' | 'stroll'; side: 'l' | 'r'; t0: number; t1: number; /** A ball (ball.ts): its type, radius and its centre's path (world, [tMs, x, y, z]); shown from t0. */ ball?: BallPathLike; /** Taken from / put back on a rack (gym.ts back squat): only shown while held. */ racked?: boolean; /** The shirt (chores.ts fold, props.ts ClothLike). */ cloth?: { path: [number, ...number[]][]; lay: number[]; to: number[]; first: 'l' | 'r' }; /** A watering can's pours and the soil height (chores.ts water). */ pour?: { on: [number, number][]; floor: number }; /** A rod / bow / arrow / quiver's records (fishbow.ts, props.ts FishBowHeldLike: world, absolute ms). */ fb?: Record<string, unknown>; /** The jacket's cloth points per sample (jugyoga.ts, props.ts JacketLike: [tMs, x, y, z, ...] world). */ jacket?: { path: number[][] }; /** The laces' / the binoculars' points per sample (mlb.ts, props.ts MlbPropLike: [tMs, x, y, z, ...] world). */ mlb?: { path: number[][] }; /** A cart / a stroller / a dog walked (stroll.ts, props.ts StrollPropLike: [tMs, points x, y, z ..., scalars] world; the scenery's spots [x, z, yaw, kind]). */ stroll?: { kind: 'cart' | 'stroller' | 'dog'; np: number; path: number[][]; spots: number[][] } }
/** A chore's hand prop (chores.ts, props.ts CHORE_HELD). */
export type ChoreObject = 'plate' | 'sponge' | 'iron' | 'can' | 'shirt';
/** A ball's drawn path (ball.ts, props.ts): the ball type, radius (m) and its centre per time (world). */
export interface BallPathLike { type: string; r: number; path: [number, number, number, number][] }
/** A grooming prop (groom.ts): in the hand, or a hat on the head / by its brim. */
export type GroomObject = 'toothbrush' | 'comb' | 'hairbrush' | 'hat';
