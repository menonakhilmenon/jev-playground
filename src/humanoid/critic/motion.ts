// Motion / reference critic (docs/critic.md): "measure against the real version" without a user video. Uses the best
// reference available for the prompt:
//   - dance runs: statistics of real dance mocap (AIST++ basic choreographies, data/critic/dance-stats.json; our dance
//     takes as a fallback), compared feature by feature (bounce, knees, stance, torso, head, arms, lockstep, accents);
//   - anchored moves: the image-model reference key poses of the card (data/anchor/refs, joints extracted from a
//     picture), compared in pose-parameter space at the counts / key moments the key is expected;
//   - acting beats: real mocap of the same action (data/motionlib retrieval, the top segments of each beat), compared
//     on motion statistics;
//   - always: realism v2 (motion-feature model trained on real vs generated) and foot contact.
// Returns a 0..1 score per source, the combined score, and localised critiques with suggested edits. Node (files).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HumanoidClip, JointName, PoseKey, SequenceDecision, Euler } from '../types.js';
import { sampleClip, sampleTrace } from '../sample.js';
import { fk } from '../skeleton.js';
import { planAnchor } from '../anchor/types.js';
import { CardReferences } from '../anchor/reference.js';
import { jointsToParams, armDir, type PoseParams } from '../imagekeys/bins.js';
import { judgeRealismV2 } from '../realism/v2.js';
import type { MotionLibrary } from '../motionlib/library.js';
import { decodeFrame } from '../motionlib/track.js';
import { clipSkel, danceFeatures, robustZ, FEATURE_INFO, DANCE_FEATURES, type DanceFeature, type DanceFeatures, type DanceStats, type FeatureStat, featureStats } from './dancefeat.js';
import { gridOf, type Moment } from './context.js';
import type { Critique, CriticPart, EditOp } from './types.js';

export const DANCE_STATS_PATH = fileURLToPath(new URL('../../../data/critic/dance-stats.json', import.meta.url));
let statsCache: DanceStats | null | undefined;
export function loadDanceStats(): DanceStats | null {
  if (statsCache !== undefined) return statsCache;
  statsCache = existsSync(DANCE_STATS_PATH) ? (JSON.parse(readFileSync(DANCE_STATS_PATH, 'utf8')) as DanceStats) : null;
  return statsCache;
}

/** Features that feed the dance score (wrist_above_shoulder depends on the move; head_lag is ~0 at 30 fps in the data). */
export const SCORED_DANCE_FEATURES: DanceFeature[] = ['bounce_amp', 'knee_flex_mean', 'knee_flex_range', 'stance_width', 'sway_amp', 'trunk_lean_mean', 'trunk_lean_std', 'head_bob_amp', 'wrist_speed', 'wrist_speed_p90', 'ankle_speed', 'sync', 'accel_ratio', 'bounce_reg'];

/** A critique carrying the edits the critic would try (the director may use or ignore them). */
export interface MotionCritique extends Critique { suggest?: EditOp[] }

export interface MotionCriticResult {
  score: number;
  parts: Record<string, number>;
  critiques: MotionCritique[];
  features?: Partial<DanceFeatures>;
  z?: Partial<Record<DanceFeature, number>>;
  /** Key-pose distances (deg per part) at the moments a card key is expected. */
  keyDist?: Array<{ t: number; key: string; part: string; deg: number }>;
  realismLogit?: number;
  latencyMs: number;
}

const featScore = (z: number) => 1 / (1 + (Math.max(0, Math.abs(z) - 0.5) / 1.5) ** 2);
const partOf = (f: DanceFeature): CriticPart => { const p = FEATURE_INFO[f].part; return p === 'arms' ? 'whole' : p === 'whole' ? 'whole' : p; };

