// Falls and getting up (docs/fall.md): a prompt that falls ("fall down and get back up", "trip and fall", "faint",
// "slip on a banana peel", "fall backward onto the floor") or gets up off the floor ("get up off the floor") plays a
// staged fall / get-up instead of the beats' picks.
//
// Why: the library has no lying, all-fours or falling pose: its only floor legs are 'sit' (floor sit), 'squat',
// 'crouch' and the kneels. The router composed a fall from those over lean / reach arm picks, so it played as a
// controlled descent into a squat / crouch / kneel / floor sit at the beat transition speed (audit 2026-12-23,
// s2801-s2803 and s3001-s3006: no stumble or slip, nothing tips, no hands catching, no impact), the get-up was a
// blend to 'stand', and "get up off the floor" started standing (the clip always starts from rest).
//
// The staging works on a parameter model of the body (the pelvis position, height and orientation, the trunk / neck
// angles, each leg planted on a foot contact (gait.solveLeg) or aimed at knee / ankle points (chair.aimLeg), each arm
// on a hand target (floorreach.solveArm) or a direction pose), keyed states between which every frame is solved: a
// planted foot or hand stays where it is, and the body is grounded on its own surface (pelvis, back, chest, knees,
// hands, head: the compiler's ground contacts are only feet / knees / seat). The fall itself is a balance loss: the
// stumble step / slip / buckle, then the body drops on a gravity curve (the pelvis reaches ~2-3 m/s, a controlled sit
// ~0.6) with the protective arms reaching first, the contacts land in order (knees then hands, or seat then hands
// behind), a short absorb, the settle on the floor. The get-up goes through the phases a person uses: prone -> hands
// beside the chest -> push to all fours -> half kneel -> stand; lying on the back -> sit up -> turn onto hands and
// knees -> half kneel -> stand. Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName, Tempo } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, OFFSETS, eulerToQuat, fkFull, groundOffset, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ankleFrom, solveLeg } from './gait.js';
import { solveArm, type HandTarget } from './floorreach.js';
import { leftArm, mirrorEuler, mirrorJoints } from './poses.js';
import { aimLeg } from './chair.js';
import { projectFeasible } from './anatomy/feasible.js';

/** false = the old behaviour (the beats' picks: squat / crouch / kneel / floor sit; env HUMANOID_FALL=0). */
export const FALL_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_FALL !== '0' };

export type FallKind = 'forward' | 'backward' | 'faint';
/** Where the body comes to rest on the floor. */
export type FloorPose = 'prone' | 'supine' | 'sit' | 'fours';
export interface FallBeat {
  beatIndex: number;
  /** lead: loses balance (stumble / slip / sway); fall: goes down; floor: stays down; rise: gets up. */
  role: 'lead' | 'fall' | 'floor' | 'rise';
  /** A fall beat whose own words also get up. */
  alsoRise?: boolean;
  budgetMs?: number;
  tempo?: Tempo | string;
}
export interface FallRun {
  beats: FallBeat[];
  kind: FallKind;
  /** The floor pose the fall settles in (or the run starts in). */
  settle: FloorPose;
  /** The run starts on the floor (no fall: "get up off the floor"); the clip opens in `settle`. */
  startsDown: boolean;
  /** A backward slip (one foot shoots out) rather than a topple. */
  slip?: boolean;
}

// ---------- words ----------
const NOT_FALL = /\bfall(?:s|ing)? (?:asleep|in love|apart|for\b|behind|in line|into (?:place|line|step)|silent|quiet|short|flat (?:on (?:its|their) face )?(?:as a joke|joke)|to (?:pieces|bits))|\bfell (?:asleep|in love|apart|silent|behind)\b|\b(?:leaves?|snow|rain|night|darkness|stars?|curtain|prices?|tears?)\s+(?:\w+ )?fall\w*|\bfalling (?:leaves|snow|rain|stars?)\b|\bwaterfall\b|\b(?:fall(?:s|ing)?|fell|collaps(?:e|es|ing|ed)|flops?|slumps?) (?:back |down )?(?:into|onto|on to|in|on) (?:a |the |his |her |their |your )?(?:chair|seat|sofa|couch|bed|armchair|bench|stool)\b|\bfall(?:s|ing)? (?:down )?to (?:his |her |their |your |the |one |both )?knees?\b|\bfell (?:down )?to (?:his |her |their |your |the |one |both )?knees?\b|\broad ?trip\b|\btrip to\b|\bfaint(?:ly)? (?:smile|nod|wave|glow|sound|light|shrug|grin|trace|hint|line|voice|laugh)|\b(?:a|very|too|so|feel|feels|feeling|felt)\s+faint\b/g;
const FALL_V = /\bfall(?:s|ing)?\b|\bfell\b|\bfalls? (?:over|down|backward|forward)|\btopples?\b|\btoppling\b|\btumbles?\b|\bcrash(?:es)? (?:down|to the (?:floor|ground))|\bknocked (?:down|over|out)\b|\bwipe ?out\b|\bface ?plants?\b/;
const FAINT_V = /\bfaint(?:s|ed|ing)?\b|\bpass(?:es|ed|ing)? out\b|\bcollaps\w*|\bswoon\w*|\bkeel(?:s|ed|ing)? over\b|\bcrumpl\w*|\bblack(?:s|ed|ing)? out\b/;
const TRIP_V = /\btrip(?:s|ped|ping)?\b|\bstumbl\w*/;
const SLIP_V = /\bslip(?:s|ped|ping)?\b|\bbanana\b|\bskid\w*|\bon (?:the )?ice\b|\bwet floor\b/;
const RECOVER = /\bcatch(?:es)? (?:him|her|them|your|my)sel(?:f|ves)\b|\bcatch(?:es|ing)? (?:his |her |their |your )?balance\b|\brecover\w*|\bregain\w*|\bwithout falling\b|\bdoesn'?t fall\b|\bnearly falls?\b|\balmost falls?\b/;
/** Getting up off the floor without a fall in the prompt. */
const GETUP_FLOOR = /\b(?:get|gets|getting|stand|stands|standing|push|pushes|pushing|climb|climbs|rise|rises|rising)\b[^.;]{0,30}\b(?:off|from|up from) (?:the |a )?(?:floor|ground|mat|lying|bed|his back|her back|their back|your back|the stomach)\b|\bfrom lying\b|\bget up from (?:a )?(?:lying|prone|supine)\b|\b(?:lying|lies|sitting|sits) on the (?:floor|ground)\b[^.;]{0,30}\b(?:gets?|stands?) up\b/;

/** The prompt falls (or gets up off the floor). */
export function namesFall(prompt: string): boolean {
  const s = prompt.toLowerCase().replace(NOT_FALL, ' ');
  if (GETUP_FLOOR.test(s)) return true;
  if (FAINT_V.test(s) || FALL_V.test(s)) return !RECOVER.test(s) || /\band (?:then )?falls?\b|\bfalls? (?:down|over)\b/.test(s);
  // a slip on a banana peel / ice is a fall; a trip / a slip otherwise only with a fall word (a stumble is caught)
  if (/\bbanana\b|\bslip(?:s|ped|ping)? on (?:the )?ice\b/.test(s)) return !RECOVER.test(s);
  return false;
}

export function fallKindOf(text: string): { kind: FallKind; slip: boolean } {
  const s = text.toLowerCase().replace(NOT_FALL, ' ');
  if (FAINT_V.test(s)) return { kind: 'faint', slip: false };
  if (SLIP_V.test(s)) return { kind: 'backward', slip: true };
  if (/\bbackwards?\b|\bfalls? back\b|\bonto (?:his |her |their |your |the )?(?:back|butt|bottom|behind|rear|tailbone)\b|\bknocked (?:down|over)\b|\btrust fall\b|\bfalls? on (?:his |her |their |your )?(?:back|butt|bottom)\b/.test(s)) return { kind: 'backward', slip: false };
  return { kind: 'forward', slip: false };
}

const SUPINE_W = /\b(?:on (?:his |her |their |your |the )?back|flat on (?:his |her |their |your )?back|supine|spread[- ]eagle|lying|lies|lie down|lays?|sprawl\w*|flat out|out cold|motionless|unconscious|limp)\b/;
const PRONE_W = /\b(?:face[- ]?down|face first|face ?plants?|on (?:his |her |their |your |the )?(?:stomach|belly|face|chest|front)|prone|flat on (?:his |her |their |your )?face)\b/;
const FOURS_W = /\b(?:hands and knees|all fours|on (?:his |her |their |your )?knees|crawl\w*)\b/;
const SIT_W = /\b(?:seated|sitting|sits?|sat|on (?:his |her |their |your |the )?(?:butt|bottom|behind|rear|tailbone|backside|seat))\b/;

/** The floor pose the words settle in. */
export function settleOf(kind: FallKind, slip: boolean, words: string): FloorPose {
  const w = words.toLowerCase();
  if (kind === 'forward') return FOURS_W.test(w) && !PRONE_W.test(w) && !/\blies\b|\blying\b|\bflat\b/.test(w) ? 'fours' : 'prone';
  if (kind === 'faint') return 'supine';
  if (PRONE_W.test(w)) return 'prone';
  if (/\bon (?:his |her |their |your |the )?back\b|\bflat\b|\blies\b|\blying\b|\bsprawl\w*|\bspread[- ]eagle\b/.test(w)) return 'supine';
  if (SIT_W.test(w)) return 'sit';
  return slip ? 'supine' : 'sit';
}

