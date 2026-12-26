// Whole-body floor postures of the extra vocabulary (poses.ts EXTRA_POSES, docs/gen-bench.md "Vocabulary").
//
// The library is per part: a legs pose cannot put the hands on the floor or level the back. A legs pose with a
// `posture` couples the other parts to it here, when composePose builds a beat's target:
//   fours  (all_fours: knees on the floor, the pelvis at its 30 deg limit, thighs straight down)
//          - trunk: spine 50 + chest 30 deg (about level with the pelvis' 30: the shoulders ~7 cm above the hips),
//            plus a share of the spine pick's pitch (a hunch rounds it more, an arched back dips it) and all of its
//            twist / side bend;
//          - head: raised to look ahead (floorreach lookAt, a point 3 m ahead at 0.9 m), then the head pick's own
//            turn / tilt / nod on top (look_down looks at the floor in front of the hands);
//          - arms: a free arm (rest, the walking swings, a reach / point forward, a folded arm, elbow_bent) plants its
//            palm on the floor under its shoulder, 4 cm ahead (floorreach solveArm); a gesture pick (a paw, a wave,
//            a scratch, a hand to the face) stays as picked: a three-legged stance; with gestures on both arms the
//            non-dominant hand plants (a body never balances on its knees alone, arms out in front);
//          the root is grounded by the knees as for any legs pose (skeleton.ts contactPoints).
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { BodyPart, Euler, JointName } from './types.js';
import { clampEuler, fkFull, groundOffset, restJoints, type JointPose } from './skeleton.js';
import { getPose } from './poses.js';
import { lookAt, solveArm } from './floorreach.js';
import { PALM } from './face.js';

/** Arm picks a fours posture plants on the floor (the rest are gestures made from the three-legged stance). */
export const FOURS_SUPPORT_ARMS = new Set(['rest', 'swing_forward', 'swing_back', 'reach_forward', 'point_forward', 'cross_chest', 'elbow_bent', 'clap']);
/** The level trunk on all fours (deg): spine, chest pitch. */
export const FOURS_TRUNK = { spine: 50, chest: 30, pickShare: 0.4 };
/** The floor point a planted palm goes to: this far ahead of the shoulder (m), at this height (palm centre). */
const PALM_AHEAD = 0.04, PALM_Y = 0.012;
const LOOK_AT = new Vector3(0, 0.9, 3);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };

const add = (a: Euler, b: Euler): Euler => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/**
 * Couples a composed pose to its legs pose's posture (in place on a copy; joints clamped). `poses` = the beat's
 * per-part pose names. Returns the joints unchanged when the legs carry no posture.
 */
export function applyPosture(joints: JointPose, poses: Partial<Record<BodyPart, string>>, dominant?: 'l' | 'r'): JointPose {
  const legs = getPose('legs', poses.legs ?? 'stand');
  if (legs?.posture !== 'fours') return joints;
  const j = { ...joints } as JointPose;
  // legs: the pose's own (a style / lively layer on top would lift the knees off the floor)
  for (const [n, e] of Object.entries(legs.joints) as [JointName, Euler][]) j[n] = clampEuler(n, e);
  // trunk
  const sp = getPose('spine', poses.spine ?? 'upright')?.joints ?? {};
  const s0 = sp.spine ?? [0, 0, 0], c0 = sp.chest ?? [0, 0, 0];
  j.spine = clampEuler('spine', [FOURS_TRUNK.spine + FOURS_TRUNK.pickShare * s0[0], s0[1], s0[2]]);
  j.chest = clampEuler('chest', [FOURS_TRUNK.chest + FOURS_TRUNK.pickShare * c0[0], c0[1], c0[2]]);
  const root = { ...ZERO, y: groundOffset(j, ZERO) };
  // head: look ahead, then the pick's own angles on top
  const look = lookAt(j, root, LOOK_AT);
  const hp = getPose('head', poses.head ?? 'neutral')?.joints ?? {};
  j.neck = clampEuler('neck', add(look.neck, hp.neck ?? [0, 0, 0]));
  j.head = clampEuler('head', add(look.head, hp.head ?? [0, 0, 0]));
  // free arms: palms on the floor under the shoulders
  const f = fkFull(j, root);
  // at least one hand stays down: with a gesture on both arms the non-dominant one (default the left) plants
  const free = (s: 'l' | 'r') => FOURS_SUPPORT_ARMS.has(poses[s === 'l' ? 'left_arm' : 'right_arm'] ?? 'rest');
  const plant = free('l') || free('r') ? (['l', 'r'] as const).filter(free) : [dominant === 'l' ? 'r' as const : 'l' as const];
  for (const s of plant) {
    const sh = f.pos[`${s}_shoulder` as JointName];
    const t = { side: s, point: new Vector3(sh.x * 1.05, PALM_Y, sh.z + PALM_AHEAD), at: 'palm' as const, fingers: new Vector3(0, 0, 1), palm: new Vector3(0, -1, 0) };
    const r = solveArm(j, root, t, [0, 10, 20, 30]);
    for (const [n, e] of Object.entries(r.arm) as [JointName, Euler][]) j[n] = clampEuler(n, e);
  }
  return j;
}

