// Walking styles (docs/walkstyle.md): "walk a tightrope" (and "walk on a tightrope", "balance on a tightrope",
// "tightrope walker"), "walk down a runway" (and "strut down the catwalk", "model walk", "walk like a model on a
// runway"), "walk with a limp" (and "limp", "limp on an injured leg", "hobble") and "walk like a zombie" (and "zombie
// walk", "shamble like a zombie") are staged for the whole clip, solved per frame, each with its own foot placement,
// timing and upper body (props.ts TIGHTROPE: a wire between two platforms; CATWALK: a lit strip with a backdrop).
//
// Why (audit 1224 batch 8, out/audit-1224/notes.md; out/walkstyle/before seeds 7801-7806): the router walked an
// ordinary hip-width gait for all four (ankle spread 0.24-0.27 m). The tightrope had T-arms but no rope, no feet on a
// line, no wobble; the runway walk no crossover, hip sway, end pose or turn; the limp's two feet nearly even in ground
// time; the zombie's arms forward on one seed in three, no drag, no lolling head.
//
// Rides on handtool.ts's run as stroll.ts does (handToolRunOf asks walkStyleOf after the vacuum / hammer / prep /
// stroll words; handToolRoutine hands the kind to walkStyleRoutine). The body is door.ts's standing body model
// (solveDoorFrame: fall.solveBody with the feet planted or swinging, the trunk leaning / rolling / turning) and, for a
// hand on the hip / thigh, table.ts's hand solve (solveGoal on the posed body). The steps are planned here (each
// foot's spot, its swing's lift, the swing's bulge out round the stance foot, its pitch profile), the pelvis follows
// the feet (a monotone cubic through the stance's centre at each landing, plus a sway over the stance foot and a bob):
//   - tightrope: the walker starts on a platform 0.5 m up (the whole body raised: the ground is the prop's height
//     field, props.ts terrainAt), raises the arms out wide, steps onto the wire and walks it heel-to-toe (each foot
//     on the line, toes out 10 deg, 0.28-0.32 m a step, ~0.8 s a step with a pause in double support), the trunk and
//     arms swaying in a slow correction (a see-saw of the arms against the trunk's roll); twice a wobble (the trunk
//     tips 6-8 deg, the hips shift out, the arms see-saw hard and bring it back with an overshoot) while standing on
//     the wire; then onto the far platform, the feet together, the arms down;
//   - runway: a catwalk strip; crossover steps (each foot lands just across the midline, the swing bulging round the
//     stance foot), a 0.5 s step, the hips rolling 6 deg and turning 8 deg with the chest held square, the shoulders
//     back, the chin up, loose arms; a stop with the weight on one hip and a hand on it (a 1.4 s pose), a three-step
//     pivot turn and the walk back;
//   - limp: the injured leg (the right unless named) swings slow and stiff (low lift, out round the stance foot: a hip
//     hitch) and is stood on briefly (the good foot swings quick, a short step), the good leg stands long; the trunk
//     leans over the good leg, the pelvis stays over it (less weight on the bad one), a dip as the good foot takes the
//     weight; mid-walk a wince with a hand to the injured thigh. "hobble": slower, bent over more, the hand on the
//     thigh throughout;
//   - zombie: the arms straight out in front at shoulder height (raised at the start), a slow shuffle (0.28-0.42 m
//     steps of 0.8-1.0 s, uneven), the dragged foot barely lifting with its toe on the floor (clip.handtool slides:
//     the judge lets it slide), the trunk bent forward, the head lolled to one side and rolling slowly.
// No mocap; ordinary numbers (tightrope walking ~0.3 m/s; a catwalk walk ~1.2 m/s at ~120 steps/min; antalgic gait:
// stance on the painful leg ~35-40 % of the cycle against ~60 % on the good one). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { blendArm, ctxOf } from './ball.js';
import type { ArmDir, LegPlant } from './fall.js';
import { addHead, solveDoorFrame, type DFrame } from './door.js';
import { monotoneCubic } from './gait.js';
import { bestGrip, byPalm, gripped, solveGoal, type Goal, type Grip } from './table.js';
import { PALM_PT } from './groom.js';
import { TIGHTROPE } from './props.js';
import type { HandToolEvents, HandToolInput, HandToolKey, HandToolRoutine } from './handtool.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks): env HUMANOID_TIGHTROPE=0 / HUMANOID_RUNWAY=0 / HUMANOID_LIMP=0 / HUMANOID_ZOMBIE=0. */
export const WALKSTYLE_STAGING = { tightrope: ENV.HUMANOID_TIGHTROPE !== '0', runway: ENV.HUMANOID_RUNWAY !== '0', limp: ENV.HUMANOID_LIMP !== '0', zombie: ENV.HUMANOID_ZOMBIE !== '0' };
export type WalkStyleKind = 'tightrope' | 'runway' | 'limp' | 'zombie';
export const isWalkStyleKind = (k: string): k is WalkStyleKind => k === 'tightrope' || k === 'runway' || k === 'limp' || k === 'zombie';
/** side: the limp's injured leg (else the hand on the hip at the runway's end, the zombie's dragged foot: by seed). */
export interface WalkStyleSpec { kind: WalkStyleKind; side: 'l' | 'r'; hobble?: boolean; named?: boolean }