/** Edits a feature deviation suggests (direction from the sign of z). */
function suggestFor(f: DanceFeature, z: number, win: { t0: number; t1: number }, dance: boolean): EditOp[] {
  const up = z < 0; // feature too low -> increase it
  switch (f) {
    case 'bounce_amp': case 'knee_flex_range': return dance ? [{ op: 'footwork', dip: up ? 1.5 : 0.7 }] : [];
    case 'knee_flex_mean': return [{ op: 'legs', target: { key: '*' }, depth: up ? 0.04 : -0.05 }];
    case 'stance_width': return [{ op: 'legs', target: { key: '*' }, width: up ? 1.15 : 0.85 }];
    case 'sway_amp': return dance ? [{ op: 'footwork', shift: up ? 1.5 : 0.7 }] : [];
    case 'trunk_lean_mean': return [{ op: 'pose', target: { key: '*' }, part: 'spine', param: 'lean', delta: up ? 6 : -6 }];
    case 'trunk_lean_std': return up ? [{ op: 'amplitude', part: 'spine', scale: 1.4, ...win }, { op: 'secondary', scope: dance ? 'dance' : 'acting', knob: 'bounceCoupling', value: 1.8 }] : [{ op: 'amplitude', part: 'spine', scale: 0.75, ...win }];
    case 'head_bob_amp': return up ? [{ op: 'secondary', scope: dance ? 'dance' : 'acting', knob: 'headLag', value: 1.1 }, { op: 'amplitude', part: 'head', scale: 1.4, ...win }] : [{ op: 'amplitude', part: 'head', scale: 0.7, ...win }];
    case 'wrist_speed': case 'wrist_speed_p90': return [{ op: 'amplitude', part: 'left_arm', scale: up ? 1.3 : 0.8, ...win }, { op: 'amplitude', part: 'right_arm', scale: up ? 1.3 : 0.8, ...win }];
    case 'ankle_speed': return dance ? [{ op: 'footwork', lift: up ? 1.5 : 0.7 }] : [];
    case 'sync': return z > 0 ? [{ op: 'lag', part: 'head', ms: 60, ...win }, { op: 'secondary', scope: dance ? 'dance' : 'acting', knob: 'lag', value: 50 }] : [];
    case 'accel_ratio': return [{ op: 'sharpness', part: 'upper', amount: up ? 0.6 : -0.4, ...win }];
    default: return [];
  }
}

// ---------------- pose-parameter distance ----------------

function vecAngle(a: [number, number, number], b: [number, number, number]): number {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
}
/** Per-part distance (deg) between two poses in pose-parameter space. */
export function poseParamDistance(a: PoseParams, b: PoseParams): Record<'left_arm' | 'right_arm' | 'spine' | 'head' | 'legs', number> {
  const arm = (x: PoseParams['leftArm'], y: PoseParams['leftArm']) => 0.6 * vecAngle(armDir(x.upperElev, x.upperAz), armDir(y.upperElev, y.upperAz)) + 0.4 * vecAngle(armDir(x.foreElev, x.foreAz), armDir(y.foreElev, y.foreAz));
  const leg = (x: PoseParams['leftLeg'], y: PoseParams['leftLeg']) => (Math.abs(x.thighFlex - y.thighFlex) + Math.abs(x.thighOut - y.thighOut) + Math.abs(x.kneeFlex - y.kneeFlex)) / 2;
  return {
    left_arm: arm(a.leftArm, b.leftArm),
    right_arm: arm(a.rightArm, b.rightArm),
    spine: Math.abs(a.spine.lean - b.spine.lean) + Math.abs(a.spine.side - b.spine.side) + 0.5 * Math.abs(a.spine.twist - b.spine.twist),
    head: Math.abs(a.head.pitch - b.head.pitch) + 0.5 * Math.abs(a.head.yaw - b.head.yaw),
    legs: (leg(a.leftLeg, b.leftLeg) + leg(a.rightLeg, b.rightLeg)) / 2,
  };
}

/** Which arm parameter to move (and how much) to bring the clip's arm toward the reference. */
function armSuggestion(cur: PoseParams['leftArm'], ref: PoseParams['leftArm']): { param: 'upper_raise' | 'fore_raise' | 'upper_out'; delta: number } {
  const du = ref.upperElev - cur.upperElev, df = ref.foreElev - cur.foreElev, da = ((ref.upperAz - cur.upperAz + 540) % 360) - 180;
  const opts = [{ param: 'upper_raise' as const, delta: du, w: Math.abs(du) }, { param: 'fore_raise' as const, delta: df, w: Math.abs(df) * 0.8 }, { param: 'upper_out' as const, delta: da, w: Math.abs(da) * 0.6 * Math.sin((cur.upperElev * Math.PI) / 180) }];
  const best = opts.sort((a, b) => b.w - a.w)[0];
  return { param: best.param, delta: Math.max(-20, Math.min(20, best.delta * 0.5)) };
}

// ---------------- motion statistics for acting beats (real mocap of the same action) ----------------