/**
 * The way down to all fours and back up (compile.ts viaPath / its via loop): people go down hands first, then knees.
 *   from standing (or a crouch / squat): a squat with the palms on the floor in front of the feet (HANDS_DOWN: the
 *     trunk tipped spine 50 + chest 35 over the squat's pelvis), then the knees down, sitting back on the heels with
 *     the palms where they were (HEEL_SIT), then the hips forward over the knees and the hands walked ahead;
 * Getting up runs the same keys backwards. foursVia gives the base of each key (the feet, then the knees, stay on
 * their floor spots), so the body never leans out over contacts it does not have.
 */
export const HANDS_DOWN = { spine: 50, chest: 35, ahead: 0.12 };
export const HEEL_SIT = { hipX: -90, knee: 150, pelvis: 30, spine: 40, chest: 30, ankle: 50 };

/** The hands-down squat (joints with the squat's legs). */
export function handsDownVia(joints: JointPose): JointPose {
  const j = { ...joints } as JointPose;
  j.spine = clampEuler('spine', [HANDS_DOWN.spine, 0, 0]);
  j.chest = clampEuler('chest', [HANDS_DOWN.chest, 0, 0]);
  return plantHandsAhead(j, (f) => Math.max(f.pos.l_ankle.z, f.pos.r_ankle.z) + 0.15 + HANDS_DOWN.ahead);
}

/** Sitting back on the heels, the trunk tipped forward, the palms on the floor ahead of the knees (at `handZ` m ahead of the hips when given, as near as the arms reach), the feet lying on their tops. */
export function heelSitVia(joints: JointPose, handZ?: number): JointPose {
  const j = { ...joints } as JointPose;
  for (const s of ['l', 'r'] as const) {
    const g = s === 'l' ? 1 : -1;
    j[`${s}_hip`] = clampEuler(`${s}_hip`, [HEEL_SIT.hipX, 0, 4 * g]);
    j[`${s}_knee`] = clampEuler(`${s}_knee`, [HEEL_SIT.knee, 0, 0]);
    j[`${s}_ankle`] = clampEuler(`${s}_ankle`, [HEEL_SIT.ankle, 0, -4 * g]);
  }
  j.hips = clampEuler('hips', [HEEL_SIT.pelvis, 0, 0]);
  j.spine = clampEuler('spine', [HEEL_SIT.spine, 0, 0]);
  j.chest = clampEuler('chest', [HEEL_SIT.chest, 0, 0]);
  return plantHandsAhead(j, (f) => handZ ?? Math.max(f.pos.l_knee.z, f.pos.r_knee.z) + 0.15, handZ !== undefined);
}

/**
 * Up from all fours onto one knee, or down from it (docs/gen-bench.md "Clearance"): back on the heels, then up onto both
 * knees (the tall kneel: thighs upright over the knees, shins and the tops of the feet on the floor, the trunk over the
 * knees, the hands off the floor), then one foot forward and planted. The squat in between had the hands come off with
 * the trunk still tipped over them, both feet in the air: the body 47 cm ahead of its support. KNEEL_UP is that tall
 * kneel (engine-internal legs, like compile.ts SEAT_TUCK).
 */
