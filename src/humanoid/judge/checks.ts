// Tier 1 for humanoid clips: deterministic physics/kinematics checks over the sampled joint trace.
// Code owns physical correctness (contacts, penetration, balance, smoothness, timing); the VLM tiers only judge
// prompt adherence and taste. Every failure names a joint or body part, a time range and the beats involved.
import type { CheckResult } from '../../types.js';
import type { BodyPart, HumanoidClip, JointName, JointSample, JointTrace, SequenceDecision, Vec3 } from '../types.js';
import { JOINTS } from '../types.js';
import { sampleClip, type LaggedClip } from '../sample.js';
import { ANKLE_HEIGHT, FOOT_TOE, fk, fkFull } from '../skeleton.js';
import { Vector3 } from 'three';
import { jointViolations } from '../anatomy/feasible.js';
import { BOARD_PROPS, RIDE_BIKE, bikeAt, bikeLocal, bikePedal, boardPoseAt, climbLocal, hasTerrain, terrainAt, worldToBoard, type SeatLike } from '../props.js';
import { bedTop } from '../workoutprops.js';
import type { AnatomyRecord } from '../anatomy/apply.js';
import {
  angleDeg, beatAt, beatRanges, BONES, type BeatRange, centerOfMass, distToHull, distToSegment, forwardOf, hdist,
  normalizeTrace, type P2, r2, r3, sub, add, scale,
} from './beats.js';

export const LIMITS = {
  /** floor_penetration: lowest allowed joint height (m). */
  floorTolM: -0.02,
  /** feet_grounded: lower ankle must stay within this of its standing (t=0) height when not airborne (m). */
  groundedTolM: 0.03,
  /** foot_sliding: an ankle is planted when within this of its standing height (m). */
  plantedTolM: 0.02,
  /** foot_sliding: max horizontal drift of a planted foot during a contact window, root move stay or a step/walk (m). */
  footSlideM: 0.05,
  /** foot_sliding: on travelling beats, a low ankle moving faster than this (m/s) is a swing foot, not a planted one. */
  swingSpeedMs: 0.8,
  /** foot_sliding: tolerance on travelling beats (m). Real walking mocap: the ankle moves 6-9 cm over a stance as the foot rolls heel -> toe. */
  footSlideMoveM: 0.1,
  /** foot_sliding: same, during turn_left/turn_right beats (feet pivot with the root). */
  footSlideTurnM: 0.15,
  /** limb_through_body: torso capsule hips->chest radius (m). */
  torsoRadiusM: 0.13,
  /** limb_through_body: capsule top = chest + this fraction of chest->neck. */
  torsoTopToNeck: 0.4,
  /** limb_through_body: head sphere radius (m), centered this far above the head joint along neck->head. */
  headRadiusM: 0.11,
  headCenterAboveM: 0.09,
  /** limb_through_body: allowed penetration depth before failing (m). */
  penetrationTolM: 0.04,
  /** balance: allowed distance of the floor-projected CoM outside the support polygon (m). */
  balanceMarginM: 0.1,
  /** balance: foot footprint behind / in front of the ankle along facing (m). */
  heelM: 0.05,
  toeM: 0.15,
  /** balance: non-foot joints below this height count as ground contacts (sitting, kneeling, hands on floor). */
  contactHeightM: 0.15,
  /** balance: with hips below this, the character is sitting/kneeling down; skip (controlled descent). */
  balanceLowHipsM: 0.45,
  /** bone_length_stability: max segment length change vs t=0 (m). */
  boneLenTolM: 0.02,
  /** smoothness: max joint speed (m/s) — a "pop" beyond it between two samples. */
  maxJointSpeed: 5,
  /** smoothness: max bone angular speed (deg/s). */
  maxBoneDegPerSec: 1080,
  /** smoothness: max root yaw speed (deg/s). */
  maxYawDegPerSec: 720,
  /** smoothness: max joint acceleration (m/s^2) — jerk spike; only judged on dense traces. */
  maxAccel: 150,
  /** smoothness: pops below this (m) are never flagged, whatever dt is. */
  popFloorM: 0.03,
  /** Recommended sampling density for the trace. */
  samplesPerSec: 30,
  /** anatomically_impossible: a sampled frame (before the sampler's own projection) beyond a joint's range by more
   *  than this (deg), on the structural joints (shoulders, elbows, hips, knees, trunk, neck), for >= 2 samples. The
   *  sampler projects every frame the viewer sees, so a few degrees between two feasible keys are invisible; this
   *  catches gross in-betweens (a path through the impossible back half of a rotation) that projection would bend. */
  anatomyFrameTolDeg: 20,
  /** anatomically_impossible: the decision asked for a pose this far (deg) outside the feasible set (compile had to
   *  project a key that much). */
  anatomyIntentTolDeg: 15,
  /** timing */
  minBeatMs: 250,
  maxTotalMs: 15_000,
  /**
   * Joint speed allowed while a staged fall loses balance (clip.falls [t0, t1]): the hands fly out to catch the body.
   * CMU mocap falls peak at 4-12 m/s at the hands (90_18 4.2, 90_16 9.5, 85_15 10-12).
   */
  fallJointSpeed: 8,
  /**
   * Joint speed allowed in the dynamic part of a staged acrobatic move (clip.acro dyn): the feet swing over the top of
   * a cartwheel / round a flip. CMU mocap peaks at the hands / feet: cartwheels 10-11 m/s (49_06/07, 90_02/03),
   * backflips 24 m/s (87_03, 88_01).
   */
  acroJointSpeed: 16,
  /** Joint acceleration allowed there (m/s^2): the hands and feet strike and leave the floor (CMU: cartwheels p99 80-135 with peaks 900+; backflips 87_03 / 88_01 p95 450-500). */
  acroAccel: 400,
  /** Limb-bone turn rate allowed there (deg/s, world frame: the whole body rotates). CMU backflips 87_03 / 88_01: p99 2465-3738. */
  acroBoneDegPerSec: 2400,
  /**
   * Joint speed allowed in the fast part of a staged swing / throw (clip.swing fast: the downswing to the finish). The
   * hands of a baseball swing peak at 7-11 m/s (Blast Motion peak hand speed: amateurs 7-9, MLB 9.5-11), a golf swing's
   * at 7-10 m/s (lead hand ~ 9 m/s for a 7-iron), a tennis serve's racket hand at 10-14 m/s, a frisbee backhand's at
   * 10-14 m/s; the elbows are slower, the head and the feet much slower.
   */
  swingJointSpeed: 14,
  /**
   * Joint speed allowed in a generic running beat (clip.run, gait.ts RunGait; docs/gen-bench.md "Footfalls"): the body
   * moves at 2.6-3.1 m/s and a running swing foot at 2-2.5x that (the staged panic run, docs/emote.md), the pumping
   * hands at ~2x.
   */
  runJointSpeed: 9,
  /** Joint acceleration allowed there (m/s^2): a running foot lands and leaves the floor every ~0.3 s (shank impacts 5-15 g). */
  runAccel: 300,
  /** Joint acceleration allowed there (m/s^2): the hands go from still at the top to ~9 m/s in ~0.15 s (60 m/s^2 mean) and are braked as hard through the finish; peaks 2-4x the mean (Fleisig 1996: wrist accelerations of pitching ~ 300-500). */
  swingAccel: 400,
  /** Limb-bone turn rate allowed there (deg/s): the lead forearm of a bat / golf swing turns 1500-2200 deg/s near contact (Escamilla 2009, Nesbit 2005), a serve's forearm pronates at ~2000. */
  swingBoneDegPerSec: 2400,
  deadBeatM: 0.05,
  deadBeatDeg: 10,
} as const;

/** Failing any of these caps the combined reward at HARD_FAIL_CAP. */
export const HUMANOID_HARD_CHECKS = ['floor_penetration', 'limb_through_body', 'bone_length_stability', 'anatomically_impossible'] as const;

/** Arm poses whose purpose is contact with the body/head; limb_through_body ignores that arm during the beat. */
export const TOUCH_POSES = ['cover_face', 'cross_chest', 'hand_on_hip', 'clap', 'hand_to_ear', 'salute', 'hand_to_mouth', 'hand_on_chin', 'hand_to_forehead', 'scratch_head'] as const;
/** Leg poses that leave the floor. */
export const AIRBORNE_LEG_POSES = ['jump_tuck'] as const;

export interface HumanoidCheckResult extends CheckResult {
  /** Beats in which this check found offenders (for per-beat credit). */
  beats?: number[];
}

export interface CheckOptions {
  /** Extra arm pose names to treat as intentional body contact. */
  touchPoses?: string[];
  airbornePoses?: string[];
  /**
   * Run only these checks (by name), in the usual order; the others are not computed. The results of the checks run are
   * the same as in a full run (each check reads the shared context only). Self-correct's guard asks for the hard ones.
   */
  only?: readonly string[];
}

/**
 * HUMANOID_CHECK_FAST=0 restores the slower Tier 1 paths that give the same results (docs/gen-bench.md "Anchored fast"):
 * timing's idle-free resample rebuilt per beat, the card staging's and the real-motion guard's hard checks run with
 * every check and without the per-staging cache. Read at call time.
 */
export const checkFastOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_CHECK_FAST !== '0';

/** Recommended sample count for sampleTrace(clip, n): >= 30 per second of clip, at least 2. */
export function recommendedSampleCount(clip: HumanoidClip): number {
  return Math.max(2, Math.ceil((clip.durationMs / 1000) * LIMITS.samplesPerSec) + 1);
}

// ---------------- helpers ----------------

interface Offender { elementId: string; t: number; beat: number; value: number; msg: (t0: number, t1: number) => string }

