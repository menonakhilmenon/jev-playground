// Multi-pass subtree loop (docs/pipeline.md): the decision model picks (flat request), a critic reviews the clip one
// body subtree at a time (legs/root, torso/head, left arm, right arm), and the decision model re-decides ONLY the flagged
// subtrees, conditioned on the critique and on the parts that stay fixed. Every pass is gated: the candidate is kept only
// when the held-out board judge does not get worse and Tier 1 hard fails do not increase.
//
//   compile -> measure (per beat, per subtree) -> critic (LLM text | vision | both) -> flagged subtrees
//           -> re-decide (one request, or top-down one request per subtree) [+ structural: custom angle poses]
//           -> gate (video board judge, tolerance) -> next pass
//
// Unlike the decision tree (docs/tree.md), nothing is re-picked by co-occurrence: a subtree is re-decided only when a
// critic names a concrete problem with it.
import type { DecisionAnswer, DecisionQuestion, DecisionsResult, MessageItem } from '../../decide/client.js';
import { callDecisions } from '../../decide/client.js';
import { callVision } from '../../judge/tier3.js';
import { estimateCost } from '../../judge/pricing.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../types.js';
import type { JointPose } from '../skeleton.js';
import { sampleClip } from '../sample.js';
import { sampleTrace } from '../sample.js';
import { checkFastOn, HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/index.js';
import { coordStats } from '../quality/coord.js';
import { compileWithEdits } from '../critic/edits.js';
import { planAnchor } from '../anchor/types.js';
import { makeCustomPose, measureParams, partPhrase, partTargetFromAnswers, solvePart, textParamQuestions } from '../custom-pose.js';
import { registerCustomPose } from '../poses.js';
import { engineBinding } from '../engine-bound.js';
import { buildOptionSets, PART_LABEL, type PoseOption } from './options.js';
import { buildSequenceState, HUMANOID_PREAMBLE } from './questions.js';
import { isHoldDirection } from './script.js';
import { keyMoments } from './selfcorrect.js';
import { choose } from './tree.js';

export const SUBTREES = ['legs', 'torso', 'left_arm', 'right_arm'] as const;
export type Subtree = (typeof SUBTREES)[number];
/** Body parts per subtree, top-down along the kinematic chain (legs carry the trunk, the trunk carries head and arms). */
export const SUBTREE_PARTS: Record<Subtree, BodyPart[]> = { legs: ['legs'], torso: ['spine', 'head'], left_arm: ['left_arm'], right_arm: ['right_arm'] };
export const SUBTREE_LABEL: Record<Subtree, string> = { legs: 'legs and travel (root)', torso: 'torso and head', left_arm: "left arm (the character's own left)", right_arm: "right arm (the character's own right)" };

export type SubtreeCriticKind = 'llm' | 'vision' | 'both';
export interface SubtreeLoopOptions {
  /** Critique -> re-decide passes (1-3). Default 1. */
  passes?: number;
  /** Who critiques: an LLM on measured features (text), the vision model on the rendered evidence board, or both. Default 'llm'. */
  critic?: SubtreeCriticKind;
  /** 'critique' = every flagged subtree in one request; 'topdown' = one request per flagged subtree, legs first. Default 'critique'. */
  order?: 'critique' | 'topdown';
  /** Also offer a custom pose solved from the critique's direction (angle bins), as a second candidate. Default false. */
  structural?: boolean;
  /** Gate tolerance: the after clip may score at most this much below the before clip on the held-out board judge. Default 0. */
  tolerance?: number;
  /** Minimum severity of a critique that triggers a re-decision (0..1). Default 0.5 (major). */
  minSeverity?: number;
  /** Drop the current pick from the re-decision options (the critic says it is wrong). Default false. */
  force?: boolean;
  /** false = no held-out judge (Tier 1 hard fails only): an ablation of the gate. Default true. */
  gate?: boolean;
  /** Text critic model (default gpt-6.3-astra), vision critic model (default gpt-5.5). */
  llmModel?: string;
  visionModel?: string;
}

export interface SubtreeCritique { subtree: Subtree; ok: boolean; beats: number[]; issue: string; direction: string; severity: number; source: 'llm' | 'vision' | 'both' }

export interface SubtreeChange { beat: number; part: BodyPart; from: string; to: string; kind: 'repick' | 'custom' }
export interface SubtreePass {
  pass: number;
  critiques: SubtreeCritique[];
  flagged: Subtree[];
  candidates: { label: string; changes: SubtreeChange[]; gate?: GateResult }[];
  accepted?: string;
  latencyMs: { critic: number; decide: number; gate: number };
}
export interface SubtreeLoopReport { passes: SubtreePass[]; accepted: number; changes: SubtreeChange[]; latencyMs: number; costUsd: number; skipped?: string }

export interface GateResult { ok: boolean; before: number; after: number; hardBefore: number; hardAfter: number }

export interface SubtreeLoopDeps {
  poses: PoseOption[];
  /** Decisions transport (tests). */
  callFn?: typeof callDecisions;
  /** LLM / vision transport (tests): returns the parsed JSON. */
  critic?: (x: { kind: 'llm' | 'vision'; system: string; text: string; images: Buffer[]; model: string }) => Promise<{ json: unknown; costUsd: number; latencyMs: number }>;
  /** Evidence board of a clip (vision critic). Absent: the vision critic is skipped. */
  board?: (clip: HumanoidClip) => Promise<Buffer>;
  /** Held-out board score of a clip (higher = better). Default: the stick-board Decisions judge (critic/heldout.ts). */
  score?: (prompt: string, clip: HumanoidClip) => Promise<{ s: number; costUsd: number }>;
  compile?: (d: SequenceDecision) => HumanoidClip;
  log?: (m: string) => void;
}

// ---------------- pure helpers ----------------
const SEV: Record<string, number> = { minor: 0.3, major: 0.65, critical: 0.95 };
const quote = (s: string) => `"${String(s).replace(/"/g, "'")}"`;

/** The subtree a body part belongs to. */
export const subtreeOf = (p: BodyPart): Subtree => (p === 'legs' ? 'legs' : p === 'spine' || p === 'head' ? 'torso' : p);

/** Can the loop work on this decision? (beat scripts only: not layered timelines, not anchored named moves.) */
export function loopApplies(d: SequenceDecision): string | undefined {
  if (d.timeline) return 'layered timeline';
  if (planAnchor(d.plan)) return 'anchored move (the card stages the poses)';
  if (!d.plan.script) return 'no script';
  return undefined;
}

/** Beats whose poses are re-decidable for a part (directed, not a whole-body real-motion segment). */
export function decidable(d: SequenceDecision, b: BeatDecision, part: BodyPart): boolean {
  const bs = d.plan.script?.beats[b.beatIndex];
  if (!bs || isHoldDirection(bs.body[part])) return false;
  if (b.segment?.parts === 'whole_body') return false;
  return true;
}

/** Parse the critic's JSON into one critique per subtree (missing = ok). Pure. */
export function parseCritique(j: unknown, source: 'llm' | 'vision', nBeats: number): SubtreeCritique[] {
  const rows = (j as { subtrees?: unknown[] } | undefined)?.subtrees;
  const by = new Map<Subtree, SubtreeCritique>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const o = r as Record<string, unknown>;
    const st = o.subtree as Subtree;
    if (!(SUBTREES as readonly string[]).includes(st) || by.has(st)) continue;
    const beats = (Array.isArray(o.beats) ? o.beats : []).map((x) => Math.round(Number(x)) - 1).filter((x) => Number.isInteger(x) && x >= 0 && x < nBeats);
    const fix = o.verdict === 'fix';
    by.set(st, { subtree: st, ok: !fix, beats: [...new Set(beats)].sort((a, b) => a - b), issue: String(o.issue ?? ''), direction: String(o.direction ?? ''), severity: fix ? SEV[String(o.severity)] ?? 0.5 : 0, source });
  }
  return SUBTREES.map((s) => by.get(s) ?? { subtree: s, ok: true, beats: [], issue: '', direction: '', severity: 0, source });
}

