// Move cards (docs/anchor.md): the canonical description of a named move, written by an LLM ("what does the real
// move look like, in body terms?") or seeded by hand (data/anchor/cards). normalizeCard validates whatever comes back.
import { BODY_PARTS, CIRCLE_SIZES, type BodyPart, type Euler, type JointName, type OverheadCircle } from '../types.js';
import { PART_JOINTS } from '../poses.js';
import { callResponsesJson, type ReasoningEffort, type ResponsesOptions } from '../direct/responses.js';
import { ALT_MAX_BOUNCE, ALT_PERIOD_MS, normalizeCircleShape } from '../cycles.js';
import { slugify } from './catalog.js';
import { MOVE_CLASSES, type CardCycle, type CardDance, type KeyPose, type MoveCard, type MoveClass } from './types.js';
import { GROOVES } from '../anatomy/groove-data.js';

export const CARD_VERSION = 1;
export const CARD_MAX_KEYS = 6;
const TEXT_MAX = 220;

const str = (description: string) => ({ type: 'string', description });
export const CARD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: str('The move\'s common name, e.g. "Gangnam Style".'),
    aliases: { type: 'array', items: { type: 'string' }, description: 'Other names people use for it (0-4).' },
    class: { type: 'string', enum: [...MOVE_CLASSES] },
    summary: str('One or two sentences: the move as a whole, as someone who knows it would describe it.'),
    keyPoses: {
      type: 'array', minItems: 1, maxItems: CARD_MAX_KEYS,
      description: 'The 1-6 key poses that define the move, in body terms (character\'s own left/right).',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          id: str('Short lowercase slug, unique in this card, e.g. "reins", "lasso", "y".'),
          name: str('Short name of the pose.'),
          head: str('Head: direction / tilt / where it looks, or "neutral".'),
          spine: str('Torso: lean, twist, bend (degrees where it matters), or "neutral".'),
          left_arm: str('Left arm: upper arm and forearm direction, elbow bend, hand position relative to the body (e.g. "upper arm straight up beside the ear, elbow straight, palm forward"), or "relaxed at the side".'),
          right_arm: str('Right arm, same precision.'),
          legs: str('Legs and feet: stance width, knee bend, which foot is lifted / forward, weight, or "standing".'),
          summary: str('One sentence describing the whole pose so an illustrator could draw it.'),
        },
        required: ['id', 'name', 'head', 'spine', 'left_arm', 'right_arm', 'legs', 'summary'],
      },
    },
    sequence: { type: 'array', items: { type: 'string' }, description: 'Order of the key poses in one pass of the move (key ids, may repeat).' },
    rhythm: {
      type: 'object', additionalProperties: false,
      properties: {
        bpm: { type: ['number', 'null'], description: 'Typical tempo in beats per minute, null for a held pose.' },
        counts: str('Counts in words, e.g. "8 counts: 4 gallop steps then 4 lasso steps".'),
        repeats: str('What repeats and how often.'),
      },
      required: ['bpm', 'counts', 'repeats'],
    },
    cycles: {
      type: 'array',
      description: 'Rhythmic back-and-forth alternations between two key poses (empty for a held pose).',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          a: str('Key pose id of phase A.'),
          b: str('Key pose id of phase B.'),
          count: { type: 'integer', description: 'A -> B -> A cycles in one pass (1-8).' },
          periodMs: { type: 'number', description: 'Duration of one A -> B -> A cycle in ms (from the bpm: usually two counts).' },
          bounce: { type: 'number', description: 'Knee bounce on each pass in degrees: 0 none, 8 small, 16 big.' },
          note: str('What repeats, in words.'),
          overheadCircle: { type: ['string', 'null'], enum: ['left_arm', 'right_arm', null], description: 'An arm that twirls in a horizontal circle over the head during the cycle (a lasso / helicopter twirl), one loop per cycle; null for none.' },
        },
        required: ['a', 'b', 'count', 'periodMs', 'bounce', 'note', 'overheadCircle'],
      },
    },
    footwork: str('Footwork in words, or "feet planted".'),
    defining: { type: 'array', items: { type: 'string' }, description: '2-5 visible features that make it recognisable, each checkable on a single frame or a short sequence, most important first.' },
    mistakes: { type: 'array', items: { type: 'string' }, description: '2-5 common ways an animation gets it wrong.' },
  },
  required: ['name', 'aliases', 'class', 'summary', 'keyPoses', 'sequence', 'rhythm', 'cycles', 'footwork', 'defining', 'mistakes'],
} as const;