/** A beat that goes down. */
const FALL_BEAT = /\bfall(?:s|ing)?\b|\bfell\b|\bdrops? (?:\w+ ){0,3}(?:to|onto|on) (?:the )?(?:floor|ground)\b|\bdrops? (?:down|into a (?:\w+ )?fall)\b|\bcollaps\w*|\bcrumpl\w*|\bbuckl\w*|\blands?\b|\blanding\b|\bhits? the (?:floor|ground|deck)\b|\bgoes (?:down|limp)\b|\bgoing down\b|\btopples?\b|\btumbles?\b|\bsinks? (?:\w+ ){0,3}(?:to|onto|into) (?:the )?(?:floor|ground|a (?:\w+ )?(?:faint|heap|slump))\b|\bfaint(?:s|ed|ing)?\b|\bpass(?:es|ed)? out\b|\bkeels? over\b|\bsprawl\w*|\bcrash\w*|\bslams? (?:down|into the floor)\b|\bgo(?:es)? down\b|\bface ?plants?\b|\bwipe ?out\b/;
/** A beat that loses balance before the fall. */
const LEAD_BEAT = /\btip(?:s|ping)? (?:back|over|forward|sideways)\w*|\btilts? (?:back|over)\w*|\bbalance (?:gives|goes|fails|slips)\b|\boff[- ]balance\b|\bstumbl\w*|\btrip\w*|\bslip\w*|\bskid\w*|\bslid(?:e|es|ing)\b|\bsway\w*|\btotter\w*|\bwobbl\w*|\bteeter\w*|\bloses? (?:his |her |their |your |the )?balance\b|\blosing balance\b|\bcatch(?:es)? (?:a|the|his|her|their|one) (?:toe|foot)\b|\bpitch(?:es)? forward\b|\bwindmill\w*|\bflail\w*|\bstagger\w*|\breel\w*|\bdizz\w*|\bwoozy\b|\bwoozily\b|\bunsteady\b|\bunsteadily\b|\blightheaded\b|\bdroop\w*|\beyes? (?:roll|flutter)\w*|\brecoil\w*|\bsteps? (?:on|onto) (?:the |a )?(?:\w+ )?(?:peel|banana|ice|puddle)\b/;
/** A beat that gets up. */
const RISE_BEAT = /\bstands? (?:back |straight |all the way )?up\b|\bstanding up\b|\bgets? (?:back )?up\b|\bgetting (?:back )?up\b|\brises?\b|\brising\b|\bpush(?:es|ing)? (?:\w+ ){0,3}up\b|\bto (?:his|her|their|your|my) feet\b|\bback to (?:a )?stand\w*|\bstands? (?:again|tall)\b|\bpicks? (?:him|her|them|your|my)sel(?:f|ves) up\b|\bclimbs? (?:back )?up\b|\bstands? upright\b|\bupright again\b|\bback on (?:his|her|their|your) feet\b/;

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; body?: Partial<Record<string, string>> }[] } }

/**
 * The fall run of a decision: the lose-balance beat(s) before the fall (if any), the fall beat, the beats on the floor
 * and the beat that gets up (the run ends there). "Get up off the floor" (no fall): the run starts at the first beat
 * on the floor. Undefined when the prompt neither falls nor gets up off the floor.
 */
export function fallRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): FallRun | undefined {
  if (!FALL_STAGING.on) return undefined;
  const prompt = (d.prompt ?? '').toLowerCase();
  if (!namesFall(prompt)) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.length) return undefined;
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase().replace(NOT_FALL, ' ');
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const base = (b: BeatLike) => ({ beatIndex: b.beatIndex, budgetMs: budget(b), tempo: b.tempo });
  const pFall = prompt.replace(NOT_FALL, ' ');
  const startsDown = !FALL_V.test(pFall) && !FAINT_V.test(pFall) && !/\bbanana\b|\bslip/.test(pFall) && GETUP_FLOOR.test(pFall);
  const all = beats.map(words).join(' ; ');
  const pk = fallKindOf(prompt);
  // a neutral prompt ("fall down") takes the direction from the script's words
  const kk = !startsDown && pk.kind === 'forward' && !TRIP_V.test(pFall) && !/\bforwards?\b|\bface\b/.test(pFall) ? fallKindOf(all.replace(/\bpush\w* (?:\w+ ){0,3}up\b[^;]*/g, ' ')) : pk;
  const kind = kk.kind === 'faint' && pk.kind !== 'faint' ? pk.kind : kk.kind;
  const slip = kk.slip || pk.slip;
  const out: FallBeat[] = [];
  if (startsDown) {
    // on the floor from the clip's start: the floor beats, then the beat that gets up (else the first beat gets up)
    const kr = beats.findIndex((b) => RISE_BEAT.test(words(b)));
    const k1 = kr < 0 ? 0 : kr;
    for (let i = 0; i <= k1; i++) out.push({ ...base(beats[i]), role: i === k1 ? 'rise' : 'floor' });
    const down = `${prompt} ; ${beats.slice(0, k1 + 1).map(words).join(' ; ')}`;
    const settle: FloorPose = PRONE_W.test(down) ? 'prone' : FOURS_W.test(down) ? 'fours' : SIT_W.test(down.replace(/\bsit(?:s|ting)? up\b/g, ' ')) && !SUPINE_W.test(down) ? 'sit' : 'supine';
    return { beats: out, kind: 'backward', settle, startsDown: true };
  }
  let kf = beats.findIndex((b) => FALL_BEAT.test(words(b)));
  if (kf < 0) {
    const kl = beats.findIndex((b) => LEAD_BEAT.test(words(b)));
    kf = kl < 0 ? 0 : Math.min(beats.length - 1, kl + 1);
  }
  // the lose-balance beats right before the fall
  let k0 = kf;
  while (k0 > 0 && kf - k0 < 2 && LEAD_BEAT.test(words(beats[k0 - 1])) && !RISE_BEAT.test(words(beats[k0 - 1]))) k0--;
  for (let i = k0; i < kf; i++) out.push({ ...base(beats[i]), role: 'lead' });
  const fw = words(beats[kf]);
  const fallRises = RISE_BEAT.test(fw.replace(FALL_BEAT, ' ').replace(/\bpush\w* (?:\w+ ){0,3}up\b/, (m) => m)) && /\b(?:then|and|before)\b[^;]*\b(?:gets?|stands?|rises?|push\w*)\b/.test(fw);
  out.push({ ...base(beats[kf]), role: 'fall', ...(fallRises ? { alsoRise: true } : {}) });
  const promptRises = RISE_BEAT.test(prompt);
  if (!fallRises) {
    for (let i = kf + 1; i < beats.length; i++) {
      const b = beats[i];
      if (RISE_BEAT.test(words(b)) || ((b.root ?? 'stay') !== 'stay' && !/^turn_/.test(b.root ?? ''))) { out.push({ ...base(b), role: 'rise' }); break; }
      out.push({ ...base(b), role: 'floor' });
    }
    // the prompt gets up but no beat says so: the last floor beat gets up (or the fall beat does)
    if (promptRises && !out.some((b) => b.role === 'rise')) {
      const last = out[out.length - 1];
      if (last.role === 'floor') last.role = 'rise';
      else last.alsoRise = true;
    }
  }
  const downWords = `${prompt} ; ${out.filter((b) => b.role === 'fall' || b.role === 'floor').map((b) => words(beats.find((x) => x.beatIndex === b.beatIndex)!)).join(' ; ')}`;
  return { beats: out, kind, slip: kind === 'backward' && slip, settle: settleOf(kind, slip, downWords), startsDown: false };
}

/** Parts the fall staging drives on a beat of its run (self-correct keeps them): all of them. */
export function fallParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- the body's surface (grounding, floor penetration) ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
/** Body surface spheres (joint frame offset, radius), from the rig's shapes (rig.ts). */
export const SURFACE: [JointName, [number, number, number], number][] = [
  ['hips', [0, -0.03, -0.005], 0.105], ['hips', [0, -0.12, 0], 0.015], ['hips', [0.13, -0.02, 0], 0.02], ['hips', [-0.13, -0.02, 0], 0.02],
  ['spine', [0, 0.1, 0], 0.09],
  ['chest', [0, 0.06, -0.01], 0.1], ['chest', [0, 0.16, -0.01], 0.11], ['chest', [0.15, 0.14, -0.01], 0.015], ['chest', [-0.15, 0.14, -0.01], 0.015],
  ['neck', [0, 0.04, 0], 0.042], ['head', [0, 0.1, 0.005], 0.1],
  ['l_shoulder', [0, 0, 0], 0.05], ['r_shoulder', [0, 0, 0], 0.05], ['l_shoulder', [0, -0.145, 0], 0.043], ['r_shoulder', [0, -0.145, 0], 0.043],
  ['l_elbow', [0, 0, 0], 0.041], ['r_elbow', [0, 0, 0], 0.041], ['l_elbow', [0, -0.13, 0], 0.036], ['r_elbow', [0, -0.13, 0], 0.036],
  ['l_wrist', [0, 0, 0], 0.03], ['r_wrist', [0, 0, 0], 0.03], ['l_wrist', [0, -0.06, 0.005], 0.016], ['r_wrist', [0, -0.06, 0.005], 0.016],
  ['l_wrist', [0, -0.105, 0.005], 0.014], ['r_wrist', [0, -0.105, 0.005], 0.014],
  ['l_hip', [0, -0.21, 0], 0.066], ['r_hip', [0, -0.21, 0], 0.066], ['l_knee', [0, 0, 0], 0.055], ['r_knee', [0, 0, 0], 0.055],
  ['l_knee', [0, -0.2, 0], 0.05], ['r_knee', [0, -0.2, 0], 0.05], ['l_ankle', [0, 0, 0], 0.04], ['r_ankle', [0, 0, 0], 0.04],
  ['l_ankle', [...FOOT_HEEL] as [number, number, number], 0], ['r_ankle', [...FOOT_HEEL] as [number, number, number], 0],
  ['l_ankle', [...FOOT_TOE] as [number, number, number], 0], ['r_ankle', [...FOOT_TOE] as [number, number, number], 0],
  ['l_ankle', [0, -0.02, 0.1], 0.03], ['r_ankle', [0, -0.02, 0.1], 0.03],
];
export type SurfacePart = 'pelvis' | 'trunk' | 'head' | 'arm' | 'hand' | 'leg' | 'knee' | 'foot';
const PART_OF = (j: JointName, i: number): SurfacePart => j === 'hips' ? 'pelvis' : j === 'spine' || j === 'chest' ? 'trunk' : j === 'neck' || j === 'head' ? 'head'
  : j.endsWith('wrist') ? 'hand' : j.endsWith('shoulder') || j.endsWith('elbow') ? 'arm' : j.endsWith('knee') && SURFACE[i][1][1] === 0 ? 'knee' : j.endsWith('ankle') && SURFACE[i][2] < 0.04 ? 'foot' : 'leg';
