// Stage the move card on a decision (docs/anchor.md), after System 1 has picked library poses for the anchored script:
//
//   key poses  For each beat that stages a card key pose, the decision model reads the card's per-part geometry as
//              joint-angle bins (custom-pose.ts textParamQuestions, the same machinery as self-correct's custom level).
//              A library pick that is within tolerance of the card stays; one that is not (no "hands on top of the
//              head" in the library for YMCA's M) becomes a custom pose solved from the card (or from a cached
//              reference image of that key pose, when given).
//   rhythm     A beat the writer staged as a cycle (cardCycle) gets BeatDecision.alternate: the parts that differ
//              between the two key poses alternate A <-> B with the card's count, period and knee bounce.
//   guard      A beat whose card staging adds a Tier 1 hard fail is reverted.
//
// One Decisions call per anchored beat, in parallel.
import { callDecisions, type CallOptions, type DecisionAnswer } from '../../decide/client.js';
import { BODY_PARTS, type AlternateSpec, type BeatDecision, type BodyPart, type CustomPartPose, type Euler, type HumanoidClip, type JointName, type SequenceDecision } from '../types.js';
import { compileClip, composePose } from '../compile.js';
import { registerCustomPose, resolvePoses } from '../poses.js';
import { sampleTrace } from '../sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/checks.js';
import { normalizeAlternate } from '../cycles.js';
import { makeCustomPose, measureParams, partAngleError, partTargetFromAnswers, solvePart, textParamQuestions } from '../custom-pose.js';
import type { JointPose } from '../skeleton.js';
import { keyPose } from './card.js';
import { planAnchor, type CardCycle, type KeyPose, type MoveCard, type PlanAnchor } from './types.js';

/** A card part text that asks for nothing in particular. */
export const NEUTRAL_RE = /^\s*(neutral|n\/a|none|-|standing|stand(s)? (normally|naturally|upright)|relaxed( at (the|its) sides?)?|feet planted|as before|unchanged)\b/i;
export const isNeutralPart = (text: string | undefined) => !text || NEUTRAL_RE.test(text);
/** Library pose kept when its angle score vs the card target is at least this (custom-pose.ts angleScore). */
/** Keep the library pick for a key-pose part when it is within ~35 deg of the card (angle score >= 0.75): a signature
 * shape is judged on its silhouette, so the looser self-correct tolerance (0.5, ~45 deg) lets "hand to ear" pass for
 * "hands on the crown". */
export const KEEP_LIBRARY = 0.75;
/** A key pose must read: an anchored key beat without a cycle holds at least this long (the writer sometimes rushes
 * a sequence of letters / shapes into 0.2 s holds). */
export const KEY_HOLD_MIN_MS = 450;

/** Contact poses: the library pose puts the hand ON a body landmark, which the angle bins do not capture (a solved
 * "hand at the face" ends up in front of it). When the card's direction names that contact and the router picked the
 * matching library pose, the library pose is kept. */
const CONTACT_POSES: [RegExp, string][] = [
  [/\b(face|forehead|eyes|palm over)\b/i, 'cover_face'],
  [/\b(hip|hips|waist)\b/i, 'hand_on_hip'],
  [/\b(brow|eyebrow|temple)\b/i, 'salute'],
  [/\bear\b/i, 'hand_to_ear'],
];
/** The library has a pose made for this very move ("shrug" for the shrug card, "salute" for the salute): keep it. */
export const libraryIsTheMove = (card: { id: string; name: string }, keyId: string, libraryPose: string) => {
  const n = libraryPose.toLowerCase();
  return [card.id, keyId, card.name.toLowerCase().replace(/^(the|a)\s+/, '').replace(/\s+/g, '_')].some((x) => x === n || x.replace(/_style$|_dance$/, '') === n);
};
export const keepsContact = (direction: string, libraryPose: string) => CONTACT_POSES.some(([re, pose]) => pose === libraryPose && re.test(direction));
export const MIN_TARGET_CONFIDENCE = 0.45;

export interface StageDeps {
  callFn?: typeof callDecisions;
  call?: CallOptions;
  /** Cached reference-image joints of a card key pose (anchor/reference.ts); undefined = text angles only. */
  refJoints?: (card: MoveCard, keyId: string) => Record<JointName, Euler> | undefined;
  /** Only stage these beats (revise: the edited / new beats; kept beats keep their staging). Default: every anchored beat. */
  beats?: number[];
  log?: (m: string) => void;
}
export interface StageReport { beat: number; key: string; replaced: BodyPart[]; kept: BodyPart[]; cycle?: string; reverted?: string; refUsed?: boolean; held?: boolean }

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const distOf = (by: Record<string, DecisionAnswer>) => {
  const out: Record<string, { value: string; probability: number }[]> = {};
  for (const [n, a] of Object.entries(by)) if (a.type === 'choice') out[n] = a.probabilities.length ? a.probabilities : [{ value: a.choice, probability: 1 }];
  return out;
};

