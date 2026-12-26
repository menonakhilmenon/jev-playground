// Dance mode (docs/dance.md): which beats of a decision are danced on a beat grid, and how. Pure, browser-safe.
//
// A beat dances when
//   - it stages a key pose of an anchored dance card with a tempo (card.class 'dance' or a card `dance` block, and
//     rhythm.bpm), or
//   - the decision model gave it a tempo (BeatDecision.dance.bpm: a script beat that dances without a card).
// Consecutive dancing beats form one run: one grid, one continuous footwork, phases of whole counts.
import type { BeatDecision, DanceEnergy, Euler, JointName, OverheadCircle, SequenceDecision } from '../types.js';
import { planAnchor, type MoveCard } from '../anchor/types.js';
import { PULSE, type FootworkSpec } from '../anatomy/footwork.js';

/** A/B switch: HUMANOID_DANCE=0 compiles dance beats with acting timing (the "before"). */
export const DANCE = { enabled: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_DANCE !== '0' };

/** Accent scale per energy. */
export const ENERGY_SCALE: Record<DanceEnergy, number> = { low: 0.7, medium: 1, high: 1.3 };
/** A dance run's phases fill at most this long (keeps clips under Tier 1's 15 s cap with the entry and ending). */
export const DANCE_MAX_MS = 11_000;
/**
 * Dance holds (docs/gen-bench.md "Dance holds"): a script beat that dances without a card lasts its own time on the
 * grid (move + hold, the hold choice's when the script gives none; whole 2-count steps, at least 2). It used to last
 * at least 4 counts with a 1.5 s hold assumed, so "dance happily" held a side step for ~2 s per beat (12.3 s clips);
 * the counts after the phase's first now carry its move (compile.ts danceCarry). HUMANOID_DANCE_GRID=0 (read at call
 * time) restores the old phases.
 */
export const danceGridOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_DANCE_GRID !== '0';
/** Hold (ms) of a decision dance beat without script seconds, by its hold choice (compile.ts HOLD_MS). */
const DECISION_HOLD_MS: Record<string, number> = { none: 0, short: 450, long: 1000 };
/** Counts per key pose without a cycle (card default). */
export const KEY_COUNTS = 2;
/** Grid subdivisions the cycle lengths snap to (counts). */
const CYCLE_SNAP = [0.5, 1, 2, 4];

export interface DancePhasePlan {
  /** First beat of the phase (its poses are pose A). */
  beatIndex: number;
  /**
   * Every beat the phase covers, in order (consecutive beats staging the two keys of one card cycle, e.g. reins_left
   * then reins_right, are one phase; the counts are split evenly between them for the beat labels).
   */
  beats: number[];
  /** Whole counts the phase lasts (its first count is the phase's downbeat). */
  counts: number;
  /** Card key pose / B phase this beat stages (card runs). */
  key?: string;
  cycle?: string;
  /** Counts per A -> B -> A cycle (B lands half way). */
  cycleCounts: number;
  /** Overhead circle (lasso) and its loop length in counts. */
  circle?: OverheadCircle & { counts: number };
  /** Index of the card cycle the phase plays (merging key). */
  cycleId?: number;
  /**
   * A phase no script beat stages (a card's interlude between repeated passes, e.g. the YMCA clap): the card key
   * pose's reviewed joints, laid over the pose of the beat it is labelled with.
   */
  pose?: Partial<Record<JointName, Euler>>;
  /**
   * A rhythmic clap interlude (card `between.open`): arm joints laid over the phase's pose with the hands apart. The
   * phase claps (its own pose) on every `cycleCounts` counts and opens to this on the 'and' between.
   */
  open?: Partial<Record<JointName, Euler>>;
  /**
   * Beat the phase's keys are labelled with, when not its own (a repeated pass plays earlier beats' poses again; its
   * keys carry the latest beat so far, so every beat's keys stay one contiguous span in time, as the judges assume).
   */
  label?: number;
}