// ---------- words ----------
const TR_N = '(?:tight[- ]?ropes?|high[- ]?wires?|tight[- ]?wires?|slack[- ]?lines?)';
/** Look-alikes (removed before matching). */
const NOT_WS: RegExp[] = [
  // a tightrope as a metaphor: a political / financial one, one of / in a negotiation, one between two choices
  new RegExp(`\\b(?:political|diplomatic|financial|economic|emotional|moral|legal|fiscal|delicate|dangerous|precarious|fine|corporate|social) ${TR_N}`, 'g'),
  new RegExp(`\\b${TR_N} (?:of|in) (?:a |an |the )?(?:\\w+ ){0,2}?(?:negotiations?|deals?|talks|politics|diplomacy|relationships?|marriages?|careers?|life|business|budgets?|debates?|compromises?|decisions?|diplomacy|parenting|policy|policies)\\b`, 'g'),
  new RegExp(`\\b${TR_N} between (?!(?:two |the |a |some )?(?:\\w+ )?(?:buildings|towers|poles|posts|platforms|trees|skyscrapers|cliffs|mountains|peaks|roofs|rooftops|canyons?|ledges)\\b)`, 'g'),
  // a runway for planes, its lights, a financial runway; a model that is not a fashion model
  /\b(?:airport|airfield|airstrip|landing|main|long|short|grass|private) runways?\b/g,
  /\brunways? (?:lights?|lighting|markings?|numbers?|thresholds?|incursions?|approach|extensions?|of (?:cash|money|funding)|for (?:the )?(?:planes?|jets?|aircraft|airplanes?))\b/g,
  /\b(?:months?|years?|weeks?|days) of runway\b|\b(?:financial|cash|funding) runway\b/g,
  /\b(?:plane|planes|jet|jets|aircraft|airplane|airplanes|airliner|pilot|pilots|flight|flights)\b[^.;]{0,40}\brunways?\b|\brunways?\b[^.;]{0,40}\b(?:plane|planes|jet|jets|aircraft|airplanes?|take ?offs?|takes off|taking off|landing|lands|landed)\b/g,
  /\btaxi(?:es|ed|ing|s)? (?:down |along |on(?:to)? |across )?(?:the |a )?runways?\b/g,
  /\brole models?\b|\bmodel (?:trains?|airplanes?|planes?|cars?|kits?|ships?|rockets?|railways?|citizens?|students?|employees?|minority)\b|\b(?:3d|scale|clay|data|language|business|ai|statistical|mathematical|computer|working) models?\b/g,
  // limp as an adjective: a limp handshake / lettuce / wrist, to go / hang / lie limp
  /\b(?:limp|limply) (?:handshakes?|lettuce|noodles?|spaghetti|pasta|celery|salad|wrists?|hair|biscuits?|bizkit|excuses?|performances?|efforts?|responses?|arms?|hands?|body|bodies|flags?|flowers?|leaves|plants?|grip|fries|broccoli|asparagus|ties?|collars?|sails?|rags?|dolls?|fish|tulips?|carrots?|cucumbers?)\b/g,
  /\b(?:go|goes|went|gone|going|fall|falls|fell|fallen|falling|hang|hangs|hung|hanging|lie|lies|lay|lying|lays|drop|drops|dropped|dropping|turn|turns|turned|is|was|were|looks?|looked|feels?|felt|became|become|becomes|seems?|seemed|so|too|very|totally|completely|rather) (?:\w+ )?limp\b/g,
  /\bhobble (?:skirts?|straps?|ropes?)\b|\bhobbl\w* (?:a|the|his|her|their) (?:horse|horses|pony|ponies|camel|mule|economy|team|plan|efforts?|growth|progress)\b/g,
  // zombie as a feeling, a film, a computer process
  /\b(?:feel|feels|felt|feeling|look|looks|looked|looking|am|is|are|was|were) (?:\w+ ){0,2}?(?:a |an |like a |like an )?zombies?\b(?! (?:walk|shuffle|shamble|lurch))/g,
  /\bzombies? (?:apocalypse|movies?|films?|shows?|series|games?|process(?:es)?|banks?|compan(?:y|ies)|firms?|cocktails?|novels?|books?|stor(?:y|ies)|outbreaks?|virus)\b/g,
  /\b(?:in|a|the) shambles\b|\bshambles (?:of|in)\b/g,
];
const TR_W = [
  new RegExp(`\\b(?:walk|walks|walked|walking|balanc\\w*|cross\\w*|step\\w*|edg\\w*|inch\\w*|tiptoe\\w*|go|goes|went|stand\\w*|tread\\w*|teeter\\w*|totter\\w*|creep\\w*|shuffl\\w*|mak\\w*|made|get|gets|got)\\s+(?:\\w+\\s+)?(?:on|across|along|over|onto|upon|out on|out onto|my way across|their way across|his way across|her way across)?\\s*(?:a|the|an)\\s+(?:\\w+\\s+)?${TR_N}`),
  new RegExp(`\\b${TR_N}[- ]?(?:walk\\w*|act|acts|artists?|performers?|routines?|balanc\\w*|stunts?)\\b`),
  new RegExp(`^\\W*(?:a\\s+|the\\s+)?${TR_N}\\W*$`), /\bfunambul\w*\b/,
];
const MODEL = '(?:(?:fashion|runway|catwalk|top|super|professional)\\s*)?(?:super)?models?';
const RUN_W = [
  /\bcat ?walks?\b|\bcatwalking\b/,
  /\b(?:walk|walks|walked|walking|strut|struts|strutted|strutting|sashay\w*|stride|strides|strode|striding|parade\w*|go|goes|went|pose|poses|posing|turn|turns|model\w*)\b[^.;]{0,30}\brunways?\b|\brunway[- ]?(?:walk\w*|show|shows|strut\w*|models?|style|look)\b/,
  new RegExp(`\\b(?:walk|walks|walked|walking|strut\\w*|sashay\\w*|move|moves|moving|pose|posing|strike a pose)\\s+(?:\\w+\\s+)?like\\s+(?:a|an)\\s+(?:\\w+\\s+)?${MODEL}\\b`),
  /\bmodel(?:s|ing|ling)?[- ]walk\w*\b|\b(?:fashion|catwalk) (?:show|week)\b[^.;]{0,30}\bwalk\w*\b|\bwalk\w* (?:in|at) (?:a|the) fashion (?:show|week)\b/,
  /\bsashay\w*\b/,
];
const LIMP_W = [/\b(?:limp|limps|limped|limping)\b/, /\bhobbl(?:e|es|ed|ing)\b/,
  /\bwalk\w*\s+(?:with|on)\s+(?:a|an|my|his|her|their|one)\s+(?:\w+\s+)?(?:injured|hurt|sprained|broken|bad|sore|twisted|wounded|lame|painful|bum)\s+(?:leg|ankle|knee|foot|hip)\b/];
const ZOM_W = [
  /\b(?:walk|walks|walked|walking|shambl\w*|shuffl\w*|lurch\w*|stagger\w*|stumbl\w*|move|moves|moved|moving|act|acts|acted|acting|lumber\w*|limp\w*|creep\w*|amble\w*|trudg\w*|drag\w*|stalk\w*|wander\w*|go|goes|went|come|comes|came)\s+(?:around\s+|about\s+|along\s+|forward\s+|slowly\s+|toward\w*\s+(?:\w+\s+){0,2}?|across\s+(?:\w+\s+){0,2}?)?(?:like|as)\s+(?:a|an|the|some)\s+(?:\w+\s+)?zombies?\b/,
  /\bzombies?[- ]?(?:walk\w*|shuffl\w*|shambl\w*|lurch\w*|stagger\w*|gait|style|march\w*|strut)\b/, /\b(?:pretend\w*|play\w*)\s+(?:to\s+be\s+|at\s+being\s+)?(?:a\s+|an\s+)?zombies?\b/,
  /\b(?:do|does|doing|did)\s+(?:a|the)\s+zombie\b/, /\bshambl(?:e|es|ed|ing)\b/, /^\W*(?:a\s+|the\s+)?zombies?\W*$/, /\b(?:walk|walking|walks)\s+dead\b/,
];