/** Groups offenders by elementId, merges their times, reports the worst first. */
function result(name: string, okDetail: string, offenders: Offender[]): HumanoidCheckResult {
  if (offenders.length === 0) return { name, pass: true, detail: okDetail };
  const groups = new Map<string, { t0: number; t1: number; worst: Offender; beats: Set<number> }>();
  for (const o of offenders) {
    const g = groups.get(o.elementId);
    if (!g) groups.set(o.elementId, { t0: o.t, t1: o.t, worst: o, beats: new Set([o.beat]) });
    else {
      g.t0 = Math.min(g.t0, o.t);
      g.t1 = Math.max(g.t1, o.t);
      if (o.value > g.worst.value) g.worst = o;
      g.beats.add(o.beat);
    }
  }
  const list = [...groups.entries()].sort((a, b) => b[1].worst.value - a[1].worst.value);
  const msgs = list.map(([, g]) => g.worst.msg(Math.round(g.t0), Math.round(g.t1)));
  const [elementId, top] = list[0];
  const beats = [...new Set(list.flatMap(([, g]) => [...g.beats]))].filter((b) => b >= 0).sort((a, b) => a - b);
  return {
    name,
    pass: false,
    detail: msgs[0] + (msgs.length > 1 ? ` (+${msgs.length - 1} more: ${msgs.slice(1, 4).join('; ')}${msgs.length > 4 ? '; …' : ''})` : ''),
    elementId,
    tRange: [Math.round(top.t0), Math.round(top.t1)],
    beats,
  };
}

const beatLabel = (b: number) => (b >= 0 ? `beat ${b}` : 'rest');
const ANKLES = ['l_ankle', 'r_ankle'] as const;
const footName = (a: (typeof ANKLES)[number]) => (a === 'l_ankle' ? 'left foot' : 'right foot');

interface Ctx {
  clip: HumanoidClip;
  samples: JointSample[];
  beats: BeatRange[];
  standAnkle: number;
  opts: CheckOptions;
  /** Ground height at a world point: 0 = the floor; a staged staircase's treads (stairs.ts, clip.seats). */
  ground: (x: number, z: number, y?: number) => number;
  /** The clip climbs a staircase / ladder prop (a stay beat of the climb still travels). */
  climb: boolean;
  /** timing: the clip without its idle layer (built on first use; see withoutIdle). */
  plain?: LaggedClip;
}

/** The clip's ground: the floor, or with a staircase prop its height field (props.ts terrainAt). */
export function groundOf(clip: HumanoidClip): (x: number, z: number, y?: number) => number {
  const seats = (clip as { seats?: SeatLike[] }).seats;
  return hasTerrain(seats) ? (x, z, y) => terrainAt(seats, x, z, y) : () => 0;
}

/** Ground under a foot: the highest tread under its heel, ankle and toe (along the facing direction). */
function footGround(ground: (x: number, z: number, y?: number) => number, s: JointSample, a: 'l_ankle' | 'r_ankle'): number {
  const p = s.world[a];
  // (the sole's height picks a ladder's rung under it)
  const y = p[1] - ANKLE_HEIGHT;
  const g0 = ground(p[0], p[2], y);
  const f = forwardOf(s.root.yaw);
  return Math.max(g0, ground(p[0] + f[0] * 0.15, p[2] + f[2] * 0.15, y), ground(p[0] - f[0] * 0.04, p[2] - f[2] * 0.04, y));
}

/**
 * A staged fall (fall.ts, clip.falls): the deliberate balance loss [t0, t1], and the run's time down on the floor /
 * getting up (to `end`) while the pelvis is low. The balance, grounded-feet and foot-slide checks do not apply there
 * (the centre of mass leaves the feet on purpose, the body rests on knees / hands / the seat / the back, the legs slide
 * out as it lies down); a standing part of the get-up is still checked.
 */
function inStagedFall(ctx: Ctx, s: JointSample): boolean {
  const falls = (ctx.clip as { falls?: readonly { t0: number; t1: number; end?: number }[] }).falls;
  if (!falls?.length) return false;
  return falls.some((f) => (s.t >= f.t0 && s.t <= f.t1) || (s.t >= f.t0 && s.t <= (f.end ?? f.t1) && s.world.hips[1] < 0.9));
}

/** Inside a staged acrobatic move (acro.ts, clip.acro [t0, t1]): the feet leave the floor, the hands bear the weight. */
function inAcro(ctx: Ctx, t: number): boolean {
  const a = (ctx.clip as { acro?: readonly { t0: number; t1: number }[] }).acro;
  return !!a?.some((w) => t >= w.t0 && t <= w.t1);
}
/** Inside the dynamic part of a staged acrobatic move (clip.acro dyn): the body is moving through the support, not balanced on it. */
function inAcroDyn(ctx: Ctx, t: number): boolean {
  const a = (ctx.clip as { acro?: readonly { dyn: readonly [number, number][] }[] }).acro;
  return !!a?.some((w) => w.dyn.some(([a0, a1]) => t >= a0 && t <= a1));
}

/** Inside a generic running beat (gait.ts RunGait, clip.run [t0, t1]). */
function inRun(ctx: Ctx, t: number): boolean {
  return !!(ctx.clip as { run?: readonly { t0: number; t1: number }[] }).run?.some((w) => t >= w.t0 && t <= w.t1);
}

/** Inside the fast part of a staged swing / throw (swing.ts, clip.swing fast): the downswing to the finish. */
function inSwingFast(ctx: Ctx, t: number): boolean {
  const a = (ctx.clip as { swing?: readonly { fast: readonly (readonly [number, number])[] }[] }).swing;
  // (a staged bowling downswing / fencing lunge, fencebowl.ts clip.fencebowl fast, likewise)
  const f = (ctx.clip as { fencebowl?: readonly { fast: readonly (readonly [number, number])[] }[] }).fencebowl;
  // (a staged panic's run, react.ts clip.react fast, docs/emote.md: a running swing foot moves at 2-2.5x the body's 2.4-2.8 m/s)
  const r = (ctx.clip as { react?: readonly { fast?: readonly (readonly [number, number])[] }[] }).react;
  return !!a?.some((w) => w.fast.some(([a0, a1]) => t >= a0 && t <= a1)) || !!f?.some((w) => w.fast.some(([a0, a1]) => t >= a0 && t <= a1)) || !!r?.some((w) => w.fast?.some(([a0, a1]) => t >= a0 && t <= a1));
}
/** The fast window's own limits at t (sport.ts: a run-up and a bowling arm, a spike's approach and arm whip: clip.swing limits), else the swing's. */
function swingFastLimits(ctx: Ctx, t: number): { speed: number; bone: number } {
  const a = (ctx.clip as { swing?: readonly { fast: readonly (readonly [number, number])[]; limits?: { speed: number; bone: number } }[] }).swing;
  const w = a?.find((x) => x.limits && x.fast.some(([a0, a1]) => t >= a0 && t <= a1));
  return w?.limits ?? { speed: LIMITS.swingJointSpeed, bone: LIMITS.swingBoneDegPerSec };
}

/** Inside a staged swim (swim.ts, clip.swim [t0, t1]): in the water, its waterline (m); undefined outside. */
function swimAt(ctx: Ctx, t: number): number | undefined {
  const w = (ctx.clip as { swim?: readonly { t0: number; t1: number; water: number }[] }).swim;
  return w?.find((x) => t >= x.t0 && t <= x.t1)?.water;
}
/** In the water the trunk's middle (hips -> neck) stays between these depths about the waterline (m): at the surface, not sunk or flying out. */
export const SWIM_SURFACE = { below: 0.6, above: 0.15 } as const;

