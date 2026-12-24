// Board sports (docs/board.md): "ride a skateboard" (and "skateboard", "go skateboarding", "do an ollie"), "ski down a
// slope" (and "go skiing", "ski"), "surf a wave" (and "go surfing", "catch a wave") and "snowboard" are staged for the
// whole clip, solved per frame, with the board drawn under the feet and travelling (props.ts BOARD_PROPS: a skateboard
// on four wheels, a pair of skis and two poles in the fists, a surfboard on water with a wave behind, a snowboard on
// snow).
//
// Why (audit 1223g, out/audit-1223g; out/board/before seeds 5601-5606): nothing stood on a moving support. The router
// staged "ride a skateboard" as an arm point or arms out on a crouch (no board, no push, no travel), "ski down a slope"
// as a held tuck crouch (no skis or poles, no travel, no sway) and "surf a wave" as a crouch with the arms out, facing
// the front (not side-on), no board, no travel.
//
// The body is door.ts's standing body model (solveDoorFrame: fall.solveBody with the feet planted or stepping, the
// trunk leaning / rolling / turning) with the feet planted on the board's deck: each foot is either on a board (its spot
// in the board's frame, lifted to the deck's top, carried along as the board travels and turns) or on the floor (a world
// spot), and a step between the two is interpolated in the board's frame so the foot leaves / lands with the board's
// speed. The board's path is integrated from its speed and heading (pushes speed it up, it rolls / glides to a slow
// stop, carves turn it) and the pelvis rides on it:
//   - skateboard (regular stance, the left foot forward; "goofy" mirrors it): the rider steps the front foot onto the
//     front truck pointing forward, kicks 2-3 pushes with the back foot on the ground beside the board (each contact
//     shorter as the speed rises), brings the back foot onto the tail and turns side-on (the front foot ~70 deg to the
//     deck, the back foot ~85 deg, the shoulders a little open to the nose), glides with bent knees and the arms out
//     loosely, carves a toe-side then a heel-side turn (the board yaws, the body leans into the turn: toward the toes
//     forward, toward the heels sitting back) and, for an ollie (named, or on half the seeds), crouches, pops the tail
//     (the board rises with the feet ~20 cm, nose up then level) and lands with the knees absorbing;
//   - ski (parallel): the skis under the feet hip-width apart, knees and ankles flexed, the hands forward holding the
//     poles; a double-pole push off, then 4-5 linked turns down the fall line (the skis' heading swinging +-28-34 deg,
//     the hips and knees angulating to the inside, the upper body facing downhill: the pelvis turns ~1/3 of the skis'
//     heading, the chest less; the inclination from the turn's centripetal acceleration), a pole plant on the downhill
//     side at each transition, and a hockey-stop turn across the hill at the end;
//   - surf (regular, backside: the wave behind the rider): standing on the board, the feet shuffle wide into a low
//     side-on stance (the back foot square over the fins, the front foot angled ~65 deg), the drop down the face (a deep
//     compression as it speeds up), a heel-side bottom turn up toward the wave and a toe-side cutback, pumps (the knees
//     compressing and extending), the arms wide for balance, small weight shifts;
//   - snowboard (regular, both feet strapped in, duck stance): linked heel-side / toe-side turns down the slope.
// No mocap; ordinary values (a skateboard push ~0.3 m of ground contact, cruising ~2-2.5 m/s; ski short turns ~1.3 s
// each with the pole plant at the transition; surf ~3 m/s). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir, LegPlant } from './fall.js';
import { addHead, solveDoorFrame, type DFrame } from './door.js';
import { bestGrip, gripped, solveGoal, type Goal, type Grip } from './table.js';
import { handFrame as handFrameOf, type HandPt } from './groom.js';
import { handAxesFor } from './handtool.js';
import { BOARD_PROPS, HANDTOOL_HAND, boardPoseAt, type BoardKind } from './props.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks; env HUMANOID_BOARD=0). */
export const BOARD_STAGING = { on: ENV.HUMANOID_BOARD !== '0' };

/** The board sports, and the rides ride.ts stages through the same window and seat (docs/ride.md), and mount.ts's car, horse and lasso (docs/mount.md). */
export type BoardSport = 'skate' | 'ski' | 'surf' | 'snow' | 'bike' | 'kayak' | 'canoe' | 'iceskate' | 'car' | 'horse' | 'lasso';
export interface BoardSpec {
  sport: BoardSport;
  /** Skateboard: an ollie named ("do an ollie"); undefined = the seed decides. */
  ollie?: boolean;
  /** Goofy (the right foot forward): mirrored. */
  goofy: boolean;
  /** A bicycle ride (ride.ts): standing on the pedals named ("stand on the pedals"); undefined = the seed decides. */
  stand?: boolean;
}

// ---------- words ----------
/** Look-alikes (removed before matching): board a plane / a train, a board meeting / game, on board (with), aboard; surf the web / internet / channels, channel / couch / crowd / web surfing, wind / kite / body surfing; a ski jump, a jet ski, water skiing, a ski mask / lift / resort; skip. */
const NOT_BOARD: RegExp[] = [
  /\bboard(?:s|ed|ing)? (?:a |the |an |his |her |their |my |your )?(?:plane|flight|train|bus|ship|boat|ferry|aircraft|airplane|aeroplane|jet|vessel|cruise|spaceship|rocket)\b/,
  /\bboard (?:meetings?|rooms?|games?|members?|of (?:directors|trustees|governors|education))\b|\bboardrooms?\b|\b(?:chess|dart|black|white|key|circuit|ironing|cutting|bulletin|notice|score|skirting|diving|surf ?board wax)boards?\b/,
  /\bon ?board\b|\baboard\b|\bonboard\w*\b/,
  /\bsurf(?:s|ed|ing)? (?:the |on the )?(?:web|internet|net|channels?|tv|television|news|feed|sites?|pages?)\b|\b(?:channel|couch|crowd|web|net|wind|kite|body|sofa)[- ]?surf\w*\b|\bsurf(?:s|ed|ing)? (?:the |a )?(?:crowd|couch|sofa)\b|\bsurf(?:s|ed|ing)? (?:the |a )?(?:wave|tide) of (?!water)\w+/,
  /\bski[- ]?jump\w*\b|\b(?:jet|water|cross[- ]country|nordic|back[- ]?country)[- ]?ski\w*\b|\bski[- ]?(?:mask|lift|resort|lodge|jacket|pass|trip|boot|goggle|instructor|chalet|holiday|vacation|season)s?\b(?![^.;]{0,30}\bski(?:s|ing|ed)?\b)|\bapr[eè]s[- ]ski\b/,
];
const SKATE_W = /\bskate ?board(?:s|er|ers|ing|ed)?\b|\blong ?board(?:s|er|ing)?\b|\bride (?:a|the|his|her|their|my|your) (?:skate|deck|board)\b(?![^.;]{0,20}\b(?:surf|snow|wave))/;
const OLLIE_W = /\b(?:do|does|doing|did|done|pop|pops|popping|popped|land|lands|landing|landed|try|tries|trying|tried|hit|hits|hitting)\w* (?:an |a |some |two |three |a few |a big |an easy |a quick )?ollies?\b|\bollie(?:s|d|ing)? (?:over|up|onto|off|on)\b|^\W*ollie\W*$/;
const SKI_W = /\bski(?:s|ed|ing|er|ers)?\b|\bslalom\b/;
const SNOW_W = /\bsnow ?board(?:s|er|ers|ing|ed)?\b/;
const SURF_W = /\bsurf(?:s|ed|ing|er|ers)?\b|\bsurf ?board\w*\b|\bcatch(?:es|ing)? (?:a |some |the |my |his |her |their )?(?:big |good |gnarly )?waves?\b|\bhang(?:s|ing)? (?:ten|five)\b|\bride (?:a|the) (?:big )?wave\b/;
/** Seated / lying / swimming / dancing prompts and mimes: left to the router. */
const NOT_BOARD_CTX = /\b(?:sit(?:s|ting)?|seated|lie|lies|lying|swim\w*|danc\w*|robot\w*|carr(?:y|ies|ying|ied)|wax(?:es|ing)?|buy\w*|sell\w*|paint\w*|fix\w*|repair\w*)\b/;