export interface DancePlan {
  bpm: number;
  countMs: number;
  footwork: FootworkSpec;
  legs: 'pattern' | 'poses';
  /** Accent scale (energy). */
  scale: number;
  source: 'card' | 'decision';
  cardId?: string;
  /** Runs of consecutive dancing beats (sorted beat order). */
  runs: DancePhasePlan[][];
  /** The card asks every run to close back to the rest pose (card.dance.ending 'rest'). */
  endRest?: boolean;
  /**
   * Per run: the beat right after it that only settles back to the rest pose ("settles out of the dance"), absorbed
   * into the run's ending (arms to rest, feet back under the hips, two counts) instead of an acting move + hold.
   */
  closers: (number | undefined)[];
}

/** Rest-ish pose names per part (a beat that only goes back to these settles). */
const SETTLE_POSES: Record<string, readonly string[]> = { head: ['neutral'], spine: ['upright', 'neutral'], left_arm: ['rest'], right_arm: ['rest'], legs: ['stand'] };
/** A beat that only returns to rest: returnToRest, every pose rest-ish, no travel, no cycle, no custom poses. */
export function isSettleBeat(b: BeatDecision): boolean {
  if (!b.returnToRest || b.alternate || b.customPoses?.length || (b.root && b.root !== 'stay') || b.dance?.bpm) return false;
  return Object.entries(b.poses).every(([part, name]) => SETTLE_POSES[part]?.includes(name as string) ?? false);
}
function closersOf(runs: DancePhasePlan[][], beats: readonly BeatDecision[]): (number | undefined)[] {
  const dancing = new Set(runs.flat().flatMap((p) => p.beats));
  return runs.map((run) => {
    const last = Math.max(...run.flatMap((p) => p.beats));
    const i = beats.findIndex((b) => b.beatIndex === last);
    const next = beats[i + 1];
    return next && !dancing.has(next.beatIndex) && isSettleBeat(next) ? next.beatIndex : undefined;
  });
}

const snapCycle = (counts: number) => CYCLE_SNAP.reduce((a, c) => (Math.abs(Math.log(c / counts)) < Math.abs(Math.log(a / counts)) ? c : a), 2);
const roundTo = (x: number, step: number) => Math.max(step, Math.round(x / step) * step);

/** The card's dance tempo, or undefined when the card does not dance on a grid. */
export function cardBpm(card: MoveCard): number | undefined {
  const bpm = card.rhythm?.bpm;
  if (!bpm || !(bpm >= 50 && bpm <= 200)) return undefined;
  return card.class === 'dance' || card.dance ? bpm : undefined;
}

