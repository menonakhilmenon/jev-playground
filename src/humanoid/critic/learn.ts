// Learning (docs/critic.md): the actor improves over time.
//   - Per move card: accepted edits are persisted as a refinement sidecar (data/critic/refinements/<card>.json): the
//     refined key-pose joints per part, the dance block (footwork, cycle / circle counts), the dance energy, the lasso
//     size, the secondary-motion setting and the time-free clip ops. The next generation of the move applies it right
//     after card staging, so every fresh seed starts from the refined move.
//   - Per prompt class: edit-type priors in a RecipeBandit (learn/bandit.ts; data/critic/priors.json), updated with
//     1 for an accepted edit type and 0 for a rejected one; the proposers rank candidates with its posterior mean.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RecipeBandit } from '../../learn/bandit.js';
import type { BeatDecision, BodyPart, Euler, JointName, SequenceDecision } from '../types.js';
import { planAnchor, type CardDance, type MoveCard } from '../anchor/types.js';
import { makeCustomPose } from '../custom-pose.js';
import { registerCustomPose } from '../poses.js';
import { decisionClipOps, criticField } from './edits.js';
import type { EditOp } from './types.js';
import type { SecondaryDecision } from '../secondary/params.js';
import type { CircleShape } from '../types.js';
import { PULSE } from '../anatomy/footwork.js';

/** data/critic, or CRITIC_DIR (evaluations write their learning into a scratch store). */
export const CRITIC_DATA_DIR = process.env.CRITIC_DIR || fileURLToPath(new URL('../../../data/critic', import.meta.url));

export interface CardRefinement {
  cardId: string;
  version: 1;
  updatedAt: string;
  /** Refined joints per key pose and part (absolute, feasible). */
  keyPoses: Record<string, Partial<Record<BodyPart, Partial<Record<JointName, Euler>>>>>;
  dance?: CardDance;
  energy?: 'low' | 'medium' | 'high';
  circleSize?: 'small' | 'medium' | 'big';
  /** Overhead-circle shape learned by structural `cycle` edits (radius, height, tilt, carrier, lead). */
  circle?: Omit<CircleShape, 'size'>;
  secondary?: SecondaryDecision;
  /** Clip ops without time windows (they apply to the whole clip). */
  clipOps: EditOp[];
  /** Accepted edits that built it (labels), newest last. */
  history: Array<{ at: string; label: string; gain: number }>;
}

const sameJ = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class CriticStore {
  constructor(readonly dir = CRITIC_DATA_DIR) {}
  refinementPath(cardId: string) { return `${this.dir}/refinements/${cardId.replace(/[^\w-]/g, '_')}.json`; }

  refinement(cardId: string): CardRefinement | undefined {
    const p = this.refinementPath(cardId);
    if (!existsSync(p)) return undefined;
    try { return JSON.parse(readFileSync(p, 'utf8')) as CardRefinement; } catch { return undefined; }
  }

  saveRefinement(r: CardRefinement) {
    const p = this.refinementPath(r.cardId);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.tmp`, JSON.stringify(r, null, 1) + '\n');
    renameSync(`${p}.tmp`, p);
  }

  /** Remove a card's refinement (eval resets). */
  clearRefinement(cardId: string) {
    const p = this.refinementPath(cardId);
    if (existsSync(p)) renameSync(p, `${p}.bak`);
  }

  // ---- edit-type priors (RecipeBandit) ----
  private banditP?: RecipeBandit;
  get priorsPath() { return `${this.dir}/priors.json`; }
  get bandit(): RecipeBandit {
    if (!this.banditP) {
      try { this.banditP = existsSync(this.priorsPath) ? RecipeBandit.fromJSON(JSON.parse(readFileSync(this.priorsPath, 'utf8'))) : new RecipeBandit({ seed: 7 }); } catch { this.banditP = new RecipeBandit({ seed: 7 }); }
    }
    return this.banditP;
  }
  /** Posterior mean of an edit type in a prompt class (0.5 = no evidence). */
  prior(promptClass: string, type: string): number {
    const p = this.bandit.posterior(promptClass, type);
    return p.n ? p.mean : 0.5;
  }
  updatePrior(promptClass: string, type: string, reward: number) { this.bandit.update(promptClass, type, reward); }
  savePriors() {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${this.priorsPath}.tmp`, JSON.stringify(this.bandit.toJSON()));
    renameSync(`${this.priorsPath}.tmp`, this.priorsPath);
  }
}

