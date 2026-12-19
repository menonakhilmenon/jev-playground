// Dance mode (docs/dance.md): one run of dancing beats compiled on a beat grid. Pure, browser-safe.
//
//   grid      one count = 60000 / bpm; count 0 is the run's first downbeat. Every key lands on a 1/STEPS subdivision of a
//             count (counts and half counts included); phases last whole counts.
//   base      the legs / pelvis follow one continuous footwork cycle (anatomy/footwork.ts) from the first downbeat to
//             the last count, across every phase change: the feet never stop.
//   upper     head, torso and arms hit their targets ON the counts: a hold, then a late, fast move that decelerates
//             into the pose on the count (HIT). Phase changes take one count (big moves) or half a count. No
//             anticipation, overshoot or settle keys. Downbeats carry a small chest pop and head bob.
//   lasso     an overhead circle's phase is locked to the counts (one loop per `circle.counts`).
//   entry     step out into the stance on the counts before the first downbeat (two counts when a foot has to move,
//             else one); the arms arrive on the downbeat.
//   ending    the footwork stops on the last count with both feet down (a final dip), the pelvis settles up a little;
//             returnToRest arms drop on the next count. No long hold.
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type OverheadCircle, type JointName } from '../types.js';
import { eulerToQuat, quatToEuler, type JointPose } from '../skeleton.js';
import { overheadCircleArm, circleRaiseVia } from '../cycles.js';
import { projectFeasible } from '../anatomy/feasible.js';
import { applyFootwork, footworkAt, grooveOf, grooveShifts, GROOVE_REACH_SOFT, HEEL_POP_GROOVE, legFrameOf, lerpFrame, reachable as reachHard, solveLegs, symmetricStance, cloneFrame, LEG_JOINTS, type FootworkSpec, type LegFrame } from '../anatomy/footwork.js';
import type { DancePhasePlan, DancePlan } from './plan.js';
import { leftArm, mirrorJoints } from '../poses.js';

/** Keys per count (12: counts, half, third and quarter counts all land on keys). */
export const STEPS = 24;
/** Upper-body hit: progress over the move window, decelerating into the pose (peak speed at ~74 % of the window). */
export const hit = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : 1 - (1 - u ** 3) ** 2);
/** Move window of a hit (counts): small moves half a count, big ones (an arm up to the lasso) one count. */
export const HIT_SMALL = 0.5, HIT_BIG = 1;
/** A rhythmic clap's entry passes this far toward its open pose at the midpoint (hands kept apart on the way in). */
const CLAP_ENTRY_OPEN = 0.35;
/** A hit whose peak hand speed would pass this (m/s) eases in and out instead (real fast arm moves peak ~3-4 m/s). */
export const HIT_MAX_SPEED = 3.5;
/**
 * Window (counts, quarter steps, >= HIT_SMALL) for a wrist swing of `travel` m: HIT_SMALL when the hit's peak speed
 * (1.95 x mean) stays under HIT_MAX_SPEED, else long enough for a smooth curve (1.7 x mean, path margin) to.
 */
export function swingWindow(travel: number, countMs: number): number {
  const s = countMs / 1000;
  if ((travel / (HIT_SMALL * s)) * 1.95 <= HIT_MAX_SPEED) return HIT_SMALL;
  return Math.max(HIT_SMALL, Math.ceil(((travel * 1.7) / HIT_MAX_SPEED / s) * 4) / 4);
}
/** Downbeat accents (deg at energy 1): chest pops back, the head nods a little after it. */
export const CHEST_POP = 2.5, HEAD_BOB = 2;
/** Share of the chest pop a circling (cycle-driven) arm takes back at its shoulder, and the fade (counts) in and out. */
export const CIRCLE_HOLD = 0.85, CIRCLE_HOLD_FADE = 0.25;
/** Share of the pelvis bounce (dip + hop) a circling hand holds its loop height against: it rides the rest. */
export const CIRCLE_BOUNCE_HOLD = 0.45;

/** Hands in contact in a held pose: wrists closer than CONTACT_HANDS (m), or both wrists within CONTACT_HEAD of the head joint. */
export const CONTACT_HANDS = 0.15, CONTACT_HEAD = 0.26;

/** `f` with its feet where `start` has them (position on the floor and turn-out), when no foot moves more than STEP_MIN. */
const STEP_MIN = 0.05;
function keepFeet(f: LegFrame, start: LegFrame): LegFrame {
  const d = (s: 'l' | 'r') => Math.hypot(f[s].pos.x - start[s].pos.x, f[s].pos.z - start[s].pos.z);
  if (d('l') > STEP_MIN || d('r') > STEP_MIN) return f;
  const g = cloneFrame(f);
  for (const s of ['l', 'r'] as const) { g[s].pos.x = start[s].pos.x; g[s].pos.z = start[s].pos.z; g[s].yaw = start[s].yaw; }
  return g;
}

const UPPER: JointName[] = JOINTS.filter((j) => !(LEG_JOINTS as readonly string[]).includes(j));
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

