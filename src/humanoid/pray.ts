// Praying (docs/marchpray.md): "pray", "pray with hands together", "bow your head in prayer" and "kneel and pray" are
// staged for the whole clip, solved per frame on the fall pass's body model.
//
// Why: the router's picks were cross_chest on both arms under look_down / bow (audit; out/marchpray/before, seeds
// 5101-5106): the forearms crossed low over the belly, the palms apart and facing the body, never pressed together at
// the chest; "kneel and pray" knelt on one knee (the half-kneel) or stood.
//
// The prayer (run frame: +z forward, +x the character's left):
//   - the hands come up from the sides and meet ~11 cm in front of the sternum, the palms pressed flat together (each
//     palm centre 1.2 cm off the midline, the normals facing), the fingers up and a little forward, the elbows relaxed
//     down at the sides; the hands ride on the chest (their goal is in the chest's frame) through the breath;
//   - the head bows (~24 deg; "bow your head" ~34) and the eyes go down to a point before the hands / knees;
//   - a slow breath (a 4 s cycle: the chest ~0.6 deg, a light sway of the pelvis), the rest still;
//   - kneel: a step back with one foot onto its toes, that knee down (the half kneel), then the other knee down beside
//     it (the thighs ~6 deg forward of vertical), the toes untucked so the shins and the feet lie on the floor; then the
//     hands come together and the head bows.
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { eulerToQuat, fkFull, quatToEuler, type JointPose } from './skeleton.js';
import { solveBody, type ArmDir, type Body, type LegAim, type LegP, type LegPlant, type Mix } from './fall.js';
import { ctxOf, solveHand, type Ctx, type Goal } from './ball.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_PRAY=0). */
export const PRAY_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PRAY !== '0' };

export interface PraySpec {
  /** Down on both knees first. */
  kneel: boolean;
  /** The words name the head bowed (a deeper bow). */
  bow: boolean;
}

// ---------- words ----------
const PRAY_W = /\bpray(?:s|ed|ing)?\b|\bprayers?\b|\bprayerful\w*/;
/** Figurative / other prayers: "pray it works", "pray that ...", a praying mantis, prayer flags, a prayer app. */
const NOT_PRAY = /\bpraying mantis\w*|\bmantis\b|\bpray(?:s|ed|ing)? (?:it|that|this|we|they|he|she|i|you|things|everything|nothing) (?:\w+)|\bpray(?:s|ed|ing)? (?:to god |to heaven )?(?:that|it'll|it will|it works|for (?:luck|the best))\b|\bprayer (?:flags?|wheel|beads|app|book|rug|mat|times?|room|request)\b|\bpraying for (?:luck|the best)\b|\b(?:a )?prayer'?s? chance\b|\bon a wing and a prayer\b|\banswered prayers?\b/;
/** Staged elsewhere (a table / a meal, a dance, water, a fall, a hug): left alone. */
const OTHER_W = /\btable\b|\bmeal\b|\bdinner\b|\bdanc\w*|\bswim\w*|\bwater\b|\bfall\w*|\bfell\b|\bhug\w*|\bshak\w* hands?\b|\bmarch\w*|\bsalut\w*/;
const KNEEL_W = /\bkneel\w*|\bknelt\b|\bon (?:his|her|their|your|my|both|the) knees\b|\b(?:get|gets|got|go|goes|went|drop|drops|dropped|fall|falls) (?:down )?(?:on|onto) (?:his|her|their|your|my|both|the)? ?knees\b/;
const BOW_W = /\bbow(?:s|ed|ing)? (?:your|his|her|their|the|my|one's) head\b|\bhead (?:bowed|down|lowered)\b|\blower(?:s|ed|ing)? (?:your|his|her|their|the|my) head\b/;

/** The prayer a prompt names, or undefined. */
export function prayOf(text: string): PraySpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!PRAY_W.test(s) || NOT_PRAY.test(s) || OTHER_W.test(s)) return undefined;
  return { kneel: KNEEL_W.test(s), bow: BOW_W.test(s) };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface PrayBeat { beatIndex: number; budgetMs?: number }
export interface PrayRun { spec: PraySpec; beats: PrayBeat[] }

/** The prayer run: every beat of the clip (the prompt names the prayer; it takes the whole clip). */
export function prayRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): PrayRun | undefined {
  if (!PRAY_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec = prayOf(d.prompt);
  if (!spec) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function prayParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- helpers ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const DEG = Math.PI / 180;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));