/** Prompt class for the priors: the move class of an anchored card, else a coarse acting category. */
export function promptClass(d: SequenceDecision): string {
  const a = planAnchor(d.plan);
  if (a) return `move:${a.card.class}`;
  const p = d.prompt.toLowerCase();
  if (d.beats.some((b) => b.dance?.bpm) || /\bdanc/.test(p)) return 'act:dance';
  if (/\b(walk|march|run|step|pace)/.test(p)) return 'act:locomotion';
  if (/\b(wave|point|gesture|raise|clap|salute|shrug)/.test(p)) return 'act:gesture';
  return 'act:whole_body';
}

/** Snapshot of what the loop changed on an anchored decision (vs the card as it was staged) = the refinement. */
export function refinementFrom(base: SequenceDecision, final: SequenceDecision, prev: CardRefinement | undefined, accepted: Array<{ label: string; gain: number }>): CardRefinement | undefined {
  const a0 = planAnchor(base.plan), a1 = planAnchor(final.plan);
  if (!a0 || !a1 || a0.card.id !== a1.card.id) return undefined;
  const r: CardRefinement = prev ? JSON.parse(JSON.stringify(prev)) : { cardId: a1.card.id, version: 1, updatedAt: '', keyPoses: {}, clipOps: [], history: [] };
  for (const k of a1.card.keyPoses) {
    const k0 = a0.card.keyPoses.find((x) => x.id === k.id);
    for (const [part, j] of Object.entries(k.joints ?? {})) if (!sameJ(j, k0?.joints?.[part as BodyPart])) (r.keyPoses[k.id] ??= {})[part as BodyPart] = j;
  }
  if (!sameJ(a0.card.dance, a1.card.dance) && a1.card.dance) {
    // only what changed: a footwork field the loop did not touch keeps following the card (the card can be fixed later)
    const fw0 = (a0.card.dance?.footwork ?? {}) as Record<string, unknown>, fw1 = (a1.card.dance.footwork ?? {}) as Record<string, unknown>;
    const fwDiff = Object.fromEntries(Object.entries(fw1).filter(([k, v]) => !sameJ(v, fw0[k])));
    const { footwork: _f, ...rest1 } = a1.card.dance;
    const { footwork: _g, ...rest0 } = a0.card.dance ?? {};
    const restDiff = Object.fromEntries(Object.entries(rest1).filter(([k, v]) => !sameJ(v, (rest0 as Record<string, unknown>)[k])));
    const prevFw = r.dance?.footwork as Record<string, unknown> | undefined;
    r.dance = { ...(r.dance ?? {}), ...restDiff, ...(Object.keys(fwDiff).length ? { footwork: { ...(prevFw ?? {}), ...fwDiff } as CardDance['footwork'] } : {}) };
  }
  const circ1 = final.beats.find((b) => b.alternate?.circle)?.alternate?.circle, circ0 = base.beats.find((b) => b.alternate?.circle)?.alternate?.circle;
  if (circ1) {
    const sh = Object.fromEntries((['radius', 'height', 'tilt', 'carrier', 'lead'] as const).filter((k) => circ1[k] !== undefined && !sameJ(circ1[k], circ0?.[k])).map((k) => [k, circ1[k]]));
    if (Object.keys(sh).length) r.circle = { ...(r.circle ?? {}), ...sh };
  }
  const en = final.beats.find((b) => b.dance?.energy)?.dance?.energy, en0 = base.beats.find((b) => b.dance?.energy)?.dance?.energy;
  if (en && en !== en0) r.energy = en;
  const cs = final.beats.find((b) => b.alternate?.circle)?.alternate?.circle?.size, cs0 = base.beats.find((b) => b.alternate?.circle)?.alternate?.circle?.size;
  if (cs && cs !== cs0) r.circleSize = cs;
  if (final.secondary && !sameJ(final.secondary, base.secondary)) r.secondary = final.secondary;
  const newOps = decisionClipOps(final).slice(decisionClipOps(base).length).map((op) => {
    const { t0: _a, t1: _b, ...rest } = op as EditOp & { t0?: number; t1?: number };
    return rest as EditOp;
  }).filter((op) => op.op !== 'via' && op.op !== 'shift');
  r.clipOps = [...r.clipOps, ...newOps].slice(-8);
  r.history = [...r.history, ...accepted.map((x) => ({ at: new Date().toISOString(), ...x }))].slice(-40);
  r.updatedAt = new Date().toISOString();
  const empty = !Object.keys(r.keyPoses).length && !r.dance && !r.energy && !r.circleSize && !r.circle && !r.secondary && !r.clipOps.length;
  return empty ? undefined : r;
}