export const KNEEL_UP = '__kneel_up';
export const KNEEL_UP_J = { hipX: -8, hipZ: -4, knee: 100, ankle: 40, spine: 6, chest: 4 };
/** The tall kneel (joints with its legs; the trunk upright over the knees, a little forward; arms as given). */
export function kneelUpVia(joints: JointPose): JointPose {
  const j = { ...joints } as JointPose;
  for (const s of ['l', 'r'] as const) {
    const g = s === 'l' ? 1 : -1;
    j[`${s}_hip`] = clampEuler(`${s}_hip`, [KNEEL_UP_J.hipX, 0, KNEEL_UP_J.hipZ * g]);
    j[`${s}_knee`] = clampEuler(`${s}_knee`, [KNEEL_UP_J.knee, 0, 0]);
    j[`${s}_ankle`] = clampEuler(`${s}_ankle`, [KNEEL_UP_J.ankle, 0, -4 * g]);
  }
  j.hips = clampEuler('hips', [0, 0, 0]);
  j.spine = clampEuler('spine', [KNEEL_UP_J.spine, 0, 0]);
  j.chest = clampEuler('chest', [KNEEL_UP_J.chest, 0, 0]);
  return j;
}

/** The tall kneel with one foot coming forward (kneeling on `knee`): the other thigh lifted forward, its foot clear of
 *  the floor under the knee, before it is planted in front (the blend from the tall kneel straight to the kneel swept
 *  that foot through the floor, and the grounding lifted the body 25 cm off both knees). */
export const KNEEL_LIFT = { l: '__kneel_lift_l', r: '__kneel_lift_r' } as const;
/** The lifted thigh's way forward (hip flexion, knee, ankle deg): first the knee folds (the foot rises behind), then the
 *  thigh comes forward with the shin hanging back, then the shin swings down under the knee. */
export const KNEEL_LIFT_J: [number, number, number][] = [[-50, 140, 20], [-70, 140, -20], [-95, 115, -20]];
export function kneelLiftVia(joints: JointPose, knee: 'l' | 'r', stage = 0): JointPose {
  const j = kneelUpVia(joints);
  const s = knee === 'l' ? 'r' : 'l', g = s === 'l' ? 1 : -1;
  const [h, k, a] = KNEEL_LIFT_J[stage];
  j[`${s}_hip`] = clampEuler(`${s}_hip`, [h, 0, 4 * g]);
  j[`${s}_knee`] = clampEuler(`${s}_knee`, [k, 0, 0]);
  j[`${s}_ankle`] = clampEuler(`${s}_ankle`, [a, 0, 0]);
  return j;
}

function plantHandsAhead(j: JointPose, minZ: (f: ReturnType<typeof fkFull>) => number, exact = false): JointPose {
  const root = { ...ZERO, y: groundOffset(j, ZERO) };
  const look = lookAt(j, root, LOOK_AT);
  j.neck = clampEuler('neck', look.neck);
  j.head = clampEuler('head', look.head);
  const f = fkFull(j, root);
  const z0 = minZ(f);
  for (const s of ['l', 'r'] as const) {
    const sh = f.pos[`${s}_shoulder` as JointName];
    const t = { side: s, point: new Vector3(sh.x * 1.05, PALM_Y, exact ? z0 : Math.max(sh.z + PALM_AHEAD, z0)), at: 'palm' as const, fingers: new Vector3(0, 0, 1), palm: new Vector3(0, -1, 0) };
    const r = solveArm(j, root, t, [0, 10, 20, 30]);
    for (const [n, e] of Object.entries(r.arm) as [JointName, Euler][]) j[n] = clampEuler(n, e);
  }
  return j;
}

