// Clapping (docs/clap.md): "clap excitedly", "applaud enthusiastically", "a slow sarcastic clap", "polite golf clap",
// "clap your hands above your head", "clap three times".
//
// Why: the library's `clap` arm pose is one static pose (the hands in front of the chest, close together) with no
// cycle and no contact solve, so a clapping beat brought the hands near each other and held them there: 0-2 palm
// contacts per clip in 36 UI-path runs (audit 1223c, out/clap2/before), the palms 4-15 cm apart and drifting. The
// height and the trunk came from whatever head / spine the router picked with it: "clap excitedly" got lean_forward
// / look_down (the hands at the belly, the trunk 12-22 deg forward, the head 18-44 deg down) or proud_chest + nod
// (the hands at the face); the overhead clap held the hands 40-50 cm apart above the head; a golf clap and a slow
// clap were the same pose as an excited one.
//
// The run of the decision's clapping beats on the spot is staged here, solved per frame and played raw (a
// real-motion window, like handlook.ts):
//   - the style from the words: excited (fast ~3.6 Hz, the contact at upper-chest height, the chest up, a knee
//     bounce up onto the toes, the head up), normal (~2.6 Hz, mid-chest), slow / sarcastic (~1 Hz, a wide arc,
//     deadpan: still trunk and legs, the head level with a slight tilt), golf / polite (small and low, the right
//     fingers onto the left palm), overhead (the palms meeting above the head, the chest lifted, the face up);
//   - the count: the prompt's ("clap three times": exactly 3), else the script's, else the beats' time at the rate;
//   - both palms solved onto the contact point in the chest frame (floorreach.solveArm, one swivel per arm for the
//     run, so the elbows never flip); the palms strike (closing velocity at contact), dwell, and rebound open; the
//     joined hands give a little at each contact.
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, clampEuler, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { solveArm, type HandTarget } from './floorreach.js';
import { legsAt, reachOf, standZ } from './exercise.js';
import { slerpEuler } from './motionlib/adapt.js';
import { JOINTS } from './types.js';

/** false = the old behaviour (the beat's picks; env HUMANOID_CLAP=0). */
export const CLAP_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_CLAP !== '0' };

export type ClapStyle = 'excited' | 'normal' | 'slow' | 'golf' | 'overhead';
export interface ClapSpec { style: ClapStyle; /** Exactly this many claps (the prompt counts them). */ count?: number }

/**
 * Style numbers. Contact point: chest-frame offsets from the chest joint (m; the chest joint is 1.25 m on the 1.75 m
 * figure, the shoulders 1.43, the chin ~1.52, the head top 1.75): y up, z forward. open: the palm gap at the widest
 * (m). rate: claps per second. chest / spine: trunk pitch (deg, + = forward; - = the chest lifted). head: head + neck
 * pitch (deg, + = down). bounce: knee dip (deg of knee flexion at the dip). heel: heel lift between the dips (deg of
 * foot pitch: up on the toes). give: the joined hands drop at each contact (m). raise / lower: ms.
 */
export const CLAP = {
  excited: { y: 0.12, z: 0.4, open: 0.22, rate: 3.6, chest: -6, spine: -2, head: 3, tilt: 0, bounce: 9, heel: 9, give: 0.012, raise: 380, lower: 480, fingersUp: 0.55 },
  normal: { y: 0.08, z: 0.39, open: 0.26, rate: 2.6, chest: -2, spine: 0, head: 1, tilt: 0, bounce: 3, heel: 0, give: 0.01, raise: 450, lower: 520, fingersUp: 0.45 },
  slow: { y: 0.06, z: 0.4, open: 0.5, rate: 1.0, chest: 0, spine: 0, head: 0, tilt: 5, bounce: 0, heel: 0, give: 0.006, raise: 650, lower: 650, fingersUp: 0.4 },
  golf: { y: -0.08, z: 0.34, open: 0.075, rate: 2.4, chest: 1, spine: 0, head: 3, tilt: 0, bounce: 0, heel: 0, give: 0.004, raise: 480, lower: 520, fingersUp: 0.2 },
  overhead: { y: 0.64, z: 0.12, open: 0.3, rate: 2.8, chest: -6, spine: -2, head: -16, tilt: 0, bounce: 8, heel: 7, give: 0.012, raise: 520, lower: 600, fingersUp: 4 },
} as const;
/** The palms rest in contact for this share of a cycle; the widest opening is at `OPEN_AT`. */
const DWELL = 0.07, OPEN_AT = 0.48;