/** The walking style a prompt names (a tightrope, a runway, a limp, a zombie), or undefined. */
export function walkStyleOf(text: string): WalkStyleSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim()) return undefined;
  let s = s0;
  for (const re of NOT_WS) s = s.replace(re, ' ');
  const hits: [WalkStyleKind, number][] = [];
  const first = (res: RegExp[]) => { let i = -1; for (const re of res) { const m = s.match(re); if (m && (i < 0 || (m.index ?? 0) < i)) i = m.index ?? 0; } return i; };
  if (WALKSTYLE_STAGING.tightrope) { const i = first(TR_W); if (i >= 0) hits.push(['tightrope', i]); }
  if (WALKSTYLE_STAGING.runway) { const i = first(RUN_W); if (i >= 0) hits.push(['runway', i]); }
  if (WALKSTYLE_STAGING.zombie) { const i = first(ZOM_W); if (i >= 0) hits.push(['zombie', i]); }
  if (WALKSTYLE_STAGING.limp) { const i = first(LIMP_W); if (i >= 0) hits.push(['limp', i]); }
  if (!hits.length) return undefined;
  // (a zombie that limps is the zombie's walk)
  hits.sort((a, b) => (a[0] === 'zombie' ? -1 : b[0] === 'zombie' ? 1 : a[1] - b[1]));
  const kind = hits[0][0];
  const left = /\bleft (?:leg|foot|ankle|knee|hip|thigh|shin|calf|side)\b/.test(s0), right = /\bright (?:leg|foot|ankle|knee|hip|thigh|shin|calf|side)\b/.test(s0);
  const side: 'l' | 'r' = left && !right ? 'l' : 'r';
  return { kind, side, ...(kind === 'limp' && /\bhobbl\w*/.test(s) ? { hobble: true } : {}), ...(left !== right ? { named: true } : {}) };
}

// ---------- numbers ----------
/**
 * Per kind (m, ms, deg). tightrope: the wire's length, a step's length on it, the swing and the pause after it, the
 * swing's lift and bulge, the toe-out, the knee bend (the pelvis down), the arms' raise, the wobbles (time on the wire
 * standing, the trunk's tip); runway: the walk out / back, the step, its time, the crossover past the midline, the
 * toe-out, the hip roll / turn, the sway, the lean (- = back), the chin, the end pose, the turn's steps; limp: the
 * walk, the bad foot's step (lands this far ahead of the good one) and swing, the good foot's, the pauses after each
 * landing, the trunk's lean over the good leg, the dip, the hip hitch; zombie: the walk, the steps' length and time
 * ranges, the drag lift, the head's loll.
 */
export const WALKSTYLE = {
  start: 700,
  tightrope: { len: [1.8, 2.0] as const, step: [0.28, 0.32] as const, swing: 560, ds: 260, lift: 0.05, bulge: 0.075, toe: 10, knee: 0.035, raise: 800, wobMs: 1050, wobRoll: [6, 8] as const, end: 700 },
  runway: { out: [3.0, 3.3] as const, back: [2.0, 2.3] as const, step: 0.62, ts: 500, cross: 0.012, bulge: 0.06, toe: 7, roll: 6, hipYaw: 8, sway: 0.03, lean: -4, chin: -7, pose: 1400, turnTs: 430, end: 450 },
  limp: { D: [3.8, 4.2] as const, bad: { len: 0.44, swing: 760, ds: 80 }, good: { len: 0.27, swing: 330, ds: 200 }, lean: 6, roll: 9, dip: 0.035, hitch: 0.06, hike: 7, thighMs: 2400, end: 600, hobble: { k: 1.25, lean: 20 } },
  zombie: { D: [2.2, 2.5] as const, len: [0.28, 0.42] as const, ts: [800, 1000] as const, ds: 160, drag: 0.012, lean: 11, loll: [20, 26] as const, end: 700 },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const dir = (upper: [number, number, number], fore: [number, number, number]): ArmDir => ({ kind: 'dir', upper, fore });
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/** A smooth bump: 0 outside [a, b], 1 in its middle. */
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));

/** A parameter track whose moves may be given out of order (as stroll.ts KTrack). */
class KTrack {
  private segs: [number, number, number][] = [];
  private pts?: [number, number][];
  constructor(private v0: number) {}
  to(t0: number, t1: number, v: number): this { this.segs.push([t0, t1, v]); this.pts = undefined; return this; }
  at(t: number): number {
    if (!this.pts) {
      const p: [number, number][] = [[0, this.v0]];
      for (const [a0, b, v] of [...this.segs].sort((x, y) => x[0] - y[0])) {
        const lt = p[p.length - 1][0], a = Math.max(a0, lt), last = p[p.length - 1][1];
        if (a > lt) p.push([a, last]);
        p.push([Math.max(a + 1, b), v]);
      }
      this.pts = p;
    }
    const p = this.pts;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [ta, va] = p[i - 1], [tb, vb] = p[i]; return va + (vb - va) * ss((t - ta) / (tb - ta)); }
    return p[p.length - 1][1];
  }
}

// ---------- the steps ----------
/** A foot's spot: its point, the body heading it was placed under (deg), its own yaw (the heading plus a toe-out), its lateral offset from the body's centre line (m, + = left). */
interface FootSpot { x: number; z: number; h: number; yaw: number; lat: number }
type Profile = 'walk' | 'soft' | 'stiff' | 'drag' | 'turn';
interface WStep { s: 'l' | 'r'; t0: number; t1: number; from: FootSpot; to: FootSpot; lift: number; bulge: number; profile: Profile }
/** The body's centre a foot's spot implies (its point less its lateral offset). */
const centreOf = (f: FootSpot) => { const o = yawV(f.h, V(f.lat, 0, 0)); return { x: f.x - o.x, z: f.z - o.z }; };
const spotAt = (c: { x: number; z: number }, h: number, lat: number, ahead: number, toe: number, s: 'l' | 'r'): FootSpot => {
  const o = yawV(h, V(lat, 0, ahead));
  return { x: c.x + o.x, z: c.z + o.z, h, yaw: h + k_(s) * toe, lat };
};