/** Inside a staged hop / skip / hopscotch / one-leg balance (hop.ts, clip.hop [t0, t1]), a ball run (ball.ts, clip.ball), a greeting (greet.ts, clip.greet), a swing (swing.ts), a door interaction (door.ts, clip.door), a march (march.ts, clip.march), a chore that steps (chores.ts, clip.chore) a phone call that turns (phone.ts, clip.phone) a staged reaction (react.ts, clip.react), a staged wide yoga stance (jugyoga.ts, clip.jugyoga dyn) or a staged moonwalk / tai chi / stretch (flow.ts, clip.flow): the window, else undefined. */
function hopAt(ctx: Ctx, t: number): { air: readonly (readonly [number, number])[]; dyn: boolean } | undefined {
  type W = { t0: number; t1: number; air: readonly (readonly [number, number])[]; dyn: boolean };
  const w = (ctx.clip as { hop?: readonly W[] }).hop;
  // a staged ball run (ball.ts, clip.ball) is judged as one: its steps / kick / rise onto the toes are a moving support
  // (dyn), a foot on its toe stands (a thrown ball's window only carries the ball: the throw is judged as before)
  const b = (ctx.clip as { ball?: readonly (W & { kind: string })[] }).ball?.filter((x) => x.kind !== 'throw');
  // a staged greeting (greet.ts, clip.greet) likewise: its steps in to the partner and back out are a moving support
  const g = (ctx.clip as { greet?: readonly W[] }).greet;
  // a staged swing / throw (swing.ts, clip.swing) likewise: the stride, the split step, the rear foot up on its ball
  const sw = (ctx.clip as { swing?: readonly W[] }).swing;
  // a staged door interaction (door.ts, clip.door) likewise: the steps up to it, back out of a pulled leaf's sweep, through the doorway and the turn to close it
  const dr = (ctx.clip as { door?: readonly W[] }).door;
  // a staged march (march.ts, clip.march) likewise: the paces, the knee lifts and the stamps
  const mr = (ctx.clip as { march?: readonly W[] }).march;
  // a staged chore that steps (chores.ts, clip.chore dyn: the side steps between the plants) likewise
  const ch = (ctx.clip as { chore?: readonly W[] }).chore?.filter((x) => x.dyn);
  // a staged one-handed tool run that steps (handtool.ts, clip.handtool dyn: the vacuum's steps and turn) likewise
  const ht = (ctx.clip as { handtool?: readonly W[] }).handtool?.filter((x) => x.dyn);
  // a staged phone call that turns on the spot (phone.ts, clip.phone dyn: its two steps) likewise
  const ph = (ctx.clip as { phone?: readonly W[] }).phone?.filter((x) => x.dyn);
  // a staged reaction (react.ts, clip.react: the startle's hop back and steps, the tantrum's stamps and turn) likewise
  // (a staged panic, docs/emote.md: only its run, clip.react dynSpan; bent over with the hands on the knees after it is judged)
  const rc = (ctx.clip as { react?: readonly (W & { dynSpan?: readonly [number, number] })[] }).react?.filter((x) => x.dyn && (!x.dynSpan || (t >= x.dynSpan[0] && t <= x.dynSpan[1])));
  // a staged yoga pose that steps wide (jugyoga.ts, clip.jugyoga dyn: warrior two's step out, the bend, the step back) likewise
  const jy = (ctx.clip as { jugyoga?: readonly W[] }).jugyoga?.filter((x) => x.dyn);
  // a staged fencing bout / bowling approach (fencebowl.ts, clip.fencebowl dyn: the advances, the lunges, the four steps; the slide's air) likewise
  const fw = (ctx.clip as { fencebowl?: readonly W[] }).fencebowl?.filter((x) => x.dyn);
  // a staged moonwalk / tai chi form / stretch (flow.ts, clip.flow) likewise: the moonwalk's glide and toe stand are a
  // moving support (dyn); in a tai chi form or a stretch only its steps are (clip.flow steps: a foot off the floor
  // stepping into or out of a wide stance), a stance on one leg (a quad stretch) is judged for balance
  // a generic running beat (gait.ts RunGait, clip.run) likewise: its steps are a moving support, its flights in air
  const rn = (ctx.clip as { run?: readonly W[] }).run;
  const fl0 = (ctx.clip as { flow?: readonly (W & { steps?: readonly (readonly [number, number])[] })[] }).flow?.find((x) => t >= x.t0 && t <= x.t1);
  const fl = fl0 && !fl0.dyn && fl0.steps?.some(([a, z]) => t >= a && t <= z) ? { air: fl0.air, dyn: true } : fl0;
  // a staged macarena / shoe tying / binocular look (mlb.ts, clip.mlb) likewise: only its dyn windows are a moving
  // support (the macarena's jumps with their flights in air, the kneel's way down and up); elsewhere it is judged
  const ml0 = (ctx.clip as { mlb?: readonly { t0: number; t1: number; air: readonly (readonly [number, number])[]; dyn: readonly (readonly [number, number])[] }[] }).mlb?.find((x) => t >= x.t0 && t <= x.t1);
  const ml = ml0 ? { air: ml0.air, dyn: ml0.dyn.some(([a, z]) => t >= a && t <= z) } : undefined;
  return w?.find((x) => t >= x.t0 && t <= x.t1) ?? b?.find((x) => t >= x.t0 && t <= x.t1) ?? g?.find((x) => t >= x.t0 && t <= x.t1) ?? sw?.find((x) => t >= x.t0 && t <= x.t1) ?? dr?.find((x) => t >= x.t0 && t <= x.t1) ?? mr?.find((x) => t >= x.t0 && t <= x.t1) ?? ch?.find((x) => t >= x.t0 && t <= x.t1) ?? ht?.find((x) => t >= x.t0 && t <= x.t1) ?? ph?.find((x) => t >= x.t0 && t <= x.t1) ?? rc?.find((x) => t >= x.t0 && t <= x.t1) ?? jy?.find((x) => t >= x.t0 && t <= x.t1) ?? fw?.find((x) => t >= x.t0 && t <= x.t1) ?? fl ?? ml ?? rn?.find((x) => t >= x.t0 && t <= x.t1);
}
/**
 * A foot gliding on purpose (flow.ts, clip.flow slides [side, t0, t1]; docs/flow.md): in the moonwalk the flat foot
 * slides back along the floor while the other stands on its toe. Only that ankle, only inside its slide window, is not
 * judged as planted by foot_sliding; the other foot and every other moment are judged as before.
 */
function flowSlide(ctx: Ctx, t: number, a: string): boolean {
  const w = (ctx.clip as { flow?: readonly { slides?: readonly (readonly [string, number, number])[] }[] }).flow;
  // (a staged zombie walk's dragged foot, walkstyle.ts clip.handtool slides, likewise: only that foot, only in its drag)
  const h = (ctx.clip as { handtool?: readonly { slides?: readonly (readonly [string, number, number])[] }[] }).handtool;
  return !!w?.some((x) => x.slides?.some(([s, a0, a1]) => `${s}_ankle` === a && t >= a0 && t <= a1)) || !!h?.some((x) => x.slides?.some(([s, a0, a1]) => `${s}_ankle` === a && t >= a0 && t <= a1));
}
/**
 * Hanging on a staged rope (fencebowl.ts, clip.fencebowl hang [t0, t1]; docs/fencebowl.md): from the hop onto the rope
 * to the feet back on the floor the hands carry the body (the feet are locked on the rope or sliding down it). Only
 * there the grounded-feet, foot-slide and balance checks do not apply; standing at the rope before and after is judged.
 */
function onRope(ctx: Ctx, t: number): boolean {
  const w = (ctx.clip as { fencebowl?: readonly { hang?: readonly [number, number] }[] }).fencebowl;
  return !!w?.some((x) => x.hang && t >= x.hang[0] && t <= x.hang[1]);
}
/**
 * A staged crawl / climbing wall / windmill (floorwall.ts, clip.floorwall; docs/floorwall.md). Only inside its windows:
 * floor (on the hands and knees, the belly and forearms, the back and shoulders: the feet are not the support, so the
 * grounded-feet and foot-slide checks do not apply, and the balance check counts every body part on the floor as
 * support: flwFloorSupport), hang (on the wall's holds: the hands and feet on holds carry the body, as a rope's hang:
 * no grounded-feet, foot-slide or balance check), dyn (the windmill's kick-in and rotations, the climb's landing impact:
 * the body moves over its support, so
 * no balance check, and the limbs may move as fast as an acrobatic move's, acroJointSpeed / acroAccel /
 * acroBoneDegPerSec), drop (the drop off the wall onto the pad: a staged fall's joint speed, fallJointSpeed).
 * A knee slide's run-up (celebrate.ts, docs/celebrate.md) is dyn too, and there a foot up on its toes (the push-off)
 * stands for the grounded-feet check; its flights are air (both feet off the floor: no grounded-feet check). The
 * limbo's span on the balls of the feet is toe: there a foot whose toes are on the floor stands for the grounded-feet
 * check and its toes are support for the balance check (flwToeSupport); the balance is still asked.
 */
function flwIn(ctx: Ctx, t: number, key: 'floor' | 'hang' | 'dyn' | 'drop' | 'air' | 'toe'): boolean {
  const w = (ctx.clip as { floorwall?: readonly Partial<Record<'floor' | 'hang' | 'dyn' | 'drop' | 'air' | 'toe', readonly (readonly [number, number])[]>>[] }).floorwall;
  return !!w?.some((x) => x[key]?.some(([a, b]) => t >= a && t <= b));
}
/** A foot's toes on the floor inside a celebrate.ts toe window (the limbo on the balls of the feet): support for the balance check. */
function flwToeSupport(ctx: Ctx, s: JointSample): P2[] {
  if (!flwIn(ctx, s.t, 'toe')) return [];
  const smp = sampleClip(ctx.clip, s.t);
  const f = fkFull(smp.joints, smp.root);
  const out: P2[] = [];
  for (const side of ['l', 'r'] as const) {
    const p = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    if (p.y - ctx.ground(p.x, p.z, p.y) <= LIMITS.groundedTolM) out.push([p.x, p.z]);
  }
  return out;
}
/**
 * A staged trampoline (workout.ts, docs/workout.md; clip.seats 'trampoline' with its bed's dips over time): the ground
 * under a point over the bed is the bed's top at t (workoutprops.ts bedTop: it dips under the feet), so the
 * grounded-feet, foot-slide and balance checks stand the feet on it; elsewhere, and in every other clip, the clip's
 * ground.
 */
function flwBedGround(ctx: Ctx, t: number): (x: number, z: number, y?: number) => number {
  const seat = ((ctx.clip as { seats?: readonly SeatLike[] }).seats ?? []).find((x) => x.kind === 'trampoline' && x.flw?.dips);
  if (!seat) return ctx.ground;
  return (x, z, y) => { const l = climbLocal(seat, x, z); const b = bedTop(seat.flw!, l.lx, l.lz, t); return b === undefined ? ctx.ground(x, z, y) : Math.max(b, ctx.ground(x, z, y)); };
}
/** Body parts that bear weight on the floor inside a floorwall floor window (beyond LOW_CONTACT_JOINTS): the shoulders, the trunk, the head (a windmill's back, a freeze's head), the feet lying on their tops. */
const FLW_CONTACT_JOINTS: JointName[] = ['l_shoulder', 'r_shoulder', 'spine', 'chest', 'neck', 'head', 'l_ankle', 'r_ankle'];
function flwFloorSupport(ctx: Ctx, s: JointSample): P2[] {
  if (!flwIn(ctx, s.t, 'floor')) return [];
  const out: P2[] = [];
  for (const j of FLW_CONTACT_JOINTS) { const p = s.world[j]; if (p[1] - ctx.ground(p[0], p[2], p[1]) < LIMITS.contactHeightM) out.push([p[0], p[2]]); }
  // a foot on its tucked toes (the heel up, kneeling down / getting up) bears weight on the toes
  const smp = sampleClip(ctx.clip, s.t);
  const f = fkFull(smp.joints, smp.root);
  for (const side of ['l', 'r'] as const) {
    const p = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    if (p.y - ctx.ground(p.x, p.z, p.y) <= LIMITS.groundedTolM) out.push([p.x, p.z]);
  }
  return out;
}
/**
 * A staged board ride (board.ts, clip.board [t0, t1]; docs/board.md): the feet stand on a moving support, the board's
 * deck (its paths in the clip's board seat). Inside the window only: the ground under a foot that is over a deck is the
 * deck's top (groundAt: the grounded-feet, foot-slide and balance checks stand the feet on it), a foot on a deck is
 * judged for sliding in the deck's own frame (slideFrame: it rides along with it), the ollie's flight (air) leaves the
 * support, and the balance is not asked where the body moves over its support on purpose (dyn: the mount, a push, a
 * carve's lean into the turn, a ski turn's inclination, an ollie). Outside a board window nothing changes.
 */