const ACT_FEATURES: DanceFeature[] = ['wrist_speed', 'wrist_speed_p90', 'trunk_lean_std', 'knee_flex_range', 'head_bob_amp', 'sync', 'accel_ratio', 'sway_amp'];

function segmentClip(lib: MotionLibrary, seg: Parameters<MotionLibrary['frames']>[0]): HumanoidClip {
  const frames = lib.frames(seg).map(decodeFrame);
  const keys: PoseKey[] = frames.map((fr, k) => ({ tMs: (k * 1000) / lib.fps, beatIndex: 0, joints: fr.joints, root: fr.root, easing: 'linear', kind: 'pose' }));
  return { id: seg.id, prompt: seg.label, durationMs: keys[keys.length - 1].tMs, keys, recorded: true };
}

/** Reference joints of a card key: the cache entry for the card's current text, else the newest picture of that key
 *  (the card text was refined after some pictures were drawn; the picture still shows the key pose). */
export function refJointsOf(refs: CardReferences, card: import('../anchor/types.js').MoveCard, key: string): Record<JointName, Euler> | undefined {
  const hit = refs.cached(card, key);
  if (hit) return hit.joints;
  try {
    const pre = `${card.id}__${key}__`;
    const files = readdirSync(refs.dir).filter((f) => f.startsWith(pre) && f.endsWith('.json'));
    if (!files.length) return undefined;
    const newest = files.map((f) => ({ f, t: statSync(`${refs.dir}/${f}`).mtimeMs })).sort((a, b) => b.t - a.t)[0].f;
    return (JSON.parse(readFileSync(`${refs.dir}/${newest}`, 'utf8')) as { joints: Record<JointName, Euler> }).joints;
  } catch { return undefined; }
}

// ---------------- the critic ----------------

export interface MotionCriticOptions {
  moments: Moment[];
  /** Motion library for acting-beat references (absent = skip). */
  library?: MotionLibrary | null;
  refs?: CardReferences;
  /** Reference set name in dance-stats.json. Default 'aist_basic' (else 'takes'). */
  danceSet?: string;
  /** Skip realism v2 (tests). */
  noRealism?: boolean;
}