/** World clearance (lowest surface point above the floor, m) of every body part of a pose. */
export function surfaceClearance(f: FkResult, skip?: (p: SurfacePart) => boolean): { min: number; by: Record<SurfacePart, number> } {
  const by = { pelvis: Infinity, trunk: Infinity, head: Infinity, arm: Infinity, hand: Infinity, leg: Infinity, knee: Infinity, foot: Infinity } as Record<SurfacePart, number>;
  let min = Infinity;
  SURFACE.forEach(([j, o, r], i) => {
    const part = PART_OF(j, i);
    if (skip?.(part)) return;
    const y = V(o[0], o[1], o[2]).applyQuaternion(f.rot[j]).add(f.pos[j]).y - r;
    if (y < by[part]) by[part] = y;
    if (y < min) min = y;
  });
  return { min, by };
}

// ---------- the body model ----------
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const FRAME_MS = 1000 / 30;
const HIPS_Y = OFFSETS.hips[1];
type Dir = [number, number, number];

export interface LegPlant { kind: 'plant'; x: number; z: number; pitch: number; lift?: number; yaw?: number }
/** Knee / ankle targets relative to the pelvis (hips joint), in the body's heading frame; `point` = ankle plantar flexion. */
export interface LegAim { kind: 'aim'; knee: Dir; ankle: Dir; point: number }
export type LegP = LegPlant | LegAim;
export interface ArmHand { kind: 'hand'; point: Dir; fingers: Dir; palm: Dir; swivel?: number }
/** A left-arm direction pose in the chest frame (the right arm plays its mirror image). */
export interface ArmDir { kind: 'dir'; upper: Dir; fore: Dir; wrist?: Euler }
/** The palm on a thigh above the knee (pushing up off it). */
export interface ArmThigh { kind: 'thigh'; leg: 'l' | 'r' }
export type ArmP = ArmHand | ArmDir | ArmThigh;
export interface Body {
  /** Pelvis (hips joint) position in the run's frame, and its height (used when the frame is not grounded on its surface). */
  px: number; pz: number; hy: number;
  /** Heading (deg, + = to the left). */
  yaw: number;
  pelvis: Euler; spine: Euler; chest: Euler; neck: Euler; head: Euler;
  legs: { l: LegP; r: LegP };
  arms: { l: ArmP; r: ArmP };
  /** touch: the lowest surface point rests on the floor; lift: the pelvis at hy (raised only out of the floor). */
  ground: 'touch' | 'lift';
}
const cloneB = (b: Body): Body => JSON.parse(JSON.stringify(b)) as Body;

const yawRot = (yaw: number, v: Dir): Vector3 => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c); };

function legJoints(j: JointPose, root: { x: number; y: number; z: number; yaw: number }, B: Body, s: 'l' | 'r', leg: LegP): void {
  if (leg.kind === 'plant') {
    const a = ankleFrom({ x: leg.x, z: leg.z, yaw: leg.yaw ?? B.yaw }, leg.pitch);
    const pos = a.pos.clone();
    pos.y += leg.lift ?? 0;
    solveLeg(j, root, s, pos, a.q);
  } else {
    const P = V(root.x, root.y + HIPS_Y, root.z);
    aimLeg(j, root, s, P.clone().add(yawRot(B.yaw, leg.knee)), P.clone().add(yawRot(B.yaw, leg.ankle)), leg.point);
  }
}

function armJoints(j: JointPose, root: { x: number; y: number; z: number; yaw: number }, s: 'l' | 'r', arm: ArmP): Partial<JointPose> {
  if (arm.kind === 'dir') {
    const L = leftArm(arm.upper, arm.fore, arm.wrist ?? [0, 0, 0]) as Partial<JointPose>;
    return s === 'l' ? L : (mirrorJoints(L) as Partial<JointPose>);
  }
  // solved in the body's own heading frame (floorreach.solveArm mirrors the right arm about x, which needs yaw 0)
  const r0 = { x: 0, y: root.y, z: 0, yaw: 0 };
  const toLocal = (v: Vector3, point: boolean) => { const d = point ? V(v.x - root.x, v.y, v.z - root.z) : v.clone(); const c = yawRot(-root.yaw, [d.x, d.y, d.z]); return c; };
  if (arm.kind === 'thigh') {
    const f = fkFull(j, r0);
    const hip = f.pos[`${arm.leg}_hip`], knee = f.pos[`${arm.leg}_knee`];
    const along = knee.clone().sub(hip).normalize();
    const p = hip.clone().lerp(knee, 0.78).add(V(sx(arm.leg) * 0.01, 0.075, 0));
    const t: HandTarget = { side: s, point: p, at: 'palm', fingers: along.clone().add(V(-sx(s) * 0.2, -0.3, 0)).normalize(), palm: V(0, -1, 0.1).normalize() };
    return solveArm(j, r0, t, [15]).arm as Partial<JointPose>;
  }
  const t: HandTarget = { side: s, point: toLocal(V(...arm.point), true), at: 'palm', fingers: toLocal(V(...arm.fingers), false).normalize(), palm: toLocal(V(...arm.palm), false).normalize() };
  return solveArm(j, r0, t, [arm.swivel ?? 10]).arm as Partial<JointPose>;
}

export interface Frame { joints: JointPose; root: { x: number; y: number; z: number; yaw: number } }

/** Mixed legs / arms between two specs (by weight), for a frame between two states. */
export interface Mix { legs: { l: [LegP, LegP, number]; r: [LegP, LegP, number] }; arms: { l: [ArmP, ArmP, number]; r: [ArmP, ArmP, number] } }

/** Solves a body (optionally with legs / arms mixed between two specs) into joints and a root. */
export function solveBody(B: Body, rest: JointPose, mix?: Mix, ground: 'touch' | 'lift' = B.ground): Frame {
  const j = { ...rest } as JointPose;
  j.hips = [...B.pelvis]; j.spine = [...B.spine]; j.chest = [...B.chest]; j.neck = [...B.neck]; j.head = [...B.head];
  const root = { x: B.px, y: B.hy - HIPS_Y, z: B.pz, yaw: B.yaw };
  const slerpE = (a: Euler, b: Euler, w: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), w));
  const LEGJ: Record<'l' | 'r', JointName[]> = { l: ['l_hip', 'l_knee', 'l_ankle'], r: ['r_hip', 'r_knee', 'r_ankle'] };
  const ARMJ: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
  // a planted foot stays reachable: the pelvis comes down (never the foot up) when the leg would have to stretch
  if (ground === 'lift') {
    const f = fkFull(j, root);
    for (const s of ['l', 'r'] as const) {
      const legs = mix?.legs[s] ? [mix.legs[s][0], mix.legs[s][1]] : [B.legs[s]];
      const lg = legs.find((x) => x.kind === 'plant') as LegPlant | undefined;
      if (!lg || (mix?.legs[s] && mix.legs[s][0].kind !== 'plant' && mix.legs[s][2] < 0.5)) continue;
      const a = ankleFrom({ x: lg.x, z: lg.z, yaw: lg.yaw ?? B.yaw }, lg.pitch).pos;
      a.y += lg.lift ?? 0;
      const hip = f.pos[`${s}_hip`];
      const dxz = Math.hypot(hip.x - a.x, hip.z - a.z);
      const maxY = a.y + Math.sqrt(Math.max(0, (0.82 * 0.995) ** 2 - dxz * dxz));
      if (hip.y > maxY) { root.y -= hip.y - maxY; f.pos[`${s === 'l' ? 'r' : 'l'}_hip`].y -= hip.y - maxY; }
    }
  }
  // legs first (the planted ones need the root height)
  const doLegs = () => {
    for (const s of ['l', 'r'] as const) {
      const m = mix?.legs[s];
      if (!m || m[2] >= 0.999 || m[2] <= 0.001) { legJoints(j, root, B, s, m ? (m[2] >= 0.999 ? m[1] : m[0]) : B.legs[s]); continue; }
      const a = { ...j }, b = { ...j };
      legJoints(a, root, B, s, m[0]); legJoints(b, root, B, s, m[1]);
      for (const n of LEGJ[s]) j[n] = slerpE(a[n], b[n], m[2]);
    }
  };
  doLegs();
  const noArms = (p: SurfacePart) => p === 'arm' || p === 'hand';
  if (ground === 'touch') {
    root.y -= surfaceClearance(fkFull(j, root), noArms).min;
    // planted legs follow the new height
    if ((['l', 'r'] as const).some((s) => (mix?.legs[s] ?? [B.legs[s]])[0].kind === 'plant' || (mix?.legs[s]?.[1].kind === 'plant'))) doLegs();
  }
  for (const s of ['l', 'r'] as const) {
    const m = mix?.arms[s];
    if (!m || m[2] >= 0.999 || m[2] <= 0.001) { Object.assign(j, armJoints(j, root, s, m ? (m[2] >= 0.999 ? m[1] : m[0]) : B.arms[s])); continue; }
    const a = armJoints(j, root, s, m[0]), b = armJoints(j, root, s, m[1]);
    if ((m[0].kind === 'hand') !== (m[1].kind === 'hand')) {
      // a direction pose to / from a hand target: the upper arm and forearm directions turn from one to the other (the
      // shortest joint-rotation path between them can leave the shoulder's range, where the projection flips the arm)
      const da = armDirs(a, s), db = armDirs(b, s);
      const u = m[2];
      // great-circle turn at an even rate (a straight blend of near-opposite directions whips through the middle)
      const W = (x: Vector3, y: Vector3): Dir => {
        const ang = x.angleTo(y);
        if (ang < 1e-3) return [y.x, y.y, y.z];
        let axis = new Vector3().crossVectors(x, y);
        if (axis.length() < 1e-4) axis = new Vector3().crossVectors(x, V(0, 0, 1)).length() > 1e-3 ? new Vector3().crossVectors(x, V(0, 0, 1)) : V(1, 0, 0);
        const r = x.clone().applyAxisAngle(axis.normalize(), ang * u);
        return [r.x, r.y, r.z];
      };
      const wrist = slerpE((a[`${s}_wrist`] ?? [0, 0, 0]) as Euler, (b[`${s}_wrist`] ?? [0, 0, 0]) as Euler, u);
      let L = leftArm(W(da.upper, db.upper), W(da.fore, db.fore), s === 'l' ? wrist : mirrorEuler(wrist)) as Partial<JointPose>;
      if (s === 'r') L = mirrorJoints(L) as Partial<JointPose>;
      for (const n of ARMJ[s]) j[n] = L[n] as Euler;
    } else for (const n of ARMJ[s]) j[n] = slerpE(a[n] as Euler, b[n] as Euler, m[2]);
  }
  // inside the human ranges (what the sampler would play anyway), then out of the floor
  const jf = projectFeasible(j);
  const c = surfaceClearance(fkFull(jf, root)).min;
  if (c < 0) root.y -= c;
  return { joints: jf, root };
}

