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
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName, Tempo } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, OFFSETS, eulerToQuat, fkFull, groundOffset, quatToEuler, yawQuat, type FkResult, type JointPose } from './skeleton.js';
import { ankleFrom, solveLeg } from './gait.js';
import { solveArm, type HandTarget } from './floorreach.js';
import { LIE_LEGS, getPose, leftArm, lieOn, mirrorEuler, mirrorJoints, resolvePoses } from './poses.js';
import type { BeatDecision } from './types.js';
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
  /** A lying run's beat (lieRunOf): the floor pose it lies in and its arm / head picks (the floor pose's variant). */
  lie?: LieBeat;
  /** (lying) the rise goes up onto all fours only (the beat's legs are on all fours). */
  riseFours?: boolean;
  /** (lying, HUMANOID_LIE_TO) the rise goes up into this low posture only, and the run goes on from there. */
  low?: LowPose;
}
/** Low postures a lying run gets down from (HUMANOID_LIE_FROM) or up into (HUMANOID_LIE_TO). */
export type LowPose = 'fours' | 'kneel_l' | 'kneel_r' | 'crouch' | 'squat' | 'sit';
/** Legs poses by the low posture they hold. */
export const LOW_LEGS: Readonly<Record<string, LowPose>> = { all_fours: 'fours', crawl: 'fours', kneel_left: 'kneel_l', kneel_right: 'kneel_r', crouch: 'crouch', squat: 'squat', sit: 'sit' };
const envOff = (k: string): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k] === '0';
/** A lying run gets down from a crouch, squat, kneel or floor sit where the body is (env HUMANOID_LIE_FROM=0: it stands up first / plays the floor sit). */
export const lieFromOn = (): boolean => !envOff('HUMANOID_LIE_FROM');
/** A lying run gets up into a low next beat (sit, kneel, crouch, squat, all fours) and goes on from there (env HUMANOID_LIE_TO=0: up to standing, or onto all fours and the run ends). */
export const lieToOn = (): boolean => !envOff('HUMANOID_LIE_TO');
/** A lying run's phases are timed for the hands too (env HUMANOID_LIE_SMOOTH=0: the knees and feet only, after its first phase). */
export const lieSmoothOn = (): boolean => !envOff('HUMANOID_LIE_SMOOTH');
/** Lying arms turning between two poses move the forearm by the elbow's bend and bend plane (docs/gen-bench.md "Low transitions"; env HUMANOID_ARM_BEND=0: as before). */
export const armBendOn = () => !envOff('HUMANOID_ARM_BEND');
/** Floor phases between the half kneel, kneeling up, all fours and the seat go the direct way (docs/gen-bench.md "Low transitions"; env HUMANOID_FLOOR_PATH=0: as before). */
export const floorPathOn = (): boolean => !envOff('HUMANOID_FLOOR_PATH');
/** A lying run turns between the back and the front by a log roll along the floor (env HUMANOID_LOG_ROLL=0: up onto all fours and down the other way). */
export const logRollOn = (): boolean => !envOff('HUMANOID_LOG_ROLL');
/** A beat of a lying run: on the back or the front, with the beat's arm and head picks. */
export interface LieBeat { pose: 'supine' | 'prone'; arms: { l: string; r: string }; head: string }
export interface FallRun {
  beats: FallBeat[];
  kind: FallKind;
  /** The floor pose the fall settles in (or the run starts in). */
  settle: FloorPose;
  /** The run starts on the floor (no fall: "get up off the floor"); the clip opens in `settle`. */
  startsDown: boolean;
  /** A backward slip (one foot shoots out) rather than a topple. */
  slip?: boolean;
  /** A deliberate lie-down (lieRunOf): the 'fall' beat gets down to the floor (no balance loss), the floor beats rest. */
  lie?: boolean;
  /** (lying) the beat before is on all fours: the way down starts from there. */
  lieFromFours?: boolean;
  /** (lying, HUMANOID_LIE_FROM) the beat before is in this low posture (not all fours): the way down starts from there. */
  lieFrom?: Exclude<LowPose, 'fours'>;
  /** (lying) the knee a half kneel of the run puts down (a kneel the run starts from or rises into). */
  lieSide?: 'l' | 'r';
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

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; active?: Partial<Record<string, boolean>>; returnToRest?: boolean; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; body?: Partial<Record<string, string>> }[] } }

/**
 * The fall run of a decision: the lose-balance beat(s) before the fall (if any), the fall beat, the beats on the floor
 * and the beat that gets up (the run ends there). "Get up off the floor" (no fall): the run starts at the first beat
 * on the floor. Undefined when the prompt neither falls nor gets up off the floor.
 */
export function fallRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): FallRun | undefined {
  if (!FALL_STAGING.on) return undefined;
  const prompt = (d.prompt ?? '').toLowerCase();
  if (!namesFall(prompt)) return lieRunOf(d);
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

/**
 * A deliberate lie-down (docs/gen-bench.md "Lying down"): the first beat whose legs (as held: poses.ts resolvePoses)
 * lie on the floor (poses.ts LIE_LEGS: lie_back, lie_front) gets down to the floor, the beats after it that still lie
 * rest there (turning over between the back and the front when their legs say so), and the first beat with other
 * legs gets back up (the run ends there). Later lying beats are not staged (they play the floor sit). Undefined when no
 * beat lies down, or HUMANOID_LIE=0.
 */
export function lieRunOf(d: { beats: readonly BeatLike[] }): FallRun | undefined {
  if (!lieOn()) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.some((b) => LIE_LEGS[b.poses?.legs ?? ''])) return undefined;
  const eff = resolvePoses(beats as unknown as BeatDecision[]);
  let k = eff.findIndex((p) => LIE_LEGS[p.legs]);
  if (k < 0) return undefined;
  // (HUMANOID_LIE_CURL) a crouch / squat between a beat on the floor (all fours, a kneel, a floor sit) and the first
  // lying beat is the body curling down onto its side, not standing half up between them (roll_dog: all fours ->
  // "tips onto the left side and curls up" picked as a crouch -> on the back): that beat lies down already, as the
  // lying beat after it lies, with its own arms and head
  const curl = lieCurlOn() && k >= 2 && ['crouch', 'squat'].includes(eff[k - 1].legs) && ['all_fours', 'crawl', 'kneel_left', 'kneel_right', 'sit'].includes(eff[k - 2].legs);
  const lieLegs = curl ? eff[k].legs : '';
  if (curl) k -= 1;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const lieOf = (i: number): LieBeat => ({ pose: LIE_LEGS[curl && i === k ? lieLegs : eff[i].legs], arms: { l: eff[i].left_arm, r: eff[i].right_arm }, head: eff[i].head });
  const out: FallBeat[] = [{ beatIndex: beats[k].beatIndex, budgetMs: budget(beats[k]), tempo: beats[k].tempo, role: 'fall', lie: lieOf(k) }];
  const lieTo = lieToOn();
  let lowAt: LowPose | undefined;
  for (let i = k + 1; i < beats.length; i++) {
    const b = beats[i];
    // (a low beat after it, HUMANOID_LIE_TO: up into that posture only, and the run goes on: lying again, another low
    // posture higher up, or standing up from there)
    const low = lieTo ? LOW_LEGS[eff[i].legs] : undefined;
    if (low && !LIE_LEGS[eff[i].legs]) {
      if (lowAt && (LOW_RANK[low] < LOW_RANK[lowAt] || (LOW_RANK[low] === LOW_RANK[lowAt] && low !== lowAt))) break;
      out.push({ beatIndex: b.beatIndex, budgetMs: budget(b), tempo: b.tempo, role: 'rise', low });
      lowAt = low;
      continue;
    }
    // (a beat on all fours after it: up onto all fours only, held there)
    if (!LIE_LEGS[eff[i].legs]) { out.push({ beatIndex: b.beatIndex, budgetMs: budget(b), tempo: b.tempo, role: 'rise', ...(!lieTo && ['all_fours', 'crawl'].includes(eff[i].legs) ? { riseFours: true } : {}) }); break; }
    lowAt = undefined;
    out.push({ beatIndex: b.beatIndex, budgetMs: budget(b), tempo: b.tempo, role: 'floor', lie: lieOf(i) });
  }
  // (from all fours / a crawl the way down starts there: standing up to lie down again took 3 s)
  const fromFours = k > 0 && ['all_fours', 'crawl'].includes(eff[k - 1].legs);
  // (from a crouch, squat, kneel or floor sit too, HUMANOID_LIE_FROM)
  const from = k > 0 && lieFromOn() ? LOW_LEGS[eff[k - 1].legs] : undefined;
  const lieFrom = from && from !== 'fours' ? from : undefined;
  const kn = [lieFrom, ...out.map((b) => b.low)].find((p) => p === 'kneel_l' || p === 'kneel_r');
  return { beats: out, kind: 'backward', settle: LIE_LEGS[curl ? lieLegs : eff[k].legs] === 'prone' ? 'prone' : 'supine', startsDown: false, lie: true, ...(fromFours ? { lieFromFours: true } : {}), ...(lieFrom ? { lieFrom } : {}), ...(kn ? { lieSide: kn === 'kneel_l' ? 'l' as const : 'r' as const } : {}) };
}

/** A crouch / squat between a floor beat and lying lies down already (lieRunOf; docs/gen-bench.md "Low transitions"; env HUMANOID_LIE_CURL=0: as before). */
export const lieCurlOn = (): boolean => !envOff('HUMANOID_LIE_CURL');

/** Where a low posture is on the way up from the floor (a lying run's low beats only go up from one to the next). */
const LOW_RANK: Record<LowPose, number> = { sit: 1, fours: 3, kneel_l: 4, kneel_r: 4, crouch: 5, squat: 5 };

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

/** Aims a leg at knee / ankle targets, raised until the knee and the shin / foot clear the floor (the hinge keeps the
 *  thigh and shin lengths: where the targets are nearer than that the knee / ankle land lower). */
function clearLeg(j: JointPose, root: Parameters<typeof aimLeg>[1], s: 'l' | 'r', kn: Vector3, an: Vector3, pt: number): void {
  for (let it = 0; it < 5; it++) {
    aimLeg(j, root, s, kn, an, pt);
    const lc = legClearance(fkFull(j, root), s);
    if (lc.knee >= -0.002 && lc.shinFoot >= -0.002) break;
    if (lc.knee < -0.002) kn.y -= lc.knee * 1.2;
    if (lc.shinFoot < -0.002) an.y -= lc.shinFoot * 1.2;
  }
}

