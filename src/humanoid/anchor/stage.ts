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
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionQuestion } from '../../decide/client.js';
import { BODY_PARTS, CIRCLE_SIZES, type AlternateSpec, type CircleSize, type BeatDecision, type BodyPart, type CustomPartPose, type Euler, type HumanoidClip, type JointName, type SequenceDecision } from '../types.js';
import { compileClip, composePose } from '../compile.js';
import { getPose, registerCustomPose, resolvePoses } from '../poses.js';
import { sampleTrace } from '../sample.js';
import { checkFastOn, HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/checks.js';
import { normalizeAlternate, overheadCircleArm } from '../cycles.js';
import { mirrorJoints, PART_JOINTS } from '../poses.js';
import { makeCustomPose, measureParams, partAngleError, partTargetFromAnswers, solvePart, textParamQuestions } from '../custom-pose.js';
import type { JointPose } from '../skeleton.js';
import { projectFeasible } from '../anatomy/feasible.js';
import { keyPose } from './card.js';
import { planAnchor, type BeatAnchor, type CardCycle, type KeyPose, type MoveCard, type PlanAnchor } from './types.js';
import { cardBpm } from '../dance/plan.js';
import { danceEnergyQuestion, energyOf } from '../direct/dance-decide.js';
import type { DanceEnergy } from '../types.js';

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
  [/\b(face|eyes|palm over)\b/i, 'cover_face'],
  [/\b(mouth|lips)\b/i, 'hand_to_mouth'],
  [/\b(chin|jaw)\b/i, 'hand_on_chin'],
  [/\b(forehead|facepalm)\b/i, 'hand_to_forehead'],
  [/\b(scalp|scratch\w*)\b/i, 'scratch_head'],
  [/\b(hip|hips|waist)\b/i, 'hand_on_hip'],
  [/\b(brow|eyebrow|temple)\b/i, 'salute'],
  [/\bear\b/i, 'hand_to_ear'],
];
/** The library has a pose made for this very move ("shrug" for the shrug card, "salute" for the salute): keep it. */
export const libraryIsTheMove = (card: { id: string; name: string }, keyId: string, libraryPose: string) => {
  const n = libraryPose.toLowerCase();
  return [card.id, keyId, card.name.toLowerCase().replace(/^(the|a)\s+/, '').replace(/\s+/g, '_')].some((x) => x === n || x.replace(/_style$|_dance$/, '') === n);
};
/** The library pose made for this move on `part` ("shrug" for the shrug card's arms), if there is one. */
export const moveLibraryPose = (card: { id: string; name: string }, keyId: string, part: BodyPart): string | undefined =>
  [card.id, keyId, card.name.toLowerCase().replace(/^(the|a)\s+/, '').replace(/\s+/g, '_')].find((n) => !!getPose(part, n) && !n.startsWith('c_') && libraryIsTheMove(card, keyId, n));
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
/** Tier 1 hard checks a clip fails (fast: only the hard checks are computed; the results are the same). */
export function hardFails(clip: HumanoidClip, d: SequenceDecision): string[] {
  try {
    return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d, checkFastOn() ? { only: HUMANOID_HARD_CHECKS } : {}).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
  } catch { return []; }
}

/** Parts a reviewed seed card gives exact joints for. */
export const reviewedParts = (k: KeyPose): BodyPart[] => BODY_PARTS.filter((p) => !!k.joints?.[p]);
const sameJoints = (a?: Partial<Record<JointName, Euler>>, b?: Partial<Record<JointName, Euler>>) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Parts a key pose directs (non-neutral text). */
export const keyParts = (k: KeyPose): BodyPart[] => BODY_PARTS.filter((p) => !isNeutralPart(k.body[p]));
/** Parts that differ between two key poses (they alternate in a cycle). */
export const cycleParts = (a: KeyPose, b: KeyPose): BodyPart[] => BODY_PARTS.filter((p) => a.body[p].trim().toLowerCase() !== b.body[p].trim().toLowerCase() && !(isNeutralPart(a.body[p]) && isNeutralPart(b.body[p])));
const normText = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.;,]+$/, '');
const swapLR = (t: string) => t.replace(/\b(left|right)\b/gi, (m) => (m.toLowerCase() === 'left' ? 'right' : 'left'));
/** Two part texts that say the same thing with left and right swapped ("weight on the left foot, right foot lifted"). */
export const isMirrorText = (a: string, b: string) => normText(a) !== normText(b) && normText(swapLR(a)) === normText(b);
/** Parts whose mirror is the same part (an arm's mirror is the other arm). */
const SELF_MIRROR: BodyPart[] = ['legs', 'spine', 'head'];
const pickJoints = (part: BodyPart, j: Partial<Record<JointName, Euler>>) => Object.fromEntries(PART_JOINTS[part].filter((n) => j[n]).map((n) => [n, j[n]!])) as Partial<Record<JointName, Euler>>;

