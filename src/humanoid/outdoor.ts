// Outdoor props held up and carried (docs/outdoor.md): "open an umbrella in the rain" (and "walk with an umbrella",
// "hold an umbrella"), "fly a kite" (and "fly a kite in the park"), "build a snowman" (and "make a snowman") and
// "text while walking" (handlook.ts textWalkOf: its texting taken onto a walk) are staged for the whole clip, solved
// per frame, with the props drawn from their own rows (outdoorprops.ts: an umbrella whose runner slides up its shaft
// and whose canopy opens, with rain; a kite on a line from a reel; a snow field, a snowball that grows as it rolls,
// the middle and the head, the stick arms and the carrot; a phone in both hands with the thumbs tapping).
//
// Why (audit 1225 batch 1, out/audit-1225/notes.md; out/outdoor/before seeds 8201-8206): no module knew these words.
// The umbrella was a look down at the hands, then both arms straight up (a cheer); the kite stood with the arms low
// or one arm out at chest height (no line, no kite, the wrists never above 1.1 m); the snowman was a half squat with
// the hands at the knees, an arm pointing up (no ball rolled, nothing stacked; foot_sliding failed); the texting walk
// walked with the head bowed but the hands at the waist (no phone).
//
// Rides on handtool.ts's run, as stroll.ts and walkstyle.ts do: handToolRunOf asks outdoorOf after the walking-style
// words and handToolRoutine hands the kind to outdoorRoutine. The body is stroll.ts's: door.ts's standing body model
// (solveDoorFrame: fall.solveBody with the feet planted or stepping, the trunk leaning / turning, the heading turning
// with the path) and table.ts's hand solve (solveGoal / bestGrip: the palm or a held prop's point on its goal with the
// hand's orientation given, the elbow's swivel searched once per hold), the walk stroll.ts's (a path walked at a speed
// profile, each foot landing at the pelvis's spot half a step on), here also walked backward (the kite's steps back,
// the snowman's admiring steps back). A prop held in a fist (the umbrella's shaft, the reel, the sticks, the carrot,
// the phone) is posed from the solved hand, so it never leaves it.
//   - umbrella: the closed umbrella raised in front (the shaft 30 deg forward), the free hand onto the runner pushes it
//     up the shaft (the canopy opens as it goes, with a small pop at the latch), lets go; the umbrella lifted overhead
//     in one hand (the fist at chest-shoulder height, the elbow bent, the shaft near vertical), a glance up at the rain;
//     a walk under it (a straight and a gentle arc, the free arm swinging), a second glance up; at the end it comes down
//     in front, the free hand pulls the runner down (it closes) and it is shaken; rain (streaks) when the words say so.
//   - kite: the kite up in the sky ahead on its line (from the reel in the dominant hand through the pinch of the other
//     hand, up at shoulder-head height); it sways and wanders; tugs (the line hand pulled down and back sharply, eased
//     up) make it climb; three steps back keep the line taut (it climbs again); the head looks up at it throughout.
//   - snowman: on a snow field, the walker bends over a small snowball and rolls it ahead with both palms, walking
//     (its radius grows with the distance rolled: r^2 = r0^2 + c s, the snow it picks up); the middle ball, lying to
//     the side, is lifted from a squat (the knees, not the back) and stacked on it; the head, from a snow mound on the
//     other side, onto the middle; both stick arms pulled from the snow and pushed into the middle's sides; the carrot
//     nose into the head; three steps back, the hands on the hips, a tilt of the head.
//   - textwalk: the phone held in both hands at the chest, the head bowed to the screen, the thumbs tapping (the wrists
//     nod and the thumbs drawn on the screen dip to it), a normal walk (a straight and a gentle arc), a glance up ahead
//     now and then, a stop at the end. "one hand" holds it in the dominant hand, the other arm swinging.
// No mocap; ordinary numbers (walking 0.9-1.1 m/s, a step ~0.55-0.65 s; an umbrella's shaft ~0.8 m, its canopy ~1 m
// across; a kite ~0.7 m tall on a short line; snowman balls 0.3 / 0.21 / 0.14 m). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, footSpot, solveDoorFrame, type DFrame, type Step } from './door.js';
import { HandLine, Track, bestGrip, byDir, byPalm, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, handFrame, handPoint, type HandPt } from './groom.js';
import { StrollPath } from './stroll.js';
import { textWalkOf } from './handlook.js';
import { OUTDOOR_PROPS, type OutdoorKind } from './outdoorprops.js';
import type { HandToolEvents, HandToolHeldRec, HandToolInput, HandToolKey, HandToolRoutine } from './handtool.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks): env HUMANOID_UMBRELLA=0 / HUMANOID_KITE=0 / HUMANOID_SNOWMAN=0 / HUMANOID_TEXTWALK=0. */
export const OUTDOOR_STAGING = { umbrella: ENV.HUMANOID_UMBRELLA !== '0', kite: ENV.HUMANOID_KITE !== '0', snowman: ENV.HUMANOID_SNOWMAN !== '0', textwalk: ENV.HUMANOID_TEXTWALK !== '0' };
export type { OutdoorKind };
export const isOutdoorKind = (k: string): k is OutdoorKind => k === 'umbrella' || k === 'kite' || k === 'snowman' || k === 'textwalk';
export interface OutdoorSpec { kind: OutdoorKind; side: 'l' | 'r'; /** umbrella: rain in the words (streaks drawn). */ rain?: boolean; /** textwalk: the phone in one hand. */ one?: boolean }

// ---------- words ----------
/**
 * Look-alikes (removed before matching): umbrella insurance / policies / terms / companies / organisations, under the
 * umbrella of, a cocktail / drink umbrella, a beach / patio / market / garden umbrella (planted, not held), the
 * Umbrella Academy / Corporation, Rihanna's song; kite surfing / kiteboarding / kite skiing / kite buggies, high as a
 * kite, kiting a cheque, red / black kites (the bird); a snowman emoji / costume / pose / plush, Frosty the Snowman's
 * song, the abominable snowman.
 */
const NOT_OUT: RegExp[] = [
  /\bumbrella (?:insurance|polic(?:y|ies)|terms?|compan(?:y|ies)|corporations?|organi[sz]ations?|groups?|brands?|funds?|accounts?|bodies|body|movement|category|categories|project|academy|corp)\b/,
  /\bunder (?:the |an |one |a single )?(?:\w+ )?umbrella of\b|\bumbrella of\b/,
  /\b(?:cocktail|drink|paper|beach|patio|market|garden|pool|table|cafe|parasol) umbrellas?\b|\bbeach parasols?\b/,
  /\bumbrella (?:song|by rihanna|ella)\b|\brihanna\b|\bella,? ella\b|\bthe umbrella academy\b|\bumbrella corp\w*\b/,
  /\bkite[- ]?(?:surf\w*|board\w*|ski\w*|buggy|buggies|foil\w*|landboard\w*)\b|\bhigh as a kite\b|\bkit(?:e|es|ed|ing) (?:a |the )?(?:cheques?|checks?)\b|\b(?:red|black|brahminy|black-shouldered|mississippi) kites?\b(?! (?:string|line|tail))/,
  /\bsnow ?m[ae]n (?:emoji|costume|outfit|pose|plush|toy|ornament|decoration|sweater|cookie|song|figurine)s?\b|\bfrosty the snow ?man\b(?! .{0,20}\bbuil)|\babominable snow ?m[ae]n\b/,
];
/** Moving / seated / riding / dancing contexts: left to the router (the walk is staged here; not a run, a dance, a seat). */
const NOT_OUT_CTX = /\b(?:sit(?:s|ting)?|seated|run(?:s|ning)?|ran|jog\w*|sprint\w*|jump\w*|danc\w*|ride|rides|riding|rode|driv\w*|sing\w*|sang|song)\b/;
const UMB_W = /\bumbrellas?\b|\bparasols?\b|\bbrolly\b|\bbrollies\b/;
const KITE_W = [
  /\b(?:fly|flies|flying|flew|flown|launch\w*|let\w* out|reel\w* in|hold\w*|steer\w*|control\w*)\s+(?:\w+\s+){0,3}?kites?\b/,
  /\bkite[- ]?flying\b|\bkites? (?:in|at|on|over|across) (?:the |a )?(?:park|beach|wind|sky|field|hill|meadow|breeze)\b/,
];
const SNOW_W = /\b(?:build|builds|built|building|make|makes|made|making|roll|rolls|rolled|rolling|sculpt\w*|create\w*|creating|stack\w*)\s+(?:\w+\s+){0,3}?snow ?(?:m[ae]n|wom[ae]n|persons?|people)\b|\bsnow ?man[- ]building\b/;