/** Dance plan of a decision (undefined = no beat dances). `beats` sorted by beatIndex. */
export function planDance(decision: SequenceDecision, beats: readonly BeatDecision[]): DancePlan | undefined {
  if (!DANCE.enabled || decision.timeline) return undefined;
  const anchor = planAnchor(decision.plan);
  const card = anchor?.card;
  const bpmCard = card ? cardBpm(card) : undefined;
  const energyOf = (bs: readonly BeatDecision[]) => {
    const e = bs.find((b) => b.dance?.energy)?.dance?.energy;
    return ENERGY_SCALE[e ?? 'medium'] ?? 1;
  };
  if (bpmCard && card && anchor) {
    const countMs = 60000 / bpmCard;
    const dance = card.dance ?? {};
    const phases: (DancePhasePlan | null)[] = beats.map((b) => {
      const ba = anchor.beats[b.beatIndex];
      if (!ba?.key || !card.keyPoses.some((k) => k.id === ba.key)) return null;
      const cc = ba.cycle ? card.cycles.find((c) => (c.a === ba.key && c.b === ba.cycle) || (c.a === ba.cycle && c.b === ba.key)) : undefined;
      const cycleCounts = dance.cycleCounts ?? (cc ? snapCycle(cc.periodMs / countMs) : (b.alternate ? snapCycle(b.alternate.periodMs / countMs) : 2));
      const explicit = dance.phaseCounts?.[ba.key] ?? (ba.cycle ? dance.phaseCounts?.[ba.cycle] : undefined);
      const counts = explicit ?? (cc ? roundTo((cc.count * cc.periodMs) / countMs, Math.max(1, cycleCounts)) : (dance.keyCounts ?? KEY_COUNTS));
      const circleSpec = b.alternate?.circle ?? cc?.circle;
      const circle = circleSpec ? { ...circleSpec, counts: dance.circleCounts ?? cycleCounts } : undefined;
      const cycleId = cc ? card.cycles.indexOf(cc) : card.cycles.findIndex((c) => c.a === ba.key || c.b === ba.key);
      return { beatIndex: b.beatIndex, beats: [b.beatIndex], counts: Math.max(1, counts), key: ba.key, ...(ba.cycle ? { cycle: ba.cycle } : {}), cycleCounts, ...(circle ? { circle } : {}), ...(cycleId >= 0 ? { cycleId } : {}) };
    });
    const runs = capRuns(splitRuns(phases).map(mergeCycles).map((r) => repeatPasses(r, card, countMs)), countMs);
    if (!runs.length) return undefined;
    return {
      bpm: bpmCard, countMs, footwork: dance.footwork ? { ...dance.footwork } : { ...PULSE }, legs: dance.legs ?? 'poses',
      scale: energyOf(beats), source: 'card', cardId: card.id, runs, closers: closersOf(runs, beats), ...(dance.ending === 'rest' ? { endRest: true } : {}),
    };
  }
  // the decision model's tempo on a script beat that dances without a card
  const bpm = beats.find((b) => (b.dance?.bpm ?? 0) > 0)?.dance?.bpm;
  if (!bpm || anchor) return undefined;
  const countMs = 60000 / bpm;
  const phases = beats.map((b): DancePhasePlan | null => {
    if (!((b.dance?.bpm ?? 0) > 0)) return null;
    if (!danceGridOn()) {
      const ms = (b.timing?.moveMs ?? 600) + (b.timing?.holdMs ?? 1500);
      return { beatIndex: b.beatIndex, beats: [b.beatIndex], counts: Math.min(16, Math.max(4, roundTo(ms / countMs, 2))), cycleCounts: 2 };
    }
    // the beat's own time on the grid (its hold as the script / hold choice has it), whole 2-count steps
    const ms = (b.timing?.moveMs ?? 600) + (b.timing?.holdMs ?? DECISION_HOLD_MS[b.hold] ?? DECISION_HOLD_MS.short);
    return { beatIndex: b.beatIndex, beats: [b.beatIndex], counts: Math.min(16, Math.max(2, roundTo(ms / countMs, 2))), cycleCounts: 2 };
  });
  const runs = capRuns(splitRuns(phases), countMs);
  return runs.length ? { bpm, countMs, footwork: { ...PULSE }, legs: 'poses', scale: energyOf(beats), source: 'decision', runs, closers: closersOf(runs, beats) } : undefined;
}

/**
 * Consecutive beats that stage the same card cycle (reins_left with its cycle, then reins_right) are one phase: the
 * cycle's counts (the longest of theirs), its circle (any of theirs), the first beat's poses as A.
 */
function mergeCycles(run: DancePhasePlan[]): DancePhasePlan[] {
  const out: DancePhasePlan[] = [];
  for (const p of run) {
    const last = out[out.length - 1];
    if (last && p.cycleId !== undefined && last.cycleId === p.cycleId) {
      last.beats.push(p.beatIndex);
      last.counts = Math.max(last.counts, p.counts);
      last.circle ??= p.circle;
      last.cycle ??= p.key !== last.key ? p.key : p.cycle;
      continue;
    }
    out.push({ ...p, beats: [...p.beats] });
  }
  return out;
}

/**
 * A run that spells the card's sequence (Y, M, C, A) in order, from its first key, plays `dance.repeats` whole passes
 * (as many as fit DANCE_MAX_MS) with the card's `between` key pose (the clap) between passes. The script's own phases
 * are used in order (a script that wrote "Y M C A clap Y" keeps its beats); missing letters repeat the first pass's
 * phases, a missing interlude carries the between key's reviewed joints, labelled with the pass's last beat. Runs that
 * do not follow the sequence (or a cycle phase) are left as they are, except that their interludes clap on the count.
 */