function setCustom(b: BeatDecision, part: BodyPart, cp: CustomPartPose) {
  registerCustomPose(cp);
  b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp];
  b.poses[part] = cp.name;
  b.active = { ...(b.active ?? {}), [part]: true };
  if (b.intensity?.[part] !== undefined) delete b.intensity[part];
}

export function compileWithCustoms(d: SequenceDecision): HumanoidClip {
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  return compileClip(d);
}
export function hardFails(clip: HumanoidClip, d: SequenceDecision): string[] {
  try {
    return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
  } catch { return []; }
}

/** Parts a key pose directs (non-neutral text). */
export const keyParts = (k: KeyPose): BodyPart[] => BODY_PARTS.filter((p) => !isNeutralPart(k.body[p]));
/** Parts that differ between two key poses (they alternate in a cycle). */
export const cycleParts = (a: KeyPose, b: KeyPose): BodyPart[] => BODY_PARTS.filter((p) => a.body[p].trim().toLowerCase() !== b.body[p].trim().toLowerCase() && !(isNeutralPart(a.body[p]) && isNeutralPart(b.body[p])));
/** The card cycle for an A/B pair (either order). */
export const cardCycleFor = (card: MoveCard, a: string, b: string): CardCycle | undefined => card.cycles.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a));

/**
 * Stage the card on a decision (see the header). Returns a new decision (input untouched) and a per-beat report.
 * Decisions without an anchor are returned as is.
 */
