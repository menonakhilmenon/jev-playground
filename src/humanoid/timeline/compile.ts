// System 0 for the layered timeline (docs/timeline.md): per-track keyframes with their own timing, blended in layers.
//
//   1. base layer (legs track): the legs actions become a synthetic beat sequence compiled by the beat compiler
//      (gait with planted feet, level changes through squat / seat tuck, jumps, card bounces), with hold times solved
//      so each action starts at its scripted time (two passes). Its upper body is rest + the walk's arm swing and trunk
//      motion.
//   2. upper tracks (spine, head, left arm, right arm): each action is rise -> sustain (hold / cycles / parametric
//      wave / card alternation) -> release (to rest, or straight into the track's next action), with its own easing,
//      tempo, size and per-run variation; an activity gate (0 = idle, 1 = acting) per track.
//   3. blend, per joint, at 30 fps: legs + root from the base; each upper joint = its track's angle + the base's
//      offset from rest scaled by an additive weight. Contested joints follow a priority rule:
//        arms   gesture overrides: the walk's arm swing fades out while the arm acts (weight 1 - activity)
//        spine  additive: a bow during a walk keeps the walk's trunk motion on top of the bow (weight 1)
//        head   additive (weight 1); the gaze layer is applied last, at sampling time
//      Dense keys are then thinned (a key is dropped when the neighbours' linear interpolation reproduces it within
//      0.15 deg / 1 mm).
//   4. the sampling-time layers stay: overlap lag (per-joint delays down the chain), liveliness (stance + weight from
//      the legs track, gaze from the head track, relaxed arms, wrist follow-through), personality events, idle.
// Pure and deterministic; browser-safe.
import { Quaternion } from 'three';
import { JOINTS, type BodyPart, type JointName, type LeadPart, type PoseKey, type SequenceDecision, type BeatDecision, type RootMove } from '../types.js';
import { clampEuler, eulerToQuat, fk, quatToEuler, type JointPose } from '../skeleton.js';
import { DEFAULT_POSE, PART_JOINTS, getPose, registerCustomPose } from '../poses.js';
import { finalizeKeys } from '../anatomy/apply.js';
import {
  BEAT_EASING_TO_KEY, CYCLE_TEMPO, FINAL_SETTLE_MS, LEAD_IN_MS, MAX_AVG_SPEED, MAX_CYCLES, OVERLAP_REF_MS, OVERLAP_SETTLE_MS, OVERSHOOT_EASING,
  addCycles, clampJointsOf, compileClipDetailed, idleStyleOf, offIdleSeed, offStyleIdleSeed, style100Of, composePose, cycleEnvelope, guardArms, guardLaggedArms, hashString, median, slerpExt, transitionMs,
  type CompileOptions, type CompileResult, type CompiledClip, type CompiledPoseKey,
} from '../compile.js';
import { OVERLAP_LAG, keyEasing, overlapDelays, sampleClip } from '../sample.js';
import { IDLE_STRENGTH, idleSeed } from '../idle.js';
import { styledIdleStrength, type Style100Params } from '../style100/style.js';
import { planAnchor } from '../anchor/types.js';
import { resolveStyle, type StyleParams } from '../personality/profile.js';
import { PERSONALITY_LAYERS as L, dominantOf, holdWindows, scheduleEvents, stylePose, type BeatTiming } from '../personality/apply.js';
import { LIVELY_IDLE_SHIFT, MOVE_JITTER, PRE_ROLL_MS, RUN_TEMPO_JITTER, STILL_RE, evalGate, livelyRng, scheduleLively, type LivelyBeatInfo } from '../lively/spec.js';
import { capEmotion, clipWavePoses, varyPose } from '../lively/pose.js';
import { WAVE_PERIOD_MS, swingAt, waveAt, waveCycles } from '../lively/wave.js';
import { alternateFrames } from '../cycles.js';
import { GAIT_STEP_MS, gaitKindOf, type WalkArms } from '../gait.js';
import { visibleActions, type ActionDecision, type TrackName } from './types.js';
import { secondarySpecOf } from '../secondary/spec.js';
import { resolveCoupling } from '../coupling/params.js';
import { couplingSpecOf, mocapOverlapDelays } from '../coupling/spec.js';

/** Upper tracks (each owns PART_JOINTS[track]). */
export const UPPER_TRACKS = ['spine', 'head', 'left_arm', 'right_arm'] as const;
type Upper = (typeof UPPER_TRACKS)[number];
/** Additive weight of the base layer's offset from rest on each track's joints: f(activity). See the header. */
export const BASE_WEIGHT: Record<Upper, (activity: number) => number> = {
  spine: () => 1,
  head: () => 1,
  left_arm: (a) => 1 - a,
  right_arm: (a) => 1 - a,
};
/** Composite key rate (ms) before thinning. */
export const TL_KEY_MS = 1000 / 30;
/** Thinning tolerance: degrees per joint axis, metres / degrees on the root. */
export const THIN_DEG = 0.15;
export const THIN_M = 0.001;
/** Per-run start jitter (ms, +-) of upper-track actions (liveliness seed). */
export const START_JITTER_MS = 50;
/** A release is skipped when the track's next action starts within this (ms) of the release start. */
export const RELEASE_GAP_MS = 150;
/** Minimum rise time (ms) of an action, and its share of the action's span at most (the speed cap still wins). */
export const MIN_RISE_MS = 250;
export const MAX_RISE_FRAC = 0.8;

const GAIT_LEGS = new Set(['stand', 'stand_wide', 'march', 'step_left_forward', 'step_right_forward']);
const STANDING = new Set(['stand', 'stand_wide']);
const LEAD_OF: Record<TrackName, LeadPart> = { legs: 'hips', spine: 'chest', head: 'head', left_arm: 'left_arm', right_arm: 'right_arm' };
const r2 = (x: number) => Math.round(x * 100) / 100 + 0;
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };

// ---------------- track keys ----------------
interface TKey { t: number; j: Partial<JointPose>; easing: string }
const qa = new Quaternion(), qb = new Quaternion();

/** A track's joints at time t: per-joint slerp between the bracketing keys with the earlier key's easing. */
export function sampleTrack(keys: TKey[], joints: readonly JointName[], t: number, ease: (name: string) => (x: number) => number): Partial<JointPose> {
  if (t <= keys[0].t) return { ...keys[0].j };
  const last = keys[keys.length - 1];
  if (t >= last.t) return { ...last.j };
  let lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m].t <= t) lo = m; else hi = m; }
  const a = keys[lo], b = keys[hi];
  const u = ease(a.easing)((t - a.t) / Math.max(1e-6, b.t - a.t));
  const out: Partial<JointPose> = {};
  for (const j of joints) {
    eulerToQuat(a.j[j]!, qa);
    eulerToQuat(b.j[j]!, qb);
    out[j] = quatToEuler(slerpExt(qa, qb, u));
  }
  return out;
}

/** Remove keys after t and end the track at its sampled state at t (a new action interrupts whatever was playing). */
function cutAt(keys: TKey[], joints: readonly JointName[], t: number, ease: (n: string) => (x: number) => number): Partial<JointPose> {
  const at = sampleTrack(keys, joints, t, ease);
  while (keys.length > 1 && keys[keys.length - 1].t > t) keys.pop();
  if (keys[keys.length - 1].t < t) keys.push({ t, j: at, easing: 'linear' });
  else keys[keys.length - 1] = { ...keys[keys.length - 1], j: at };
  return at;
}
function cutGate(g: [number, number][], t: number): void {
  const v = evalGate(g, t);
  while (g.length > 1 && g[g.length - 1][0] > t) g.pop();
  g.push([t, v]);
}

/** Largest world travel (m) of a part's joints between two part poses (the rest of the body at `body`). */
function partDisp(part: BodyPart, body: JointPose, from: Partial<JointPose>, to: Partial<JointPose>): number {
  const a = fk({ ...body, ...from }, ZERO), b = fk({ ...body, ...to }, ZERO);
  let m = 0;
  for (const j of JOINTS) m = Math.max(m, Math.hypot(a[j][0] - b[j][0], a[j][1] - b[j][1], a[j][2] - b[j][2]));
  return part === 'legs' ? 0 : m;
}

const pickJ = (j: JointPose | Partial<JointPose>, names: readonly JointName[]): Partial<JointPose> => Object.fromEntries(names.map((n) => [n, [...j[n]!]])) as Partial<JointPose>;

/** Slerp from `a` toward `b` by f (per joint, clamped). */
function slerpPart(a: Partial<JointPose>, b: Partial<JointPose>, f: number, names: readonly JointName[]): Partial<JointPose> {
  const out: Partial<JointPose> = {};
  for (const j of names) {
    eulerToQuat(a[j]!, qa);
    eulerToQuat(b[j]!, qb);
    out[j] = clampEuler(j, quatToEuler(slerpExt(qa, qb, f)));
  }
  return out;
}

// ---------------- derived follow actions ----------------
/** Delay of a derived follow action after the action it follows (the head trails the trunk). */
export const FOLLOW_LAG_MS = 120;
/**
 * A deep spine bow pulls the head along (docs/defaults.md "timeline fixes"): a real bow drops the head with the
 * trunk, but a timeline that writes only a spine action leaves the head level relative to the chest, which reads as
 * a thin, stiff bow. For each spine 'bow' action with no head action overlapping it, a derived head action
 * (look_down, gaze down) follows FOLLOW_LAG_MS later and releases with it. Pure; deterministic; the decision is not
 * changed (the follow exists only in the compiled clip). Exported for tests.
 */
export function deriveFollows(acts: ActionDecision[]): ActionDecision[] {
  const heads = acts.filter((a) => a.track === 'head');
  const out = [...acts];
  for (const sp of acts) {
    if (sp.track !== 'spine' || sp.pose !== 'bow') continue;
    if (heads.some((h) => h.startMs < sp.endMs && h.endMs > sp.startMs)) continue;
    out.push({
      id: `${sp.id}f`, track: 'head', beat: sp.beat, startMs: sp.startMs + FOLLOW_LAG_MS, endMs: Math.max(sp.startMs + FOLLOW_LAG_MS + MIN_RISE_MS, sp.endMs),
      pose: 'look_down', size: 0.9, easing: sp.easing, tempo: sp.tempo, hold: sp.hold, confidence: sp.confidence, probabilities: {}, gaze: 'down',
    });
  }
  return out.length === acts.length ? acts : out.sort((x, y) => x.startMs - y.startMs);
}

// ---------------- compile ----------------
export interface TimelineTrackInfo {
  /** Per action: resolved times on the clip clock (ms): start of the rise, arrival at the key pose, end of the sustain, end of the release. */
  actions: Record<string, { track: TrackName; t0: number; arrive: number; sustainEnd: number; endT: number }>;
}