export const CARD_INSTRUCTIONS = [
  'You are a choreographer and movement notation expert. Write the canonical MOVE CARD for a named dance, gesture, celebration or iconic pose: what the REAL, well-known move looks like, precisely enough that an animator who has never seen it could reproduce it on a plain wooden mannequin (no face, no fingers, no props).',
  'Key poses in precise body terms, per body part, using the character\'s own left and right: arm direction (up / forward / out to the side / across the body), elbow bend, hand height and position relative to the head, chest, hips (e.g. "both wrists crossed in front of the chest at chest height, forearms horizontal, held like holding reins"; "right arm straight up, slightly forward, palm forward"). Legs: stance width, knee bend, which foot is lifted. Say "neutral" for a part that does nothing special. Give the FOREARM direction separately from the upper arm (forward, out to the side, up, or across the body toward the other side): crossed wrists need forearms pointing across the body, not straight ahead.',
  'Be faithful to the original (the music video, the sports celebration, the sculpture), not a generic dance. Name the defining features a viewer uses to recognise it, and the common mistakes (e.g. arms folded flat against the chest instead of held forward like reins).',
  'Rhythm: the typical tempo and counts; express any back-and-forth repetition as a cycle between two key poses with a count and period (one A -> B -> A cycle, ms). A held pose has no cycles and bpm null. An arm that twirls over the head during a cycle (a lasso) is an overheadCircle on that cycle, not two key poses for the arm (both key poses then describe the raised arm the same way); a part that does the same thing in both phases gets the SAME text in both key poses.',
  'Keep each text field under 30 words.',
].join('\n\n');

/**
 * Iconic version (docs/gen-bench.md "Iconic actions"): the card writer, a "movement notation expert", described the
 * practitioner's form of a name that also has a popular one (a karate chop as a diagonal knife-hand strike from the ear
 * to the opposite hip, where a viewer pictures the hand coming straight down in front of the body). The note asks for the
 * version a typical viewer pictures and for strokes in viewer-frame directions with their end height. On unless
 * HUMANOID_ICONIC_CARD=0 (read at call time); cards written with it carry iconic: true, and an LLM card without it is
 * written again (anchor.ts).
 */
export const iconicCardOn = (): boolean => process.env.HUMANOID_ICONIC_CARD !== '0';
export const ICONIC_CARD_NOTE =
  'ICONIC VERSION. When the name covers both a popular and a technical form (a martial-arts strike, a sports technique, a ballet step), the card ' +
  'describes the popular one: what a typical viewer pictures and what people mime when they hear the name, not the practitioner\'s technique, unless ' +
  'the prompt asks for the technique (proper form, a style or school). Give every stroke in plain directions as the viewer sees it: where the hand ' +
  'or foot starts, its path (straight down in front of the body, straight forward, out to the side, up overhead) and where it stops, with the end height ' +
  '(head, chest, waist, hips). A downward hand stroke starts high, at or above the head, and comes straight down in front of the body. No cross-body or diagonal paths and no large trunk twist ' +
  'unless that is how the move is commonly pictured.';
/** The card writer's instructions (+ the iconic note when iconicCardOn). */
export const cardInstructions = (): string => (iconicCardOn() ? `${CARD_INSTRUCTIONS}\n\n${ICONIC_CARD_NOTE}` : CARD_INSTRUCTIONS);
/** An LLM card written before the iconic note, while the note is on: written again. Seed cards are never stale. */
export const staleCard = (card: MoveCard): boolean => iconicCardOn() && card.source === 'llm' && !card.iconic;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const text = (x: unknown, d = '') => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX) : d) || d;
const list = (x: unknown, max: number) => (Array.isArray(x) ? x.map((s) => text(s)).filter(Boolean).slice(0, max) : []);