/** The board sport a prompt names, or undefined. */
export function boardOf(text: string): BoardSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim() || NOT_BOARD_CTX.test(s0)) return undefined;
  let s = s0;
  for (const re of NOT_BOARD) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const hits: [BoardSport, number][] = [];
  const at = (re: RegExp) => { const m = s.match(re); return m ? m.index ?? 0 : -1; };
  for (const [k, re] of [['snow', SNOW_W], ['skate', SKATE_W], ['ski', SKI_W], ['surf', SURF_W]] as [BoardSport, RegExp][]) { const i = at(re); if (i >= 0) hits.push([k, i]); }
  const ol = OLLIE_W.test(s);
  if (!hits.length && ol) hits.push(['skate', at(/\bollie/)]);
  if (!hits.length) return undefined;
  // (a snowboard is not a ski; "snowboard" also matches no ski word)
  hits.sort((a, b) => a[1] - b[1]);
  const sport = hits[0][0];
  return { sport, ...(sport === 'skate' && ol ? { ollie: true } : {}), goofy: /\bgoofy\b/.test(s0) };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface BoardBeat { beatIndex: number; budgetMs?: number }
export interface BoardRun { spec: BoardSpec; beats: BoardBeat[] }

/** The run: every beat of the clip (the prompt names the ride; it is the whole clip). */
export function boardRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): BoardRun | undefined {
  if (!BOARD_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec = boardOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function boardParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Skateboard (ms, m, m/s, deg): the mount (the back foot pivots beside the board, the front foot steps onto the front
 * truck), the pushes (ground contacts and their end speeds: each shorter as the speed rises), the swing forward between
 * them, the step onto the tail, the feet's spots on the deck (board frame: lz along to the nose, lx across to the heel
 * side) and angles to it, the glide, the carves (heading change, duration), the ollie (crouch, air, height), the
 * rolling decel. Ski: the stance's half width, the push off, the turns (the half period, the heading's amplitude), the
 * speed, the stop. Surf: the stance, the speeds, the turns. Snowboard: the stance, the turns.
 */
export const BOARD = {
  blendIn: 450,
  skate: {
    mount: { pivot: [220, 540] as const, step: [580, 980] as const },
    push: { contact: [480, 250, 195] as const, speed: [1.2, 1.75, 2.15] as const, contact2: [480, 260] as const, speed2: [1.3, 2.0] as const, swing: 410, land: { lx: -0.215, lz: 0.08 }, arc: 0.075 },
    front: { push: { lx: 0.022, lz: 0.18, a: 12 }, ride: { lx: 0.045, lz: 0.19, a: 70 } },
    back: { ride: { lx: 0.045, lz: -0.285, a: 86 } },
    tail: 520, glide: [900, 1300] as const,
    carve: { toe: [34, 42] as const, heel: [28, 36] as const, ms: [1150, 1350, 950] as const },
    ollie: { crouch: 330, air: 430, h: 0.2, land: 170, recover: 420 },
    decel: 0.14, end: 700,
    open: 12,
  },
  ski: { half: 0.105, pushMs: 850, v0: 1.3, v: [2.1, 2.5] as const, T: [1220, 1400] as const, psi: [27, 34] as const, turns: [4, 5] as const, stop: 950, hold: 700, leadIn: 0.04 },
  surf: { back: { lz: -0.36, a: 84 }, front: { lz: 0.27, a: 62 }, lx: 0.04, v: [2.9, 3.4] as const, drop: 1300, bottom: [26, 34] as const, cut: [30, 40] as const },
  snow: { front: { lz: 0.26, a: 75 }, back: { lz: -0.24, a: 96 }, lx: 0.03, v: [2.4, 2.8] as const, T: [1400, 1600] as const, psi: [24, 30] as const, turns: [4, 5] as const },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const G = 9.81;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r1 = (x: number) => Math.round(x * 10) / 10 + 0;
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
type Root = { x: number; y: number; z: number; yaw: number };
/** mulberry32 (door.ts): neighbouring seeds give unrelated draws. */
function rng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Keys [t, v] eased (smoothstep) between them, flat beyond. */
class Track {
  pts: [number, number][];
  constructor(v0: number) { this.pts = [[0, v0]]; }
  get last(): number { return this.pts[this.pts.length - 1][1]; }
  to(t0: number, t1: number, v: number): this {
    const lt = this.pts[this.pts.length - 1][0];
    const a = Math.max(t0, lt);
    if (a > lt) this.pts.push([a, this.last]);
    this.pts.push([Math.max(a + 1, t1), v]);
    return this;
  }
  at(t: number): number {
    const p = this.pts;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [ta, va] = p[i - 1], [tb, vb] = p[i]; return va + (vb - va) * ss((t - ta) / (tb - ta)); }
    return p[p.length - 1][1];
  }
}
/** Keys [t, v] linear between them (a speed: a push's ramp, the roll-out). */
class Lin {
  pts: [number, number][] = [];
  key(t: number, v: number): this { this.pts.push([t, v]); return this; }
  at(t: number): number {
    const p = this.pts;
    if (!p.length) return 0;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [ta, va] = p[i - 1], [tb, vb] = p[i]; return va + ((vb - va) * (t - ta)) / Math.max(1e-6, tb - ta); }
    return p[p.length - 1][1];
  }
}
/** An arm direction pose (left-arm terms in the chest frame: +x out, +y up, +z forward; the right arm mirrored). */
type AD = { u: [number, number, number]; f: [number, number, number] };
const ad = (u: [number, number, number], f: [number, number, number]): AD => ({ u, f });
const norm3 = (v: readonly number[]): [number, number, number] => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const mixAD = (a: AD, b: AD, w: number): AD => ({ u: norm3([lerp(a.u[0], b.u[0], w), lerp(a.u[1], b.u[1], w), lerp(a.u[2], b.u[2], w)]), f: norm3([lerp(a.f[0], b.f[0], w), lerp(a.f[1], b.f[1], w), lerp(a.f[2], b.f[2], w)]) });
const addAD = (a: AD, du: readonly number[], df: readonly number[] = du): AD => ({ u: norm3([a.u[0] + du[0], a.u[1] + du[1], a.u[2] + du[2]]), f: norm3([a.f[0] + df[0], a.f[1] + df[1], a.f[2] + df[2]]) });
const dirOf = (a: AD): ArmDir => ({ kind: 'dir', upper: norm3(a.u), fore: norm3(a.f) });
/** A timeline of arm poses (eased between keys). */
class ArmTrack {
  keys: { t: number; a: AD }[];
  constructor(a: AD) { this.keys = [{ t: 0, a }]; }
  to(t0: number, t1: number, a: AD): this { const l = this.keys[this.keys.length - 1]; if (t0 > l.t) this.keys.push({ t: t0, a: l.a }); this.keys.push({ t: Math.max(t0 + 1, t1), a }); return this; }
  at(t: number): AD {
    const k = this.keys;
    if (t <= k[0].t) return k[0].a;
    for (let i = 1; i < k.length; i++) if (t <= k[i].t) return mixAD(k[i - 1].a, k[i].a, ss((t - k[i - 1].t) / Math.max(1, k[i].t - k[i - 1].t)));
    return k[k.length - 1].a;
  }
}
const REST_AD = ad([0.13, -1, -0.02], [0.1, -1, 0.14]);