/**
 * Card part poses already staged on a decision, by part + text: the same card text always gets the same pose (the
 * Gangnam lasso's legs are the reins' gallop legs; a revise re-stages a beat with the poses it had). Only poses in use.
 */
export function stagedCardPoses(d: SequenceDecision, card: MoveCard, anchor: PlanAnchor): Map<string, Partial<Record<JointName, Euler>>> {
  const out = new Map<string, Partial<Record<JointName, Euler>>>();
  for (const b of d.beats) {
    const ba = anchor.beats[b.beatIndex];
    const inUse = new Set([...Object.values(b.poses), ...Object.values(b.alternate?.poses ?? {})]);
    for (const cp of b.customPoses ?? []) {
      if (!inUse.has(cp.name) || b.alternate?.circle?.arm === cp.part) continue;
      for (const keyId of [ba?.key, ba?.cycle]) {
        const k = keyPose(card, keyId);
        if (k && cp.description === `custom: ${card.id} ${k.id}`) out.set(textKey(cp.part, k.body[cp.part]), cp.joints);
      }
    }
  }
  return out;
}
const textKey = (part: BodyPart, text: string) => `${part}|${normText(text)}`;

/** Parts of a beat that a move card staged (card custom poses / the card's overhead circle): self-correct leaves them. */
export function cardStagedParts(d: SequenceDecision, beatIndex: number): BodyPart[] {
  const anchor = planAnchor(d.plan);
  const b = d.beats.find((x) => x.beatIndex === beatIndex);
  if (!anchor || !b) return [];
  const tag = `${anchor.card.id} `;
  // a library pick made for this very move (the shrug card's "shrug" arms, libraryIsTheMove) is staged as well: card
  // staging kept it on purpose, and the still-frame verifier cannot see what the engine adds to it (the shrug's
  // shoulder lift), so a custom solved from the script's angle text must not replace it
  const key = anchor.beats[beatIndex]?.key;
  return BODY_PARTS.filter((p) => b.alternate?.circle?.arm === p || (!!key && !!b.poses[p] && libraryIsTheMove(anchor.card, key, b.poses[p])) || (b.customPoses ?? []).some((cp) => cp.name === b.poses[p] && /^(custom|reference): /.test(cp.description) && cp.description.includes(`: ${tag}`)));
}

/**
 * A key pose whose card cycle carries an overhead circle (the Gangnam lasso) only twirls inside that cycle: a script
 * that stages the key without its cycle gets it, unless the beat before already plays that cycle (two lasso beats in
 * a row: the first one twirls).
 */
