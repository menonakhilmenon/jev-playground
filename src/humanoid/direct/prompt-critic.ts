// Prompt-level critique and repair (docs/gen-bench.md "Prompt critic"). Self-correct (selfcorrect.ts) checks the
// render against the SCRIPT, beat by beat; nothing checked the finished clip against the PROMPT as a whole: did it act
// out the action, the feeling, the character; is something missing; is a beat empty. This step does:
//
//   compiled clip -> CRITIQUE (a vision model reads the contact sheet + one key frame per beat against the prompt, with
//   its own rubric, and prescribes at most 3 script edits) -> REVISE (the script reviser applies them to the named beats)
//   -> RESTAGE (Decisions; untouched beats keep their decisions and corrections) -> GUARD (no new Tier 1 hard fail, no
//   big realism drop) -> CHECK (the critic model compares the old and new contact sheets in both orders; the new clip is
//   kept only if it wins one order and loses none) -> optionally a second round on the kept version.
//
// The critique's wording and rubric are its own: the bench judge's prompt check (Tier 2 matches_prompt, a Decisions
// predicate on gpt-6-luna) and the video judge ask "does the character clearly perform <prompt>", once, as a
// probability. The critic is asked for a viewer's read, a 5-part rubric and concrete edits, on the Responses API.
import { callVision, type Tier3Options, type VisionCall, type VisionResult } from '../../judge/tier3.js';
import { estimateCost } from '../../judge/pricing.js';
import type { BeatPlan, HumanoidClip, SequenceDecision } from '../types.js';
import { planAnchor } from '../anchor/types.js';
import { stageCard } from '../anchor/stage.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/checks.js';
import { judgeRealism } from '../realism/index.js';
import { sampleTrace, beatTimes } from '../sample.js';
import { keyMoments } from './selfcorrect.js';
import { mergeRestaged, type ScriptReviser } from './revise.js';

export { PROMPT_CRITIC_DEFAULT, promptCriticOn } from './prompt-critic-switch.js';
/** PROMPT_CRITIC_MODEL (default gpt-5.5) and PROMPT_CRITIC_CHECK_MODEL (default: the critic model). */
export const DEFAULT_CRITIC_MODEL = 'gpt-5.5';
export const criticModel = (env: Record<string, string | undefined> = process.env) => env.PROMPT_CRITIC_MODEL || DEFAULT_CRITIC_MODEL;
export const checkModel = (env: Record<string, string | undefined> = process.env) => env.PROMPT_CRITIC_CHECK_MODEL || criticModel(env);

export const RUBRIC_KEYS = ['action', 'feeling', 'character', 'complete', 'alive'] as const;
export type CriticRubricKey = (typeof RUBRIC_KEYS)[number];
export type CriticEditOp = 'edit' | 'add_after' | 'remove';
/** script: the script never asks for what is missing; staging: it asks, but the cut does not show it (too small, wrong, lost). */
export type CriticCause = 'script' | 'staging';
export interface CriticEdit { op: CriticEditOp; beat: number; change: string; cause?: CriticCause }
export interface Critique {
  viewerRead: string;
  scores: Record<CriticRubricKey, number>;
  missing: string[];
  beats: { beat: number; verdict: 'good' | 'weak' | 'wrong' | 'empty'; note: string }[];
  edits: CriticEdit[];
  ok: boolean;
}
export type CheckVerdict = 'new' | 'old' | 'tie';
export interface CriticRound {
  n: number;
  critique?: Critique;
  /** What happened: ok (no change needed), no_edits, revised (the reviser's explanation), rejected_* or kept. */
  outcome: 'ok' | 'no_edits' | 'kept' | 'rejected_check' | 'rejected_hard' | 'rejected_realism' | 'unchanged' | 'error';
  explanation?: string;
  changedBeats?: number[];
  check?: { orders: CheckVerdict[]; verdict: CheckVerdict; reasons: string[] };
  hardBefore?: string[];
  hardAfter?: string[];
  realismBefore?: number;
  realismAfter?: number;
  ms: { critique: number; revise: number; check: number; total: number };
  costUsd: number;
  error?: string;
}
export interface PromptCriticReport { model: string; checkModel: string; rounds: CriticRound[]; kept: boolean; latencyMs: number; costUsd: number }