export function repeatPasses(run: DancePhasePlan[], card: MoveCard, countMs: number): DancePhasePlan[] {
  const n = card.dance?.repeats ?? 1;
  const seq = card.sequence;
  const L = seq.length;
  const bw = card.dance?.between;
  const isBetween = (p: DancePhasePlan) => !!bw && p.key === bw.key;
  const letters = run.filter((p) => !isBetween(p));
  const clap = (p: DancePhasePlan): DancePhasePlan => (bw?.open ? { ...p, counts: bw.counts, cycleCounts: bw.every ?? 1, open: bw.open } : p);
  // a run that is not repeated still claps on the count in its interludes
  const asIs = () => run.map((p) => (isBetween(p) && !p.cycle ? clap(p) : p));
  if (n <= 1 || !L || !letters.length || letters.some((p, i) => p.key !== seq[i % L] || p.cycle)) return asIs();
  // consecutive interlude beats the script wrote ("clap", "clap") are one rhythmic clap interlude
  const scripted: DancePhasePlan[] = [];
  run.forEach((p, i) => {
    if (!isBetween(p)) return;
    const last = scripted[scripted.length - 1];
    if (bw?.open && last && i > 0 && isBetween(run[i - 1])) last.beats = [...last.beats, ...p.beats];
    else scripted.push({ ...p, beats: [...p.beats] });
  });
  const bk = bw ? card.keyPoses.find((k) => k.id === bw.key) : undefined;
  const pose = bk?.joints ? (Object.assign({}, ...Object.values(bk.joints)) as Partial<Record<JointName, Euler>>) : undefined;
  // a rhythmic clap (between.open) lasts the card's counts whether the script wrote the clap beat or not
  const betweenCounts = bw?.open && (scripted.length || pose) ? bw.counts : scripted[0]?.counts ?? (pose ? bw!.counts : 0);
  if (letters.length < L) return asIs(); // an incomplete first pass has nothing to repeat from
  const pass = letters.slice(0, L).reduce((a, p) => a + p.counts, 0);
  const fit = Math.floor((Math.floor(DANCE_MAX_MS / countMs) + betweenCounts) / (pass + betweenCounts));
  const reps = Math.max(Math.ceil(letters.length / L), Math.min(n, Math.max(1, fit)));
  const copy = (p: DancePhasePlan): DancePhasePlan => ({ ...p, beats: [...p.beats] });
  const out: DancePhasePlan[] = [];
  let b = 0;
  for (let r = 0; r < reps; r++) {
    if (r > 0) {
      const own = scripted[b++];
      const last = out[out.length - 1].beatIndex;
      if (own) out.push(clap(copy(own)));
      else if (pose) out.push(clap({ beatIndex: last, beats: [last], counts: betweenCounts, key: bk!.id, cycleCounts: 2, pose }));
    }
    for (let j = 0; j < L; j++) out.push(copy(letters[r * L + j] ?? letters[j]));
  }
  // interludes the script wrote beyond the passes stay at the end
  for (; b < scripted.length; b++) out.push(clap(copy(scripted[b])));
  let latest = -1;
  for (const p of out) {
    if (p.beatIndex < latest) p.label = latest;
    latest = Math.max(latest, p.beatIndex);
  }
  return out;
}

function splitRuns(phases: (DancePhasePlan | null)[]): DancePhasePlan[][] {
  const runs: DancePhasePlan[][] = [];
  let cur: DancePhasePlan[] = [];
  for (const p of phases) {
    if (p) cur.push(p);
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  return runs;
}

/** Shrink phases (whole cycles, at least one cycle / 2 counts) so all runs fit DANCE_MAX_MS. */
function capRuns(runs: DancePhasePlan[][], countMs: number): DancePhasePlan[][] {
  const maxCounts = Math.floor(DANCE_MAX_MS / countMs);
  const total = () => runs.flat().reduce((a, p) => a + p.counts, 0);
  for (let guard = 0; total() > maxCounts && guard < 64; guard++) {
    // take one cycle off the longest phase that can lose one
    const cands = runs.flat().filter((p) => p.counts - Math.max(1, p.cycleCounts) >= Math.max(2, p.cycleCounts));
    if (!cands.length) break;
    const p = cands.reduce((a, c) => (c.counts > a.counts ? c : a));
    p.counts -= Math.max(1, p.cycleCounts);
  }
  return runs;
}