// ---------- words ----------
const CLAP_PROMPT = /\bclap\w*|\bapplau\w*|\bovation\b/;
const CLAP_W = /\bclap\w*|\bapplau\w*|\bovation\b|\b(?:palms?|hands?) (?:together|meet\w*)\b|\bbring\w* (?:the |his |her |their |your |both )?(?:hands|palms) (?:up )?together\b/;
/** A beat that does something else as well (staged by its own engine). */
const OTHER_W = /\bstomp\w*|\bjump\w*|\bhop\w*|\bkick\w*|\bmarch\w*|\bdanc\w*|\bspin\w*|\bwav(?:e|es|ing)\b|\bpoint\w*|\bwalk\w*|\bstep\w*|\bsits?\b|\bsitting\b|\bkneel\w*|\bbow\w*/;
const DROP_W = /\b(?:lowers?|lowering|drops?|dropping|lets?|letting|relax\w*|settl\w*|returns?|rests?)\b[^.;]{0,30}\b(?:arms?|hands?|sides?|rest|down)\b|\bback (?:to|at) (?:the |his |her |their |your )?sides?\b|\barms? (?:fall|drop)\w*/;
const OVERHEAD_W = /\b(?:above|over) (?:the |his |her |their |your |my )?heads?\b|\boverhead\b|\bhigh above\b/;
const GOLF_W = /\bgolf\b|\bpolite\w*|\bgentl\w*|\bsoft\w*|\bquiet\w*|\breserved\b|\brestrained\b|\bdainty\b|\bdelicate\w*|\bsedate\w*/;
const SLOW_W = /\bsarcas\w*|\bslow\w*|\bmock\w*|\bironic\w*|\bdeadpan\b|\bunimpress\w*|\bsardonic\w*|\bbored\b|\bhalf-?hearted\w*|\bunenthusias\w*|\bsincere\w*|\bdry\b|\bdryly\b/;
const EXCITED_W = /\bexcit\w*|\benthusias\w*|\bwild\w*|\becstatic\w*|\bthrill\w*|\bjoy\w*|\bdelight\w*|\bcheer\w*|\beager\w*|\bhapp\w*|\bovation\b|\bbravo\b|\bcelebrat\w*|\bvigorous\w*|\bloud\w*|\bfurious\w*|\bfrantic\w*|\brapid\w*|\bfast\b|\bquick\w*|\benerget\w*|\bexuberan\w*|\belat\w*|\bpumped\b|\bhyped?\b|\bfan\b|\bcrowd\b|\bthunderous\b/;
const NUM: Record<string, number> = { once: 1, one: 1, a: 1, twice: 2, two: 2, three: 3, thrice: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NUM_RE = '(once|twice|thrice|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';

/** The count of claps the words name ("clap three times", "two claps", "clap twice"), or undefined. */
export function clapCountOf(text: string): number | undefined {
  const s = (text ?? '').toLowerCase();
  const m = new RegExp(`\\bclap\\w*(?:\\s+(?:your|his|her|their|the|my|both))?(?:\\s+hands)?(?:\\s+\\w+ly)?\\s+${NUM_RE}(?:\\s+times)?\\b`).exec(s)
    ?? new RegExp(`\\b${NUM_RE}(?:\\s+times)\\b`).exec(s)
    ?? new RegExp(`\\b${NUM_RE}\\s+(?:\\w+\\s+)?claps\\b`).exec(s);
  if (!m) return undefined;
  const w = m[1];
  if (w === 'once' || w === 'twice' || w === 'thrice' || /times/.test(m[0]) || /claps\b/.test(m[0]) || /^\d+$/.test(w)) {
    const n = /^\d+$/.test(w) ? Number(w) : NUM[w];
    return n >= 1 && n <= 30 ? n : undefined;
  }
  return undefined;
}

/** The clap a prompt names, or undefined. */
export function clapOf(text: string): ClapSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!CLAP_PROMPT.test(s)) return undefined;
  const style: ClapStyle = OVERHEAD_W.test(s) ? 'overhead' : GOLF_W.test(s) ? 'golf' : SLOW_W.test(s) ? 'slow' : EXCITED_W.test(s) ? 'excited' : /\bapplau\w*/.test(s) ? 'excited' : 'normal';
  const count = clapCountOf(s);
  return { style, ...(count ? { count } : {}) };
}

