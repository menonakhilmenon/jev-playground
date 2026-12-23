// Effortful pushes and pulls (docs/push.md): a beat whose words push something heavy (a door, a stalled car, a wall)
// or pull on something (a rope, tug of war, a stuck drawer) is staged as the effort, not a pose to move into and hold.
//
// Why: there is no push / pull in the library. The router composed lean_forward (a trunk bend over upright legs) with
// point_forward / reach_forward arms (straight, unmoving) and whatever legs it liked (stand_wide, crouch, a deep lunge),
// and for a pull cross_chest (arms folded) or swing_back / hand_on_hip arms: nothing pushed against or pulled on,
// no body line, no effort over time (audit 2026-12-23 and docs/push.md: 0/30 fine).
//
// The staged effort works on a parameter model of the body (both feet's contacts and heel lift, the pelvis position
// and drop, the trunk pitch, the hand points, the gaze point), solved per frame: legs by two-bone IK onto the planted
// feet (gait.solveLeg), arms onto the hand points (floorreach.solveArm, the palm on a vertical plane for a push, a
// fist on a rope / a handle for a pull). The body is set into a staggered stance (one foot steps back), then each pulse
// drives: a push leans the straight line from the back heel through the head further forward while the hands, at
// chest / shoulder height on the plane, go from bent elbows to near straight and the plane (the door, the car) gives a
// little; between pulses the feet shuffle up behind it. A pull leans back with bent knees and the weight on the heels,
// the arms extended to the rope / handle, then pulls in (elbows bend, the trunk goes further back); a rope is re-gripped
// forward, a tug of war steps back, a drawer opens toward the body. The run ends standing (the back foot steps up, the
// arms come down). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName, Tempo } from './types.js';
import { fkFull, groundOffset, type JointPose } from './skeleton.js';
import { ankleFrom, solveLeg } from './gait.js';
import { lookAt, solveArm, type HandTarget } from './floorreach.js';
import { slerpEuler } from './motionlib/adapt.js';

/** false = the old staging (the beat's picks moved into and held; env HUMANOID_EFFORT=0). */
export const EFFORT_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_EFFORT !== '0' };

export type EffortKind = 'push' | 'rope' | 'tug' | 'drawer';
export interface EffortBeat {
  kind: EffortKind;
  /** set: into the stance, hands on (a brace); drive: the effort pulses; hold: keeps the stance, straining. */
  role: 'set' | 'drive' | 'hold';
  /** First / last beat of the run (the first steps into the stance, the last stands up out of it). */
  first: boolean;
  last: boolean;
  /** Hand height (m above the floor): a door at the shoulders, a car's boot lower; a drawer's / door's handle. */
  height: number;
  /** The foot in front. */
  lead: 'l' | 'r';
  /** Hands on (a drawer may be one-handed). */
  hands: ('l' | 'r')[];
  /** A stuck drawer / lid: a small failed tug first. */
  stuck: boolean;
}