export function compileTimelineDetailed(decision: SequenceDecision, opts: CompileOptions = {}): CompileResult & { tracks: TimelineTrackInfo } {
  const warnings: string[] = [];
  const tld = decision.timeline!;
  const style: StyleParams | undefined = decision.personality && !opts.noPersonality ? resolveStyle(decision.personality, decision.prompt) : undefined;
  const lively = decision.lively && !opts.noLively ? decision.lively : undefined;
  const libRest = composePose(DEFAULT_POSE).joints;
  const styleJ = (j: JointPose, poses: Record<BodyPart, string>, hand?: string) =>
    style && L.pose ? guardArms(stylePose(j, style, { poses, rest: libRest, dominant: dominantOf(hand) }), j) : j;
  const restJ = styleJ(libRest, DEFAULT_POSE);
  const preRoll = lively ? Math.round(PRE_ROLL_MS * livelyRng(lively.seed, 11)()) : 0;
  const runTempo = lively ? 1 + RUN_TEMPO_JITTER * (2 * livelyRng(lively.seed, 10)() - 1) : 1;
  const jit = lively ? livelyRng(lively.seed, 6) : undefined;
  const vary = lively ? livelyRng(lively.seed, 9) : undefined;
  const startJit = lively ? livelyRng(lively.seed, 13) : undefined;
  const waveP = lively && !(style && decision.plan.userPersonality) ? clipWavePoses(lively) : undefined;
  const styleTempo = style && L.tempo ? style.tempo : 1;
  const origin = LEAD_IN_MS + preRoll;
  const ease = keyEasing;
  const info: TimelineTrackInfo = { actions: {} };
  for (const a of tld.actions) for (const cp of a.customPoses ?? []) registerCustomPose(cp);
  const acts = deriveFollows([...tld.actions].sort((x, y) => x.startMs - y.startMs));
  const beatsTl = decision.plan.script?.timeline?.beats ?? [];
  const stillAt = (t: number) => beatsTl.some((b) => STILL_RE.test(b.label) && origin + b.start * 1000 <= t && origin + b.end * 1000 >= t);

  // ---------------- 1. base layer: the legs track through the beat compiler ----------------
  const legsActs = acts.filter((a) => a.track === 'legs');
  // 100STYLE gait / idle style (docs/gait-style.md; absent = off): resolved here, the base layer's synthetic decision has no script
  const s100 = planAnchor(decision.plan) ? undefined : style100Of(decision, opts);
  const base = compileBase(legsActs, origin, decision.prompt, s100, opts.walkArms);
  const baseClip = base.clip;
  const baseAt = (t: number) => sampleClip(baseClip, t);
  for (const a of legsActs) {
    const w = base.windows.get(a.id);
    if (w) info.actions[a.id] = { track: 'legs', t0: w.t0, arrive: w.moveEnd, sustainEnd: w.endT, endT: w.endT };
  }

  // ---------------- 2. upper tracks ----------------
  const trackKeys = {} as Record<Upper, TKey[]>;
  const gates = {} as Record<Upper, [number, number][]>;
  const moving: [number, number][] = [];
  const rises: number[] = [];
  const leads: { lead: LeadPart; disp: number }[] = [];
  const timings: BeatTiming[] = [];
  const headMoments: { a: ActionDecision; t0: number; moveEnd: number; endT?: number; gaze: ActionDecision['gaze'] }[] = [];
  const handAt: { t0: number; t1: number; side: 'l' | 'r' }[] = [];
  let lastT = baseClip.durationMs;
  for (const track of UPPER_TRACKS) {
    const names = PART_JOINTS[track];
    const rest = pickJ(restJ, names);
    const keys: TKey[] = [{ t: 0, j: rest, easing: 'linear' }];
    const gate: [number, number][] = [[0, 0]];
    const mine = acts.filter((a) => a.track === track);
    let prevEnd = -Infinity;
    mine.forEach((a, k) => {
      const next = mine[k + 1];
      // per-run start jitter (keeps the track sequential)
      const dj = startJit ? Math.round(START_JITTER_MS * (2 * startJit() - 1)) : 0;
      const s = Math.max(origin + a.startMs + dj, prevEnd, 1);
      const e = Math.max(s + MIN_RISE_MS, origin + a.endMs + dj);
      const nextS = next ? origin + next.startMs : Infinity;
      const from = cutAt(keys, names, s, ease);
      cutGate(gate, s);
      const { target, cyclic, wave, alt } = actionTarget(a, track);
      const disp = partDisp(track, restJ, from, target);
      const speedMin = (disp * 1000) / MAX_AVG_SPEED;
      let T = transitionMs(a.tempo, disp) * styleTempo * runTempo;
      if (jit) T *= 1 + MOVE_JITTER * (2 * jit() - 1);
      T = Math.round(Math.max(speedMin, Math.min(T, Math.max(MIN_RISE_MS, MAX_RISE_FRAC * (e - s)))));
      rises.push(T);
      leads.push({ lead: LEAD_OF[track], disp });
      const arrive = s + T;
      const easeKey = BEAT_EASING_TO_KEY[a.easing] ?? 'ease_in_out';
      if (a.easing === 'anticipate_overshoot' && disp > 0.05) {
        const ant = guardPart(track, slerpPart(from, target, -0.15, names), from);
        keys[keys.length - 1].easing = 'ease_in_out';
        keys.push({ t: s + T * 0.25, j: ant, easing: OVERSHOOT_EASING });
        const over = guardPart(track, slerpPart(from, target, 1.12, names), target);
        keys.push({ t: arrive, j: over, easing: 'ease_in_out' });
        keys.push({ t: arrive + Math.max(120, T * 0.4), j: target, easing: 'linear' });
      } else {
        keys[keys.length - 1].easing = easeKey;
        keys.push({ t: arrive, j: target, easing: 'linear' });
      }
      gate.push([arrive, 1]);
      moving.push([s, arrive]);
      // sustain: cycles of a repeating pose, the parametric wave, a card alternation, or a plain hold
      let sustainEnd = Math.max(arrive, keys[keys.length - 1].t, e);
      const room = next ? Math.max(0, nextS - arrive) : Infinity;
      if (alt) {
        const frames = alternateFrames(fullOf(target, names), fullOf(alt.joints, names), { poses: {}, count: alt.count, periodMs: alt.periodMs, ...(alt.bounce ? { bounce: alt.bounce } : {}) });
        const h0 = keys[keys.length - 1].t;
        for (const f of frames) { keys[keys.length - 1].easing = f.easing; keys.push({ t: h0 + f.tMs, j: pickJ(f.joints, names), easing: 'linear' }); }
        sustainEnd = Math.max(e, keys[keys.length - 1].t);
        moving.push([h0, sustainEnd]);
      } else if (cyclic.length || wave) {
        const scale = CYCLE_TEMPO[a.tempo] ?? 1;
        const cyc = cyclic.map((c) => ({ ...c, periodMs: c.periodMs * scale }));
        const waveP0 = wave ? (lively?.wave ? WAVE_PERIOD_MS[lively.wave.driver] : getPose('left_arm', 'wave')!.cycle?.[0]?.periodMs ?? 600) * scale : 0;
        const periods = [...cyc.map((c) => c.periodMs), ...(waveP0 ? [waveP0] : [])];
        const maxP = Math.max(...periods), minP = Math.min(...periods) * (waveP0 ? 0.9 : 1);
        const fit = Math.max(1, Math.floor(room / maxP));
        let n = a.cycles !== undefined ? Math.min(a.cycles, MAX_CYCLES) : Math.max(2, Math.round((e - arrive) / maxP));
        n = Math.max(1, Math.min(n, fit, MAX_CYCLES * 2));
        let dur = n * maxP;
        let wc: { periods: number[]; amps: number[] } | undefined;
        if (waveP0 && wave) {
          wc = waveCycles(n, waveP0, livelyRng((lively?.seed ?? 0) ^ hashInt(a.id), 8));
          dur = wc.periods.reduce((x, y) => x + y, 0);
        }
        const ramp = Math.min(dur / 2, 0.5 * maxP);
        const step = minP / 8;
        const h0 = keys[keys.length - 1].t;
        const full = fullOf(target, names);
        for (let q = 1; q * step < dur - step * 0.5; q++) {
          const env = cycleEnvelope(q * step, dur, ramp);
          let j: JointPose = addCycles(full, cyc, q * step, env);
          if (wc && wave) j = clampJointsOf({ ...j, ...waveAt(wave, env * swingAt(q * step, wc)) } as JointPose);
          keys.push({ t: h0 + q * step, j: pickJ(j, names), easing: 'linear' });
        }
        keys.push({ t: h0 + dur, j: target, easing: 'linear' });
        sustainEnd = Math.max(e, h0 + dur);
        moving.push([h0, h0 + dur]);
      } else if (sustainEnd > keys[keys.length - 1].t) {
        keys.push({ t: sustainEnd, j: target, easing: 'linear' });
      }
      // release (back to rest) unless the pose holds or the track's next action takes over
      let endT = sustainEnd;
      if (!a.hold && !(next && nextS <= sustainEnd + RELEASE_GAP_MS)) {
        const back = transitionMs(a.tempo, partDisp(track, restJ, target, rest)) * styleTempo * runTempo;
        const rel = Math.round(Math.max(MIN_RISE_MS, back));
        if (keys[keys.length - 1].t < sustainEnd) keys.push({ t: sustainEnd, j: target, easing: 'linear' });
        keys[keys.length - 1].easing = 'ease_in_out';
        keys.push({ t: sustainEnd + rel, j: rest, easing: 'linear' });
        gate.push([sustainEnd, 1], [sustainEnd + rel, 0]);
        moving.push([sustainEnd, sustainEnd + rel]);
        endT = sustainEnd + rel;
        if (track === 'head') headMoments.push({ a, t0: endT - rel, moveEnd: endT, gaze: 'viewer' });
      }
      prevEnd = Math.max(s + 1, Math.min(endT, nextS));
      lastT = Math.max(lastT, endT);
      info.actions[a.id] = { track, t0: s, arrive, sustainEnd, endT };
      if (track === 'head') headMoments.push({ a, t0: s, moveEnd: arrive, endT: sustainEnd, gaze: a.gaze });
      if (track === 'left_arm' || track === 'right_arm') handAt.push({ t0: s, t1: endT, side: track === 'left_arm' ? 'l' : 'r' });
      if (style) timings.push({ beatIndex: a.beat, arriveMs: arrive, holdMs: Math.max(0, sustainEnd - arrive), flourish: decision.beats.find((b) => b.beatIndex === a.beat)?.flourish, hand: track === 'left_arm' ? 'l' : track === 'right_arm' ? 'r' : null });
    });
    trackKeys[track] = keys;
    gates[track] = gate;
  }
  // gaze moments (after every track exists: a hand-watching gaze aims at the composite hand position)
  const gazeBeats = headMoments.map((h) => gazeInfo(h.a, h.t0, h.moveEnd, h.gaze, h.endT));

  /** Target part joints for an action (+ cycle / wave / alternation data). */
  function actionTarget(a: ActionDecision, track: Upper) {
    const names = PART_JOINTS[track];
    const poses = { ...DEFAULT_POSE, [track]: a.pose } as Record<BodyPart, string>;
    const hand = track === 'left_arm' ? 'left' : track === 'right_arm' ? 'right' : undefined;
    let full = styleJ(composePose(poses, warnings).joints, poses, hand);
    const lib = getPose(track, a.pose);
    const side = track === 'left_arm' ? 'l' : track === 'right_arm' ? 'r' : null;
    const wave = side && waveP && a.pose === 'wave' ? waveP[side] : undefined;
    if (lively) {
      if (!decision.plan.userPersonality) full = capEmotion(full, restJ, poses, lively.intensity, a.gaze);
      full = varyPose(full, poses, vary!, wave && side ? [side] : []);
      if (wave) full = { ...full, ...wave.centre } as JointPose;
    }
    let target = pickJ(full, names);
    const cyclic = wave ? [] : lib?.cycle ?? [];
    if (a.size < 1 && !cyclic.length && !wave && a.pose !== DEFAULT_POSE[track]) {
      target = slerpPart(pickJ(restJ, names), target, a.size, names);
      if (side) target = guardPart(track, target, pickJ(full, names));
    }
    let alt: { joints: Partial<JointPose>; count: number; periodMs: number; bounce?: number } | undefined;
    if (a.alternate) {
      const bp = { ...DEFAULT_POSE, [track]: a.alternate.pose } as Record<BodyPart, string>;
      // the knee bounce of a card cycle lives on the legs track
      alt = { joints: pickJ(styleJ(composePose(bp, warnings).joints, bp, hand), names), count: a.alternate.count, periodMs: a.alternate.periodMs };
    }
    return { target, cyclic: a.alternate ? [] : cyclic, wave: a.alternate ? undefined : wave, alt };
  }
  function fullOf(part: Partial<JointPose>, names: readonly JointName[]): JointPose {
    return { ...restJ, ...pickJ(part, names) } as JointPose;
  }
  /** Arm parts: keep extrapolated / scaled keys out of the torso (the authored pose is the safe fallback). */
  function guardPart(track: BodyPart, cand: Partial<JointPose>, safe: Partial<JointPose>): Partial<JointPose> {
    if (track !== 'left_arm' && track !== 'right_arm') return cand;
    const names = PART_JOINTS[track];
    return pickJ(guardArms(fullOf(cand, names), fullOf(safe, names)), names);
  }
  function gazeInfo(a: ActionDecision, t0: number, moveEnd: number, gaze: ActionDecision['gaze'], endT?: number): LivelyBeatInfo {
    const legs = base.legsAt(t0);
    const dom = handAt.filter((h) => h.t0 <= moveEnd && h.t1 >= moveEnd).map((h) => h.side);
    return {
      beatIndex: a.beat, t0, moveEnd, endT: endT ?? moveEnd, gaze, legs: legs.legs, head: a.pose, root: legs.root, gait: legs.gait, airborne: false,
      target: composite(moveEnd).joints, dominant: dom.length === 1 ? dom[0] : null, cyclicHead: !!getPose('head', a.pose)?.cycle?.length,
      still: stillAt(t0),
    };
  }

  // ---------------- 3. blend ----------------
  function composite(t: number): { joints: JointPose; root: PoseKey['root']; lift: number } {
    const b = baseAt(t);
    const out = { ...b.joints } as JointPose;
    for (const track of UPPER_TRACKS) {
      const keys = trackKeys[track];
      if (!keys) continue;
      const names = PART_JOINTS[track];
      const tj = sampleTrack(keys, names, t, ease);
      const w = BASE_WEIGHT[track](evalGate(gates[track], t));
      for (const j of names) {
        const v = tj[j]!, bj = b.joints[j], r = libRest[j];
        out[j] = clampEuler(j, [v[0] + w * (bj[0] - r[0]), v[1] + w * (bj[1] - r[1]), v[2] + w * (bj[2] - r[2])]);
      }
    }
    const lift = Math.max(0, base.liftAt(t));
    return { joints: out, root: b.root, lift };
  }

  const endMs = Math.round(Math.max(lastT, baseClip.durationMs) + FINAL_SETTLE_MS);
  const isMoving = (t: number) => moving.some(([a, b]) => t > a - 1 && t < b + 1) || base.movingAt(t);
  const firstMove = Math.min(...moving.map((m) => m[0]), base.firstMove);
  // key beat attribution: while the legs travel or change level, the legs action's beat (the judges exempt a walking
  // beat from the standing checks); otherwise the latest beat that has started
  const legsMoves = legsActs.filter((a) => visibleActions(tld.actions).has(a.id)).map((a) => ({ beat: a.beat, w: base.windows.get(a.id) })).filter((x) => x.w && x.w.moveEnd > x.w.t0 + 1);
  // beat boundaries: beat i starts when its first visible action starts, but not before the previous beat's visible
  // actions that were already under way have arrived (overlapping beats would otherwise cut a rise in half and leave a
  // beat that never shows), and never after beat i's own first arrival
  const vis = visibleActions(tld.actions);
  const seenOf = (i: number) => tld.actions.filter((a) => a.beat === i && vis.has(a.id) && info.actions[a.id]);
  const bounds: number[] = beatsTl.map((b, i) => {
    const mine = tld.actions.filter((a) => a.beat === i && info.actions[a.id]);
    const use = seenOf(i).length ? seenOf(i) : mine;
    return use.length ? Math.min(...use.map((a) => info.actions[a.id].t0)) : origin + b.start * 1000;
  });
  for (let i = 1; i < bounds.length; i++) {
    const own = seenOf(i);
    const cap = own.length ? Math.min(...own.map((a) => info.actions[a.id].arrive)) : Infinity;
    const under = seenOf(i - 1).filter((a) => info.actions[a.id].t0 < bounds[i]).map((a) => info.actions[a.id].arrive);
    bounds[i] = Math.max(bounds[i - 1] + 1, Math.min(cap, Math.max(bounds[i], ...under)));
  }
  const beatAt = (t: number) => {
    const lm = legsMoves.find((x) => t >= Math.max(x.w!.t0, bounds[x.beat] ?? 0) && t <= x.w!.moveEnd);
    if (lm) return lm.beat;
    let bi = bounds.length ? 0 : -1;
    bounds.forEach((b0, i) => { if (b0 <= t + 1) bi = i; });
    return bi;
  };
  const dense: CompiledPoseKey[] = [];
  const times: number[] = [];
  for (let k = 0; k * TL_KEY_MS < endMs; k++) times.push(Math.round(k * TL_KEY_MS));
  times.push(endMs);
  for (const t of [...new Set(times)].sort((a, b) => a - b)) {
    const c = composite(t);
    const joints = Object.fromEntries(JOINTS.map((j) => [j, c.joints[j].map(r2)])) as JointPose;
    const rest = t < firstMove - 1;
    const key: CompiledPoseKey = {
      tMs: t, beatIndex: rest ? -1 : beatAt(t), joints, root: { x: r3(c.root.x), y: r3(c.root.y), z: r3(c.root.z), yaw: r3(c.root.yaw) }, easing: 'linear',
      kind: rest ? 'rest' : isMoving(t) ? 'pose' : 'hold',
    };
    if (c.lift > 0.001) key.lift = r3(c.lift);
    dense.push(key);
  }
  dense[dense.length - 1].kind = 'hold';
  (dense[dense.length - 1] as CompiledPoseKey).role = 'settle';
  const keys = thinKeys(dense);
  // anatomy (docs/anatomy.md): track blends can combine part poses into an impossible whole; project the keys
  const own = finalizeKeys(keys);
  // the base (beat) compile was projected on its own: keep what it had to fix (an impossible intent) on the record
  const bA = (baseClip as CompiledClip).anatomy;
  const anatomy = own || bA ? { fixed: (own?.fixed ?? 0) + (bA?.fixed ?? 0), via: (own?.via ?? 0) + (bA?.via ?? 0), ...((own?.worst?.excess ?? -1) >= (bA?.worst?.excess ?? -1) ? (own?.worst ? { worst: own.worst } : {}) : { worst: bA!.worst }) } : undefined;

  // ---------------- 4. sampling-time layers ----------------
  const refMs = rises.length ? Math.min(OVERLAP_REF_MS[1], Math.max(OVERLAP_REF_MS[0], median(rises))) : 0;
  const driver = opts.overlapDriver ?? (leads.length ? leads.reduce((a, c) => (c.disp > a.disp ? c : a)).lead : 'hips');
  // joint-angle coupling (docs/coupling.md): (b) mocap onset lags; (a) the layer, every DOF any action's pose sets pinned
  const cpl = resolveCoupling(decision.coupling, opts.coupling);
  const lagMs = cpl?.timing && (opts.overlap ?? OVERLAP_LAG) > 0 ? mocapOverlapDelays(refMs, driver) : overlapDelays(refMs, opts.overlap ?? OVERLAP_LAG, driver);
  const maxLag = Math.max(0, ...Object.values(lagMs));
  if (maxLag > 0 && keys.length > 1) {
    const last = keys[keys.length - 1];
    let lastMove = keys.length - 2;
    while (lastMove > 0 && sameJ(keys[lastMove].joints, last.joints)) lastMove--;
    const need = keys[lastMove + 1].tMs + maxLag + OVERLAP_SETTLE_MS;
    if (need > last.tMs) last.tMs = need;
    guardLaggedArms(keys, lagMs);
  }
  const durationMs = keys[keys.length - 1].tMs;
  const idle0 = opts.idle ?? IDLE_STRENGTH;
  const s100Idle = s100 && s100.layers.idle ? s100 : undefined;
  const idle = s100Idle ? styledIdleStrength(idle0, s100Idle.idle, IDLE_STRENGTH) : idle0;
  const styleSpec = style && L.events ? { events: scheduleEvents(style, dedupeTimings(timings), holdWindows(keys)) } : undefined;
  let livelySpec: ReturnType<typeof scheduleLively> | undefined;
  if (lively) {
    const holds = holdWindows(baseClip.keys).filter(([a, b]) => b - a > 0);
    const ctx = { durationMs, holds, gait: base.gaitWindows };
    const stance = scheduleLively(lively, base.stanceBeats, ctx);
    const gaze = scheduleLively(lively, gazeBeats.sort((a, b) => a.t0 - b.t0), { ...ctx, holds: [] });
    livelySpec = { ...stance, gaze: gaze.gaze };
  }
  // secondary motion (docs/secondary.md; acting parameters only, timelines never dance): absent when off
  const secSpec = secondarySpecOf(decision, opts, [], [], 0);
  const cpSpec = couplingSpecOf(cpl, 'all', libRest, {}, (decision.timeline?.actions ?? []).flatMap((a) => [{ [a.track]: a.pose }, ...(a.alternate ? [{ [a.track]: a.alternate.pose }] : [])]));
  const id = 'hclip_' + hashString(JSON.stringify({ p: decision.prompt, tl: 4, k: keys.map((k) => [k.tMs, k.joints, k.root, k.easing, k.kind]), ...(maxLag ? { lag: lagMs } : {}), ...(idle > 0 ? { idle } : {}), ...(styleSpec ? { style: styleSpec } : {}), ...(livelySpec ? { lively: livelySpec } : {}), ...(secSpec ? { secondary: secSpec } : {}), ...(cpSpec ? { coupling: cpSpec } : {}), ...(s100 ? { s100 } : {}) }));
  const shift0 = style && L.idle && style.shift !== 1 ? style.shift : 1;
  const shift1 = livelySpec ? Math.round(shift0 * LIVELY_IDLE_SHIFT * 1000) / 1000 : shift0;
  const shift = s100Idle ? Math.round(shift1 * s100Idle.shift * 1000) / 1000 : shift1;
  const seed = cpl ? offIdleSeed(decision, opts) ?? idleSeed(id) : s100 ? offStyleIdleSeed(decision, opts) ?? idleSeed(id) : idleSeed(id);
  const idleSpec = idle > 0 ? { idle: { strength: idle, seed, ...(shift !== 1 ? { shift } : {}), ...(base.gaitWindows.length ? { quiet: base.gaitWindows } : {}), ...(s100Idle ? idleStyleOf(s100Idle) : {}) } } : {};
  const clip: CompiledClip = { id, prompt: decision.prompt, durationMs, keys, ...(maxLag ? { lagMs } : {}), ...idleSpec, ...(styleSpec ? { style: styleSpec } : {}), ...(livelySpec ? { lively: livelySpec } : {}), ...(anatomy ? { anatomy } : {}), ...(secSpec ? { secondary: secSpec } : {}), ...(cpSpec ? { coupling: cpSpec } : {}) };
  return { clip, warnings: [...warnings, ...base.warnings], tracks: info };
}