// ---------- the board's path ----------
/** A board pose (run frame): its centre on the floor, its heading (deg: + = toward +X), its lift (an ollie), pitch (nose up +), roll; its speed and turn rate (deg/s). */
export interface BPose { x: number; z: number; yaw: number; y: number; pitch: number; roll: number; v: number; turn: number }
/** A board's path integrated from its speed and heading (5 ms steps). */
class BoardPath {
  private dt = 5;
  private xs: number[] = [];
  private zs: number[] = [];
  constructor(x0: number, z0: number, private yaw: (t: number) => number, private v: (t: number) => number, total: number, private lift: (t: number) => number = () => 0, private pitch: (t: number) => number = () => 0, private roll: (t: number) => number = () => 0) {
    let x = x0, z = z0;
    for (let t = 0; t <= total + 200; t += this.dt) {
      this.xs.push(x); this.zs.push(z);
      const tm = t + this.dt / 2, sp = v(tm), a = yaw(tm) * DEG;
      x += sp * Math.sin(a) * this.dt / 1000; z += sp * Math.cos(a) * this.dt / 1000;
    }
  }
  at(t: number): BPose {
    const i = Math.max(0, Math.min(this.xs.length - 2, Math.floor(t / this.dt))), u = clamp01((t - i * this.dt) / this.dt);
    return { x: lerp(this.xs[i], this.xs[i + 1], u), z: lerp(this.zs[i], this.zs[i + 1], u), yaw: this.yaw(t), y: this.lift(t), pitch: this.pitch(t), roll: this.roll(t), v: this.v(t), turn: (this.yaw(t + 10) - this.yaw(t - 10)) / 0.02 };
  }
}
const toW = (b: { x: number; z: number; yaw: number }, lx: number, lz: number) => { const o = yawV(b.yaw, V(lx, 0, lz)); return { x: b.x + o.x, z: b.z + o.z }; };
const toL = (b: { x: number; z: number; yaw: number }, x: number, z: number) => { const o = yawV(-b.yaw, V(x - b.x, 0, z - b.z)); return { x: o.x, z: o.z }; };

// ---------- the feet ----------
/** A foot's hold: on the board (its spot in the board's frame, its yaw against the board's heading) or on the floor (a world spot). */
type Hold = { t0: number; t1: number; kind: 'board'; lx: number; lz: number; ryaw: number } | { t0: number; t1: number; kind: 'ground'; x: number; z: number; yaw: number };
interface FootAt { x: number; z: number; yaw: number; lift: number; pitch: number; on: boolean }
/** A foot over time: its holds, and the steps between them (interpolated in the board's frame when one end is on it; an arc). */
function footOf(holds: Hold[], board: BoardPath, top: number, arcs: number[]): (t: number) => FootAt {
  const H = [...holds].sort((a, b) => a.t0 - b.t0);
  const atHold = (h: Hold, t: number, bp: BPose): FootAt => {
    if (h.kind === 'ground') return { x: h.x, z: h.z, yaw: h.yaw, lift: 0, pitch: 0, on: false };
    const w = toW(bp, h.lx, h.lz);
    return { x: w.x, z: w.z, yaw: bp.yaw + h.ryaw, lift: top + bp.y, pitch: 0, on: true };
  };
  return (t) => {
    const bp = board.at(t);
    for (let i = 0; i < H.length; i++) {
      const h = H[i];
      if (t <= h.t1 || i === H.length - 1) {
        if (t >= h.t0 || i === 0) return atHold(h, t, bp);
        const a = H[i - 1], u = (t - a.t1) / Math.max(1, h.t0 - a.t1), arc = arcs[i] ?? 0.06;
        // (off the floor the foot lifts before it travels, onto the floor it has stopped travelling as it lands)
        const w = ss(((a.kind === 'ground' ? u - 0.08 : u) / (1 - (a.kind === 'ground' ? 0.08 : 0) - (h.kind === 'ground' ? 0.08 : 0))));
        const A = atHold(a, t, bp), B = atHold(h, t, bp);
        let x: number, z: number;
        if (a.kind === 'ground' && h.kind === 'ground') { x = lerp(A.x, B.x, w); z = lerp(A.z, B.z, w); }
        else {
          const la = a.kind === 'board' ? { x: a.lx, z: a.lz } : toL(bp, a.x, a.z), lb = h.kind === 'board' ? { x: h.lx, z: h.lz } : toL(bp, h.x, h.z);
          const p = toW(bp, lerp(la.x, lb.x, w), lerp(la.z, lb.z, w));
          x = p.x; z = p.z;
        }
        let dy = (B.yaw - A.yaw) % 360; if (dy > 180) dy -= 360; if (dy < -180) dy += 360;
        // (the foot turns early in its step: the hips turn with the body, never far from the feet)
        return { x, z, yaw: A.yaw + dy * (a.kind === 'ground' && h.kind === 'board' ? ss(Math.min(1, u / 0.55)) : ss(u)), lift: lerp(A.lift, B.lift, w) + arc * Math.sin(Math.PI * clamp01(u)) ** 0.6, pitch: 0, on: false };
      }
    }
    return atHold(H[H.length - 1], t, bp);
  };
}

// ---------- the routine ----------
export interface BoardKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
export interface BoardHeldRec { object: 'pole'; side: 'l' | 'r'; t0: number; t1: number }
export interface BoardEvents {
  /** Skateboard: each push's ground contact [t0, t1]. */
  pushes: [number, number][];
  /** The ollie's flight [t0, t1] (both feet up with the board). */
  air: [number, number][];
  /** Carves / turns [t0, t1] and their side (+1 left / toe-side for a side-on rider... the turn's sign: + = the heading increasing). */
  turns: { t0: number; t1: number; dir: 1 | -1 }[];
  /** Ski: the pole plants (the tip on the snow at t) and their side. */
  plants: { t: number; side: 'l' | 'r' }[];
  /** Windows where the body moves over its support (a push, a carve's lean, the mount, an ollie): the judge's balance is not asked there. */
  dyn: [number, number][];
  /** Ice skates (ride.ts): each blade's windows on the ice while it slides [side, t0, t1] (the judge's foot_sliding exemption). */
  glides?: [string, number, number][];
}
export interface BoardRoutine {
  keys: BoardKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The board seat (run frame): the kind, the boards' paths ([tMs, x, z, yaw, y, pitch, roll]), the scenery's area, the wave's side. */
  seat: { kind: 'skateboard' | 'skis' | 'surfboard' | 'snowboard' | 'bicycle' | 'kayak' | 'canoe' | 'iceskates' | 'car' | 'horse' | 'roping'; board: BoardKind; paths: number[][][]; area: [number, number, number, number]; wave?: number };
  held: BoardHeldRec[];
  events: BoardEvents;
  /** Per key: the feet on the board (the sole's gap to the deck, m; NaN off it) — the metrics' cross-check. */
  gap: number[];
}
export interface BoardInput { run: BoardRun; from: JointPose; rest: JointPose; seed?: number }

/** One frame's body: the pelvis (run frame), its height, the heading, the trunk; the arms (direction poses) and the look. */
interface BodyAt { px: number; pz: number; hy: number; yaw: number; lean: number; roll: number; twist: number; arms: { l: AD; r: AD }; look: Vector3; lookW: number; pitch: number }
interface Prog {
  total: number;
  boards: BoardPath[];
  kind: BoardKind;
  feet: (t: number) => { l: FootAt; r: FootAt };
  body: (t: number) => BodyAt;
  /** Ski: the pole goal per hand (the tip's world point, the pole's direction, the inward palm). */
  poles?: (t: number, s: 'l' | 'r') => { tip: Vector3; dir: Vector3; inward: Vector3 };
  events: BoardEvents;
  wave?: number;
}