/** A cycle's overhead circle: seed files say circle: { arm, size }, the writer schema overheadCircle: arm | null. */
function circleOf(c: any): OverheadCircle | undefined {
  const arm = c?.circle?.arm ?? c?.overheadCircle;
  if (arm !== 'left_arm' && arm !== 'right_arm') return undefined;
  const size = c?.circle?.size;
  return { arm, ...((CIRCLE_SIZES as readonly string[]).includes(size) ? { size } : {}), ...(c?.circle && typeof c.circle === 'object' ? normalizeCircleShape(c.circle) : {}) };
}

/** Validate a raw card (LLM output or a seed file). Unknown key references are dropped. Pure. */
/** A seed card's reviewed per-part joints (KeyPose.joints): only known parts, their own joints, finite [x, y, z]. */
function reviewedJoints(raw: unknown): KeyPose['joints'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: NonNullable<KeyPose['joints']> = {};
  for (const part of BODY_PARTS) {
    const src = (raw as Record<string, unknown>)[part];
    if (!src || typeof src !== 'object') continue;
    const j: Partial<Record<JointName, Euler>> = {};
    for (const n of PART_JOINTS[part]) {
      const e = (src as Record<string, unknown>)[n];
      if (Array.isArray(e) && e.length === 3 && e.every((x) => typeof x === 'number' && Number.isFinite(x))) j[n] = [e[0], e[1], e[2]];
    }
    if (Object.keys(j).length) out[part] = j;
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizeCard(raw: unknown, fallback: { id?: string; name?: string; source?: MoveCard['source'] } = {}): MoveCard {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const name = text(r.name, fallback.name ?? 'move');
  const seen = new Set<string>();
  const keyPoses: KeyPose[] = (Array.isArray(r.keyPoses) ? r.keyPoses : []).slice(0, CARD_MAX_KEYS).map((k: any, i: number) => {
    let id = slugify(text(k?.id, `k${i + 1}`)).slice(0, 24) || `k${i + 1}`;
    while (seen.has(id)) id = `${id}_${i + 1}`;
    seen.add(id);
    const src = k?.body && typeof k.body === 'object' ? k.body : k;
    const body = Object.fromEntries(BODY_PARTS.map((p) => [p, text(src?.[p], 'neutral')])) as Record<BodyPart, string>;
    const joints = reviewedJoints(k?.joints);
    return { id, name: text(k?.name, id), body, summary: text(k?.summary, text(k?.name, id)), ...(joints && fallback.source !== 'llm' && r.source === 'seed' ? { joints } : {}) };
  });
  const ids = new Set(keyPoses.map((k) => k.id));
  const sequence = (Array.isArray(r.sequence) ? r.sequence : []).map((s: unknown) => slugify(String(s))).filter((s: string) => ids.has(s)).slice(0, 16);
  const cycles: CardCycle[] = (Array.isArray(r.cycles) ? r.cycles : []).flatMap((c: any) => {
    const a = slugify(String(c?.a ?? '')), b = slugify(String(c?.b ?? ''));
    if (!ids.has(a) || !ids.has(b) || a === b) return [];
    const period = Number(c?.periodMs);
    return [{
      a, b,
      count: Math.round(clamp(Number(c?.count) || 4, 1, 8)),
      periodMs: Math.round(clamp(Number.isFinite(period) && period > 0 ? period : 900, ...ALT_PERIOD_MS)),
      bounce: Math.round(clamp(Number(c?.bounce) || 0, 0, ALT_MAX_BOUNCE)),
      note: text(c?.note),
      ...(circleOf(c) ? { circle: circleOf(c)! } : {}),
    }];
  }).slice(0, 4);
  const cls = (MOVE_CLASSES as readonly string[]).includes(r.class) ? (r.class as MoveClass) : 'gesture';
  const bpm = Number(r.rhythm?.bpm);
  return {
    id: fallback.id ?? (r.id ? slugify(String(r.id)) : slugify(name)),
    name,
    aliases: list(r.aliases, 6),
    class: cls,
    summary: text(r.summary, name),
    keyPoses,
    sequence: sequence.length ? sequence : keyPoses.map((k) => k.id),
    rhythm: { bpm: Number.isFinite(bpm) && bpm > 0 ? Math.round(bpm) : null, counts: text(r.rhythm?.counts, 'held'), repeats: text(r.rhythm?.repeats, 'none') },
    cycles,
    footwork: text(r.footwork, 'feet planted'),
    defining: list(r.defining, 6),
    mistakes: list(r.mistakes, 6),
    source: fallback.source ?? (r.source === 'seed' ? 'seed' : 'llm'),
    v: CARD_VERSION,
    ...(typeof r.reviewNote === 'string' && r.reviewNote.trim() ? { reviewNote: r.reviewNote.replace(/\s+/g, ' ').trim().slice(0, 600) } : {}),
    ...(normalizeDance(r.dance, ids) ? { dance: normalizeDance(r.dance, ids)! } : {}),
    ...(r.iconic === true ? { iconic: true } : {}),
  };
}

/** A card's dance block (docs/dance.md), validated and clamped; undefined when absent or empty. */
export function normalizeDance(raw: unknown, ids: Set<string>): CardDance | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, any>;
  const num = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? clamp(x, lo, hi) : undefined);
  const out: CardDance = {};
  const fw = r.footwork;
  if (fw && typeof fw === 'object' && typeof fw.pattern === 'string' && /^[LlRrBb\-\s,|]+$/.test(fw.pattern) && fw.pattern.trim()) {
    const unit = num(fw.unit, 0.25, 4) ?? 1;
    const f: NonNullable<CardDance['footwork']> = { pattern: fw.pattern.trim().slice(0, 64), unit };
    for (const [k, lo, hi] of [['dip', 0, 0.08], ['shift', 0, 0.1], ['lift', 0, 0.14], ['out', 0, 0.08], ['heel', 0, 30], ['hop', 0, 0.06], ['pump', 0, 0.06]] as const) {
      const v = num(fw[k], lo, hi);
      if (v !== undefined) f[k] = v;
    }
    if (fw.heelPop === true) f.heelPop = true;
    if (typeof fw.groove === 'string' && GROOVES[fw.groove]) f.groove = fw.groove;
    if (f.groove && (fw.grooveParts === 'both' || fw.grooveParts === 'bounce' || fw.grooveParts === 'shift')) f.grooveParts = fw.grooveParts;
    out.footwork = f;
  }
  if (r.legs === 'pattern' || r.legs === 'poses') out.legs = r.legs;
  if (r.phaseCounts && typeof r.phaseCounts === 'object') {
    const pc = Object.fromEntries(Object.entries(r.phaseCounts).filter(([k, v]) => ids.has(k) && typeof v === 'number' && Number.isFinite(v)).map(([k, v]) => [k, Math.round(clamp(v as number, 1, 32))]));
    if (Object.keys(pc).length) out.phaseCounts = pc;
  }
  const kc = num(r.keyCounts, 0.5, 16), cc = num(r.cycleCounts, 0.5, 8), oc = num(r.circleCounts, 0.5, 8);
  if (kc !== undefined) out.keyCounts = kc;
  if (cc !== undefined) out.cycleCounts = cc;
  if (oc !== undefined) out.circleCounts = oc;
  const rp = num(r.repeats, 1, 4);
  if (rp !== undefined) out.repeats = Math.round(rp);
  const bw = r.between;
  if (bw && typeof bw === 'object' && typeof bw.key === 'string' && ids.has(bw.key)) {
    out.between = { key: bw.key, counts: Math.round(num(bw.counts, 1, 8) ?? 2) };
    // a rhythmic clap: the open pose's arm joints (finite Euler triples of arm joints) and counts per clap
    const arms = new Set<string>([...PART_JOINTS.left_arm, ...PART_JOINTS.right_arm]);
    const open = bw.open && typeof bw.open === 'object' ? Object.entries(bw.open as Record<string, unknown>).filter(([j, e]) => arms.has(j) && Array.isArray(e) && e.length === 3 && e.every((x) => typeof x === 'number' && Number.isFinite(x))) : [];
    if (open.length) out.between.open = Object.fromEntries(open) as Partial<Record<JointName, Euler>>;
    const every = num(bw.every, 0.5, 4);
    if (every !== undefined) out.between.every = every;
  }
  if (r.ending === 'rest') out.ending = 'rest';
  return Object.keys(out).length ? out : undefined;
}