function dedupeTimings(ts: BeatTiming[]): BeatTiming[] {
  const seen = new Set<number>();
  return ts.sort((a, b) => a.arriveMs - b.arriveMs).filter((t) => (seen.has(t.beatIndex) ? false : (seen.add(t.beatIndex), true)));
}

function hashInt(s: string): number {
  return parseInt(hashString(s), 16) >>> 0;
}

function sameJ(a: JointPose, b: JointPose): boolean {
  return JOINTS.every((j) => a[j][0] === b[j][0] && a[j][1] === b[j][1] && a[j][2] === b[j][2]);
}

/**
 * Drop interior keys that the linear interpolation of their kept neighbours reproduces within THIN_DEG / THIN_M
 * (checked against every dropped key in between). Kind changes are kept. Linear easing is exact on the kept keys.
 */
export function thinKeys(dense: CompiledPoseKey[]): CompiledPoseKey[] {
  if (dense.length <= 2) return dense;
  const out: CompiledPoseKey[] = [dense[0]];
  let anchor = 0;
  const fits = (a: CompiledPoseKey, b: CompiledPoseKey, m: CompiledPoseKey) => {
    const u = (m.tMs - a.tMs) / Math.max(1, b.tMs - a.tMs);
    for (const j of JOINTS) for (let x = 0; x < 3; x++) {
      if (Math.abs(a.joints[j][x] + (b.joints[j][x] - a.joints[j][x]) * u - m.joints[j][x]) > THIN_DEG) return false;
    }
    const lin = (p: number, q: number) => p + (q - p) * u;
    return Math.abs(lin(a.root.x, b.root.x) - m.root.x) <= THIN_M && Math.abs(lin(a.root.y, b.root.y) - m.root.y) <= THIN_M &&
      Math.abs(lin(a.root.z, b.root.z) - m.root.z) <= THIN_M && Math.abs(lin(a.root.yaw, b.root.yaw) - m.root.yaw) <= THIN_DEG &&
      Math.abs(lin(a.lift ?? 0, b.lift ?? 0) - (m.lift ?? 0)) <= THIN_M;
  };
  for (let i = 1; i < dense.length - 1; i++) {
    const a = dense[anchor], next = dense[i + 1];
    // the first and last key of each beat / kind run stay (beat ranges are read off the keys)
    let ok = dense[i].kind === a.kind && dense[i].beatIndex === a.beatIndex && next.kind === dense[i].kind && next.beatIndex === dense[i].beatIndex;
    for (let m = anchor + 1; ok && m <= i; m++) ok = fits(a, next, dense[m]);
    if (!ok) { out.push(dense[i]); anchor = i; }
  }
  out.push(dense[dense.length - 1]);
  return out;
}