/** Merge two critics' verdicts: a subtree is flagged when either flags it; texts and beats are combined. Pure. */
export function mergeCritiques(a: SubtreeCritique[], b: SubtreeCritique[]): SubtreeCritique[] {
  return SUBTREES.map((s) => {
    const x = a.find((c) => c.subtree === s), y = b.find((c) => c.subtree === s);
    if (!x) return y!;
    if (!y) return x;
    if (x.ok && y.ok) return { ...x, source: 'both' as const };
    const bad = [x, y].filter((c) => !c.ok);
    return {
      subtree: s, ok: false, source: bad.length === 2 ? 'both' as const : bad[0].source,
      beats: [...new Set(bad.flatMap((c) => c.beats))].sort((p, q) => p - q),
      issue: bad.map((c) => c.issue).filter(Boolean).join(' / '),
      direction: bad.map((c) => c.direction).filter(Boolean).join(' / '),
      severity: Math.max(...bad.map((c) => c.severity)),
    };
  });
}

/** Subtrees to re-decide: flagged at or above `minSeverity`, in top-down order. Pure. */
export const flaggedSubtrees = (cs: SubtreeCritique[], minSeverity = 0.5): Subtree[] => SUBTREES.filter((s) => cs.some((c) => c.subtree === s && !c.ok && c.severity >= minSeverity));

