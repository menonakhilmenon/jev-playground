// Video-guided motion, variant C: the decision model (instead of code) chooses WHICH frames are keys and their TIMING.
//   call 1: a numbered contact strip of candidate frames (every ~candMs); one predicate per candidate: "is this a key
//           pose an animator must hit?" (P >= 0.5 = key; first and last always kept);
//   call 2: the same strip with the chosen keys marked; per chosen key a tempo choice (snappy / normal / slow) for the
//           move INTO it and a hold choice (none / short / long), mapped to time with the engine's own rules
//           (Fitts-style transitionMs + holdMs), as the library pipeline and image keys do.
// Poses at the chosen keys come from the same fill-in as variant B. Pure question builders + timing; the strip image
// and the calls are made by the pipeline.
import { HOLDS, TEMPOS, type Hold, type Tempo } from '../types.js';
import type { DecisionQuestion, DecisionsResult } from '../../decide/client.js';
import { holdMs, transitionMs } from '../compile.js';
import { fk } from '../skeleton.js';
import type { MotionFrame } from './motion.js';
import type { KeyPick } from './keys.js';

export function candidateFrames(frames: Pick<MotionFrame, 'tMs'>[], candMs = 333, max = 24): number[] {
  const n = frames.length;
  if (!n) return [];
  const span = frames[n - 1].tMs - frames[0].tMs;
  const step = Math.max(candMs, span / Math.max(1, max - 1));
  const out: number[] = [];
  for (let t = frames[0].tMs; t <= frames[n - 1].tMs + 1; t += step) {
    let best = 0;
    for (let i = 0; i < n; i++) if (Math.abs(frames[i].tMs - t) < Math.abs(frames[best].tMs - t)) best = i;
    if (!out.includes(best)) out.push(best);
  }
  if (out[out.length - 1] !== n - 1) out.push(n - 1);
  return out.slice(0, max + 1);
}

export function keyQuestions(nCand: number): DecisionQuestion[] {
  return Array.from({ length: nCand }, (_, i) => ({
    type: 'predicate' as const,
    name: `frame_${i + 1}_key`,
    instructions: `Is frame ${i + 1} a KEY POSE that the animation must hit: an extreme of a movement, a turning point, a foot plant or landing, or the start or end of a held pose? Frames in the middle of a move (on the way between two keys) are not keys.`,
  }));
}

export const KEY_INPUT = (move: string) => [
  `The image is a numbered contact strip of frames from a video of one person performing: ${JSON.stringify(move)}.`,
  'Frames are in time order, evenly spaced. An animator will keyframe this motion: choose the frames that must be keys.',
].join(' ');

export function timingQuestions(keyNumbers: number[]): DecisionQuestion[] {
  const qs: DecisionQuestion[] = [];
  keyNumbers.forEach((f, i) => {
    if (i === 0) return;
    qs.push({ type: 'choice', name: `key_${f}_tempo`, instructions: `How fast is the move from key frame ${keyNumbers[i - 1]} INTO key frame ${f}?`, choices: TEMPOS.map((v) => ({ value: v, description: { snappy: 'quick, energetic', normal: 'natural speed', slow: 'slow, heavy or careful' }[v] })) });
    qs.push({ type: 'choice', name: `key_${f}_hold`, instructions: `Once the pose of key frame ${f} is reached, how long is it held?`, choices: HOLDS.map((v) => ({ value: v, description: { none: 'no hold, flows straight on', short: 'brief hold (~0.5 s)', long: 'long hold (~1 s)' }[v] })) });
  });
  return qs;
}

export const TIMING_INPUT = (move: string, keyNumbers: number[]) => [
  `The image is a numbered contact strip of frames from a video of one person performing: ${JSON.stringify(move)}.`,
  `The animator keeps frames ${keyNumbers.join(', ')} as key poses. For each key, choose the timing of the move into it and its hold.`,
].join(' ');

export function parseKeyAnswers(r: Pick<DecisionsResult, 'byName'>, cands: number[]): { keep: number[]; probs: number[] } {
  const probs = cands.map((_, i) => {
    const a = r.byName[`frame_${i + 1}_key`];
    return a?.type === 'predicate' ? a.probability : 0;
  });
  const keep = cands.filter((_, i) => i === 0 || i === cands.length - 1 || probs[i] >= 0.5);
  return { keep, probs };
}

export interface KeyTiming { tempo: Tempo; hold: Hold }

export function parseTimingAnswers(r: Pick<DecisionsResult, 'byName'>, keyNumbers: number[]): KeyTiming[] {
  return keyNumbers.map((f, i) => {
    if (i === 0) return { tempo: 'normal', hold: 'none' };
    const c = <T extends string>(name: string, allowed: readonly T[], d: T): T => {
      const a = r.byName[name];
      return a?.type === 'choice' && (allowed as readonly string[]).includes(a.choice) ? (a.choice as T) : d;
    };
    return { tempo: c(`key_${f}_tempo`, TEMPOS, 'normal'), hold: c(`key_${f}_hold`, HOLDS, 'none') };
  });
}

/** Largest joint travel (m, root travel included) between two frames. */
export function frameDisplacement(a: Pick<MotionFrame, 'joints' | 'root'>, b: Pick<MotionFrame, 'joints' | 'root'>): number {
  const wa = fk(a.joints, a.root), wb = fk(b.joints, b.root);
  let m = 0;
  for (const j of Object.keys(wa) as (keyof typeof wa)[]) m = Math.max(m, Math.hypot(wa[j][0] - wb[j][0], wa[j][1] - wb[j][1], wa[j][2] - wb[j][2]));
  return m;
}

/**
 * Engine timing for decision-model keys: each key lands transitionMs(tempo, displacement) after the previous key's
 * hold ends; returns [keys, times] with hold keys inserted where a hold was chosen.
 */
export function engineTiming(frames: MotionFrame[], keyIdx: number[], timing: KeyTiming[]): { keys: KeyPick[]; times: number[] } {
  const keys: KeyPick[] = [];
  const times: number[] = [];
  let t = 0;
  keyIdx.forEach((idx, i) => {
    if (i > 0) t += transitionMs(timing[i].tempo, frameDisplacement(frames[keyIdx[i - 1]], frames[idx]));
    keys.push({ index: idx, tMs: frames[idx].tMs, kind: 'pose' });
    times.push(t);
    const h = i > 0 ? holdMs(timing[i].hold, timing[i].tempo) : 0;
    if (h > 0) {
      t += h;
      keys.push({ index: idx, tMs: frames[idx].tMs, kind: 'hold' });
      times.push(t);
    }
  });
  return { keys, times };
}