// ---------------- base layer ----------------
interface BaseLayer {
  clip: CompiledClip;
  warnings: string[];
  windows: Map<string, { t0: number; moveEnd: number; endT: number }>;
  stanceBeats: LivelyBeatInfo[];
  gaitWindows: [number, number][];
  firstMove: number;
  legsAt(t: number): { legs: string; root: RootMove; gait: boolean };
  liftAt(t: number): number;
  movingAt(t: number): boolean;
}

/** Max hold per synthetic beat (the beat compiler clamps script holds to 3 s). */
const BASE_HOLD_MAX = 3000;
const FILLER_MOVE_MS = 400;

/**
 * Compile the legs track as a synthetic beat sequence (upper body at rest, no layers: the timeline adds them). Hold
 * times are solved so each action starts at origin + startMs: a first pass measures where each beat really starts
 * (gait and level changes have their own durations), the next passes correct the holds. Long gaps get filler beats.
 * No legs actions = a standing base (rest keys only).
 */
function compileBase(legs: ActionDecision[], origin: number, prompt: string, s100?: Style100Params, walkArms?: WalkArms): BaseLayer {
  type Seg = { id: string | null; startMs: number; pose: string; root: RootMove; a?: ActionDecision };
  const segs: Seg[] = [];
  legs.forEach((a, k) => {
    segs.push({ id: a.id, startMs: a.startMs, pose: a.pose, root: a.root ?? 'stay', a });
    const next = legs[k + 1];
    // a non-standing legs pose that does not hold stands back up at its end
    if (!a.hold && (a.root ?? 'stay') === 'stay' && !STANDING.has(a.pose) && (!next || next.startMs > a.endMs + 300)) segs.push({ id: null, startMs: a.endMs, pose: 'stand', root: 'stay' });
  });
  const lead = origin + (segs[0]?.startMs ?? 0);
  const FIXED = { confidence: 1, probabilities: {}, hold: 'none' as const };
  const build = (holds: number[]) => {
    const beats: BeatDecision[] = [];
    const ids: (string | null)[] = [];
    const segBeat: number[] = [];
    segs.forEach((sg, k) => {
      const a = sg.a;
      segBeat[k] = beats.length;
      beats.push({
        ...FIXED, beatIndex: beats.length, poses: { ...DEFAULT_POSE, legs: sg.pose }, root: sg.root, tempo: a?.tempo ?? 'normal', easing: a?.easing ?? 'ease_in_out',
        active: { head: false, spine: false, left_arm: false, right_arm: false, legs: true },
        timing: { moveMs: a ? a.endMs - a.startMs : 700, holdMs: Math.min(BASE_HOLD_MAX, Math.max(0, holds[k] ?? 0)) },
        ...(a?.steps !== undefined ? { steps: a.steps } : {}), ...(a?.turnDeg !== undefined ? { turnDeg: a.turnDeg } : {}),
        ...(a?.alternate ? { alternate: { poses: { legs: a.alternate.pose }, count: a.alternate.count, periodMs: a.alternate.periodMs, ...(a.alternate.bounce ? { bounce: a.alternate.bounce } : {}) } } : {}),
        ...(a?.customPoses?.length ? { customPoses: a.customPoses } : {}),
      });
      ids.push(sg.id);
      // fillers for gaps past the hold cap (the same legs pose, no move)
      let extra = Math.max(0, (holds[k] ?? 0) - BASE_HOLD_MAX);
      const keep = sg.pose === 'march' || sg.root !== 'stay' ? 'stand' : sg.pose;
      while (extra > 50) {
        const h = Math.min(BASE_HOLD_MAX, Math.max(0, extra - FILLER_MOVE_MS));
        beats.push({ ...FIXED, beatIndex: beats.length, poses: { ...DEFAULT_POSE, legs: keep }, root: 'stay', tempo: 'snappy', easing: 'linear', active: { head: false, spine: false, left_arm: false, right_arm: false, legs: false }, timing: { moveMs: FILLER_MOVE_MS, holdMs: h } });
        ids.push(null);
        extra -= FILLER_MOVE_MS + h;
      }
    });
    const d: SequenceDecision = { prompt, plan: { prompt, beats: beats.map((b) => ({ index: b.beatIndex, phrase: '' })), source: 'rules', latencyMs: 0 }, beats, source: 'rules', confidence: 1, latencyMs: 0 };
    const r = compileClipDetailed(d, { noLively: true, noPersonality: true, noSegments: true, noTimeline: true, overlap: 0, idle: 0, leadInMs: lead, ...(walkArms ? { walkArms } : {}), ...(s100 ? { style100Params: s100 } : { style100: false }) });
    return { r, beats, ids, segBeat };
  };
  /** Start of each synthetic beat: the key before its first key. */
  const starts = (c: CompiledClip, n: number): number[] => {
    const out: number[] = [];
    for (let b = 0; b < n; b++) {
      const i = c.keys.findIndex((k) => k.beatIndex === b);
      out.push(i > 0 ? c.keys[i - 1].tMs : NaN);
    }
    return out;
  };
  // pass 1: hold = the gap to the next start minus the scripted span; then up to 2 passes corrected by the measured drift
  let holds = segs.map((sg, k) => (segs[k + 1] ? segs[k + 1].startMs - sg.startMs - (sg.a ? sg.a.endMs - sg.a.startMs : 700) : 0));
  let res = build(holds);
  for (let pass = 0; pass < 2 && segs.length > 1; pass++) {
    const real = starts(res.r.clip, res.beats.length);
    let changed = false;
    holds = holds.map((h, k) => {
      if (k + 1 >= segs.length) return h;
      const drift = origin + segs[k + 1].startMs - real[res.segBeat[k + 1]];
      if (!Number.isFinite(drift) || Math.abs(drift) < 20) return h;
      changed = true;
      return Math.max(0, h + drift);
    });
    if (!changed) break;
    res = build(holds);
  }
  const clip = res.r.clip;
  const real = starts(clip, res.beats.length);
  const windows = new Map<string, { t0: number; moveEnd: number; endT: number }>();
  const stanceBeats: LivelyBeatInfo[] = [];
  const gaitWindows: [number, number][] = [];
  const spans: { t0: number; t1: number; legs: string; root: RootMove; gait: boolean; moveEnd: number }[] = [];
  const moveSpans: [number, number][] = [];
  res.beats.forEach((b, bi) => {
    const t0 = real[bi];
    const ks = clip.keys.filter((k) => k.beatIndex === bi);
    if (!ks.length || !Number.isFinite(t0)) return;
    const poseKeys = ks.filter((k) => k.kind !== 'hold');
    const moveEnd = poseKeys.length ? poseKeys[poseKeys.length - 1].tMs : ks[0].tMs;
    const endT = ks[ks.length - 1].tMs;
    const gait = ks.some((k) => (k as CompiledPoseKey).role === 'gait') && !!gaitKindOf(b.root);
    if (gait) gaitWindows.push([t0, moveEnd]);
    spans.push({ t0, t1: endT, legs: b.poses.legs, root: b.root, gait, moveEnd });
    if (b.active?.legs !== false && moveEnd > t0 + 1) moveSpans.push([t0, moveEnd]);
    const id = res.ids[bi];
    const a = id ? legs.find((x) => x.id === id) : undefined;
    if (id) windows.set(id, { t0, moveEnd, endT });
    if (b.active?.legs === false) return; // fillers carry no weight event
    stanceBeats.push({
      beatIndex: bi, t0, moveEnd, endT, ...(a?.weight ? { weight: a.weight } : {}), legs: b.poses.legs === 'march' ? 'stand' : b.poses.legs, head: 'neutral', root: b.root,
      gait, airborne: !!getPose('legs', b.poses.legs)?.airborne, target: ks[ks.length - 1].joints, dominant: null, cyclicHead: false,
    });
  });
  // alternation / cycle holds move too
  for (let i = 0; i + 1 < clip.keys.length; i++) if ((clip.keys[i + 1] as CompiledPoseKey).role === 'cycle') moveSpans.push([clip.keys[i].tMs, clip.keys[i + 1].tMs]);
  const lifts = clip.keys.map((k) => [k.tMs, (k as CompiledPoseKey).lift ?? 0] as [number, number]);
  return {
    clip, warnings: res.r.warnings, windows, stanceBeats, gaitWindows,
    firstMove: moveSpans.length ? Math.min(...moveSpans.map((m) => m[0])) : Infinity,
    legsAt: (t) => {
      let cur = { legs: 'stand', root: 'stay' as RootMove, gait: false };
      for (const s2 of spans) if (s2.t0 <= t) cur = { legs: s2.legs, root: s2.root, gait: s2.gait && t <= s2.moveEnd };
      return cur;
    },
    liftAt: (t) => {
      for (let i = 0; i < lifts.length; i++) {
        if (lifts[i][0] > t) {
          const [ta, la] = lifts[Math.max(0, i - 1)], [tb, lb] = lifts[i];
          return tb > ta ? la + ((lb - la) * (t - ta)) / (tb - ta) : lb;
        }
      }
      return lifts.length ? lifts[lifts.length - 1][1] : 0;
    },
    movingAt: (t) => moveSpans.some(([a, b]) => t > a - 1 && t < b + 1),
  };
}

/** Clip of a timeline decision with its per-action windows (dashboard lanes, self-correct key times). */
export function timelineWindows(decision: SequenceDecision, opts: CompileOptions = {}): TimelineTrackInfo {
  return compileTimelineDetailed(decision, opts).tracks;
}