type BoardWin = { kind: string; t0: number; t1: number; air: readonly (readonly [number, number])[]; dyn: readonly (readonly [number, number])[] };
function boardAt(ctx: Ctx, t: number): BoardWin | undefined {
  const w = (ctx.clip as { board?: readonly BoardWin[] }).board;
  return w?.find((x) => t >= x.t0 && t <= x.t1);
}
const inWins = (ws: readonly (readonly [number, number])[], t: number) => ws.some(([a, b]) => t >= a && t <= b);
type BoardSeat = { kind: string; board?: { kind: keyof typeof BOARD_PROPS; paths: readonly (readonly (readonly number[])[])[] } };
function boardSeatOf(ctx: Ctx): BoardSeat['board'] | undefined {
  return ((ctx.clip as { seats?: readonly BoardSeat[] }).seats ?? []).find((x) => x.board)?.board;
}
/**
 * A ride (ride.ts, docs/ride.md) in the same windows: on a bicycle the feet stand on its pedals (pedalAt: a sole over a
 * pedal's top, within its footprint, is on it; it is judged for sliding in the pedal's own frame, so a foot turning
 * with the crank is not a slide), and the bike stands on its two wheels (balance: their contacts join the support);
 * a kayak / canoe hull is a deck (the heels on its floor) and the seat in it carries the pelvis (balance: the seat's
 * corners join the support); on ice skates the ground is the ice plus the blade's height under every foot (no deck),
 * and a blade sliding on the ice (clip.board glides [side, t0, t1]) is not judged as a planted foot there.
 */