/** The outdoor staging a prompt names, or undefined. */
export function outdoorOf(text: string, hand?: string): OutdoorSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim()) return undefined;
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s0) || hand === 'left' ? 'l' : 'r';
  // (the texting walk: handlook.ts's texting words with a walk; its own context rules)
  const tw = OUTDOOR_STAGING.textwalk ? textWalkOf(s0) : undefined;
  if (NOT_OUT_CTX.test(s0)) return undefined;
  let s = s0;
  for (const re of NOT_OUT) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const hits: [OutdoorKind, number][] = [];
  const first = (res: RegExp[]) => { let i = -1; for (const re of res) { const m = s.match(re); if (m && (i < 0 || (m.index ?? 0) < i)) i = m.index ?? 0; } return i; };
  if (OUTDOOR_STAGING.umbrella) { const i = s.search(UMB_W); if (i >= 0) hits.push(['umbrella', i]); }
  if (OUTDOOR_STAGING.kite) { const i = first(KITE_W); if (i >= 0) hits.push(['kite', i]); }
  if (OUTDOOR_STAGING.snowman) { const i = s.search(SNOW_W); if (i >= 0) hits.push(['snowman', i]); }
  if (tw) hits.push(['textwalk', tw.at]);
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const kind = hits[0][0];
  return { kind, side, ...(kind === 'umbrella' && /\brain\w*|\bdrizzl\w*|\bpour\w*|\bstorm\w*|\bshowers?\b|\bdownpour\b|\bwet\b/.test(s0) ? { rain: true } : {}), ...(kind === 'textwalk' && tw?.one ? { one: true } : {}) };
}

// ---------- numbers ----------
/**
 * Per kind (ms, m, m/s, deg). Walks: speed, step time, lengths, the path (a straight, an arc of `arc` m turning `turn`
 * deg). umbrella: the fist's spots (body frame: out to its side, height, ahead) and the shaft's tilt in front (ready)
 * and overhead (hold); the runner's spot up the shaft (closed / open); the shake. kite: the line's anchor (the kite's
 * frame: ahead of the start), its length, elevation and wander, the hands' spots, the tugs (pull, ease), the steps
 * back. snowman: the small ball's radius, the growth (r^2 = r0^2 + grow * s), the roll's length and speed, the middle
 * and head balls (radii; where they lie), the sticks, the carrot. textwalk: the phone's spot (body frame) and tilt.
 */
export const OUTDOOR = {
  blend: 450, swing: 0.8, bob: 0.012, dip: 0.02, sway: 0.015,
  umbrella: { v: [0.98, 1.06] as const, ts: 580, walk: [4.0, 4.4] as const, straight0: 1.0, arc: 2.4, turn: [16, 26] as const, ready: { x: 0.12, y: 1.06, z: 0.3, tilt: 32 }, hold: { x: 0.1, y: 1.24, z: 0.2, back: 7, inward: 5 }, runner: { closed: 0.24, open: 0.56 } },
  kite: { L: 2.9, el: [57, 61] as const, climb: 2, az: 7, spool: { x: 0.06, y: 1.28, z: 0.26 }, pinch: 0.22, tug: { down: 0.13, back: 0.06, pull: 200, ease: 520 }, back: { n: 3, len: 0.26, ts: 640 } },
  snowman: { r0: 0.16, grow: 0.052, roll: [1.1, 1.22] as const, v: 0.58, ts: 640, rM: 0.19, rH: 0.14, carrot: 0.12 },
  textwalk: { v: [0.9, 0.98] as const, ts: 600, walk: [5.6, 6.2] as const, straight0: 1.2, arc: 2.2, turn: [14, 22] as const, phone: { y: 1.1, z: 0.3, tilt: 52 } },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const DT = 10;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r5 = (x: number) => Math.round(x * 100000) / 100000 + 0;
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/** A fist round a shaft: the shaft's axis 2.4 cm off the palm, 7 cm along the fingers (hand terms [n, f, z]); the shaft runs along the thumb side (z). */
const FIST: HandPt = [0.024, 0.07, 0];
/** A fist's goal: the shaft through FIST along `axis` (the thumb toward it), the fingers near `hint`. */
const fistG = (s: 'l' | 'r', pt: Vector3, axis: Vector3, hint: Vector3, sw = 20): Goal => byDir(s, pt, FIST, [0, 0, 1], axis, hint, sw);
/** A fist's shaft (world) on a posed body: the point in the fist, the axis (the thumb side). */
const fistOf = (g: FkResult, s: 'l' | 'r') => ({ p: handPoint(g, s, FIST), a: handFrame(g, s).thumb.normalize() });

/** A parameter track whose moves may be given out of order: sorted by their start on first use (table.ts Track). */
class KTrack {
  private segs: [number, number, number][] = [];
  private tr?: Track;
  constructor(private v0: number) {}
  to(t0: number, t1: number, v: number): this { this.segs.push([t0, t1, v]); this.tr = undefined; return this; }
  at(t: number): number {
    if (!this.tr) { this.tr = new Track(this.v0); for (const [a, b, v] of [...this.segs].sort((x, y) => x[0] - y[0])) this.tr.to(a, b, v); }
    return this.tr.at(t);
  }
}
/** A point track: smoothstep between keyed points. */
class PTrack {
  private pts: [number, Vector3][] = [];
  constructor(p0: Vector3) { this.pts.push([0, p0.clone()]); }
  get last(): Vector3 { return this.pts[this.pts.length - 1][1]; }
  to(t0: number, t1: number, p: Vector3): this { const lt = this.pts[this.pts.length - 1][0]; const a = Math.max(t0, lt); if (a > lt) this.pts.push([a, this.last.clone()]); this.pts.push([Math.max(a + 1, t1), p.clone()]); return this; }
  at(t: number): Vector3 {
    const p = this.pts;
    if (t <= p[0][0]) return p[0][1].clone();
    for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [ta, a] = p[i - 1], [tb, b] = p[i]; return a.clone().lerp(b, ss((t - ta) / (tb - ta))); }
    return p[p.length - 1][1].clone();
  }
}