const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();

/** The prayer's geometry (m, deg): the hands before the sternum, the palm's half thickness, the fingers' tilt forward, the elbows' swivel, the bows. */
export const PRAY = {
  /** The sternum (chest frame): the front of the chest at mid-sternum. */
  sternum: [0, 0.1, 0.105] as [number, number, number],
  /** The palms' centre ahead of the sternum, and above it (chest frame). */
  ahead: 0.1, up: 0,
  palmHalf: 0.012, fingerTilt: 15, swivel: -32,
  bow: 27, bowDeep: 36, bowKneel: 25,
  /** Both knees down: the thighs forward of vertical. */
  kneelThigh: 6,
} as const;

/** A kneeling leg (the knee on the floor, relative to the hips joint in the heading frame): the toes tucked (`flat` 0) or the shin and the foot flat on the floor (`flat` 1). */
function kneelLeg(s: 'l' | 'r', thigh: number, flat: number, out = 0.012): LegAim {
  const k = sx(s);
  const th = thigh * DEG;
  const knee: [number, number, number] = [k * (0.095 + out), -0.05 - 0.42 * Math.cos(th), 0.42 * Math.sin(th)];
  const inc = lerp(18, 2.5, flat) * DEG;
  const ankle: [number, number, number] = [knee[0], knee[1] + 0.4 * Math.sin(inc), knee[2] - 0.4 * Math.cos(inc)];
  return { kind: 'aim', knee, ankle, point: lerp(8, 52, flat) };
}
/** The pelvis height that puts a kneeling leg's knee on the floor (its surface sphere 5.5 cm). */
const kneelHy = (thigh: number) => 0.055 + 0.05 + 0.42 * Math.cos(thigh * DEG) + 0.003;
const plant = (x: number, z: number, pitch = 0, lift = 0): LegPlant => ({ kind: 'plant', x, z, pitch, lift, yaw: 0 });
const REST_ARM: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };

/** A frame: the trunk and the legs (with mixes), the hands' weight onto the prayer, the head's bow. */
interface PFrame {
  px: number; pz: number; hy: number;
  lean: number; roll: number; breath: number;
  legs: { l: [LegP, LegP, number]; r: [LegP, LegP, number] };
  /** The hands' progress from hanging (0) through apart before the chest (0.6) to pressed (1). */
  hands: number;
  bow: number;
}

// ---------- the routine ----------
export interface PrayKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface PrayRoutine {
  keys: PrayKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The eyes' target (run frame) and its windows (ms). */
  look: [number, number, number];
  gazeMs: [number, number][];
  /** The palms pressed (ms); on both knees (the judge's floor support); the descent (a moving support). */
  pressMs: [number, number];
  floorMs: [number, number][];
  dynMs: [number, number][];
  /** Per key: the palms' goal miss (m, the worse hand). */
  err: number[];
}
export interface PrayInput { run: PrayRun; from: JointPose; rest: JointPose; seed?: number }