function pedalAt(ctx: Ctx, t: number, x: number, z: number, y?: number): { side: 'l' | 'r'; top: number; spindle: { x: number; z: number }; yaw: number } | undefined {
  const b = boardSeatOf(ctx);
  if (!b || b.kind !== 'bike' || !b.paths[0]) return undefined;
  const bp = bikeAt(b.paths[0], t);
  for (const side of ['l', 'r'] as const) {
    const p = bikePedal(bp, side);
    const top = p.y + RIDE_BIKE.pedalTop;
    if (y !== undefined && y < top - 0.02) continue;
    const l = worldToBoard({ x: p.x, z: p.z, yaw: bp.yaw }, x, z);
    if (Math.abs(l.lx) <= 0.07 && Math.abs(l.lz) <= RIDE_BIKE.pedalL / 2 + 0.03) return { side, top, spindle: { x: p.x, z: p.z }, yaw: bp.yaw };
  }
  return undefined;
}
/** A ride's support beyond the feet (balance): a bike's two wheel contacts; the seat's corners in a boat's hull. */
function rideSupport(ctx: Ctx, t: number): P2[] {
  const b = boardSeatOf(ctx);
  if (!b || !boardAt(ctx, t) || !b.paths[0]) return [];
  if (b.kind === 'bike') { const bp = bikeAt(b.paths[0], t); return [RIDE_BIKE.axle, -RIDE_BIKE.axle].map((lz) => { const p = bikeLocal(bp, 0, 0, lz); return [p.x, p.z] as P2; }); }
  if (b.kind === 'kayak' || b.kind === 'canoe') { const p = boardPoseAt(b.paths[0], t); return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, c]) => { const w = boardToWorldXZ(p, a * 0.2, c * 0.2); return [w.x, w.z] as P2; }); }
  // (mount.ts: the car's seat and the horse's saddle carry the pelvis, their corners about the seat's spot)
  if (b.kind === 'car' || b.kind === 'horse') { const p = boardPoseAt(b.paths[0], t); return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, c]) => { const w = boardToWorldXZ(p, a * 0.2, c * (c < 0 ? 0.24 : 0.2)); return [w.x, w.z] as P2; }); }
  return [];
}
const boardToWorldXZ = (p: { x: number; z: number; yaw: number }, lx: number, lz: number) => { const r = (p.yaw * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return { x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c }; };
/** A blade sliding on the ice on purpose (ride.ts, clip.board glides): only that ankle, only inside its window. */
function bladeGlide(ctx: Ctx, t: number, a: string): boolean {
  const w = boardAt(ctx, t) as (BoardWin & { glides?: readonly (readonly [string, number, number])[] }) | undefined;
  return !!w?.glides?.some(([s, a0, a1]) => `${s}_ankle` === a && t >= a0 && t <= a1);
}
/** The deck under a point at t (a sole at height y on it or above: down to 2 cm under its top): the path's index and the deck's top, else undefined. */
function deckAt(ctx: Ctx, t: number, x: number, z: number, y?: number): { i: number; top: number } | undefined {
  const b = boardSeatOf(ctx);
  if (!b || b.kind === 'bike' || b.kind === 'iceskate' || b.kind === 'lasso') return undefined;
  const P = BOARD_PROPS[b.kind];
  for (let i = 0; i < b.paths.length; i++) {
    const p = boardPoseAt(b.paths[i], t);
    const top = P.top + p.y;
    if (y !== undefined && y < top - 0.02) continue;
    const l = worldToBoard(p, x, z);
    if (Math.abs(l.lx) <= P.w / 2 + 0.03 && Math.abs(l.lz) <= P.len / 2 + 0.05) return { i, top };
  }
  return undefined;
}
/** The ground at t: inside a board window the deck's top under a point on it, else the clip's ground. */
function groundAt(ctx: Ctx, t: number): (x: number, z: number, y?: number) => number {
  if (!boardAt(ctx, t)) return ctx.ground;
  const kind = boardSeatOf(ctx)?.kind;
  if (kind === 'iceskate') return (x, z, y) => ctx.ground(x, z, y) + BOARD_PROPS.iceskate.top;
  if (kind === 'lasso') return ctx.ground;
  if (kind === 'bike') return (x, z, y) => { const p = pedalAt(ctx, t, x, z, y); return p ? Math.max(p.top, ctx.ground(x, z, y)) : ctx.ground(x, z, y); };
  return (x, z, y) => { const d = deckAt(ctx, t, x, z, y); return d ? Math.max(d.top, ctx.ground(x, z, y)) : ctx.ground(x, z, y); };
}
/** A foot's point in the frame it stands in at t: on a deck (inside a board window) the deck's own frame, else the world ('floor'). */
function slideFrame(ctx: Ctx, t: number, p: Vec3): { key: string; p: Vec3 } {
  if (!boardAt(ctx, t)) return { key: 'floor', p };
  const kind = boardSeatOf(ctx)?.kind;
  if (kind === 'iceskate' || kind === 'lasso') return { key: 'floor', p };
  if (kind === 'bike') {
    // (the ball over the pedal is ~12 cm ahead of the ankle: the pedal is looked for there too)
    const f = forwardOf(bikeAt(boardSeatOf(ctx)!.paths[0], t).yaw);
    const pd = pedalAt(ctx, t, p[0], p[2], p[1] - ANKLE_HEIGHT) ?? pedalAt(ctx, t, p[0] + f[0] * 0.12, p[2] + f[2] * 0.12, p[1] - ANKLE_HEIGHT);
    if (!pd) return { key: 'floor', p };
    const l = worldToBoard({ x: pd.spindle.x, z: pd.spindle.z, yaw: pd.yaw }, p[0], p[2]);
    return { key: `pedal_${pd.side}`, p: [l.lx, p[1], l.lz] };
  }
  const d = deckAt(ctx, t, p[0], p[2], p[1] - ANKLE_HEIGHT);
  if (!d) return { key: 'floor', p };
  const bp = boardPoseAt(boardSeatOf(ctx)!.paths[d.i], t);
  const l = worldToBoard(bp, p[0], p[2]);
  return { key: `deck${d.i}`, p: [l.lx, p[1], l.lz] };
}

/**
 * Inside a staged floor exercise / lift (gym.ts, clip.gym): 'floor' on the floor or a bench (a plank, lying for sit-ups,
 * on the bench), 'air' with both feet off the floor (a burpee's jump, its hops back / in; 40 ms margin), 'dyn' elsewhere
 * in a burpee (moving through its support), else undefined; a prayer on the knees (pray.ts, clip.pray) the same way. On the floor / in the air the grounding, sliding and balance
 * checks do not apply (the hands / back / forearms bear the weight); a standing lift is checked as any standing beat.
 */
function gymAt(ctx: Ctx, t: number): 'floor' | 'air' | 'dyn' | undefined {
  type G = { kind: string; t0: number; t1: number; floor: readonly (readonly [number, number])[]; air: readonly (readonly [number, number])[]; dyn?: readonly (readonly [number, number])[] };
  const w = (ctx.clip as { gym?: readonly G[] }).gym;
  // a staged prayer on the knees (pray.ts, clip.pray) likewise: on both knees the floor support, the step down a moving one
  const pr = (ctx.clip as { pray?: readonly G[] }).pray;
  const g = w?.find((x) => t >= x.t0 && t <= x.t1) ?? pr?.find((x) => t >= x.t0 && t <= x.t1);
  if (!g) return undefined;
  if (g.air.some(([a, b]) => t >= a - HOP_AIR_MARGIN_MS && t <= b + HOP_AIR_MARGIN_MS)) return 'air';
  if (g.floor.some(([a, b]) => t >= a && t <= b)) return 'floor';
  // a burpee moves through its support throughout; a deadlift's hinge down to the bar / back up from it is a controlled descent
  return g.kind === 'burpee' || g.dyn?.some(([a, b]) => t >= a && t <= b) ? 'dyn' : undefined;
}

/**
 * A staged lift's load (gym.ts, clip.gym load: a barbell off the floor in the hands): the balance point is the body's
 * and the bar's together (the bar's mass `ratio` x the body's, at the midpoint of the wrists), as a lifter balances the
 * pair over mid-foot with the hips back.
 */
function loadedCom(ctx: Ctx, s: JointSample, com: Vec3): Vec3 {
  const w = (ctx.clip as { gym?: readonly { load?: { t0: number; t1: number; ratio: number } }[] }).gym;
  const L = w?.find((x) => x.load && s.t >= x.load.t0 && s.t <= x.load.t1)?.load;
  if (!L) return com;
  const bar: Vec3 = [(s.world.l_wrist[0] + s.world.r_wrist[0]) / 2, (s.world.l_wrist[1] + s.world.r_wrist[1]) / 2, (s.world.l_wrist[2] + s.world.r_wrist[2]) / 2];
  return [(com[0] + L.ratio * bar[0]) / (1 + L.ratio), (com[1] + L.ratio * bar[1]) / (1 + L.ratio), (com[2] + L.ratio * bar[2]) / (1 + L.ratio)];
}

/** In a staged hop's flight (with a 40 ms margin: the toe leaves / meets the floor between two samples). */
const HOP_AIR_MARGIN_MS = 40;
function inHopAir(h: { air: readonly (readonly [number, number])[] }, t: number): boolean {
  return h.air.some(([a, b]) => t >= a - HOP_AIR_MARGIN_MS && t <= b + HOP_AIR_MARGIN_MS);
}

/** Inside a staged fall's balance loss (clip.falls [t0, t1]). */
function inFallDrop(ctx: Ctx, t: number): boolean {
  const falls = (ctx.clip as { falls?: readonly { t0: number; t1: number }[] }).falls;
  return !!falls?.some((f) => t >= f.t0 && t <= f.t1);
}

function beatInfo(ctx: Ctx, t: number) {
  const b = beatAt(ctx.beats, t);
  return { b, range: ctx.beats.find((r) => r.index === b) };
}

/** Extra-vocabulary legs down on both knees (poses.ts EXTRA_POSES): the knees and shins carry the body. */
const KNEES_DOWN_LEGS = new Set(['all_fours']);
/**
 * A beat whose legs are down on both knees, or that goes down onto / gets up from them (the previous beat's legs):
 * its feet lie on their tops behind the knees and swing with the shins, so they are not planted feet (feet_grounded,
 * foot_sliding skip it; balance counts the knees and hands as support). Decision beats only (a staged kneel keeps
 * its own windows).
 */
function kneesDownBeat(ctx: Ctx, range: BeatRange | undefined): boolean {
  if (!range?.decision) return false;
  // the beat's effective legs (an inactive legs part holds the stance before it, as resolvePoses does)
  const legsOf = (i: number): string | undefined => {
    for (let k = i; k >= 0; k--) {
      const d = ctx.beats.find((r) => r.index === k)?.decision;
      if (!d) return undefined;
      if (d.active?.legs !== false) return d.poses.legs;
    }
    return undefined;
  };
  return KNEES_DOWN_LEGS.has(legsOf(range.index) ?? '') || KNEES_DOWN_LEGS.has(legsOf(range.index - 1) ?? '');
}

function isAirborneBeat(ctx: Ctx, range: BeatRange | undefined): boolean {
  if (!range) return false;
  const d = range.decision;
  const airborne = [...AIRBORNE_LEG_POSES, ...(ctx.opts.airbornePoses ?? [])] as string[];
  if (d) return d.root === 'hop' || airborne.includes(d.poses.legs);
  // No decision: infer from the root leaving the ground during the beat.
  return ctx.samples.some((s) => s.t > range.t0 && s.t <= range.t1 && s.root.y - ctx.ground(s.root.x, s.root.z) > LIMITS.groundedTolM);
}

function rootMoveOf(ctx: Ctx, range: BeatRange | undefined): 'stay' | 'turn' | 'move' {
  if (!range) return 'stay';
  const d = range.decision;
  // (a staged climb's beats travel whatever the root pick: up a ladder on 'stay', say)
  if (d && !(ctx.climb && d.root === 'stay')) return d.root === 'stay' ? 'stay' : d.root.startsWith('turn') ? 'turn' : 'move';
  const inBeat = ctx.samples.filter((s) => s.t >= range.t0 && s.t <= range.t1);
  if (inBeat.length < 2) return 'stay';
  const a = inBeat[0].root;
  const moved = Math.max(...inBeat.map((s) => Math.max(Math.hypot(s.root.x - a.x, s.root.z - a.z), ctx.climb ? Math.abs(s.root.y - a.y) : 0)));
  const turned = Math.max(...inBeat.map((s) => Math.abs(s.root.yaw - a.yaw)));
  return moved > 0.1 ? 'move' : turned > 20 ? 'turn' : 'stay';
}

// ---------------- checks ----------------

export function checkFloorPenetration(ctx: Ctx): HumanoidCheckResult {
  const offenders: Offender[] = [];
  for (const s of ctx.samples) {
    for (const j of JOINTS) {
      const w = s.world[j];
      const y = w ? w[1] - ctx.ground(w[0], w[2]) : undefined;
      if (y === undefined || y >= LIMITS.floorTolM) continue;
      const { b } = beatInfo(ctx, s.t);
      offenders.push({ elementId: j, t: s.t, beat: b, value: -y, msg: (t0, t1) => `${j} is ${Math.round(-y * 100)} cm below the floor at ${t0}-${t1}ms (${beatLabel(b)})` });
    }
  }
  return result('floor_penetration', `no joint below y=${LIMITS.floorTolM} m`, offenders);
}

/** A foot standing on its ball counts as grounded on every grounded beat (HUMANOID_TOE_GROUND=0, read at call time: only on stairs, hops and staged toe windows). */
export const toeGroundOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TOE_GROUND !== '0';
export function checkFeetGrounded(ctx: Ctx): HumanoidCheckResult {
  const offenders: Offender[] = [];
  for (const s of ctx.samples) {
    const { b, range } = beatInfo(ctx, s.t);
    // in the water (swim.ts): no feet on the floor; the body must stay at the surface instead
    const water = swimAt(ctx, s.t);
    if (water !== undefined) {
      const mid = (s.world.hips[1] + s.world.neck[1]) / 2 - water;
      if (mid >= -SWIM_SURFACE.below && mid <= SWIM_SURFACE.above) continue;
      const what = mid > 0 ? 'out of the water' : 'sunk';
      offenders.push({ elementId: 'spine', t: s.t, beat: b, value: Math.abs(mid), msg: (t0, t1) => `swimming: the trunk is ${what} (${mid > 0 ? '+' : ''}${Math.round(mid * 100)} cm about the waterline) at ${t0}-${t1}ms (${beatLabel(b)})` });
      continue;
    }
    // a staged hop (hop.ts): only its flights leave the floor; a stance foot up on its toe (the take-off / landing) stands
    const hop = hopAt(ctx, s.t);
    // riding a board (board.ts): the deck is the ground; only the ollie's flight leaves it
    const ride = boardAt(ctx, s.t);
    if (ride ? inWins(ride.air, s.t) : hop ? inHopAir(hop, s.t) : isAirborneBeat(ctx, range) || inStagedFall(ctx, s) || inAcro(ctx, s.t)) continue;
    if (onRope(ctx, s.t) || flwIn(ctx, s.t, 'floor') || flwIn(ctx, s.t, 'hang') || flwIn(ctx, s.t, 'air')) continue;
    if (kneesDownBeat(ctx, range)) continue;
    const gym = gymAt(ctx, s.t);
    if (gym === 'floor' || gym === 'air') continue;
    const gr = ride ? groundAt(ctx, s.t) : flwBedGround(ctx, s.t);
    const low = Math.min(s.world.l_ankle[1] - footGround(gr, s, 'l_ankle'), s.world.r_ankle[1] - footGround(gr, s, 'r_ankle'));
    const dy = low - ctx.standAnkle;
    if (Math.abs(dy) <= LIMITS.groundedTolM) continue;
    // on a staircase / ladder a foot on its ball (the heel up, the toe on the tread) still stands on it
    // and anywhere else: a foot on its ball (tiptoe, the sneak's ball-of-foot gait, a dance on the balls of the feet)
    // stands on its toe; only both toes off the floor float (docs/gen-bench.md "Arm paths"; HUMANOID_TOE_GROUND=0: only
    // the contexts above, as before)
    if ((ctx.climb || hop || gym === 'dyn' || flwIn(ctx, s.t, 'dyn') || flwIn(ctx, s.t, 'toe') || toeGroundOn()) && dy > 0 && toeOnGround(ctx, s)) continue;
    const what = dy > 0 ? 'floating' : 'sinking';
    offenders.push({
      elementId: 'legs',
      t: s.t,
      beat: b,
      value: Math.abs(dy),
      msg: (t0, t1) => `legs: both feet ${what} (${dy > 0 ? '+' : ''}${Math.round(dy * 100)} cm vs standing ankle height) at ${t0}-${t1}ms (${beatLabel(b)}, not an airborne pose)`,
    });
  }
  return result('feet_grounded', `lower ankle within ${LIMITS.groundedTolM * 100} cm of standing height on grounded beats`, offenders);
}

export function checkFootSliding(ctx: Ctx): HumanoidCheckResult {
  const offenders: Offender[] = [];
  for (const a of ANKLES) {
    let anchor: Vec3 | undefined;
    let anchorBeat = -2;
    let anchorKey = 'floor';
    let prev: JointSample | undefined;
    for (const s of ctx.samples) {
      const { b, range } = beatInfo(ctx, s.t);
      const move = rootMoveOf(ctx, range);
      // riding a board (board.ts): a foot on a deck is judged in the deck's frame (it rides along with it); its speed
      // too (the previous sample taken into the deck's frame at its own time)
      const ride = boardAt(ctx, s.t);
      const fr = ride ? slideFrame(ctx, s.t, s.world[a]) : { key: 'floor', p: s.world[a] };
      const p = fr.p;
      const pv = ride && prev ? slideFrame(ctx, prev.t, prev.world[a]) : undefined;
      // Travelling beats are checked too: a walk plants each stance foot while the root moves on (gait.ts), so a
      // planted ankle must stay put whatever the root does. There a low ankle only counts as planted while it is
      // slow (< swingSpeedMs): real shuffling walks (sad, old) swing the foot within 2 cm of the floor.
      const dt = prev ? (s.t - prev.t) / 1000 : 0;
      const hs = prev && dt > 0 ? (ride ? (pv && pv.key === fr.key ? hdist(p, pv.p) / dt : Infinity) : hdist(p, prev.world[a]) / dt) : 0;
      prev = s;
      const hop = hopAt(ctx, s.t);
      const planted = p[1] - footGround(ride ? groundAt(ctx, s.t) : flwBedGround(ctx, s.t), s, a) <= ctx.standAnkle + LIMITS.plantedTolM && (ride ? !inWins(ride.air, s.t) : hop ? !inHopAir(hop, s.t) : !isAirborneBeat(ctx, range)) && (move !== 'move' || hs < LIMITS.swingSpeedMs) && !inStagedFall(ctx, s) && !inAcro(ctx, s.t) && swimAt(ctx, s.t) === undefined && !['floor', 'air'].includes(gymAt(ctx, s.t) ?? '') && !onRope(ctx, s.t) && !flwIn(ctx, s.t, 'floor') && !flwIn(ctx, s.t, 'hang') && !flowSlide(ctx, s.t, a) && !(ride && bladeGlide(ctx, s.t, a)) && !kneesDownBeat(ctx, range);
      if (!planted || b !== anchorBeat || fr.key !== anchorKey) {
        anchor = planted ? p : undefined;
        anchorBeat = b;
        anchorKey = fr.key;
        continue;
      }
      if (!anchor) {
        anchor = p;
        continue;
      }
      const drift = hdist(p, anchor);
      const tol = move === 'turn' ? LIMITS.footSlideTurnM : move === 'move' ? LIMITS.footSlideMoveM : LIMITS.footSlideM;
      if (drift > tol) {
        offenders.push({
          elementId: a,
          t: s.t,
          beat: b,
          value: drift,
          msg: (t0, t1) => `${footName(a)} (${a}) slides ${Math.round(drift * 100)} cm while planted at ${t0}-${t1}ms (${beatLabel(b)}, root ${move})`,
        });
      }
    }
  }
  return result('foot_sliding', `planted feet drift < ${LIMITS.footSlideM * 100} cm (turns < ${LIMITS.footSlideTurnM * 100} cm, walks < ${LIMITS.footSlideMoveM * 100} cm)`, offenders);
}

export function checkLimbThroughBody(ctx: Ctx): HumanoidCheckResult {
  const touch = new Set<string>([...TOUCH_POSES, ...(ctx.opts.touchPoses ?? [])]);
  const offenders: Offender[] = [];
  const arms: Array<{ part: BodyPart; joints: JointName[] }> = [
    { part: 'left_arm', joints: ['l_elbow', 'l_wrist'] },
    { part: 'right_arm', joints: ['r_elbow', 'r_wrist'] },
  ];
  for (const s of ctx.samples) {
    const { b, range } = beatInfo(ctx, s.t);
    const prev = ctx.beats[ctx.beats.findIndex((r) => r === range) - 1];
    // Torso capsule: hips -> a bit above the chest joint (toward the neck) so the upper chest is covered.
    const hipsY = s.world.hips;
    const chest = add(s.world.chest, scale(sub(s.world.neck, s.world.chest), LIMITS.torsoTopToNeck));
    // Head sphere: centered above the head joint (skull base) along neck->head.
    const nh = sub(s.world.head, s.world.neck);
    const nhLen = Math.hypot(...nh) || 1;
    const headC = add(s.world.head, scale(nh, LIMITS.headCenterAboveM / nhLen));
    for (const arm of arms) {
      // Intentional contact poses (this beat, or the beat we are transitioning out of).
      if ([range, prev].some((r) => r?.decision && touch.has(r.decision.poses[arm.part]))) continue;
      for (const j of arm.joints) {
        const p = s.world[j];
        const dTorso = LIMITS.torsoRadiusM - distToSegment(p, hipsY, chest);
        const dHead = LIMITS.headRadiusM - Math.sqrt((p[0] - headC[0]) ** 2 + (p[1] - headC[1]) ** 2 + (p[2] - headC[2]) ** 2);
        const [depth, where] = dTorso >= dHead ? [dTorso, 'torso'] : [dHead, 'head'];
        if (depth <= LIMITS.penetrationTolM) continue;
        offenders.push({
          elementId: j,
          t: s.t,
          beat: b,
          value: depth,
          msg: (t0, t1) => `${arm.part} ${j} passes ${Math.round(depth * 100)} cm into the ${where} at ${t0}-${t1}ms (${beatLabel(b)}${range?.decision ? `, pose ${range.decision.poses[arm.part]}` : ''})`,
        });
      }
    }
  }
  return result('limb_through_body', `wrists/elbows stay outside the torso capsule (r=${LIMITS.torsoRadiusM}) and head sphere (r=${LIMITS.headRadiusM}) beyond ${LIMITS.penetrationTolM * 100} cm`, offenders);
}

/** Wrists and ankles are end effectors (retargeted mocap is noisy there); the sampler still projects them. */
const ANATOMY_SKIP = /_(wrist|ankle)$/;

/**
 * Anatomy (docs/anatomy.md): every sampled frame, BEFORE the sampler's projection, must be a pose a human body can
 * make (swing cones, axial twist, hinges, trunk / neck ranges), and the compile must not have had to project a key
 * far (the decision asked for an impossible pose: a twirl that needs a 360-degree upper-arm twist, a knee bent
 * sideways). Names the joint, the violation and the time.
 */
export function checkAnatomy(ctx: Ctx): HumanoidCheckResult {
  const offenders: Offender[] = [];
  const rec = (ctx.clip as { anatomy?: AnatomyRecord }).anatomy;
  if (rec?.worst && rec.worst.excess > LIMITS.anatomyIntentTolDeg && !ANATOMY_SKIP.test(rec.worst.joint)) {
    const w = rec.worst;
    const b = beatAt(ctx.beats, w.tMs);
    offenders.push({ elementId: w.joint, t: w.tMs, beat: b, value: w.excess, msg: (t0) => `the decision asks for an impossible pose at ${t0}ms (${beatLabel(b)}): ${w.msg}; compiled with the nearest feasible pose` });
  }
  const streak = new Map<string, number>();
  for (const s of ctx.samples) {
    let raw;
    try { raw = sampleClip(ctx.clip, s.t, { anatomy: false }).joints; } catch { continue; }
    const vs = jointViolations(raw, LIMITS.anatomyFrameTolDeg).filter((v) => !ANATOMY_SKIP.test(v.joint));
    const seen = new Set<string>();
    for (const v of vs) {
      const id = `${v.joint}.${v.kind}`;
      seen.add(id);
      const n = (streak.get(id) ?? 0) + 1;
      streak.set(id, n);
      if (n < 2) continue;
      const { b } = beatInfo(ctx, s.t);
      offenders.push({ elementId: v.joint, t: s.t, beat: b, value: v.excess, msg: (t0, t1) => `${v.msg} at ${t0}-${t1}ms (${beatLabel(b)}): no human body can make this pose` });
    }
    for (const id of [...streak.keys()]) if (!seen.has(id)) streak.delete(id);
  }
  return result('anatomically_impossible', `every frame within human joint ranges (swing cones, axial twist, hinges, trunk / neck), tolerance ${LIMITS.anatomyFrameTolDeg} deg`, offenders);
}

const LOW_CONTACT_JOINTS: JointName[] = ['hips', 'l_hip', 'r_hip', 'l_knee', 'r_knee', 'l_wrist', 'r_wrist', 'l_elbow', 'r_elbow'];

/** Support points on the floor (xz) for a sample: footprints of planted feet + any low joint. */
export function supportPoints(s: JointSample, standAnkle: number, ground: (x: number, z: number, y?: number) => number = () => 0): { feet: P2[]; other: P2[] } {
  const f = forwardOf(s.root.yaw);
  const feet: P2[] = [];
  const other: P2[] = [];
  for (const a of ANKLES) {
    const p = s.world[a];
    if (p[1] - footGround(ground, s, a) > standAnkle + LIMITS.groundedTolM) continue;
    feet.push([p[0] - f[0] * LIMITS.heelM, p[2] - f[2] * LIMITS.heelM], [p[0] + f[0] * LIMITS.toeM, p[2] + f[2] * LIMITS.toeM]);
  }
  for (const j of LOW_CONTACT_JOINTS) {
    const p = s.world[j];
    if (p[1] - ground(p[0], p[2], p[1]) < LIMITS.contactHeightM) other.push([p[0], p[2]]);
  }
  return { feet, other };
}

/** Seat props the pelvis never rests on: a staircase / ladder, tool.ts's wall, paint and soil pile, swim.ts's pool, chores.ts's sink, board, counter and plants, handtool.ts's workbench, prep.ts's kitchen counter, board.ts's boards, fishbow.ts's pond and target, jugyoga.ts's coat stand, fencebowl.ts's bowling lane and rope, floorwall.ts's beams, bar, climbing wall and breaking mat, walkstyle.ts's tightrope and catwalk, celebrate.ts's grass pitch and limbo bar, workout.ts's pull-up rig and trampoline, craft.ts's cooker, easel and pool table, mount.ts's car, horse and roping pen (the car's seat and the saddle hold the pelvis through the board window's rideSupport instead). */
const NOT_SITTABLE = new Set(['stairs', 'ladder', 'wall', 'paint', 'pile', 'pool', 'hopscotch', 'sink', 'ironing', 'laundry', 'plants', 'workbench', 'kitchen', 'skateboard', 'skis', 'surfboard', 'snowboard', 'bicycle', 'kayak', 'canoe', 'iceskates', 'pond', 'archery_target', 'coatstand', 'bowling_lane', 'rope', 'volleyball_net', 'cricket_pitch', 'hockey_goal', 'laser_beams', 'crawl_bar', 'climb_wall', 'break_mat', 'tightrope', 'catwalk', 'grass_pitch', 'limbo_bar', 'car', 'horse', 'roping', 'cooktop', 'easel', 'pool_table']);
/** A staged seat (chair.ts, clip.seats) the pelvis rests on: its footprint corners support the body. */
function seatSupport(clip: HumanoidClip, s: JointSample): P2[] {
  const seats = (clip as { seats?: readonly { kind: string; x: number; z: number; yaw: number; h: number; t0: number; t1: number }[] }).seats;
  if (!seats) return [];
  for (const st of seats) {
    if (NOT_SITTABLE.has(st.kind)) continue;
    if (s.t < st.t0 || (st.t1 >= 0 && s.t > st.t1)) continue;
    // the pelvis underside (0.135 m below the hips joint) within 4 cm of the seat top
    if (Math.abs(s.world.hips[1] - 0.135 - st.h) > 0.04) continue;
    const W = st.kind === 'bench' ? 1.3 : 0.46, D = st.kind === 'bench' ? 0.4 : 0.44, c = Math.cos(st.yaw), n = Math.sin(st.yaw);
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [st.x + (a * W) / 2 * c + (b * D) / 2 * n, st.z - (a * W) / 2 * n + (b * D) / 2 * c] as P2);
  }
  return [];
}