function setStaged(b: BeatDecision, side: 'A' | 'B', part: BodyPart, joints: Partial<Record<JointName, Euler>>, label: string) {
  const cp = makeCustomPose(part, joints, label, 'custom');
  registerCustomPose(cp);
  b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp];
  if (side === 'A') b.poses[part] = cp.name;
  else if (b.alternate) b.alternate.poses = { ...b.alternate.poses, [part]: cp.name };
}

/** Apply a card refinement to a staged, anchored decision (a copy). Returns what was applied (labels). */
export function applyRefinement(d0: SequenceDecision, r: CardRefinement | undefined): { decision: SequenceDecision; applied: string[] } {
  const anchor = planAnchor(d0.plan);
  if (!r || !anchor || anchor.card.id !== r.cardId) return { decision: d0, applied: [] };
  const d: SequenceDecision = JSON.parse(JSON.stringify(d0));
  const a = planAnchor(d.plan)!;
  const card: MoveCard = a.card;
  const applied: string[] = [];
  for (const [key, parts] of Object.entries(r.keyPoses)) {
    const kp = card.keyPoses.find((k) => k.id === key);
    if (!kp) continue;
    for (const [part, joints] of Object.entries(parts)) {
      kp.joints = { ...(kp.joints ?? {}), [part]: joints };
      for (const b of d.beats) {
        const ba = a.beats[b.beatIndex];
        if (!ba) continue;
        if (ba.key === key && b.alternate?.circle?.arm !== part) setStaged(b, 'A', part as BodyPart, joints!, `${card.id} ${key}`);
        if (ba.cycle === key && b.alternate && b.alternate.circle?.arm !== part) setStaged(b, 'B', part as BodyPart, joints!, `${card.id} ${key}`);
      }
      applied.push(`${key} ${part}`);
    }
  }
  if (r.dance) {
    // field by field: footwork keys the refinement does not name keep the card's values
    const fw = r.dance.footwork ? { ...(card.dance?.footwork ?? PULSE), ...r.dance.footwork } as CardDance['footwork'] : card.dance?.footwork;
    card.dance = { ...(card.dance ?? {}), ...r.dance, ...(fw ? { footwork: fw } : {}) };
    applied.push('dance block');
  }
  if (r.circle) {
    for (const b of d.beats) if (b.alternate?.circle) b.alternate.circle = { ...b.alternate.circle, ...r.circle };
    for (const cy of card.cycles) if (cy.circle) cy.circle = { ...cy.circle, ...r.circle };
    applied.push('circle shape');
  }
  if (r.energy) for (const b of d.beats) if (a.beats[b.beatIndex]?.key) { b.dance = { ...(b.dance ?? {}), energy: r.energy }; }
  if (r.energy) applied.push(`energy ${r.energy}`);
  if (r.circleSize) for (const b of d.beats) if (b.alternate?.circle) b.alternate.circle = { ...b.alternate.circle, size: r.circleSize };
  if (r.circleSize) applied.push(`circle ${r.circleSize}`);
  if (r.secondary) { d.secondary = { ...(d.secondary ?? {}), ...r.secondary }; applied.push('secondary'); }
  if (r.clipOps.length) { criticField(d).clipOps = [...r.clipOps]; applied.push(`${r.clipOps.length} clip ops`); }
  return { decision: d, applied };
}