export function boardRoutine(inp: BoardInput): BoardRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 9277);
  const C = ctxOf(rest);
  const prog = spec.sport === 'skate' ? skateProg(spec, C, R) : spec.sport === 'ski' ? skiProg(C, R) : spec.sport === 'surf' ? surfProg(C, R) : snowProg(C, R);
  const total = Math.round(prog.total);
  // ---------- frames ----------
  const keys: BoardKey[] = [];
  const gaps: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  const ts = [...times].sort((a, b) => a - b);
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const PH = HANDTOOL_HAND.pole;
  for (const [i, tt] of ts.entries()) {
    const B = prog.body(tt), Fe = prog.feet(tt);
    const plant = (f: FootAt): LegPlant => ({ kind: 'plant', x: f.x, z: f.z, pitch: f.pitch, yaw: f.yaw, lift: f.lift });
    const F: DFrame = { px: B.px, pz: B.pz, hy: B.hy, yaw: B.yaw, lean: B.lean, roll: B.roll, twist: B.twist, legs: { l: plant(Fe.l), r: plant(Fe.r) }, arms: { l: dirOf(B.arms.l), r: dirOf(B.arms.r) }, look: { pt: B.look, w: B.lookW } };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    if (prog.poles) {
      // the hands on the poles: the tip (a hand-terms point of the held pole) on its target with the hand's turn given
      // (the pole's line, the palm inward), solved in the root's own frame (handtool.ts)
      const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
      for (const sd of ['l', 'r'] as const) {
        const pg = prog.poles(tt, sd);
        const A = handAxesFor(sd, PH.u, pg.dir, [1, 0, 0], pg.inward);
        const goal: Goal = { side: sd, pt: pg.tip, e: PH.tip as unknown as HandPt, fingers: A.f, palm: A.n, sw: 25 };
        const loc: Goal = { ...goal, pt: yawV(-root.yaw, V(goal.pt.x - root.x, 0, goal.pt.z - root.z)).setY(goal.pt.y), fingers: yawV(-root.yaw, goal.fingers), palm: yawV(-root.yaw, goal.palm) };
        let c = grips.get(sd);
        if (!c) { c = bestGrip(j, rootL, loc); grips.set(sd, c); }
        const gl0 = gripped(loc, c);
        let r = solveGoal(j, rootL, gl0, prevWrist[sd]);
        if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, gl0); if (r2.err < r.err - 0.004) r = r2; }
        // a long pole: an orientation past the wrist's range swings the tip off its target; ease the hand's turn toward
        // the one it reached and solve again (handtool.ts)
        if (r.err > 0.004) {
          let gl = gl0;
          for (let it = 0; it < 5 && r.err > 0.004; it++) {
            const hf = handFrameOf(fkFull({ ...j, ...r.arm } as JointPose, rootL), sd);
            gl = { ...gl, fingers: gl.fingers.clone().lerp(hf.fingers, 0.85).normalize(), palm: gl.palm.clone().lerp(hf.palm, 0.85).normalize() };
            const r2 = solveGoal(j, rootL, gl, r.arm[`${sd}_wrist`] as Euler);
            if (r2.err < r.err) r = r2; else break;
          }
        }
        for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
        prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      }
    }
    addHead(j, { pitch: B.pitch });
    let out = j;
    if (tt < BOARD.blendIn && spec.sport === 'skate') {
      out = { ...j } as JointPose;
      const w = ss(tt / BOARD.blendIn);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: tt, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    // the soles' gap to the deck where a foot stands on it
    const fk = fkFull(out, root);
    const g = (['l', 'r'] as const).map((s) => (Fe[s].on ? Math.abs(fk.pos[`${s}_ankle`].y - 0.08 - Fe[s].lift) : NaN)).filter((x) => Number.isFinite(x));
    gaps.push(g.length ? Math.max(...g) : NaN);
  }
  // ---------- the seat ----------
  const paths = prog.boards.map((b) => {
    const rows: number[][] = [];
    for (let t = 0; t <= total; t += FRAME_MS) { const p = b.at(t); rows.push([Math.round(t), r3(p.x), r3(p.z), r1(p.yaw), r3(p.y), r1(p.pitch), r1(p.roll)]); }
    const p = b.at(total); rows.push([total, r3(p.x), r3(p.z), r1(p.yaw), r3(p.y), r1(p.pitch), r1(p.roll)]);
    return rows;
  });
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const rows of paths) for (const r of rows) { x0 = Math.min(x0, r[1]); z0 = Math.min(z0, r[2]); x1 = Math.max(x1, r[1]); z1 = Math.max(z1, r[2]); }
  // (the scenery: wide along the travel, so the camera following the rider never sees its end; the surf's wave 3 m
  // behind the path, the ski run's pines 2.5 m off it)
  const alongX = x1 - x0 >= z1 - z0;
  const mt = 12, ml = prog.kind === 'surf' ? 3 : 2.5;
  const area: [number, number, number, number] = alongX ? [r3(x0 - mt), r3(z0 - ml), r3(x1 + mt), r3(z1 + ml)] : [r3(x0 - ml), r3(z0 - mt), r3(x1 + ml), r3(z1 + mt)];
  const seatKind = prog.kind === 'skate' ? 'skateboard' : prog.kind === 'ski' ? 'skis' : prog.kind === 'surf' ? 'surfboard' : 'snowboard';
  const held: BoardHeldRec[] = prog.poles ? [{ object: 'pole', side: 'l', t0: 0, t1: -1 }, { object: 'pole', side: 'r', t0: 0, t1: -1 }] : [];
  return { keys, durationMs: total, beatMs, seat: { kind: seatKind, board: prog.kind, paths, area, ...(prog.wave !== undefined ? { wave: prog.wave } : {}) }, held, events: prog.events, gap: gaps };
}

type Ctx = ReturnType<typeof ctxOf>;
const pick = (R: () => number, a: readonly [number, number]) => lerp(a[0], a[1], R());