/** Plans and solves the prayer's frames. Pure. */
export function prayRoutine(inp: PrayInput): PrayRoutine {
  const { run, rest } = inp;
  const sp = run.spec;
  const seed = inp.seed ?? 0;
  const R = rng(seed * 61 + 17);
  const C: Ctx = ctxOf(rest);
  const budget = run.beats.reduce((a, b) => a + (b.budgetMs ?? 0), 0);
  const foot = C.foot;
  const ankle0 = { x: (foot.l.x + foot.r.x) / 2, z: (foot.l.z + foot.r.z) / 2 };
  const stand = (s: 'l' | 'r') => plant(foot[s].x, foot[s].z);
  const bowDeg = (sp.bow ? PRAY.bowDeep : sp.kneel ? PRAY.bowKneel : PRAY.bow) + 4 * (R() - 0.5);
  const floorMs: [number, number][] = [];
  const dynMs: [number, number][] = [];
  let frame: (t: number) => PFrame;
  let tHands0: number, tPress: number, tBow0: number, dur: number;
  let look: Vector3;
  if (!sp.kneel) {
    tHands0 = 250 + 120 * R(); tPress = tHands0 + 1050;
    tBow0 = tHands0 + 600;
    dur = Math.max(6000, Math.min(9500, (budget || 0) + 1500));
    look = V(0, 0, 0.75);
    frame = (t) => ({
      px: 0, pz: 0, hy: C.hyStand - 0.003 - 0.002 * Math.sin((2 * Math.PI * t) / 4000),
      lean: 1.5 * ramp(t, tBow0, tBow0 + 900), roll: 0.25 * Math.sin((2 * Math.PI * t) / 8000) * ramp(t, tPress, tPress + 800),
      breath: 0.6 * Math.sin((2 * Math.PI * t) / 4000) * ramp(t, tPress - 400, tPress + 400),
      legs: { l: [stand('l'), stand('l'), 0], r: [stand('r'), stand('r'), 0] },
      hands: handsAt(t, tHands0, tPress), bow: bowDeg * ramp(t, tBow0, tBow0 + 1000),
    });
  } else {
    // the down knee: the right (the left on some seeds)
    const d: 'l' | 'r' = R() < 0.3 ? 'l' : 'r', u = other(d);
    const th = PRAY.kneelThigh;
    const hyK = kneelHy(th);
    const t1 = 250, t2 = t1 + 720, t3 = t2 + 820, t4 = t3 + 860, t5 = t4 + 420;
    // the half kneel: the down knee under the pelvis (the thigh vertical), the front foot where it stood
    const pzH = foot[u].z - 0.40;
    const hyH = kneelHy(0);
    // the step back onto the toes (a lunge's back foot), behind where the knee will land
    const back = plant(foot[d].x - sx(d) * 0.01, pzH - 0.3, 34);
    const lungeHy = C.hyStand - 0.09, lungePz = lerp(0, pzH, 0.45);
    // both knees: the pelvis over the knees, a little behind the half kneel's
    const pzK = pzH + 0.02;
    const legsAt = (t: number): PFrame['legs'] => {
      const L: Record<'l' | 'r', [LegP, LegP, number]> = { l: [stand('l'), stand('l'), 0], r: [stand('r'), stand('r'), 0] };
      // the down leg: steps back onto its toes, the knee goes down (the toes tucked), then the foot flattens
      const flat = ramp(t, t4 - 100, t5);
      if (t <= t1) L[d] = [stand(d), stand(d), 0];
      else if (t < t2) {
        const w = ss((t - t1) / (t2 - t1));
        const a = stand(d);
        L[d] = [plant(lerp(a.x, back.x, w), lerp(a.z, back.z, w), lerp(0, back.pitch, ss((t - t1) / (t2 - t1) * 1.4 - 0.2)), 0.07 * Math.sin(Math.PI * w)), back, 0];
      } else L[d] = [back, kneelLeg(d, 0, flat), ramp(t, t2 + 150, t3)];
      if (t >= t3) L[d] = [kneelLeg(d, lerp(0, th, ramp(t, t3, t4)), flat), kneelLeg(d, th, flat), 0];
      // the front leg: planted, then its knee down beside the other
      if (t >= t3) L[u] = [stand(u), kneelLeg(u, th, flat), ramp(t, t3 + 60, t4)];
      return L;
    };
    tHands0 = t4 - 150; tPress = tHands0 + 1050;
    tBow0 = tHands0 + 500;
    dur = Math.max(7500, Math.min(11000, (budget || 0) + 2500));
    look = V(0, 0, 0.55 + pzK);
    dynMs.push([0, t4]);
    floorMs.push([t4, dur]);
    frame = (t) => {
      // the pelvis: back over the lunge, down into the half kneel, back and down over both knees
      const pz = t < t2 ? lerp(0, lungePz, ramp(t, t1, t2)) : t < t3 ? lerp(lungePz, pzH, ramp(t, t2, t3)) : lerp(pzH, pzK, ramp(t, t3, t4));
      const hy = (t < t2 ? lerp(C.hyStand - 0.003, lungeHy, ramp(t, t1, t2)) : t < t3 ? lerp(lungeHy, hyH, ramp(t, t2, t3)) : lerp(hyH, hyK, ramp(t, t3, t4))) - 0.002 * Math.sin((2 * Math.PI * t) / 4000) * ramp(t, t4, t5);
      const px = t < t3 ? lerp(0, (foot[u].x - ankle0.x) * 0.35, ramp(t, t1, t2) * (1 - ramp(t, t3, t4))) : lerp((foot[u].x - ankle0.x) * 0.35, 0, ramp(t, t3, t4));
      // the trunk forward over the front foot going down, upright on the knees
      const lean = 12 * ramp(t, t1, t2) * (1 - ramp(t, t3 + 200, t4 + 200)) + 1.5 * ramp(t, tBow0, tBow0 + 900);
      return {
        px, pz, hy, lean, roll: 0.25 * Math.sin((2 * Math.PI * t) / 8000) * ramp(t, tPress, tPress + 800),
        breath: 0.6 * Math.sin((2 * Math.PI * t) / 4000) * ramp(t, tPress - 400, tPress + 400),
        legs: legsAt(t), hands: handsAt(t, tHands0, tPress), bow: bowDeg * ramp(t, tBow0, tBow0 + 1000),
      };
    };
  }
  // ---- beats: the first up to the press, the rest share the prayer ----
  const n = Math.max(1, Math.round(dur / FRAME_MS));
  const beatMs = new Map<number, [number, number]>();
  const bs = run.beats;
  if (bs.length === 1) beatMs.set(bs[0].beatIndex, [0, dur]);
  else {
    const inEnd = sp.kneel ? dynMs[0][1] : tPress;
    beatMs.set(bs[0].beatIndex, [0, inEnd]);
    const restB = bs.slice(1);
    restB.forEach((b, i) => beatMs.set(b.beatIndex, [inEnd + ((dur - inEnd) * i) / restB.length, inEnd + ((dur - inEnd) * (i + 1)) / restB.length]));
  }
  const beatAt = (tt: number) => { for (const [bi, [a, b]] of beatMs) if (tt >= a - 1e-6 && tt <= b + 1e-6) return bi; return bs[bs.length - 1].beatIndex; };
  const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const keys: PrayKey[] = [];
  const err: number[] = [];
  const wrist0: { l?: Euler; r?: Euler } = {};
  for (let i = 1; i <= n; i++) {
    const tt = (dur * i) / n;
    const F = frame(tt);
    const sv = solvePrayer(C, F, wrist0);
    let j = sv.joints;
    const wIn = tt < 300 ? ss(tt / 300) : 1;
    if (wIn < 1) {
      const j2 = { ...j } as JointPose;
      for (const nm of UPPER) j2[nm] = slerpE(inp.from[nm], j[nm], wIn);
      j = j2;
    }
    keys.push({ tMs: Math.round(tt), joints: j, root: sv.root, beatIndex: beatAt(tt), kind: tt >= dur - 1e-6 ? 'pose' : 'hold' });
    err.push(sv.err);
  }
  // each beat ends on a pose key (the last frame of its window)
  for (let i = 0; i < keys.length - 1; i++) if (keys[i + 1].beatIndex !== keys[i].beatIndex) keys[i].kind = 'pose';
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
  const rw = (w: [number, number]): [number, number] => [Math.round(w[0]), Math.round(Math.min(w[1], dur))];
  return {
    keys, durationMs: Math.round(dur), beatMs, look: [r3(look.x), r3(look.y), r3(look.z)], gazeMs: [rw([tBow0, dur])],
    pressMs: rw([tPress, dur]), floorMs: floorMs.map(rw), dynMs: dynMs.map(rw), err,
  };
}