/** A foot's toe within groundedTolM of the tread / rung under it (the sampled pose's foot rotation). */
function toeOnGround(ctx: Ctx, s: JointSample): boolean {
  const smp = sampleClip(ctx.clip, s.t);
  const f = fkFull(smp.joints, smp.root);
  return (['l', 'r'] as const).some((side) => {
    // the foot's orientation from the clip, its position from the judged sample (a trace that is not the clip's own)
    const a = s.world[`${side}_ankle`];
    const p = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${side}_ankle`]).add(new Vector3(a[0], a[1], a[2]));
    return Math.abs(p.y - ctx.ground(p.x, p.z, p.y)) <= LIMITS.groundedTolM;
  });
}

/** At a staged wall (tool.ts's roller): a foot up on its ball (the heel lifted at the top of a stroke) bears weight on its toe. */
function toeSupport(ctx: Ctx, s: JointSample, feet: P2[]): P2[] {
  const seats = (ctx.clip as { seats?: readonly { kind: string }[] }).seats;
  if (!seats?.some((x) => x.kind === 'wall')) return [];
  const smp = sampleClip(ctx.clip, s.t);
  const f = fkFull(smp.joints, smp.root);
  const out: P2[] = [];
  for (const side of ['l', 'r'] as const) {
    const p = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    if (Math.abs(p.y - ctx.ground(p.x, p.z, p.y)) <= LIMITS.groundedTolM) out.push([p.x, p.z]);
  }
  return feet.length >= 4 ? [] : out;
}

/** The toes of the feet whose toe is on the floor (the clip's foot rotation, the judged sample's ankle). */
function toePoints(ctx: Ctx, s: JointSample): P2[] {
  const smp = sampleClip(ctx.clip, s.t);
  const f = fkFull(smp.joints, smp.root);
  const out: P2[] = [];
  for (const side of ['l', 'r'] as const) {
    const a = s.world[`${side}_ankle`];
    const p = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${side}_ankle`]).add(new Vector3(a[0], a[1], a[2]));
    if (Math.abs(p.y - ctx.ground(p.x, p.z, p.y)) <= LIMITS.groundedTolM) out.push([p.x, p.z]);
  }
  return out;
}