// ---------- skateboard ----------
function skateProg(spec: BoardSpec, C: Ctx, R: () => number): Prog {
  const P = BOARD.skate, S = BOARD_PROPS.skate;
  const m = spec.goofy ? -1 : 1;
  /** The board's heading: along +X (the rider's left: regular); goofy along -X. */
  const head0 = m * 90;
  const ev: BoardEvents = { pushes: [], air: [], turns: [], plants: [], dyn: [] };
  const front: 'l' | 'r' = m > 0 ? 'l' : 'r', back: 'l' | 'r' = m > 0 ? 'r' : 'l';
  // the board lies at the rider's front-foot side, its centreline a little behind the toes' line
  const bx0 = -0.05 * m, bz0 = -0.16;
  const nPush = R() < 0.4 ? 2 : 3;
  const ollie = spec.ollie ?? R() < 0.5;
  const speed = new Lin().key(0, 0);
  const yawT = new Track(head0);
  // ---- the mount and the pushes ----
  const c0 = P.mount.step[1] + 60;
  let t = c0;
  const pushes: [number, number, number][] = [];
  let v = 0;
  speed.key(c0, 0);
  for (let i = 0; i < nPush; i++) {
    const dur = (nPush === 2 ? P.push.contact2[i] : P.push.contact[i]) * (0.95 + 0.1 * R());
    const v1 = (nPush === 2 ? P.push.speed2[i] : P.push.speed[i]) * (0.96 + 0.08 * R());
    pushes.push([t, t + dur, v1]);
    speed.key(t + dur, v1);
    v = v1;
    t += dur;
    if (i < nPush - 1) { const sw = P.push.swing; v -= (P.decel * sw) / 1000; speed.key(t + sw, v); t += sw; }
  }
  const pushEnd = t;
  // the back foot to the tail; the turn side-on
  const tailLand = pushEnd + P.tail;
  const rideAt = tailLand + 250;
  // ---- the glide, the carves, the ollie ----
  let tc = rideAt + lerp(P.glide[0], P.glide[1], R());
  const toe = pick(R, P.carve.toe), heel = pick(R, P.carve.heel);
  // toe-side: the heading toward the rider's facing (+Z): the yaw toward 0 (regular: 90 -> 90 - toe)
  const carve0 = tc;
  yawT.to(tc, tc + P.carve.ms[0], head0 - m * toe);
  ev.turns.push({ t0: Math.round(tc), t1: Math.round(tc + P.carve.ms[0]), dir: -m as 1 | -1 });
  tc += P.carve.ms[0];
  yawT.to(tc, tc + P.carve.ms[1], head0 + m * heel);
  ev.turns.push({ t0: Math.round(tc), t1: Math.round(tc + P.carve.ms[1]), dir: m as 1 | -1 });
  tc += P.carve.ms[1];
  yawT.to(tc, tc + P.carve.ms[2], head0);
  tc += P.carve.ms[2];
  ev.dyn.push([Math.round(carve0 - 150), Math.round(tc + 100)]);
  let olT: { c: number; a0: number; a1: number; l1: number } | undefined;
  if (ollie) {
    const c = tc + 300;
    const a0 = c + P.ollie.crouch, a1 = a0 + P.ollie.air;
    olT = { c, a0, a1, l1: a1 + P.ollie.land };
    ev.air.push([Math.round(a0), Math.round(a1)]);
    ev.dyn.push([Math.round(c), Math.round(a1 + P.ollie.land + P.ollie.recover)]);
    tc = a1 + P.ollie.land + P.ollie.recover;
  }
  const total = tc + P.end + 300;
  // the roll-out: a slow decel from the last push's speed
  const vEnd = Math.max(0.9, v - (P.decel * (total - pushEnd)) / 1000);
  speed.key(total + 200, vEnd);
  const lift = (tt: number) => {
    if (!olT) return 0;
    const u = (tt - olT.a0) / (olT.a1 - olT.a0);
    return u <= 0 || u >= 1 ? 0 : 4 * P.ollie.h * u * (1 - u) * (u < 0.5 ? 1 : 1);
  };
  const pitchF = (tt: number) => (olT ? 13 * bump(tt, olT.a0 - 40, olT.a0 + 160) - 4 * bump(tt, olT.a0 + 160, olT.a1) : 0);
  const board = new BoardPath(bx0, bz0, (tt) => yawT.at(tt), (tt) => speed.at(tt), total, lift, pitchF);
  // ---- the feet ----
  const b0 = board.at(0);
  const holds: Record<'l' | 'r', Hold[]> = { l: [], r: [] };
  const arcs: Record<'l' | 'r', number[]> = { l: [], r: [] };
  const hold = (s: 'l' | 'r', h: Hold, arc = 0.06) => { holds[s].push(h); arcs[s].push(arc); };
  hold(front, { t0: 0, t1: P.mount.step[0], kind: 'ground', x: C.foot[front].x, z: C.foot[front].z, yaw: 0 });
  hold(back, { t0: 0, t1: P.mount.pivot[0], kind: 'ground', x: C.foot[back].x, z: C.foot[back].z, yaw: 0 });
  // (the push foot beside the board on the rider's push side: the board's right for regular)
  const landL = { lx: m * P.push.land.lx, lz: P.push.land.lz };
  {
    const g = toW(b0, landL.lx, 0.0);
    hold(back, { t0: P.mount.pivot[1], t1: pushes[0][0], kind: 'ground', x: g.x, z: g.z, yaw: head0 - m * 35 }, 0.065);
    hold(front, { t0: P.mount.step[1], t1: pushEnd + P.tail - 80, kind: 'board', lx: m * P.front.push.lx, lz: P.front.push.lz, ryaw: -m * P.front.push.a }, 0.11);
  }
  for (let i = 0; i < pushes.length; i++) {
    const [a, z] = pushes[i];
    ev.pushes.push([Math.round(a), Math.round(z)]);
    if (i === 0) continue;
    const g = toW(board.at(a), landL.lx, landL.lz);
    hold(back, { t0: a, t1: z, kind: 'ground', x: g.x, z: g.z, yaw: board.at(a).yaw - m * 6 }, P.push.arc);
  }
  // the first push's contact is the mount's ground hold: extend it through the contact
  {
    const h0 = holds[back][1] as Extract<Hold, { kind: 'ground' }>;
    h0.t1 = pushes[0][1];
  }
  hold(back, { t0: tailLand, t1: total + 1000, kind: 'board', lx: m * P.back.ride.lx, lz: P.back.ride.lz, ryaw: -m * P.back.ride.a }, 0.12);
  // the front foot swivels on the deck from forward to across (a shuffle)
  hold(front, { t0: tailLand + 220, t1: total + 1000, kind: 'board', lx: m * P.front.ride.lx, lz: P.front.ride.lz, ryaw: -m * P.front.ride.a }, 0.015);
  // (the mount and the pushing: the body moves over its support, a gait on one foot and the board)
  ev.dyn.push([Math.round(P.mount.pivot[0]), Math.round(rideAt + 200)]);
  const footL = footOf(holds.l, board, S.top, arcs.l), footR = footOf(holds.r, board, S.top, arcs.r);
  // ---- the body ----
  const p0 = toL(b0, 0, 0);
  const plx = new Track(p0.x), plz = new Track(p0.z), relYaw = new Track(-m * 90), hy = new Track(C.hyStand), lean = new Track(0), roll = new Track(0), twist = new Track(0);
  // mount: facing the way the board points, the weight onto the front foot
  relYaw.to(240, P.mount.step[1], -m * 10);
  plx.to(220, P.mount.step[1] + 80, m * -0.095);
  plz.to(220, P.mount.step[1] + 80, 0.06);
  hy.to(300, P.mount.step[1], C.hyStand - 0.035);
  lean.to(200, P.mount.step[1], 10);
  // the pushes: the pelvis down over the bent front knee in each contact, back up a little in the swing
  // (and the weight onto the front foot over the board as the kick foot swings forward again)
  for (const [i, [a, z]] of pushes.entries()) {
    hy.to(a - 80, z, C.hyStand - 0.1); lean.to(a - 80, z, 20); plz.to(a - 80, z, 0.05); plx.to(a - 80, z, m * -0.095);
    if (i < pushes.length - 1) { hy.to(z + 30, z + 260, C.hyStand - 0.045); lean.to(z + 30, z + 260, 11); plz.to(z + 20, z + 250, 0.13); plx.to(z + 20, z + 250, m * -0.06); }
  }
  // onto the tail and side-on
  relYaw.to(pushEnd + 80, rideAt + 120, -m * (90 - P.open));
  plx.to(pushEnd + 60, rideAt + 60, 0.005 * m);
  plz.to(pushEnd + 60, rideAt + 60, (P.front.ride.lz + P.back.ride.lz) / 2 + 0.005);
  hy.to(pushEnd + 100, rideAt + 200, C.hyStand + S.top - 0.1);
  lean.to(pushEnd + 100, rideAt + 200, 9);
  twist.to(pushEnd + 100, rideAt + 200, m * 8);
  // the ollie: crouch, extend with the pop, tuck in the air, absorb the landing
  if (olT) {
    hy.to(olT.c, olT.a0, C.hyStand + S.top - 0.2);
    lean.to(olT.c, olT.a0, 20);
    hy.to(olT.a0, olT.a0 + 140, C.hyStand + S.top - 0.08);
    hy.to(olT.a0 + 140, olT.a1, C.hyStand + S.top - 0.13);
    lean.to(olT.a0, olT.a1, 12);
    hy.to(olT.a1, olT.l1, C.hyStand + S.top - 0.19);
    hy.to(olT.l1, olT.l1 + P.ollie.recover, C.hyStand + S.top - 0.1);
    lean.to(olT.l1, olT.l1 + P.ollie.recover, 9);
  }
  // the arms: hanging loose in the push (counter-swinging the kick), out for balance in the ride
  const swing = (side: 'l' | 'r', fwd: number): AD => addAD(ad([0.18, -0.97, 0.06], [0.12, -0.75, 0.6]), [0.04 * (side === front ? 1 : 0.5), 0.06 * Math.abs(fwd), 0.35 * fwd], [0, 0.1 * Math.abs(fwd), 0.3 * fwd]);
  const lead = ad([0.82, -0.45, 0.28], [0.86, -0.2, 0.42]), trail = ad([0.6, -0.74, 0.08], [0.5, -0.55, 0.5]);
  const ph = R() * Math.PI * 2;
  const body = (tt: number): BodyAt => {
    const bp = board.at(tt);
    const ry = relYaw.at(tt), yaw = bp.yaw + ry;
    // the carve's lean: the centripetal acceleration (v x turn rate) toward the turn's centre; for a side-on rider the
    // centre is toward the toes (forward) or the heels (back): the pelvis over the inside edge, the trunk with it
    const acc = (bp.v * bp.turn * DEG);
    const tilt = Math.atan2(acc, G) / DEG;
    // (+ = toward the rider's facing: a heading turning toward +Z for regular)
    const toeLean = -m * tilt;
    const sway = (tt > rideAt ? 1 : 0) * (2.2 * Math.sin((2 * Math.PI * tt) / 2300 + ph));
    const lv = lean.at(tt) + 1.3 * toeLean + 0.4 * sway;
    const pl = toW(bp, plx.at(tt), plz.at(tt));
    const fw = yawV(yaw, V(0, 0, 1));
    const shift = 0.012 * toeLean + 0.004 * sway;
    const px = pl.x + fw.x * shift, pz = pl.z + fw.z * shift;
    // arms: in the push the arm on the kick's side swings with the kick (the other against it)
    let arms: { l: AD; r: AD };
    const ride = ramp(tt, pushEnd + 100, rideAt + 250);
    let fwd = 0;
    for (const [a, z] of pushes) if (tt > a - 200 && tt < z + 250) fwd = Math.sin(Math.PI * clamp01((tt - a + 200) / (z - a + 450)));
    const pushArms = { [front]: swing(front, 0.6 * fwd), [back]: swing(back, -0.5 * fwd) } as { l: AD; r: AD };
    const bal = 0.12 * Math.sin((2 * Math.PI * tt) / 1700 + ph) + 0.012 * toeLean;
    const air = olT ? bump(tt, olT.a0 - 60, olT.l1 + 100) : 0;
    const rideArms = { [front]: addAD(lead, [0, bal + 0.25 * air, 0.02 * toeLean]), [back]: addAD(trail, [0, -bal + 0.2 * air, 0.03 * toeLean]) } as { l: AD; r: AD };
    arms = { l: mixAD(pushArms.l, rideArms.l, ride), r: mixAD(pushArms.r, rideArms.r, ride) };
    if (tt < 600) { const w = ss(tt / 600); arms = { l: mixAD(REST_AD, arms.l, w), r: mixAD(REST_AD, arms.r, w) }; }
    // the eyes down the line ahead (a little toward the facing side)
    const ahead = yawV(bp.yaw, V(0, 0, 3.6)), side = yawV(yaw, V(0, 0, 1.1));
    const look = V(bp.x + ahead.x + side.x * ride, 0.35, bp.z + ahead.z + side.z * ride);
    const down = tt < pushEnd ? 0.5 : 0;
    return { px, pz, hy: hy.at(tt) - 0.004 * Math.abs(toeLean), yaw, lean: lv, roll: roll.at(tt), twist: twist.at(tt), arms, look, lookW: 0.85, pitch: 8 * down };
  };
  return { total, boards: [board], kind: 'skate', feet: (tt) => ({ l: footL(tt), r: footR(tt) }), body, events: ev };
}