export const keyPose = (card: MoveCard, id: string | null | undefined) => (id ? card.keyPoses.find((k) => k.id === id) : undefined);

/** Compact text of a card for prompts (writer, reviser, verifier, judge). Pure. */
export function formatCard(card: MoveCard, opts: { mistakes?: boolean } = {}): string {
  const lines = [
    `MOVE CARD: ${card.name}${card.aliases.length ? ` (also: ${card.aliases.join(', ')})` : ''} [${card.class}]`,
    `What it is: ${card.summary}`,
    'Key poses (character\'s own left/right):',
    ...card.keyPoses.map((k) => `- ${k.id} "${k.name}": ${k.summary}\n    head: ${k.body.head} | torso: ${k.body.spine} | left arm: ${k.body.left_arm} | right arm: ${k.body.right_arm} | legs: ${k.body.legs}`),
    `Sequence: ${card.sequence.join(' -> ')}`,
    `Rhythm: ${card.rhythm.bpm ? `${card.rhythm.bpm} BPM; ` : ''}${card.rhythm.counts}; repeats: ${card.rhythm.repeats}`,
    ...(card.cycles.length ? ['Cycles (repeat A <-> B):', ...card.cycles.map((c) => `- ${c.a} <-> ${c.b}: ${c.count} cycles, ${c.periodMs} ms per cycle${c.bounce ? `, knee bounce ${c.bounce} deg` : ''}${c.circle ? `, ${c.circle.arm.replace('_', ' ')} twirls an overhead circle (one loop per cycle)` : ''} (${c.note})`)] : []),
    `Footwork: ${card.footwork}`,
    'Defining features (what makes it recognisable):',
    ...card.defining.map((d) => `- ${d}`),
    ...(opts.mistakes === false ? [] : ['Common mistakes to avoid:', ...card.mistakes.map((m) => `- ${m}`)]),
  ];
  return lines.join('\n');
}