/** One leg's clearance above the floor (m): its thigh and knee, and its shin and foot. */
function legClearance(f: FkResult, s: 'l' | 'r'): { knee: number; shinFoot: number } {
  let knee = Infinity, shinFoot = Infinity;
  for (const [j, o, r] of SURFACE) {
    if (j !== `${s}_hip` && j !== `${s}_knee` && j !== `${s}_ankle`) continue;
    const y = V(o[0], o[1], o[2]).applyQuaternion(f.rot[j]).add(f.pos[j]).y - r;
    if (j === `${s}_ankle` || (j === `${s}_knee` && o[1] !== 0)) shinFoot = Math.min(shinFoot, y); else knee = Math.min(knee, y);
  }
  return { knee, shinFoot };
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

/** (HUMANOID_LEG_TWIST) A leg aimed nearly straight has no bend plane to set its turn about the thigh (the ankle a few
 *  mm off the knee line decides it): its hip loses its turn about the thigh, fully when straight and none from a 25 deg
 *  bend (the lying legs straightening snapped the foot 50-100 deg round in a frame). */
function steadyTwist(j: JointPose, s: 'l' | 'r'): void {
  const flex = j[`${s}_knee`][0];
  if (flex >= 25) return;
  const qa = eulerToQuat(j[`${s}_hip`]);
  const qs = new Quaternion().setFromUnitVectors(V(0, -1, 0), V(0, -1, 0).applyQuaternion(qa));
  // the turn about the thigh (its own axis), taken the near way round (a bend plane facing back is the same leg turned
  // half round, the knee a few degrees off straight), and eased out as the knee straightens
  const qt = qs.clone().invert().multiply(qa);
  let tw = 2 * Math.atan2(qt.y, qt.w);
  tw = Math.atan2(Math.sin(tw), Math.cos(tw));
  // (turned the near way round, the knee bends the other way: it goes straight instead of into the floor)
  if (Math.abs(tw) > Math.PI / 2) { tw -= Math.sign(tw) * Math.PI; j[`${s}_knee`] = [flex * Math.max(0, (flex - 10) / 15), 0, 0]; }
  tw *= flex / 25;
  j[`${s}_hip`] = quatToEuler(qs.multiply(new Quaternion().setFromAxisAngle(V(0, 1, 0), tw)));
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
export interface Mix { legs: { l: [LegP, LegP, number]; r: [LegP, LegP, number] }; arms: { l: [ArmP, ArmP, number]; r: [ArmP, ArmP, number] }; /** Two direction poses blend by turning the limb directions too (lying arms sweep along the floor). */ arcArms?: boolean; /** A planted foot and a knee-down leg blend by position on an arc (lying runs). */ arcLegs?: boolean }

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
      if (!m || m[2] >= 0.999 || m[2] <= 0.001) {
        const lp = m ? (m[2] >= 0.999 ? m[1] : m[0]) : B.legs[s];
        legJoints(j, root, B, s, lp);
        if (lp.kind === 'aim' && legTwistOn()) steadyTwist(j, s);
        continue;
      }
      const a = { ...j }, b = { ...j };
      legJoints(a, root, B, s, m[0]); legJoints(b, root, B, s, m[1]);
      if (mix?.arcLegs && m[0].kind !== m[1].kind) {
        // a foot planted <-> a knee down (lying runs): the knee and the ankle move between their two places, lifted on
        // an arc (a joint blend sweeps the shin through the floor, and the frame's out-of-floor lift bobs the body)
        const fa = fkFull(a, root), fb = fkFull(b, root), w = m[2], up = 0.1 * Math.sin(Math.PI * w);
        const kn = fa.pos[`${s}_knee`].clone().lerp(fb.pos[`${s}_knee`], w), an = fa.pos[`${s}_ankle`].clone().lerp(fb.pos[`${s}_ankle`], w);
        kn.y += up; an.y += up;
        const pt = lerp(a[`${s}_ankle`][0], b[`${s}_ankle`][0], w);
        clearLeg(j, root, s, kn, an, pt);
        continue;
      }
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
    if ((m[0].kind === 'hand') !== (m[1].kind === 'hand') || (mix?.arcArms && m[0].kind === 'dir' && m[1].kind === 'dir')) {
      // a direction pose to / from a hand target: the upper arm and forearm directions turn from one to the other (the
      // shortest joint-rotation path between them can leave the shoulder's range, where the projection flips the arm)
      const da = armDirs(a, s), db = armDirs(b, s);
      const u = m[2];
      // great-circle turn at an even rate (a straight blend of near-opposite directions whips through the middle)
      const Wu = (x: Vector3, y: Vector3, w: number): Dir => {
        const ang = x.angleTo(y);
        if (ang < 1e-3) return [y.x, y.y, y.z];
        let axis = new Vector3().crossVectors(x, y);
        if (axis.length() < 1e-4) axis = new Vector3().crossVectors(x, V(0, 0, 1)).length() > 1e-3 ? new Vector3().crossVectors(x, V(0, 0, 1)) : V(1, 0, 0);
        const r = x.clone().applyAxisAngle(axis.normalize(), ang * w);
        return [r.x, r.y, r.z];
      };
      const W = (x: Vector3, y: Vector3): Dir => Wu(x, y, u);
      const wrist = slerpE((a[`${s}_wrist`] ?? [0, 0, 0]) as Euler, (b[`${s}_wrist`] ?? [0, 0, 0]) as Euler, u);
      const up = W(da.upper, db.upper);
      let fo = W(da.fore, db.fore);
      if (armBendOn()) {
        // (HUMANOID_ARM_BEND) the forearm by the elbow's bend and its bend plane about the upper arm: the bend goes
        // evenly from one end's to the other's, the plane turns the short way round the upper arm as it moves. The
        // forearm turning on its own circle went behind the chest (into the floor, lying on the back), past what the
        // shoulder's rotation reaches, and the projection back into range swung the arm 130 deg in a frame (the hands
        // going behind the head). Only where the forearm's own turn would go to the floor side of the chest or turn
        // half round, and only when this way stays off the floor side itself.
        const plane = (d: Vector3, f: Vector3) => { const n = f.clone().addScaledVector(d, -f.dot(d)); return n.length() > 1e-4 ? n.normalize() : undefined; };
        const pa = plane(da.upper, da.fore), pb = plane(db.upper, db.fore);
        const foreAt = (w: number): Vector3 => {
          const U = V(...Wu(da.upper, db.upper, w));
          const carry = (v: Vector3, from: Vector3) => { const ax = new Vector3().crossVectors(from, U); return ax.length() < 1e-6 ? v.clone() : v.clone().applyAxisAngle(ax.normalize(), from.angleTo(U)); };
          const bA = carry(pa ?? pb!, da.upper), bB = carry(pb ?? pa!, db.upper);
          const ang = Math.atan2(new Vector3().crossVectors(bA, bB).dot(U), bA.dot(bB));
          const bp = bA.applyAxisAngle(U, ang * w);
          bp.addScaledVector(U, -bp.dot(U)).normalize();
          const beta = lerp(da.upper.angleTo(da.fore), db.upper.angleTo(db.fore), w);
          return U.clone().multiplyScalar(Math.cos(beta)).addScaledVector(bp, Math.sin(beta));
        };
        // the floor's side of the chest (world down in the chest frame, the left-arm convention)
        const fl = V(0, -1, 0).applyQuaternion(fkFull(j, root).rot.chest.clone().invert());
        if (s === 'r') fl.x = -fl.x;
        const half = new Vector3().addVectors(da.fore, db.fore);
        const old = V(...Wu(da.fore, db.fore, 0.5));
        // (the trunk lying or near it: upright, on a wall or kneeling, the arms turn as before)
        const bad = fl.y > -0.5 && ((half.length() > 1e-3 && old.dot(fl) > 0.25) || da.fore.dot(db.fore) < -0.2);
        if ((pa || pb) && bad && foreAt(0.5).dot(fl) < 0.25) { const r = foreAt(u); fo = [r.x, r.y, r.z]; }
      }
      let L = leftArm(up, fo, s === 'l' ? wrist : mirrorEuler(wrist)) as Partial<JointPose>;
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
export function proneBody(c: FallCtx, pz: number, side: 'l' | 'r', yaw = 0, px?: number): Body {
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
export function supineBody(c: FallCtx, pz: number, opts: { limp?: 'l' | 'r' } = {}): Body {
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

/** (HUMANOID_FLOOR_PATH) Between the half kneel `A2` (its front leg `pl` as the aim it solves to) and kneeling up on
 *  both knees `K`: the front foot off the floor with the knee bent, the knee folded with the foot rising behind it, the
 *  thigh going down (posture.ts KNEEL_LIFT_J, the other way round); the down knee and its foot stay on their spots. */
function frontLegStages(A2: Body, K: Body, pl: 'l' | 'r', rest: JointPose, up = false): Body[] {
  const dn = other(pl);
  const fa = solveBody(A2, rest), fA = fkFull(fa.joints, fa.root);
  const stage = (hk: [number, number, number], w: number): Body => {
    const S = cloneB(K);
    S.arms = cloneB(A2).arms;
    S.hy = lerp(A2.hy, K.hy, w); S.px = lerp(A2.px, K.px, w); S.pz = lerp(A2.pz, K.pz, w); S.yaw = A2.yaw; S.ground = 'lift';
    Object.assign(S, { pelvis: A2.pelvis, spine: A2.spine, chest: A2.chest });
    const P = V(S.px, S.hy, S.pz);
    const rel = (q: Vector3): Dir => { const d = yawRot(-S.yaw, [q.x - P.x, q.y - P.y, q.z - P.z]); return [d.x, d.y, d.z]; };
    S.legs[dn] = { kind: 'aim', knee: rel(fA.pos[`${dn}_knee`]), ankle: rel(fA.pos[`${dn}_ankle`]), point: fa.joints[`${dn}_ankle`][0] };
    const j = { ...fa.joints } as JointPose;
    j[`${pl}_hip`] = [hk[0], j[`${pl}_hip`][1], j[`${pl}_hip`][2]]; j[`${pl}_knee`] = [hk[1], 0, 0]; j[`${pl}_ankle`] = [hk[2], j[`${pl}_ankle`][1], j[`${pl}_ankle`][2]];
    const f = fkFull(j, { ...fa.root, x: S.px, y: S.hy - HIPS_Y, z: S.pz });
    S.legs[pl] = { kind: 'aim', knee: rel(f.pos[`${pl}_knee`]), ankle: rel(f.pos[`${pl}_ankle`]), point: hk[2] };
    return S;
  };
  // (getting up the knee leaves the floor sooner, nearer the kneel)
  return [up ? stage([-95, 140, 15], 0.3) : stage([-80, 145, 20], 0.45)];
}

/** (HUMANOID_FLOOR_PATH) The turned hook sit `ht` with both knees fallen to side `k` onto the floor: the near thigh on
 *  the floor out to that side, its foot in front of the groin; the far knee over it, its foot beside the far hip. */
function sideSitBody(ht: Body, turn: 'l' | 'r'): Body {
  const B = cloneB(ht);
  const k = sx(turn), far = other(turn);
  B.legs[turn] = { kind: 'aim', knee: [k * 0.3, -0.16, 0.33], ankle: [0, -0.15, 0.17], point: 50 };
  B.legs[far] = { kind: 'aim', knee: [k * 0.1, -0.13, 0.37], ankle: [-k * 0.18, -0.15, 0.1], point: 50 };
  B.pelvis = [-8, k * 8, k * 6];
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

// ---------- lying (lieRunOf) ----------
/** Getting down to lie is a little quicker than getting up (the get-up phases' times, scaled). */
export const LIE_DOWN_K = 0.72;
export const LIE_UP_K = 0.8;
export const LIE_TURN_K = 0.7;
/** A rigid move of a body (turned `dy` deg about the run's origin, then shifted): world contacts move, body-relative aims stay. */
function moveB(dy: number, tx: number, tz: number): (B: Body) => Body {
  return (B) => {
    const Q = cloneB(B);
    const P = (x: number, z: number): [number, number] => { const r = yawRot(dy, [x, 0, z]); return [r.x + tx, r.z + tz]; };
    [Q.px, Q.pz] = P(B.px, B.pz);
    Q.yaw = B.yaw + dy;
    for (const s of ['l', 'r'] as const) {
      const L = Q.legs[s];
      if (L.kind === 'plant') { [L.x, L.z] = P(L.x, L.z); if (L.yaw !== undefined) L.yaw += dy; }
      const A = Q.arms[s];
      if (A.kind === 'hand') {
        const [x, z] = P(A.point[0], A.point[2]);
        A.point = [x, A.point[1], z];
        const f = yawRot(dy, A.fingers), p = yawRot(dy, A.palm);
        A.fingers = [f.x, f.y, f.z]; A.palm = [p.x, p.y, p.z];
      }
    }
    return Q;
  };
}
/**
 * A body lying at rest (the floor pose of a lying run; `B` = the fall's supineBody / proneBody, placed): the legs long
 * on the floor and the head resting on it (the fall's poses rest on the bent knees / the feet, the head held 9-20 cm up,
 * the prone hands 10 cm off the floor where they cannot reach); on the back the palms on the floor by the hips, on the
 * front the forearms on the floor beside the head, the head turned onto a cheek (`side`).
 */
export function lieBody(B0: Body, kind: 'supine' | 'prone', rest: JointPose, side: 'l' | 'r'): Body {
  const B = cloneB(B0);
  if (kind === 'supine') {
    const leg = (s: 'l' | 'r'): LegAim => ({ kind: 'aim', knee: [sx(s) * 0.11, -0.01, 0.40], ankle: [sx(s) * 0.13, 0.02, 0.80], point: 45 });
    B.legs = { l: leg('l'), r: leg('r') };
    B.pelvis = [-90, 0, 0]; B.spine = [-1, 0, 0]; B.chest = [-1, 0, 0];
    B.neck = [-4, 0, 0]; B.head = [0, 0, 0];
    // the arms long by the sides, resting on the floor (a direction pose: the lying arms blend by their directions)
    for (const s of ['l', 'r'] as const) B.arms[s] = { kind: 'dir', upper: [0.28, -0.94, -0.2], fore: [0.2, -0.97, -0.1], wrist: [0, -20, 0] };
    return B;
  }
  const leg = (s: 'l' | 'r'): LegAim => ({ kind: 'aim', knee: [sx(s) * 0.11, -0.045, -0.44], ankle: [sx(s) * 0.12, -0.03, -0.85], point: 60 });
  B.legs = { l: leg('l'), r: leg('r') };
  B.pelvis = [89, 0, 0]; B.spine = [0, 0, 0]; B.chest = [0, 0, 0];
  B.neck = [2, sx(side) * 40, 0]; B.head = [0, sx(side) * 30, 0];
  // the forearms on the floor beside the head: the hands ahead of the shoulders, the elbows out
  const fr = solveBody(B, rest);
  const f = fkFull(fr.joints, fr.root);
  for (const s of ['l', 'r'] as const) {
    const sh = f.pos[`${s}_shoulder`];
    const d = yawRot(B.yaw, [sx(s) * -0.04, 0, 0.24]);
    const fw = yawRot(B.yaw, [-sx(s) * 0.4, 0, 1]);
    B.arms[s] = { kind: 'hand', point: [sh.x + d.x, HAND_Y + 0.01, sh.z + d.z], fingers: [fw.x, 0, fw.z], palm: [0, -1, 0], swivel: -30 };
  }
  return armsAsDirs(B, rest);
}
/** A lying body's direction-pose arms turned up off the floor until neither hand nor elbow is below it (HUMANOID_LIE_FLOOR):
 *  an arm out along the floor put the hand ~13 cm through it, and the solve then lifted the whole body that high off the
 *  floor onto the hand. */
export function floorArms(B0: Body, rest: JointPose): Body {
  let B = B0;
  for (let it = 0; it < 14; it++) {
    const fr = solveBody(B, rest, undefined, 'touch');
    const f = fkFull(fr.joints, fr.root);
    if (surfaceClearance(f, (p) => p === 'arm' || p === 'hand').min < 0.008) return B;
    const low = (q: 'l' | 'r') => Math.min(f.pos[`${q}_wrist`].y, f.pos[`${q}_elbow`].y);
    const s: 'l' | 'r' = low('l') < low('r') ? 'l' : 'r';
    const a = B.arms[s];
    if (a.kind !== 'dir') return B;
    B = cloneB(B);
    // up: the chest's front on the back, its back on the front
    const up = B.pelvis[0] < 0 ? 1 : -1;
    const n = (v: Dir): Dir => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
    B.arms[s] = { ...a, upper: n([a.upper[0], a.upper[1], a.upper[2] + up * 0.05]), fore: n([a.fore[0], a.fore[1], a.fore[2] + up * 0.09]) };
  }
  return B;
}
/** Lying arms are kept out of the floor (env HUMANOID_LIE_FLOOR=0: an arm through the floor lifts the body onto it). */
export const lieFloorOn = (): boolean => !envOff('HUMANOID_LIE_FLOOR');
/** The body with its hand-target arms turned into the direction poses they solve to (lying arms then blend by their
 *  directions, lieRest: a hand target near the floor can solve to a different elbow from one frame to the next). */
function armsAsDirs(B: Body, rest: JointPose): Body {
  if (B.arms.l.kind !== 'hand' && B.arms.r.kind !== 'hand') return B;
  const fr = solveBody(B, rest);
  const Q = cloneB(B);
  for (const s of ['l', 'r'] as const) {
    if (B.arms[s].kind !== 'hand') continue;
    const arm = { [`${s}_shoulder`]: fr.joints[`${s}_shoulder`], [`${s}_elbow`]: fr.joints[`${s}_elbow`] } as Partial<JointPose>;
    const d = armDirs(arm, s);
    const w = fr.joints[`${s}_wrist`];
    Q.arms[s] = { kind: 'dir', upper: [d.upper.x, d.upper.y, d.upper.z], fore: [d.fore.x, d.fore.y, d.fore.z], wrist: s === 'l' ? [...w] as Euler : mirrorEuler(w) };
  }
  return Q;
}
/**
 * On hands and knees with the hands really on the floor (lying runs): the get-up's all-fours (trunk pitched 72 deg)
 * holds the shoulders ~0.68 m up, out of the arms' reach, so its palms hang 8-12 cm above the floor; the back is
 * levelled to 87 deg (the shoulders come down onto the arms over the same palm spots). Other bodies are unchanged.
 */
function foursReach(B: Body, rest: JointPose): Body {
  if (B.legs.l.kind !== 'aim' || B.legs.r.kind !== 'aim' || B.arms.l.kind !== 'hand' || B.arms.r.kind !== 'hand' || B.pelvis[0] < 50) return B;
  const Q = cloneB(B);
  Object.assign(Q, trunkOf(87, 0.86));
  Q.hy = solveBody(Q, rest).root.y + HIPS_Y;
  return Q;
}
/** Arm picks by how a lying body plays them (the rest: by the side, the palm on the floor beside the hip). */
const LIE_ARM: Record<string, 'out' | 'up' | 'over' | 'head' | 'belly'> = {
  arm_out_side: 'out', wing_flap: 'out', flap: 'out', point_side: 'out', shrug: 'out',
  wave: 'up', point_forward: 'up', reach_forward: 'up', beckon: 'up', salute: 'up', fist_pump: 'up', pump_fist: 'up',
  raise_overhead: 'over',
  scratch_head: 'head', hand_to_forehead: 'head', hand_on_chin: 'head', hand_to_ear: 'head',
  hand_on_heart: 'belly', cross_chest: 'belly', elbow_bent: 'belly', clap: 'belly', paw: 'belly', guard: 'belly', hand_to_mouth: 'belly', cover_face: 'belly', hand_on_hip: 'belly',
};
/** Arm picks that prop a body lying on its front up on the elbows (reading, chin on the hands, looking ahead). */
const PROP_ARMS = new Set(['reach_forward', 'point_forward', 'hand_on_chin', 'hand_to_mouth', 'cover_face', 'elbow_bent', 'cross_chest', 'clap', 'paw']);
/** A world floor point `x` to the body's left and `z` ahead of its pelvis (its heading frame). */
const at = (B: Body, x: number, z: number): Dir => { const r = yawRot(B.yaw, [x, 0, z]); return [B.px + r.x, HAND_Y, B.pz + r.z]; };
/**
 * The lying body (the floor body `B` of supineBody / proneBody, placed) with a beat's picks: on the back the arms lie by
 * the sides, out on the floor, overhead, up to the sky, behind the head or on the belly, and the head turns to rest on
 * a cheek for a look to the side / a tilt; on the front the head rests on the forearms (turned to `side`), or the body
 * props up on its elbows (a reading / chin-in-hands pick, or looking up).
 */
export function lieVariant(B0: Body, L: LieBeat, rest: JointPose, side: 'l' | 'r'): Body {
  const B = cloneB(B0);
  const fwd = (s: 'l' | 'r', x: number, z: number): Dir => { const d = yawRot(B.yaw, [sx(s) * x, 0, z]); return [d.x, d.y, d.z]; };
  const look = L.head;
  if (L.pose === 'supine') {
    for (const s of ['l', 'r'] as const) {
      const k: string = LIE_ARM[L.arms[s]] ?? 'side';
      if (k === 'side') continue;
      if (k === 'out') B.arms[s] = { kind: 'dir', upper: [0.92, -0.2, -0.3], fore: [0.8, 0.15, -0.3], wrist: [0, -40, 0] };
      else if (k === 'over') B.arms[s] = { kind: 'dir', upper: [0.35, 0.92, -0.18], fore: [0.25, 0.96, -0.12] };
      else if (k === 'up') B.arms[s] = { kind: 'dir', upper: [0.12, 0.1, 1], fore: [0.08, 0.22, 1] };
      else if (k === 'head') B.arms[s] = { kind: 'dir', upper: [0.9, 0.42, -0.1], fore: [-0.85, 0.5, -0.16] };
      else B.arms[s] = { kind: 'dir', upper: [0.4, -0.6, 0.7], fore: [-0.86, -0.49, -0.15] };
    }
    const turn = look === 'look_left' || look === 'tilt_left' ? 1 : look === 'look_right' || look === 'tilt_right' ? -1 : 0;
    B.neck = look === 'look_down' ? [30, 0, 0] : [8, turn * 34, 0];
    B.head = look === 'look_down' ? [14, 0, 0] : [4, turn * 26, 0];
    return B;
  }
  const prop = look === 'look_up' || PROP_ARMS.has(L.arms.l) || PROP_ARMS.has(L.arms.r) || L.arms.l.startsWith('c_') || L.arms.r.startsWith('c_');
  if (L.arms.l === 'raise_overhead' || L.arms.r === 'raise_overhead') {
    // stretched out ahead on the floor
    for (const s of ['l', 'r'] as const) B.arms[s] = { kind: 'hand', point: at(B, sx(s) * 0.2, 0.98), fingers: fwd(s, 0, 1), palm: [0, -1, 0], swivel: 30 };
    B.neck = [-10, 0, 0]; B.head = [-6, 0, 0];
    return armsAsDirs(B, rest);
  }
  if (!prop) return B;
  // on the elbows: the chest up off the floor (the back arched 38 deg), the forearms on the floor ahead of the shoulders
  B.spine = [-18, 0, 0]; B.chest = [-20, 0, 0];
  const fr = solveBody(B, rest);
  const f = fkFull(fr.joints, fr.root);
  for (const s of ['l', 'r'] as const) {
    const sh = f.pos[`${s}_shoulder`];
    const d = yawRot(B.yaw, [sx(s) * -0.03, 0, 0.27]);
    B.arms[s] = { kind: 'hand', point: [sh.x + d.x, HAND_Y, sh.z + d.z], fingers: fwd(s, -0.25, 1), palm: [0, -1, 0], swivel: 70 };
  }
  B.neck = look === 'look_down' ? [8, 0, 0] : [-26, 0, 0];
  B.head = look === 'look_down' ? [10, 0, 0] : [-8, 0, 0];
  return armsAsDirs(B, rest);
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
  /** The whole pose blended from these joints (root at the run's origin, grounded) over the segment. */
  fromAll?: JointPose;
  breath?: boolean;
  kind: 'pose' | 'hold';
  /** Frames inside the fall (the balance loss to the landing). */
  falling?: boolean;
  /** Mix.arcArms (lying runs only). */
  arcArms?: boolean;
  /** Mix.arcLegs (lying runs only). */
  arcLegs?: boolean;
  /** The get-up phase this segment ends (the chain's low postures are found by it, not by place). */
  ends?: 'hook' | 'fours' | 'half' | 'mid';
  /** (HUMANOID_FLOOR_PATH) aimed legs blend by their joint angles (the knee and foot swing on the leg's own arcs). */
  jointLegs?: boolean;
  /** A log roll (HUMANOID_LOG_ROLL): A turns into B about the long axis `axis` (world) by `ang` (rad), kept on the floor. */
  roll?: { axis: Dir; ang: number };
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
export interface FallInput {
  run: FallRun; from: JointPose; rest: JointPose; seed?: number;
  /** (lying runs, HUMANOID_LIE_BUDGET) the run's time left in the clip's 15 s: the floor holds shorten, then the moves a little. */
  maxMs?: number;
}
/** A lying run is fitted to the time the clip has left (env HUMANOID_LIE_BUDGET=0: not). */
export const lieBudgetOn = (): boolean => !envOff('HUMANOID_LIE_BUDGET');
/** A nearly straight aimed leg keeps a steady turn about the thigh (docs/gen-bench.md "Low transitions"; env HUMANOID_LEG_TWIST=0: as before). */
export const legTwistOn = (): boolean => !envOff('HUMANOID_LEG_TWIST');
/** A lying run still too long at the last squeeze step shortens its floor holds again, not its moves (docs/gen-bench.md "Low transitions"; env HUMANOID_LIE_FIT=0: as before). */
export const lieFitOn = (): boolean => !envOff('HUMANOID_LIE_FIT');
/** Squeeze steps (fallRoutine): up to 1 the holds on the floor shorten (to half their floor), past 1 the phases' own
 *  times too, to 0.85x at 2 (the phases keep their ~1.1 m/s travel floors). */
const LIE_SQUEEZE = [0.35, 0.7, 1, 1.5, 2];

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
  let r = fallRoutineAt(inp, 0);
  if (!inp.run.lie || inp.maxMs === undefined || !lieBudgetOn()) return r;
  for (const sq of lieFitOn() ? [...LIE_SQUEEZE, 2.5, 3, 3.5] : LIE_SQUEEZE) {
    if (r.durationMs <= inp.maxMs) break;
    r = fallRoutineAt(inp, sq);
  }
  return r;
}

function fallRoutineAt(inp: FallInput, sq: number): FallRoutine {
  /** (lying) the floor holds' share kept, and the phases' time factor (fallRoutine's squeeze). */
  // (HUMANOID_LIE_FIT: past 2 only the holds shorten again, to an eighth of their floor at 3.5; the moves stay at 0.85x)
  const restK = 1 - Math.min(1, sq) * 0.5 - (sq > 2 ? 0.25 * Math.min(1.5, sq - 2) : 0), moveK = sq > 1 ? 1 - 0.15 * (Math.min(2, sq) - 1) : 1;
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const side: 'l' | 'r' = run.lieSide ?? (seed % 2 ? 'l' : 'r');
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
    if (floorPathOn()) {
      // (HUMANOID_FLOOR_PATH) up onto both knees first, then the front leg forward the way a kneel's knee comes up
      // (frontLegStages, played the other way): in one move the front foot swept down through the floor and was
      // planted early, and the out-of-floor lift raised the body 30 cm over the kneel and dropped it again
      const K = cloneB(fo);
      Object.assign(K, trunkOf(8, 0.6));
      K.arms = { l: { kind: 'dir', upper: [0.2, -0.92, 0.3], fore: [0.12, -0.75, 0.65] }, r: { kind: 'dir', upper: [0.2, -0.92, 0.3], fore: [0.12, -0.75, 0.65] } };
      K.neck = [4, 0, 0]; K.head = [0, 0, 0]; K.ground = 'touch';
      K.hy = solveBody(K, rest).root.y + HIPS_Y;
      const A2 = aimedLeg(hk, up);
      const st = frontLegStages(A2, K, up, rest, true).reverse();
      // (the trunk comes up as the front knee leaves the floor: no stop kneeling up)
      add({ dur: Math.max(650 * tk, travelMs(fo, st[0], false)), beatIndex: bi, B: st[0], trunk: ss, hy: ss, arms: { l: win(0, 0.8), r: win(0, 0.8) }, head: win(0, 0.7), ground: 'lift', kind: 'pose', jointLegs: true });
      for (const B of st.slice(1)) add({ dur: Math.max(220 * tk, travelMs(cur, B, false)), beatIndex: bi, B, trunk: ss, ground: 'lift', kind: 'pose', jointLegs: true });
      add({ dur: Math.max(220 * tk, travelMs(cur, hk, false)), beatIndex: bi, B: hk, trunk: ss, ground: 'lift', kind: 'pose', jointLegs: true, ends: 'half' });
    } else add({ dur: FALL_MS.toHalf * tk, beatIndex: bi, B: hk, trunk: win(0, 0.75), hy: win(0, 0.75), legs: { [up]: win(0.3, 1), [downK]: win(0, 0.6) }, arms: { [up]: win(0.3, 0.95), [downK]: win(0.45, 1) }, head: win(0, 0.7), ground: 'lift', arc: 0.12, kind: 'pose', ends: 'half' });
    const mid = riseMidBody(C, hk, downK);
    add({ dur: FALL_MS.riseMid * tk, beatIndex: bi, B: mid, trunk: ss, legs: { [downK]: win(0, 0.7) }, ground: 'lift', kind: 'pose', ends: 'mid' });
    const frP = mid.legs[up] as LegPlant;
    const yaw = fo.yaw;
    const side2 = yawRot(yaw, [sx(downK) * 0.2, 0, 0]);
    const feet = up === 'r' ? { r: { x: frP.x, z: frP.z }, l: { x: frP.x + side2.x, z: frP.z + side2.z } } : { l: { x: frP.x, z: frP.z }, r: { x: frP.x + side2.x, z: frP.z + side2.z } };
    const S = standBody(C, feet, yaw);
    for (const s of ['l', 'r'] as const) (S.legs[s] as LegPlant).yaw = yaw;
    add({ dur: FALL_MS.riseStand * tk, beatIndex: bi, B: S, trunk: ss, legs: { [downK]: win(0.1, 0.8) }, arms: { l: win(0.3, 1), r: win(0.3, 1) }, ground: 'lift', arc: 0.07, kind: 'pose' });
  };
  const upFromProne = (bi: number, tk: number, toFours = false) => {
    const pr = cur;
    const press = pressBody(C, pr.pz, pr.yaw, pr.px);
    add({ dur: FALL_MS.press * tk, beatIndex: bi, B: press, trunk: ss, arms: { l: win(0, 0.8), r: win(0.15, 1) }, ground: 'touch', kind: 'pose' });
    // push up: the hands stay, the knees come under the hips
    const hz = (press.arms.l as ArmHand).point[2];
    const kneeZ = hz - 0.47 * Math.sin(72 * DEG) - 0.04;
    const fo = resolved(foursBody(C, kneeZ, { pitch: 72, reach: 0.04, headUp: 22, yaw: pr.yaw, x: pr.px }));
    fo.arms = { l: press.arms.l, r: press.arms.r };
    add({ dur: FALL_MS.push * tk, beatIndex: bi, B: fo, trunk: ss, legs: { l: win(0.1, 0.85), r: win(0.2, 0.95) }, ground: 'touch', kind: 'pose', ends: 'fours' });
    if (!toFours) upFromFours(bi, tk);
  };
  const upFromBack = (bi: number, tk: number, toFours = false) => {
    const turn: 'l' | 'r' = other(C.side);
    const pz = cur.pz;
    const hs = hookSitBody(C, pz, undefined);
    add({ dur: (down?.kind === 'sit' ? 650 : FALL_MS.sitUp) * tk, beatIndex: bi, B: hs, trunk: ss, legs: { l: win(0, 0.75), r: win(0.1, 0.85) }, arms: { l: win(0.02, 1), r: win(0.02, 1) }, head: win(0, 0.6), ground: 'touch', kind: 'pose', ends: 'hook' });
    const ht = hookSitBody(C, pz, turn);
    // (HUMANOID_FLOOR_PATH: the hands turn to the side as the knees fall to it, one phase: below)
    if (!floorPathOn()) add({ dur: FALL_MS.turnHands * tk, beatIndex: bi, B: ht, trunk: ss, arms: { l: win(0, 0.8), r: win(0.1, 0.9) }, ground: 'touch', kind: 'pose' });
    // onto hands and knees facing the turned side: the hands stay, the hips lift and swing over
    const yaw = sx(turn) * 70;
    const hl = ht.arms.l as ArmHand, hr = ht.arms.r as ArmHand;
    const hcx = (hl.point[0] + hr.point[0]) / 2, hcz = (hl.point[2] + hr.point[2]) / 2;
    const back = yawRot(yaw, [0, 0, -(0.47 * Math.sin(72 * DEG) + 0.04)]);
    const fo = resolved(foursBody(C, hcz + back.z, { pitch: 72, reach: 0.04, headUp: 22, yaw, x: hcx + back.x }));
    if (floorPathOn()) {
      // (HUMANOID_FLOOR_PATH) the knees first fall to the turned side onto the floor (the side sit), then the hips lift and
      // swing over onto them: from the hook sit straight to all fours the shins swung down under the body with the
      // feet on the floor, which lifted it 20 cm over its kneeling height (played backwards, the same on the way down)
      add({ dur: FALL_MS.turnHands * tk, beatIndex: bi, B: sideSitBody(ht, turn), trunk: ss, legs: { l: win(0.1, 0.95), r: win(0.15, 1) }, arms: { l: win(0, 0.8), r: win(0.1, 0.9) }, ground: 'touch', kind: 'pose', jointLegs: true });
      add({ dur: FALL_MS.toFours * tk, beatIndex: bi, B: fo, trunk: ss, hy: win(0.1, 0.8), legs: { l: win(0.15, 0.85), r: win(0.15, 0.85) }, arms: { l: win(0.3, 1), r: win(0.3, 1) }, ground: 'touch', kind: 'pose', ends: 'fours' });
    } else add({ dur: FALL_MS.toFours * tk, beatIndex: bi, B: fo, trunk: ss, legs: { l: win(0.05, 0.9), r: win(0.15, 1) }, arms: { l: win(0.3, 1), r: win(0.3, 1) }, ground: 'touch', kind: 'pose', ends: 'fours' });
    if (!toFours) upFromFours(bi, tk);
  };
  const getUp = (bi: number, tk: number) => {
    const k = down?.kind ?? run.settle;
    if (k === 'prone') upFromProne(bi, tk);
    else if (k === 'fours') upFromFours(bi, tk);
    else upFromBack(bi, tk);
    down = undefined;
  };

  // ---- lying down on purpose (lieRunOf, docs/gen-bench.md "Lying down") ----
  // The ways down are the get-ups played backwards (a person lies down the way they get up: onto one knee, the hands
  // down onto all fours, then the body lowered onto the front; or from all fours turned onto the seat and lowered onto
  // the back), placed by the rigid move that puts the get-up's standing end on the body's stance now; the get-ups and
  // the turns between the back and the front are the fall's own phases, placed on the body where it lies.
  /** The segments `build` (get-up phases) plans from `from` (lying `kind`), taken back out of the plan. */
  const dry = (from: Body, kind: FloorPose, build: () => void): Seg[] => {
    const n = segs.length, t = tAcc, c = cur, dn = down;
    cur = from; down = { kind, B: from };
    build();
    const out = segs.splice(n);
    tAcc = t; cur = c; down = dn;
    return out;
  };
  /** The rigid move (turn about the origin, then shift) that takes body `a`'s pelvis and heading onto `b`'s. */
  const moveOnto = (a: Body, b: Body) => { const dy = b.yaw - a.yaw; const q = yawRot(dy, [a.px, 0, a.pz]); return moveB(dy, b.px - q.x, b.pz - q.z); };
  /** Plays planned segments forward (backward: B -> A, each channel mirrored in time) after the rigid move `M`; the first key starts from the body now. */
  const play = (sg: Seg[], M: (b: Body) => Body, bi: number, back: boolean, fromJ?: JointPose) => {
    const memo = new Map<Body, Body>();
    const T = (b: Body) => { let r = memo.get(b); if (!r) { r = foursReach(M(b), rest); memo.set(b, r); } return r; };
    const R = (f?: (u: number) => number) => (f ? (u: number) => 1 - f(1 - u) : undefined);
    const order = back ? [...sg].reverse() : sg;
    order.forEach((s0, i) => {
      let A = i === 0 ? cur : T(back ? s0.B : s0.A), B = T(back ? s0.A : s0.B);
      const ch = (f?: (u: number) => number) => (back ? R(f) : f);
      // the legs swinging round under the body (all fours <-> the seat): the hips go between their two grounded heights
      // instead of down onto whatever is lowest each frame (the lifting knees let the body drop and bob)
      let ground = s0.ground;
      const planted = (b: Body) => b.legs.l.kind === 'plant' || b.legs.r.kind === 'plant';
      if (ground === 'touch' && !planted(A) && !planted(B) && legSwing(A, B) > 0.25) { A = i === 0 ? A : resolved(A); B = resolved(B); ground = 'lift'; }
      add({
        dur: Math.max(s0.dur, travelMs(A, B, i === 0), lieSmoothOn() ? handPeakMs(A, B, { l: ch(s0.arms?.l) ?? ch(s0.trunk)!, r: ch(s0.arms?.r) ?? ch(s0.trunk)! }) : 0), beatIndex: bi, A, B, trunk: ch(s0.trunk)!, hy: ch(s0.hy), orient: ch(s0.orient), head: ch(s0.head),
        legs: s0.legs && { l: ch(s0.legs.l), r: ch(s0.legs.r) }, arms: s0.arms && { l: ch(s0.arms.l), r: ch(s0.arms.r) },
        ground, arc: s0.arc, kind: 'pose', ...(i === 0 && fromJ ? { fromJ } : {}), ...(i === 0 ? { arcArms: true } : {}), ...(back ? { arcLegs: true } : {}), ...(s0.jointLegs ? { jointLegs: true } : {}),
      });
    });
  };
  /** How far (m) a foot moves between two bodies (the most of the two, in the world). */
  const legSwing = (A: Body, B: Body): number => {
    const fa = (() => { const r = solveBody(A, rest); return fkFull(r.joints, r.root); })(), fb = (() => { const r = solveBody(B, rest); return fkFull(r.joints, r.root); })();
    return Math.max(fa.pos.l_ankle.distanceTo(fb.pos.l_ankle), fa.pos.r_ankle.distanceTo(fb.pos.r_ankle));
  };
  /** Time (ms) a phase needs so that neither hand passes ~2.2 m/s where its own weight curve `w` is steepest (its
   *  world travel, the lift around the body included: the phases after the first measured only the knees and feet, and
   *  a hand crossing in front of the body to its other side took 17 cm in a frame, HUMANOID_LIE_SMOOTH). */
  const handPeakMs = (A: Body, B: Body, w: { l: (u: number) => number; r: (u: number) => number }): number => {
    const ra = solveBody(A, rest), rb = solveBody(B, rest);
    const fa = fkFull(ra.joints, ra.root), fb = fkFull(rb.joints, rb.root);
    let need = 0;
    for (const s of ['l', 'r'] as const) {
      let slope = 0;
      for (let k = 0; k < 40; k++) slope = Math.max(slope, (w[s]((k + 1) / 40) - w[s](k / 40)) * 40);
      const lift = A.arms[s].kind === 'hand' && B.arms[s].kind === 'hand' ? 1.35 : 1;
      need = Math.max(need, (fa.pos[`${s}_wrist`].distanceTo(fb.pos[`${s}_wrist`]) * lift * slope) / 2.2);
    }
    return Math.round(need * 1000);
  };
  /** Time (ms) the hands need between two bodies at ~1.1 m/s on average (a lying arm sweep, the first move of a phase). */
  const handTravelMs = (A: Body, B: Body): number => travelMs(A, B, true, false);
  /** Time (ms) a phase needs for its hands (the first move of a phase: they come from wherever the beat before left
   *  them) and its knees and feet to travel at ~1.1 m/s on average (a phase's own time can be shorter than that once
   *  it is laid onto the body as it is: a knee swinging under the body in 0.2 s). */
  const travelMs = (A: Body, B: Body, hands: boolean, legs = true): number => {
    const z0 = { x: 0, y: 0, z: 0, yaw: 0 };
    const fa = fkFull(solveBody({ ...A, px: 0, pz: 0, yaw: 0 }, rest).joints, z0), fb = fkFull(solveBody({ ...B, px: 0, pz: 0, yaw: 0 }, rest).joints, z0);
    let d = 0;
    if (hands) for (const w of ['l_wrist', 'r_wrist'] as const) d = Math.max(d, fa.pos[w].distanceTo(fb.pos[w]));
    if (legs) for (const w of ['l_knee', 'r_knee', 'l_ankle', 'r_ankle'] as const) d = Math.max(d, fa.pos[w].distanceTo(fb.pos[w]));
    return Math.round((d / (1.1 / moveK)) * 1000);
  };
  /** Time (ms) from the beat's own pose (the run's start) to body `B` at ~1.1 m/s for the hands, knees and feet (a
   *  blend out of the pose, HUMANOID_LIE_FROM). */
  const poseTravelMs = (B: Body): number => {
    const fr = solveBody(B, rest), fb = fkFull(fr.joints, fr.root);
    let d = 0;
    for (const w of ['l_wrist', 'r_wrist', 'l_knee', 'r_knee', 'l_ankle', 'r_ankle'] as const) d = Math.max(d, f0.pos[w].distanceTo(fb.pos[w]));
    return Math.round((d / 1.1) * 1000);
  };
  /** The canonical floor body of a lying kind (where the get-up phases are planned from). */
  const floorBody = (kind: 'supine' | 'prone'): Body => lieBody(kind === 'prone' ? proneBody(C, C.pz - 0.1, side) : supineBody(C, C.pz - 0.1), kind, rest, side);
  /** `low` (HUMANOID_LIE_FROM): the way down from standing starts crouched (a crouch / squat: the hips at `hy`), from
   *  the beat's own pose (`pose`: blended out of it, all of the body) or the run's own crouch. */
  const lieDown = (bi: number, tk: number, kind: 'supine' | 'prone', low?: { hy: number; pose: boolean }) => {
    const D0 = floorBody(kind);
    let up = dry(D0, kind, () => getUp(bi, tk));
    const isFours = (b: Body) => b.legs.l.kind === 'aim' && b.legs.r.kind === 'aim' && b.arms.l.kind === 'hand' && b.arms.r.kind === 'hand' && b.pelvis[0] > 40;
    const jf = run.lieFromFours && !low ? up.findIndex((sg) => isFours(sg.B)) : -1;
    if (jf >= 0 && jf + 1 < up.length) up = up.slice(0, jf + 2);
    const S = jf >= 0 ? up[jf].B : up[up.length - 1].B;
    const i0 = segs.length;
    if (low?.pose) { cur = cloneB(cur); cur.hy = low.hy; Object.assign(cur, trunkOf(14, 0.6)); }
    const lowJ = low?.pose ? firstJ() : undefined;
    const M0 = moveOnto(S, cur);
    // (from all fours the body starts as that phase's body, the beat's own joints blended out of: not as a standing one)
    if (jf >= 0) cur = foursReach(M0(S), rest);
    play(up, M0, bi, true, jf >= 0 || low ? undefined : firstJ());
    if (jf >= 0) segs[i0].fromAll = firstJ();
    // the first step back into the kneel: the weight onto the front foot first (it stays on its spot), then the back
    // foot steps, then the body lowers (played backwards, the get-up's last phase lowers while the foot is in the air)
    const first = segs[i0], mid = first.B, st0 = first.A;
    const st = (['l', 'r'] as const).find((s) => { const a = st0.legs[s], b = mid.legs[s]; return a.kind === 'plant' && b.kind === 'plant' && Math.hypot(a.x - b.x, a.z - b.z) < 0.06; });
    if (st) {
      const fp = st0.legs[st] as LegPlant, m0 = { ...(mid.legs[st] as LegPlant) };
      const seen = new Set<Body>();
      for (const sg of segs.slice(i0)) for (const B of [sg.A, sg.B]) {
        if (seen.has(B) || B === st0) continue;
        seen.add(B);
        const L = B.legs[st];
        if (L.kind === 'plant' && Math.hypot(L.x - m0.x, L.z - m0.z) < 0.03) { L.x = fp.x; L.z = fp.z; }
      }
      const W = cloneB(st0);
      W.px = lerp(st0.px, fp.x, 0.85); W.pz = lerp(st0.pz, fp.z, 0.5); W.hy -= 0.015;
      const sw = other(st);
      // (long enough for the hands to come from where the beat before left them: ~1.5 m/s at most on average)
      let reach = 0;
      const fj = first.fromJ ?? lowJ;
      if (fj) {
        const z0 = { x: 0, y: 0, z: 0, yaw: 0 };
        const fa = fkFull(fj, z0), fb = fkFull(solveBody(W, rest).joints, z0);
        for (const w of ['l_wrist', 'r_wrist'] as const) reach = Math.max(reach, fa.pos[w].distanceTo(fb.pos[w]));
      }
      const wSeg: Seg = { ...first, B: W, dur: Math.round(Math.max(380 * tk, (reach / 1.5) * 1000)), trunk: ss, legs: undefined, arms: undefined, head: undefined, hy: undefined, orient: undefined };
      // (from the beat's crouch: all of the body blended out of it, over at least the legs' own travel)
      if (lowJ) { wSeg.fromAll = lowJ; wSeg.dur = Math.max(wSeg.dur, Math.round(560 * tk), poseTravelMs(W)); }
      const step: Seg = { ...first, A: W, fromJ: undefined, trunk: win(0.45, 1), hy: win(0.45, 1), orient: win(0.3, 1), legs: { [sw]: win(0.05, 0.65) }, arms: { l: win(0.1, 0.8), r: win(0.1, 0.8) } };
      segs.splice(i0, 1, wSeg, step);
      tAcc += wSeg.dur;
    }
    // from the half kneel onto all fours: the front knee comes down beside the other first (kneeling up on both knees,
    // the body over them), then the trunk tips forward onto the hands. Played backwards the front foot stayed planted
    // while the body pitched forward over it: the leg folded past its range, the foot went through the floor and the
    // body was lifted off its knees
    if (jf < 0) kneelTip(i0, tk);
    const last = segs[segs.length - 1];
    Object.assign(last, { trunk: win(0, 0.6), hy: win(0, 0.6), orient: win(0, 0.6), arms: { l: win(0.45, 1), r: win(0.45, 1) } });
    down = { kind, B: cur };
  };
  /** Body `b` with its leg `pl` as the knee / ankle aim it solves to. */
  const aimedLeg = (b: Body, pl: 'l' | 'r'): Body => {
    const A2 = cloneB(b);
    const fr = solveBody(A2, rest); const f = fkFull(fr.joints, fr.root); const P = V(fr.root.x, fr.root.y + HIPS_Y, fr.root.z);
    const rel = (q: Vector3): Dir => { const d = yawRot(-A2.yaw, [q.x - P.x, q.y - P.y, q.z - P.z]); return [d.x, d.y, d.z]; };
    A2.legs[pl] = { kind: 'aim', knee: rel(f.pos[`${pl}_knee`]), ankle: rel(f.pos[`${pl}_ankle`]), point: fr.joints[`${pl}_ankle`][0] };
    return A2;
  };
  /** From the half kneel onto all fours (lieDown, the first such phase from segment `i0` on). */
  const kneelTip = (i0: number, tk: number) => {
    for (let i = i0; i < segs.length; i++) {
      const sg = segs[i];
      const pl = (['l', 'r'] as const).find((q) => sg.A.legs[q].kind === 'plant');
      if (!(pl && sg.B.legs.l.kind === 'aim' && sg.B.legs.r.kind === 'aim' && sg.B.arms.l.kind === 'hand' && sg.B.arms.r.kind === 'hand')) continue;
      // the planted front leg as the knee / ankle aim it solves to (the move down is a blend of aims, on an arc)
      const A2 = aimedLeg(sg.A, pl);
      const K = cloneB(sg.B);
      Object.assign(K, trunkOf(8, 0.6));
      K.arms = { l: { kind: 'dir', upper: [0.2, -0.92, 0.3], fore: [0.12, -0.75, 0.65] }, r: { kind: 'dir', upper: [0.2, -0.92, 0.3], fore: [0.12, -0.75, 0.65] } };
      K.neck = [4, 0, 0]; K.head = [0, 0, 0];
      K.ground = 'touch';
      K.hy = solveBody(K, rest).root.y + HIPS_Y;
      const kneel: Seg = { ...sg, A: A2, B: K, dur: Math.round(700 * tk), trunk: ss, hy: ss, orient: ss, head: ss, legs: { [pl]: win(0, 0.85) }, arms: { l: win(0.1, 1), r: win(0.1, 1) }, ground: 'lift' };
      const tip: Seg = { ...sg, A: K, dur: Math.round(650 * tk), trunk: ss, hy: ss, orient: ss, head: ss, legs: undefined, arms: { l: win(0, 0.7), r: win(0, 0.7) }, ground: 'touch' };
      if (floorPathOn()) {
        // (HUMANOID_FLOOR_PATH) the front leg comes back the way a kneel's knee comes forward, reversed (posture.ts
        // KNEEL_LIFT_J): the foot up off the floor with the knee bent, the knee folded with the foot rising behind, the
        // thigh down; the knee then down beside the other, the down knee and its foot on their spots meanwhile. The
        // straight blend between the foot planted ahead and the knee down pointed the toes into the floor halfway, and
        // the out-of-floor lift raised the body 30 cm and dropped it again in 0.35 s
        // (the knee comes down beside the other as the hands go down: no stop kneeling up)
        const st = frontLegStages(A2, K, pl, rest);
        const chainB = [A2, ...st];
        const ks: Seg[] = chainB.slice(1).map((B, n) => ({ ...kneel, A: chainB[n], B, dur: Math.max(Math.round(220 * tk), travelMs(chainB[n], B, false)), legs: undefined, arms: n === 0 ? kneel.arms : undefined, arcLegs: false, jointLegs: true }));
        const tip2: Seg = { ...tip, A: st[st.length - 1], dur: Math.max(Math.round(650 * tk), travelMs(st[st.length - 1], sg.B, false)), jointLegs: true };
        tAcc += ks.reduce((x, k) => x + k.dur, 0) + tip2.dur - sg.dur;
        segs.splice(i, 1, ...ks, tip2);
        break;
      }
      tAcc += kneel.dur + tip.dur - sg.dur;
      segs.splice(i, 1, kneel, tip);
      break;
    }
  };
  /** Up from lying (the floor body `down.B`, whatever the arms do now). */
  /** Before a get-up or a turn: arms raised past the shoulders on the back come down by the sides, out along the floor
   *  (from over the head straight to the hands' get-up places is a half turn whose path flips between frames). */
  const armsHome = (bi: number, tk: number) => {
    if (!down || down.kind !== 'supine') return;
    const z0 = { x: 0, y: 0, z: 0, yaw: 0 };
    const f = fkFull(solveBody({ ...cur, px: 0, pz: 0, yaw: 0 }, rest).joints, z0);
    const ax = f.pos.neck.clone().sub(f.pos.hips).normalize();
    const raised = (['l', 'r'] as const).some((q) => f.pos[`${q}_wrist`].clone().sub(f.pos[`${q}_shoulder`]).dot(ax) > 0.12);
    if (!raised) return;
    let O = lieVariant(down.B, { pose: 'supine', arms: { l: 'arm_out_side', r: 'arm_out_side' }, head: 'neutral' }, rest, side);
    if (lieFloorOn()) O = floorArms(O, rest);
    add({ dur: Math.max(500 * tk, handTravelMs(cur, O)), beatIndex: bi, B: O, trunk: ss, ground: 'touch', kind: 'pose', breath: true, arcArms: true });
    add({ dur: Math.max(400 * tk, handTravelMs(O, down.B)), beatIndex: bi, B: down.B, trunk: ss, ground: 'touch', kind: 'pose', arcArms: true });
  };
  const lieUp = (bi: number, tk: number, toFours = false) => {
    armsHome(bi, tk);
    const kind = down?.kind === 'prone' ? 'prone' : 'supine';
    const D0 = floorBody(kind);
    play(dry(D0, kind, () => (toFours ? (kind === 'prone' ? upFromProne(bi, tk, true) : upFromBack(bi, tk, true)) : getUp(bi, tk))), moveOnto(D0, down!.B), bi, false);
    // (up onto all fours only: the run ends down there, on the hands and knees)
    down = toFours ? { kind: 'fours', B: cur } : undefined;
  };
  /** From the back onto the front or back: onto all fours as in the get-up, then down the other way. */
  const turnOver = (bi: number, tk: number, to: 'supine' | 'prone') => {
    armsHome(bi, tk);
    const from = down?.kind === 'prone' ? 'prone' : 'supine';
    const D0 = floorBody(from);
    play(dry(D0, from, () => (from === 'prone' ? upFromProne(bi, tk, true) : upFromBack(bi, tk, true))), moveOnto(D0, down!.B), bi, false);
    const F = cur;
    const E0 = floorBody(to);
    const sg = dry(E0, to, () => (to === 'prone' ? upFromProne(bi, tk, true) : upFromBack(bi, tk, true)));
    play(sg, moveOnto(sg[sg.length - 1].B, F), bi, true);
    down = { kind: to, B: cur };
  };
  // ---- low postures in a lying run (HUMANOID_LIE_FROM / HUMANOID_LIE_TO) ----
  // The get-up from the back goes through the low postures a beat can ask for: sitting up (the hook sit), the hands
  // turned to one side, all fours, the half kneel, the push up (crouched over the front foot), standing. A lying run
  // gets down from one of them, or up into one and on from there, along that chain instead of by way of standing.
  /** The run's body is in this low posture (between its lying beats, or at its end). */
  let lowNow: LowPose | undefined;
  /** The supine get-up's phases: up to the hook sit, the hands turned, (the side sit,) all fours, the half kneel, the push up, standing. */
  const chain = (bi: number, tk: number) => dry(floorBody('supine'), 'supine', () => upFromBack(bi, tk));
  /** The chain phase that ends in a low posture (a crouch / squat goes on from the push up), in get-up phases `sg`. */
  const NODE_END: Record<LowPose, NonNullable<Seg['ends']>> = { sit: 'hook', fours: 'fours', kneel_l: 'half', kneel_r: 'half', crouch: 'mid', squat: 'mid' };
  const nodeAt = (sg: Seg[], p: LowPose) => sg.findIndex((x) => x.ends === NODE_END[p]);
  /** The hips' height (m) of a low legs pose standing on its feet (crouch, squat). */
  const lowHy = (low: 'crouch' | 'squat'): number => {
    const j = { ...rest, ...(getPose('legs', low)?.joints ?? {}) } as JointPose;
    return groundOffset(j, { x: 0, y: 0, z: 0, yaw: 0 }) + HIPS_Y;
  };
  /** Crouched on both feet out of the push up (`mid`): the back foot steps up beside the front one, the hips at the posture's height. */
  const crouchBody = (mid: Body, low: 'crouch' | 'squat'): Body => {
    const downK = side, up = other(side);
    const frP = mid.legs[up] as LegPlant;
    const yaw = mid.yaw;
    const side2 = yawRot(yaw, [sx(downK) * 0.2, 0, 0]);
    const feet = up === 'r' ? { r: { x: frP.x, z: frP.z }, l: { x: frP.x + side2.x, z: frP.z + side2.z } } : { l: { x: frP.x, z: frP.z }, r: { x: frP.x + side2.x, z: frP.z + side2.z } };
    const S = standBody(C, feet, yaw);
    for (const q of ['l', 'r'] as const) (S.legs[q] as LegPlant).yaw = yaw;
    S.hy = lowHy(low);
    Object.assign(S, trunkOf(low === 'squat' ? 30 : 20, 0.6));
    S.neck = [-8, 0, 0];
    S.arms = { l: { kind: 'dir', upper: [0.2, -0.9, 0.35], fore: [0.1, -0.7, 0.7] }, r: { kind: 'dir', upper: [0.2, -0.9, 0.35], fore: [0.1, -0.7, 0.7] } };
    return S;
  };
  /** Into the body `S` a way down from a low posture starts at: blended out of the beat's own pose (the run's first
   *  beat), or moved to from the run's body there. */
  const enterLow = (bi: number, tk: number, S0: Body) => {
    // (its own grounded height: a phase played from it may lift the body off the floor instead of grounding it)
    const S = S0.ground === 'touch' ? resolved(S0) : S0;
    const fj = firstJ();
    if (fj) add({ dur: Math.max(450 * tk, poseTravelMs(S)), beatIndex: bi, A: S, B: S, trunk: ss, ground: S.ground, kind: 'pose', fromAll: fj });
    else add({ dur: Math.max(300 * tk, travelMs(cur, S, true)), beatIndex: bi, B: S, trunk: ss, ground: S.ground, kind: 'pose', arcArms: true });
  };
  /** Down to lying `kind` from the low posture `from`: the beat's own pose (the run's first beat) or the run's body. */
  const lieDownLow = (bi: number, tk: number, kind: 'supine' | 'prone', from: LowPose) => {
    const pose = first;
    // where the body is now (the beat's own hips, or the run's body)
    const ref: Body = pose ? { ...cur, px: C.px, pz: C.pz, yaw: 0 } : cur;
    // (HUMANOID_FLOOR_PATH) from a squat the hands go down and the knees onto the floor (all fours): up into the push
    // up's crouch over the front foot first lifted the hips 30 cm
    if (from === 'squat' && floorPathOn()) from = 'fours';
    if (from === 'crouch' || from === 'squat') {
      if (!pose) { lieDown(bi, tk, kind, { hy: cur.hy, pose: false }); lowNow = undefined; return; }
      lieDown(bi, tk, kind, { hy: f0.pos.hips.y, pose: true });
      return;
    }
    const D0 = floorBody(kind);
    const i0 = segs.length;
    if (from === 'sit' && kind === 'prone') {
      // sitting -> the hands turned to one side -> all fours -> lowered onto the front
      const sb = dry(floorBody('supine'), 'supine', () => upFromBack(bi, tk, true));
      const Mb = moveOnto(sb[0].B, ref);
      enterLow(bi, tk, Mb(sb[0].B));
      play(sb.slice(1), Mb, bi, false);
      const sp = dry(D0, 'prone', () => upFromProne(bi, tk, true));
      play(sp, moveOnto(sp[sp.length - 1].B, cur), bi, true);
    } else {
      let up = dry(D0, kind, () => getUp(bi, tk));
      // the phases from the floor up to the posture (a floor sit: up to the hook sit, on the back only)
      const n = from === 'sit' ? 1 : nodeAt(up, from === 'fours' ? 'fours' : 'kneel_l') + 1;
      up = up.slice(0, n);
      const S = up[n - 1].B;
      const M0 = moveOnto(S, ref);
      enterLow(bi, tk, foursReach(M0(S), rest));
      play(up, M0, bi, true);
      if (from === 'kneel_l' || from === 'kneel_r') kneelTip(i0, tk);
    }
    const last = segs[segs.length - 1];
    Object.assign(last, { trunk: win(0, 0.6), hy: win(0, 0.6), orient: win(0, 0.6), arms: { l: win(0.45, 1), r: win(0.45, 1) } });
    down = { kind, B: cur };
    lowNow = undefined;
  };
  /** Up from lying, or from the run's low posture, into the low posture `to` (only up the chain: lieRunOf). */
  const riseLow = (bi: number, tk: number, to: LowPose) => {
    if (lowNow === to) return;
    const ch = chain(bi, tk);
    const end = nodeAt(ch, to);
    if (!lowNow) {
      armsHome(bi, tk);
      const kind = down?.kind === 'prone' ? 'prone' : 'supine';
      if (kind === 'supine') play(ch.slice(0, end + 1), moveOnto(floorBody('supine'), down!.B), bi, false);
      else {
        const D0 = floorBody('prone');
        const pc = dry(D0, 'prone', () => upFromProne(bi, tk));
        // (the prone get-up joins the chain on all fours: a floor sit is back down from there)
        play(pc.slice(0, nodeAt(pc, to === 'sit' ? 'fours' : to) + 1), moveOnto(D0, down!.B), bi, false);
        if (to === 'sit') { const f4 = nodeAt(ch, 'fours'); play(ch.slice(1, f4 + 1), moveOnto(ch[f4].B, cur), bi, true); }
      }
    } else if (!(lowNow === 'crouch' || lowNow === 'squat')) {
      const a = nodeAt(ch, lowNow);
      if (end > a) play(ch.slice(a + 1, end + 1), moveOnto(ch[a].B, cur), bi, false);
    }
    if (to === 'crouch' || to === 'squat') {
      const K = crouchBody(cur, to);
      add({ dur: Math.max(700 * tk, travelMs(cur, K, true)), beatIndex: bi, B: K, trunk: ss, legs: { [side]: win(0.05, 0.8) }, ground: 'lift', arc: 0.06, kind: 'pose' });
    }
    lowNow = to;
    down = { kind: to === 'sit' ? 'sit' : 'fours', B: cur };
  };
  /** Up to standing from the run's low posture. */
  const standFromLow = (bi: number, tk: number) => {
    if (lowNow === 'crouch' || lowNow === 'squat') {
      const S = cloneB(cur);
      S.hy = C.hyStand; Object.assign(S, trunkOf(0)); S.neck = [0, 0, 0]; S.head = [0, 0, 0]; S.arms = { l: REST_ARM, r: REST_ARM };
      add({ dur: Math.max(650 * tk, travelMs(cur, S, true)), beatIndex: bi, B: S, trunk: ss, ground: 'lift', kind: 'pose' });
    } else {
      const ch = chain(bi, tk);
      const a = nodeAt(ch, lowNow!);
      play(ch.slice(a + 1), moveOnto(ch[a].B, cur), bi, false);
    }
    lowNow = undefined;
    down = undefined;
  };
  /** From the back onto the front or back by a log roll (HUMANOID_LOG_ROLL): the arm on the side it rolls to goes
   *  overhead along the floor (out to the side first, from by the side), the other lies by the side, and the body turns
   *  half round about its long axis, the head staying at its end, kept on the floor and moving ~0.45 m to that side. */
  const logRoll = (bi: number, tk: number, to: 'supine' | 'prone') => {
    armsHome(bi, tk);
    const from = down?.kind === 'prone' ? 'prone' : 'supine';
    const D = down!.B;
    const lead = side, k = sx(lead);
    const z = (kind: 'supine' | 'prone') => (kind === 'supine' ? -1 : 1);
    const rollArms = (B: Body, kind: 'supine' | 'prone'): Body => {
      const Q = cloneB(B);
      Q.arms[lead] = { kind: 'dir', upper: [0.03, 0.99, 0.08 * z(kind)], fore: [0.02, 0.99, 0.05 * z(kind)] };
      Q.arms[other(lead)] = { kind: 'dir', upper: [0.17, -0.98, 0.02 * z(kind)], fore: [0.14, -0.98, 0.06 * z(kind)] };
      if (kind === 'supine') { Q.neck = [0, 0, 0]; Q.head = [0, 0, 0]; } else { Q.neck = [2, k * 36, 0]; Q.head = [0, k * 26, 0]; }
      return lieFloorOn() ? floorArms(Q, rest) : Q;
    };
    // (a forearm turning half round goes by the side first, as in lieRest)
    const viaSide = (P: Body) => {
      const flips = (['l', 'r'] as const).some((q) => { const a = cur.arms[q], b = P.arms[q]; return a.kind === 'dir' && b.kind === 'dir' && a.fore[0] * b.fore[0] + a.fore[1] * b.fore[1] + a.fore[2] * b.fore[2] < -0.2; });
      if (flips) add({ dur: Math.max(450 * tk, handTravelMs(cur, D)), beatIndex: bi, B: D, trunk: ss, ground: 'touch', kind: 'pose', breath: true, arcArms: true });
    };
    // the lead arm from by the side: out along the floor first (straight up past the head flips the forearm)
    viaSide(rollArms(D, from));
    const la = cur.arms[lead];
    if (la.kind !== 'dir' || la.upper[1] < 0.3) {
      let O = cloneB(cur);
      O.arms[lead] = { kind: 'dir', upper: [0.95, 0.05, 0.25 * z(from)], fore: [0.9, 0.2, 0.2 * z(from)] };
      if (lieFloorOn()) O = floorArms(O, rest);
      add({ dur: Math.max(450 * tk, handTravelMs(cur, O)), beatIndex: bi, B: O, trunk: ss, ground: 'touch', kind: 'pose', breath: true, arcArms: true });
    }
    const S = rollArms(D, from);
    add({ dur: Math.max(500 * tk, handTravelMs(cur, S)), beatIndex: bi, B: S, trunk: ss, ground: 'touch', kind: 'pose', arcArms: true });
    // the floor body of the other kind, turned half round (the head at the same end) and moved over to the lead side
    const E0 = floorBody(to);
    const dy = D.yaw + 180 - E0.yaw;
    const tgt = yawRot(D.yaw, [k * 0.45, 0, 0]);
    const q = yawRot(dy, [E0.px, 0, E0.pz]);
    const E = resolved(moveB(dy, D.px + tgt.x - q.x, D.pz + tgt.z - q.z)(E0));
    const ER = rollArms(E, to);
    const ax = yawRot(D.yaw, [0, 0, 1]);
    add({ dur: Math.round(1100 * tk / LIE_TURN_K), beatIndex: bi, A: S, B: ER, trunk: ss, ground: 'touch', kind: 'pose', roll: { axis: [ax.x, ax.y, ax.z], ang: -k * Math.PI } });
    down = { kind: to, B: E };
  };
  let lastLie = '', lieTurn = 22, lastP = '';
  /** A beat lying: the arms and head as its picks say (lieVariant), breathing. */
  const lieRest = (bi: number, tk: number, dur: number, L: LieBeat) => {
    // (a turn over counts against the beat's time: the hold after it is what is left, at least a breath)
    const s0 = tAcc;
    const rolled = !!down && down.kind !== L.pose && logRollOn();
    if (down && down.kind !== L.pose) (rolled ? logRoll : turnOver)(bi, tk * LIE_TURN_K, L.pose);
    let P = lieVariant(down!.B, L, rest, side);
    if (lieFloorOn()) P = floorArms(P, rest);
    // a beat lying as the one before it (the same picks): the head turns to the other side, so it is not held dead
    // (or other picks that lie the same way: two propped-up reading beats, HUMANOID_LIE_SMOOTH)
    const pk = JSON.stringify([P.arms, P.spine, P.chest, P.neck, P.head]);
    const same = lieSmoothOn() && pk === lastP;
    lastP = pk;
    const key = JSON.stringify(L);
    if (key === lastLie || same) { P = cloneB(P); lieTurn = -lieTurn; P.neck = [P.neck[0], P.neck[1] + lieTurn * 0.4, P.neck[2]]; P.head = [P.head[0] + 6, P.head[1] + lieTurn * 0.6, P.head[2]]; }
    lastLie = key;
    // a forearm turning half round (across the belly -> out to the side) goes by the side on the floor first: the
    // joint blend between near-opposite directions flips the forearm in one frame
    const flips = (['l', 'r'] as const).some((q) => { const a = cur.arms[q], b = P.arms[q]; return a.kind === 'dir' && b.kind === 'dir' && a.fore[0] * b.fore[0] + a.fore[1] * b.fore[1] + a.fore[2] * b.fore[2] < -0.2; });
    if (flips && down) add({ dur: Math.max(450 * tk, handTravelMs(cur, down.B)), beatIndex: bi, B: down.B, trunk: ss, ground: 'touch', kind: 'pose', breath: true, arcArms: true });
    const mv = Math.max(Math.min(900, Math.max(400, dur * 0.35)) * tk, handTravelMs(cur, P));
    // (out of a log roll's arms: the arms turn along great circles, not a joint blend that swings a hand through the floor)
    add({ dur: mv, beatIndex: bi, B: P, trunk: ss, ground: 'touch', kind: 'pose', breath: true, ...(rolled || lieSmoothOn() ? { arcArms: true } : {}) });
    // a long hold: the head drifts a little to one side and settles (a still body reads as a frozen one)
    const left = Math.max(FALL_MS.floorMin * 0.6 * restK, dur - (tAcc - s0));
    if (left >= 900) {
      const H = cloneB(P);
      H.head = [H.head[0] + 4, H.head[1] + lieTurn * 0.55, H.head[2]];
      add({ dur: left * 0.55, beatIndex: bi, B: H, trunk: ss, ground: 'touch', kind: 'hold', breath: true });
      hold(bi, left * 0.45);
    } else hold(bi, left);
  };

  // ---- the run's beats ----
  if (run.startsDown) {
    const B = run.settle === 'prone' ? proneBody(C, C.pz - 0.1, side) : run.settle === 'fours' ? resolved(foursBody(C, C.pz, { pitch: 72, reach: 0.04, headUp: 22 })) : run.settle === 'sit' ? resolved(seatBody(C, C.pz - 0.1, { lean: -20 })) : supineBody(C, C.pz - 0.1);
    cur = B; first = false;
    down = { kind: run.settle, B };
  }
  const leads = run.beats.filter((b) => b.role === 'lead');
  let floorT0 = -1;
  // the lying beats share ~4 s on the floor (getting down and back up take ~3.5 s each: a long lying run would play
  // past the clip's length)
  const lyingN = run.beats.filter((b) => b.lie).length;
  const lieCap = Math.max(FALL_MS.floorMin, Math.min(4000, 4000 / Math.max(1, lyingN)));
  /** A lying beat's floor time, squeezed (fallRoutine). */
  const rd = (ms: number) => (sq ? ms * restK : ms);
  if (run.lie) for (const b of run.beats) {
    const tk = (TEMPO_K[String(b.tempo ?? 'normal')] ?? 1) * moveK;
    const t0 = tAcc;
    if (b.role === 'fall' && b.lie) {
      if (run.lieFrom) lieDownLow(b.beatIndex, tk * LIE_DOWN_K, b.lie.pose, run.lieFrom);
      else lieDown(b.beatIndex, tk * LIE_DOWN_K, b.lie.pose);
      floorT0 = tAcc;
      lieRest(b.beatIndex, tk, rd(Math.max(FALL_MS.floorMin, Math.min(3000, lieCap, (b.budgetMs ?? 0) - (tAcc - t0)))), b.lie);
    } else if (b.role === 'floor' && b.lie && lowNow) {
      // lying again, down from the run's low posture
      lieDownLow(b.beatIndex, tk * LIE_DOWN_K, b.lie.pose, lowNow);
      floorT0 = tAcc;
      lieRest(b.beatIndex, tk, rd(Math.max(FALL_MS.floorMin, Math.min(3000, lieCap, (b.budgetMs ?? 0) - (tAcc - t0)))), b.lie);
    } else if (b.role === 'floor' && b.lie) {
      if (floorT0 < 0) floorT0 = tAcc;
      lieRest(b.beatIndex, tk, rd(Math.max(FALL_MS.floorMin, Math.min(lieCap, b.budgetMs ?? FALL_MS.floorDefault))), b.lie);
    } else if (b.low) {
      if (floorT0 >= 0) floorMs.push([floorT0, tAcc]);
      floorT0 = -1;
      riseLow(b.beatIndex, tk * LIE_UP_K, b.low);
      hold(b.beatIndex, rd(Math.max(400, Math.min(2000, (b.budgetMs ?? 0) - (tAcc - t0)))));
    } else if (lowNow) {
      standFromLow(b.beatIndex, tk * LIE_UP_K);
      hold(b.beatIndex, 250);
    } else if (down) {
      if (floorT0 >= 0) floorMs.push([floorT0, tAcc]);
      floorT0 = -1;
      lieUp(b.beatIndex, tk * LIE_UP_K, !!b.riseFours);
      hold(b.beatIndex, b.riseFours ? rd(Math.max(400, Math.min(2000, (b.budgetMs ?? 0) - (tAcc - t0)))) : 250);
    }
    beatMs.set(b.beatIndex, [t0, tAcc]);
  }
  else for (const b of run.beats) {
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
    const rl = sg.roll && (() => {
      const fa = solveBody(sg.A, rest), fb = solveBody(sg.B, rest);
      const ax = V(...sg.roll!.axis);
      const qA = yawQuat(fa.root.yaw).multiply(eulerToQuat(fa.joints.hips)), qB = yawQuat(fb.root.yaw).multiply(eulerToQuat(fb.joints.hips));
      const res = qA.clone().invert().multiply(new Quaternion().setFromAxisAngle(ax, sg.roll!.ang).invert()).multiply(qB);
      return { fa, fb, ax, qA, res };
    })();
    for (let i = 1; i <= n; i++) {
      const u = i / n;
      const tt = t + (sg.dur * i) / n;
      if (rl) {
        // the log roll: the pelvis turned about the long axis (the residual between the two bodies blended in), the
        // other joints blended, the root yaw carried across (the end body is turned half round), the lowest part on the floor
        const w = sg.trunk(u);
        const { fa, fb, ax, qA, res } = rl;
        const yaw = lerp(fa.root.yaw, fb.root.yaw, w);
        const qw = new Quaternion().setFromAxisAngle(ax, sg.roll!.ang * w).multiply(qA).multiply(new Quaternion().slerp(res, w));
        const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
        const j = Object.fromEntries(Object.keys(fa.joints).map((nm) => [nm, slerpE(fa.joints[nm as JointName], fb.joints[nm as JointName], w)])) as JointPose;
        j.hips = quatToEuler(yawQuat(-yaw).multiply(qw));
        const root = { x: lerp(fa.root.x, fb.root.x, w), y: 0, z: lerp(fa.root.z, fb.root.z, w), yaw };
        root.y = -surfaceClearance(fkFull(j, root)).min;
        keys.push({ tMs: Math.round(tt), joints: j, root, beatIndex: sg.beatIndex, kind: i === n ? sg.kind : 'hold' });
        continue;
      }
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
      const mix: Mix = { legs: { l: [A.legs.l, B.legs.l, 1], r: [A.legs.r, B.legs.r, 1] }, arms: { l: [A.arms.l, B.arms.l, 1], r: [A.arms.r, B.arms.r, 1] }, ...(sg.arcArms ? { arcArms: true } : {}), ...(sg.arcLegs ? { arcLegs: true } : {}) };
      for (const s of ['l', 'r'] as const) {
        const wl = (sg.legs?.[s] ?? sg.trunk)(u);
        const a = A.legs[s], b = B.legs[s];
        if (a.kind === 'plant' && b.kind === 'plant') {
          const moved = Math.hypot(a.x - b.x, a.z - b.z) > 0.02;
          mix.legs[s] = [{ kind: 'plant', x: lerp(a.x, b.x, wl), z: lerp(a.z, b.z, wl), pitch: lerp(a.pitch, b.pitch, wl), lift: lerp(a.lift ?? 0, b.lift ?? 0, wl) + (moved ? (sg.arc ?? 0.04) * Math.sin(Math.PI * wl) : 0), yaw: lerp(a.yaw ?? A.yaw, b.yaw ?? B.yaw, wl) }, b, 0];
        } else if (a.kind === 'aim' && b.kind === 'aim' && sg.jointLegs) {
          mix.legs[s] = [a, b, wl];
        } else if (a.kind === 'aim' && b.kind === 'aim') {
          const L = (p: Dir, q: Dir): Dir => [lerp(p[0], q[0], wl), lerp(p[1], q[1], wl), lerp(p[2], q[2], wl)];
          const kn = L(a.knee, b.knee), an = L(a.ankle, b.ankle);
          // (lying runs: a knee / foot moving to another spot lifts on an arc)
          let pt = lerp(a.point, b.point, wl);
          // (and the toes point back, clear of the floor)
          const wa = yawRot(A.yaw, a.ankle).add(V(A.px, 0, A.pz)), wb = yawRot(B.yaw, b.ankle).add(V(B.px, 0, B.pz));
          if (sg.arcLegs && Math.hypot(wa.x - wb.x, wa.z - wb.z) > 0.08) {
            // the foot swings over to its new place ahead of the knee (the shin turns while the knee comes down), on an arc
            const up = Math.sin(Math.PI * wl), wf = Math.min(1, wl * 1.35);
            an[0] = lerp(a.ankle[0], b.ankle[0], wf); an[2] = lerp(a.ankle[2], b.ankle[2], wf);
            kn[1] += 0.1 * up; an[1] += 0.16 * up; pt = Math.min(50, pt + 40 * up);
          }
          // (a foot crossing under the body, between behind it and ahead of it, swings with the hip and knee turning:
          // the straight path under the pelvis is shorter than the leg, and the leg dug into the floor)
          if (sg.arcLegs && Math.min(Math.abs(a.ankle[2]), Math.abs(b.ankle[2])) > 0.2 && a.ankle[2] * b.ankle[2] < 0) mix.legs[s] = [a, b, wl];
          else mix.legs[s] = [{ kind: 'aim', knee: kn, ankle: an, point: pt }, b, 0];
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
      let root = { x: frame.root.x, y: frame.root.y, z: frame.root.z, yaw: frame.root.yaw };
      if (sg.fromAll) {
        // (the whole body and its root blended out of the beat's own pose: a lying run from all fours)
        const bw = ss(u), f0 = sg.fromAll;
        j = Object.fromEntries(Object.keys(j).map((nm) => [nm, slerpE(f0[nm as JointName], j[nm as JointName], bw)])) as JointPose;
        const y0 = groundOffset(f0, { x: 0, y: 0, z: 0, yaw: 0 });
        root = { x: lerp(0, root.x, bw), y: lerp(y0, root.y, bw), z: lerp(0, root.z, bw), yaw: lerp(0, root.yaw, bw) };
        // (HUMANOID_FLOOR_PATH) the blend kept out of the floor: the toes of feet going from planted to tucked under
        // went 13 cm into it
        if (floorPathOn()) { const c = surfaceClearance(fkFull(j, root)).min; if (c < 0) root.y -= c; }
      } else if (sg.fromJ) {
        const bw = ss(u);
        const j2 = { ...j } as JointPose;
        for (const nm of ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) j2[nm] = slerpE(sg.fromJ[nm], j[nm], bw);
        j = j2;
      }
      keys.push({ tMs: Math.round(tt), joints: j, root, beatIndex: sg.beatIndex, kind: i === n ? sg.kind : 'hold' });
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