export interface PromptCriticDeps {
  /** Vision call (Responses API, structured output); default callVision. Tests mock it. */
  vision?: (call: VisionCall, opts: Tier3Options) => Promise<VisionResult>;
  /** The 3x3 contact sheet (tiles labelled "t=…ms · beat i"), the image the judge's Tier 2 also sees. */
  sheet: (clip: HumanoidClip) => Promise<Buffer | undefined>;
  frames: (clip: HumanoidClip, times: number[], view: 'front34' | 'side' | 'front') => Promise<Buffer[]>;
  reviser: ScriptReviser;
  restage: (plan: BeatPlan) => Promise<SequenceDecision>;
  compile: (d: SequenceDecision) => HumanoidClip;
  log?: (m: string) => void;
}
export interface PromptCriticOptions {
  /** Rounds (default 1): a second round critiques the kept version again. */
  rounds?: number;
  model?: string;
  checkModel?: string;
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high';
  /** Reject a revision whose clip realism (tree model, 0..1) drops by more than this (default CRITIC_REALISM_GUARD). */
  realismGuard?: number | false;
  /** Skip the check: keep any guarded revision (an ablation, not for use). */
  noCheck?: boolean;
}

export const CRITIC_SYSTEM = [
  'You are an animation director reviewing a rough cut against the client\'s brief. The character is a faceless wooden mannequin, so everything must read from the body: posture, gestures, steps, timing.',
  'First describe what a viewer who never read the brief would say the character is doing and feeling (viewer_read). Then rate the cut against the brief, 1 (absent) to 5 (unmistakable), on:',
  '- action: the physical action(s) the brief asks for are visible as that action, at a size a viewer notices (not a small or vague gesture near it);',
  '- feeling: the emotion or attitude in the brief shows in posture, tempo and energy (score 3 if the brief names none);',
  '- character: when the brief names an animal, role or kind of person, the body is carried that way throughout (score 3 if it names none);',
  '- complete: every part of the brief appears, in the brief\'s order, and nothing unrelated takes over;',
  '- alive: every beat changes something visible; no beat is an empty or frozen stretch.',
  'Then judge each beat (good / weak / wrong / empty) and list what is missing. If the cut already shows the brief unmistakably, set ok true and give no edits.',
  'Otherwise prescribe at most 3 edits to the SCRIPT, the smallest set that would make a viewer name the brief: edit a beat (rewrite what its body parts do), add a beat after one, or remove one. Prefer the brief\'s most recognisable, iconic body cues (how people everywhere would act it out) over subtle realism.',
  'Keep the motion clean: prefer changing poses, gestures and posture (and how big they are) over adding travel, jumps, spins, kneeling, falls or floor moves, which the mannequin stages less cleanly; add those only when the brief itself asks for them, and do not add holds that lengthen the clip.',
  'Edits must be stageable by the mannequin: whole-body poses of the head, spine, each arm and the legs; steps, walking, running, hops, turns, crouches, kneeling, sitting on the floor, all fours; repeated moves (wave, nod, head shake, clap, foot taps, bounces, sways, arm pumps). No fingers, face, props or other characters. Say which arm, how high, where, and how big.',
].join('\n');

export const CRITIC_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    viewer_read: { type: 'string', description: 'What a viewer who never read the brief would say is happening (1-2 sentences).' },
    scores: {
      type: 'object', additionalProperties: false,
      properties: Object.fromEntries(RUBRIC_KEYS.map((k) => [k, { type: 'integer', enum: [1, 2, 3, 4, 5] }])),
      required: [...RUBRIC_KEYS],
    },
    missing: { type: 'array', items: { type: 'string' }, maxItems: 4 },
    beats: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: { beat: { type: 'integer' }, verdict: { type: 'string', enum: ['good', 'weak', 'wrong', 'empty'] }, note: { type: 'string' } },
        required: ['beat', 'verdict', 'note'],
      },
    },
    ok: { type: 'boolean', description: 'true when the cut already shows the brief unmistakably and needs no edit.' },
    edits: {
      type: 'array', maxItems: 3,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          op: { type: 'string', enum: ['edit', 'add_after', 'remove'] },
          beat: { type: 'integer', description: 'The beat number as on the tiles (from 0): the beat to edit or remove, or the beat to add after (-1 = add at the start).' },
          change: { type: 'string', description: 'What the beat should do instead / what the new beat does, concretely per body part; for remove, why.' },
          cause: { type: 'string', enum: ['script', 'staging'], description: 'script: the script never asks for it; staging: the script asks for it but the cut does not show it (too small, wrong, lost).' },
        },
        required: ['op', 'beat', 'change', 'cause'],
      },
    },
  },
  required: ['viewer_read', 'scores', 'missing', 'beats', 'ok', 'edits'],
} as const;