/** The hands' progress: up from the sides (to 0.6: apart before the chest), then together (1) at the press. */
function handsAt(t: number, t0: number, tPress: number): number {
  const up = t0 + 0.72 * (tPress - t0);
  return t < up ? 0.6 * ramp(t, t0, up) : 0.6 + 0.4 * ramp(t, up, tPress);
}

/** The palms' goals (local to the root's x / z): pressed together before the sternum, in the chest's frame. */
function prayerGoals(j: JointPose, rootY: number, apart: number): { l: Goal; r: Goal } {
  const f = fkFull(j, { x: 0, y: rootY, z: 0, yaw: 0 });
  const q = f.rot.chest;
  const st = V(...PRAY.sternum);
  const c = st.clone().add(V(0, PRAY.up, PRAY.ahead)).applyQuaternion(q).add(f.pos.chest);
  const tilt = PRAY.fingerTilt * DEG;
  const fingers = V(0, Math.cos(tilt), Math.sin(tilt)).applyQuaternion(q);
  const mk = (s: 'l' | 'r'): Goal => {
    const k = sx(s);
    const nrm = V(-k, 0, 0).applyQuaternion(q);
    const pt = c.clone().addScaledVector(nrm, -(PRAY.palmHalf + apart));
    return { pt, palm: ortho(nrm, fingers), fingers: fingers.clone(), sw: PRAY.swivel };
  };
  return { l: mk('l'), r: mk('r') };
}
/** A hand hanging at the side as a goal (local to the root's x / z). */
function hangGoal(j: JointPose, rootY: number, s: 'l' | 'r'): Goal {
  const f = fkFull(j, { x: 0, y: rootY, z: 0, yaw: 0 });
  const k = sx(s);
  const h = f.pos.hips;
  return { pt: V(h.x + k * 0.21, h.y - 0.12, h.z + 0.02), palm: V(-k, 0, 0.1), fingers: V(0, -1, 0.05), sw: -40 };
}
function blendGoal(a: Goal, b: Goal, u: number): Goal {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const fingers = a.fingers.clone().lerp(b.fingers, u).normalize();
  return { pt: a.pt.clone().lerp(b.pt, u), palm: ortho(a.palm.clone().lerp(b.palm, u), fingers), fingers, sw: lerp(a.sw, b.sw, u) };
}