class Planner {
  steps: WStep[] = [];
  feet: Record<'l' | 'r', FootSpot>;
  t = 0;
  /** Pelvis knots: [t, x, z, heading]. */
  knots: [number, number, number, number][] = [];
  constructor(foot: Record<'l' | 'r', { x: number; z: number }>) {
    this.feet = { l: { x: foot.l.x, z: foot.l.z, h: 0, yaw: 0, lat: foot.l.x }, r: { x: foot.r.x, z: foot.r.z, h: 0, yaw: 0, lat: foot.r.x } };
    this.knots.push([0, 0, 0, 0]);
  }
  centre(): { x: number; z: number; h: number } {
    const a = centreOf(this.feet.l), b = centreOf(this.feet.r);
    return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, h: (this.feet.l.h + this.feet.r.h) / 2 };
  }
  /** Hold the pelvis where it is until t (a knot now and at t). */
  wait(ms: number): this { const c = this.centre(); this.knots.push([this.t, c.x, c.z, c.h], [this.t + ms, c.x, c.z, c.h]); this.t += ms; return this; }
  step(s: 'l' | 'r', to: FootSpot, swing: number, ds: number, lift: number, bulge: number, profile: Profile, knot = true): this {
    const t0 = this.t, t1 = t0 + swing;
    this.steps.push({ s, t0: Math.round(t0), t1: Math.round(t1), from: this.feet[s], to, lift, bulge, profile });
    this.feet[s] = to;
    const c = this.centre();
    if (knot) this.knots.push([t1, c.x, c.z, c.h]);
    this.t = t1 + ds;
    return this;
  }
  /**
   * A straight walk of D m along heading h from the current centre: steps of len(i, side) (the landing foot this far
   * ahead of the other), each foot at its lateral offset, ending with the feet level (a closing step to the other's
   * line, at the last lateral offsets `endLat`).
   */
  walk(o: { D: number; h: number; lead: 'l' | 'r'; len: (i: number, s: 'l' | 'r') => number; swing: (i: number, s: 'l' | 'r') => number; ds: (i: number, s: 'l' | 'r') => number; lat: (s: 'l' | 'r') => number; toe: number; lift: (s: 'l' | 'r') => number; bulge: (s: 'l' | 'r') => number; profile: (s: 'l' | 'r') => Profile; endLat?: (s: 'l' | 'r') => number; onStep?: (i: number, s: 'l' | 'r', p: Planner) => void }): this {
    const c0 = this.centre();
    const along = (f: FootSpot) => { const d = yawV(-o.h, V(f.x - c0.x, 0, f.z - c0.z)); return d.z; };
    const pos = { l: along(this.feet.l), r: along(this.feet.r) };
    let f = o.lead;
    for (let i = 0; i < 80; i++) {
      let target = Math.min(o.D, (i === 0 ? Math.max(pos.l, pos.r) : pos[other(f)]) + o.len(i, f));
      if (o.D - target < 0.06) target = o.D;
      const lat = target >= o.D - 1e-6 && o.endLat ? o.endLat(f) : o.lat(f);
      this.step(f, spotAt(c0, o.h, lat, target, o.toe, f), o.swing(i, f), o.ds(i, f), o.lift(f), o.bulge(f), o.profile(f));
      pos[f] = target;
      o.onStep?.(i, f, this);
      if (pos.l >= o.D - 1e-6 && pos.r >= o.D - 1e-6) break;
      f = other(f);
    }
    return this;
  }
  /** A turn on the spot about the current centre: n steps, each turning the feet `deg / n` further (the turning side's foot first). */
  turn(deg: number, n: number, ts: number, ds: number, lats: Record<'l' | 'r', number>): this {
    const c = this.centre();
    const h0 = c.h;
    let f: 'l' | 'r' = deg > 0 ? 'l' : 'r';
    for (let i = 1; i <= n; i++) {
      const h = h0 + (deg * i) / n;
      this.step(f, spotAt(c, h, lats[f], 0, 0, f), ts, ds, 0.035, 0, 'turn');
      f = other(f);
    }
    // the other foot square to the last
    const hEnd = h0 + deg;
    if (Math.abs(this.feet[f].h - hEnd) > 0.5) this.step(f, spotAt(c, hEnd, lats[f], 0, 0, f), ts, ds, 0.03, 0, 'turn');
    return this;
  }
}

/** A foot's plant at t from its steps (the swing: eased along, lifted, bulged out round the other foot, pitched per its profile). */
function footAt(steps: WStep[], init: FootSpot, s: 'l' | 'r', t: number): { plant: LegPlant; spot: FootSpot; swing: number } {
  let cur = init;
  let landed: WStep | undefined;
  for (const st of steps) {
    if (st.s !== s) continue;
    if (t >= st.t1) { cur = st.to; landed = st; continue; }
    // (a walking step: the heel rises over the last 160 ms before the lift)
    if (t <= st.t0) {
      if (st.profile === 'walk' && t > st.t0 - 160) return { plant: { kind: 'plant', x: cur.x, z: cur.z, pitch: HEEL_OFF * ss((t - st.t0 + 160) / 160), yaw: cur.yaw, lift: 0 }, spot: cur, swing: -1 };
      break;
    }
    if (t > st.t0) {
      const u = (t - st.t0) / (st.t1 - st.t0);
      const w = st.profile === 'drag' ? u * u * (3 - 2 * u) * 0.85 + u * 0.15 : ss(u);
      const out = yawV(lerp(st.from.h, st.to.h, w), V(st.bulge * Math.sin(Math.PI * u), 0, 0));
      const x = lerp(st.from.x, st.to.x, w) + out.x, z = lerp(st.from.z, st.to.z, w) + out.z;
      const yaw = lerp(st.from.yaw, st.to.yaw, w);
      const dist = Math.hypot(st.to.x - st.from.x, st.to.z - st.from.z);
      let pitch = 0;
      if (st.profile === 'walk' && dist > 0.2) pitch = (u < 0.4 ? HEEL_OFF * (1 - ss(u / 0.4)) : 0) - HEEL_STRIKE * ss((u - 0.55) / 0.4);
      else if (st.profile === 'soft') pitch = 14 * (1 - ss(u / 0.35)) * (u < 0.35 ? 1 : 0) + 6 * bump(u, 0.45, 1.05);
      else if (st.profile === 'stiff') pitch = 4 * Math.sin(Math.PI * u);
      else if (st.profile === 'drag') pitch = 20 * Math.sin(Math.PI * Math.min(1, u * 1.1)) ** 0.6;
      else if (st.profile === 'turn') pitch = 8 * bump(u, 0, 0.7);
      const lift = st.lift * Math.sin(Math.PI * clamp01(u)) ** 0.8;
      return { plant: { kind: 'plant', x, z, pitch, yaw, lift }, spot: { ...st.to, x, z, yaw }, swing: u };
    }
    break;
  }
  // (a walking step's heel strike: the toe comes down over 130 ms about the heel; a hair's lift keeps the solve off
  // its reach pitch, which never lets the toe up)
  if (landed && landed.profile === 'walk' && t < landed.t1 + 130 && Math.hypot(landed.to.x - landed.from.x, landed.to.z - landed.from.z) > 0.2) return { plant: { kind: 'plant', x: cur.x, z: cur.z, pitch: -HEEL_STRIKE * (1 - ss((t - landed.t1) / 130)), yaw: cur.yaw, lift: 1e-4 }, spot: cur, swing: -1 };
  return { plant: { kind: 'plant', x: cur.x, z: cur.z, pitch: 0, yaw: cur.yaw, lift: 0 }, spot: cur, swing: -1 };
}
/** A walking step's toe-off pitch (deg, heel up) and heel-strike pitch (deg, toe up). */
const HEEL_OFF = 22, HEEL_STRIKE = 8;