export interface DanceDeps {
  /** Per-joint slerp, joint-clamped (compile.ts blendJoints). */
  blend(a: JointPose, b: JointPose, t: number): JointPose;
  /** Loop phase an overhead-circle arm arrives at from `from` (compile.ts circleEntryPhase). */
  entryPhase(from: JointPose, target: JointPose, circle: OverheadCircle): number;
  /** The circling arm starts below the shoulder (compile.ts circleRaiseNeeded). */
  raiseNeeded(from: JointPose, circle: OverheadCircle): boolean;
  /** Deepest arm intrusion into the torso / head (m, compile.ts armIntrusion). */
  intrusion(j: JointPose, side: 'l' | 'r'): number;
}
/** Path key of an arm raised in front (forward and up about 35 deg, a little out, elbow soft): the way up to / down from overhead. */
const FRONT_RAISE_L = (() => {
  const d = (x: number, y: number, z: number): [number, number, number] => { const n = Math.hypot(x, y, z); return [x / n, y / n, z / n]; };
  return leftArm(d(0.3, 0.55, 0.78), d(0.28, 0.7, 0.66));
})();
const FRONT_RAISE_R = mirrorJoints(FRONT_RAISE_L);
/** Shoulder offsets (deg forward, deg out) tried for a clearance path key, forward first. */
const CLEAR_STEPS: [number, number][] = [[15, 0], [30, 0], [15, 15], [30, 15], [45, 0], [0, 15], [45, 15], [0, 30], [30, 30], [0, 45], [0, 60]];

export interface DancePhaseInput {
  plan: DancePhasePlan;
  /** The phase's pose A (full body, composed) and B (the cycle's other phase), when the parts differ. */
  A: JointPose;
  B?: JointPose;
}

export interface DanceRunInput {
  plan: DancePlan;
  phases: DancePhaseInput[];
  /** Pose the run starts from (the previous beat's or the rest pose). */
  from: JointPose;
  /** Upper-body rest pose (returnToRest at the end). */
  rest: JointPose;
  returnToRest: boolean;
  /** A settle beat absorbed into the ending (plan.closers): the ending's keys carry its index. */
  closer?: number;
}

export interface DanceKey { tc: number; beatIndex: number; joints: JointPose; offset: { x: number; z: number }; onCount: boolean }
export interface DanceRunResult {
  keys: DanceKey[];
  /** Counts before the first downbeat (entry) and after the last phase (ending). tc of a key is counts from count 0. */
  entryCounts: number;
  bodyCounts: number;
  endCounts: number;
  /** Count of each phase's downbeat. */
  phaseStarts: number[];
  /**
   * Spans (counts) where an arm follows an overhead circle's path: from its arrival on the loop to the start of the
   * move that takes it off (secondary motion damps a cycle-driven limb; docs/jitter.md).
   */
  circles: { side: 'l' | 'r'; c0: number; c1: number }[];
  /**
   * Spans (counts) where a held pose has the hands up and in contact (with each other overhead, or on the head: the
   * YMCA's M and A): both arms are under active control there, like a circling arm, so the bounce and weight shift do not
   * rock the hands apart or off the head (compile.ts adds them to the secondary layer's cycle-driven limbs).
   */
  contacts: { side: 'l' | 'r'; c0: number; c1: number }[];
}

interface Target {
  tc: number;
  /** Move window ending at tc (counts). */
  win: number;
  joints: JointPose;
  circle?: OverheadCircle & { counts: number; phase0: number; c0: number };
  /** Path key half way through the move (lasso raise / lower). */
  via?: Partial<JointPose>;
  /** Big moves (one count) ease in and out symmetrically (keeps the hand under real peak speeds). */
  smooth?: boolean;
  /** A clap's inner hit (a rhythmic clap phase, plan.open): dropped when the next phase's move has already begun. */
  clap?: boolean;
}

const maxWristTravel = (a: JointPose, b: JointPose, fkW: (j: JointPose) => Record<string, number[]>) => {
  const wa = fkW(a), wb = fkW(b);
  return Math.max(...['l_wrist', 'r_wrist', 'l_elbow', 'r_elbow'].map((j) => Math.hypot(wa[j][0] - wb[j][0], wa[j][1] - wb[j][1], wa[j][2] - wb[j][2])));
};