// ---------------- evidence: what the clip measures ----------------
const fmt = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');

/** Per-beat, per-subtree text: the script note, the picked pose, and what the clip measures at the beat's key moment. */
export function measuredEvidence(d: SequenceDecision, clip: HumanoidClip, poses: PoseOption[]): string {
  const desc = new Map(poses.map((p) => [`${p.part}|${p.name}`, p.description]));
  const km = keyMoments(clip, d.beats);
  const lines: string[] = [];
  for (const b of [...d.beats].sort((x, y) => x.beatIndex - y.beatIndex)) {
    const bs = d.plan.script?.beats[b.beatIndex];
    const t = km.get(b.beatIndex)?.[0] ?? 0;
    const s = sampleClip(clip, t);
    const p = measureParams(s.joints as JointPose);
    lines.push(`Beat ${b.beatIndex + 1} "${bs?.action ?? ''}" (${bs ? `${fmt(bs.startS, 1)}-${fmt(bs.endS + bs.holdS, 1)} s` : ''}; travel=${b.root}${b.steps ? ` ${b.steps} steps` : ''}; tempo=${b.tempo}; lead=${b.lead ?? 'n/a'}${b.segment ? `; plays a real-motion take (${b.segment.parts})` : ''}), measured at ${(t / 1000).toFixed(2)} s:`);
    for (const st of SUBTREES) {
      const parts = SUBTREE_PARTS[st].map((part) => {
        const note = bs ? (isHoldDirection(bs.body[part]) ? 'hold' : quote(bs.body[part])) : 'n/a';
        const pick = b.poses[part];
        const dsc = desc.get(`${part}|${pick}`);
        const inten = b.intensity?.[part];
        return `${PART_LABEL[part]}: note ${note}; pose ${pick}${dsc ? ` (${dsc})` : ''}${inten !== undefined && inten < 1 ? ` played at ${Math.round(inten * 100)}% intensity` : ''}; measured ${partPhrase(part, p)}`;
      });
      lines.push(`  [${st}] ${parts.join(' | ')}`);
    }
  }
  return lines.join('\n');
}