// ---------- the routine ----------
export interface WalkStyleEvents {
  kind: WalkStyleKind;
  /** The walks [t0, t1, m]. */
  walks: [number, number, number][];
  /** tightrope: on the wire [t0, t1] (from the first foot on it to the last off), the wobbles [t0, t1]. */
  rope?: [number, number]; wobbles?: [number, number][];
  /** runway: the end pose [t0, t1], the turn [t0, t1]. */
  pose?: [number, number]; turn?: [number, number];
  /** limp: the injured side, the hand on the thigh [t0, t1]. */
  bad?: 'l' | 'r'; thigh?: [number, number];
  /** zombie: the dragged foot's swings ([side, t0, t1]: the judge lets it slide). */
  slides?: ['l' | 'r', number, number][];
}

export function walkStyleRoutine(inp: HandToolInput): HandToolRoutine {
  const { run, rest } = inp;
  const spec = run.spec as unknown as WalkStyleSpec;
  const kind = spec.kind;
  const R = rng((inp.seed ?? 0) * 7919 + 5813);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const C = ctxOf(rest);
  const P = new Planner(C.foot);
  const ev: WalkStyleEvents = { kind, walks: [] };
  const footLat = { l: C.foot.l.x, r: C.foot.r.x };
  const lean = new KTrack(0), roll = new KTrack(0), hyOff = new KTrack(0), lw = new KTrack(0.8), headP = new KTrack(0), headR = new KTrack(0);
  /** Per side: the weight of a hand goal (0 = the arm's direction pose). */
  const goalW: Record<'l' | 'r', KTrack> = { l: new KTrack(0), r: new KTrack(0) };
  let goalOf: Partial<Record<'l' | 'r', (t: number, g: FkResult, yaw: number) => Goal>> = {};
  let armsAt: (t: number, q: { l: number; r: number }, w: number) => { l: ArmDir; r: ArmDir } = () => ({ l: REST, r: REST });
  let swayA: (stance: 'l' | 'r') => number = () => 0.016;
  let bobA = 0.012, dipA = 0.018;
  let extraYaw: (t: number) => number = () => 0;
  let twistAt: (t: number) => number = () => 0;
  let lookAt: ((t: number, c: { x: number; z: number; h: number }) => Vector3) | undefined;
  let elev = 0;
  let seat: HandToolRoutine['seat'];
  /** The trunk's side lean (deg, + = toward the left; applied to the spine and chest after the solve, so the pelvis stays level). */
  const side = new KTrack(0);
  let sideAt: (t: number) => number = (t) => side.at(t);
  let rollAt: (t: number) => number = (t) => roll.at(t);
  let hyAt: (t: number) => number = () => 0;
  /** The pelvis's shift sideways (m, + = left) on top of the sway; the head's roll (deg). */
  let latShift: (t: number) => number = () => 0;
  let headRollAt: (t: number) => number = (t) => headR.at(t);
  P.t = WALKSTYLE.start;
  P.knots.push([P.t, 0, 0, 0]);

  if (kind === 'tightrope') {
    const K = WALKSTYLE.tightrope;
    const len = Math.round(rr(K.len) * 100) / 100;
    elev = TIGHTROPE.h;
    seat = { kind: 'tightrope', h: TIGHTROPE.h, len } as HandToolRoutine['seat'];
    const z0 = TIGHTROPE.z0, z1 = z0 + len;
    const lead: 'l' | 'r' = R() < 0.5 ? 'l' : 'r';
    // the arms out (raised from the start), a breath, then onto the wire
    P.wait(K.raise);
    const tWalk0 = P.t;
    // the first foot onto the wire just past its start, then heel-to-toe; the wobbles after steps a and b
    const stepL = rr(K.step);
    const wobAt = new Set([1 + Math.floor(R() * 2), 4 + Math.floor(R() * 2)]);
    const wobbles: [number, number, number][] = [];
    const lats = { l: 0, r: 0 };
    let i = 0, f = lead;
    const zf = { l: C.foot.l.z, r: C.foot.r.z };
    let tOn = -1, tOff = -1;
    const c0 = { x: 0, z: 0 };
    for (; i < 40; i++) {
      const zPrev = Math.max(zf.l, zf.r);
      let zt = i === 0 ? z0 + 0.12 : zPrev + stepL * (0.94 + 0.12 * R());
      const onRope = zt < z1 - 0.1;
      if (!onRope) zt = Math.min(Math.max(zt, z1 + 0.16), z1 + 0.3);
      const lat = onRope ? lats[f] : footLat[f];
      P.step(f, spotAt(c0, 0, lat, zt, onRope ? K.toe : 0, f), K.swing * (i === 0 ? 1.1 : 0.94 + 0.12 * R()), K.ds * (0.85 + 0.3 * R()), K.lift, onRope ? k_(f) * K.bulge : 0.02 * k_(f), 'soft');
      if (onRope && tOn < 0) tOn = P.steps[P.steps.length - 1].t1;
      zf[f] = zt;
      if (!onRope) {
        tOff = P.steps[P.steps.length - 1].t0;
        // the other foot off the wire beside it
        const g = other(f);
        P.step(g, spotAt(c0, 0, footLat[g], zt, 0, g), K.swing, 200, K.lift, 0.02 * k_(g), 'soft');
        break;
      }
      if (wobAt.has(i)) {
        const tw0 = P.t;
        P.wait(K.wobMs);
        wobbles.push([tw0, tw0 + K.wobMs, (R() < 0.5 ? 1 : -1) * rr(K.wobRoll)]);
      }
      f = other(f);
    }
    const tWalk1 = P.t;
    P.wait(K.end);
    ev.walks.push([Math.round(tWalk0), Math.round(tWalk1), Math.round((len + 0.3) * 100) / 100]);
    ev.rope = [Math.round(tOn), Math.round(tOff)];
    ev.wobbles = wobbles.map((w) => [Math.round(w[0]), Math.round(w[1])]);
    // the slow correction (the trunk's roll and the arms' see-saw against it) plus the wobbles: a tip, the arms hard
    // against it, the hips out, an overshoot and back
    const wob = (t: number) => {
      let r = 0;
      for (const [a, b, A] of wobbles) {
        if (t < a - 100 || t > b + 400) continue;
        const u = (t - a) / (b - a);
        r += A * (u < 0.3 ? ss(u / 0.3) : u < 0.62 ? 1 - 1.45 * ss((u - 0.3) / 0.32) : u < 1 ? -0.45 * (1 - ss((u - 0.62) / 0.38)) : 0);
      }
      return r;
    };
    const onW = (t: number) => ss((t - tWalk0 + 200) / 600) * (1 - ss((t - tOff) / 700));
    const corr = (t: number) => onW(t) * (1.6 * Math.sin((2 * Math.PI * t) / 1850 + 0.7) + 0.8 * Math.sin((2 * Math.PI * t) / 1130 + 2.1));
    sideAt = (t) => corr(t) + wob(t);
    const latAt = (t: number) => -0.004 * sideAt(t);
    hyAt = (t) => -K.knee * ss((t - 200) / 600) * (1 - 0.6 * ss((t - tOff - 300) / 600));
    // (the arms see-saw against the trunk's tip: the arm on the low side up)
    const armW = (t: number) => ss((t - 100) / K.raise) * (1 - ss((t - tWalk1 - 100) / 700));
    armsAt = (t) => {
      const w = armW(t), a = sideAt(t) * 0.045;
      const out = (sd: 'l' | 'r'): ArmDir => { const y = -0.1 - k_(sd) * a; return dir([1, y, 0.1], [0.96, y + 0.14, 0.2]); };
      return { l: blendArm(REST, out('l'), w), r: blendArm(REST, out('r'), w) };
    };
    swayA = () => 0.006;
    bobA = 0.006; dipA = 0.01;
    lean.to(0, 800, 4);
    lookAt = (t, c) => { const on = onW(t); return V(c.x, elev + lerp(1.2, 0.05, on), c.z + lerp(4, 1.7, on)); };
    lw.to(0, 1, 0.75);
    // (the hips shift opposite to the trunk's tip: the body over the wire)
    latShift = latAt;
  } else if (kind === 'runway') {
    const K = WALKSTYLE.runway;
    const out = rr(K.out), back = rr(K.back);
    seat = { kind: 'catwalk', h: 0 } as HandToolRoutine['seat'];
    const lead: 'l' | 'r' = R() < 0.5 ? 'l' : 'r';
    const hand: 'l' | 'r' = R() < 0.5 ? 'l' : 'r';
    const turnDeg = (R() < 0.5 ? 1 : -1) * 180;
    const lat = (s: 'l' | 'r') => -k_(s) * K.cross;
    const tW0 = P.t;
    P.walk({ D: out, h: 0, lead, len: (i) => (i === 0 ? K.step * 0.7 : K.step), swing: () => K.ts * 0.8, ds: () => K.ts * 0.2, lat, toe: K.toe, lift: () => 0.055, bulge: (s) => -k_(s) * K.bulge, profile: () => 'walk', endLat: (s) => k_(s) * 0.07 });
    const tW1 = P.t;
    ev.walks.push([Math.round(tW0), Math.round(tW1), Math.round(out * 100) / 100]);
    // the pose: the weight onto the hand's hip, the hand on it, the head turned a little to the front
    const tP0 = P.t;
    P.wait(K.pose);
    const tP1 = P.t;
    ev.pose = [Math.round(tP0), Math.round(tP1)];
    const tT0 = P.t;
    P.turn(turnDeg, 3, K.turnTs, 120, { l: footLat.l, r: footLat.r });
    const tT1 = P.t;
    ev.turn = [Math.round(tT0), Math.round(tT1)];
    P.wait(150);
    const tB0 = P.t;
    P.walk({ D: back, h: turnDeg, lead: other(lead), len: (i) => (i === 0 ? K.step * 0.7 : K.step), swing: () => K.ts * 0.8, ds: () => K.ts * 0.2, lat, toe: K.toe, lift: () => 0.055, bulge: (s) => -k_(s) * K.bulge, profile: () => 'walk', endLat: (s) => footLat[s] });
    ev.walks.push([Math.round(tB0), Math.round(P.t), Math.round(back * 100) / 100]);
    P.wait(K.end);
    // the hips: rolling up over the stance leg, turning with the swing leg; the chest held square
    rollAt = (t) => K.roll * stanceSig(t) * walkW(t);
    extraYaw = (t) => K.hipYaw * swingSig(t) * walkW(t);
    twistAt = (t) => -K.hipYaw * 1.15 * swingSig(t) * walkW(t);
    lean.to(0, 600, K.lean);
    headP.to(0, 600, K.chin);
    swayA = () => K.sway;
    // the pose: the hip out over the hand's side leg, a lean back and to it, the hand on the hip
    sideAt = (t) => k_(hand) * 4 * bump(t, tP0 - 150, tP1 + 250) ** 0.5;
    latShift = (t) => k_(hand) * 0.045 * ss((t - tP0 + 100) / 450) * (1 - ss((t - tP1 + 150) / 400));
    goalW[hand].to(tP0 - 200, tP0 + 300, 1).to(tP1 - 100, tP1 + 350, 0);
    goalOf = { [hand]: (_t: number, g: FkResult, yaw: number) => {
      const hip = g.pos[`${hand}_hip`].clone();
      const lat = yawV(yaw, V(k_(hand), 0, 0)), fw = yawV(yaw, V(0, 0, 1));
      const pt = hip.addScaledVector(lat, 0.075).add(V(0, 0.09, 0)).addScaledVector(fw, 0.015);
      return byPalm(hand, pt, PALM_PT, fw.clone().multiplyScalar(0.75).add(V(0, -0.55, 0)).addScaledVector(lat, -0.25), lat.clone().negate(), 40);
    } };
    armsAt = (t, q, w) => {
      const sw = (sd: 'l' | 'r') => { const a = q[sd] * w; return dir([0.11, -1, -0.02 + 0.26 * a], [0.09, -1, 0.22 + 0.32 * a]); };
      return { l: sw('l'), r: sw('r') };
    };
    lookAt = (t, c) => { const f = yawV(c.h, V(0, 0, 5)); return V(c.x + f.x, 1.75, c.z + f.z); };
    lw.to(0, 1, 0.7);
  } else if (kind === 'limp') {
    const K = WALKSTYLE.limp;
    const bad = spec.named ? spec.side : R() < 0.75 ? 'r' : 'l';
    const good = other(bad);
    ev.bad = bad;
    const hob = !!spec.hobble;
    const kT = hob ? K.hobble.k : 1;
    const D = rr(K.D) * (hob ? 0.85 : 1);
    const tW0 = P.t;
    P.walk({
      D, h: 0, lead: bad,
      len: (i, s) => (i === 0 ? 0.3 : s === bad ? K.bad.len * (0.95 + 0.1 * R()) : K.good.len * (0.92 + 0.16 * R())),
      swing: (_i, s) => (s === bad ? K.bad.swing : K.good.swing) * kT * (0.95 + 0.1 * R()),
      ds: (_i, s) => (s === bad ? K.bad.ds : K.good.ds) * kT,
      lat: (s) => footLat[s], toe: 4, lift: (s) => (s === bad ? 0.032 : 0.06), bulge: (s) => (s === bad ? k_(s) * K.hitch : 0), profile: (s) => (s === bad ? 'stiff' : 'walk'),
    });
    const tW1 = P.t;
    ev.walks.push([Math.round(tW0), Math.round(tW1), Math.round(D * 100) / 100]);
    P.wait(K.end);
    // the weight kept over the good leg: the sway over the bad foot small, over the good one large, a bias to it
    swayA = (st) => (st === bad ? 0.012 : 0.042);
    latShift = (t) => k_(good) * 0.014 * walkW(t);
    // the trunk over the good leg (more while the bad foot is on the floor alone: the good one swinging)
    // (with the hand on the thigh the trunk leans less: the bad side's shoulder in reach of the hand)
    sideAt = (t) => { const h = goalW[bad].at(t); return k_(good) * ((K.roll * 0.6 + K.roll * 0.8 * swingOf(good, t)) * (1 - h) + 2 * h) * walkW(t); };
    // the hip hitch: the bad side's hip up as it swings (the pelvis rolls)
    rollAt = (t) => k_(bad) * K.hike * swingOf(bad, t) * walkW(t);
    lean.to(0, 700, hob ? K.hobble.lean : K.lean);
    // a dip as the good foot takes the weight
    hyAt = (t) => -K.dip * landDip(good, t);
    // the hand on the injured thigh: the hobble's throughout, the limp's a wince mid-walk
    const tH0 = hob ? tW0 - 300 : lerp(tW0, tW1, 0.35), tH1 = hob ? tW1 + K.end - 100 : tH0 + K.thighMs;
    ev.thigh = [Math.round(tH0), Math.round(tH1)];
    goalW[bad].to(tH0 - 350, tH0 + 150, 1).to(tH1 - 300, tH1 + 150, 0);
    // (the knees give a little with the hand down on the thigh)
    hyOff.to(tH0 - 350, tH0 + 150, -0.03).to(tH1 - 300, tH1 + 150, 0);
    if (!hob) { lean.to(tH0 - 300, tH0 + 200, K.lean + 13).to(tH1 - 400, tH1 + 200, K.lean); headP.to(tH0 - 200, tH0 + 300, 14).to(tH1 - 400, tH1 + 200, 4); }
    else headP.to(0, 600, 8);
    goalOf = { [bad]: (_t: number, g: FkResult, yaw: number) => {
      const hip = g.pos[`${bad}_hip`], knee = g.pos[`${bad}_knee`];
      const down = knee.clone().sub(hip).normalize();
      const lat = yawV(yaw, V(k_(bad), 0, 0));
      // (the front-outer face of the thigh, two fifths of the way down: in reach of the bent-over trunk)
      const fwd = yawV(yaw, V(0, 0, 1));
      const front = fwd.clone().addScaledVector(down, -fwd.dot(down)).normalize();
      const pt = hip.clone().lerp(knee, 0.3).addScaledVector(front, 0.075).addScaledVector(lat, 0.04);
      return byPalm(bad, pt, PALM_PT, down.clone().addScaledVector(front, 0.15), front.clone().negate().addScaledVector(lat, -0.35), 30);
    } };
    armsAt = (t, q, w) => {
      const sw = (sd: 'l' | 'r') => { const a = q[sd] * w * 0.6; return sd === good ? dir([0.26, -1, -0.02 + 0.22 * a], [0.22, -1, 0.2 + 0.3 * a]) : dir([0.12, -1, -0.02 + 0.2 * a], [0.1, -1, 0.18 + 0.28 * a]); };
      return { l: sw('l'), r: sw('r') };
    };
    lookAt = (t, c) => V(c.x, 0.3, c.z + 3.2);
    lw.to(0, 1, 0.6);
    bobA = 0.01; dipA = 0.02;
  } else {
    const K = WALKSTYLE.zombie;
    const D = rr(K.D);
    const drag: 'l' | 'r' = spec.named ? spec.side : R() < 0.5 ? 'l' : 'r';
    const loll = (R() < 0.5 ? 1 : -1) * rr(K.loll);
    const tW0 = P.t + 300;
    P.wait(300);
    const lens: number[] = [], tss: number[] = [];
    for (let i = 0; i < 40; i++) { lens.push(rr(K.len)); tss.push(rr(K.ts)); }
    P.walk({
      D, h: 0, lead: other(drag),
      len: (i, s) => (i === 0 ? 0.25 : s === drag ? Math.min(lens[i], 0.32) : lens[i]),
      swing: (i, s) => tss[i] * (s === drag ? 1.1 : 0.85), ds: () => K.ds * (0.7 + 0.6 * R()),
      lat: (s) => footLat[s] * 1.15, toe: 9, lift: (s) => (s === drag ? K.drag : 0.045), bulge: (s) => (s === drag ? k_(s) * 0.03 : 0), profile: (s) => (s === drag ? 'drag' : 'stiff'),
    });
    const tW1 = P.t;
    ev.walks.push([Math.round(tW0), Math.round(tW1), Math.round(D * 100) / 100]);
    P.wait(K.end);
    ev.slides = P.steps.filter((st) => st.s === drag && st.profile === 'drag').map((st) => [drag, st.t0, st.t1] as ['l' | 'r', number, number]);
    lean.to(0, 900, K.lean);
    swayA = () => 0.042;
    bobA = 0.008; dipA = 0.02;
    // the head lolled to one side and forward, rolling slowly; the trunk swaying with the shuffle
    headR.to(0, 1100, loll);
    headP.to(0, 1100, 16);
    const loll2 = (t: number) => 5 * Math.sin((2 * Math.PI * t) / 2600) * ss(t / 1200);
    headRollAt = (t) => headR.at(t) + loll2(t);
    sideAt = (t) => 4 * stanceSig(t) * walkW(t) + 2 * Math.sin((2 * Math.PI * t) / 3100);
    twistAt = (t) => 6 * swingSig(t) * walkW(t);
    const armW = (t: number) => ss((t - 150) / 900);
    armsAt = (t) => {
      const w = armW(t), b = 0.04 * Math.sin((2 * Math.PI * t) / 1900);
      const fwd = (sd: 'l' | 'r'): ArmDir => ({ kind: 'dir', upper: [0.16, 0.04 + (sd === 'l' ? b : -b), 1], fore: [0.06, -0.04 + (sd === 'l' ? b : -b), 1], wrist: [42, 0, 0] });
      return { l: blendArm(REST, fwd('l'), w), r: blendArm(REST, fwd('r'), w) };
    };
    lookAt = undefined;
  }

  // ---------- the pelvis from the feet ----------
  const steps = P.steps;
  const total = Math.max(1500, P.t);
  const last = P.centre();
  P.knots.push([total, last.x, last.z, last.h]);
  const ks = [...P.knots].sort((a, b) => a[0] - b[0]).filter((k, i, a) => i === 0 || k[0] - a[i - 1][0] > 1);
  const cx = monotoneCubic(ks.map((k) => k[0]), ks.map((k) => k[1]));
  const cz = monotoneCubic(ks.map((k) => k[0]), ks.map((k) => k[2]));
  const ch = monotoneCubic(ks.map((k) => k[0]), ks.map((k) => k[3]));
  /** The swing phase of a side's foot at t (0 when planted, sin over its swing). */
  function swingOf(sd: 'l' | 'r', t: number): number { for (const st of steps) if (st.s === sd && t > st.t0 && t < st.t1) return Math.sin((Math.PI * (t - st.t0)) / (st.t1 - st.t0)); return 0; }
  /** + while the left foot stands alone (the right swinging), - while the right does. */
  function stanceSig(t: number): number { return swingOf('r', t) - swingOf('l', t); }
  /** + while the left foot swings. */
  function swingSig(t: number): number { return swingOf('l', t) - swingOf('r', t); }
  /** A dip after the side's landings (the weight taken). */
  function landDip(sd: 'l' | 'r', t: number): number { let d = 0; for (const st of steps) if (st.s === sd && t > st.t1 - 40 && t < st.t1 + 360) d = Math.max(d, bump(t, st.t1 - 40, st.t1 + 360)); return d; }
  const walkTs = ev.walks;
  function walkW(t: number): number { let w = 0; for (const [a, b] of walkTs) w = Math.max(w, ss((t - a + 100) / 450) * (1 - ss((t - b + 250) / 450))); return w; }
  const init: Record<'l' | 'r', FootSpot> = { l: { x: C.foot.l.x, z: C.foot.l.z, h: 0, yaw: 0, lat: C.foot.l.x }, r: { x: C.foot.r.x, z: C.foot.r.z, h: 0, yaw: 0, lat: C.foot.r.x } };
  const gaitAt = (t: number) => {
    let bob = 0, sway = 0, ds = 0;
    for (const st of steps) {
      if (t > st.t0 && t < st.t1) { const u = (t - st.t0) / (st.t1 - st.t0); bob += Math.sin(Math.PI * u); sway += k_(other(st.s)) * swayA(other(st.s)) * Math.sin(Math.PI * u); }
      if (t > st.t1 - 60 && t < st.t1 + 200) ds = Math.max(ds, bump(t, st.t1 - 60, st.t1 + 200));
    }
    return { bob, sway, ds };
  };

  // ---------- frames ----------
  const keys: HandToolKey[] = [];
  const errs: number[] = [];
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
  for (const [i, tt] of ts.entries()) {
    const h = ch(tt);
    const c = { x: cx(tt), z: cz(tt), h };
    const lat = yawV(h, V(1, 0, 0));
    const gt = gaitAt(tt);
    const ww = walkW(tt);
    const fl = footAt(steps, init.l, 'l', tt), fr = footAt(steps, init.r, 'r', tt);
    // the arms' swing: forward with the other leg (the other foot ahead)
    const fw = yawV(h, V(0, 0, 1));
    const d = ((fr.spot.x - fl.spot.x) * fw.x + (fr.spot.z - fl.spot.z) * fw.z) / 0.6;
    const q = { l: Math.max(-1, Math.min(1, d)), r: Math.max(-1, Math.min(1, -d)) };
    const arms = armsAt(tt, q, ww);
    const look = lookAt?.(tt, c);
    const sw = gt.sway * ww + latShift(tt);
    const lv = lean.at(tt);
    const F: DFrame = {
      px: c.x + lat.x * sw - fw.x * 0.0022 * lv, pz: c.z + lat.z * sw - fw.z * 0.0022 * lv,
      hy: C.hyStand - 0.012 - dipA * gt.ds * ww + bobA * gt.bob * ww + hyAt(tt) + hyOff.at(tt),
      yaw: h + extraYaw(tt), lean: lv, roll: rollAt(tt), twist: twistAt(tt), legs: { l: fl.plant, r: fr.plant }, arms,
      ...(look ? { look: { pt: look.clone().sub(V(0, elev, 0)), w: lw.at(tt) } } : {}),
    };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = { ...sv.root };
    // the trunk's side lean on the spine and chest (the pelvis's roll is the frame's)
    const sl = sideAt(tt);
    if (sl) {
      const add = (n: JointName, a: number) => { j[n] = quatToEuler(eulerToQuat(j[n]).multiply(eulerToQuat([0, 0, -a] as Euler))); };
      add('spine', sl * 0.55); add('chest', sl * 0.45);
      add('neck', -sl * 0.35);
    }
    addHead(j, { pitch: headP.at(tt), roll: headRollAt(tt) });
    // a hand on the hip / thigh (table.ts's solve on the posed body)
    let e = NaN;
    for (const sd of ['l', 'r'] as const) {
      const w = goalW[sd].at(tt);
      const gf = goalOf[sd];
      if (!gf || w <= 0.001) { prevWrist[sd] = undefined; continue; }
      const g = fkFull(j, root);
      const rootL = { x: 0, y: root.y, z: 0, yaw: 0 };
      const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm) });
      const goal0 = loc(gf(tt, g, root.yaw));
      let cg = grips.get(sd);
      if (!cg) { cg = bestGrip(j, rootL, goal0); grips.set(sd, cg); }
      const goal = gripped(goal0, cg);
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = w >= 0.999 ? (r.arm[nm] as Euler) : slerpE(j[nm], r.arm[nm] as Euler, ss(w));
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (w >= 0.999) e = Math.max(Number.isNaN(e) ? 0 : e, Math.round(r.err * 10000) / 10000);
    }
    let out = j;
    if (tt < 450) {
      out = { ...j } as JointPose;
      const w = ss(tt / 450);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    root.y += elev;
    keys.push({ tMs: tt, joints: out, root, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    errs.push(e);
  }
  const hev: HandToolEvents = { pushes: [], strokeLen: [], steps: steps.map((st) => [st.t0, st.t1] as [number, number]), strikes: [], down: [], walkstyle: ev };
  return { keys, durationMs: Math.round(total), beatMs, held: [], events: hev, err: errs, ...(seat ? { seat } : {}) };
}

/** The run's events shifted into the clip (absolute ms). */
export function walkStyleClipEvents(e: WalkStyleEvents, sh: (x: number) => number): WalkStyleEvents {
  const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
  return {
    kind: e.kind,
    walks: e.walks.map((w) => [sh(w[0]), sh(w[1]), w[2]]),
    ...(e.rope ? { rope: w2(e.rope) } : {}), ...(e.wobbles ? { wobbles: e.wobbles.map(w2) } : {}),
    ...(e.pose ? { pose: w2(e.pose) } : {}), ...(e.turn ? { turn: w2(e.turn) } : {}),
    ...(e.bad ? { bad: e.bad } : {}), ...(e.thigh ? { thigh: w2(e.thigh) } : {}),
    ...(e.slides ? { slides: e.slides.map((x) => [x[0], sh(x[1]), sh(x[2])] as ['l' | 'r', number, number]) } : {}),
  };
}