/** An arm's upper-arm and forearm directions in the chest frame (left-arm convention: the right arm is mirrored). */
function armDirs(arm: Partial<JointPose>, s: 'l' | 'r'): { upper: Vector3; fore: Vector3 } {
  const A = (s === 'l' ? arm : mirrorJoints(arm)) as Partial<JointPose>;
  const qs = eulerToQuat(A.l_shoulder ?? [0, 0, 0]);
  const qe = qs.clone().multiply(eulerToQuat(A.l_elbow ?? [0, 0, 0]));
  return { upper: V(0, -1, 0).applyQuaternion(qs), fore: V(0, -1, 0).applyQuaternion(qe) };
}

// ---------- the states ----------
/** Trunk Euler split: pelvis / spine / chest share of a total pitch (deg, + forward). */
function trunkOf(total: number, pelvisShare = 0.8): Pick<Body, 'pelvis' | 'spine' | 'chest'> {
  const p = total * pelvisShare, rest = total - p;
  return { pelvis: [p, 0, 0], spine: [rest * 0.55, 0, 0], chest: [rest * 0.45, 0, 0] };
}
const REST_ARM: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const HAND_Y = 0.012;

export interface FallCtx {
  /** Standing feet (run frame) and the pelvis over them. */
  feet: { l: { x: number; z: number }; r: { x: number; z: number } };
  px: number; pz: number; hyStand: number;
  /** The rest pose's ankle offsets from the pelvis (standing). */
  restFoot: { l: { x: number; z: number }; r: { x: number; z: number } };
  /** The tripping / slipping leg, the knee that stays down in the half kneel, the side turned to. */
  side: 'l' | 'r';
}

const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');

/** Standing on the given feet (pelvis over them, upright, arms hanging). */
export function standBody(c: FallCtx, feet = c.feet, yaw = 0): Body {
  const mx = (feet.l.x + feet.r.x) / 2, mz = (feet.l.z + feet.r.z) / 2;
  const ro = yawRot(yaw, [-(c.restFoot.l.x + c.restFoot.r.x) / 2, 0, -(c.restFoot.l.z + c.restFoot.r.z) / 2]);
  return {
    px: mx + ro.x, pz: mz + ro.z, hy: c.hyStand, yaw, ...trunkOf(0), neck: [0, 0, 0], head: [0, 0, 0],
    legs: { l: { kind: 'plant', x: feet.l.x, z: feet.l.z, pitch: 0 }, r: { kind: 'plant', x: feet.r.x, z: feet.r.z, pitch: 0 } },
    arms: { l: REST_ARM, r: REST_ARM }, ground: 'lift',
  };
}

/** Forward trip: the caught foot stays back (heel up), the other leg takes a hurried long step, the trunk pitches. */
function tripBody(c: FallCtx): Body {
  const f = other(c.side); // the stepping foot
  const B = standBody(c);
  const fx = c.feet[f].x, fz = c.feet[f].z + 0.55;
  B.legs[f] = { kind: 'plant', x: fx, z: fz, pitch: -6 };
  B.legs[c.side] = { kind: 'plant', x: c.feet[c.side].x, z: c.feet[c.side].z, pitch: 42 };
  B.pz = (fz + c.feet[c.side].z) / 2 + 0.06; B.hy = c.hyStand - 0.1;
  Object.assign(B, trunkOf(40, 0.6));
  B.neck = [-20, 0, 0]; B.head = [-12, 0, 0];
  // protective reach: both arms thrown forward, a little below the shoulders, elbows a little bent
  B.arms = { l: { kind: 'dir', upper: [0.22, 0.42, 1], fore: [0.16, 0.25, 1], wrist: [-35, 0, 0] }, r: { kind: 'dir', upper: [0.22, 0.42, 1], fore: [0.16, 0.25, 1], wrist: [-35, 0, 0] } };
  return B;
}

/** Kneeling legs (toes tucked): thigh `thigh` deg forward of straight down from the hip, shin back along the floor. */
function kneelLeg(s: 'l' | 'r', thigh = 0, out = 0.015): LegAim {
  const k = sx(s);
  const th = thigh * DEG;
  const knee: Dir = [k * (0.095 + out), -0.05 - 0.42 * Math.cos(th), 0.42 * Math.sin(th)];
  const inc = 18 * DEG;
  const ankle: Dir = [knee[0], knee[1] + 0.4 * Math.sin(inc), knee[2] - 0.4 * Math.cos(inc)];
  return { kind: 'aim', knee, ankle, point: 8 };
}

const palmDown = (s: 'l' | 'r', x: number, z: number, out = 0.15): ArmHand => ({ kind: 'hand', point: [x, HAND_Y, z], fingers: [sx(s) * out, 0, 1], palm: [0, -1, 0] });

/** On knees and hands (the forward fall's landing / all fours): pelvis over the knees, hands on the floor ahead. */
function foursBody(c: FallCtx, kneeZ: number, opts: { pitch?: number; reach?: number; headUp?: number; yaw?: number; x?: number } = {}): Body {
  const pitch = opts.pitch ?? 72, yaw = opts.yaw ?? 0;
  const B = standBody(c, c.feet, yaw);
  const px = opts.x ?? (c.feet.l.x + c.feet.r.x) / 2;
  B.px = px; B.pz = kneeZ;
  Object.assign(B, trunkOf(pitch, 0.86));
  B.legs = { l: kneelLeg('l', -2), r: kneelLeg('r', -2) };
  // shoulders: ~0.47 m up the trunk from the pelvis; the hands under / ahead of them
  const shZ = 0.47 * Math.sin(pitch * DEG) + (opts.reach ?? 0.04);
  const h = (s: 'l' | 'r') => { const p = yawRot(yaw, [sx(s) * 0.21, 0, shZ]); return palmDown(s, px + p.x, kneeZ + p.z, 0.15); };
  B.arms = { l: h('l'), r: h('r') };
  if (yaw) for (const s of ['l', 'r'] as const) { const a = B.arms[s] as ArmHand; const fw = yawRot(yaw, a.fingers); a.fingers = [fw.x, fw.y, fw.z]; }
  B.neck = [-(opts.headUp ?? 28), 0, 0]; B.head = [-10, 0, 0];
  B.ground = 'touch';
  return B;
}

/** Lying face down: legs straight back, forearms on the floor beside the head, the head turned to rest on a cheek. */
function proneBody(c: FallCtx, pz: number, side: 'l' | 'r', yaw = 0, px?: number): Body {
  const B = standBody(c, c.feet, yaw);
  B.px = px ?? (c.feet.l.x + c.feet.r.x) / 2; B.pz = pz;
  B.pelvis = [86, 0, 0]; B.spine = [-3, 0, 0]; B.chest = [-6, 0, 0];
  const leg = (s: 'l' | 'r'): LegAim => ({ kind: 'aim', knee: [sx(s) * 0.12, -0.08, -0.45], ankle: [sx(s) * 0.13, -0.02, -0.85], point: 50 });
  B.legs = { l: leg('l'), r: leg('r') };
  const P = (s: 'l' | 'r', x: number, z: number) => { const p = yawRot(yaw, [sx(s) * x, 0, z]); return [B.px + p.x, B.pz + p.z] as const; };
  const hand = (s: 'l' | 'r'): ArmHand => { const [x, z] = P(s, 0.13, 0.66); const fw = yawRot(yaw, [-sx(s) * 0.8, 0, 1]); return { kind: 'hand', point: [x, HAND_Y, z], fingers: [fw.x, 0, fw.z], palm: [0, -1, 0], swivel: 60 }; };
  B.arms = { l: hand('l'), r: hand('r') };
  B.neck = [-14, sx(side) * 38, 0]; B.head = [-6, sx(side) * 30, 0];
  B.ground = 'touch';
  return B;
}