/** Forward position (m, in the hips' frame) of a grounded body's contact pair (mean of left and right). */
function contactZ(j: JointPose, joint: 'ankle' | 'knee' | 'wrist'): number {
  const f = fkFull(j, { ...ZERO, y: groundOffset(j, ZERO) });
  return (f.pos[`l_${joint}` as JointName].z + f.pos[`r_${joint}` as JointName].z) / 2;
}
const legsOnly = (name: string): JointPose => ({ ...restJoints(), ...(getPose('legs', name)?.joints ?? {}) }) as JointPose;
/** One side's contact (m forward, hips frame) of a grounded pose. */
function sideZ(j: JointPose, joint: 'ankle' | 'knee', s: 'l' | 'r'): number {
  return fkFull(j, { ...ZERO, y: groundOffset(j, ZERO) }).pos[`${s}_${joint}` as JointName].z;
}
let shiftCache: { heelZ: number; azSquat: number; azHeel: number; kzHeel: number; kzFours: number; kzUp: number; kzKneel: Record<'l' | 'r', number>; azTuck: number } | undefined;
function shifts() {
  if (shiftCache) return shiftCache;
  const squat = handsDownVia(legsOnly('squat')), heel = heelSitVia(legsOnly('stand'), 0.5);
  const fours = applyPosture(legsOnly('all_fours'), { legs: 'all_fours' });
  const azSquat = contactZ(squat, 'ankle'), azHeel = contactZ(heel, 'ankle'), kzHeel = contactZ(heel, 'knee'), kzFours = contactZ(fours, 'knee');
  // the heel sit keeps the palms where the squat put them (in the heel sit's own frame): the feet roll over onto their
  // tops under planted hands, then the hands walk ahead on the floor while the knees hold the weight
  const heelZ = contactZ(squat, 'wrist') - (azSquat - azHeel);
  const kzUp = contactZ(kneelUpVia(legsOnly('stand')), 'knee');
  const kzKneel = { l: sideZ(legsOnly('kneel_left'), 'knee', 'l'), r: sideZ(legsOnly('kneel_right'), 'knee', 'r') };
  const azTuck = contactZ({ ...restJoints(), ...SEAT_TUCK_LEGS } as JointPose, 'ankle');
  return (shiftCache = { heelZ, azSquat, azHeel, kzHeel, kzFours, kzUp, kzKneel, azTuck });
}
/** compile.ts SEAT_TUCK's legs (the seat down behind the feet, knees up): duplicated here for the base offsets. */
export const SEAT_TUCK_LEGS: Partial<JointPose> = {
  hips: [8, 0, 0],
  l_hip: [-125, 0, 6], l_knee: [140, 0, 0], l_ankle: [-23, 0, -6],
  r_hip: [-125, 0, -6], r_knee: [140, 0, 0], r_ankle: [-23, 0, 6],
};
/** The heel sit's palm spot (m ahead of the hips): where the squat put the palms. */
export function heelSitHandZ(): number { return shifts().heelZ; }
/**
 * The base offsets (m forward along the heading, from the beat's start base) of the via keys and of the target on the
 * way down to / up from all fours (viaPath's keys: [squat, heel_sit], reversed on the way up): the feet stay on their
 * spot from the squat into the heel sit, the knees from the heel sit into all fours. Undefined when the move is not
 * one of those.
 */
export function foursVia(from: string, to: string): { vias: number[]; target: number } | undefined {
  const c = shifts();
  // (floor exits, docs/gen-bench.md "Clearance": onto one knee through the tall kneel, the knees on their spots, then the
  // kneeling knee; to a sit through the squat and the seat tuck, the feet on their spots)
  const kneel = (l: string) => (l === 'kneel_left' ? 'l' : l === 'kneel_right' ? 'r' : undefined);
  if (floorExitOn()) {
    if (from === 'all_fours' && kneel(to)) {
      const b1 = c.kzFours - c.kzHeel, b2 = b1 + c.kzHeel - c.kzUp;
      return { vias: [b1, b2, b2, b2, b2], target: b2 + c.kzUp - c.kzKneel[kneel(to)!] };
    }
    if (to === 'all_fours' && kneel(from)) {
      const b1 = c.kzKneel[kneel(from)!] - c.kzUp, b2 = b1 + c.kzUp - c.kzHeel;
      return { vias: [b1, b1, b1, b1, b2], target: b2 + c.kzHeel - c.kzFours };
    }
    if (from === 'all_fours' && to === 'sit') {
      const b1 = c.kzFours - c.kzHeel, b2 = b1 + c.azHeel - c.azSquat, b3 = b2 + c.azSquat - c.azTuck;
      return { vias: [b1, b2, b3], target: b3 };
    }
    if (to === 'all_fours' && from === 'sit') {
      const b2 = c.azTuck - c.azSquat, b3 = b2 + c.azSquat - c.azHeel;
      return { vias: [0, b2, b3], target: b3 + c.kzHeel - c.kzFours };
    }
  }
  if (to === 'all_fours' && from !== 'all_fours') {
    const b1 = c.azSquat - c.azHeel;
    return { vias: [0, b1], target: b1 + c.kzHeel - c.kzFours };
  }
  if (from === 'all_fours' && to !== 'all_fours') {
    const b1 = c.kzFours - c.kzHeel;
    const b2 = b1 + c.azHeel - c.azSquat;
    return { vias: [b1, b2], target: b2 };
  }
  return undefined;
}