export const CHECK_SYSTEM = [
  'You compare two rough cuts of a faceless wooden mannequin animated for the same brief. Image 1 is cut 1, image 2 is cut 2; each is a 3x3 contact sheet read left to right, top to bottom.',
  'Which cut would a viewer, told only the brief, more quickly and surely recognise as that brief: the action at a readable size, the feeling, the named character, every part of it? Ignore small differences in polish.',
  'Answer "tie" when neither is clearly easier to recognise.',
].join('\n');
export const CHECK_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { reason: { type: 'string' }, better: { type: 'string', enum: ['1', '2', 'tie'] } },
  required: ['reason', 'better'],
} as const;

const clampInt = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : d);
/** An integer in [lo, hi], else d (out-of-range beat numbers are dropped, not clamped). */
const inRange = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi ? x : d);

/** Parse the critic's JSON (defensive: drops edits on beats that do not exist). Pure. */
export function parseCritique(raw: unknown, nBeats: number): Critique {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const sc = (o.scores && typeof o.scores === 'object' ? o.scores : {}) as Record<string, unknown>;
  const scores = Object.fromEntries(RUBRIC_KEYS.map((k) => [k, clampInt(sc[k], 1, 5, 3)])) as Record<CriticRubricKey, number>;
  const edits: CriticEdit[] = (Array.isArray(o.edits) ? o.edits : []).flatMap((e: any) => {
    const op = e?.op;
    if (op !== 'edit' && op !== 'add_after' && op !== 'remove') return [];
    const beat = inRange(e.beat, -1, nBeats - 1, -2);
    if (beat === -2 || (beat < 0 && op !== 'add_after')) return [];
    const change = typeof e.change === 'string' ? e.change.trim().slice(0, 400) : '';
    if (!change) return [];
    return [{ op, beat, change, ...(e.cause === 'script' || e.cause === 'staging' ? { cause: e.cause } : {}) }];
  }).slice(0, 3);
  // never remove every beat
  const removes = edits.filter((e) => e.op === 'remove').length;
  const kept = removes >= nBeats ? edits.filter((e) => e.op !== 'remove') : edits;
  const beats = (Array.isArray(o.beats) ? o.beats : []).flatMap((b: any) => {
    const beat = inRange(b?.beat, 0, nBeats - 1, -1);
    const v = b?.verdict;
    return beat >= 0 && (v === 'good' || v === 'weak' || v === 'wrong' || v === 'empty') ? [{ beat, verdict: v, note: typeof b.note === 'string' ? b.note.slice(0, 200) : '' }] : [];
  });
  return {
    viewerRead: typeof o.viewer_read === 'string' ? o.viewer_read.slice(0, 400) : '',
    scores,
    missing: (Array.isArray(o.missing) ? o.missing : []).filter((m: unknown): m is string => typeof m === 'string').map((m: string) => m.slice(0, 200)).slice(0, 4),
    beats,
    edits: kept,
    ok: o.ok === true && kept.length === 0,
  };
}

/** The critique as feedback for the script reviser (1-based beat numbers, as the reviser numbers them). Pure. */
export function critiqueFeedback(c: Critique): { feedback: string; targetBeats: number[] } {
  const lines = [
    `A reviewer watched the rendered animation against the prompt. A viewer would read it as: ${c.viewerRead || '(unclear)'}.`,
    ...(c.missing.length ? [`Missing or wrong: ${c.missing.join('; ')}.`] : []),
    'Make these changes (and only these; keep every other beat exactly as it is):',
    ...c.edits.map((e) => e.op === 'edit' ? `- beat ${e.beat + 1}: ${e.change}` : e.op === 'remove' ? `- remove beat ${e.beat + 1} (${e.change})` : e.beat < 0 ? `- add a new first beat: ${e.change}` : `- add a new beat right after beat ${e.beat + 1}: ${e.change}`),
  ];
  const targets = [...new Set(c.edits.map((e) => Math.max(0, e.beat)))].sort((a, b) => a - b);
  return { feedback: lines.join('\n'), targetBeats: targets };
}