export function motionCritic(decision: SequenceDecision, clip: HumanoidClip, opts: MotionCriticOptions): MotionCriticResult {
  const t0 = performance.now();
  const critiques: MotionCritique[] = [];
  const parts: Record<string, number> = {};
  const weights: Record<string, number> = {};
  const out: Partial<MotionCriticResult> = {};
  const grid = gridOf(clip);
  const anchor = planAnchor(decision.plan);

  // 1. dance statistics vs real dance mocap
  const stats = loadDanceStats();
  if (grid && stats) {
    const set = stats.sets[opts.danceSet ?? 'aist_basic'] ?? stats.sets.takes;
    const win = { t0: Math.round(grid.t0Ms), t1: Math.round(grid.t0Ms + grid.counts * grid.countMs) };
    const f = danceFeatures(clipSkel(clip, 30, win.t0, win.t1));
    const z: Partial<Record<DanceFeature, number>> = {};
    const scores: number[] = [];
    for (const k of DANCE_FEATURES) {
      if (!set[k] || !Number.isFinite(f[k])) continue;
      z[k] = robustZ(f[k], set[k]);
      if (!SCORED_DANCE_FEATURES.includes(k)) continue;
      scores.push(featScore(z[k]!));
      const az = Math.abs(z[k]!);
      if (az > 1.0) {
        const info = FEATURE_INFO[k];
        critiques.push({
          critic: 'motion', ...win, part: partOf(k), ref: `dance:${k}`,
          issue: `${info.what} is ${f[k].toFixed(k.endsWith('_ms') || k.startsWith('knee') || k.startsWith('trunk') ? 0 : 2)} vs ${set[k].median.toFixed(2)} in real dancing (${z[k]! > 0 ? '+' : ''}${z[k]!.toFixed(1)} spreads)`,
          direction: z[k]! < 0 ? info.low : info.high,
          severity: Math.min(1, 0.25 + (az - 1) / 2.5), confidence: 0.6,
          suggest: suggestFor(k, z[k]!, win, true),
        });
      }
    }
    parts.dance_stats = scores.reduce((a, b) => a + b, 0) / Math.max(1, scores.length);
    weights.dance_stats = 0.4;
    out.features = f;
    out.z = z;
  }

  // 2. image-model reference key poses of the card, at the moments the key is expected
  if (anchor) {
    const refs = opts.refs ?? new CardReferences();
    const keyDist: NonNullable<MotionCriticResult['keyDist']> = [];
    const sims: number[] = [];
    for (const m of opts.moments.filter((x) => x.key)) {
      const refJ = refJointsOf(refs, anchor.card, m.key!);
      if (!refJ) continue;
      const s = sampleClip(clip, m.t);
      const cur = jointsToParams(s.joints as Record<JointName, Euler>);
      const tgt = jointsToParams(refJ);
      const d = poseParamDistance(cur, tgt);
      for (const [part, deg] of Object.entries(d)) {
        // the circling arm moves through its loop: compare it only loosely
        const circling = decision.beats.find((b) => b.beatIndex === m.beat)?.alternate?.circle?.arm === part;
        keyDist.push({ t: m.t, key: m.key!, part, deg });
        sims.push(Math.exp(-(circling ? deg / 2 : deg) / 45));
      }
    }
    // one critique per (key, part) with the worst mean distance
    const by = new Map<string, { key: string; part: string; deg: number[]; t: number[] }>();
    for (const k of keyDist) { const id = `${k.key}|${k.part}`; const e = by.get(id) ?? { key: k.key, part: k.part, deg: [], t: [] }; e.deg.push(k.deg); e.t.push(k.t); by.set(id, e); }
    for (const e of by.values()) {
      const mean = e.deg.reduce((a, b) => a + b, 0) / e.deg.length;
      if (mean < 35 || e.part === 'legs') continue;
      const m = opts.moments.find((x) => x.key === e.key)!;
      const s = sampleClip(clip, m.t);
      const cur = jointsToParams(s.joints as Record<JointName, Euler>);
      const tgt = jointsToParams(refJointsOf(refs, anchor.card, e.key)!);
      const suggest: EditOp[] = [];
      let direction = `move the ${e.part.replace('_', ' ')} toward the reference picture of ${e.key}`;
      if (e.part === 'left_arm' || e.part === 'right_arm') {
        const a = armSuggestion(e.part === 'left_arm' ? cur.leftArm : cur.rightArm, e.part === 'left_arm' ? tgt.leftArm : tgt.rightArm);
        suggest.push({ op: 'pose', target: { key: e.key }, part: e.part, param: a.param, delta: a.delta });
        direction = `${a.param === 'upper_raise' ? (a.delta > 0 ? 'raise' : 'lower') + ' the upper arm' : a.param === 'fore_raise' ? (a.delta > 0 ? 'raise' : 'lower') + ' the forearm' : (a.delta > 0 ? 'swing the arm out' : 'bring the arm in')} toward the ${e.key} reference`;
      } else if (e.part === 'spine') {
        suggest.push({ op: 'pose', target: { key: e.key }, part: 'spine', param: 'lean', delta: Math.max(-12, Math.min(12, (tgt.spine.lean - cur.spine.lean) * 0.5)) });
      }
      critiques.push({ critic: 'motion', t0: Math.min(...e.t) - 100, t1: Math.max(...e.t) + 100, part: e.part as CriticPart, ref: `keyref:${e.key}:${e.part}`, issue: `${e.part.replace('_', ' ')} is ${Math.round(mean)}° from the reference key pose ${e.key}`, direction, severity: Math.min(1, mean / 90), confidence: 0.35, suggest });
    }
    if (sims.length) { parts.key_ref = sims.reduce((a, b) => a + b, 0) / sims.length; weights.key_ref = 0.2; out.keyDist = keyDist; }
  }

  // 3. acting beats: real mocap of the same action (motion-library retrieval)
  if (!grid && opts.library && decision.plan.script) {
    const segClips: HumanoidClip[] = [];
    const seen = new Set<string>();
    for (const b of decision.beats) {
      for (const c of opts.library.candidates(decision.plan, b.beatIndex).slice(0, 3)) {
        if (seen.has(c.seg.id) || c.seg.durationMs < 1500) continue;
        seen.add(c.seg.id);
        try { segClips.push(segmentClip(opts.library, c.seg)); } catch { /* missing track */ }
      }
    }
    if (segClips.length >= 2 && clip.durationMs >= 1500) {
      const ref = featureStats(segClips.map((c) => danceFeatures(clipSkel(c, 30))));
      const f = danceFeatures(clipSkel(clip, 30));
      const scores: number[] = [];
      for (const k of ACT_FEATURES) {
        const s: FeatureStat = ref[k];
        if (!s || !Number.isFinite(f[k])) continue;
        // few references: floor the spread at 25 % of the median
        const sigma = Math.max((s.p75 - s.p25) / 1.35, Math.abs(s.median) * 0.25, 1e-6);
        const zz = (f[k] - s.median) / sigma;
        scores.push(featScore(zz));
        if (Math.abs(zz) > 1.5) {
          const info = FEATURE_INFO[k];
          critiques.push({ critic: 'motion', t0: 0, t1: clip.durationMs, part: partOf(k), ref: `mocap:${k}`, issue: `${info.what} is ${f[k].toFixed(2)} vs ${s.median.toFixed(2)} in real recordings of this action`, direction: zz < 0 ? info.low.replace('with the music', 'like the real recording') : info.high, severity: Math.min(1, 0.2 + (Math.abs(zz) - 1.5) / 3), confidence: 0.45, suggest: suggestFor(k, zz, { t0: 0, t1: clip.durationMs }, false) });
        }
      }
      if (scores.length) { parts.mocap_ref = scores.reduce((a, b) => a + b, 0) / scores.length; weights.mocap_ref = 0.3; }
    }
  }

  // 4. realism v2 (real vs generated motion features)
  if (!opts.noRealism) {
    try {
      const r = judgeRealismV2(clip);
      out.realismLogit = r.logit;
      parts.realism = 1 / (1 + Math.exp(-r.logit / 4));
      weights.realism = 0.25;
      const worst = [...r.windows].sort((a, b) => a.score - b.score)[0];
      const neg = r.top.filter((x) => x.contrib < -0.15).slice(0, 2);
      if (worst && neg.length && worst.score < 0.2) critiques.push({ critic: 'motion', t0: worst.t0, t1: worst.t1, part: 'whole', ref: `realism:${neg[0].feature}`, issue: `least real-looking stretch (realism ${worst.score.toFixed(2)}); strongest cues: ${neg.map((x) => x.feature).join(', ')}`, direction: 'add weight and follow-through: let the torso, head and free arm lag and settle', severity: 0.3, confidence: 0.3, suggest: [{ op: 'secondary', scope: grid ? 'dance' : 'acting', knob: 'inertia', value: 1.4 }] });
    } catch { /* too short */ }
  }

  // 5. foot contact: a low ankle that slides
  const tr = sampleTrace(clip, Math.max(30, Math.round(clip.durationMs / 33)));
  const floor = Math.min(...tr.samples.flatMap((s) => [s.world.l_ankle[1], s.world.r_ankle[1]]));
  let slideMax = 0, slideT = 0;
  for (let i = 1; i < tr.samples.length; i++) {
    const a = tr.samples[i - 1], b = tr.samples[i];
    const dt = (b.t - a.t) / 1000;
    for (const j of ['l_ankle', 'r_ankle'] as const) {
      if (a.world[j][1] - floor > 0.02 || b.world[j][1] - floor > 0.02) continue;
      const v = Math.hypot(b.world[j][0] - a.world[j][0], b.world[j][2] - a.world[j][2]) / dt;
      if (v > slideMax) { slideMax = v; slideT = b.t; }
    }
  }
  parts.contact = slideMax < 0.25 ? 1 : Math.max(0, 1 - (slideMax - 0.25) / 1);
  weights.contact = 0.15;
  if (slideMax > 0.5) critiques.push({ critic: 'motion', t0: slideT - 150, t1: slideT + 150, part: 'legs', ref: 'contact:slide', issue: `a planted foot slides at ${slideMax.toFixed(2)} m/s`, direction: 'keep the planted foot still', severity: Math.min(1, slideMax / 2), confidence: 0.7 });

  const wsum = Object.keys(weights).reduce((a, k) => a + weights[k], 0);
  const score = Object.keys(weights).reduce((a, k) => a + weights[k] * parts[k], 0) / Math.max(1e-9, wsum);
  return { ...out, score, parts, critiques, latencyMs: performance.now() - t0 } as MotionCriticResult;
}

/** Helper for tests and eval: world positions of a pose. */
export const worldOf = (j: Record<JointName, Euler>) => fk(j, { x: 0, y: 0, z: 0, yaw: 0 });