/** World palm points of the hands on the floor (palm within 4 cm of it) of a grounded pose on a base. */
function palmSpots(j: JointPose, base: Base): Partial<Record<'l' | 'r', Vector3>> {
  const root = { ...base, y: groundOffset(j, { ...base, y: 0 }) };
  const f = fkFull(j, root);
  const out: Partial<Record<'l' | 'r', Vector3>> = {};
  for (const s of ['l', 'r'] as const) {
    const p = new Vector3(...PALM).applyQuaternion(f.rot[`${s}_wrist` as JointName]).add(f.pos[`${s}_wrist` as JointName]);
    if (p.y < 0.04) out[s] = p;
  }
  return out;
}
/**
 * A key between two keys of the way down to / up from all fours: `joints` (the blend at u) with each hand that is on
 * the floor in both keys re-solved onto the floor between its two spots (skimming 3 cm up when it moves more than 10 cm),
 * so a blend never lifts a supporting hand; a hand on the floor in one key only is kept there at the key a third away.
 */
export function replantBetween(a: { joints: JointPose; base: Base }, c: { joints: JointPose; base: Base }, u: number, joints: JointPose, base: Base): JointPose {
  const pa = palmSpots(a.joints, a.base), pc = palmSpots(c.joints, c.base);
  const j = { ...joints } as JointPose;
  const root = { ...base, y: groundOffset(j, { ...base, y: 0 }) };
  for (const s of ['l', 'r'] as const) {
    // a hand down in only one key: still down at the third nearest it (it pushes off late, or lands early)
    const p0 = pa[s] ?? (u > 0.5 ? pc[s] : undefined), p1 = pc[s] ?? (u < 0.5 ? pa[s] : undefined);
    if (!p0 || !p1) continue;
    const pt = p0.clone().lerp(p1, pa[s] && pc[s] ? u : 0);
    pt.y = PALM_Y + (p0.distanceTo(p1) > 0.1 ? 0.03 * Math.sin(Math.PI * u) : 0);
    const r = solveArm(j, root, { side: s, point: pt, at: 'palm', fingers: new Vector3(Math.sin((base.yaw * Math.PI) / 180), 0, Math.cos((base.yaw * Math.PI) / 180)), palm: new Vector3(0, -1, 0) }, [0, 10, 20, 30]);
    for (const [n, e] of Object.entries(r.arm) as [JointName, Euler][]) j[n] = clampEuler(n, e);
  }
  return j;
}

/** Floor exits staged through the tall kneel / the seat tuck (docs/gen-bench.md "Clearance"); HUMANOID_FLOOR_EXIT=0 (read at call time) restores the squat path. */
export const floorExitOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_FLOOR_EXIT !== '0';

/** The legs pose is a whole-body floor posture (posture.ts). */
export function isPostureLegs(name: string | undefined): boolean {
  return !!name && !!getPose('legs', name)?.posture;
}