export interface CardWriterOptions extends ResponsesOptions { reasoningEffort?: ReasoningEffort }
export const CARD_MODEL_DEFAULT = 'gpt-6.3-astra';

/** One LLM call: the move card for a named move. `feedback` = the user said the result does not look like the real thing. */
export async function writeCard(moveName: string, prompt: string, opts: CardWriterOptions = {}, extra: { id?: string; feedback?: string; previous?: MoveCard } = {}): Promise<{ card: MoveCard; latencyMs: number; costUsd: number }> {
  const user = [
    `Move: ${JSON.stringify(moveName)}`,
    `The user's prompt: ${JSON.stringify(prompt)}`,
    ...(extra.previous ? ['', 'An earlier card for this move produced animations the user rejected. Earlier card:', formatCard(extra.previous), '', 'Check every key pose against the real move and correct anything inaccurate or vague; make the defining features sharper.'] : []),
    ...(extra.feedback ? [`The user's feedback on the animation: ${JSON.stringify(extra.feedback)}`] : []),
  ].join('\n');
  const r = await callResponsesJson<unknown>(
    { developer: cardInstructions(), user, schemaName: 'move_card', schema: CARD_SCHEMA as unknown as Record<string, unknown> },
    { ...opts, model: opts.model ?? process.env.ANCHOR_CARD_MODEL ?? CARD_MODEL_DEFAULT, reasoningEffort: opts.reasoningEffort ?? 'low', timeoutMs: opts.timeoutMs ?? 90_000 },
    'ANCHOR_CARD_MODEL',
  );
  const card = normalizeCard(r.parsed, { id: extra.id, source: 'llm' });
  return { card: iconicCardOn() ? { ...card, iconic: true } : card, latencyMs: r.latencyMs, costUsd: r.costUsd };
}