/** Prone, hands beside the chest ready to push. */
function pressBody(c: FallCtx, pz: number, yaw = 0, px?: number): Body {
  const B = proneBody(c, pz, 'l', yaw, px);
  const hand = (s: 'l' | 'r'): ArmHand => { const p = yawRot(yaw, [sx(s) * 0.27, 0, 0.42]); const fw = yawRot(yaw, [sx(s) * 0.15, 0, 1]); return { kind: 'hand', point: [B.px + p.x, HAND_Y, B.pz + p.z], fingers: [fw.x, 0, fw.z], palm: [0, -1, 0], swivel: 40 }; };
  B.arms = { l: hand('l'), r: hand('r') };
  B.neck = [-24, 0, 0]; B.head = [-4, 0, 0];
  const leg = (s: 'l' | 'r'): LegAim => ({ kind: 'aim', knee: [sx(s) * 0.12, -0.1, -0.45], ankle: [sx(s) * 0.12, 0.0, -0.84], point: 10 });
  B.legs = { l: leg('l'), r: leg('r') };
  return B;
}

/** Seated on the floor after a backward fall: knees bent up, hands behind on the floor, trunk leaning back. */
function seatBody(c: FallCtx, pz: number, opts: { lean?: number; yaw?: number; hands?: 'behind' | 'side' | 'limp'; slump?: boolean } = {}): Body {
  const B = standBody(c);
  B.px = (c.feet.l.x + c.feet.r.x) / 2; B.pz = pz;
  const lean = opts.lean ?? -30;
  B.pelvis = [lean * 0.7, 0, 0]; B.spine = [lean * 0.18, 0, 0]; B.chest = [lean * 0.12, 0, 0];
  if (opts.slump) { B.pelvis = [-18, 0, 0]; B.spine = [14, 0, 0]; B.chest = [18, 0, 0]; }
  const leg = (s: 'l' | 'r'): LegAim => ({ kind: 'aim', knee: [sx(s) * 0.13, 0.1, 0.4], ankle: [sx(s) * 0.15, -0.06, 0.78], point: 6 });
  B.legs = { l: leg('l'), r: leg('r') };
  const hands = opts.hands ?? 'behind';
  const hand = (s: 'l' | 'r'): ArmP => hands === 'limp' ? { kind: 'dir', upper: [0.2, -1, 0.1], fore: [0.15, -1, 0.3] }
    : hands === 'side' ? { kind: 'hand', point: [B.px + sx(s) * 0.3, HAND_Y, pz - 0.02], fingers: [sx(s) * 0.4, 0, 1], palm: [0, -1, 0], swivel: 10 }
      : { kind: 'hand', point: [B.px + sx(s) * 0.27, HAND_Y, pz - 0.27], fingers: [sx(s) * 0.5, 0, -1], palm: [0, -1, 0], swivel: -10 };
  B.arms = { l: hand('l'), r: hand('r') };
  B.neck = [16, 0, 0]; B.head = [8, 0, 0];
  B.ground = 'touch';
  return B;
}

/** Lying on the back: knees a little bent, arms out on the floor, the head resting. */
function supineBody(c: FallCtx, pz: number, opts: { limp?: 'l' | 'r' } = {}): Body {
  const B = standBody(c);
  B.px = (c.feet.l.x + c.feet.r.x) / 2; B.pz = pz;
  B.pelvis = [-84, 0, 0]; B.spine = [-3, 0, 0]; B.chest = [-2, 0, 0];
  const lk = opts.limp ? sx(opts.limp) : 0;
  const leg = (s: 'l' | 'r'): LegAim => ({ kind: 'aim', knee: [sx(s) * 0.12 + lk * 0.12, 0.08, 0.4], ankle: [sx(s) * 0.15 + lk * 0.05, -0.02, 0.8], point: 28 });
  B.legs = { l: leg('l'), r: leg('r') };
  // arms on the floor out from the sides (limp: close by the sides)
  const arm = (): ArmP => opts.limp ? { kind: 'dir', upper: [0.5, -0.85, -0.18], fore: [0.42, -0.85, -0.3], wrist: [0, -30, 0] } : { kind: 'dir', upper: [0.92, -0.2, -0.3], fore: [0.8, 0.15, -0.3], wrist: [0, -40, 0] };
  B.arms = { l: arm(), r: arm() };
  B.neck = [8, lk * 30, 0]; B.head = [4, lk * 25, 0];
  B.ground = 'touch';
  return B;
}

/** Sitting up from lying: knees bent with the feet drawn in, hands on the floor beside the hips, the trunk forward. */
function hookSitBody(c: FallCtx, pz: number, turn: 'l' | 'r' | undefined): Body {
  const B = seatBody(c, pz, { lean: 0, hands: 'side' });
  B.pelvis = [-12, 0, 0]; B.spine = [12, 0, 0]; B.chest = [10, 0, 0];
  const leg = (s: 'l' | 'r'): LegAim => ({ kind: 'aim', knee: [sx(s) * 0.14, 0.24, 0.33], ankle: [sx(s) * 0.15, -0.08, 0.5], point: -12 });
  B.legs = { l: leg('l'), r: leg('r') };
  if (turn) {
    // both hands to the floor on the side the body turns to, the trunk twisting toward them
    const k = sx(turn);
    // the near hand beside the hip, the far hand crossing in front of the trunk, both on the floor on that side
    const near = turn, far = other(turn);
    B.arms[near] = { kind: 'hand', point: [B.px + k * 0.36, HAND_Y, pz - 0.02], fingers: [k, 0, 0.2], palm: [0, -1, 0], swivel: 20 };
    B.arms[far] = { kind: 'hand', point: [B.px + k * 0.3, HAND_Y, pz + 0.26], fingers: [k * 0.8, 0, 0.6], palm: [0, -1, 0], swivel: 30 };
    B.pelvis = [-8, k * 22, 0]; B.spine = [20, k * 16, 0]; B.chest = [16, k * 14, 0];
    B.neck = [20, k * 25, 0];
  }
  return B;
}

/** Half kneel: the down knee under the pelvis, the front foot planted ahead, a hand on the front thigh. */
function halfKneelBody(c: FallCtx, down: 'l' | 'r', kneeX: number, kneeZ: number, yaw = 0): Body {
  const up = other(down);
  const B = standBody(c, c.feet, yaw);
  const off = yawRot(yaw, [-sx(down) * 0.11, 0, 0]);
  B.px = kneeX + off.x; B.pz = kneeZ + off.z;
  B.hy = 0.055 + 0.42 + 0.05 + 0.005;
  Object.assign(B, trunkOf(16, 0.55));
  B.legs[down] = kneelLeg(down, 0, 0.015);
  const f = yawRot(yaw, [sx(up) * 0.11, 0, 0.5]);
  B.legs[up] = { kind: 'plant', x: B.px + f.x, z: B.pz + f.z, pitch: 0, yaw };
  // the front-side hand on the front thigh above the knee, the other hangs
  B.arms[up] = { kind: 'thigh', leg: up };
  B.arms[down] = { kind: 'dir', upper: [0.32, -0.94, 0.1], fore: [0.22, -0.94, 0.26] };
  B.neck = [-6, 0, 0]; B.head = [0, 0, 0];
  B.ground = 'lift';
  return B;
}

/** Pushing up out of the half kneel: the pelvis over the front foot, the trunk leaning, the back heel up. */
function riseMidBody(c: FallCtx, hk: Body, down: 'l' | 'r'): Body {
  const up = other(down);
  const B = cloneB(hk);
  const fr = B.legs[up] as LegPlant;
  const back = yawRot(B.yaw, [0, 0, -0.14]);
  B.px = lerp(B.px, fr.x, 0.55) + back.x; B.pz = fr.z + back.z - 0.02;
  B.hy = 0.74;
  Object.assign(B, trunkOf(36, 0.6));
  // the back foot behind on its toes (the knee off the floor), under the down-side hip
  const bf = yawRot(B.yaw, [sx(down) * 0.1, 0, -0.34]);
  B.legs[down] = { kind: 'plant', x: B.px + bf.x, z: B.pz + bf.z, pitch: 48, yaw: B.yaw };
  // the free arm forward and out (a counterweight), clear of the leaning trunk
  B.arms[down] = { kind: 'dir', upper: [0.35, -0.7, 0.62], fore: [0.25, -0.45, 0.86] };
  B.neck = [-4, 0, 0];
  B.ground = 'lift';
  return B;
}

/** Forward-fall faint: dizzy sway (knees soft, head drooping, trunk off to one side). */
function swayBody(c: FallCtx): Body {
  const B = standBody(c);
  B.px += sx(c.side) * 0.035; B.hy = c.hyStand - 0.03;
  B.pelvis = [2, 0, -sx(c.side) * 3]; B.spine = [5, 0, -sx(c.side) * 5]; B.chest = [9, 0, -sx(c.side) * 4];
  B.neck = [16, 0, -sx(c.side) * 8]; B.head = [18, 0, -sx(c.side) * 10];
  return B;
}

/** Faint: the knees fold, the pelvis drops over the feet, the trunk slumps, the arms hang limp. */
function buckleBody(c: FallCtx): Body {
  const B = standBody(c);
  B.hy = 0.64; B.pz -= 0.05;
  B.pelvis = [6, 0, 0]; B.spine = [12, 0, 0]; B.chest = [18, 0, 0];
  for (const s of ['l', 'r'] as const) B.legs[s] = { kind: 'plant', x: c.feet[s].x, z: c.feet[s].z, pitch: 14 };
  B.arms = { l: { kind: 'dir', upper: [0.15, -1, 0.15], fore: [0.1, -1, 0.25] }, r: { kind: 'dir', upper: [0.15, -1, 0.15], fore: [0.1, -1, 0.25] } };
  B.neck = [30, 0, 0]; B.head = [20, 0, 0];
  return B;
}