// ---------- ski ----------
function skiProg(C: Ctx, R: () => number): Prog {
  const P = BOARD.ski, S = BOARD_PROPS.ski, PH = HANDTOOL_HAND.pole;
  const ev: BoardEvents = { pushes: [], air: [], turns: [], plants: [], dyn: [] };
  const T = pick(R, P.T), psiMax = pick(R, P.psi), nT = Math.round(pick(R, P.turns)), vMax = pick(R, P.v);
  const tPush = 600, tTurn = tPush + P.pushMs;
  // the turns: the heading psi = psiMax sin(pi (t - t1) / T), the amplitude eased in over the first half turn; the
  // transitions (psi at its extremes, the edges change) at t1 + T/2 + kT; the last one turns on across the hill to a stop
  const firstSide = R() < 0.5 ? 1 : -1;
  const extremes: number[] = [];
  for (let k = 0; k < nT; k++) extremes.push(tTurn + T / 2 + k * T);
  const tStop = extremes[extremes.length - 1];
  const total = tStop + P.stop + P.hold;
  const psiF = (t: number) => {
    if (t <= tTurn) return 0;
    if (t <= tStop) return firstSide * psiMax * Math.sin((Math.PI * (t - tTurn)) / T) * (0.35 + 0.65 * ramp(t, tTurn, tTurn + T / 2));
    // the stop: turning on across the hill (the same way), the skis skidding sideways
    const s = Math.sign(Math.sin((Math.PI * (tStop - tTurn)) / T)) * firstSide;
    return s * lerp(psiMax, 78, ss((t - tStop) / (P.stop * 0.8)));
  };
  const speed = new Lin().key(0, 0).key(tPush, 0).key(tTurn, P.v0).key(tTurn + 2 * T, vMax).key(tStop, vMax).key(tStop + P.stop, 0).key(total + 300, 0);
  const path = new BoardPath(0, 0, psiF, (t) => speed.at(t), total);
  const skid = (t: number) => (t <= tStop ? 0 : Math.sign(psiF(t)) * 14 * bump(t, tStop + 100, tStop + P.stop + 200));
  // each ski: under its boot (the ankle), the inside ski a little ahead
  const lean = (t: number) => { const p = path.at(t); return Math.atan2(p.v * p.turn * DEG, G); };
  const skiAt = (t: number, s: 'l' | 'r') => {
    const p = path.at(t), hd = p.yaw + skid(t);
    const k = s === 'l' ? 1 : -1;
    const phi = lean(t);
    // inside = the side the turn's centre is on (+ = left)
    const inside = Math.sign(phi) === k ? 1 : 0;
    const o = yawV(hd, V(k * P.half, 0, P.leadIn * inside * Math.min(1, Math.abs(phi) / 0.3)));
    return { x: p.x + o.x, z: p.z + o.z, yaw: hd };
  };
  const boards = (['l', 'r'] as const).map((s) => new SkiPath(skiAt, s, total));
  for (let k = 0; k < extremes.length - 1; k++) ev.turns.push({ t0: Math.round(extremes[k] - T / 2), t1: Math.round(extremes[k] + T / 2), dir: (Math.sign(psiF(extremes[k])) > 0 ? -1 : 1) as 1 | -1 });
  ev.dyn.push([Math.round(tPush - 100), Math.round(total)]);
  // the pole plants: at each transition, on the side of the coming turn's centre (the downhill pole); the push off
  // plants both
  const plants: { t: number; side: 'l' | 'r' }[] = [];
  for (const te of extremes.slice(0, -1)) plants.push({ t: te - 40, side: psiF(te) > 0 ? 'r' : 'l' });
  // (the stop's plant: the downhill pole as the skis come across)
  plants.push({ t: tStop + 120, side: psiF(tStop) > 0 ? 'r' : 'l' });
  ev.plants.push(...plants.map((p) => ({ t: Math.round(p.t), side: p.side })));
  const pushPlant = tPush + 220;
  ev.plants.push({ t: Math.round(pushPlant), side: 'l' }, { t: Math.round(pushPlant), side: 'r' });
  ev.plants.sort((a, b) => a.t - b.t);
  ev.pushes.push([Math.round(pushPlant), Math.round(pushPlant + 420)]);
  // ---- the body ----
  const flex = new Track(0).to(150, 650, 1);
  const crunch = (t: number) => bump(t, pushPlant - 120, pushPlant + 620);
  const ph = R() * Math.PI * 2;
  const body = (t: number): BodyAt => {
    const p = path.at(t), phi = lean(t);
    const hd = p.yaw + skid(t);
    // the hips over the skis shifted to the inside (the inclination, hips and knees angulating: the upper body less)
    const lat = yawV(hd, V(1, 0, 0));
    const sh = Math.max(-0.17, Math.min(0.17, 0.62 * Math.tan(phi)));
    const px = p.x + lat.x * sh, pz = p.z + lat.z * sh;
    const deep = Math.min(1, Math.abs(phi) / 0.35);
    const hy = C.hyStand + S.top - flex.at(t) * (0.1 + 0.035 * deep) - 0.06 * crunch(t) + 0.015 * Math.sin((2 * Math.PI * t) / 1900 + ph) * flex.at(t);
    // the pelvis turns a third of the skis' heading, the chest back toward the fall line (downhill: yaw 0)
    // (the hips never more than ~24 deg off the skis: the hip's rotation range; a stop's skis across the hill turn them)
    const yaw = hd - Math.max(-24, Math.min(24, 0.64 * hd));
    const twist = -0.75 * yaw;
    const lv = flex.at(t) * 13 + 22 * crunch(t);
    // (+ roll leans to the right: the inside lean toward + phi = left is a negative roll)
    const roll = (-phi / DEG) * 0.75;
    const look = V(p.x * 0.6, 0.2, p.z + 6);
    return { px, pz, hy, yaw, lean: lv, roll, twist, arms: { l: REST_AD, r: REST_AD }, look, lookW: 0.7, pitch: 6 };
  };
  // ---- the poles ----
  // Each pole is held at the hand's nominal spot (forward of the pelvis, out to the side, about the belt) and points
  // back and out, its tip a little above the snow. A plant swings it forward by its direction (the wrist), the hand
  // rising only as far as the tip must clear the snow, sets the tip on the snow ahead and out of the boot (where the
  // pole's length reaches from the hand), holds it there as the skier passes (the hand rides up the pole's line), then
  // lets it trail again.
  const L = PH.len;
  const nominal = (t: number, s: 'l' | 'r') => {
    const k = s === 'l' ? 1 : -1;
    const b = body(t);
    const chestYaw = b.yaw + b.twist * 0.8;
    const fl = flex.at(t);
    const Gn = V(b.px, 0, b.pz).add(yawV(chestYaw, V(k * lerp(0.24, 0.3, fl), 0, lerp(0.1, 0.33, fl)))).setY(b.hy + lerp(-0.08, 0.06, fl));
    // trailing: the tip behind and out, a little above the snow (standing still at the start: resting on it)
    const th = lerp(0.015, 0.12, fl);
    const hz = Math.sqrt(Math.max(0.05, L * L - (Gn.y - th) ** 2));
    const d = yawV(chestYaw, V(k * lerp(0.45, 0.32, fl), 0, -0.95)).normalize();
    const trail = V(d.x * hz, th - Gn.y, d.z * hz).normalize();
    return { Gn, trail, chestYaw, k };
  };
  const plantTip = new Map<number, Vector3>();
  const tipOf = (pi: number) => {
    let P0 = plantTip.get(pi);
    if (!P0) {
      const pl = ev.plants[pi];
      const n = nominal(pl.t, pl.side);
      const hz = Math.sqrt(Math.max(0.05, L * L - n.Gn.y * n.Gn.y));
      const d = yawV(n.chestYaw, V(n.k * 0.62, 0, 0.78)).normalize();
      P0 = V(n.Gn.x + d.x * hz, 0, n.Gn.z + d.z * hz);
      plantTip.set(pi, P0);
    }
    return P0;
  };
  const SW = 320, PIN = 130, REL = 330;
  const poles = (t: number, s: 'l' | 'r') => {
    const n = nominal(t, s);
    let G = n.Gn.clone(), dir = n.trail.clone();
    for (let pi = 0; pi < ev.plants.length; pi++) {
      const pl = ev.plants[pi];
      if (pl.side !== s || t < pl.t - SW || t > pl.t + PIN + REL) continue;
      const P0 = tipOf(pi);
      if (t < pl.t) {
        // the swing forward: the direction turned from trailing to the plant's
        const w = ss((t - pl.t + SW) / SW);
        dir = n.trail.clone().lerp(P0.clone().sub(n.Gn).normalize(), w).normalize();
      } else if (t <= pl.t + PIN) {
        // (the hand eases onto the pole's line as the skier passes the planted tip)
        dir = P0.clone().sub(n.Gn).normalize();
        G = n.Gn.clone().lerp(P0.clone().addScaledVector(dir, -L), ss((t - pl.t) / 90));
      } else {
        // the release: the hand back to its spot, the pole back to trailing
        const e = nominal(pl.t + PIN, s);
        const d0 = P0.clone().sub(e.Gn).normalize();
        const off = P0.clone().addScaledVector(d0, -L).sub(e.Gn);
        const w = ss((t - pl.t - PIN) / REL);
        G = n.Gn.clone().addScaledVector(off, 1 - w);
        dir = d0.lerp(n.trail, w).normalize();
      }
    }
    // the tip never under the snow: the hand lifts
    const ty = G.y + L * dir.y;
    if (ty < 0.0) G.y -= ty;
    const tip = G.clone().addScaledVector(dir, L);
    const inward = yawV(n.chestYaw, V(-n.k, 0, 0.15)).normalize();
    return { tip, dir, inward };
  };
  const feet = (t: number) => {
    const f = (s: 'l' | 'r'): FootAt => { const p = skiAt(t, s); return { x: p.x, z: p.z, yaw: p.yaw, lift: S.top, pitch: 0, on: true }; };
    return { l: f('l'), r: f('r') };
  };
  return { total, boards: boards as unknown as BoardPath[], kind: 'ski', feet, body, poles, events: ev };
}
/** A ski's path: its centre under the boot (the ankle's spot plus half the foot ahead). */
class SkiPath {
  constructor(private f: (t: number, s: 'l' | 'r') => { x: number; z: number; yaw: number }, private s: 'l' | 'r', private total: number) { void this.total; }
  at(t: number): BPose { const p = this.f(t, this.s); const o = yawV(p.yaw, V(0, 0, 0.06)); return { x: p.x + o.x, z: p.z + o.z, yaw: p.yaw, y: 0, pitch: 0, roll: 0, v: 0, turn: 0 }; }
}