export function circleCycles(card: MoveCard, beats: BeatAnchor[], order: number[]): BeatAnchor[] {
  let out = beats;
  let prev: string | undefined;
  for (const i of order) {
    const ba = out[i];
    const cc = ba?.key && !ba.cycle ? card.cycles.find((c) => c.circle && (c.a === ba.key || c.b === ba.key)) : undefined;
    const pair = (x?: BeatAnchor) => (x?.key && x.cycle ? [x.key, x.cycle].sort().join('|') : undefined);
    if (cc && prev !== [cc.a, cc.b].sort().join('|')) {
      out = out === beats ? [...beats] : out;
      out[i] = { key: ba!.key, cycle: cc.a === ba!.key ? cc.b : cc.a };
    }
    prev = pair(out[i]);
  }
  return out;
}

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
  const beatsA = circleCycles(card, anchor.beats, sorted.map((b) => b.beatIndex));
  if (beatsA !== anchor.beats) d.plan = { ...d.plan, anchor: { ...planAnchor(d.plan)!, beats: beatsA } } as typeof d.plan;
  let cost = 0;
  // dance mode (docs/dance.md): the decision model picks the accent size with the first anchored beat's call
  const dances = !!cardBpm(card);
  let energyAsked = false;
  let energy: DanceEnergy | undefined;
  const jobs = sorted.map(async (b, k) => {
    if (deps.beats && !deps.beats.includes(b.beatIndex)) return undefined;
    const ba = beatsA[b.beatIndex];
    const A = keyPose(card, ba?.key);
    if (!A) return undefined;
    const B = ba.cycle ? keyPose(card, ba.cycle) : undefined;
    const circle = B ? cardCycleFor(card, A.id, B.id)?.circle : undefined;
    const aParts = [...new Set([...keyParts(A), ...reviewedParts(A)])].filter((p) => p !== circle?.arm);
    const bParts = B ? [...new Set([...cycleParts(A, B), ...reviewedParts(B).filter((p) => !sameJoints(A.joints?.[p], B.joints?.[p]))])].filter((p) => p !== circle?.arm) : [];
    if (!aParts.length && !bParts.length && !circle) return undefined;
    // parts a reviewed seed card gives exact joints for are staged as is (no angle questions)
    const askA = [...new Set([...aParts, ...bParts])].filter((p) => !A.joints?.[p]);
    const askB = bParts.filter((p) => !B?.joints?.[p]);
    const qs: DecisionQuestion[] = [
      ...(circle ? [{ type: 'choice' as const, name: 'circle_size', instructions: `In ${card.name}, the ${circle.arm.replace('_', ' ')} twirls a lasso over the head (${cardCycleFor(card, A.id, B!.id)?.note ?? ''}). The shoulder circles while the elbow bends and the forearm leads the loop. How big is the loop the hand traces just above the head? small = a tight twirl (about 15 cm radius); medium = about 19 cm; big = a wide swing (about 23 cm).`, choices: CIRCLE_SIZES.map((v) => ({ value: v, description: v })) }] : []),
      ...textParamQuestions(askA.map((part) => ({ part, direction: A.body[part] })), { action: `${card.name}: ${A.name}`, prefix: 'A__' }),
      ...(B ? textParamQuestions(askB.map((part) => ({ part, direction: B.body[part] })), { action: `${card.name}: ${B.name}`, prefix: 'B__', phase: 'This is the OTHER phase of a repeated back-and-forth move.' }) : []),
    ];
    // (jobs run in beat order up to their first await: the first beat that calls anyway carries the question)
    const askEnergy = dances && !energyAsked && qs.length > 0;
    if (askEnergy) { qs.push(danceEnergyQuestion(card.name, d.plan)); energyAsked = true; }
    let by: Record<string, DecisionAnswer> = {};
    if (!qs.length) return { b, k, A, B, aParts, bParts, dist: {}, circle: undefined };
    try {
      const r = await (deps.callFn ?? callDecisions)({ input: [{ role: 'developer', content: `You are a choreographer translating the canonical description of a key pose of ${card.name} into joint angles. Left and right are the character's own.` }, { role: 'user', content: `Move: ${card.name}. ${card.summary}\nKey pose "${A.name}": ${A.summary}${B ? `\nOther phase "${B.name}": ${B.summary}` : ''}` }], questions: qs }, { timeoutMs: 45_000, ...deps.call });
      cost += r.costUsd;
      by = r.byName;
      if (askEnergy) energy = energyOf(by);
    } catch (e) {
      deps.log?.(`anchor stage: beat ${b.beatIndex + 1} angles failed: ${(e as Error).message}`);
      // a fully reviewed key pose stages without answers (the circle keeps the card's size)
      if (askA.length || askB.length) return undefined;
    }
    const cs = by.circle_size;
    const size: CircleSize | undefined = circle ? (cs?.type === 'choice' && (CIRCLE_SIZES as readonly string[]).includes(cs.choice) ? cs.choice as CircleSize : circle.size ?? 'medium') : undefined;
    return { b, k, A, B, aParts, bParts, dist: distOf(by), circle: circle ? { ...circle, size } : undefined };
  });
  const got = (await Promise.all(jobs)).filter((x): x is NonNullable<typeof x> => !!x);
  if (energy) for (const b of d.beats) if (keyPose(card, beatsA[b.beatIndex]?.key)) b.dance = { ...(b.dance ?? {}), energy };
  const report: StageReport[] = [];
  // the same card text gets the same pose (earlier staging of the decision first, then this call's, in beat order)
  const solved = stagedCardPoses(d, card, anchor);
  for (const g of got) {
    const { b, A, B, aParts, bParts, dist, circle } = g;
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
      const reviewed = A.joints?.[part] ? pickJoints(part, projectFeasible({ ...J, ...A.joints[part] } as JointPose)) : undefined;
      // the library has a pose made for this very move (the shrug card's "shrug" arms) and the router picked another
      // one (beckon for a shrug): switch to it when it is at least as close to the card's angles
      const moveLib = !reviewed && !cyc ? moveLibraryPose(card, A.id, part) : undefined;
      if (moveLib && moveLib !== b.poses[part]) {
        const Jm = { ...J, ...pickJoints(part, getPose(part, moveLib)!.joints) } as JointPose;
        if (tgt.meanConfidence < MIN_TARGET_CONFIDENCE || partAngleError(tgt, measureParams(Jm)).score >= err.score) {
          b.poses[part] = moveLib;
          b.active = { ...(b.active ?? {}), [part]: true };
          if (b.intensity?.[part] !== undefined) delete b.intensity[part];
          J = Jm;
          r.kept.push(part);
          continue;
        }
      }
      const same = reviewed ?? solved.get(textKey(part, A.body[part]));
      if (!same && !cyc && (tgt.meanConfidence < MIN_TARGET_CONFIDENCE || err.score >= KEEP_LIBRARY || keepsContact(A.body[part], b.poses[part]) || libraryIsTheMove(card, A.id, b.poses[part]))) { r.kept.push(part); continue; }
      const params = refP && !cyc ? refP : tgt.params;
      const joints = same ?? solvePart(part, params, J);
      solved.set(textKey(part, A.body[part]), joints);
      J = { ...J, ...joints } as JointPose;
      setCustom(b, part, makeCustomPose(part, joints, `${card.id} ${A.id}`, refP && !cyc ? 'reference' : 'custom'));
      r.replaced.push(part);
      if (refP && !cyc) r.refUsed = true;
    }
    if (B && (bParts.length || circle)) {
      let JB = J;
      const alt: Partial<Record<BodyPart, string>> = {};
      for (const part of [...bParts].sort((x, y) => (x === 'spine' ? -1 : y === 'spine' ? 1 : 0))) {
        // B: the same text's pose, the mirror of A when the text is A's with left/right swapped (the gallop's other
        // side), else solved from B's angles
        const same = (B.joints?.[part] ? pickJoints(part, projectFeasible({ ...JB, ...B.joints[part] } as JointPose)) : undefined) ?? solved.get(textKey(part, B.body[part]));
        const mirror = !same && SELF_MIRROR.includes(part) && isMirrorText(A.body[part], B.body[part]) ? pickJoints(part, mirrorJoints(pickJoints(part, J))) : undefined;
        const tgt = partTargetFromAnswers(part, dist, 'B__');
        if (!same && !mirror && tgt.meanConfidence < MIN_TARGET_CONFIDENCE * 0.5) continue;
        const joints = same ?? mirror ?? solvePart(part, tgt.params, JB);
        solved.set(textKey(part, B.body[part]), joints);
        JB = { ...JB, ...joints } as JointPose;
        const cp = makeCustomPose(part, joints, `${card.id} ${B.id}`, 'custom');
        if (cp.name === b.poses[part]) continue;
        registerCustomPose(cp);
        b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp];
        alt[part] = cp.name;
      }
      if (circle) {
        // the circling arm arrives at the loop's start; cycles.ts drives it through the hold
        setCustom(b, circle.arm, makeCustomPose(circle.arm, overheadCircleArm(circle.arm, 0, circle), `${card.id} ${A.id}`));
        r.replaced.push(circle.arm);
      }
      if (Object.keys(alt).length || circle) {
        const cc = cardCycleFor(card, A.id, B.id);
        const spec: AlternateSpec = normalizeAlternate({ poses: alt, count: cc?.count ?? 4, periodMs: cc?.periodMs ?? 900, bounce: cc?.bounce ?? 0, ...(circle ? { circle } : {}), fromCard: true });
        b.alternate = spec;
        r.cycle = `${A.id} <-> ${B.id}: ${[...Object.keys(alt).map((p) => p.replace('_', ' ')), ...(circle ? [`${circle.arm.replace('_', ' ')} overhead circle (${circle.size})`] : [])].join(' + ')}, ${spec.count}x ${spec.periodMs} ms${spec.bounce ? `, bounce ${spec.bounce}` : ''}`;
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
    // (fast: a decision the guard already checked is not compiled and checked again: the same decision compiles to the
    // same clip; HUMANOID_CHECK_FAST=0 checks every time)
    const memo = checkFastOn() ? new Map<string, string[]>() : undefined;
    const failsOf = (x: SequenceDecision): string[] => {
      const key = memo ? JSON.stringify(x) : '';
      const hit = memo?.get(key);
      if (hit) return hit;
      const f = hardFails(compileWithCustoms(x), x);
      memo?.set(key, f);
      return f;
    };
    const base = failsOf(input);
    for (const r of report) {
      if (!r.replaced.length && !r.cycle && !r.held) continue;
      const solo = { ...input, beats: input.beats.map((x) => (x.beatIndex === r.beat ? out.beats.find((y) => y.beatIndex === r.beat)! : x)) };
      const added = failsOf(solo).filter((x) => !base.includes(x));
      if (added.length) {
        r.reverted = `Tier 1 ${added.join(', ')}`;
        out = { ...out, beats: out.beats.map((x) => (x.beatIndex === r.beat ? clone(input.beats.find((y) => y.beatIndex === r.beat)!) : x)) };
      }
    }
    // together: two staged neighbours can still collide in the transition between them (hands from the shoulders to
    // behind the head through the chest); revert the latest staged beats until the whole clip adds no hard fail
    const live = report.filter((r) => !r.reverted && (r.replaced.length || r.cycle || r.held)).sort((x, y) => y.beat - x.beat);
    for (const r of live) {
      const added = failsOf(out).filter((x) => !base.includes(x));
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