// ---------- crawling on all fours ----------
/**
 * A stepping beat on all fours crawls (docs/gen-bench.md "Vocabulary"): a contralateral crawl (the left hand with the
 * right knee, then the right hand with the left knee), each half cycle CRAWL_STEP.ms long and carrying the body
 * CRAWL_STEP.m on; a swinging hand lifts CRAWL_STEP.handLift, a swinging knee comes forward with the thigh; the
 * planted hands and knees stay on their floor spots (the arms re-solved onto them, the thighs turned under the moving
 * hips) and the root rests on the planted knee. One last half cycle brings the trailing pair level. (The whole-clip
 * crawl of floorwall.ts measures an adult's crawl at ~0.42 m per limb cycle of ~1 s.)
 */
export const CRAWL_STEP = { m: 0.2, ms: { snappy: 380, normal: 480, slow: 620 } as Record<string, number>, handLift: 0.06, kneeBump: 20, maxThigh: 34 };
const FRAME_MS = 1000 / 30;
const THIGH_M = 0.42;
type Base = { x: number; z: number; yaw: number };
export interface CrawlFrame { tMs: number; joints: JointPose; base: Base; y: number }

const ss = (u: number) => { const x = Math.max(0, Math.min(1, u)); return x * x * (3 - 2 * x); };
/** Heading-frame offset (right +x... the character's left is +x, forward +z) of a root move, per meter. */
function moveDir(move: string): [number, number] {
  return move === 'step_back' ? [0, -1] : move === 'step_left' ? [1, 0] : move === 'step_right' ? [-1, 0] : [0, 1];
}

/**
 * Frames of a crawl of `steps` half cycles from `start` (the body on all fours: `posed` = the beat's target joints from
 * applyPosture). Root heights are the frames' own (`y`: the planted knee on the floor). Pure.
 */