/**
 * Both check orders -> one verdict: the new cut wins only when it wins both orders (a win and a tie kept candidates the
 * blind astra check preferred the old one of, 2 to 1, on the dev set). Pure.
 */
export function combineCheck(orders: CheckVerdict[]): CheckVerdict {
  if (orders.length && orders.every((o) => o === 'new')) return 'new';
  if (orders.length && orders.every((o) => o === 'old')) return 'old';
  return 'tie';
}
/** A revision whose clip realism (tree model, 0..1) drops by more than this is rejected before the check. */
export const CRITIC_REALISM_GUARD = 0.15;

function scriptText(d: SequenceDecision, clip: HumanoidClip): string {
  const s = d.plan.script!;
  const spans = new Map(beatTimes(clip).map((b) => [b.beatIndex, b]));
  return [
    `Character: ${s.character.archetype ?? ''} ${s.character.emotion}, energy ${s.character.energy.toFixed(2)}`.trim(),
    ...s.beats.map((b, i) => {
      const sp = spans.get(i);
      return `beat ${i}${sp ? ` (${(sp.startMs / 1000).toFixed(1)}-${(sp.endMs / 1000).toFixed(1)} s)` : ''}: "${b.action}" | head: ${b.body.head} | spine: ${b.body.spine} | left arm: ${b.body.left_arm} | right arm: ${b.body.right_arm} | legs: ${b.body.legs}`;
    }),
  ].join('\n');
}

/** How much each beat moves on the render (hands / feet / head travel, root travel), as a hint for empty beats. Pure. */
export function beatMotion(clip: HumanoidClip): { beat: number; startMs: number; endMs: number; limbM: number; rootM: number }[] {
  const tr = sampleTrace(clip, Math.max(24, Math.round(clip.durationMs / 50)));
  const ends = ['l_wrist', 'r_wrist', 'l_ankle', 'r_ankle', 'head'] as const;
  return beatTimes(clip).map((b) => {
    const s = tr.samples.filter((x) => x.t >= b.startMs && x.t <= b.endMs);
    let limb = 0, root = 0;
    for (let i = 1; i < s.length; i++) {
      for (const j of ends) {
        const p = s[i].world[j], q = s[i - 1].world[j];
        // body-relative travel: subtract the root's own move
        const dx = p[0] - q[0] - (s[i].root.x - s[i - 1].root.x), dy = p[1] - q[1], dz = p[2] - q[2] - (s[i].root.z - s[i - 1].root.z);
        limb += Math.hypot(dx, dy, dz) / ends.length;
      }
      root += Math.hypot(s[i].root.x - s[i - 1].root.x, s[i].root.z - s[i - 1].root.z);
    }
    return { beat: b.beatIndex, startMs: b.startMs, endMs: b.endMs, limbM: limb, rootM: root };
  });
}

function hardFails(clip: HumanoidClip, d: SequenceDecision): string[] {
  try {
    return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d, { only: HUMANOID_HARD_CHECKS }).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
  } catch { return []; }
}

export class PromptCritic {
  private cost = 0;
  constructor(readonly deps: PromptCriticDeps) {}