// ---------- surf / snowboard: a side-on rider on one board (the feet always on it) ----------
function rideOnBoard(kind: 'surf' | 'snow', C: Ctx, R: () => number, board: BoardPath, stance: { front: { lx: number; lz: number; a: number }; back: { lx: number; lz: number; a: number } }, opts: { settle: number; crouch: (t: number) => number; pump: (t: number) => number; arms: (t: number, tilt: number) => { lead: AD; trail: AD }; total: number; ev: BoardEvents; wave?: number; toe?: number }): Prog {
  const S = BOARD_PROPS[kind];
  const b0 = board.at(0);
  const m = 1;
  const front: 'l' | 'r' = 'l', back: 'l' | 'r' = 'r';
  // the feet on the deck from the start (the stance's spots under the rest stance), shuffled out wide
  const l0 = toL(b0, C.foot[front].x, C.foot[front].z), r0 = toL(b0, C.foot[back].x, C.foot[back].z);
  const holds: Record<'l' | 'r', Hold[]> = { l: [], r: [] };
  holds[front].push({ t0: 0, t1: 150, kind: 'board', lx: l0.x, lz: l0.z, ryaw: -90 }, { t0: opts.settle - 400, t1: opts.total + 1000, kind: 'board', lx: m * stance.front.lx, lz: stance.front.lz, ryaw: -m * stance.front.a });
  holds[back].push({ t0: 0, t1: opts.settle - 340, kind: 'board', lx: r0.x, lz: r0.z, ryaw: -90 }, { t0: opts.settle, t1: opts.total + 1000, kind: 'board', lx: m * stance.back.lx, lz: stance.back.lz, ryaw: -m * stance.back.a });
  const footL = footOf(holds.l, board, S.top, [0, 0.05]), footR = footOf(holds.r, board, S.top, [0, 0.05]);
  const p0 = toL(b0, 0, 0);
  const plx = new Track(p0.x).to(100, opts.settle, 0.0), plz = new Track(p0.z).to(100, opts.settle, (stance.front.lz + stance.back.lz) / 2 + 0.005);
  const relYaw = new Track(-90).to(100, opts.settle + 200, -90 + (kind === 'surf' ? 14 : 10));
  const twist = new Track(0).to(200, opts.settle + 300, kind === 'surf' ? 14 : 8);
  const ph = R() * Math.PI * 2;
  const body = (t: number): BodyAt => {
    const bp = board.at(t);
    const yaw = bp.yaw + relYaw.at(t);
    const acc = bp.v * bp.turn * DEG;
    const tilt = Math.atan2(acc, G) / DEG;
    // (+ = toward the toes: the heading turning toward the rider's facing, +Z for this regular stance on +X)
    const toeLean = -tilt;
    const sway = 2.5 * Math.sin((2 * Math.PI * t) / 2100 + ph) * ramp(t, opts.settle, opts.settle + 600);
    const pl = toW(bp, plx.at(t), plz.at(t));
    const fw = yawV(yaw, V(0, 0, 1));
    const shift = 0.011 * toeLean + 0.006 * sway;
    const cr = opts.crouch(t), pu = opts.pump(t);
    const hy = C.hyStand + S.top - cr - 0.05 * pu - 0.0025 * Math.abs(toeLean);
    const lean = 8 + 26 * Math.min(1, cr / 0.25) + 0.8 * toeLean + 0.5 * sway + 6 * pu;
    const a = opts.arms(t, toeLean);
    let arms = { l: a.lead, r: a.trail };
    if (t < 600) { const w = ss(t / 600); arms = { l: mixAD(REST_AD, arms.l, w), r: mixAD(REST_AD, arms.r, w) }; }
    const ahead = yawV(bp.yaw, V(0, 0, 4.5)), side = yawV(yaw, V(0, 0, 1.2));
    return { px: pl.x + fw.x * shift, pz: pl.z + fw.z * shift, hy, yaw, lean, roll: 0, twist: twist.at(t) + 0.15 * toeLean, arms, look: V(bp.x + ahead.x + side.x, 0.45, bp.z + ahead.z + side.z), lookW: 0.85, pitch: 6 };
  };
  return { total: opts.total, boards: [board], kind, feet: (t) => ({ l: footL(t), r: footR(t) }), body, events: opts.ev, ...(opts.wave !== undefined ? { wave: opts.wave } : {}) };
}