// ---------- words ----------
const PUSH_V = /\b(?:push(?:es|ed|ing)?|shov(?:e|es|ed|ing)|heav(?:e|es|ed|ing) (?:against|into|on))\b/;
const NOT_PUSH = /\bpush[- ]?ups?\b|\bpush(?:es|ed|ing)? (?:off|up|out|away from|through (?:the )?crowd|(?:\w+ )?(?:him|her|them|your|my)sel(?:f|ves))\b|\b(?:push|shov)\w* (?:\w+ ){0,3}?(?:buttons?|hair|glasses|sleeves?|stroller|pram|shopping (?:cart|trolley)|wheelchair|swing|pedals?|keys?|doorbell|bell|plate|food|papers?)\b/;
const PULL_V = /\b(?:pull(?:s|ed|ing)?|haul(?:s|ed|ing)?|tug(?:s|ged|ging)?|yank(?:s|ed|ing)?|heav(?:e|es|ed|ing))\b/;
const NOT_PULL = /\bpull[- ]?ups?\b|\bpull(?:s|ed|ing)? (?:up|out|on|off|over|in(?:to)?|(?:a |the |his |her |their |my |your )?(?:face|faces|phone|wallet|card|sword|gun|chair|hood|hair|sleeve|muscle|weeds?|trigger|curtain|blanket|plug|tooth|leg|hamstring)|(?:him|her|them|your|my)sel(?:f|ves))\b|\bpulls? (?:a |the )?(?:ahead|away|back from)\b|\btug(?:s|ged|ging)? (?:at|on) (?:the |his |her |their |a )?(?:sleeve|collar|ear|hair|shirt|hem)/;
const ROPE_RE = /\brope\b|\bcable\b|\bchain\b|\bline\b|\bhawser\b/;
const TUG_RE = /\btug[- ]of[- ]war\b/;
const DRAWER_RE = /\bdrawers?\b|\bhandle\b|\blever\b|\blid\b/;
const DOOR_RE = /\b(?:door|gate)\b/;
const CAR_RE = /\b(?:car|truck|van|vehicle|cart|wagon|sled|wheelbarrow|boat|piano|fridge|couch|sofa|wardrobe|cabinet|crate|box|boulder|rock|stone|block|bench|table)\b/;
const WALL_RE = /\b(?:wall|door|gate|boulder)\b/;
const OPEN_DRAWER_RE = /\b(?:open(?:s|ed|ing)?|work(?:s|ing)? (?:open|loose)|yank|jerk)\b[^.;]{0,30}\b(?:drawers?|lid)\b/;
/** Effort-run words (a set-up / brace / hold beat of the push or pull). */
const RUN_RE = /\bbrac\w*|\bgrip\w*|\bgrasp\w*|\bgrab\w*|\btakes? (?:a )?hold\b|\bhold of\b|\bsquares? up\b|\bplants?\b|\blean\w* (?:in|into|back|against|forward)\b|\bstrain\w*|\bdigs? in\b|\bsets? (?:a |the |his |her |their )?(?:wide |low |firm |staggered )?(?:stance|feet|footing|grip)|\bsets? (?:up )?to\b|\bsets? up\b|\breach\w* (?:forward )?(?:to|for|and) (?:grip|grasp|take|grab|hold)|\bhands? (?:on|against)\b|\bpalms? (?:on|against|flat)|\breset\w*|\bgather\w* (?:the )?rope|\bheav(?:e|es|ed|ing)\b|\block\w* (?:into|in)\b|\bdrive\w*|\bforce\w*|\bwork\w* (?:at|the)\b|\bgives? (?:it |one |a )?(?:final |last |hard |big |another )?(?:push|shove|pull|tug|heave|yank)/;
const DRIVE_RE = /\bpush\w*|\bshov\w*|\bpull\w*|\bhaul\w*|\btug\w*|\byank\w*|\bheav(?:e|es|ed|ing)\b|\bdrive\w*|\bstrain\w*|\bforce\w*|\bopen\w*|\bjerk\w*|\bkeeps? (?:pushing|pulling)|\bgives? (?:it |one |a )?(?:final |last |hard |big |another )?(?:push|shove|pull|tug|heave|yank)/;
const RELEASE_RE = /\blets? (?:it |the \w+ )?go\b|\breleas\w*|\bsteps? (?:back|away)\b(?![^.;]{0,15}\b(?:and|while) (?:pull|haul|tug|heav))|\brelax\w*|\bstraighten\w*|\beases? (?:upright|back up|off)|\bstands? (?:up|tall|back)|\bcatch\w* (?:his |her |their |a |one's )?breath|\bshak\w* (?:out|off)|\bwip\w*|\bdusts?\b|\bbrush\w* off|\bnods?\b|\bsmil\w*|\bcheer\w*|\bcelebrat\w*|\bwalks? (?:through|in|away)|\bsteps? (?:through|inside|in)\b|\bpeers? (?:in|inside)|\blooks? (?:in|inside|into)|\bexhal\w*|\bsighs?\b|\bdrops? (?:the |his |her |their )?(?:arms|hands|rope)|\blowers? (?:the |his |her |their )?(?:arms|hands)|\bfinish\w*|\brests?\b|\bstops?\b/;

/** The effort a text names, or undefined. */
export function effortKindOf(text: string): EffortKind | undefined {
  const s = text.toLowerCase();
  if (TUG_RE.test(s)) return 'tug';
  const pull = PULL_V.test(s.replace(NOT_PULL, ' ')) || OPEN_DRAWER_RE.test(s);
  const push = PUSH_V.test(s.replace(NOT_PUSH, ' '));
  if (pull && !push) {
    if (DRAWER_RE.test(s) || DOOR_RE.test(s)) return 'drawer';
    if (ROPE_RE.test(s)) return 'rope';
    return undefined;
  }
  if (push) return 'push';
  return undefined;
}

interface BeatLike { beatIndex: number; hand?: string; root?: string }
interface PlanLike { prompt: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }

/**
 * The effort beats of a decision: in a push / pull prompt, the run of beats from the first whose words set up, brace,
 * grip or name the effort to the last that drives or holds it (a beat that lets go / steps back / relaxes ends it).
 */
export function effortBeatsOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): Map<number, EffortBeat> {
  const out = new Map<number, EffortBeat>();
  const prompt = (d.prompt ?? '').toLowerCase();
  const kind = effortKindOf(prompt);
  if (!kind) return out;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();
  const ctx = `${prompt} ${beats.map(words).join(' ')}`;
  const height = kind === 'push' ? (CAR_RE.test(prompt) && !WALL_RE.test(prompt) ? 1.02 : 1.3) : kind === 'drawer' ? (DOOR_RE.test(prompt) && !DRAWER_RE.test(prompt) ? 0.98 : 0.74) : 0.98;
  const stuck = kind === 'drawer' && /\b(?:stuck|heavy|stiff|jammed|swollen)\b/.test(ctx);
  const oneHand = kind === 'drawer' && /\b(?:one|a single|(?:his|her|their|the) (?:left|right)) hand\b/.test(ctx) && !/\bboth hands\b/.test(ctx);
  const dom: 'l' | 'r' = /\bleft hand\b/.test(ctx) ? 'l' : 'r';
  const lead: 'l' | 'r' = 'l';
  let started = false, ended = false, driven = false;
  const run: { b: BeatLike; role: EffortBeat['role'] }[] = [];
  for (const b of beats) {
    if (ended) break;
    const w = words(b);
    const names = !!effortKindOf(w) || (kind === 'drawer' && /\bdrawer|\bhandle/.test(w)) || ((kind === 'rope' || kind === 'tug') && /\brope\b/.test(w));
    const drive = DRIVE_RE.test(w.replace(NOT_PUSH, ' ').replace(NOT_PULL, ' ')) && !RELEASE_RE.test(w);
    const inRun = names || RUN_RE.test(w);
    if (started && (RELEASE_RE.test(w) && !drive)) { ended = true; break; }
    if (b.root && (b.root.startsWith('turn_') || b.root === 'hop')) { if (started) ended = true; continue; }
    if (!inRun && !drive) { if (started) ended = true; continue; }
    started = true;
    const role: EffortBeat['role'] = drive ? 'drive' : driven ? 'hold' : 'set';
    if (drive) driven = true;
    run.push({ b, role });
  }
  if (!driven) {
    // a run that only braces: its last beat drives (the prompt pushes / pulls)
    if (!run.length) return out;
    run[run.length - 1].role = 'drive';
  }
  run.forEach((r, i) => out.set(r.b.beatIndex, { kind, role: r.role, first: i === 0, last: i === run.length - 1, height, lead, hands: oneHand ? [dom] : ['l', 'r'], stuck }));
  return out;
}