  /** One vision call; a failed call (network, 5xx, timeout) is retried twice. */
  private async vision(call: VisionCall, model: string, effort: PromptCriticOptions['reasoningEffort']): Promise<VisionResult> {
    const fn = this.deps.vision ?? callVision;
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fn(call, { provider: 'openai', model, reasoningEffort: effort ?? 'low', maxOutputTokens: 6000, timeoutMs: 120_000 });
        this.cost += estimateCost(r.model ?? model, r.inputTokens ?? 0, r.outputTokens ?? 0, undefined, r.cachedTokens ?? 0);
        return r;
      } catch (e) {
        last = e;
        if (/refused|schema|parse/i.test((e as Error).message)) break;
      }
    }
    throw last;
  }

  /** The critique of one compiled clip. */
  async critique(d: SequenceDecision, clip: HumanoidClip, opts: PromptCriticOptions = {}): Promise<{ critique: Critique; images: Buffer[] }> {
    const sheet = await this.deps.sheet(clip);
    const moments = keyMoments(clip, d.beats);
    const times = d.beats.map((b) => moments.get(b.beatIndex)?.[0]).filter((t): t is number => t !== undefined);
    const frames = times.length ? await this.deps.frames(clip, times, 'front34') : [];
    const images = [...(sheet ? [sheet] : []), ...frames];
    const motion = beatMotion(clip);
    const text = [
      `Brief: ${JSON.stringify(d.plan.prompt)}${d.plan.userPersonality ? ` (as ${JSON.stringify(d.plan.userPersonality)})` : ''}`,
      '',
      `Images: ${sheet ? 'first the 3x3 contact sheet of the whole cut (tiles labelled with time and beat number), then ' : ''}one frame per beat at its key pose, beats ${d.beats.map((b) => b.beatIndex).join(', ')} in order.`,
      '',
      'The script the cut was made from (beats numbered from 0, as on the tiles):',
      scriptText(d, clip),
      '',
      'Measured movement per beat (mean travel of the hands, feet and head relative to the body; root travel):',
      ...motion.map((m) => `beat ${m.beat}: ${((m.endMs - m.startMs) / 1000).toFixed(1)} s, limbs ${m.limbM.toFixed(2)} m, root ${m.rootM.toFixed(2)} m`),
    ].join('\n');
    const r = await this.vision({ system: CRITIC_SYSTEM, text, images, schemaName: 'prompt_critique', schema: CRITIC_SCHEMA as unknown as Record<string, unknown> }, opts.model ?? criticModel(), opts.reasoningEffort);
    return { critique: parseCritique(r.json, d.beats.length), images };
  }

  /** Both orders of the pairwise check on the two contact sheets. */
  async check(prompt: string, oldSheet: Buffer, newSheet: Buffer, opts: PromptCriticOptions = {}): Promise<{ orders: CheckVerdict[]; verdict: CheckVerdict; reasons: string[] }> {
    const model = opts.checkModel ?? checkModel();
    const one = async (first: 'old' | 'new'): Promise<{ v: CheckVerdict; reason: string }> => {
      const imgs = first === 'old' ? [oldSheet, newSheet] : [newSheet, oldSheet];
      const r = await this.vision({ system: CHECK_SYSTEM, text: `Brief: ${JSON.stringify(prompt)}`, images: imgs, schemaName: 'recognise_pair', schema: CHECK_SCHEMA as unknown as Record<string, unknown> }, model, opts.reasoningEffort);
      const j = (r.json ?? {}) as { better?: string; reason?: string };
      const v: CheckVerdict = j.better === 'tie' || (j.better !== '1' && j.better !== '2') ? 'tie' : (j.better === '1') === (first === 'new') ? 'new' : 'old';
      return { v, reason: String(j.reason ?? '').slice(0, 240) };
    };
    const rs = await Promise.all([one('old'), one('new')]);
    const orders = rs.map((x) => x.v);
    return { orders, verdict: combineCheck(orders), reasons: rs.map((x) => x.reason) };
  }

  /** Apply a critique: revise the named beats, restage, merge (untouched beats keep their decisions). */
  async repair(best: SequenceDecision, c: Critique, images: Buffer[]): Promise<{ decision: SequenceDecision; explanation: string; changed: number[] }> {
    const { feedback, targetBeats } = critiqueFeedback(c);
    const notes = c.beats.filter((b) => b.verdict !== 'good').map((b) => `beat ${b.beat + 1}: ${b.verdict}${b.note ? ` - ${b.note}` : ''}`);
    const rev = await this.deps.reviser.revise({ plan: best.plan, feedback, targetBeats, visual: { images, notes } });
    this.cost += rev.stats.costUsd;
    const fresh = await this.deps.restage(rev.plan);
    this.cost += fresh.costUsd ?? 0;
    let decision = mergeRestaged(best, fresh, rev);
    decision.plan = { ...fresh.plan, script: rev.script, beats: rev.plan.beats, ...(planAnchor(rev.plan) ? { anchor: planAnchor(rev.plan) } : {}) } as BeatPlan;
    decision.prompt = rev.plan.prompt;
    const changed = decision.beats.map((b) => b.beatIndex).filter((i) => !rev.kept.includes(i));
    if (planAnchor(decision.plan) && changed.length) {
      try {
        const st = await stageCard(decision, { beats: changed });
        this.cost += st.costUsd;
        decision = st.decision;
      } catch (e) { this.deps.log?.(`prompt critic: card staging failed: ${(e as Error).message}`); }
    }
    return { decision, explanation: rev.explanation || 'script revised', changed };
  }

  async run(input: SequenceDecision, opts: PromptCriticOptions = {}): Promise<{ decision: SequenceDecision; clip: HumanoidClip; report: PromptCriticReport }> {
    const t0 = performance.now();
    const model = opts.model ?? criticModel(), cm = opts.checkModel ?? checkModel();
    const rounds: CriticRound[] = [];
    let best = input, bestClip = this.deps.compile(input);
    let bestHard: string[] | undefined, bestReal: number | undefined;
    let anyKept = false;
    for (let n = 1; n <= Math.max(1, opts.rounds ?? 1); n++) {
      const r0 = performance.now(), c0 = this.cost;
      const ms = { critique: 0, revise: 0, check: 0, total: 0 };
      const round: CriticRound = { n, outcome: 'error', ms, costUsd: 0 };
      rounds.push(round);
      try {
        if (!best.plan.script) { round.outcome = 'no_edits'; break; }
        const cr = await this.critique(best, bestClip, opts);
        ms.critique = performance.now() - r0;
        round.critique = cr.critique;
        if (cr.critique.ok || !cr.critique.edits.length) { round.outcome = cr.critique.ok ? 'ok' : 'no_edits'; break; }
        const t1 = performance.now();
        const rep = await this.repair(best, cr.critique, cr.images);
        ms.revise = performance.now() - t1;
        round.explanation = rep.explanation;
        round.changedBeats = rep.changed;
        const cand = rep.decision;
        const candClip = this.deps.compile(cand);
        if (JSON.stringify(candClip.keys) === JSON.stringify(bestClip.keys)) { round.outcome = 'unchanged'; break; }
        bestHard ??= hardFails(bestClip, best);
        const candHard = hardFails(candClip, cand);
        round.hardBefore = bestHard; round.hardAfter = candHard;
        if (candHard.some((h) => !bestHard!.includes(h))) { round.outcome = 'rejected_hard'; break; }
        const guard = opts.realismGuard === undefined ? CRITIC_REALISM_GUARD : opts.realismGuard;
        if (guard !== false) {
          bestReal ??= judgeRealism(bestClip).score;
          const cr2 = judgeRealism(candClip).score;
          round.realismBefore = bestReal; round.realismAfter = cr2;
          if (cr2 < bestReal - guard) { round.outcome = 'rejected_realism'; break; }
        }
        const t2 = performance.now();
        if (!opts.noCheck) {
          const [os, ns] = await Promise.all([this.deps.sheet(bestClip), this.deps.sheet(candClip)]);
          if (!os || !ns) throw new Error('no contact sheet for the check');
          round.check = await this.check(best.plan.prompt, os, ns, opts);
          ms.check = performance.now() - t2;
          if (round.check.verdict !== 'new') { round.outcome = 'rejected_check'; break; }
        }
        round.outcome = 'kept';
        anyKept = true;
        best = cand; bestClip = candClip; bestHard = candHard; bestReal = round.realismAfter;
      } catch (e) {
        round.outcome = 'error';
        round.error = (e as Error).message.slice(0, 300);
        this.deps.log?.(`prompt critic round ${n} failed: ${round.error}`);
        break;
      } finally {
        ms.total = performance.now() - r0;
        round.costUsd = this.cost - c0;
      }
    }
    const report: PromptCriticReport = { model, checkModel: cm, rounds, kept: anyKept, latencyMs: performance.now() - t0, costUsd: this.cost };
    return { decision: best, clip: bestClip, report };
  }
}