/** Clip-level motion numbers the text critic can compare with real people (mocap means from docs/tree.md). */
export function motionEvidence(clip: HumanoidClip, d: SequenceDecision): string {
  const c = coordStats(clip);
  const hard = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((x) => !x.pass).map((x) => x.name);
  return [
    `Duration ${(clip.durationMs / 1000).toFixed(2)} s.`,
    `Coordination vs real people (mocap means): trunk counter-rotation against the pelvis ${fmt(c.counterRot)} (mocap -0.89, walks -0.95); arm swing vs leg stride opposition ${fmt(c.armLegOpp)} (walks 1.1); parent-child joint correlation ${fmt(c.pcCorr)} (0.26); knee vs pelvis ${fmt(c.kneePelvis)} (0.39).`,
    hard.length ? `Physics / anatomy checks failing: ${hard.join(', ')}.` : 'Physics / anatomy checks: all pass.',
  ].join('\n');
}

// ---------------- critic ----------------
export const SUBTREE_CRITIC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    looks_like: { type: 'string', description: 'One sentence: what the animation looks like now and its biggest problem.' },
    subtrees: {
      type: 'array',
      description: 'Exactly one entry per subtree: legs, torso, left_arm, right_arm.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          subtree: { type: 'string', enum: [...SUBTREES] },
          verdict: { type: 'string', enum: ['ok', 'fix'], description: '"fix" only for a concrete problem a viewer would notice.' },
          beats: { type: 'array', items: { type: 'integer' }, description: 'Beat numbers (1-based) with the problem; empty when ok.' },
          issue: { type: 'string', description: 'What is wrong with this subtree, concretely (which beat, what it does vs what it should do).' },
          direction: { type: 'string', description: 'What the subtree should do instead, concretely (where, how big). Empty when ok.' },
          severity: { type: 'string', enum: ['minor', 'major', 'critical'] },
        },
        required: ['subtree', 'verdict', 'beats', 'issue', 'direction', 'severity'],
      },
    },
  },
  required: ['looks_like', 'subtrees'],
};

export const SUBTREE_CRITIC_SYSTEM = [
  'You are a senior animation director reviewing a generated 3D animation of a plain mannequin, one body subtree at a time:',
  'legs (stance, knees, stepping, travel), torso (spine lean / twist / bow, head and gaze), left arm, right arm.',
  'For each subtree say "ok" or "fix". Flag "fix" only for a concrete problem a viewer would notice: the subtree does not perform the',
  "director's note, it reads wrong for the prompt, it moves in a way a real body would not (e.g. arms that do not swing in a walk, a bow",
  'with an upright trunk, an arm through the body), or it fights the rest of the body. Do not flag a subtree for small differences, and',
  'do not flag a subtree whose note is "hold" unless it looks broken. Only the pose each subtree takes at each beat can be changed: do not flag foot sliding, timing or',
  'walk-cycle mechanics, which the engine owns. Left and right are the character\'s own.',
].join(' ');

function criticText(d: SequenceDecision, clip: HumanoidClip, poses: PoseOption[], vision: boolean, rejected: string[]): string {
  return [
    `Prompt: ${quote(d.prompt)}.`,
    `Director's script, per beat and subtree, with the picked library pose and what the clip measures at the key moment:`,
    measuredEvidence(d, clip, poses),
    motionEvidence(clip, d),
    vision ? 'Image 1 is the evidence board of the clip (front and side frames in time order, motion trails, speed curves).' : '',
    rejected.length ? `Already tried and rejected (do not ask for these again): ${rejected.join('; ')}.` : '',
    'Review each subtree.',
  ].filter(Boolean).join('\n');
}

async function defaultCritic(x: { kind: 'llm' | 'vision'; system: string; text: string; images: Buffer[]; model: string }) {
  const v = await callVision({ system: x.system, text: x.text, images: x.images, schemaName: 'subtree_critique', schema: SUBTREE_CRITIC_SCHEMA }, { model: x.model, reasoningEffort: 'low', maxOutputTokens: 4000, timeoutMs: 120_000 });
  return { json: v.json, costUsd: estimateCost(v.model, v.inputTokens ?? 0, v.outputTokens ?? 0), latencyMs: v.latencyMs };
}