/** Up a staged ladder (stairs.ts, clip.seats 'ladder'): the hands on the rungs hold the body, not the feet's polygon. */
function onLadder(ctx: Ctx, s: JointSample): boolean {
  const seats = (ctx.clip as { seats?: readonly { kind: string }[] }).seats;
  return !!seats?.some((x) => x.kind === 'ladder') && Math.max(s.world.l_ankle[1], s.world.r_ankle[1]) > 0.2;
}

export function checkBalance(ctx: Ctx): HumanoidCheckResult {
  const offenders: Offender[] = [];
  for (const s of ctx.samples) {
    const { b, range } = beatInfo(ctx, s.t);
    // a staged hop / skip (hop.ts) moves over its support (skipped, as a walk); a held one-leg balance is checked
    const hop = hopAt(ctx, s.t);
    // riding a board (board.ts): checked on the deck, except where the body moves over its support (dyn) or flies (air)
    const ride = boardAt(ctx, s.t);
    if (ride ? inWins(ride.dyn, s.t) || inWins(ride.air, s.t) : hop ? hop.dyn : isAirborneBeat(ctx, range) || rootMoveOf(ctx, range) === 'move' || inStagedFall(ctx, s) || onLadder(ctx, s) || inAcroDyn(ctx, s.t) || swimAt(ctx, s.t) !== undefined) continue;
    if (gymAt(ctx, s.t) || onRope(ctx, s.t) || flwIn(ctx, s.t, 'hang') || flwIn(ctx, s.t, 'dyn')) continue;
    const { feet, other } = supportPoints(s, ctx.standAnkle, ride ? groundAt(ctx, s.t) : flwBedGround(ctx, s.t));
    other.push(...seatSupport(ctx.clip, s), ...toeSupport(ctx, s, feet), ...(ride ? rideSupport(ctx, s.t) : []), ...flwFloorSupport(ctx, s), ...flwToeSupport(ctx, s));
    // going down to / up from all fours: a foot on its toes bears weight (the heel up)
    if (kneesDownBeat(ctx, range)) other.push(...toePoints(ctx, s));
    // in a staged acrobatic move a foot lying on its top / side (the back leg of a split) bears weight too
    if (inAcro(ctx, s.t)) for (const a of ANKLES) { const p = s.world[a]; if (p[1] - ctx.ground(p[0], p[2], p[1]) < LIMITS.contactHeightM) other.push([p[0], p[2]]); }
    const pts = [...feet, ...other];
    if (pts.length === 0) continue; // floating: feet_grounded reports it
    if (s.world.hips[1] < LIMITS.balanceLowHipsM && other.length === 0) continue; // controlled descent into a sit/kneel
    const com = loadedCom(ctx, s, centerOfMass(s));
    const out = distToHull([com[0], com[2]], pts);
    if (out <= LIMITS.balanceMarginM) continue;
    const f = forwardOf(s.root.yaw);
    const center = pts.reduce<P2>((acc, p) => [acc[0] + p[0] / pts.length, acc[1] + p[1] / pts.length], [0, 0]);
    const fwd = (com[0] - center[0]) * f[0] + (com[2] - center[1]) * f[2];
    const dir = Math.abs(fwd) > out * 0.5 ? (fwd > 0 ? 'forward' : 'backward') : 'sideways';
    offenders.push({
      elementId: 'spine',
      t: s.t,
      beat: b,
      value: out,
      msg: (t0, t1) => `center of mass ${Math.round(out * 100)} cm ${dir} outside the support area at ${t0}-${t1}ms (${beatLabel(b)}${range?.decision ? `, spine ${range.decision.poses.spine}, legs ${range.decision.poses.legs}` : ''})`,
    });
  }
  return result('balance', `floor-projected CoM within ${LIMITS.balanceMarginM * 100} cm of the support polygon when grounded`, offenders);
}

export function checkBoneLengths(ctx: Ctx): HumanoidCheckResult {
  const first = ctx.samples[0];
  const offenders: Offender[] = [];
  if (!first) return { name: 'bone_length_stability', pass: false, detail: 'trace has no samples' };
  const ref = BONES.map(([a, c]) => Math.hypot(...sub(first.world[c], first.world[a])));
  for (const s of ctx.samples) {
    const { b } = beatInfo(ctx, s.t);
    BONES.forEach(([a, c], i) => {
      const l = Math.hypot(...sub(s.world[c], s.world[a]));
      const d = Math.abs(l - ref[i]);
      if (d > LIMITS.boneLenTolM) {
        offenders.push({ elementId: c, t: s.t, beat: b, value: d, msg: (t0, t1) => `bone ${a}->${c} length ${r3(l)} m vs ${r3(ref[i])} m at t=0 at ${t0}-${t1}ms (broken FK)` });
      }
    });
  }
  return result('bone_length_stability', `all ${BONES.length} segment lengths within ${LIMITS.boneLenTolM * 100} cm of t=0`, offenders);
}

/**
 * A mount's travel between two samples (mount.ts, docs/mount.md: a car, a horse; inside its board window): the vehicle's
 * own displacement, taken off the joints' before they are judged for pops and jerks (a rider moves with the car /
 * the horse at 6-9 m/s without popping); else undefined (every other clip is judged as before).
 */
function mountShift(ctx: Ctx, t0: number, t1: number): Vec3 | undefined {
  const b = boardSeatOf(ctx);
  if (!b || (b.kind !== 'car' && b.kind !== 'horse') || !b.paths[0] || !boardAt(ctx, t0) || !boardAt(ctx, t1)) return undefined;
  const p = boardPoseAt(b.paths[0], t0), q = boardPoseAt(b.paths[0], t1);
  return [q.x - p.x, 0, q.z - p.z];
}