/** Parts the effort drives (self-correct keeps them). */
export function effortParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- the body model ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const FRAME_MS = 1000 / 30;
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const UPPER: JointName[] = ['hips', 'spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];

/** A foot's flat-foot ankle contact (character frame of the run: x = left, z = forward) and heel lift (deg, pivots on the toe). */
export interface FootP { x: number; z: number; heel: number }
/** The effort body's parameters (character frame of the run's start). */
export interface EffortP {
  feet: { l: FootP; r: FootP };
  /** Pelvis (root) position and its drop below standing (m). */
  px: number; pz: number; drop: number;
  /** Trunk pitch (deg, + = forward). */
  pitch: number;
  /** Hand (palm) points. */
  hands: { l: Vector3; r: Vector3 };
  /** 0 = the arms at rest, 1 = on the hand points. */
  arms: number;
  look: Vector3;
}

const cloneP = (p: EffortP): EffortP => ({ ...p, feet: { l: { ...p.feet.l }, r: { ...p.feet.r } }, hands: { l: p.hands.l.clone(), r: p.hands.r.clone() }, look: p.look.clone() });

/** Grip orientation of a hand on the effort's target (left-hand convention; right mirrored by k). */
function gripOf(kind: EffortKind, side: 'l' | 'r', point: Vector3): HandTarget {
  const k = side === 'l' ? 1 : -1;
  switch (kind) {
    case 'push': return { side, point, at: 'palm', fingers: V(-k * 0.25, 1, 0.1), palm: V(0, -0.1, 1) };
    case 'drawer': return { side, point, at: 'palm', fingers: V(-k * 0.1, -0.55, 0.85), palm: V(-k * 0.2, -1, -0.1) };
    default: return { side, point, at: 'palm', fingers: V(-k * 0.55, -0.35, 0.75), palm: V(-k * 0.75, -0.6, 0) };
  }
}

/** The pose of the parameters: trunk pitched, legs on the feet, arms on the hand points (blended from rest), the head on the gaze point. */
export function effortPose(P: EffortP, rest: JointPose, kind: EffortKind, hands: ('l' | 'r')[], lift: { l: number; r: number } = { l: 0, r: 0 }): JointPose {
  const j = { ...rest } as JointPose;
  const p = P.pitch;
  // a push keeps the trunk a straight line (the pelvis tips, the spine follows a little); a pull leans back the same way
  j.hips = [0.6 * p, 0, 0]; j.spine = [0.25 * p, 0, 0]; j.chest = [0.15 * p, 0, 0];
  const g0 = groundOffset(rest, ZERO);
  const root = { x: P.px, y: g0 - P.drop, z: P.pz, yaw: 0 };
  for (const s of ['l', 'r'] as const) {
    const a = ankleFrom({ x: P.feet[s].x, z: P.feet[s].z, yaw: 0 }, P.feet[s].heel);
    const pos = a.pos.clone();
    pos.y += lift[s];
    solveLeg(j, root, s, pos, a.q);
  }
  if (P.arms > 0.001) {
    for (const s of hands) {
      const r = solveArm(j, root, gripOf(kind, s, P.hands[s]), [-20, 0, 20, 40]);
      for (const n of ARMS) if (n.startsWith(s)) j[n] = P.arms >= 0.999 ? (r.arm[n] as Euler) : slerpEuler(rest[n], r.arm[n] as Euler, P.arms);
    }
  }
  Object.assign(j, lookAt(j, root, P.look));
  return j;
}

/** Shoulder (world, character frame) of the parameters' trunk. */
function shoulderOf(P: EffortP, rest: JointPose, s: 'l' | 'r'): Vector3 {
  const j = effortPose({ ...P, arms: 0 }, rest, 'push', []);
  return fkFull(j, { x: P.px, y: groundOffset(rest, ZERO) - P.drop, z: P.pz, yaw: 0 }).pos[`${s}_shoulder`].clone();
}

/** The push body line: the pelvis slid so the line from the back ankle through the head leans `deg` forward. */
function placeLean(P: EffortP, rest: JointPose, back: 'l' | 'r', deg: number): void {
  P.pitch = deg;
  for (let it = 0; it < 4; it++) {
    const j = effortPose({ ...P, arms: 0 }, rest, 'push', []);
    const f = fkFull(j, { x: P.px, y: groundOffset(rest, ZERO) - P.drop, z: P.pz, yaw: 0 });
    const a = f.pos[`${back}_ankle`], h = f.pos.head;
    const want = a.z + (h.y - a.y) * Math.tan((deg * Math.PI) / 180);
    P.pz += 0.8 * (want - h.z);
  }
}

/** A hand point at distance d from the shoulder, at height y (x fixed): forward of the shoulder. */
function reachZ(sh: Vector3, x: number, y: number, d: number): number {
  const r2 = d * d - (x - sh.x) ** 2 - (y - sh.y) ** 2;
  return sh.z + Math.sqrt(Math.max(0.02, r2));
}

interface Seg { dur: number; to: EffortP; feet?: { l?: [number, number]; r?: [number, number] }; arms?: [number, number] }

export interface EffortFrame { t: number; joints: JointPose; base: { x: number; z: number; yaw: number } }
/** The run so far: its frame, the body's parameters at the end of the last beat (spent = at the end of a pulse, not set). */
export interface EffortState { kind: EffortKind; base0: { x: number; z: number; yaw: number }; P: EffortP; back: 'l' | 'r'; hands: ('l' | 'r')[]; spent: boolean }
export interface EffortPlan { frames: EffortFrame[]; durationMs: number; state?: EffortState; endBase: { x: number; z: number; yaw: number }; swings: { foot: 'l' | 'r'; t0: number; t1: number }[] }

const TEMPO_K: Record<string, number> = { snappy: 0.85, normal: 1, slow: 1.2 };

/** Push / pull numbers per kind. */
const K = {
  push: { stagger: 0.55, drop: 0.06, lean0: 17, lean1: 24, d0: 0.42, d1: 0.56 },
  car: { stagger: 0.6, drop: 0.07, lean0: 24, lean1: 31, d0: 0.44, d1: 0.57 },
  rope: { stagger: 0.45, drop: 0.13, pitch0: -10, pitch1: -24, d1: 0.6 },
  drawer: { stagger: 0.22, drop: 0.16, pitch0: 30, pitch1: 14, d1: 0.55, open: 0.42 },
};

/**
 * Plans an effort beat's frames from the current pose (`fromJ`, standing on `base`) or the run's state so far.
 * `ms` = the beat's time (move + hold). Pure.
 */
export function planEffort(eb0: EffortBeat, fromJ: JointPose, base: { x: number; z: number; yaw: number }, rest: JointPose, ms: number, tempo: Tempo | string, prev?: EffortState): EffortPlan {
  const tk = TEMPO_K[tempo] ?? 1;
  // a drawer opens once: a second pulling beat holds it open
  const eb: EffortBeat = eb0.kind === 'drawer' && prev?.spent && eb0.role === 'drive' ? { ...eb0, role: 'hold' } : eb0;
  const kind = eb.kind;
  const front = eb.lead, back: 'l' | 'r' = front === 'l' ? 'r' : 'l';
  const hands = prev?.hands ?? eb.hands;
  const base0 = prev?.base0 ?? base;
  const segs: Seg[] = [];
  let P: EffortP;
  const car = kind === 'push' && eb.height < 1.2;
  const pk = car ? K.car : K.push;
  /** The configuration of a pulse's start / end relative to the current feet (the stance is translation-invariant). */
  const startP = (F: EffortP): EffortP => {
    const Q = cloneP(F);
    Q.arms = 1;
    Q.feet.l.heel = 0; Q.feet.r.heel = 0;
    if (kind === 'push') {
      Q.drop = pk.drop;
      Q.feet[back].heel = 0;
      placeLean(Q, rest, back, pk.lean0);
    } else if (kind === 'drawer') {
      Q.drop = K.drawer.drop; Q.pitch = K.drawer.pitch0;
      Q.pz = Q.feet[back].z + 0.45 * (Q.feet[front].z - Q.feet[back].z) - 0.04;
    } else {
      Q.drop = K.rope.drop; Q.pitch = K.rope.pitch0;
      Q.pz = Q.feet[back].z + 0.42 * (Q.feet[front].z - Q.feet[back].z);
    }
    Q.px = (Q.feet.l.x + Q.feet.r.x) / 2;
    return Q;
  };
  const handsAt = (Q: EffortP, d: number, plane?: number): void => {
    for (const s of ['l', 'r'] as const) {
      const sh = shoulderOf(Q, rest, s);
      const k = s === 'l' ? 1 : -1;
      if (kind === 'push') {
        const x = k * (car ? 0.24 : 0.2), y = eb.height;
        Q.hands[s] = V(x, y, plane ?? reachZ(sh, x, y, d));
      } else if (kind === 'drawer') {
        // the drawer front just ahead of the front toes (the hips back and the trunk forward reach it)
        const x = hands.length === 1 ? k * 0.12 : k * 0.15, y = eb.height;
        Q.hands[s] = V(x, y, plane ?? Q.feet[front].z + 0.17 + 0.3);
      } else {
        // a rope along the midline: the front foot's hand ahead
        const x = k * 0.035, y = eb.height + (s === front ? 0.02 : 0);
        const z0 = plane ?? reachZ(shoulderOf(Q, rest, front), x, y, d);
        Q.hands[s] = V(x, y, z0 - (s === front ? 0 : 0.14));
      }
    }
    Q.look = kind === 'push' ? V(0, eb.height + 0.15, Q.hands.l.z + 1.5) : kind === 'drawer' ? V(0, eb.height, Q.hands.l.z + 0.1) : V(0, eb.height, Q.hands[front].z + 2);
  };
  // ---- the set: into the staggered stance, hands on ----
  if (!prev) {
    const g = groundOffset(fromJ, ZERO), g0 = groundOffset(rest, ZERO);
    const f = fkFull(fromJ, { ...ZERO, y: g });
    const P0: EffortP = {
      feet: { l: { x: f.pos.l_ankle.x, z: f.pos.l_ankle.z, heel: 0 }, r: { x: f.pos.r_ankle.x, z: f.pos.r_ankle.z, heel: 0 } },
      px: 0, pz: 0, drop: Math.max(0, g0 - g), pitch: 0, hands: { l: V(0.25, 0.9, 0), r: V(-0.25, 0.9, 0) }, arms: 0, look: V(0, 1.5, 2),
    };
    P = P0;
    const S = cloneP(P0);
    const st = kind === 'push' ? pk.stagger : kind === 'drawer' ? K.drawer.stagger : K.rope.stagger;
    // the lead foot stays; the other steps back (a little wider for balance)
    S.feet[front] = { x: (front === 'l' ? 1 : -1) * 0.11, z: P0.feet[front].z, heel: 0 };
    S.feet[back] = { x: (back === 'l' ? 1 : -1) * 0.12, z: P0.feet[front].z - st, heel: 0 };
    let Q = startP(S);
    if (kind === 'push') handsAt(Q, pk.d0);
    else handsAt(Q, kind === 'drawer' ? K.drawer.d1 : K.rope.d1);
    const setMs = Math.round(Math.min(1300, Math.max(900, 0.45 * ms)) * tk);
    segs.push({ dur: setMs, to: Q, feet: { [back]: [0.05, 0.55] }, arms: [0.3, 1] });
    if (eb.role === 'set' || eb.role === 'hold') {
      // the brace: a breath of preload (a little more lean, the knees settle)
      const B = cloneP(Q);
      if (kind === 'push') { placeLean(B, rest, back, pk.lean0 + 2); B.hands = Q.hands; }
      else B.drop += 0.015;
      segs.push({ dur: Math.max(300, ms - setMs), to: B });
    }
  } else P = cloneP(prev.P);
  // ---- the drive: pulses ----
  const pulses = (rem: number) => Math.max(1, Math.min(3, Math.round(rem / ((kind === 'push' ? 1900 : 1400) * tk))));
  const cur = () => (segs.length ? segs[segs.length - 1].to : P);
  if (eb.role === 'drive') {
    const used = segs.reduce((a, s) => a + s.dur, 0);
    const n = kind === 'drawer' ? 1 : pulses(ms - used);
    for (let i = 0; i < n; i++) {
      let A = cloneP(cur());
      if (i > 0 || (prev?.spent && kind !== 'drawer')) {
        // re-gather: the feet shuffle up behind the push / step back with the tug; the arms re-bend / reach again
        const R = startP(A);
        if (kind === 'push') {
          const plane = A.hands.l.z;
          // the stance comes up under the hands so the elbows are bent again at the plane
          const probe = cloneP(R); handsAt(probe, pk.d0);
          const dz = plane - probe.hands.l.z;
          for (const s of ['l', 'r'] as const) R.feet[s] = { ...R.feet[s], z: A.feet[s].z + dz, heel: 0 };
          const R2 = startP(R);
          handsAt(R2, pk.d0, plane);
          segs.push({ dur: Math.round(1100 * tk), to: R2, feet: { [back]: [0.05, 0.5], [front]: [0.45, 0.95] } });
        } else if (kind === 'tug') {
          for (const s of ['l', 'r'] as const) R.feet[s] = { ...R.feet[s], z: A.feet[s].z - 0.24 };
          const R2 = startP(R);
          handsAt(R2, K.rope.d1);
          segs.push({ dur: Math.round(900 * tk), to: R2, feet: { [back]: [0.05, 0.5], [front]: [0.45, 0.95] } });
        } else {
          const R2 = startP(R);
          handsAt(R2, K.rope.d1);
          segs.push({ dur: Math.round(650 * tk), to: R2 });
        }
        A = cloneP(cur());
      }
      if (kind === 'drawer' && eb.stuck) {
        // the stuck drawer: a sharp small tug that does not give, then the full pull
        const J = cloneP(A);
        J.pitch = A.pitch - 6; J.pz -= 0.03;
        for (const s of hands) J.hands[s] = A.hands[s].clone().add(V(0, 0, -0.03));
        segs.push({ dur: Math.round(320 * tk), to: J });
        segs.push({ dur: Math.round(380 * tk), to: cloneP(A) });
      }
      const D = cloneP(A);
      if (kind === 'push') {
        D.feet[back].heel = 22;
        placeLean(D, rest, back, pk.lean1);
        handsAt(D, pk.d1);
      } else if (kind === 'drawer') {
        D.pitch = K.drawer.pitch1; D.pz = A.pz - 0.02; D.drop = A.drop + 0.02;
        for (const s of hands) D.hands[s] = A.hands[s].clone().add(V(0, 0, -K.drawer.open));
        D.look = D.hands.l.clone().add(V(0, -0.2, 0.2));
      } else {
        D.pitch = K.rope.pitch1; D.pz = A.pz - 0.07; D.drop = A.drop + 0.03;
        if (kind === 'tug') D.feet[front].heel = -8;
        // the hands come in to the belly
        const zIn = D.pz + 0.15;
        D.hands[front] = V(A.hands[front].x, eb.height - 0.02, zIn);
        D.hands[back] = V(A.hands[back].x, eb.height - 0.04, zIn - 0.13);
      }
      segs.push({ dur: Math.round((kind === 'push' ? 1150 : kind === 'drawer' ? 1100 : 900) * tk), to: D });
      // straining at the end of the pulse
      segs.push({ dur: Math.round(280 * tk), to: cloneP(D) });
    }
  }
  const used = segs.reduce((a, s) => a + s.dur, 0);
  // a held beat (or a drive's spare time) keeps the effort on
  if (eb.role === 'hold' && prev) segs.push({ dur: Math.max(400, ms - used), to: cloneP(cur()) });
  else if (eb.role === 'drive' && ms - used > 300 && !eb.last) segs.push({ dur: Math.min(800, ms - used), to: cloneP(cur()) });
  // ---- the end of the run: let go, the back foot steps up beside the front, standing ----
  if (eb.last) {
    const A = cloneP(cur());
    const E = cloneP(A);
    const fz = A.feet[front].z;
    E.feet[front] = { ...A.feet[front], heel: 0 };
    E.feet[back] = { x: (back === 'l' ? 1 : -1) * 0.124, z: fz, heel: 0 };
    E.feet[front].x = (front === 'l' ? 1 : -1) * 0.124;
    E.px = 0; E.pz = fz + 0.014; E.drop = 0; E.pitch = 0; E.arms = 0;
    E.look = V(0, 1.5, fz + 2);
    segs.push({ dur: Math.round(300 * tk), to: cloneP(A) });
    segs.push({ dur: Math.round(1000 * tk), to: E, feet: { [back]: [0.2, 0.75] }, arms: [0, 0.7] });
  }
  // ---- frames ----
  const frames: EffortFrame[] = [];
  const swings: EffortPlan['swings'] = [];
  let t = 0;
  let A = P;
  const toWorld = (lx: number, lz: number) => {
    const r = (base0.yaw * Math.PI) / 180;
    return { x: base0.x + lx * Math.cos(r) + lz * Math.sin(r), z: base0.z - lx * Math.sin(r) + lz * Math.cos(r), yaw: base0.yaw };
  };
  segs.forEach((sg, si) => {
    const B = sg.to;
    const n = Math.max(1, Math.round(sg.dur / FRAME_MS));
    for (const s of ['l', 'r'] as const) { const w = sg.feet?.[s]; if (w) swings.push({ foot: s, t0: Math.round(t + w[0] * sg.dur), t1: Math.round(t + w[1] * sg.dur) }); }
    for (let i = 1; i <= n; i++) {
      const uL = i / n;
      const u = ss(uL);
      const Q = cloneP(B);
      const lift = { l: 0, r: 0 };
      for (const s of ['l', 'r'] as const) {
        const w = sg.feet?.[s];
        // a stepping foot lifts before it travels and comes down onto its spot from above
        const fu = w ? ss(clamp01((uL - w[0]) / (w[1] - w[0]) / 0.7 - 0.15 / 0.7)) : u;
        Q.feet[s] = { x: lerp(A.feet[s].x, B.feet[s].x, fu), z: lerp(A.feet[s].z, B.feet[s].z, fu), heel: lerp(A.feet[s].heel, B.feet[s].heel, w ? ss(clamp01(uL / w[1])) : u) };
        if (w) {
          const lu = clamp01((uL - w[0]) / (w[1] - w[0]));
          lift[s] = (Math.hypot(B.feet[s].x - A.feet[s].x, B.feet[s].z - A.feet[s].z) > 0.01 ? 0.07 : 0) * Math.sin(Math.PI * lu) ** 0.7;
        }
      }
      // the pelvis travels with the feet (midway between their progress: never ahead of the foot it stands over)
      const fuOf = (s: 'l' | 'r') => { const w = sg.feet?.[s]; return w ? ss(clamp01((uL - w[0]) / (w[1] - w[0]) / 0.7 - 0.15 / 0.7)) : u; };
      const bu = sg.feet ? (fuOf('l') + fuOf('r')) / 2 : u;
      Q.px = lerp(A.px, B.px, bu); Q.pz = lerp(A.pz, B.pz, bu); Q.drop = lerp(A.drop, B.drop, u); Q.pitch = lerp(A.pitch, B.pitch, bu);
      // while a foot is in the air the pelvis moves over the other
      for (const s of ['l', 'r'] as const) if (lift[s] > 0) Q.px += 0.5 * (Q.feet[s === 'l' ? 'r' : 'l'].x - Q.px) * Math.sin(Math.PI * clamp01((uL - sg.feet![s]![0]) / (sg.feet![s]![1] - sg.feet![s]![0])));
      const au = sg.arms ? ss(clamp01((uL - sg.arms[0]) / (sg.arms[1] - sg.arms[0]))) : u;
      Q.arms = lerp(A.arms, B.arms, au);
      for (const s of ['l', 'r'] as const) Q.hands[s] = A.hands[s].clone().lerp(B.hands[s], au);
      Q.look = A.look.clone().lerp(B.look, u);
      let j = effortPose(Q, rest, kind, hands, lift);
      if (si === 0 && !prev) {
        // out of the current pose: the upper body blends from where it was
        const w = ss(uL);
        const j2 = { ...j } as JointPose;
        // (not the pelvis: the legs are solved under it)
        for (const nm of UPPER) if (nm !== 'hips') j2[nm] = slerpEuler(fromJ[nm], j[nm], w);
        j = j2;
      }
      if (si === segs.length - 1 && eb.last && i === n) for (const nm of UPPER) if (nm !== 'hips') j[nm] = [...rest[nm]] as Euler;
      frames.push({ t: Math.round(t + (sg.dur * i) / n), joints: j, base: toWorld(Q.px, Q.pz) });
    }
    t += sg.dur;
    A = B;
  });
  const endP = segs.length ? segs[segs.length - 1].to : P;
  const endBase = toWorld(endP.px, endP.pz);
  return { frames, durationMs: Math.round(t), endBase, swings, ...(eb.last ? {} : { state: { kind, base0, P: endP, back, hands, spent: eb.role === 'drive' || !!prev?.spent } }) };
}