/** Backward slip: the slipping foot shoots forward off the floor, the trunk tips back, the arms fly up. */
function slipBody(c: FallCtx): Body {
  const f = c.side;
  const B = standBody(c);
  B.legs[f] = { kind: 'plant', x: c.feet[f].x, z: c.feet[f].z + 0.42, pitch: -28, lift: 0.2 };
  B.legs[other(f)] = { kind: 'plant', x: c.feet[other(f)].x, z: c.feet[other(f)].z + 0.04, pitch: -8 };
  B.pz -= 0.06; B.hy = c.hyStand - 0.07;
  B.pelvis = [-16, 0, 0]; B.spine = [-8, 0, 0]; B.chest = [-6, 0, 0];
  B.arms = { l: { kind: 'dir', upper: [0.8, 0.45, 0.4], fore: [0.6, 0.7, 0.3] }, r: { kind: 'dir', upper: [0.8, 0.45, 0.4], fore: [0.6, 0.7, 0.3] } };
  B.neck = [12, 0, 0]; B.head = [6, 0, 0];
  return B;
}

/** Backward topple: rocking back onto the heels (toes up), trunk back, the arms swinging forward to catch balance. */
function teeterBody(c: FallCtx): Body {
  const B = standBody(c);
  for (const s of ['l', 'r'] as const) B.legs[s] = { kind: 'plant', x: c.feet[s].x, z: c.feet[s].z, pitch: -14 };
  B.pz -= 0.07; B.hy = c.hyStand - 0.02;
  B.pelvis = [-10, 0, 0]; B.spine = [-6, 0, 0]; B.chest = [-4, 0, 0];
  B.arms = { l: { kind: 'dir', upper: [0.35, 0.25, 0.9], fore: [0.3, 0.45, 0.85] }, r: { kind: 'dir', upper: [0.35, 0.25, 0.9], fore: [0.3, 0.45, 0.85] } };
  B.neck = [10, 0, 0];
  return B;
}

// ---------- the plan ----------
interface Seg {
  dur: number;
  beatIndex: number;
  A: Body; B: Body;
  /** Channel progress (u in [0, 1] -> weight). */
  trunk: (u: number) => number;
  legs?: { l?: (u: number) => number; r?: (u: number) => number };
  arms?: { l?: (u: number) => number; r?: (u: number) => number };
  head?: (u: number) => number;
  /** Height progress (lift frames): default = trunk. */
  hy?: (u: number) => number;
  /** Trunk orientation progress (pelvis / spine / chest): default = trunk (the pelvis position). */
  orient?: (u: number) => number;
  ground: 'touch' | 'lift';
  /** A moving planted foot lifts this high mid-swing (m). */
  arc?: number;
  /** First segment: blend the upper body out of the run's start pose. */
  fromJ?: JointPose;
  breath?: boolean;
  kind: 'pose' | 'hold';
  /** Frames inside the fall (the balance loss to the landing). */
  falling?: boolean;
}

export interface FallKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface FallRoutine {
  keys: FallKey[];
  durationMs: number;
  /** The run ends on the floor. */
  endsDown: boolean;
  /** Balance-loss windows (ms from the run's start): the stumble / slip / buckle to the landing. */
  fallMs: [number, number][];
  /** On-the-floor windows. */
  floorMs: [number, number][];
  beatMs: Map<number, [number, number]>;
}
export interface FallInput { run: FallRun; from: JointPose; rest: JointPose; seed?: number }

const TEMPO_K: Record<string, number> = { snappy: 0.85, normal: 1, slow: 1.2 };
/** Phase durations (ms, normal tempo). The fall (balance loss to the landing) ~0.4-0.5 s, as CMU 90_18 (rug pull: 0.5 s). */
export const FALL_MS = {
  trip: 420, dropFwd: 440, absorb: 170, toProne: 560,
  slip: 340, teeter: 480, dropBack: 520, toSupine: 520,
  sway: 900, buckle: 380, seatFaint: 300, toppleFaint: 620,
  floorMin: 700, floorDefault: 1100,
  press: 480, push: 900, toHalf: 950, riseMid: 620, riseStand: 640,
  sitUp: 1000, turnHands: 650, toFours: 900,
} as const;
/** The landing: the gravity curve's exponent (2 = free fall from rest). */
const FALL_EXP = 2;