export function checkSmoothness(ctx: Ctx): HumanoidCheckResult {
  const S = ctx.samples;
  const offenders: Offender[] = [];
  const dts = S.slice(1).map((s, i) => s.t - S[i].t).filter((d) => d > 0).sort((a, b) => a - b);
  const medianDt = dts.length ? dts[Math.floor(dts.length / 2)] : 0;
  const dense = medianDt > 0 && medianDt <= (1000 / LIMITS.samplesPerSec) * 1.2;
  for (let i = 1; i < S.length; i++) {
    const a = S[i - 1];
    const s = S[i];
    const dt = (s.t - a.t) / 1000;
    if (dt <= 0) continue;
    const { b } = beatInfo(ctx, s.t);
    const acroDyn = inAcroDyn(ctx, s.t) || flwIn(ctx, s.t, 'dyn');
    const swingFast = !acroDyn && inSwingFast(ctx, s.t);
    const swLim = swingFast ? swingFastLimits(ctx, s.t) : undefined;
    const running = !acroDyn && !swingFast && inRun(ctx, s.t);
    const speed = acroDyn ? LIMITS.acroJointSpeed : swLim ? swLim.speed : running ? LIMITS.runJointSpeed : inFallDrop(ctx, s.t) || flwIn(ctx, s.t, 'drop') ? LIMITS.fallJointSpeed : LIMITS.maxJointSpeed;
    const msh = mountShift(ctx, a.t, s.t);
    for (const j of JOINTS) {
      const d = Math.hypot(...(msh ? sub(sub(s.world[j], a.world[j]), msh) : sub(s.world[j], a.world[j])));
      const lim = Math.max(LIMITS.popFloorM, speed * dt);
      if (d > lim) offenders.push({ elementId: j, t: s.t, beat: b, value: d / lim, msg: (t0, t1) => `${j} pops ${Math.round(d * 100)} cm in ${Math.round(dt * 1000)} ms (${r2(d / dt)} m/s > ${speed}) at ${t0}-${t1}ms (${beatLabel(b)})` });
    }
    for (const [p, c] of BONES) {
      const ang = angleDeg(sub(a.world[c], a.world[p]), sub(s.world[c], s.world[p]));
      const lim = (acroDyn ? LIMITS.acroBoneDegPerSec : swLim ? swLim.bone : LIMITS.maxBoneDegPerSec) * dt;
      if (ang > lim && ang > 10) offenders.push({ elementId: c, t: s.t, beat: b, value: ang / lim, msg: (t0, t1) => `bone ${p}->${c} snaps ${Math.round(ang)}° in ${Math.round(dt * 1000)} ms at ${t0}-${t1}ms (${beatLabel(b)})` });
    }
    let dyaw = Math.abs(s.root.yaw - a.root.yaw) % 360;
    if (dyaw > 180) dyaw = 360 - dyaw;
    if (dyaw > LIMITS.maxYawDegPerSec * dt && dyaw > 10) offenders.push({ elementId: 'root', t: s.t, beat: b, value: dyaw, msg: (t0, t1) => `root yaw snaps ${Math.round(dyaw)}° at ${t0}-${t1}ms (${beatLabel(b)})` });
    if (dense && i + 1 < S.length) {
      const n = S[i + 1];
      const dt2 = (n.t - s.t) / 1000;
      if (dt2 > 0) {
        const msh2 = mountShift(ctx, s.t, n.t);
        for (const j of JOINTS) {
          const v1 = scale(msh ? sub(sub(s.world[j], a.world[j]), msh) : sub(s.world[j], a.world[j]), 1 / dt);
          const v2 = scale(msh2 ? sub(sub(n.world[j], s.world[j]), msh2) : sub(n.world[j], s.world[j]), 1 / dt2);
          const acc = Math.hypot(...sub(v2, v1)) / ((dt + dt2) / 2);
          const amax = acroDyn ? LIMITS.acroAccel : swingFast ? LIMITS.swingAccel : running ? LIMITS.runAccel : LIMITS.maxAccel;
          if (acc > amax) offenders.push({ elementId: j, t: s.t, beat: b, value: acc / amax, msg: (t0, t1) => `${j} jerks (accel ${Math.round(acc)} m/s² > ${amax}) at ${t0}-${t1}ms (${beatLabel(b)})` });
        }
      }
    }
  }
  const r = result('smoothness', `no pops (> ${LIMITS.maxJointSpeed} m/s, > ${LIMITS.maxBoneDegPerSec}°/s)${dense ? ` or jerk spikes (> ${LIMITS.maxAccel} m/s²)` : ''}`, offenders);
  if (!dense && S.length > 1) r.detail += ` [trace is sparse (median ${Math.round(medianDt)} ms between samples); sample >= ${LIMITS.samplesPerSec}/s for jerk detection]`;
  return r;
}

/** Samples re-taken without the clip's idle layer (unchanged when the clip has none). */
function withoutIdle(clip: HumanoidClip, samples: JointSample[], ctx?: Ctx): JointSample[] {
  if (!((clip as LaggedClip).idle?.strength! > 0)) return samples;
  // (fast: one idle-free copy per check run, so its per-clip caches, the secondary-motion table above all, are built
  // once instead of once per beat; the samples are the same)
  const plain = ctx && checkFastOn() ? (ctx.plain ??= { ...clip, idle: undefined } as LaggedClip) : { ...clip, idle: undefined } as LaggedClip;
  return samples.map((s) => {
    const p = sampleClip(plain, s.t);
    return { t: s.t, world: fk(p.joints, p.root), root: p.root };
  });
}

export function checkTiming(ctx: Ctx): HumanoidCheckResult {
  const offenders: Offender[] = [];
  const { clip } = ctx;
  if (clip.durationMs > LIMITS.maxTotalMs) {
    offenders.push({ elementId: 'clip', t: clip.durationMs, beat: -1, value: 1e9, msg: () => `clip is ${clip.durationMs} ms, longer than ${LIMITS.maxTotalMs} ms` });
  }
  for (const r of ctx.beats) {
    const dur = r.t1 - r.t0;
    if (dur < LIMITS.minBeatMs) {
      offenders.push({ elementId: `beat_${r.index}`, t: r.t0, beat: r.index, value: LIMITS.minBeatMs - dur, msg: () => `beat ${r.index} lasts ${Math.round(dur)} ms (< ${LIMITS.minBeatMs} ms) at ${Math.round(r.t0)}-${Math.round(r.t1)}ms` });
      continue;
    }
    // Movement during the beat: max joint displacement vs the beat's start, or rotation change between keys.
    // The idle layer (idle.ts) is ambient motion, not the beat's action: judge liveness on the key motion only.
    const inBeat = withoutIdle(ctx.clip, ctx.samples.filter((s) => s.t >= r.t0 && s.t <= r.t1), ctx);
    let maxM = 0;
    if (inBeat.length) {
      const s0 = inBeat[0];
      for (const s of inBeat) for (const j of JOINTS) maxM = Math.max(maxM, Math.hypot(...sub(s.world[j], s0.world[j])));
    }
    const keys = clip.keys.filter((k) => k.tMs >= r.t0 && k.tMs <= r.t1);
    const prevKey = [...clip.keys].reverse().find((k) => k.tMs <= r.t0) ?? clip.keys[0];
    let maxDeg = 0;
    if (prevKey) {
      for (const k of keys) {
        for (const j of JOINTS) {
          const e0 = prevKey.joints[j] ?? [0, 0, 0];
          const e1 = k.joints[j] ?? [0, 0, 0];
          for (let c = 0; c < 3; c++) maxDeg = Math.max(maxDeg, Math.abs(e1[c] - e0[c]));
        }
        maxDeg = Math.max(maxDeg, Math.abs(k.root.yaw - prevKey.root.yaw));
      }
    }
    if (maxM <= LIMITS.deadBeatM && maxDeg <= LIMITS.deadBeatDeg) {
      offenders.push({
        elementId: `beat_${r.index}`,
        t: r.t0,
        beat: r.index,
        value: 1,
        msg: () => `beat ${r.index}${r.phrase ? ` ("${r.phrase}")` : ''} is dead: max joint move ${Math.round(maxM * 100)} cm, max rotation ${Math.round(maxDeg)}° at ${Math.round(r.t0)}-${Math.round(r.t1)}ms`,
      });
    }
  }
  return result('timing', `${ctx.beats.length} beats each >= ${LIMITS.minBeatMs} ms and moving (> ${LIMITS.deadBeatM * 100} cm or > ${LIMITS.deadBeatDeg}°), total ${clip.durationMs} ms <= ${LIMITS.maxTotalMs} ms`, offenders);
}

/** Runs every Tier 1 check. `trace` should be sampled at >= 30/s (see recommendedSampleCount). */
export function runHumanoidChecks(clip: HumanoidClip, trace: JointTrace, decision?: SequenceDecision, opts: CheckOptions = {}): HumanoidCheckResult[] {
  const samples = normalizeTrace(trace, clip).samples;
  const beats = beatRanges(clip, decision);
  const first = samples[0];
  // a clip that opens on the floor (a staged get-up, fall.ts) stands on flat feet later: the flat-foot ankle height
  const ground = groundOf(clip);
  const standAnkle = first ? (first.world.hips[1] - ground(first.world.hips[0], first.world.hips[2], first.world.hips[1]) < 0.6 ? ANKLE_HEIGHT : Math.min(first.world.l_ankle[1] - footGround(ground, first, 'l_ankle'), first.world.r_ankle[1] - footGround(ground, first, 'r_ankle'))) : 0;
  const ctx: Ctx = { clip, samples, beats, standAnkle, opts, ground, climb: hasTerrain((clip as { seats?: SeatLike[] }).seats) };
  // a ride that starts on its board (board.ts: skis, a surfboard): the standing ankle height over the deck
  if (first && boardAt(ctx, first.t)) { const gr = groundAt(ctx, first.t); ctx.standAnkle = Math.min(first.world.l_ankle[1] - footGround(gr, first, 'l_ankle'), first.world.r_ankle[1] - footGround(gr, first, 'r_ankle')); }
  if (!first) return [{ name: 'bone_length_stability', pass: false, detail: 'trace has no samples' }];
  const all: [string, (c: Ctx) => HumanoidCheckResult][] = [
    ['floor_penetration', checkFloorPenetration],
    ['feet_grounded', checkFeetGrounded],
    ['foot_sliding', checkFootSliding],
    ['limb_through_body', checkLimbThroughBody],
    ['balance', checkBalance],
    ['bone_length_stability', checkBoneLengths],
    ['anatomically_impossible', checkAnatomy],
    ['smoothness', checkSmoothness],
    ['timing', checkTiming],
  ];
  return all.filter(([name]) => !opts.only || opts.only.includes(name)).map(([, check]) => check(ctx));
}