/** Compile a run of dancing beats to keys on the grid (see the header). */
export function danceRun(input: DanceRunInput, deps: DanceDeps, fkW: (j: JointPose) => Record<string, number[]>): DanceRunResult {
  const { plan, phases } = input;
  const fw: FootworkSpec = plan.footwork;
  const scale = plan.scale;
  // the measured shift keeps the pelvis travelling through the top of each rise: a soft reach limit there (footwork.ts)
  const grooved = grooveShifts(fw);
  const reachable = (f: LegFrame) => reachHard(f, grooved ? GROOVE_REACH_SOFT : 0);
  const phaseStarts: number[] = [];
  let c = 0;
  for (const p of phases) { phaseStarts.push(c); c += p.plan.counts; }
  const N = c;

  // ---------- legs ----------
  const A0 = phases[0].A;
  const patternLegs = plan.legs === 'pattern';
  // 'poses' legs whose feet are within a step's threshold of where the dancer stands keep the feet there: sliding
  // them up to 5 cm into the card's stance (and back at the end) read as skating; the pelvis still follows the poses
  const startStance = legFrameOf(input.from);
  const stance = patternLegs ? symmetricStance(A0) : keepFeet(legFrameOf(A0), startStance);
  // 'poses' legs: the feet stay planted where the first phase put them; each pose contributes its pelvis (height,
  // tilt, offset over the feet) and its feet's turn-out / heel raise (a twist swivels, a wiggle sways the hips)
  const planted = (f: LegFrame): LegFrame => {
    const g = cloneFrame(f);
    const mid = f.l.pos.clone().add(f.r.pos).multiplyScalar(0.5), mid0 = stance.l.pos.clone().add(stance.r.pos).multiplyScalar(0.5);
    for (const s of ['l', 'r'] as const) g[s].pos.set(stance[s].pos.x, f[s].pos.y, stance[s].pos.z);
    g.hips.set(mid0.x + f.hips.x - mid.x, f.hips.y, mid0.z + f.hips.z - mid.z);
    return reachable(g);
  };
  const framesA = phases.map((ph) => (patternLegs ? stance : planted(legFrameOf(ph.A))));
  const framesB = phases.map((ph) => (patternLegs || !ph.B ? undefined : planted(legFrameOf(ph.B))));
  /** Legs base (no footwork) at tc: the pattern stance, or the phase poses' legs (A/B alternating like the arms). */
  const legsBase = (tc: number): LegFrame => {
    if (patternLegs) return stance;
    const k = phaseAt(tc);
    const ab = abWeight(phases[k].plan, phaseStarts[k], tc);
    let f = framesB[k] && ab > 0 ? lerpFrame(framesA[k], framesB[k]!, ab) : framesA[k];
    // phase change: the legs blend over the hit window into the next phase's legs
    if (k + 1 < phases.length) {
      const w = hit((tc - (phaseStarts[k + 1] - HIT_SMALL)) / HIT_SMALL);
      if (w > 0) f = lerpFrame(f, framesA[k + 1], w);
    }
    return f;
  };
  const phaseAt = (tc: number) => { let k = 0; for (let i = 0; i < phases.length; i++) if (tc >= phaseStarts[i] - 1e-9) k = i; return k; };
  /** A/B weight of a phase at tc: B lands half way through each cycle, each switch a hit. */
  function abWeight(p: DancePhasePlan, c0: number, tc: number): number {
    const half = p.cycleCounts / 2;
    const win = Math.min(HIT_SMALL, half);
    const m = Math.floor((tc - c0) / half + 1e-9); // hits passed
    const into = hit((tc - (c0 + (m + 1) * half - win)) / win);
    const cur = ((m % 2) + 2) % 2 === 1 ? 1 : 0;
    const next = 1 - cur;
    return Math.min(1, Math.max(0, cur + (next - cur) * into));
  }

  // entry: step out when a foot has to move more than 5 cm (two counts), else one count. Stepping, the first
  // downbeat's weight foot stays where it is and the other foot steps out into the stance (the dance is centred on the
  // new stance: the body travels half the step), landing on the count before the downbeat.
  const startF = startStance;
  const st0 = footworkAt(fw, 0, scale, N);
  const f0raw = applyFootwork(legsBase(0), st0);
  const firstW = st0.weight;
  const stay: 'l' | 'r' = firstW === 'r' ? 'r' : 'l';
  const swing: 'l' | 'r' = stay === 'l' ? 'r' : 'l';
  const moveOf = (s: 'l' | 'r') => Math.hypot(f0raw[s].pos.x - startF[s].pos.x, f0raw[s].pos.z - startF[s].pos.z);
  const stepping = moveOf('l') > 0.05 || moveOf('r') > 0.05;
  // the entry also lasts two counts when the arms' first swing needs more than one count at a real hand speed (rest to
  // a Y overhead: about 1.1 m of hand path); otherwise that swing was squeezed into one count, or cut short
  const entrySwing = phases[0].plan.circle ? 0 : swingTravel(input.from, phases[0].A);
  const E = stepping || swingWindow(entrySwing, plan.countMs) > HIT_BIG ? 2 : 1;
  const O = stepping ? new Vector3(startF[stay].pos.x - f0raw[stay].pos.x, 0, startF[stay].pos.z - f0raw[stay].pos.z) : new Vector3();
  const shifted = (f: LegFrame): LegFrame => {
    if (!O.x && !O.z) return f;
    const g = cloneFrame(f);
    for (const v of [g.hips, g.l.pos, g.r.pos]) v.add(O);
    return g;
  };
  const f0 = shifted(f0raw);
  const endCounts = input.returnToRest ? 2 : 1;
  const restF = legFrameOf(input.rest);
  const lerpFoot = (a: LegFrame['l'], b: LegFrame['l'], v: number) => ({ pos: a.pos.clone().lerp(b.pos, v), yaw: a.yaw + (b.yaw - a.yaw) * v, pitch: a.pitch + (b.pitch - a.pitch) * v, knee: a.knee.clone().lerp(b.knee, v).normalize() });

  const entryAt = (tc: number): LegFrame => {
    const f = cloneFrame(startF);
    if (!stepping) {
      const v = ss(tc + 1);
      return reachable(lerpFrame(startF, f0, v));
    }
    // [-2, -1.5] weight onto the staying foot; [-1.6, -1] the other foot steps out, landing on count -1;
    // [-1, 0] the pelvis travels to the stance centre and sinks into it, landing the first dip on the downbeat
    const over = startF[stay].pos.x;
    const toOver = ss((tc + 2) / 0.5);
    const toCentre = ss(tc + 1);
    f.hips.x = (startF.hips.x + (over - startF.hips.x) * toOver) * (1 - toCentre) + f0.hips.x * toCentre;
    f.hips.z = startF.hips.z + (f0.hips.z - startF.hips.z) * toCentre;
    f.hips.y = startF.hips.y - 0.015 * Math.sin(Math.PI * Math.min(1, Math.max(0, tc + 2))) ** 2 + (f0.hips.y - startF.hips.y) * toCentre;
    f.pelvis.copy(startF.pelvis.clone().slerp(f0.pelvis, toCentre));
    const w = (tc + 1.5) / 0.5;
    const sw = lerpFoot(startF[swing], f0[swing], ss(w));
    if (w > 0 && w < 1) sw.pos.y += 0.06 * Math.sin(Math.PI * w);
    f[swing] = sw;
    f[stay] = lerpFoot(startF[stay], f0[stay], toCentre);
    return reachable(f);
  };

  // closing (returnToRest): the entry reversed over the two ending counts. [N, N+0.5] weight onto the entry's
  // staying foot, [N+0.4, N+1] the other foot steps back in under the hips, [N+1, N+2] the body rises to standing
  // (back where it started when the entry stepped out)
  const fN = reachable(shifted(applyFootwork(legsBase(N - 1e-6), footworkAt(fw, N, scale, N))));
  const closeTo = (() => {
    const g = cloneFrame(restF);
    const d = new Vector3(fN[stay].pos.x - restF[stay].pos.x, 0, fN[stay].pos.z - restF[stay].pos.z);
    for (const v of [g.hips, g.l.pos, g.r.pos]) v.add(d);
    return g;
  })();
  const closeStep = Math.hypot(fN[swing].pos.x - closeTo[swing].pos.x, fN[swing].pos.z - closeTo[swing].pos.z) > 0.05;
  const exitAt = (tc: number): LegFrame => {
    const u = tc - N;
    if (!closeStep) return reachable(lerpFrame(fN, closeTo, ss(u / 2)));
    const f = cloneFrame(fN);
    const over = fN[stay].pos.x;
    const toOver = ss(u / 0.5);
    const toUp = ss(u - 1);
    f.hips.x = (fN.hips.x + (over - fN.hips.x) * toOver) * (1 - toUp) + closeTo.hips.x * toUp;
    f.hips.z = fN.hips.z + (closeTo.hips.z - fN.hips.z) * toUp;
    f.hips.y = fN.hips.y + (closeTo.hips.y - fN.hips.y) * toUp;
    f.pelvis.copy(fN.pelvis.clone().slerp(closeTo.pelvis, toUp));
    const w = (u - 0.4) / 0.6;
    const sw = lerpFoot(fN[swing], closeTo[swing], ss(w));
    if (w > 0 && w < 1) sw.pos.y += 0.05 * Math.sin(Math.PI * w);
    f[swing] = sw;
    f[stay] = lerpFoot(fN[stay], closeTo[stay], toUp);
    return reachable(f);
  };

  /**
   * Heel pops (fw.heelPop) only as far as the pelvis is over the weight foot: a key pose that sets the hips over one
   * foot (the YMCA's C, onto the left) cancels part of the shift toward the other, and a heel raised under a pelvis
   * still on its side would leave the weight on the ball of a lifting foot. On the measured shift the scale is one value
   * per free window, from where the pelvis arrives (the shift when this event's transfer completes; less on the last
   * count, where it heads back to centre) over the legs base at that time and when the heel lands, not from where it is:
   * the pop is already timed off the transfer, and the instantaneous ratio saturating mid-transfer put a kink in the heel
   * (a free hip / knee pop 0.43 count after every event). Without the landing base, a heel up while the C blended in
   * failed the balance check.
   */
  const footworkOn = (base: LegFrame, tc: number) => {
    const st = footworkAt(fw, tc, scale, N);
    const need = (fw.shift ?? 0) * scale;
    if (!fw.heelPop || need <= 0) return st;
    const offset = (b: LegFrame) => b.hips.x - (b.l.pos.x + b.r.pos.x) / 2;
    let lats = [offset(base) + st.shift];
    if (grooved) {
      // one scale per free window (the heel is down at its ends, so changing it there is seamless): the pelvis where
      // the transfer arrives, over the legs base both then and when the heel lands (a key pose blending in late in the
      // count, like the C's hips onto the left foot, counts)
      const g = grooveOf(fw)!, U = fw.unit;
      const dur = Math.min(1, g.shiftDur / U), c = Math.max(-0.5, Math.min(0.5, g.shiftCenter / U));
      const j = Math.floor(tc / U + 1e-9);
      const arrive = Math.min(N, (j + c + dur / 2) * U), land = Math.min(N, (j + 1 + c - HEEL_POP_GROOVE.before) * U);
      const shift = footworkAt(fw, arrive, scale, N).shift;
      lats = [arrive, land].map((t) => offset(legsBase(Math.min(t, N - 1e-6))) + shift);
    }
    for (const free of ['l', 'r'] as const) {
      if (!st[free].heel) continue;
      const toward = Math.min(...lats.map((lat) => (free === 'l' ? -lat : lat))); // pelvis toward the weight (other) foot
      st[free] = { ...st[free], heel: st[free].heel * Math.min(1, Math.max(0, toward / need)) };
    }
    return st;
  };
  const legsAt = (tc: number): LegFrame => {
    if (tc < 0) return entryAt(tc);
    if (tc > N && input.returnToRest) return exitAt(tc);
    const base = legsBase(Math.min(tc, N - 1e-6));
    let f = reachable(shifted(applyFootwork(base, footworkOn(base, tc))));
    if (tc > N) {
      // ending: the pelvis settles up a little (part of the way to standing)
      const up = ss((tc - N - 0.2) / 0.8) * Math.max(0, restF.hips.y - base.hips.y) * (input.returnToRest ? 0.45 : 0.3);
      f = cloneFrame(f);
      f.hips.y += up;
    }
    return f;
  };

  // ---------- upper body ----------
  /** Longest wrist / elbow path (m) along the anatomical blend a -> b (an arc can be far longer than the chord). */
  function pathTravel(a: JointPose, b: JointPose): number {
    const names = ['l_wrist', 'r_wrist', 'l_elbow', 'r_elbow'];
    const len = names.map(() => 0);
    let prevW = fkW(a);
    for (let k = 1; k <= 8; k++) {
      const w = fkW(deps.blend(a, b, k / 8));
      names.forEach((j, n) => { len[n] += Math.hypot(w[j][0] - prevW[j][0], w[j][1] - prevW[j][1], w[j][2] - prevW[j][2]); });
      prevW = w;
    }
    return Math.max(...len);
  }
  /**
   * A path a -> b that swings an arm between hanging (wrist 30 cm or more below its shoulder; a robot's forearm
   * dropping to the side is not) and overhead (wrist 10 cm above the head joint) out through the side, past a T (the
   * wrist level with its shoulder, more than 42 cm out, not in front): that arm's FRONT_RAISE path key, else undefined.
   */
  function frontRaise(pa: JointPose, pb: JointPose, skip: (string | undefined)[] = []): Partial<JointPose> | undefined {
    let out: Partial<JointPose> | undefined;
    const wa = fkW(pa), wb = fkW(pb);
    for (const side of ['l', 'r'] as const) {
      if (skip.includes(side === 'l' ? 'left_arm' : 'right_arm')) continue;
      const lowA = wa[`${side}_wrist`][1] < wa[`${side}_shoulder`][1] - 0.3, lowB = wb[`${side}_wrist`][1] < wb[`${side}_shoulder`][1] - 0.3;
      const highA = wa[`${side}_wrist`][1] > wa.head[1] + 0.1, highB = wb[`${side}_wrist`][1] > wb.head[1] + 0.1;
      if (!((lowA && highB) || (highA && lowB))) continue;
      const tee = [0.35, 0.5, 0.65].some((u) => {
        const w = fkW(deps.blend(pa, pb, u));
        const wr = w[`${side}_wrist`], sh = w[`${side}_shoulder`];
        return Math.abs(wr[0] - w.chest[0]) > 0.42 && Math.abs(wr[1] - sh[1]) < 0.18 && wr[2] - w.chest[2] < 0.25;
      });
      if (tee) out = { ...(out ?? {}), ...(side === 'l' ? FRONT_RAISE_L : FRONT_RAISE_R) };
    }
    return out;
  }
  /** Longest wrist / elbow path a -> b, through the front-raise path key when the move takes one. */
  function swingTravel(a: JointPose, b: JointPose, skip: (string | undefined)[] = []): number {
    const fv = frontRaise(a, b, skip);
    if (!fv) return Math.max(maxWristTravel(a, b, fkW), pathTravel(a, b));
    const v = projectFeasible({ ...deps.blend(a, b, 0.5), ...fv } as JointPose);
    return pathTravel(a, v) + pathTravel(v, b);
  }
  const targets: Target[] = [{ tc: -E, win: 0, joints: input.from }];
  let prev = input.from;
  phases.forEach((ph, k) => {
    const p = ph.plan;
    const c0 = phaseStarts[k];
    const circle = p.circle ? { ...p.circle, counts: p.circle.counts, phase0: deps.entryPhase(prev, ph.A, p.circle), c0 } : undefined;
    const withCircle = (j: JointPose) => (circle ? ({ ...j, ...overheadCircleArm(circle.arm, circle.phase0, circle) } as JointPose) : j);
    const A = withCircle(ph.A);
    const travel0 = swingTravel(prev, A, [circle?.arm]);
    const big = travel0 > 0.45 || (!!circle && deps.raiseNeeded(prev, circle));
    // a short swing that would still be too fast as a half-count hit gets the time it needs, smoothly
    // (a long one may take up to the whole entry, or half the previous phase, up to 2 counts)
    const need = swingWindow(travel0, plan.countMs);
    const cap = k === 0 ? E : Math.min(2, Math.max(HIT_BIG, phases[k - 1].plan.counts / 2));
    const win0 = big ? Math.max(HIT_BIG, need) : Math.min(HIT_BIG, need);
    const win = Math.min(cap, win0);
    // a rhythmic clap is entered a little open: halfway down from the letter, the arms are 35 % of the way toward the
    // clap's open pose, so the hands coming down from overhead (the A) do not pass each other. Without it the wrists
    // swapped sides for ~190 ms (forearms crossed); through the full open pose the entry peaked at 4.3 m/s (vs 2.6)
    const clapVia = p.open && ph.B ? (Object.fromEntries(Object.keys(p.open).map((j) => [j, deps.blend(deps.blend(prev, ph.A, 0.5), ph.B!, CLAP_ENTRY_OPEN)[j as JointName]])) as Partial<JointPose>) : undefined;
    const via = circle && deps.raiseNeeded(prev, circle) ? circleRaiseVia(circle.arm) : clapVia;
    targets.push({ tc: c0, win, joints: ph.A, ...(circle ? { circle } : {}), ...(via ? { via } : {}), ...(win0 > HIT_SMALL ? { smooth: true } : {}) });
    // a rhythmic clap (p.open): the hands meet on every cycleCounts (a hit, decelerating into the contact) and open
    // on the 'and' between (eased); hits the next phase's move has already started on are dropped below
    if (p.open && ph.B) {
      const half = p.cycleCounts / 2;
      for (let m = 1; c0 + m * half < c0 + p.counts - 1e-9; m++) {
        const open = m % 2 === 1;
        targets.push({ tc: c0 + m * half, win: Math.min(HIT_SMALL, half), joints: open ? ph.B : ph.A, clap: true, ...(open ? { smooth: true } : {}) });
      }
      prev = A;
      return;
    }
    // A / B hits inside the phase (upper parts that differ)
    if (ph.B && UPPER.some((j) => ph.A[j].some((v, i) => Math.abs(v - ph.B![j][i]) > 1))) {
      const half = p.cycleCounts / 2;
      for (let m = 1; c0 + m * half < c0 + p.counts - 1e-9; m++) {
        // a swing with no hold between hits (the floss) or a long, fast one eases in and out instead of hitting
        const travel = Math.max(maxWristTravel(ph.A, ph.B, fkW), pathTravel(ph.A, ph.B));
        const fast = (travel / ((Math.min(HIT_SMALL, half) * plan.countMs) / 1000)) * 1.95 > HIT_MAX_SPEED;
        // a fast swing gets the time it needs (up to the whole gap between hits) at a smooth peak speed
        const w = fast ? Math.min(half, swingWindow(travel, plan.countMs)) : Math.min(HIT_SMALL, half);
        targets.push({ tc: c0 + m * half, win: w, joints: m % 2 ? ph.B : ph.A, ...(circle ? { circle } : {}), ...(w >= half - 1e-9 || fast ? { smooth: true } : {}) });
      }
    }
    prev = A;
  });
  // a clap hit after the start of the next phase's move (a long swing up to the Y) would cut into it: dropped
  for (let i = targets.length - 2; i >= 0; i--) {
    if (!targets[i].clap) continue;
    const nx = targets.slice(i + 1).find((t) => !t.clap);
    if (nx && targets[i].tc > nx.tc - nx.win + 1e-9) targets.splice(i, 1);
  }
  // ending: returnToRest arms drop on the count after the last
  const lastT = targets[targets.length - 1];
  if (input.returnToRest) {
    const restU = { ...lastT.joints, ...Object.fromEntries(UPPER.map((j) => [j, input.rest[j]])) } as JointPose;
    const fromLast = lastT.circle ? ({ ...lastT.joints, ...overheadCircleArm(lastT.circle.arm, circlePhase(lastT.circle, N), lastT.circle) } as JointPose) : lastT.joints;
    const big = maxWristTravel(fromLast, restU, fkW) > 0.45;
    const via = lastT.circle && deps.raiseNeeded(restU, lastT.circle) ? circleRaiseVia(lastT.circle.arm) : undefined;
    // a long way down (arms from overhead, in front) gets the time it needs at a real hand speed, within the closing
    const need = big && !via ? Math.min(endCounts, Math.max(HIT_BIG, swingWindow(swingTravel(fromLast, restU, [lastT.circle?.arm]), plan.countMs))) : HIT_BIG;
    // a lasso arm comes down in front of the face (the raise path reversed) over a count and a half
    targets.push({ tc: via ? N + 1.5 : N + (big ? need : 1), win: via ? 1.5 : big ? need : HIT_SMALL, joints: restU, ...(via ? { via } : {}), ...(big || via ? { smooth: true } : {}) });
  } else if (lastT.circle) {
    // the lasso stops with the hand over the head on the last count
    const stop = { ...lastT.joints, ...overheadCircleArm(lastT.circle.arm, circlePhase(lastT.circle, N), lastT.circle) } as JointPose;
    targets.push({ tc: N + 0.5, win: HIT_SMALL, joints: stop });
  }

  function circlePhase(c: NonNullable<Target['circle']>, tc: number) {
    return (((c.phase0 + (tc - c.c0) / c.counts) % 1) + 1) % 1;
  }
  // targets are projected into the joint limits first: interpolating toward an out-of-range target would stop dead
  // at the limit part way through the hit (a pop at full speed)
  const projected = new Map<Target, JointPose>();
  const feasibleOf = (t: Target): JointPose => {
    let j = projected.get(t);
    if (!j) projected.set(t, (j = projectFeasible(t.joints)));
    return j;
  };
  const poseOf = (t: Target, tc: number): JointPose => (t.circle ? ({ ...t.joints, ...overheadCircleArm(t.circle.arm, circlePhase(t.circle, tc), t.circle) } as JointPose) : feasibleOf(t));

  /**
   * A hit whose straight (anatomical) path sweeps a hand or elbow through the torso or head (a floss arm threading
   * across the hips): a path key half way with that shoulder carried forward / out until it clears (compile.ts
   * clearArmPaths, forward first). Computed once per target from the window's end poses.
   */
  const clearCache = new Map<number, Partial<JointPose> | null>();
  function clearVia(i: number): Partial<JointPose> | undefined {
    if (clearCache.has(i)) return clearCache.get(i) ?? undefined;
    const a = targets[i - 1], b = targets[i];
    const pa = poseOf(a, b.tc - b.win), pb = poseOf(b, b.tc);
    let out: Partial<JointPose> | null = null;
    for (const side of ['l', 'r'] as const) {
      const ends = Math.max(deps.intrusion(pa, side), deps.intrusion(pb, side));
      const lim = Math.max(0.02, ends + 0.01);
      const worst = Math.max(...[0.25, 0.5, 0.75].map((u) => deps.intrusion(deps.blend(pa, pb, u), side)));
      if (worst <= lim) continue;
      const mid = deps.blend(pa, pb, 0.5);
      const sh = `${side}_shoulder` as const;
      for (const [fwd, ab] of CLEAR_STEPS) {
        const cand = { ...mid, [sh]: [mid[sh][0] - fwd, mid[sh][1], mid[sh][2] + (side === 'l' ? ab : -ab)] } as JointPose;
        if (deps.intrusion(cand, side) > Math.max(0.02, ends)) continue;
        out = { ...(out ?? {}), [sh]: cand[sh] };
        break;
      }
    }
    clearCache.set(i, out);
    return out ?? undefined;
  }

  /**
   * A hit whose anatomical path swings an arm between hanging (wrist 30 cm or more below the shoulder) and overhead
   * (wrist 10 cm above the head joint) out through the side, past a T (the arm
   * level with its shoulder, out to the side, not in front): a path key half way with that arm raised in front
   * instead (FRONT_RAISE). A T on the way up into a Y read as a wrong pose flashing before the first letter.
   */
  const frontCache = new Map<number, Partial<JointPose> | null>();
  function frontVia(i: number): Partial<JointPose> | undefined {
    if (frontCache.has(i)) return frontCache.get(i) ?? undefined;
    const a = targets[i - 1], b = targets[i];
    const skip = [a.circle?.arm, b.circle?.arm];
    const out = frontRaise(poseOf(a, b.tc - b.win), poseOf(b, b.tc), skip) ?? null;
    frontCache.set(i, out);
    return out ?? undefined;
  }

  const upperAt = (tc: number): JointPose => {
    let i = 0;
    for (let k = 0; k < targets.length; k++) if (targets[k].tc <= tc + 1e-9) i = k;
    const a = targets[i], b = targets[i + 1];
    const pa = poseOf(a, tc);
    if (!b) return pa;
    const u = (tc - (b.tc - b.win)) / b.win;
    if (u <= 0) return pa;
    const h = b.smooth ? ss(u) : hit(u);
    const pb = poseOf(b, tc);
    const via = b.via ?? frontVia(i + 1) ?? clearVia(i + 1);
    if (via) {
      const v = projectFeasible({ ...deps.blend(pa, pb, 0.5), ...via } as JointPose);
      return h < 0.5 ? deps.blend(pa, v, h * 2) : deps.blend(v, pb, h * 2 - 1);
    }
    return deps.blend(pa, pb, h);
  };

  // downbeat accents (counts 0 .. N): chest pops back on the count, the head bobs just after
  const accentAt = (tc: number) => {
    if (tc < -0.3 || tc > N + 0.3) return { chest: 0, head: 0 };
    const near = Math.round(tc);
    let chest = 0, head = 0;
    for (const cc of [near - 1, near, near + 1]) {
      if (cc < 0 || cc > N) continue;
      const s = tc - cc;
      chest += Math.exp(-(((s - 0.05) / 0.12) ** 2));
      head += Math.exp(-(((s - 0.15) / 0.14) ** 2));
    }
    return { chest: chest * CHEST_POP * scale, head: head * HEAD_BOB * scale };
  };

  // cycle-driven spans: consecutive targets on the same circle, from the first arrival to the next move's start
  const circles: DanceRunResult['circles'] = [];
  const circleOf: NonNullable<Target['circle']>[] = [];
  for (let i = 0; i < targets.length; i++) {
    const c = targets[i].circle;
    if (!c || (i > 0 && targets[i - 1].circle?.arm === c.arm)) continue;
    let j = i;
    while (j + 1 < targets.length && targets[j + 1].circle?.arm === c.arm) j++;
    const nx = targets[j + 1];
    circles.push({ side: c.arm === 'left_arm' ? 'l' : 'r', c0: targets[i].tc, c1: nx ? nx.tc - nx.win : N + endCounts });
    circleOf.push(c);
  }
  // the deepest pelvis drop over each circle span (m; 0 = no footwork bounce): the loop's staged height
  const bounceTop = circles.map((c) => {
    if (!fw.dip && !fw.hop) return 0;
    let m = -Infinity;
    for (let tc = Math.max(0, c.c0 - CIRCLE_HOLD_FADE); tc <= Math.min(N, c.c1 + CIRCLE_HOLD_FADE); tc += 1 / STEPS) m = Math.max(m, footworkAt(fw, tc, scale, N).drop);
    return Number.isFinite(m) ? m : 0;
  });
  /** Weight (0..1) of a cycle-driven span on side `side` at tc (faded over CIRCLE_HOLD_FADE counts). */
  const circleWeight = (side: 'l' | 'r', tc: number) => {
    let w = 0;
    for (const c of circles) if (c.side === side) w = Math.max(w, Math.min(ss((tc - c.c0 + CIRCLE_HOLD_FADE) / CIRCLE_HOLD_FADE), ss((c.c1 + CIRCLE_HOLD_FADE - tc) / CIRCLE_HOLD_FADE)));
    return w;
  };

  // held poses with the hands up and in contact (each other within 15 cm, or both wrists within 26 cm of the head joint)
  const contacts: DanceRunResult['contacts'] = [];
  for (let i = 1; i < targets.length; i++) {
    const t = targets[i];
    if (t.circle) continue;
    const w = fkW(feasibleOf(t));
    const d = (a: string, b: string) => Math.hypot(w[a][0] - w[b][0], w[a][1] - w[b][1], w[a][2] - w[b][2]);
    // held up (both wrists above the shoulders: on the head or overhead; hands together low in front, Gangnam's reins,
    // ride the gallop as before)
    const up = w.l_wrist[1] > w.l_shoulder[1] && w.r_wrist[1] > w.r_shoulder[1];
    const touch = up && (d('l_wrist', 'r_wrist') < CONTACT_HANDS || Math.max(d('l_wrist', 'head'), d('r_wrist', 'head')) < CONTACT_HEAD);
    if (!touch) continue;
    const nx = targets[i + 1];
    const c1 = nx ? nx.tc - nx.win : N + endCounts;
    if (c1 - t.tc < 0.25) continue;
    for (const side of ['l', 'r'] as const) contacts.push({ side, c0: t.tc, c1 });
  }

  // ---------- keys ----------
  const keys: DanceKey[] = [];
  const total = Math.round((E + N + endCounts) * STEPS);
  for (let i = 0; i <= total; i++) {
    const tc = -E + i / STEPS;
    const legs = solveLegs(legsAt(tc));
    const up = upperAt(tc);
    const ac = accentAt(tc);
    const joints = { ...up, ...legs.joints } as JointPose;
    // arm pump: hands that are not overhead bob with the dip / hop (shoulder flexion about the chest's lateral axis,
    // the outermost Euler axis), by `pump` m at a full accent dip
    if (fw.pump && tc >= 0 && tc <= N) {
      const st = footworkAt(fw, tc, scale, N);
      const norm = st.drop / Math.max(1e-6, (fw.dip ?? 0.02) * scale);
      if (Math.abs(norm) > 1e-4) {
        const w = fkW(joints);
        for (const s of ['l', 'r'] as const) {
          if (w[`${s}_wrist`][1] > w[`${s}_shoulder`][1] - 0.05) continue; // a raised (lasso) arm keeps its loop
          const reachH = Math.max(0.15, Math.hypot(w[`${s}_wrist`][0] - w[`${s}_shoulder`][0], w[`${s}_wrist`][2] - w[`${s}_shoulder`][2]));
          const deg = (Math.atan((fw.pump * scale) / reachH) * 180) / Math.PI * norm;
          const sh = `${s}_shoulder` as const;
          joints[sh] = [joints[sh][0] + deg, joints[sh][1], joints[sh][2]];
        }
      }
    }
    // a circling arm holds CIRCLE_BOUNCE_HOLD of its loop's height against the pelvis bounce (the target moves the other
    // way in the chest frame, by IK): the hand rides the gallop a little instead of bobbing the whole loop 8 cm. The loop
    // only ever moves down from where it is staged (it has no headroom: raising a point of it pushes the shoulder into
    // its range limit), so it is at its staged height at the run's deepest dip and lower above it.
    circles.forEach((c, n) => {
      const w = circleWeight(c.side, tc);
      if (w <= 0 || !bounceTop[n] || tc < 0 || tc > N) return;
      const rise = CIRCLE_BOUNCE_HOLD * (footworkAt(fw, tc, scale, N).drop - bounceTop[n]);
      if (Math.abs(rise) < 1e-5) return;
      const cc = circleOf[n], ph = circlePhase(cc, tc);
      const a0 = overheadCircleArm(cc.arm, ph, cc), a1 = overheadCircleArm(cc.arm, ph, cc, rise);
      for (const j of [`${c.side}_shoulder`, `${c.side}_elbow`, `${c.side}_wrist`] as const) {
        const d = eulerToQuat(a1[j]!).multiply(eulerToQuat(a0[j]!).invert());
        joints[j] = quatToEuler(new Quaternion().slerp(d, w).multiply(eulerToQuat(joints[j])));
      }
    });
    if (ac.chest || ac.head) {
      const chest0 = joints.chest;
      joints.chest = [joints.chest[0] - ac.chest, joints.chest[1], joints.chest[2]];
      joints.neck = [joints.neck[0] + ac.head, joints.neck[1], joints.neck[2]];
      // a circling arm holds its loop through the chest pop (a cycle-driven limb is under active control; docs/jitter.md):
      // its shoulder takes back CIRCLE_HOLD of the pop, so the hand does not dip on every count
      for (const c of circles) {
        const w = circleWeight(c.side, tc) * CIRCLE_HOLD;
        if (w <= 0) continue;
        const sh = `${c.side}_shoulder` as const;
        const back = eulerToQuat(joints.chest).invert().multiply(eulerToQuat(chest0));
        joints[sh] = quatToEuler(new Quaternion().slerp(back, w).multiply(eulerToQuat(joints[sh])));
      }
    }
    const k = Math.min(phases.length - 1, phaseAt(Math.max(0, tc)));
    const ph = phases[k].plan;
    // beat label: the phase's beats split its counts evenly (the transition into a phase belongs to it)
    const rel = Math.max(0, tc - phaseStarts[k]);
    const bi = ph.label ?? ph.beats[Math.min(ph.beats.length - 1, Math.floor((rel / ph.counts) * ph.beats.length))];
    const nextStart = k + 1 < phases.length ? phaseStarts[k + 1] : Infinity;
    const nextWin = k + 1 < phases.length ? (targets.find((t) => Math.abs(t.tc - nextStart) < 1e-6)?.win ?? HIT_SMALL) : 0;
    const beatIndex = input.closer !== undefined && tc > N + 1e-9 ? input.closer : tc > nextStart - nextWin ? (phases[k + 1].plan.label ?? phases[k + 1].plan.beatIndex) : bi;
    keys.push({ tc, beatIndex, joints: projectFeasible(joints), offset: legs.offset, onCount: Math.abs(tc - Math.round(tc)) < 1e-6 });
  }
  return { keys, entryCounts: E, bodyCounts: N, endCounts, phaseStarts, circles, contacts };
}