// ---------- the walk (stroll.ts's, signed: a walk may go backward along the path) ----------
class Progress {
  s: number[] = [0];
  walks: { t0: number; t1: number; s0: number; s1: number; ts: number }[] = [];
  get t(): number { return (this.s.length - 1) * DT; }
  get last(): number { return this.s[this.s.length - 1]; }
  stand(ms: number): this { const n = Math.round(ms / DT); for (let i = 0; i < n; i++) this.s.push(this.last); return this; }
  /** A walk of D m (negative: backward) at v m/s: a cosine start over ta, a cruise, a cosine stop over td. */
  walk(D: number, v: number, ts: number, ta = 800, td = 900): this {
    const t0 = this.t, s0 = this.last, sg = Math.sign(D) || 1, A = Math.abs(D);
    let s = 0, vv = 0, tt = 0;
    const push = () => { s += vv * (DT / 1000); this.s.push(s0 + sg * s); tt += DT; };
    while (tt < ta && A - s > (vv * td) / 2000) { vv = v * (0.5 - 0.5 * Math.cos((Math.PI * tt) / ta)); push(); }
    while (A - s > (vv * td) / 2000) { vv = v; push(); }
    const v0 = vv, t1 = tt;
    while (tt - t1 < td) { vv = v0 * (0.5 + 0.5 * Math.cos((Math.PI * (tt - t1)) / td)); push(); }
    this.walks.push({ t0, t1: this.t, s0, s1: this.last, ts });
    return this;
  }
  at(t: number): number {
    const q = t / DT, n = this.s.length - 1;
    if (q <= 0) return this.s[0];
    if (q >= n) return this.s[n];
    const i = Math.floor(q);
    return lerp(this.s[i], this.s[i + 1], q - i);
  }
  speed(t: number): number { return Math.abs(this.at(t + 20) - this.at(t - 20)) / 0.04; }
}
/** The steps of the walks: each foot lands where the pelvis will be half a step later (clamped to the walk's end), the other lifting after a double support of 20 %; each walk ends with the feet side by side. */
function walkSteps(C: ReturnType<typeof ctxOf>, path: StrollPath, P: Progress, lead0: 'l' | 'r'): Step[] {
  const steps: Step[] = [];
  let lead = lead0;
  const pos = { l: 0, r: 0 };
  for (const w of P.walks) {
    const sg = Math.sign(w.s1 - w.s0) || 1, ts = w.ts;
    pos.l = pos.r = w.s0;
    let f = lead, tLift = w.t0 + 60;
    for (let k = 0; k < 60; k++) {
      const T = tLift + (k === 0 ? 0.75 : OUTDOOR.swing) * ts;
      let target = P.at(T + ts / 2);
      target = sg > 0 ? Math.min(w.s1, target) : Math.max(w.s1, target);
      if (Math.abs(target - w.s1) < 0.03) target = w.s1;
      target = sg > 0 ? Math.max(target, pos[f]) : Math.min(target, pos[f]);
      steps.push({ s: f, t0: Math.round(tLift), t1: Math.round(T), to: footSpot(C, f, path.at(target), 0) });
      pos[f] = target;
      if (Math.abs(pos.l - w.s1) < 1e-6 && Math.abs(pos.r - w.s1) < 1e-6) break;
      f = other(f);
      tLift = T + (1 - OUTDOOR.swing) * ts;
    }
    lead = other(lead);
  }
  return steps;
}

// ---------- the routine ----------
export interface OutdoorEvents {
  kind: OutdoorKind;
  /** The walks [t0, t1, m] (signed: backward < 0). */
  walks: [number, number, number][];
  /** umbrella: the push open / the pull closed [t0, t1], the latch's pop, the glances up, the shake. */
  open?: [number, number]; close?: [number, number]; pop?: number; glances?: [number, number][]; shake?: [number, number];
  /** kite: the tugs' pulls (ms), the let-out. */
  tugs?: number[]; letout?: [number, number];
  /** snowman: the roll [t0, t1, m rolled, final radius], the lifts and places (middle, head), the sticks in, the carrot in, the admire. */
  roll?: [number, number, number, number]; middle?: [number, number]; head?: [number, number]; sticks?: number; carrot?: number; admire?: [number, number];
  /** textwalk: the thumbs' taps (ms). */
  taps?: number[];
}
export interface OutdoorPropLike { kind: OutdoorKind; path: readonly (readonly number[])[]; np: number; spots?: readonly (readonly number[])[] }