export function planCrawl(o: { posed: JointPose; start: Base; move: string; steps: number; tempo: string }): { frames: CrawlFrame[]; durationMs: number; endBase: Base } {
  const n = Math.max(1, Math.min(8, Math.round(o.steps)));
  const T = CRAWL_STEP.ms[o.tempo] ?? CRAWL_STEP.ms.normal;
  const [dx, dz] = moveDir(o.move);
  const r = (o.start.yaw * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  // heading frame -> world
  const toW = (x: number, z: number, b: Base) => ({ x: b.x + x * c + z * s, z: b.z - x * s + z * c });
  const baseAt = (u: number): Base => ({ ...toW(dx * CRAWL_STEP.m * u, dz * CRAWL_STEP.m * u, o.start), yaw: o.start.yaw });
  // neutral limb spots in the heading frame (the posed body grounded at the origin)
  const y0 = groundOffset(o.posed, ZERO);
  const f0 = fkFull(o.posed, { ...ZERO, y: y0 });
  const hand0 = (sd: 'l' | 'r') => { const sh = f0.pos[`${sd}_shoulder` as JointName]; return { x: sh.x * 1.05, z: sh.z + PALM_AHEAD }; };
  const knee0 = (sd: 'l' | 'r') => ({ x: f0.pos[`${sd}_knee` as JointName].x, z: f0.pos[`${sd}_knee` as JointName].z });
  const hipZ = f0.pos.l_hip.z;
  // which arms are planted in the pose (a gesture arm stays as posed)
  const planted = (['l', 'r'] as const).filter((sd) => {
    const w = f0.pos[`${sd}_wrist` as JointName];
    return w.y < 0.12;
  });
  type Limb = { kind: 'hand' | 'knee'; side: 'l' | 'r'; at: { x: number; z: number } };
  const neutralW = (l: Limb, u: number) => { const p = l.kind === 'hand' ? hand0(l.side) : knee0(l.side); return toW(dx * CRAWL_STEP.m * u + p.x, dz * CRAWL_STEP.m * u + p.z, o.start); };
  const limbs: Limb[] = [...planted.map((sd): Limb => ({ kind: 'hand', side: sd, at: neutralW({ kind: 'hand', side: sd, at: { x: 0, z: 0 } }, 0) })), ...(['l', 'r'] as const).map((sd): Limb => ({ kind: 'knee', side: sd, at: neutralW({ kind: 'knee', side: sd, at: { x: 0, z: 0 } }, 0) }))];
  // half cycle k swings pair A (left hand + right knee) when k is even, pair B otherwise; the body moves in the first n
  const pairOf = (k: number) => (l: Limb) => (l.kind === 'hand' ? l.side === (k % 2 ? 'r' : 'l') : l.side === (k % 2 ? 'l' : 'r'));
  const frames: CrawlFrame[] = [];
  const total = (n + 1) * T;
  let from = limbs.map((l) => ({ ...l.at }));
  for (let k = 0; k <= n; k++) {
    const swing = pairOf(k);
    // the swing pair lands under where the body is at the end of its swing (0.2 m, then 0.4 m per swing; the last
    // half cycle brings the trailing pair to the end)
    const to = limbs.map((l, i) => (swing(l) ? neutralW(l, Math.min(n, k + 1)) : from[i]));
    const nF = Math.max(2, Math.round(T / FRAME_MS));
    for (let q = 1; q <= nF; q++) {
      const u = q / nF, tMs = k * T + u * T;
      const base = baseAt(k < n ? k + u : n);
      const su = ss((u - 0.1) / 0.8);
      const j = { ...o.posed } as JointPose;
      // knees: the thigh turned so the knee is at its spot (heading frame relative to the moving hips)
      const local = (p: { x: number; z: number }) => { const wx = p.x - base.x, wz = p.z - base.z; return { x: wx * c - wz * s, z: wx * s + wz * c }; };
      let yMin = Infinity;
      limbs.forEach((l, i) => {
        if (l.kind !== 'knee') return;
        const p = swing(l) ? { x: from[i].x + (to[i].x - from[i].x) * su, z: from[i].z + (to[i].z - from[i].z) * su } : from[i];
        const lz = local(p).z;
        let th = (Math.asin(Math.max(-1, Math.min(1, (lz - hipZ) / THIGH_M))) * 180) / Math.PI;
        th = Math.max(-CRAWL_STEP.maxThigh, Math.min(CRAWL_STEP.maxThigh, th));
        const bump = swing(l) ? CRAWL_STEP.kneeBump * Math.sin(Math.PI * su) : 0;
        const hipX = (o.posed[`${l.side}_hip` as JointName][0] as number) - th - bump;
        const knee = (o.posed[`${l.side}_knee` as JointName][0] as number) + th + bump;
        j[`${l.side}_hip` as JointName] = clampEuler(`${l.side}_hip` as JointName, [hipX, o.posed[`${l.side}_hip` as JointName][1], o.posed[`${l.side}_hip` as JointName][2]]);
        j[`${l.side}_knee` as JointName] = clampEuler(`${l.side}_knee` as JointName, [knee, 0, 0]);
      });
      // root height: the planted knee(s) on the floor (knee contact 0.055 m); the swinging knee kept 1 cm off it
      const fk = fkFull(j, ZERO);
      limbs.forEach((l) => { if (l.kind === 'knee') yMin = Math.min(yMin, fk.pos[`${l.side}_knee` as JointName].y - (swing(l) ? 0.065 : 0.055)); });
      const y = Number.isFinite(yMin) ? -yMin : y0;
      // hands: re-solved onto their spots (the swinging one on an arc)
      limbs.forEach((l, i) => {
        if (l.kind !== 'hand') return;
        const p = swing(l) ? { x: from[i].x + (to[i].x - from[i].x) * su, z: from[i].z + (to[i].z - from[i].z) * su } : from[i];
        const lp = local(p);
        const lift = swing(l) ? CRAWL_STEP.handLift * Math.sin(Math.PI * su) : 0;
        const t = { side: l.side, point: new Vector3(lp.x, PALM_Y + lift, lp.z), at: 'palm' as const, fingers: new Vector3(0, 0, 1), palm: new Vector3(0, -1, 0) };
        const sol = solveArm(j, { ...ZERO, y }, t, [0, 10, 20, 30]);
        for (const [nm, e] of Object.entries(sol.arm) as [JointName, Euler][]) j[nm] = clampEuler(nm, e);
      });
      frames.push({ tMs: Math.round(tMs), joints: j, base, y });
    }
    from = to;
  }
  return { frames, durationMs: Math.round(total), endBase: baseAt(n) };
}