export async function stageCard(input: SequenceDecision, deps: StageDeps = {}): Promise<{ decision: SequenceDecision; report: StageReport[]; costUsd: number; latencyMs: number }> {
  const t0 = performance.now();
  const anchor = planAnchor(input.plan);
  if (!anchor) return { decision: input, report: [], costUsd: 0, latencyMs: 0 };
  const card = anchor.card;
  const d = clone(input);
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  const sorted = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const eff = resolvePoses(sorted);
  let cost = 0;
  const jobs = sorted.map(async (b, k) => {
    if (deps.beats && !deps.beats.includes(b.beatIndex)) return undefined;
    const ba = anchor.beats[b.beatIndex];
    const A = keyPose(card, ba?.key);
    if (!A) return undefined;
    const B = ba.cycle ? keyPose(card, ba.cycle) : undefined;
    const aParts = keyParts(A);
    const bParts = B ? cycleParts(A, B) : [];
    if (!aParts.length && !bParts.length) return undefined;
    const qs = [
      ...textParamQuestions([...new Set([...aParts, ...bParts])].map((part) => ({ part, direction: A.body[part] })), { action: `${card.name}: ${A.name}`, prefix: 'A__' }),
      ...(B ? textParamQuestions(bParts.map((part) => ({ part, direction: B.body[part] })), { action: `${card.name}: ${B.name}`, prefix: 'B__', phase: 'This is the OTHER phase of a repeated back-and-forth move.' }) : []),
    ];
    let by: Record<string, DecisionAnswer> = {};
    try {
      const r = await (deps.callFn ?? callDecisions)({ input: [{ role: 'developer', content: `You are a choreographer translating the canonical description of a key pose of ${card.name} into joint angles. Left and right are the character's own.` }, { role: 'user', content: `Move: ${card.name}. ${card.summary}\nKey pose "${A.name}": ${A.summary}${B ? `\nOther phase "${B.name}": ${B.summary}` : ''}` }], questions: qs }, { timeoutMs: 45_000, ...deps.call });
      cost += r.costUsd;
      by = r.byName;
    } catch (e) {
      deps.log?.(`anchor stage: beat ${b.beatIndex + 1} angles failed: ${(e as Error).message}`);
      return undefined;
    }
    return { b, k, A, B, aParts, bParts, dist: distOf(by) };
  });
  const got = (await Promise.all(jobs)).filter((x): x is NonNullable<typeof x> => !!x);
  const report: StageReport[] = [];
  for (const g of got) {
    const { b, A, B, aParts, bParts, dist } = g;
    const r: StageReport = { beat: b.beatIndex, key: A.id, replaced: [], kept: [] };
    const ref = deps.refJoints?.(card, A.id);
    const refP = ref ? measureParams(ref as JointPose) : undefined;
    let J = composePose(eff[g.k]).joints;
    const mp = measureParams(J);
    // spine first: arms are solved against the torso as staged
    const order = [...new Set([...aParts, ...bParts])].sort((x, y) => (x === 'spine' ? -1 : y === 'spine' ? 1 : 0));
    for (const part of order) {
      const tgt = partTargetFromAnswers(part, dist, 'A__');
      const cyc = bParts.includes(part);
      const err = partAngleError(tgt, mp);
      // a cycling part is always posed from the card (both phases from the same source); otherwise only when off
      if (!cyc && (tgt.meanConfidence < MIN_TARGET_CONFIDENCE || err.score >= KEEP_LIBRARY || keepsContact(A.body[part], b.poses[part]) || libraryIsTheMove(card, A.id, b.poses[part]))) { r.kept.push(part); continue; }
      const params = refP && !cyc ? refP : tgt.params;
      const joints = solvePart(part, params, J);
      J = { ...J, ...joints } as JointPose;
      setCustom(b, part, makeCustomPose(part, joints, `${card.id} ${A.id}`, refP && !cyc ? 'reference' : 'custom'));
      r.replaced.push(part);
      if (refP && !cyc) r.refUsed = true;
    }
    if (B && bParts.length) {
      let JB = J;
      const alt: Partial<Record<BodyPart, string>> = {};
      for (const part of [...bParts].sort((x, y) => (x === 'spine' ? -1 : y === 'spine' ? 1 : 0))) {
        const tgt = partTargetFromAnswers(part, dist, 'B__');
        if (tgt.meanConfidence < MIN_TARGET_CONFIDENCE * 0.5) continue;
        const joints = solvePart(part, tgt.params, JB);
        JB = { ...JB, ...joints } as JointPose;
        const cp = makeCustomPose(part, joints, `${card.id} ${B.id}`, 'custom');
        if (cp.name === b.poses[part]) continue;
        registerCustomPose(cp);
        b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp];
        alt[part] = cp.name;
      }
      if (Object.keys(alt).length) {
        const cc = cardCycleFor(card, A.id, B.id);
        const spec: AlternateSpec = normalizeAlternate({ poses: alt, count: cc?.count ?? 4, periodMs: cc?.periodMs ?? 900, bounce: cc?.bounce ?? 0 });
        b.alternate = spec;
        r.cycle = `${A.id} <-> ${B.id}: ${Object.keys(alt).map((p) => p.replace('_', ' ')).join(' + ')}, ${spec.count}x ${spec.periodMs} ms${spec.bounce ? `, bounce ${spec.bounce}` : ''}`;
      }
    }
    if (!B && b.timing?.holdMs !== undefined && b.timing.holdMs < KEY_HOLD_MIN_MS) {
      b.timing = { ...b.timing, holdMs: KEY_HOLD_MIN_MS };
      r.held = true;
    }
    report.push(r);
  }
  // guard: revert any beat whose staging alone adds a Tier 1 hard fail
  let out = d;
  if (report.some((r) => r.replaced.length || r.cycle || r.held)) {
    const base = hardFails(compileWithCustoms(input), input);
    for (const r of report) {
      if (!r.replaced.length && !r.cycle && !r.held) continue;
      const solo = { ...input, beats: input.beats.map((x) => (x.beatIndex === r.beat ? out.beats.find((y) => y.beatIndex === r.beat)! : x)) };
      const added = hardFails(compileWithCustoms(solo), solo).filter((x) => !base.includes(x));
      if (added.length) {
        r.reverted = `Tier 1 ${added.join(', ')}`;
        out = { ...out, beats: out.beats.map((x) => (x.beatIndex === r.beat ? clone(input.beats.find((y) => y.beatIndex === r.beat)!) : x)) };
      }
    }
    // together: two staged neighbours can still collide in the transition between them (hands from the shoulders to
    // behind the head through the chest); revert the latest staged beats until the whole clip adds no hard fail
    const live = report.filter((r) => !r.reverted && (r.replaced.length || r.cycle || r.held)).sort((x, y) => y.beat - x.beat);
    for (const r of live) {
      const added = hardFails(compileWithCustoms(out), out).filter((x) => !base.includes(x));
      if (!added.length) break;
      r.reverted = `Tier 1 ${added.join(', ')} (with the neighbouring beats)`;
      out = { ...out, beats: out.beats.map((x) => (x.beatIndex === r.beat ? clone(input.beats.find((y) => y.beatIndex === r.beat)!) : x)) };
    }
  }
  const prevStaged = (anchor.staged ?? []).filter((x) => deps.beats && !deps.beats.includes(x.beat));
  const staged = [...prevStaged, ...report.filter((r) => !r.reverted).map((r) => ({ beat: r.beat, note: `${r.key}${r.replaced.length ? `: card pose for ${r.replaced.map((p) => p.replace('_', ' ')).join(', ')}` : ': library poses match the card'}${r.cycle ? `; cycle ${r.cycle}` : ''}${r.held ? `; held >= ${KEY_HOLD_MIN_MS} ms` : ''}${r.refUsed ? ' (reference image)' : ''}` }))].sort((a, b) => a.beat - b.beat);
  const nextAnchor: PlanAnchor = { ...anchor, staged };
  out = { ...out, plan: { ...out.plan, anchor: nextAnchor } as SequenceDecision['plan'] };
  return { decision: out, report, costUsd: cost, latencyMs: performance.now() - t0 };
}