/** Plans the fall run's frames. Pure. */
export function fallRoutine(inp: FallInput): FallRoutine {
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const side: 'l' | 'r' = seed % 2 ? 'l' : 'r';
  const g = groundOffset(inp.from, { x: 0, y: 0, z: 0, yaw: 0 });
  const f0 = fkFull(inp.from, { x: 0, y: g, z: 0, yaw: 0 });
  const restG = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const rf = fkFull(rest, { x: 0, y: restG, z: 0, yaw: 0 });
  const C: FallCtx = {
    feet: { l: { x: f0.pos.l_ankle.x, z: f0.pos.l_ankle.z }, r: { x: f0.pos.r_ankle.x, z: f0.pos.r_ankle.z } },
    px: f0.pos.hips.x, pz: f0.pos.hips.z, hyStand: restG + HIPS_Y,
    restFoot: { l: { x: rf.pos.l_ankle.x - rf.pos.hips.x, z: rf.pos.l_ankle.z - rf.pos.hips.z }, r: { x: rf.pos.r_ankle.x - rf.pos.hips.x, z: rf.pos.r_ankle.z - rf.pos.hips.z } },
    side,
  };
  const segs: Seg[] = [];
  const beatMs = new Map<number, [number, number]>();
  const fallMs: [number, number][] = [];
  const floorMs: [number, number][] = [];
  let tAcc = 0;
  let cur: Body = standBody(C);
  const lin = (u: number) => u;
  const win = (a: number, b: number, f: (x: number) => number = ss) => (u: number) => f(clamp01((u - a) / (b - a)));
  const add = (s: Omit<Seg, 'A'> & { A?: Body }) => {
    const seg = { ...s, A: s.A ?? cur, dur: Math.max(1, Math.round(s.dur)) } as Seg;
    segs.push(seg); tAcc += seg.dur; cur = seg.B;
  };
  const hold = (beatIndex: number, dur: number) => { if (dur >= 40) add({ dur, beatIndex, B: cloneB(cur), trunk: lin, ground: cur.ground, kind: 'hold', breath: true }); };
  /** A beat on the floor: dazed, the head comes up / turns and the body shifts a little, then it settles. */
  const dazed = (beatIndex: number, dur: number, kind: FloorPose) => {
    const D = cloneB(cur);
    const k = sx(side);
    if (kind === 'prone') { D.neck = [-30, -k * 15, 0]; D.head = [-12, -k * 12, 0]; D.chest = [D.chest[0] - 8, 0, 0]; }
    else if (kind === 'supine') { D.neck = [30, -k * 12, 0]; D.head = [16, -k * 10, 0]; D.chest = [D.chest[0] + 6, 0, 0]; }
    else if (kind === 'sit') { D.neck = [24, k * 18, 0]; D.head = [10, k * 14, 0]; D.spine = [D.spine[0] + 8, 0, 0]; }
    else { D.neck = [20, k * 10, 0]; D.head = [12, 0, 0]; }
    const up = Math.min(900, dur * 0.45);
    add({ dur: up, beatIndex, B: D, trunk: ss, ground: cur.ground, kind: 'pose', breath: true });
    hold(beatIndex, dur - up);
  };
  const gravity = (u: number) => Math.pow(u, FALL_EXP);
  /** The protective reach: quick but starting from rest (smoothstep skewed early). */
  const reachOut = (u: number) => ss(Math.pow(u, 0.75));
  let first = true;
  const firstJ = () => { if (!first) return undefined; first = false; return inp.from; };

  /** The current body's resolved pelvis height (its frame). */
  const resolved = (B: Body): Body => { const fr = solveBody(B, rest); const Q = cloneB(B); Q.hy = fr.root.y + HIPS_Y; return Q; };

  // ---- the down states ----
  let down: { kind: FloorPose; B: Body } | undefined;
  /** Forward: trip step, fall onto knees and hands, absorb, (lie down). */
  const fallForward = (bi: number, tk: number, lead: boolean) => {
    const t0 = tAcc;
    if (!lead) add({ dur: FALL_MS.trip * tk, beatIndex: bi, B: tripBody(C), trunk: ss, arms: { l: win(0, 0.8, reachOut), r: win(0, 0.8, reachOut) }, ground: 'lift', arc: 0.09, kind: 'pose', fromJ: firstJ(), falling: true });
    const tr = cur;
    const stepFoot = tr.legs[other(C.side)] as LegPlant;
    const kneeZ = stepFoot.z + 0.36;
    const land = resolved(foursBody(C, kneeZ, { pitch: 76, reach: 0.08, headUp: 36 }));
    add({ dur: FALL_MS.dropFwd * tk, beatIndex: bi, B: land, trunk: (u) => Math.pow(u, 1.6), orient: (u) => Math.pow(u, 1.15), hy: gravity, legs: { l: win(0.05, 0.9), r: win(0.05, 0.9) }, arms: { l: win(0, 0.72, reachOut), r: win(0, 0.72, reachOut) }, head: win(0, 0.6), ground: 'lift', kind: 'pose', falling: true });
    fallMs.push([t0, tAcc]);
    // absorb: the elbows give, the chest drops
    const ab = resolved(foursBody(C, kneeZ + 0.03, { pitch: 80, reach: 0.06, headUp: 30 }));
    for (const s of ['l', 'r'] as const) ab.arms[s] = land.arms[s];
    add({ dur: FALL_MS.absorb * tk, beatIndex: bi, B: ab, trunk: (u) => 1 - Math.pow(1 - u, 2), ground: 'touch', kind: 'pose' });
    if (run.settle === 'prone') {
      const pr = proneBody(C, kneeZ + 0.02, C.side);
      add({ dur: FALL_MS.toProne * tk, beatIndex: bi, B: pr, trunk: ss, legs: { l: win(0, 0.8), r: win(0, 0.8) }, arms: { l: win(0.1, 1), r: win(0.1, 1) }, ground: 'touch', kind: 'pose' });
      down = { kind: 'prone', B: pr };
    } else {
      const fo = resolved(foursBody(C, kneeZ + 0.02, { pitch: 72, reach: 0.06, headUp: 10 }));
      fo.neck = [12, 0, 0];
      add({ dur: 420 * tk, beatIndex: bi, B: fo, trunk: ss, ground: 'touch', kind: 'pose' });
      down = { kind: 'fours', B: fo };
    }
  };
  /** Backward: (slip / teeter), drop onto the seat with the hands catching behind, absorb, (lie back). */
  const fallBackward = (bi: number, tk: number, lead: boolean) => {
    const t0 = tAcc;
    if (!lead) add({ dur: (run.slip ? FALL_MS.slip : FALL_MS.teeter) * tk, beatIndex: bi, B: run.slip ? slipBody(C) : teeterBody(C), trunk: ss, arms: { l: win(0, 0.7, reachOut), r: win(0, 0.7, reachOut) }, ground: 'lift', kind: 'pose', fromJ: firstJ(), falling: true });
    const st = cur;
    const behind = Math.min((st.legs.l as LegPlant).z ?? 0, (st.legs.r as LegPlant).z ?? 0) - 0.2;
    const seat = resolved(seatBody(C, behind, { lean: -34 }));
    add({ dur: FALL_MS.dropBack * tk, beatIndex: bi, B: seat, trunk: (u) => Math.pow(u, 1.8), hy: (u) => Math.pow(u, 1.8), legs: { l: win(0, 0.75), r: win(0, 0.75) }, arms: { l: win(0, 0.95), r: win(0, 0.95) }, head: win(0, 0.5), ground: 'lift', kind: 'pose', falling: true });
    fallMs.push([t0, tAcc]);
    const ab = resolved(seatBody(C, behind - 0.01, { lean: -42 }));
    ab.neck = [26, 0, 0];
    add({ dur: FALL_MS.absorb * tk, beatIndex: bi, B: ab, trunk: (u) => 1 - Math.pow(1 - u, 2), ground: 'touch', kind: 'pose' });
    if (run.settle === 'supine' || run.settle === 'prone') {
      const sp = supineBody(C, behind + 0.02);
      add({ dur: FALL_MS.toSupine * tk, beatIndex: bi, B: sp, trunk: (u) => ss(u), arms: { l: win(0, 0.7), r: win(0, 0.7) }, ground: 'touch', kind: 'pose' });
      down = { kind: 'supine', B: sp };
    } else {
      const sit = resolved(seatBody(C, behind - 0.01, { lean: -26 }));
      add({ dur: 380 * tk, beatIndex: bi, B: sit, trunk: ss, ground: 'touch', kind: 'pose' });
      down = { kind: 'sit', B: sit };
    }
  };
  /** Faint: (sway), buckle, seat, topple back limp. */
  const fallFaint = (bi: number, tk: number, lead: boolean) => {
    if (!lead) add({ dur: FALL_MS.sway * tk * 0.7, beatIndex: bi, B: swayBody(C), trunk: ss, ground: 'lift', kind: 'pose', fromJ: firstJ() });
    const t0 = tAcc;
    const bk = buckleBody(C);
    const T1 = FALL_MS.buckle * tk, T2 = FALL_MS.seatFaint * tk;
    add({ dur: T1, beatIndex: bi, B: bk, trunk: (u) => Math.pow(u, 1.6), head: win(0, 0.5), ground: 'lift', kind: 'pose', falling: true });
    const behind = Math.min(C.feet.l.z, C.feet.r.z) - 0.3;
    const seat = resolved(seatBody(C, behind, { slump: true, hands: 'limp' }));
    // the drop goes on at the speed the buckle reached (no stop in a crouch), still speeding up
    const d1 = C.hyStand - bk.hy, d2 = bk.hy - seat.hy;
    const v0 = Math.min(1.6, Math.max(0, (1.6 * d1 / T1) * T2 / Math.max(0.05, d2)));
    const cont = (u: number) => v0 * u + (1 - v0) * u * u;
    add({ dur: T2, beatIndex: bi, B: seat, trunk: cont, hy: cont, ground: 'lift', kind: 'pose', falling: true });
    fallMs.push([t0, tAcc]);
    const sp = supineBody(C, behind + 0.03, { limp: C.side });
    add({ dur: FALL_MS.toppleFaint * tk, beatIndex: bi, B: sp, trunk: (u) => Math.pow(u, 1.7), arms: { l: win(0.2, 1), r: win(0.2, 1) }, head: win(0.4, 1), ground: 'touch', kind: 'pose' });
    down = { kind: 'supine', B: sp };
  };

  // ---- the get-ups ----
  /** From hands and knees (fours at kneeZ, heading yaw): half kneel, push up, stand. */
  const upFromFours = (bi: number, tk: number) => {
    const fo = cur;
    const downK = C.side; // the tripping side's knee stays down
    const fr = solveBody(fo, rest);
    const kf = fkFull(fr.joints, fr.root);
    const kp = kf.pos[`${downK}_knee`];
    const hk = halfKneelBody(C, downK, kp.x, kp.z, fo.yaw);
    const up = other(downK);
    add({ dur: FALL_MS.toHalf * tk, beatIndex: bi, B: hk, trunk: win(0, 0.75), hy: win(0, 0.75), legs: { [up]: win(0.3, 1), [downK]: win(0, 0.6) }, arms: { [up]: win(0.3, 0.95), [downK]: win(0.45, 1) }, head: win(0, 0.7), ground: 'lift', arc: 0.12, kind: 'pose' });
    const mid = riseMidBody(C, hk, downK);
    add({ dur: FALL_MS.riseMid * tk, beatIndex: bi, B: mid, trunk: ss, legs: { [downK]: win(0, 0.7) }, ground: 'lift', kind: 'pose' });
    const frP = mid.legs[up] as LegPlant;
    const yaw = fo.yaw;
    const side2 = yawRot(yaw, [sx(downK) * 0.2, 0, 0]);
    const feet = up === 'r' ? { r: { x: frP.x, z: frP.z }, l: { x: frP.x + side2.x, z: frP.z + side2.z } } : { l: { x: frP.x, z: frP.z }, r: { x: frP.x + side2.x, z: frP.z + side2.z } };
    const S = standBody(C, feet, yaw);
    for (const s of ['l', 'r'] as const) (S.legs[s] as LegPlant).yaw = yaw;
    add({ dur: FALL_MS.riseStand * tk, beatIndex: bi, B: S, trunk: ss, legs: { [downK]: win(0.1, 0.8) }, arms: { l: win(0.3, 1), r: win(0.3, 1) }, ground: 'lift', arc: 0.07, kind: 'pose' });
  };
  const upFromProne = (bi: number, tk: number) => {
    const pr = cur;
    const press = pressBody(C, pr.pz, pr.yaw, pr.px);
    add({ dur: FALL_MS.press * tk, beatIndex: bi, B: press, trunk: ss, arms: { l: win(0, 0.8), r: win(0.15, 1) }, ground: 'touch', kind: 'pose' });
    // push up: the hands stay, the knees come under the hips
    const hz = (press.arms.l as ArmHand).point[2];
    const kneeZ = hz - 0.47 * Math.sin(72 * DEG) - 0.04;
    const fo = resolved(foursBody(C, kneeZ, { pitch: 72, reach: 0.04, headUp: 22, yaw: pr.yaw, x: pr.px }));
    fo.arms = { l: press.arms.l, r: press.arms.r };
    add({ dur: FALL_MS.push * tk, beatIndex: bi, B: fo, trunk: ss, legs: { l: win(0.1, 0.85), r: win(0.2, 0.95) }, ground: 'touch', kind: 'pose' });
    upFromFours(bi, tk);
  };
  const upFromBack = (bi: number, tk: number) => {
    const turn: 'l' | 'r' = other(C.side);
    const pz = cur.pz;
    const hs = hookSitBody(C, pz, undefined);
    add({ dur: (down?.kind === 'sit' ? 650 : FALL_MS.sitUp) * tk, beatIndex: bi, B: hs, trunk: ss, legs: { l: win(0, 0.75), r: win(0.1, 0.85) }, arms: { l: win(0.02, 1), r: win(0.02, 1) }, head: win(0, 0.6), ground: 'touch', kind: 'pose' });
    const ht = hookSitBody(C, pz, turn);
    add({ dur: FALL_MS.turnHands * tk, beatIndex: bi, B: ht, trunk: ss, arms: { l: win(0, 0.8), r: win(0.1, 0.9) }, ground: 'touch', kind: 'pose' });
    // onto hands and knees facing the turned side: the hands stay, the hips lift and swing over
    const yaw = sx(turn) * 70;
    const hl = ht.arms.l as ArmHand, hr = ht.arms.r as ArmHand;
    const hcx = (hl.point[0] + hr.point[0]) / 2, hcz = (hl.point[2] + hr.point[2]) / 2;
    const back = yawRot(yaw, [0, 0, -(0.47 * Math.sin(72 * DEG) + 0.04)]);
    const fo = resolved(foursBody(C, hcz + back.z, { pitch: 72, reach: 0.04, headUp: 22, yaw, x: hcx + back.x }));
    add({ dur: FALL_MS.toFours * tk, beatIndex: bi, B: fo, trunk: ss, legs: { l: win(0.05, 0.9), r: win(0.15, 1) }, arms: { l: win(0.3, 1), r: win(0.3, 1) }, ground: 'touch', kind: 'pose' });
    upFromFours(bi, tk);
  };
  const getUp = (bi: number, tk: number) => {
    const k = down?.kind ?? run.settle;
    if (k === 'prone') upFromProne(bi, tk);
    else if (k === 'fours') upFromFours(bi, tk);
    else upFromBack(bi, tk);
    down = undefined;
  };

  // ---- the run's beats ----
  if (run.startsDown) {
    const B = run.settle === 'prone' ? proneBody(C, C.pz - 0.1, side) : run.settle === 'fours' ? resolved(foursBody(C, C.pz, { pitch: 72, reach: 0.04, headUp: 22 })) : run.settle === 'sit' ? resolved(seatBody(C, C.pz - 0.1, { lean: -20 })) : supineBody(C, C.pz - 0.1);
    cur = B; first = false;
    down = { kind: run.settle, B };
  }
  const leads = run.beats.filter((b) => b.role === 'lead');
  let floorT0 = -1;
  for (const b of run.beats) {
    const tk = TEMPO_K[String(b.tempo ?? 'normal')] ?? 1;
    const t0 = tAcc;
    if (b.role === 'lead') {
      const last = b === leads[leads.length - 1];
      const ld = Math.max(250, Math.min(1400, b.budgetMs ?? 0));
      if (run.kind === 'faint') add({ dur: Math.max(FALL_MS.sway * tk, ld), beatIndex: b.beatIndex, B: swayBody(C), trunk: ss, ground: 'lift', kind: 'pose', fromJ: firstJ() });
      else if (!last) {
        // an earlier wobble: arms out, a small lean, a little give in the knees
        const W = standBody(C);
        W.hy -= 0.02; Object.assign(W, trunkOf(run.kind === 'forward' ? 8 : -8, 0.6));
        W.arms = { l: { kind: 'dir', upper: [0.95, 0.2, 0.2], fore: [0.9, 0.35, 0.25] }, r: { kind: 'dir', upper: [0.95, 0.2, 0.2], fore: [0.9, 0.35, 0.25] } };
        add({ dur: Math.max(450, Math.min(900, ld)) * tk, beatIndex: b.beatIndex, B: W, trunk: ss, ground: 'lift', kind: 'pose', fromJ: firstJ() });
      } else if (run.kind === 'forward') {
        add({ dur: FALL_MS.trip * tk * 1.15, beatIndex: b.beatIndex, B: tripBody(C), trunk: ss, arms: { l: win(0, 0.8, reachOut), r: win(0, 0.8, reachOut) }, ground: 'lift', arc: 0.09, kind: 'pose', fromJ: firstJ(), falling: true });
        fallMs.push([t0, tAcc]);
      } else {
        add({ dur: (run.slip ? FALL_MS.slip : FALL_MS.teeter) * tk * 1.2, beatIndex: b.beatIndex, B: run.slip ? slipBody(C) : teeterBody(C), trunk: ss, arms: { l: win(0, 0.7, reachOut), r: win(0, 0.7, reachOut) }, ground: 'lift', kind: 'pose', fromJ: firstJ(), falling: true });
        fallMs.push([t0, tAcc]);
      }
    } else if (b.role === 'fall') {
      const lead = leads.length > 0 && run.kind !== 'faint' ? true : run.kind === 'faint' && leads.length > 0;
      if (run.kind === 'forward') fallForward(b.beatIndex, tk, lead);
      else if (run.kind === 'backward') fallBackward(b.beatIndex, tk, lead);
      else fallFaint(b.beatIndex, tk, lead);
      floorT0 = tAcc;
      // the beat's remaining time on the floor (a stunned moment)
      const want = b.alsoRise ? FALL_MS.floorMin : Math.max(FALL_MS.floorMin, Math.min(2400, (b.budgetMs ?? 0) - (tAcc - t0)));
      hold(b.beatIndex, want * (b.alsoRise ? 1 : 1));
      if (b.alsoRise) { floorMs.push([floorT0, tAcc]); floorT0 = -1; getUp(b.beatIndex, tk); }
    } else if (b.role === 'floor') {
      if (floorT0 < 0) floorT0 = tAcc;
      dazed(b.beatIndex, Math.max(FALL_MS.floorMin, Math.min(3000, b.budgetMs ?? FALL_MS.floorDefault)), down?.kind ?? run.settle);
    } else {
      // rise: a beat of stillness first if nothing held down yet
      if (floorT0 < 0) floorT0 = tAcc;
      if (tAcc - floorT0 < 500) hold(b.beatIndex, run.startsDown ? 700 : 500 - (tAcc - floorT0));
      floorMs.push([floorT0, tAcc]); floorT0 = -1;
      getUp(b.beatIndex, tk);
      hold(b.beatIndex, 250);
    }
    beatMs.set(b.beatIndex, [t0, tAcc]);
  }
  if (floorT0 >= 0) floorMs.push([floorT0, tAcc]);
  for (let i = fallMs.length - 1; i > 0; i--) if (fallMs[i][0] - fallMs[i - 1][1] < 5) { fallMs[i - 1][1] = fallMs[i][1]; fallMs.splice(i, 1); }
  const endsDown = !!down;

  // ---- frames ----
  const keys: FallKey[] = [];
  if (run.startsDown) {
    const fr = solveBody(segs[0]?.A ?? cur, rest);
    keys.push({ tMs: 0, joints: fr.joints, root: fr.root, beatIndex: run.beats[0].beatIndex, kind: 'hold' });
  }
  let t = 0;
  segs.forEach((sg) => {
    const n = Math.max(1, Math.round(sg.dur / FRAME_MS));
    for (let i = 1; i <= n; i++) {
      const u = i / n;
      const tt = t + (sg.dur * i) / n;
      const w = sg.trunk(u);
      const A = sg.A, B = sg.B;
      const Q = cloneB(B);
      const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
      Q.px = lerp(A.px, B.px, w); Q.pz = lerp(A.pz, B.pz, w); Q.yaw = lerp(A.yaw, B.yaw, w);
      Q.hy = lerp(A.hy, B.hy, (sg.hy ?? sg.trunk)(u));
      const wo = (sg.orient ?? sg.trunk)(u);
      Q.pelvis = slerpE(A.pelvis, B.pelvis, wo); Q.spine = slerpE(A.spine, B.spine, wo); Q.chest = slerpE(A.chest, B.chest, wo);
      const wh = (sg.head ?? sg.trunk)(u);
      Q.neck = slerpE(A.neck, B.neck, wh); Q.head = slerpE(A.head, B.head, wh);
      if (sg.breath) Q.chest = [Q.chest[0] - 0.9 * Math.sin((2 * Math.PI * tt) / 3400), Q.chest[1], Q.chest[2]];
      const mix: Mix = { legs: { l: [A.legs.l, B.legs.l, 1], r: [A.legs.r, B.legs.r, 1] }, arms: { l: [A.arms.l, B.arms.l, 1], r: [A.arms.r, B.arms.r, 1] } };
      for (const s of ['l', 'r'] as const) {
        const wl = (sg.legs?.[s] ?? sg.trunk)(u);
        const a = A.legs[s], b = B.legs[s];
        if (a.kind === 'plant' && b.kind === 'plant') {
          const moved = Math.hypot(a.x - b.x, a.z - b.z) > 0.02;
          mix.legs[s] = [{ kind: 'plant', x: lerp(a.x, b.x, wl), z: lerp(a.z, b.z, wl), pitch: lerp(a.pitch, b.pitch, wl), lift: lerp(a.lift ?? 0, b.lift ?? 0, wl) + (moved ? (sg.arc ?? 0.04) * Math.sin(Math.PI * wl) : 0), yaw: lerp(a.yaw ?? A.yaw, b.yaw ?? B.yaw, wl) }, b, 0];
        } else if (a.kind === 'aim' && b.kind === 'aim') {
          const L = (p: Dir, q: Dir): Dir => [lerp(p[0], q[0], wl), lerp(p[1], q[1], wl), lerp(p[2], q[2], wl)];
          mix.legs[s] = [{ kind: 'aim', knee: L(a.knee, b.knee), ankle: L(a.ankle, b.ankle), point: lerp(a.point, b.point, wl) }, b, 0];
        } else mix.legs[s] = [a, b, wl];
        const wa = (sg.arms?.[s] ?? sg.trunk)(u);
        const p = A.arms[s], q = B.arms[s];
        if (p.kind === 'hand' && q.kind === 'hand') {
          const L = (x: Dir, y: Dir): Dir => [lerp(x[0], y[0], wa), lerp(x[1], y[1], wa), lerp(x[2], y[2], wa)];
          const moved = Math.hypot(p.point[0] - q.point[0], p.point[2] - q.point[2]) > 0.03;
          const pt = L(p.point, q.point);
          if (moved) {
            // a hand moving on the floor lifts and goes around the body (out from the pelvis), not through it
            const ox = pt[0] - Q.px, oz = pt[2] - Q.pz, d = Math.hypot(ox, oz) || 1;
            const bump = Math.sin(Math.PI * wa);
            pt[1] += 0.08 * bump; pt[0] += (ox / d) * 0.16 * bump; pt[2] += (oz / d) * 0.16 * bump;
          }
          mix.arms[s] = [{ kind: 'hand', point: pt, fingers: L(p.fingers, q.fingers), palm: L(p.palm, q.palm), swivel: lerp(p.swivel ?? 10, q.swivel ?? 10, wa) }, q, 0];
        } else mix.arms[s] = [p, q, wa];
      }
      const frame = solveBody(Q, rest, mix, sg.ground);
      let j = frame.joints;
      if (sg.fromJ) {
        const bw = ss(u);
        const j2 = { ...j } as JointPose;
        for (const nm of ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) j2[nm] = slerpE(sg.fromJ[nm], j[nm], bw);
        j = j2;
      }
      keys.push({ tMs: Math.round(tt), joints: j, root: { x: frame.root.x, y: frame.root.y, z: frame.root.z, yaw: frame.root.yaw }, beatIndex: sg.beatIndex, kind: i === n ? sg.kind : 'hold' });
    }
    t += sg.dur;
  });
  // standing at the end: the rest pose exactly (the run hands back to the beats / the layers)
  if (!endsDown && keys.length) {
    const last = keys[keys.length - 1];
    last.joints = { ...rest };
    last.root = { ...last.root, y: groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 }) };
  }
  return { keys, durationMs: Math.round(t), endsDown, fallMs, floorMs, beatMs };
}