/** One frame: the body (the legs mixed between their specs), the palms onto the prayer, the head bowed. */
function solvePrayer(C: Ctx, F: PFrame, wrist0: { l?: Euler; r?: Euler }): { joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; err: number } {
  const lean = F.lean;
  const pelvis: Euler = [lean * 0.45, 0, F.roll];
  const spine: Euler = [lean * 0.32, 0, -F.roll * 0.5];
  const chest: Euler = [lean * 0.23 - F.breath, 0, -F.roll * 0.3];
  const pick = (m: [LegP, LegP, number]) => (m[2] >= 0.999 ? m[1] : m[0]);
  const B: Body = { px: F.px, pz: F.pz, hy: F.hy, yaw: 0, pelvis, spine, chest, neck: [0, 0, 0], head: [0, 0, 0], legs: { l: pick(F.legs.l), r: pick(F.legs.r) }, arms: { l: REST_ARM, r: REST_ARM }, ground: 'lift' };
  const mix: Mix = { legs: { l: F.legs.l, r: F.legs.r }, arms: { l: [REST_ARM, REST_ARM, 0], r: [REST_ARM, REST_ARM, 0] } };
  const fr = solveBody(B, C.rest, mix, 'lift');
  const j = { ...fr.joints } as JointPose;
  const root = fr.root;
  let err = NaN;
  if (F.hands > 0.001) {
    const apart = 0.05 * (1 - ss((F.hands - 0.6) / 0.4));
    const pg = prayerGoals(j, root.y, F.hands < 0.6 ? 0.05 : apart);
    err = 0;
    for (const s of ['l', 'r'] as const) {
      const g = F.hands < 0.6 ? blendGoal(hangGoal(j, root.y, s), pg[s], ss(F.hands / 0.6)) : pg[s];
      const r = solveHand(j, root.y, s, g, wrist0[s]);
      Object.assign(j, r.arm);
      wrist0[s] = j[`${s}_wrist`];
      err = Math.max(err, r.err);
    }
  }
  // the head: the trunk's pitch taken out, then bowed
  const trunk = pelvis[0] + spine[0] + chest[0];
  j.neck = [-trunk * 0.5 + F.bow * 0.45, 0, 0];
  j.head = [-trunk * 0.5 + F.bow * 0.55, 0, 0];
  return { joints: j, root: { ...root }, err };
}

/** A staged prayer (clip.pray, compile.ts; absolute ms): its window, on the knees (the judge's floor support), the descent, the press. */
export interface ClipPray {
  kind: 'stand' | 'kneel'; t0: number; t1: number; air: [number, number][];
  floor: [number, number][]; dyn: [number, number][];
  press: [number, number]; bow?: boolean;
}