export function outdoorRoutine(inp: HandToolInput): HandToolRoutine {
  const { run, rest } = inp;
  const spec = run.spec as unknown as OutdoorSpec;
  const kind = spec.kind;
  const R = rng((inp.seed ?? 0) * 7919 + 9173);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const hs = spec.side, k = k_(hs), fs = other(hs);
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  /** Per side: the line's weight over the free arm (1 = on the line). */
  const lineW: Record<'l' | 'r', KTrack> = { l: new KTrack(1), r: new KTrack(1) };
  const lean = new KTrack(0), twist = new KTrack(0), roll = new KTrack(0), lw = new KTrack(0.8), hyOff = new KTrack(0), pzOff = new KTrack(0), pitchH = new KTrack(0), rollH = new KTrack(0);
  const yawOff = new KTrack(0);
  /** The trunk's lean, the pelvis's drop and its shift ahead (the snowman computes its own). */
  let leanAt = (t: number) => lean.at(t), hyAt = (t: number) => hyOff.at(t), pzAt = (t: number) => pzOff.at(t);
  const lookPts: { t: number; p: Vector3 }[] = [];
  const ev: OutdoorEvents = { kind, walks: [] };
  const extraT: number[] = [];
  const spots: number[][] = [];
  const P = new Progress();
  let path = new StrollPath([{ len: 30, turn: 0 }]);
  let total = 0;
  let np = 2;
  let rowOf: (t: number, g: FkResult) => number[] = () => [];
  /** Per frame, after the hands' solve: wrist nods (the thumbs' taps). */
  let postArms: (t: number, j: JointPose) => void = () => {};
  /** The free arms that swing with the walk. */
  const swingArms = new Set<'l' | 'r'>();
  const turnSign = R() < 0.5 ? 1 : -1;
  const lead: 'l' | 'r' = R() < 0.5 ? 'l' : 'r';
  /** The walker's frame at t (run frame): the floor under the pelvis on the path, the heading. */
  const bodyAt = (t: number) => { const c = path.at(P.at(t)); return { o: V(c.x, 0, c.z), yaw: c.yaw + yawOff.at(t) }; };
  /** A body-frame point (x left, y up from the floor, z ahead) at t. */
  const bp = (t: number, x: number, y: number, z: number) => { const b = bodyAt(t); return b.o.clone().add(yawV(b.yaw, V(x, 0, z))).setY(y); };
  const bd = (t: number, x: number, y: number, z: number) => yawV(bodyAt(t).yaw, V(x, y, z)).normalize();
  /** A body-frame offset (not normalised) at t. */
  const bv = (t: number, x: number, y: number, z: number) => yawV(bodyAt(t).yaw, V(x, y, z));
  const restG = (sd: 'l' | 'r'): GoalFn => (_t, g) => byPalm(sd, handPoint(g, sd, PALM_PT).clone(), PALM_PT, V(0, -1, 0.15), V(-k_(sd), 0, 0.2), 25);

  if (kind === 'umbrella') {
    // ---------------- the umbrella ----------------
    const U = OUTDOOR.umbrella, UP = OUTDOOR_PROPS.umbrella;
    const v = rr(U.v);
    path = new StrollPath([{ len: U.straight0, turn: 0 }, { len: U.arc, turn: turnSign * rr(U.turn) }, { len: 30, turn: 0 }]);
    const tReady = 950, tOn = tReady + 450, tPush0 = tOn + 80, tPush1 = tPush0 + 780, tOff = tPush1 + 120;
    const tUp0 = tPush1 + 150, tUp1 = tUp0 + 800;
    const tGl0 = tUp1 - 100, tGl1 = tGl0 + 1000;
    P.stand(tGl1 - 250);
    const D = rr(U.walk);
    P.walk(D, v, U.ts);
    const tStop = P.t;
    const tDown0 = tStop + 100, tDown1 = tDown0 + 700;
    const tOn2 = tDown1 + 50, tPull0 = tOn2 + 470, tPull1 = tPull0 + 560, tOff2 = tPull1 + 80;
    const tSh0 = tPull1 + 250, tSh1 = tSh0 + 900;
    P.stand(tSh1 + 450 - P.t);
    total = P.t;
    ev.walks = P.walks.map((w) => [w.t0, w.t1, r3(w.s1 - w.s0)]);
    ev.open = [tPush0, tPush1]; ev.close = [tPull0, tPull1]; ev.pop = tPush1 - 60; ev.shake = [tSh0, tSh1];
    // the runner's spot up the shaft (m from the fist): pushed up, the latch's pop, pulled down
    const runner = new KTrack(U.runner.closed);
    runner.to(tPush0, tPush1 - 80, U.runner.open - 0.015); runner.to(tPush1 - 80, tPush1, U.runner.open);
    runner.to(tPull0, tPull1, U.runner.closed);
    // the shaft's fist: in front (ready), overhead (hold), in front again for the close and the shake
    const shake = (t: number) => (t > tSh0 && t < tSh1 ? 0.028 * Math.sin((2 * Math.PI * (t - tSh0)) / 300) * Math.sin((Math.PI * (t - tSh0)) / (tSh1 - tSh0)) : 0);
    const readyG: GoalFn = (t) => {
      const a = bd(t, -k * Math.sin(6 * DEG), Math.cos(U.ready.tilt * DEG), Math.sin(U.ready.tilt * DEG));
      const pt = bp(t, k * U.ready.x, U.ready.y, U.ready.z).addScaledVector(a, shake(t));
      return fistG(hs, pt, a, bd(t, -k, -0.2, 0.3), 20);
    };
    const holdG: GoalFn = (t) => {
      const a = bd(t, -k * Math.sin(U.hold.inward * DEG), Math.cos(U.hold.back * DEG), -Math.sin(U.hold.back * DEG));
      return fistG(hs, bp(t, k * U.hold.x, U.hold.y, U.hold.z), a, bd(t, -k, 0, 0.4), 20);
    };
    // (at the start the closed umbrella is carried low at the side, its tip forward and up)
    const carryG: GoalFn = (t) => fistG(hs, bp(t, k * 0.21, 0.8, 0.1), bd(t, 0, 0.55, 0.85), bd(t, -k * 0.3, -0.6, 0.3), 20);
    const L = lines[hs];
    L.hold('carry', 1, carryG);
    L.move('ready', tReady, readyG);
    L.hold('ready', tUp0 - L.t, readyG);
    L.move('hold', tUp1 - tUp0, holdG);
    L.hold('hold', tDown0 - L.t, holdG);
    L.move('ready2', tDown1 - tDown0, readyG);
    L.hold('ready2', total - L.t + 1, readyG);
    // the free hand: a fist round the shaft under the runner (the thumb up the shaft), pushing / pulling it
    const runnerG: GoalFn = (t, g) => {
      const F = fistOf(g, hs);
      return fistG(fs, F.p.clone().addScaledVector(F.a, runner.at(t) - 0.035), F.a, bd(t, k, -0.3, 0.3), 20);
    };
    const F = lines[fs];
    F.hold('rest0', tReady - 250, restG(fs));
    F.move('runner', tOn - F.t, runnerG);
    F.hold('runner', tOff - F.t, runnerG);
    F.move('rest1', 520, restG(fs));
    // (off the line while walking: the free arm swings)
    const tFree = F.t;
    F.hold('rest1', tOn2 - 470 - F.t, restG(fs));
    F.move('runner2', 470, runnerG);
    F.hold('runner2', tOff2 - F.t, runnerG);
    F.move('rest2', 520, restG(fs));
    F.hold('rest2', total - F.t + 1, restG(fs));
    lineW[fs].to(tFree, tFree + 300, 0); lineW[fs].to(tOn2 - 900, tOn2 - 500, 1);
    swingArms.add(fs);
    // the trunk and the head: on the runner as it opens, up at the canopy (the rain), ahead on the walk, up again, on the close
    lean.to(0, 800, 3); lean.to(tUp0, tUp1, 2); lean.to(tDown0, tDown1, 6);
    const topAt = (t: number) => bp(t, k * U.hold.x, U.hold.y + UP.shaft, U.hold.z);
    lookPts.push({ t: 300, p: bp(300, 0, 1.25, 0.6) }, { t: tOn, p: bp(tOn, k * 0.1, 1.45, 0.5) }, { t: tPush1, p: bp(tPush1, k * 0.1, 1.7, 0.6) });
    lookPts.push({ t: tGl0 + 350, p: topAt(tGl0).add(bd(tGl0, 0, 0, 1).multiplyScalar(0.55)).add(V(0, 0.4, 0)) }, { t: tGl1 - 250, p: topAt(tGl1).add(bd(tGl1, 0, 0, 1).multiplyScalar(0.55)).add(V(0, 0.4, 0)) });
    const w0 = P.walks[0];
    const tG2 = Math.round(lerp(w0.t0, w0.t1, 0.55));
    for (let t = tGl1 + 100; t < tDown0; t += 300) {
      if (Math.abs(t - tG2) < 450) continue;
      const b = bodyAt(t), c = path.at(P.at(t) + 3);
      lookPts.push({ t, p: V(c.x, 1.35, c.z) }); void b;
    }
    lookPts.push({ t: tG2 - 150, p: topAt(tG2).add(bd(tG2, k * 0.3, 0, 1).multiplyScalar(0.6)).add(V(0, 0.5, 0)) }, { t: tG2 + 250, p: topAt(tG2).add(bd(tG2, k * 0.3, 0, 1).multiplyScalar(0.6)).add(V(0, 0.5, 0)) });
    lookPts.push({ t: tDown1, p: bp(tDown1, k * 0.1, 1.3, 0.8) }, { t: tPull1, p: bp(tPull1, k * 0.1, 1.2, 0.7) }, { t: tSh1, p: bp(tSh1, 0, 1.4, 2) });
    ev.glances = [[tGl0, tGl1], [tG2 - 450, tG2 + 450]];
    lw.to(tGl0, tGl0 + 300, 1); lw.to(tGl1, tGl1 + 300, 0.8);
    extraT.push(tPush1 - 80, tPush1);
    rowOf = (t, g) => {
      const S = fistOf(g, hs);
      const top = S.p.clone().addScaledVector(S.a, UP.shaft);
      const ru = runner.at(t);
      const open = clamp01((ru - U.runner.closed) / (U.runner.open - U.runner.closed));
      return [r5(S.p.x), r5(S.p.y), r5(S.p.z), r5(top.x), r5(top.y), r5(top.z), r3(open), r3(ru), spec.rain ? 1 : 0];
    };
    np = 2;
  } else if (kind === 'kite') {
    // ---------------- the kite ----------------
    const K = OUTDOOR.kite;
    const el0 = rr(K.el);
    const tUp = 900;
    const tugs = [2500, 3350];
    const tBack0 = 4300;
    P.stand(tBack0);
    for (let i = 0; i < K.back.n; i++) P.walk(-K.back.len, 0.42, K.back.ts, 450, 500);
    const tBack1 = P.t;
    tugs.push(tBack1 + 500, tBack1 + 1350);
    const tLet0 = tugs[3] + 900, tLet1 = tLet0 + 1100;
    P.stand(tLet1 + 700 - P.t);
    total = P.t;
    ev.walks = P.walks.map((w) => [w.t0, w.t1, r3(w.s1 - w.s0)]);
    ev.tugs = tugs; ev.letout = [tLet0, tLet1];
    // the kite: on a sphere about the line's anchor (ahead of the start, at the hands' height); each tug climbs it, the steps back tighten the line (it climbs), the let-out lets it drift back and down a little
    const el = new KTrack(el0);
    tugs.forEach((tg, i) => el.to(tg + 80, tg + 650, el0 + K.climb * (i + 1) + (i >= 2 ? 2.5 : 0)));
    el.to(tBack0 + 200, tBack1, el0 + K.climb * 2 + 2.5);
    el.to(tLet0, tLet1, el0 + K.climb * 4 + 0.5);
    const Ln = new KTrack(K.L); Ln.to(tLet0, tLet1, K.L + 0.35);
    const az0 = (R() - 0.5) * 8;
    const anchor = V(0, K.spool.y + 0.1, K.spool.z);
    const kiteAt = (t: number) => {
      const a = (az0 + K.az * Math.sin(t / 1300) + 2.5 * Math.sin(t / 470 + 1)) * DEG, e = (el.at(t) + 2.2 * Math.sin(t / 610 + 2)) * DEG;
      const L = Ln.at(t);
      return anchor.clone().add(V(Math.sin(a) * Math.cos(e) * L, Math.sin(e) * L, Math.cos(a) * Math.cos(e) * L));
    };
    // the hands: the reel's fist (the thumb up its handle) at chest-shoulder height, the line hand pinching the line 30 cm further on it; a tug pulls the line hand down and back
    const tug = (t: number) => { let d = 0; for (const tg of tugs) { if (t < tg || t > tg + K.tug.pull + K.tug.ease) continue; const u = t - tg; d = Math.max(d, u < K.tug.pull ? ss(u / K.tug.pull) : 1 - ss((u - K.tug.pull) / K.tug.ease)); } return d; };
    const spoolAt = (t: number) => bp(t, k * K.spool.x, K.spool.y, K.spool.z).add(V(0, -0.03 * tug(t), 0));
    const spoolG: GoalFn = (t) => fistG(hs, spoolAt(t), bd(t, -k * 0.2, 1, 0.25), bd(t, -k, -0.1, 0.5), 20);
    const letOut = (t: number) => (t > tLet0 && t < tLet1 ? 0.07 * Math.sin((Math.PI * (t - tLet0)) / (tLet1 - tLet0)) : 0);
    const pinchAt = (t: number) => {
      const s0 = spoolAt(t), kt = kiteAt(t);
      const d = kt.clone().sub(s0).normalize();
      const fw = bd(t, 0, 0, 1);
      return s0.clone().addScaledVector(d, K.pinch + letOut(t)).addScaledVector(V(0, -1, 0), K.tug.down * tug(t)).addScaledVector(fw, -K.tug.back * tug(t)).add(bv(t, -k * 0.05, 0, 0));
    };
    // (the pinch: the line between the thumb and the side of the bent index finger: the fist's shaft along the line)
    const pinchG: GoalFn = (t) => {
      const p = pinchAt(t), kt = kiteAt(t);
      const d = kt.clone().sub(p).normalize();
      return fistG(fs, p, d, bd(t, k * 0.3, -0.6, 0.4), 20);
    };
    lines[hs].hold('rest0', 1, restG(hs)); lines[hs].move('spool', tUp, spoolG); lines[hs].hold('spool', total - lines[hs].t + 1, spoolG);
    lines[fs].hold('rest0', 1, restG(fs)); lines[fs].move('pinch', tUp + 100, pinchG); lines[fs].hold('pinch', total - lines[fs].t + 1, pinchG);
    // the trunk: a little back as the line pulls (the tugs, the steps back); the head up at the kite throughout
    lean.to(0, 900, -2); lean.to(tBack0, tBack0 + 500, -5); lean.to(tBack1, tBack1 + 500, -3);
    for (const tg of tugs) { lean.to(tg, tg + K.tug.pull, -6); lean.to(tg + K.tug.pull + 50, tg + K.tug.pull + K.tug.ease, -3); }
    for (let t = 0; t <= total; t += 200) lookPts.push({ t, p: kiteAt(t) });
    lw.to(0, 700, 1);
    for (const tg of tugs) extraT.push(tg, tg + K.tug.pull);
    let spin = 0, lastT = 0;
    rowOf = (t, g) => {
      const S = fistOf(g, hs);
      const ax = handFrame(g, hs).palm.normalize();
      // (the reel: a short drum beside the fist, its axle along the palm's normal; it turns as the line goes out)
      const c = S.p.clone().addScaledVector(S.a, 0.07).addScaledVector(ax, 0.045);
      const pin = handPoint(g, fs, FIST);
      const kt = kiteAt(t);
      if (t > tLet0 && t < tLet1) spin += ((t - lastT) / (tLet1 - tLet0)) * 720;
      lastT = t;
      const sway = 9 * Math.sin(t / 380) + 5 * Math.sin(t / 170 + 0.6);
      return [...[c, c.clone().add(ax), pin, kt].flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)]), r3(sway), r3(spin % 360)];
    };
    np = 4;
  } else if (kind === 'snowman') {
    // ---------------- the snowman ----------------
    // (run frame: the walker ends the roll at s = D facing +Z, +X its left; the base ahead, the middle on a low drift
    // to the right, the head and the carrot on a snow mound to the left, a stick stuck in the snow on each side ahead)
    const S = OUTDOOR.snowman, SP = OUTDOOR_PROPS.snowman;
    const D = rr(S.roll);
    const tBend0 = 150, tBend1 = 850;
    P.stand(tBend1 + 50);
    P.walk(D, S.v, S.ts, 650, 700);
    const tRoll0 = P.walks[0].t0, tRoll1 = P.t;
    const rAt = (s: number) => Math.sqrt(S.r0 * S.r0 + S.grow * Math.max(0, s));
    const rB = rAt(D);
    /** The rolled ball ahead of the path's point: its back clear of the leading foot's toe (the ball's half width at the swing's height). */
    const gapOf = (r: number) => 0.37 + Math.sqrt(Math.max(0, r * r - (r - 0.08) ** 2));
    const sB = D + gapOf(rB);
    /** The distance rolled by t (it stops with the roll). */
    const sR = (t: number) => (t >= tRoll1 ? D : Math.min(D, P.at(t)));
    const ballS = (t: number) => (t >= tRoll1 ? sB : Math.min(sB, sR(t) + gapOf(rAt(sR(t)))));
    const baseC = (t: number) => { const c = path.at(ballS(t)); return V(c.x, rAt(sR(t)), c.z); };
    const tUpR = tRoll1 + 250;
    const drift = V(-0.36, 0, D + 0.28), mound = V(0.44, 0, D + 0.16);
    const mid0 = V(drift.x, SP.drift.h + S.rM - 0.02, drift.z);
    const head0 = V(mound.x - 0.02, SP.mound.h + S.rH - 0.03, mound.z);
    const stick0 = { l: V(0.42, 0, D + 0.3), r: V(-0.42, 0, D + 0.3) };
    const carrot0 = V(mound.x - 0.12, SP.mound.h - 0.02, mound.z + 0.1);
    // the times: the middle (turn to it, squat, grip, lift from the knees, onto the base), the head, the sticks, the carrot, the admire
    const tM0 = tUpR, tMgrip = tM0 + 720, tMlift = tMgrip + 120, tMup = tMlift + 620, tMon = tMup + 620, tMoff = tMon + 120;
    const tH0 = tMoff + 30, tHgrip = tH0 + 540, tHlift = tHgrip + 100, tHon = tHlift + 850, tHoff = tHon + 120;
    const tS0 = tHoff + 30, tSgrip = tS0 + 500, tSout = tSgrip + 230, tSin = tSout + 600, tSoff = tSin + 100;
    const tC0 = tSoff + 30, tCgrip = tC0 + 460, tCin = tCgrip + 560, tCoff = tCin + 100;
    const tA0 = tCoff + 150;
    P.stand(tA0 - P.t);
    P.walk(-0.42, 0.42, 620, 400, 450);
    const tA1 = P.t;
    const tHips1 = tA1 + 300;
    P.stand(tHips1 + 350 - P.t);
    total = P.t;
    ev.walks = P.walks.map((w) => [w.t0, w.t1, r3(w.s1 - w.s0)]);
    ev.roll = [tRoll0, tRoll1, r3(D), r3(rB)]; ev.middle = [tMgrip, tMon]; ev.head = [tHgrip, tHon]; ev.sticks = tSin; ev.carrot = tCin; ev.admire = [tA0, total];
    // the stack: the middle squashed 3 cm into the base, the head 2 cm into the middle
    const B0 = baseC(tRoll1);
    const midOn = V(B0.x, rB * 2 - 0.03 + S.rM, B0.z);
    const headOn = V(B0.x, midOn.y + S.rM - 0.02 + S.rH, B0.z);
    const midT = new PTrack(mid0);
    midT.to(tMlift, tMup, mid0.clone().add(V(0.12, 0.3, -0.06)));
    midT.to(tMup + 30, tMon - 230, midOn.clone().add(V(0, 0.07, -0.04)));
    midT.to(tMon - 230, tMon, midOn);
    const headT = new PTrack(head0);
    headT.to(tHlift, tHlift + 250, head0.clone().add(V(-0.08, 0.16, 0.04)));
    headT.to(tHlift + 250, tHon - 160, headOn.clone().add(V(0, 0.06, -0.03)));
    headT.to(tHon - 160, tHon, headOn);
    // the body: the roll bent well over (the lean easing as the ball grows), then per piece: the turn to it (the
    // heading and the trunk), the lean, the knees (the pelvis down and back); the middle from a deep squat
    const grow = (t: number) => clamp01((rAt(sR(t)) - S.r0) / Math.max(1e-6, rB - S.r0));
    const rollW = new KTrack(0); rollW.to(tBend0, tBend1, 1); rollW.to(tRoll1, tUpR, 0);
    const leanX = new KTrack(0), dropX = new KTrack(0), backX = new KTrack(0);
    const pose = (t0: number, t1: number, lean: number, drop: number, back = 0) => { leanX.to(t0, t1, lean); dropX.to(t0, t1, drop); backX.to(t0, t1, back); };
    pose(tM0 + 100, tMgrip - 80, 64, -0.4, -0.08); pose(tMlift, tMup, 42, -0.2, -0.03); pose(tMup + 50, tMon - 230, 52, -0.17); pose(tMon, tMoff + 200, 30, -0.06);
    pose(tH0 + 50, tHgrip - 80, 64, -0.26); pose(tHlift + 100, tHon - 200, 30, -0.05); pose(tHon, tHoff + 150, 30, -0.05);
    pose(tS0 + 50, tSgrip - 80, 64, -0.25); pose(tSout, tSin - 150, 40, -0.1); pose(tSoff, tSoff + 150, 40, -0.1);
    pose(tC0 + 50, tCgrip - 80, 64, -0.25); pose(tCgrip + 120, tCin - 150, 22, -0.03); pose(tCoff, tCoff + 400, 4, 0);
    const turn = (t0: number, t1: number, deg: number) => { yawOff.to(t0, t1, deg * 0.5); twist.to(t0, t1, deg * 0.5); };
    turn(tM0, tM0 + 650, -38); turn(tMup - 100, tMon - 250, 0);
    turn(tH0, tH0 + 550, 36); turn(tHlift + 150, tHon - 150, 0);
    turn(tC0, tC0 + 450, 32); turn(tCgrip + 100, tCin - 200, 0);
    leanAt = (t) => lerp(leanX.at(t), lerp(88, 70, grow(t)), rollW.at(t));
    hyAt = (t) => lerp(dropX.at(t), lerp(-0.32, -0.2, grow(t)), rollW.at(t));
    pzAt = (t) => backX.at(t);
    // the hands: palms on a ball (facing its centre), fists round the sticks and the carrot
    const onBall = (sd: 'l' | 'r', c: () => Vector3, r: () => number, n0: (t: number) => Vector3, push = 0.012): GoalFn => (t) => {
      const n = n0(t).normalize();
      const pt = c().clone().addScaledVector(n, r() + push);
      const fingers = ortho(V(0, 1, 0).addScaledVector(bd(t, 0, 0, 1), 0.6), n);
      return byPalm(sd, pt, PALM_PT, fingers, n.clone().negate(), 25);
    };
    let tNow = 0;
    const wrap = (fn: GoalFn): GoalFn => (t, g) => { tNow = t; return fn(t, g); };
    // roll: the palms on the ball's back, up and out (the ball turns under them)
    const rollN = (sd: 'l' | 'r') => (t: number) => bd(t, k_(sd) * 0.42, 0.74, -0.52);
    // lift / place: the palms on the ball's sides (across the reach from the chest), a little under the equator
    const sideN = (sd: 'l' | 'r', c: () => Vector3) => (t: number) => { const b = bodyAt(t); const toB = c().clone().sub(b.o).setY(0).normalize(); const across = V(toB.z, 0, -toB.x); return across.multiplyScalar(k_(sd)).addScaledVector(V(0, -1, 0), 0.3).addScaledVector(toB, -0.15); };
    const midC = () => midT.at(tNow), headC = () => headT.at(tNow), baseNow = () => baseC(tNow), rNow = () => rAt(sR(tNow));
    // the sticks: stuck in the snow by their outer end; a fist round each near its top end (the thumb toward it); out,
    // then that end pushed into the middle's front-side, the stick along its radius there (out, a little up and toward the walker)
    const stickL = OUTDOOR_PROPS.snowman.stick, stickTop = stickL - 0.06, stickGrip = 0.12;
    const stickIn = (sd: 'l' | 'r') => { const out = bd(tSin, k_(sd) * 0.8, 0.3, -0.5); return { inner: midOn.clone().addScaledVector(out, S.rM - 0.06), out }; };
    const stickHold: Record<'l' | 'r', { p: Vector3; a: Vector3 } | undefined> = { l: undefined, r: undefined };
    const stickG = (sd: 'l' | 'r', phase: 'grip' | 'out' | 'in'): GoalFn => (t) => {
      const s0 = stick0[sd];
      const hint = bd(t, -k_(sd) * 0.4, -0.2, 1);
      if (phase === 'grip') return fistG(sd, s0.clone().setY(stickTop - stickGrip), V(0, 1, 0), hint, 20);
      if (phase === 'out') return fistG(sd, s0.clone().setY(stickTop - stickGrip + 0.18).add(bv(t, 0, 0, -0.05)), V(0, 1, 0), hint, 20);
      // (the thumb toward the inner end, the fingers down round the stick; a cone for the grip search: a wrist turns the thumb in, not in and down)
      const I = stickIn(sd);
      const ax = I.out.clone().negate();
      return { ...fistG(sd, I.inner.clone().addScaledVector(ax, -stickGrip), ax, bd(t, 0, -1, 0.3), 20), cone: 30 };
    };
    // the carrot (the left hand): a fist round its thin end (the thumb toward its thick end, which goes into the head)
    const cs: 'l' | 'r' = 'l';
    const carrotIn = () => { const fwd = bd(tCin, 0, 0, 1); return { base: headOn.clone().addScaledVector(fwd, -(S.rH - 0.03)), dir: fwd.clone() }; };
    const carrotDir0 = bd(0, -0.5, 0, 0.85);
    const carrotG = (phase: 'grip' | 'in'): GoalFn => (t) => {
      if (phase === 'grip') return fistG(cs, carrot0.clone().addScaledVector(carrotDir0, -0.02).add(V(0, 0.02, 0)), carrotDir0, V(0, -1, 0), 20);
      const I = carrotIn();
      // (the fist 8.5 cm out of the head along the carrot toward the walker)
      return fistG(cs, I.base.clone().addScaledVector(I.dir, -0.085), I.dir, V(0, -1, 0), 20);
    };
    const hipG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
      const hp = g.pos.hips.clone(), side = V(1, 0, 0).applyQuaternion(g.rot.hips).multiplyScalar(k_(sd));
      const up = V(0, 1, 0).applyQuaternion(g.rot.hips), fw = V(0, 0, 1).applyQuaternion(g.rot.hips);
      return byPalm(sd, hp.clone().addScaledVector(side, 0.17).addScaledVector(up, 0.07), PALM_PT, fw.clone().multiplyScalar(0.7).addScaledVector(up, -0.7).normalize(), side.clone().negate(), 30);
    };
    for (const sd of ['l', 'r'] as const) {
      const L = lines[sd];
      L.hold('rest0', 1, restG(sd));
      L.move('roll', tBend1 + 100, wrap(onBall(sd, baseNow, rNow, rollN(sd))));
      L.hold('roll', tRoll1 - L.t, wrap(onBall(sd, baseNow, rNow, rollN(sd))));
      L.move('rest1', 400, restG(sd));
      L.move('mid', tMgrip - L.t, wrap(onBall(sd, midC, () => S.rM, sideN(sd, midC))), tMon - tMgrip);
      L.move('head', tHgrip - L.t, wrap(onBall(sd, headC, () => S.rH, sideN(sd, headC))), tHoff - tHgrip);
      L.move('stick', tSgrip - L.t, stickG(sd, 'grip'), 60);
      L.move('stick', tSout - L.t, stickG(sd, 'out'));
      L.move('stickin', tSin - L.t, stickG(sd, 'in'), tSoff - tSin);
      if (sd === cs) { L.move('carrot', tCgrip - L.t, carrotG('grip'), 60); L.move('carrotin', tCin - L.t, carrotG('in'), tCoff - tCin); }
      else L.move('rest3', tCin - L.t, restG(sd));
      L.move('hip', tHips1 - L.t, hipG(sd));
      L.hold('hip', total - L.t + 1, hipG(sd));
    }
    // the head: a tilt at the end
    rollH.to(tHips1, tHips1 + 600, 9);
    // the look: the ball as it rolls, each piece, the snowman
    for (let t = 0; t <= tRoll1; t += 300) lookPts.push({ t, p: baseC(t).add(bd(t, 0, 0, 1).multiplyScalar(0.25)) });
    lookPts.push({ t: tM0 + 300, p: mid0.clone() }, { t: tMup, p: midT.at(tMup) }, { t: tMon, p: midOn.clone() });
    lookPts.push({ t: tH0 + 300, p: head0.clone() }, { t: tHon, p: headOn.clone() });
    lookPts.push({ t: tS0 + 250, p: stick0.l.clone().lerp(stick0.r, 0.5).setY(0.4) }, { t: tSin, p: midOn.clone() });
    lookPts.push({ t: tC0 + 250, p: carrot0.clone() }, { t: tCin, p: headOn.clone() }, { t: tA1, p: headOn.clone().add(V(0, -0.1, 0)) }, { t: total, p: headOn.clone() });
    lw.to(0, 600, 1);
    extraT.push(tMon, tHon, tSin, tCin);
    // the props' rows: the base (its turn: the distance rolled over its radius) and its axle, the middle and the head, the sticks (inner end, outer end), the carrot (thick end, tip)
    let spinB = 0, lastS = 0;
    let carrotHold: { p: Vector3; a: Vector3 } | undefined;
    const lat = bd(0, 1, 0, 0);
    rowOf = (t, g) => {
      const bc = baseC(t), rb = rAt(sR(t));
      const sNow = ballS(t);
      spinB += ((sNow - lastS) / Math.max(0.05, rb)) / DEG;
      lastS = sNow;
      const st: Vector3[] = [];
      for (const sd of ['l', 'r'] as const) {
        if (t < tSgrip) { const a = stick0[sd].clone().setY(stickTop); st.push(a, a.clone().setY(stickTop - stickL)); continue; }
        const F = t <= tSin ? fistOf(g, sd) : stickHold[sd] ?? fistOf(g, sd);
        if (t <= tSin) stickHold[sd] = F;
        // (the fist's thumb toward the inner end)
        const a = F.p.clone().addScaledVector(F.a, stickGrip);
        st.push(a, a.clone().addScaledVector(F.a, -stickL));
      }
      let ca: Vector3, cb: Vector3;
      if (t < tCgrip) { ca = carrot0.clone().addScaledVector(carrotDir0, 0.06); cb = ca.clone().addScaledVector(carrotDir0, -S.carrot); }
      else { const F = t <= tCin ? fistOf(g, cs) : carrotHold ?? fistOf(g, cs); if (t <= tCin) carrotHold = F; ca = F.p.clone().addScaledVector(F.a, 0.085); cb = ca.clone().addScaledVector(F.a, -S.carrot); }
      return [...[bc, bc.clone().add(lat), midT.at(t), headT.at(t), ...st, ca, cb].flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)]), r3(rb), S.rM, S.rH, r3(spinB % 360)];
    };
    np = 10;
    spots.push([0, r3(D * 0.6), 0, 10], [r3(mound.x), r3(mound.z), 0, 11], [r3(drift.x), r3(drift.z), 0, 12]);
  } else {
    // ---------------- texting while walking ----------------
    const T = OUTDOOR.textwalk, PH = OUTDOOR_PROPS.phone;
    const v = rr(T.v);
    path = new StrollPath([{ len: T.straight0, turn: 0 }, { len: T.arc, turn: turnSign * rr(T.turn) }, { len: 30, turn: 0 }]);
    P.stand(650);
    const D = rr(T.walk);
    P.walk(D, v, T.ts);
    const tStop = P.t;
    P.stand(1500);
    total = P.t;
    ev.walks = P.walks.map((w) => [w.t0, w.t1, r3(w.s1 - w.s0)]);
    const one = !!spec.one;
    // the phone: at the chest, tilted to face the eyes (body frame), a little toward the holding hand when one-handed
    const phoneAt = (t: number) => {
      const o = bp(t, one ? k * 0.06 : 0, T.phone.y, T.phone.z);
      const n = bd(t, 0, Math.cos(T.phone.tilt * DEG), -Math.sin(T.phone.tilt * DEG));
      const up = bd(t, 0, Math.sin(T.phone.tilt * DEG), Math.cos(T.phone.tilt * DEG));
      return { o, n, up, x: new Vector3().crossVectors(up, n).normalize() };
    };
    // both hands: the palms under the phone's lower half on its sides, the fingers up its back, the thumbs over the screen
    const holdG = (sd: 'l' | 'r'): GoalFn => (t) => {
      const F = phoneAt(t);
      const side = F.x.clone().multiplyScalar(k_(sd));
      const pt = F.o.clone().addScaledVector(side, one ? 0.0 : PH.w / 2 + 0.012).addScaledVector(F.up, -0.035).addScaledVector(F.n, one ? -0.03 : -0.012);
      const fingers = one ? F.up.clone().addScaledVector(side, -0.6).normalize() : F.up.clone().addScaledVector(side, -0.25).normalize();
      const palm = one ? F.n.clone() : side.clone().negate().addScaledVector(F.n, 0.55).normalize();
      return byPalm(sd, pt, PALM_PT, fingers, palm, 25);
    };
    const holders: ('l' | 'r')[] = one ? [hs] : ['l', 'r'];
    for (const sd of holders) { const L = lines[sd]; L.hold('rest0', 1, restG(sd)); L.move('phone', 700, holdG(sd)); L.hold('phone', total - L.t + 1, holdG(sd)); }
    if (one) swingArms.add(fs);
    // the thumbs' taps: alternating (one hand: that thumb), ~3.4 a second in bursts, a pause at each glance up
    const glances: [number, number][] = [];
    const w0 = P.walks[0];
    const g1 = Math.round(lerp(w0.t0, w0.t1, 0.33)), g2 = Math.round(lerp(w0.t0, w0.t1, 0.74));
    glances.push([g1, g1 + 800], [g2, g2 + 700], [tStop + 450, tStop + 1250]);
    ev.glances = glances;
    const taps: number[] = [];
    const inGl = (t: number) => glances.some(([a, b]) => t > a - 150 && t < b + 150);
    for (let t = 900; t < total - 200; t += 290 + Math.round(R() * 60)) if (!inGl(t)) taps.push(t);
    ev.taps = taps;
    const tapAt = (sd: 'l' | 'r', t: number) => {
      let v0 = 0;
      taps.forEach((tp, i) => { const s2: 'l' | 'r' = one ? hs : i % 2 === 0 ? 'l' : 'r'; if (s2 !== sd) return; const u = (t - tp) / 160; if (u > -1 && u < 1) v0 = Math.max(v0, 0.5 + 0.5 * Math.cos(Math.PI * u)); });
      return v0;
    };
    postArms = (t, j) => {
      for (const sd of holders) {
        const wr = `${sd}_wrist` as JointName;
        const a = tapAt(sd, t);
        if (a > 0.001) j[wr] = [j[wr][0] + 2.5 * a, j[wr][1], j[wr][2]];
      }
    };
    // the head bowed to the screen; up ahead at the glances
    for (let t = 0; t <= total; t += 150) {
      const gl = glances.find(([a, b]) => t >= a && t <= b);
      if (gl) { const c = path.at(P.at(t) + 3.5); lookPts.push({ t, p: V(c.x, 1.45, c.z) }); }
      else lookPts.push({ t, p: phoneAt(t).o });
    }
    lw.to(0, 600, 1);
    pitchH.to(0, 700, 6);
    for (const [a, b] of glances) { pitchH.to(a, a + 250, 0); pitchH.to(b - 200, b + 100, 6); }
    lean.to(0, 700, 4);
    rowOf = (t, g) => {
      const F = phoneAt(t);
      // (the phone between the palms: its centre from the solved hands, its orientation as planned)
      let o = F.o;
      if (!one) { const a = handPoint(g, 'l', PALM_PT), b = handPoint(g, 'r', PALM_PT); o = a.clone().add(b).multiplyScalar(0.5).addScaledVector(F.n, 0.012).addScaledVector(F.up, 0.035); }
      else o = handPoint(g, hs, PALM_PT).addScaledVector(F.n, 0.03 + PH.t / 2).addScaledVector(F.up, 0.035);
      return [...[o, o.clone().add(F.up), o.clone().add(F.n)].flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)]), r3(tapAt('l', t)), r3(tapAt('r', t)), one ? (hs === 'l' ? 1 : 2) : 0];
    };
    np = 3;
  }

  // ---------- the steps ----------
  const steps = walkSteps(C, path, P, lead);

  // ---------- frames ----------
  total = Math.max(total, 1500);
  const keys: HandToolKey[] = [];
  const errs: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  lookPts.sort((a, b) => a.t - b.t);
  const lookAtT = (t: number): Vector3 | undefined => {
    if (!lookPts.length) return undefined;
    let i = 0;
    for (let q = 0; q < lookPts.length; q++) if (lookPts[q].t <= t) i = q;
    const a = lookPts[i], b = lookPts[i + 1];
    if (b) return a.p.clone().lerp(b.p, ss((t - a.t) / Math.max(1, b.t - a.t)));
    return a.p.clone();
  };
  const feet = feetOf(C, steps);
  const swings = steps.map((st) => ({ t0: st.t0, t1: st.t1, stance: other(st.s) }));
  const gaitAt = (t: number) => {
    let bob = 0, sway = 0;
    for (const w of swings) if (t > w.t0 && t < w.t1) { const u = (t - w.t0) / (w.t1 - w.t0); bob += Math.sin(Math.PI * u); sway += k_(w.stance) * Math.sin(Math.PI * u); }
    return { bob, sway };
  };
  const vMax = Math.max(0.3, ...Array.from({ length: Math.ceil(total / 100) }, (_, i) => P.speed(i * 100)));
  const walkW = (t: number) => clamp01(P.speed(t) / (0.6 * vMax));
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  for (const x of extraT) if (x > 0 && x < total) times.add(Math.round(x));
  const ts = [...times].sort((a, b) => a - b);
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const rows: number[][] = [];
  for (const [i, tt] of ts.entries()) {
    const s = P.at(tt);
    const c = path.at(s);
    const yaw = c.yaw + yawOff.at(tt);
    const lv = leanAt(tt);
    const ww = walkW(tt);
    const gt = gaitAt(tt);
    const lat = yawV(c.yaw, V(1, 0, 0));
    const fw = yawV(c.yaw, V(0, 0, 1));
    const sw = OUTDOOR.sway * gt.sway;
    const look = lookAtT(tt);
    // the free arm's swing: forward with the other leg
    const arms: { l: ArmDir; r: ArmDir } = { l: REST, r: REST };
    for (const sd of swingArms) {
      const a = feet.spot(sd, tt), b = feet.spot(other(sd), tt);
      const d = ((b.x - a.x) * fw.x + (b.z - a.z) * fw.z) / 0.6;
      const q = Math.max(-1, Math.min(1, d)) * ww;
      arms[sd] = { kind: 'dir', upper: [0.07, -1, -0.02 + 0.3 * q], fore: [0.06, -1, 0.3 + 0.45 * q] };
    }
    const F: DFrame = {
      px: c.x + lat.x * sw + fw.x * (pzAt(tt) - 0.0022 * Math.max(0, lv)), pz: c.z + lat.z * sw + fw.z * (pzAt(tt) - 0.0022 * Math.max(0, lv)),
      hy: C.hyStand - 0.012 - OUTDOOR.dip * ww + OUTDOOR.bob * gt.bob * ww + hyAt(tt),
      yaw, lean: lv, roll: roll.at(tt), twist: twist.at(tt), legs: feet.at(tt), arms, ...(look ? { look: { pt: look, w: lw.at(tt) } } : {}),
    };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of [hs, fs] as const) {
      if (!lines[sd].segs.length) continue;
      const w = lineW[sd].at(tt);
      if (w <= 0.001) { prevWrist[sd] = undefined; continue; }
      g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name}`;
        let cg = grips.get(key);
        if (!cg) { cg = bestGrip(j, rootL, loc(goal)); grips.set(key, cg); }
        return gripped(goal, cg);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal);
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = w >= 0.999 ? (r.arm[nm] as Euler) : slerpE(j[nm], r.arm[nm] as Euler, ss(w));
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (!at0.moving && w >= 0.999) e = Math.max(Number.isNaN(e) ? 0 : e, Math.round(r.err * 10000) / 10000);
    }
    postArms(tt, j);
    addHead(j, { pitch: pitchH.at(tt), roll: rollH.at(tt) });
    let out = j;
    if (tt < OUTDOOR.blend) {
      out = { ...j } as JointPose;
      const w = ss(tt / OUTDOOR.blend);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: tt, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    errs.push(e);
    const gOut = fkFull(out, root);
    rows.push([Math.round(tt), ...rowOf(tt, gOut)]);
  }
  const held: HandToolHeldRec[] = [{ object: kind, side: hs, t0: 0, t1: -1, stroll: { kind, path: rows, np, spots } }];
  const hev: HandToolEvents = { pushes: [], strokeLen: [], steps: steps.map((st) => [st.t0, st.t1] as [number, number]), strikes: [], down: [], outdoor: ev };
  return { keys, durationMs: Math.round(total), beatMs, held, events: hev, err: errs };
}

/** The run's events shifted into the clip (absolute ms). */
export function outdoorClipEvents(e: OutdoorEvents, sh: (x: number) => number): OutdoorEvents {
  const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
  return {
    kind: e.kind,
    walks: e.walks.map((w) => [sh(w[0]), sh(w[1]), w[2]]),
    ...(e.open ? { open: w2(e.open) } : {}), ...(e.close ? { close: w2(e.close) } : {}), ...(e.pop !== undefined ? { pop: sh(e.pop) } : {}),
    ...(e.glances ? { glances: e.glances.map(w2) } : {}), ...(e.shake ? { shake: w2(e.shake) } : {}),
    ...(e.tugs ? { tugs: e.tugs.map(sh) } : {}), ...(e.letout ? { letout: w2(e.letout) } : {}),
    ...(e.roll ? { roll: [sh(e.roll[0]), sh(e.roll[1]), e.roll[2], e.roll[3]] as [number, number, number, number] } : {}),
    ...(e.middle ? { middle: w2(e.middle) } : {}), ...(e.head ? { head: w2(e.head) } : {}),
    ...(e.sticks !== undefined ? { sticks: sh(e.sticks) } : {}), ...(e.carrot !== undefined ? { carrot: sh(e.carrot) } : {}),
    ...(e.admire ? { admire: w2(e.admire) } : {}), ...(e.taps ? { taps: e.taps.map(sh) } : {}),
  };
}