// ---------------- the loop ----------------
export class SubtreeLoop {
  private cost = 0;
  constructor(readonly deps: SubtreeLoopDeps) {}

  private compile(d: SequenceDecision): HumanoidClip {
    return (this.deps.compile ?? compileWithEdits)(d);
  }

  private async score(prompt: string, clip: HumanoidClip): Promise<number> {
    if (this.deps.score) { const r = await this.deps.score(prompt, clip); this.cost += r.costUsd; return r.s; }
    const { videoAbsScore } = await import('../critic/heldout.js');
    const r = await videoAbsScore(prompt, clip);
    this.cost += r.costUsd;
    return r.s;
  }

  private hardFails(clip: HumanoidClip, d: SequenceDecision): number {
    return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d, checkFastOn() ? { only: HUMANOID_HARD_CHECKS } : {}).filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).length;
  }

  async critique(d: SequenceDecision, clip: HumanoidClip, kind: SubtreeCriticKind, opts: SubtreeLoopOptions, rejected: string[]): Promise<SubtreeCritique[]> {
    const call = this.deps.critic ?? defaultCritic;
    const n = d.beats.length;
    const run = async (k: 'llm' | 'vision') => {
      const images = k === 'vision' && this.deps.board ? [await this.deps.board(clip)] : [];
      if (k === 'vision' && !images.length) return undefined;
      const model = k === 'vision' ? opts.visionModel ?? process.env.CRITIC_VISION_MODEL ?? 'gpt-5.5' : opts.llmModel ?? 'gpt-6.3-astra';
      const r = await call({ kind: k, system: SUBTREE_CRITIC_SYSTEM, text: criticText(d, clip, this.deps.poses, k === 'vision', rejected), images, model });
      this.cost += r.costUsd;
      return parseCritique(r.json, k, n);
    };
    if (kind === 'both') {
      const [a, b] = await Promise.all([run('llm'), run('vision').catch((e) => { this.deps.log?.(`subtree vision critic failed: ${(e as Error).message}`); return undefined; })]);
      return a && b ? mergeCritiques(a, b) : (a ?? b ?? []);
    }
    return (await run(kind)) ?? (kind === 'vision' ? (await run('llm')) ?? [] : []);
  }

  /** Re-decide the flagged subtrees (one Decisions request). Returns the library re-picks and, when asked, custom poses. */
  async redecide(d: SequenceDecision, clip: HumanoidClip, flagged: Subtree[], cs: SubtreeCritique[], structural: boolean, pass: number, force = false): Promise<{ repick: SubtreeChange[]; custom: { change: SubtreeChange; cp: ReturnType<typeof makeCustomPose> }[] }> {
    const sets = buildOptionSets(this.deps.poses);
    const desc = new Map(this.deps.poses.map((p) => [`${p.part}|${p.name}`, p.description]));
    const qs: DecisionQuestion[] = [];
    const asks: { name: string; beat: BeatDecision; part: BodyPart; prefix: string; direction: string }[] = [];
    const picks = (b: BeatDecision) => (['legs', 'spine', 'head', 'left_arm', 'right_arm'] as BodyPart[]).map((p) => `${p}=${b.poses[p]}`).join(', ') + `, travel=${b.root}`;
    for (const st of flagged) {
      const c = cs.find((x) => x.subtree === st)!;
      const beats = d.beats.filter((b) => !c.beats.length || c.beats.includes(b.beatIndex));
      for (const b of beats) for (const part of SUBTREE_PARTS[st]) {
        if (!decidable(d, b, part)) continue;
        const bs = d.plan.script!.beats[b.beatIndex];
        const name = `s${pass}__b${b.beatIndex}__${part}`;
        const fixed = picks(b);
        const cur = b.poses[part];
        qs.push({
          type: 'choice', name,
          instructions: `Beat ${b.beatIndex + 1} "${bs.action}". Director's note for the ${PART_LABEL[part]}: ${quote(bs.body[part])}. ` +
            `A reviewer flagged the ${SUBTREE_LABEL[st]}: ${c.issue}${c.direction ? ` Fix: ${c.direction}` : ''} ` +
            `The beat's current picks are ${fixed}; the other subtrees stay as they are. Currently the ${PART_LABEL[part]} is '${cur}'${desc.get(`${part}|${cur}`) ? ` (${desc.get(`${part}|${cur}`)})` : ''}. ` +
            `Which ${PART_LABEL[part]} pose fixes the problem while still staging the note? (Keep '${cur}' only if the problem is not in the pose choice.)`,
          choices: force && sets[part].some((o) => o.value === cur) ? sets[part].filter((o) => o.value !== cur) : sets[part],
        });
        const prefix = `x${pass}_${b.beatIndex}_${part}__`;
        asks.push({ name, beat: b, part, prefix, direction: `${bs.body[part]}${c.direction ? `; reviewer: ${c.direction}` : ''}` });
        // an engine-bound pick (engine-bound.ts) is only re-picked from the library, never replaced by a custom pose
        if (structural && !engineBinding(b, part)) qs.push(...textParamQuestions([{ part, direction: `${bs.body[part]}${c.direction ? `. Reviewer's fix: ${c.direction}` : ''}` }], { action: bs.action, prefix }));
      }
    }
    if (!qs.length) return { repick: [], custom: [] };
    const note = `Subtree review pass ${pass}: a reviewer looked at the rendered clip and flagged some body subtrees. Re-decide only the asked parts; everything else is fixed.`;
    const input: MessageItem[] = [{ role: 'developer', content: HUMANOID_PREAMBLE }, { role: 'user', content: buildSequenceState(d.plan) }, { role: 'user', content: note }];
    const r: DecisionsResult = await (this.deps.callFn ?? callDecisions)({ input, questions: qs });
    this.cost += r.costUsd;
    const repick: SubtreeChange[] = [];
    const custom: { change: SubtreeChange; cp: ReturnType<typeof makeCustomPose> }[] = [];
    const km = keyMoments(clip, d.beats);
    for (const a of asks) {
      const ans = r.byName[a.name] as DecisionAnswer | undefined;
      const cur = a.beat.poses[a.part];
      if (ans?.type === 'choice' && sets[a.part].some((o) => o.value === ans.choice)) {
        const dist = ans.probabilities?.length ? ans.probabilities : [{ value: ans.choice, probability: 1 }];
        const v = choose(dist, cur, 0); // no hysteresis: the critic flagged it, the gate guards the change
        if (v !== cur) repick.push({ beat: a.beat.beatIndex, part: a.part, from: cur, to: v, kind: 'repick' });
        // the pose itself is kept but the script shrank it (intensity < 1): the candidate plays it full size
        else if ((a.beat.intensity?.[a.part] ?? 1) < 1) repick.push({ beat: a.beat.beatIndex, part: a.part, from: cur, to: cur, kind: 'repick' });
      }
      if (structural) {
        const dist: Record<string, { value: string; probability: number }[]> = {};
        for (const [n, x] of Object.entries(r.byName)) if (n.startsWith(a.prefix) && x.type === 'choice') dist[n] = x.probabilities?.length ? x.probabilities : [{ value: x.choice, probability: 1 }];
        if (Object.keys(dist).length) {
          const tgt = partTargetFromAnswers(a.part, dist, a.prefix);
          const t = km.get(a.beat.beatIndex)?.[0] ?? 0;
          const base = sampleClip(clip, t).joints as JointPose;
          const cp = makeCustomPose(a.part, solvePart(a.part, tgt.params, base), a.direction, 'custom');
          custom.push({ change: { beat: a.beat.beatIndex, part: a.part, from: cur, to: cp.name, kind: 'custom' }, cp });
        }
      }
    }
    return { repick, custom };
  }

  async run(d0: SequenceDecision, opts: SubtreeLoopOptions = {}): Promise<{ decision: SequenceDecision; clip: HumanoidClip; report: SubtreeLoopReport }> {
    const T0 = performance.now();
    this.cost = 0;
    const skip = loopApplies(d0);
    let best = d0;
    let bestClip = this.compile(d0);
    const report: SubtreeLoopReport = { passes: [], accepted: 0, changes: [], latencyMs: 0, costUsd: 0 };
    if (skip) return { decision: d0, clip: bestClip, report: { ...report, skipped: skip } };
    const passes = Math.max(1, Math.min(3, Math.round(opts.passes ?? 1)));
    const tol = opts.tolerance ?? 0;
    const rejected: string[] = [];
    let bestScore: number | undefined;
    let bestHard = this.hardFails(bestClip, best);
    for (let pass = 1; pass <= passes; pass++) {
      const t0 = performance.now();
      const cs = await this.critique(best, bestClip, opts.critic ?? 'llm', opts, rejected);
      const t1 = performance.now();
      const flagged = flaggedSubtrees(cs, opts.minSeverity ?? 0.5);
      const P: SubtreePass = { pass, critiques: cs, flagged, candidates: [], latencyMs: { critic: t1 - t0, decide: 0, gate: 0 } };
      report.passes.push(P);
      if (!flagged.length) break;
      // re-decide: all flagged subtrees in one request, or top-down (legs first) with each request seeing the new picks
      const groups = opts.order === 'topdown' ? flagged.map((s) => [s]) : [flagged];
      let work = clone(best);
      const repicks: SubtreeChange[] = [];
      const customs: { change: SubtreeChange; cp: ReturnType<typeof makeCustomPose> }[] = [];
      for (const g of groups) {
        const r = await this.redecide(work, bestClip, g, cs, !!opts.structural, pass, !!opts.force);
        repicks.push(...r.repick);
        customs.push(...r.custom);
        if (opts.order === 'topdown' && r.repick.length) work = applyChanges(work, r.repick);
      }
      const t2 = performance.now();
      P.latencyMs.decide = t2 - t1;
      const cands: { label: string; changes: SubtreeChange[]; d: SequenceDecision }[] = [];
      if (repicks.length) cands.push({ label: 'repick', changes: repicks, d: applyChanges(clone(best), repicks) });
      if (customs.length) cands.push({ label: 'custom', changes: customs.map((c) => c.change), d: applyCustom(clone(best), customs) });
      // a multi-subtree candidate that fails the gate is also tried one subtree at a time
      if (repicks.length && flagged.length > 1) for (const s of flagged) {
        const ch = repicks.filter((c) => subtreeOf(c.part) === s);
        if (ch.length && ch.length < repicks.length) cands.push({ label: `repick:${s}`, changes: ch, d: applyChanges(clone(best), ch) });
      }
      if (!cands.length) break;
      bestScore ??= await this.score(best.prompt, bestClip);
      const scored = await Promise.all(cands.map(async (c) => {
        const clip = this.compile(c.d);
        const hard = this.hardFails(clip, c.d);
        const s = await this.score(best.prompt, clip);
        const gate: GateResult = { ok: hard <= bestHard && (opts.gate === false || s >= bestScore! - tol) && clip.id !== bestClip.id, before: bestScore!, after: s, hardBefore: bestHard, hardAfter: hard };
        P.candidates.push({ label: c.label, changes: c.changes, gate });
        return { c, clip, gate, hard };
      }));
      P.latencyMs.gate = performance.now() - t2;
      // no gate: the first candidate (all flagged subtrees) as proposed; with the gate: the best passing one
      const ok = opts.gate === false ? scored.find((x) => x.gate.ok) : scored.filter((x) => x.gate.ok).sort((a, b) => b.gate.after - a.gate.after)[0];
      if (!ok) {
        for (const x of scored) rejected.push(...x.c.changes.map((c) => `beat ${c.beat + 1} ${c.part} -> ${c.kind === 'custom' ? 'custom pose' : c.to}`));
        this.deps.log?.(`subtree pass ${pass}: ${flagged.join(', ')} flagged, ${scored.length} candidates rejected by the gate (${scored.map((x) => `${x.c.label} ${x.gate.after.toFixed(3)}`).join(', ')} vs ${bestScore.toFixed(3)})`);
        continue;
      }
      best = ok.c.d; bestClip = ok.clip; bestScore = ok.gate.after; bestHard = ok.hard;
      P.accepted = ok.c.label;
      report.accepted++;
      report.changes.push(...ok.c.changes);
      this.deps.log?.(`subtree pass ${pass}: ${flagged.join(', ')} flagged; kept ${ok.c.label} (${ok.c.changes.map((c) => `b${c.beat + 1} ${c.part} ${c.from}->${c.to}`).join(', ')}) ${ok.gate.before.toFixed(3)}->${ok.gate.after.toFixed(3)}`);
    }
    report.latencyMs = performance.now() - T0;
    report.costUsd = this.cost;
    best = { ...best, raw: { ...((best.raw as object) ?? {}), subtree: { passes: report.passes.length, accepted: report.accepted, changes: report.changes.length } } };
    return { decision: best, clip: bestClip, report };
  }
}

const clone = <T>(x: T): T => structuredClone(x);

/** Apply library re-picks to a decision copy (the part becomes active, its intensity is dropped). Pure on the copy. */
export function applyChanges(d: SequenceDecision, changes: SubtreeChange[]): SequenceDecision {
  const out = clone(d);
  for (const c of changes) {
    const b = out.beats.find((x) => x.beatIndex === c.beat);
    if (!b) continue;
    b.poses[c.part] = c.to;
    b.active = { ...(b.active ?? {}), [c.part]: true };
    if (b.intensity?.[c.part] !== undefined) delete b.intensity[c.part];
  }
  return out;
}

function applyCustom(d: SequenceDecision, cs: { change: SubtreeChange; cp: ReturnType<typeof makeCustomPose> }[]): SequenceDecision {
  const out = clone(d);
  for (const { change, cp } of cs) {
    const b = out.beats.find((x) => x.beatIndex === change.beat);
    if (!b) continue;
    registerCustomPose(cp);
    b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp];
    b.poses[change.part] = cp.name;
    b.active = { ...(b.active ?? {}), [change.part]: true };
    if (b.intensity?.[change.part] !== undefined) delete b.intensity[change.part];
  }
  return out;
}

/** Request field subtreeLoop: true | { passes, critic, order, structural, placement, tolerance } (absent = off). */
export function parseSubtreeLoop(v: unknown): (SubtreeLoopOptions & { placement: 'pre_sc' | 'post_sc' }) | undefined {
  if (v === true || v === 'on') return { passes: 1, critic: 'llm', order: 'critique', placement: 'pre_sc' };
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const num = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : undefined);
  const passes = num(o.passes, 1, 3);
  const tol = num(o.tolerance, 0, 0.1);
  const sev = num(o.minSeverity, 0, 1);
  return {
    passes: passes !== undefined ? Math.round(passes) : 1,
    critic: o.critic === 'vision' || o.critic === 'both' ? o.critic : 'llm',
    order: o.order === 'topdown' ? 'topdown' : 'critique',
    placement: o.placement === 'post_sc' ? 'post_sc' : 'pre_sc',
    ...(o.structural === true ? { structural: true } : {}),
    ...(tol !== undefined ? { tolerance: tol } : {}),
    ...(sev !== undefined ? { minSeverity: sev } : {}),
    ...(o.force === true ? { force: true } : {}),
    ...(o.gate === false ? { gate: false } : {}),
    ...(typeof o.llmModel === 'string' ? { llmModel: o.llmModel } : {}),
  };
}