interface BeatLike { beatIndex: number; root?: string; hand?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; body?: Partial<Record<string, string>> }[] } }

export interface ClapBeat { beatIndex: number; role: 'clap' | 'drop'; budgetMs?: number; count?: number }
export interface ClapRun { spec: ClapSpec; beats: ClapBeat[]; /** The script's count (the beats' words), when the prompt gives none. */ wordsCount?: number }

const STAND_LEGS = new Set(['stand', 'stand_wide', 'weight_left', 'weight_right', 'tiptoe']);
const wordsOf = (d: { plan: PlanLike }, b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();

/**
 * The clap run of a decision: from the first standing beat on the spot whose words clap (or whose arms pick `clap`)
 * through the following clapping beats, and a beat that lowers the hands after them; a beat that does something else
 * (steps, jumps, stomps, waves, ...) ends it.
 */
export function clapRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): ClapRun | undefined {
  if (!CLAP_STAGING.on || !d.plan) return undefined;
  const spec = clapOf(d.prompt);
  if (!spec) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const standing = (b: BeatLike) => (b.root ?? 'stay') === 'stay' && (STAND_LEGS.has(b.poses?.legs ?? 'stand') || /^c_/.test(b.poses?.legs ?? ''));
  const claps = (b: BeatLike, w: string) => (CLAP_W.test(w) || b.poses?.left_arm === 'clap' || b.poses?.right_arm === 'clap') && !OTHER_W.test(w.replace(CLAP_W, ''));
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const out: ClapBeat[] = [];
  for (const b of beats) {
    const w = wordsOf(d, b);
    if (!out.length) {
      if (standing(b) && claps(b, w)) out.push({ beatIndex: b.beatIndex, role: 'clap', budgetMs: budget(b), count: clapCountOf(w) });
      else if (out.length === 0 && beats.indexOf(b) >= 2) return undefined;
      continue;
    }
    if (!standing(b)) break;
    if (claps(b, w)) { out.push({ beatIndex: b.beatIndex, role: 'clap', budgetMs: budget(b), count: clapCountOf(w) }); continue; }
    if (DROP_W.test(w) && !OTHER_W.test(w)) out.push({ beatIndex: b.beatIndex, role: 'drop', budgetMs: budget(b) });
    break;
  }
  if (!out.length) return undefined;
  const counted = out.filter((b) => b.count);
  const wordsCount = counted.length ? counted.reduce((s, b) => s + (b.count ?? 0), 0) : undefined;
  return { spec, beats: out, ...(wordsCount ? { wordsCount } : {}) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them (legs: the bounce). */
export function clapParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- geometry ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
interface Frame { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
function chestFrame(g: FkResult): Frame {
  return { o: g.pos.chest.clone(), r: V(1, 0, 0).applyQuaternion(g.rot.chest), u: V(0, 1, 0).applyQuaternion(g.rot.chest), f: V(0, 0, 1).applyQuaternion(g.rot.chest) };
}
const at = (F: Frame, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Frame, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
/** The palm centre (face.ts PALM) and the fingertip (face.ts FINGERTIP) of a hand. */
export function palmPointOf(g: FkResult, s: 'l' | 'r'): Vector3 { return V(0, -0.06, 0.005).applyQuaternion(g.rot[`${s}_wrist`]).add(g.pos[`${s}_wrist`]); }
export function tipPointOf(g: FkResult, s: 'l' | 'r'): Vector3 { return V(0, -0.11, 0.005).applyQuaternion(g.rot[`${s}_wrist`]).add(g.pos[`${s}_wrist`]); }

/**
 * The hand targets at palm gap `gap` (m), the joined hands `dy` m below the contact point. A clap: both palms on the
 * contact point facing each other, the fingers forward and up, the hands hinging open a little as they part. A golf
 * clap: the left hand still, palm up and toward the right, the right fingers tapping onto it from above.
 */
function targetsOf(spec: ClapSpec, g: FkResult, gap: number, dy: number): HandTarget[] {
  const P = CLAP[spec.style];
  const F = chestFrame(g);
  const C = at(F, 0, P.y - dy, P.z);
  if (spec.style === 'golf') {
    const n = dir(F, -0.55, 0.8, 0.1); // the left palm's normal: up and toward the right hand
    const lf = dir(F, -0.25, 0.15, 1); // left fingers forward, a little in
    const lfo = lf.clone().addScaledVector(n, -lf.dot(n)).normalize();
    const lp = C.clone().addScaledVector(F.r, 0.02);
    // the right fingertips onto the left palm, from above and the right
    const rf = dir(F, 0.55, -0.55, 0.6);
    const rp = n.clone().negate();
    const rfo = rf.clone().addScaledVector(rp, -rf.dot(rp)).normalize();
    return [
      { side: 'l', point: lp.clone().addScaledVector(n, -0.004), at: 'palm', fingers: lfo, palm: n },
      { side: 'r', point: lp.clone().addScaledVector(n, 0.007 + gap), at: 'tips', fingers: rfo, palm: rp },
    ];
  }
  const hinge = Math.min(1, gap / Math.max(0.05, P.open)) * 14;
  return (['l', 'r'] as const).map((sd) => {
    const k = k_(sd);
    const palm0 = F.r.clone().multiplyScalar(-k); // the left palm faces the right hand
    const fingers0 = dir(F, 0, P.fingersUp, 1);
    // the hands open like a book about the heels of the palms
    const q = new Quaternion().setFromAxisAngle(F.u, -k * hinge * DEG);
    const palm = palm0.clone().applyQuaternion(q);
    const fingers = fingers0.clone().applyQuaternion(q);
    const fo = fingers.addScaledVector(palm, -fingers.dot(palm)).normalize();
    return { side: sd, point: C.clone().addScaledVector(F.r, k * (gap / 2 + 0.0035)), at: 'palm' as const, fingers: fo, palm };
  });
}

// ---------- the routine ----------
export interface ClapKey { tMs: number; joints: JointPose; beatIndex: number; kind: 'pose' | 'hold' }
export interface ClapRoutine {
  keys: ClapKey[];
  durationMs: number;
  /** Each beat's window (ms from the run's start). */
  beatMs: Map<number, [number, number]>;
  /** The contact times (ms from the run's start). */
  contactsMs: number[];
  /** Claps per second; the claps played. */
  rate: number; claps: number;
}
export interface ClapInput { run: ClapRun; from: JointPose; rest: JointPose; seed?: number }

const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const FRAME_MS = 1000 / 30;
/** The clapping time when nothing counts the claps (ms): the beats' budgets, clamped per style. */
const SPAN_MS: Record<ClapStyle, [number, number]> = { excited: [1900, 3400], normal: [1300, 2600], slow: [3000, 5200], golf: [2000, 3000], overhead: [1700, 3000] };

/** How many claps the run plays. */
export function clapCount(run: ClapRun): number {
  const st = run.spec.style;
  const P = CLAP[st];
  if (run.spec.count) return run.spec.count;
  const budget = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1300), 0) - P.raise - P.lower;
  const [lo, hi] = SPAN_MS[st];
  const byTime = Math.max(2, Math.round((Math.max(lo, Math.min(hi, budget)) / 1000) * P.rate) + 1);
  if (!run.wordsCount) return byTime;
  // a burst of excited applause is not over in four quick claps; a counted slow / polite clap keeps its count
  return st === 'excited' || st === 'overhead' ? Math.max(run.wordsCount, byTime) : Math.max(st === 'slow' ? 3 : 2, Math.min(12, run.wordsCount));
}

export function clapRoutine(inp: ClapInput): ClapRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const P = CLAP[spec.style];
  const n = clapCount(run);
  const per = 1000 / P.rate;
  const closeMs = (1 - OPEN_AT) * per;
  const tFirst = P.raise + closeMs * 0.6;
  const contacts = Array.from({ length: n }, (_, i) => tFirst + i * per);
  const tLast = contacts[contacts.length - 1];
  const holdAfter = spec.style === 'slow' ? 260 : 120;
  const lowerAt = tLast + holdAfter;
  const total = Math.round(lowerAt + P.lower);
  const dwell = Math.max(18, DWELL * per);

  /** The palm gap at time t (m): open on the raise, strike / dwell / rebound per clap, opening on the way down. */
  const gapAt = (t: number): number => {
    if (t <= contacts[0] - closeMs * 0.6) return P.open;
    if (t < contacts[0]) { const u = (contacts[0] - t) / (closeMs * 0.6); return P.open * u * u; }
    if (t > tLast) {
      const u = (t - tLast - dwell) / Math.max(1, total - tLast - dwell);
      return u <= 0 ? 0 : 0.6 * P.open * Math.sin(Math.PI / 2 * Math.min(1, u * 1.6));
    }
    const i = Math.min(n - 2, Math.floor((t - contacts[0]) / per));
    const ph = (t - contacts[i]) / per;
    if (ph * per < dwell) return 0;
    const dw = dwell / per;
    if (ph < OPEN_AT) { const u = (ph - dw) / (OPEN_AT - dw); return P.open * (1 - (1 - u) * (1 - u)); }
    const u = (ph - OPEN_AT) / (1 - OPEN_AT);
    return P.open * (1 - u * u);
  };
  /** The joined hands give at each contact (m, down). */
  const giveAt = (t: number): number => {
    let d = 0;
    for (const c of contacts) { const u = (t - c) / Math.min(220, 0.6 * per); if (u > 0 && u < 1) d = Math.max(d, P.give * Math.sin(Math.PI * u)); }
    return d;
  };
  /** The hands up (0 at rest, 1 at the clap). */
  const upAt = (t: number): number => (t < P.raise ? ss(t / P.raise) : t > lowerAt ? 1 - ss((t - lowerAt) / P.lower) : 1);
  // the bounce: a knee dip at every clap (every second one at a fast rate), up onto the toes between
  const bounceEvery = P.rate > 3 ? 2 : 1;
  const bounceAt = (t: number): number => {
    if (!P.bounce && !P.heel) return 0;
    const pb = per * bounceEvery;
    const ph = (t - contacts[0] - 50) / pb;
    return 0.5 + 0.5 * Math.cos(2 * Math.PI * ph);
  };
  const envAt = (t: number) => Math.min(ss((t - (contacts[0] - per)) / per), 1 - ss((t - tLast) / Math.max(200, 0.8 * P.lower)));

  // ---- the trunk / head at the clap ----
  const trunk = (j: JointPose, w: number, b: number, t: number) => {
    const bob = spec.style === 'excited' || spec.style === 'overhead' ? 1.5 * (b - 0.5) : 0;
    j.spine = clampEuler('spine', [j.spine[0] + P.spine * w, j.spine[1], j.spine[2]]);
    j.chest = clampEuler('chest', [j.chest[0] + (P.chest + bob) * w - 0.6 * Math.sin((2 * Math.PI * t) / 3900), j.chest[1], j.chest[2]]);
    // the head: up with the claps (a small nod at each one when excited), level and tilted for a deadpan clap
    const nod = spec.style === 'excited' ? 2 * Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, giveAt(t) / Math.max(1e-6, P.give))))) : 0;
    const hp = (P.head + nod) * w;
    j.neck = clampEuler('neck', [j.neck[0] + 0.45 * hp, j.neck[1], j.neck[2] + 0.4 * P.tilt * w]);
    j.head = clampEuler('head', [j.head[0] + 0.55 * hp, j.head[1], j.head[2] + 0.6 * P.tilt * w]);
  };
  // ---- the swivel of each arm (one per run: the elbow never flips) ----
  const full = { ...rest } as JointPose;
  trunk(full, 1, 0.5, 0);
  const gFull = fkFull(full, ZERO);
  const swivel: Record<'l' | 'r', number> = { l: 0, r: 0 };
  {
    for (const tA of targetsOf(spec, gFull, 0, 0)) {
      let best = { sw: 0, v: Infinity };
      for (const sw of [-80, -60, -40, -20, 0, 20, 40, 60, 80]) {
        const r = solveArm(full, ZERO, tA, [sw]);
        const ro = solveArm(full, ZERO, targetsOf(spec, gFull, P.open, 0).find((x) => x.side === tA.side)!, [sw]);
        const g = fkFull({ ...full, ...r.arm } as JointPose, ZERO);
        const e = g.pos[`${tA.side}_elbow`], sh = g.pos[`${tA.side}_shoulder`];
        // the elbows down and a little out from the ribs (overhead: out to the sides)
        const out = k_(tA.side) * (e.x - sh.x);
        const shape = spec.style === 'overhead' ? Math.max(0, 0.1 - out) * 4 : Math.max(0, e.y - (sh.y - 0.2)) * 4 + Math.max(0, 0.02 - out) * 4 + Math.max(0, out - 0.12) * 4 + Math.max(0, 0.06 - (e.z - sh.z)) * 4;
        const v = (r.err + ro.err) * 60 + (Math.max(0, r.clash) + Math.max(0, ro.clash)) * 80 + shape + Math.abs(sw) / 400;
        if (v < best.v) best = { sw, v };
      }
      swivel[tA.side] = best.sw;
    }
  }

  // ---- frames (30 fps, plus a key at every contact's start and end so the palms meet on a key) ----
  const times = new Set<number>();
  for (let i = 0; i <= Math.ceil(total / FRAME_MS); i++) times.add(Math.min(total, Math.round(i * FRAME_MS)));
  for (const c of contacts) { times.add(Math.round(c)); times.add(Math.round(c + dwell)); }
  const ts = [...times].sort((a, b) => a - b).filter((x, i, a) => i === 0 || x - a[i - 1] >= 4 || contacts.some((c) => Math.abs(Math.round(c) - x) < 1 || Math.abs(Math.round(c + dwell) - x) < 1));
  const dedup = ts.filter((x, i, a) => i === 0 || x > a[i - 1]);
  const z0 = standZ(rest);
  const fr = fkFull(rest, ZERO);
  const w0 = Math.abs(fr.pos.l_ankle.x - fr.pos.hips.x);
  const blendIn = Math.min(400, Math.max(200, P.raise * 0.6));
  const from = inp.from;
  // beat windows: the run's time split over the beats by their budgets (the drop beat takes the lowering)
  const beatMs = new Map<number, [number, number]>();
  {
    const cl = run.beats.filter((b) => b.role === 'clap');
    const drop = run.beats.find((b) => b.role === 'drop');
    const clapEnd = drop ? lowerAt : total;
    const sum = cl.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
    let a = 0;
    for (const b of cl) { const z = a + (clapEnd * (b.budgetMs ?? 1300)) / sum; beatMs.set(b.beatIndex, [Math.round(a), Math.round(z)]); a = z; }
    if (drop) beatMs.set(drop.beatIndex, [Math.round(lowerAt), total]);
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const keys: ClapKey[] = [];
  for (const [ki, tt] of dedup.entries()) {
    const w = upAt(tt);
    const env = envAt(tt);
    const b = bounceAt(tt) * env;
    const j = { ...rest } as JointPose;
    trunk(j, w, 0.5 + (b - 0.5 * env), tt);
    // the legs: a knee dip at the clap, up on the balls of the feet between
    if (P.bounce || P.heel) legsAt(j, { w: w0, z0, reach: reachOf(3 + P.bounce * b), toe: 2, heel: P.heel * env * (1 - bounceAt(tt)) });
    if (w > 0.001) {
      const g0 = fkFull(j, ZERO);
      for (const ht of targetsOf(spec, g0, gapAt(tt), giveAt(tt))) {
        const r = solveArm(j, ZERO, ht, [swivel[ht.side]]);
        for (const a of ARMS.filter((x) => x.startsWith(ht.side))) {
          const solved = (r.arm[a] ?? j[a]) as Euler;
          j[a] = w >= 0.999 ? solved : slerpEuler(rest[a], solved, w);
        }
      }
    }
    let out = j;
    if (tt < blendIn) {
      const u = ss(tt / blendIn);
      out = Object.fromEntries(JOINTS.map((n2) => [n2, slerpEuler(from[n2], j[n2], u)])) as JointPose;
    }
    keys.push({ tMs: tt, joints: out, beatIndex: beatAt(tt), kind: ki === dedup.length - 1 ? 'pose' : 'hold' });
  }
  return { keys, durationMs: total, beatMs, contactsMs: contacts.map((c) => Math.round(c)), rate: P.rate, claps: n };
}