function surfProg(C: Ctx, R: () => number): Prog {
  const P = BOARD.surf;
  const ev: BoardEvents = { pushes: [], air: [], turns: [], plants: [], dyn: [] };
  const settle = 900;
  const vT = pick(R, P.v);
  const tDrop = settle + 100, tBottom = tDrop + P.drop, bottom = pick(R, P.bottom), cut = pick(R, P.cut);
  // backside (the wave behind at -Z): the bottom turn up toward the wave is heel-side (the heading toward -Z: the yaw
  // up from 90), the cutback back down the face toe-side
  const yawT = new Track(90);
  const tb = [tBottom, tBottom + 1300], tcut = [tb[1] + 500, tb[1] + 500 + 1500], tback = [tcut[1], tcut[1] + 1100];
  yawT.to(tb[0], tb[1], 90 + bottom);
  yawT.to(tcut[0], tcut[1], 90 - cut);
  yawT.to(tback[0], tback[1], 90 + 6);
  const total = tback[1] + 900;
  ev.turns.push({ t0: Math.round(tb[0]), t1: Math.round(tb[1]), dir: 1 }, { t0: Math.round(tcut[0]), t1: Math.round(tcut[1]), dir: -1 }, { t0: Math.round(tback[0]), t1: Math.round(tback[1]), dir: 1 });
  ev.dyn.push([0, Math.round(total)]);
  const speed = new Lin().key(0, 0.9).key(tDrop, 1.2).key(tBottom, vT).key(tcut[0], vT * 0.92).key(tcut[1], vT * 0.8).key(total + 300, vT * 0.85);
  const board = new BoardPath(0, 0.06, (t) => yawT.at(t), (t) => speed.at(t), total);
  // the drop: a deep compression as it speeds down the face; pumps in the trim
  const crouch = (t: number) => 0.11 * ramp(t, 200, settle) + 0.1 * bump(t, tDrop - 100, tBottom + 300) + 0.05 * bump(t, tb[0], tb[1]) + 0.04 * bump(t, tcut[0], tcut[1]);
  const pump = (t: number) => (t > tback[1] - 200 ? 0.6 * Math.max(0, Math.sin((2 * Math.PI * (t - tback[1] + 200)) / 700)) : 0) + 0.5 * bump(t, tb[1] - 100, tcut[0] + 200);
  const lead = ad([0.78, -0.3, 0.48], [0.72, -0.12, 0.66]), trail = ad([0.72, -0.5, -0.22], [0.66, -0.4, 0.05]);
  const ph = R() * Math.PI * 2;
  const arms = (t: number, toe: number) => {
    const w = 0.1 * Math.sin((2 * Math.PI * t) / 1500 + ph);
    return { lead: addAD(lead, [0, w + 0.008 * toe, 0.012 * toe]), trail: addAD(trail, [0, -w - 0.006 * toe, 0.01 * toe]) };
  };
  return rideOnBoard('surf', C, R, board, { front: { lx: P.lx, lz: P.front.lz, a: P.front.a }, back: { lx: P.lx, lz: P.back.lz, a: P.back.a } }, { settle, crouch, pump, arms, total, ev, wave: -1 });
}

function snowProg(C: Ctx, R: () => number): Prog {
  const P = BOARD.snow;
  const ev: BoardEvents = { pushes: [], air: [], turns: [], plants: [], dyn: [] };
  const settle = 800;
  const T = pick(R, P.T), psi = pick(R, P.psi), nT = Math.round(pick(R, P.turns)), vT = pick(R, P.v);
  const t1 = settle + 300;
  const total = t1 + nT * T + 900;
  const psiF = (t: number) => (t <= t1 ? 0 : psi * Math.sin((Math.PI * (t - t1)) / T) * (0.4 + 0.6 * ramp(t, t1, t1 + T / 2)) * (1 - ramp(t, t1 + nT * T - T / 2, t1 + nT * T)));
  const yaw = (t: number) => 90 + psiF(t);
  for (let k = 0; k < nT; k++) ev.turns.push({ t0: Math.round(t1 + k * T), t1: Math.round(t1 + (k + 1) * T), dir: (k % 2 === 0 ? -1 : 1) as 1 | -1 });
  ev.dyn.push([0, Math.round(total)]);
  const speed = new Lin().key(0, 0).key(settle, 0.4).key(t1 + T, vT).key(total + 300, vT);
  const board = new BoardPath(0, 0.06, yaw, (t) => speed.at(t), total);
  const crouch = (t: number) => 0.1 * ramp(t, 200, settle) + 0.05 * Math.abs(Math.sin((Math.PI * (t - t1)) / T)) * (t > t1 ? 1 : 0);
  const lead = ad([0.7, -0.55, 0.35], [0.7, -0.35, 0.55]), trail = ad([0.45, -0.85, 0.05], [0.4, -0.7, 0.45]);
  const arms = (t: number, toe: number) => ({ lead: addAD(lead, [0, 0.006 * toe, 0.015 * toe]), trail: addAD(trail, [0, 0, 0.01 * toe]) });
  return rideOnBoard('snow', C, R, board, { front: { lx: P.lx, lz: P.front.lz, a: P.front.a }, back: { lx: P.lx, lz: P.back.lz, a: P.back.a } }, { settle, crouch, pump: () => 0, arms, total, ev });
}

/** A staged ride of the clip (clip.board, compile.ts; absolute ms): its window and sport; the pushes, the ollie's flight (air: both feet up with the board), the turns, the pole plants, and the windows the body moves over its support (dyn: the judge's balance is not asked). The board itself (its paths, its deck's size and top) is the clip's board seat. */
export interface ClipBoard {
  kind: BoardSport; t0: number; t1: number;
  air: [number, number][]; dyn: [number, number][];
  pushes?: [number, number][];
  turns?: { t0: number; t1: number; dir: 1 | -1 }[];
  plants?: { t: number; side: 'l' | 'r' }[];
  /** Ice skates (ride.ts): each blade sliding on the ice [side, t0, t1]. */
  glides?: [string, number, number][];
}
