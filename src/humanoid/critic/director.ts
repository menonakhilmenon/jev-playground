// Proposers (docs/critic.md):
//   - LLM director (quality mode, gpt-6.3-astra): merges the critiques of every critic, resolves conflicts (e.g. the
//     card says "wide straddle" while the dance statistics say the stance is wider than real dancers stand), and
//     proposes a ranked list of concrete edits in the typed edit space;
//   - rule proposer (fast mode, no LLM): turns each critique into candidate edits (the motion critic's own
//     suggestions, plus part / keyword rules), ranked by severity x confidence x the learned edit-type prior.
import { CIRCLE_CARRIERS, type CircleCarrier, type SequenceDecision, type HumanoidClip } from '../types.js';
import { planAnchor } from '../anchor/types.js';
import { callResponsesJson } from '../direct/responses.js';
import { ARM_PARAMS, HEAD_PARAMS, SECONDARY_KNOBS, SPINE_PARAMS, type Critique, type EditOp, type EditProposal, type PoseParamName, type SecondaryKnob } from './types.js';
import { clampOp, describeOp, keyPoseJoints } from './edits.js';
import { structureOf, type Structure } from './structure.js';
import { handPlacementOf } from '../anatomy/reach.js';
import { circleGeometry } from '../cycles.js';
import type { CompiledClip } from '../compile.js';
import { gridOf } from './context.js';
import type { MotionCritique } from './motion.js';

/** Edit-type key for the learned priors ("pose:left_arm:upper_raise:+"). */
export function editType(op: EditOp): string {
  switch (op.op) {
    case 'pose': return `pose:${op.part}:${op.param}:${op.delta >= 0 ? '+' : '-'}`;
    case 'legs': return `legs:${op.width !== undefined ? (op.width >= 1 ? 'wider' : 'narrower') : ''}${op.depth ? (op.depth > 0 ? 'lower' : 'higher') : ''}${op.turnout ? 'turnout' : ''}`;
    case 'footwork': return `footwork:${Object.entries(op).filter(([k]) => k !== 'op').map(([k, v]) => `${k}${k === 'heel' ? ((v as number) > 0 ? '+' : '-') : (v as number) >= 1 ? '+' : '-'}`).join(',')}`;
    case 'energy': return `energy:${op.level}`;
    case 'circle': return `circle:${op.size ?? ''}${op.counts ?? ''}`;
    case 'timing': return op.cycleCounts ? `timing:cycle${op.cycleCounts}` : `timing:beat${(op.moveScale ?? 1) >= 1 ? '+' : '-'}`;
    case 'lag': return `lag:${op.part}:${op.ms >= 0 ? '+' : '-'}`;
    case 'amplitude': return `amplitude:${op.part}:${op.scale >= 1 ? '+' : '-'}`;
    case 'sharpness': return `sharpness:${op.part}:${op.amount >= 0 ? '+' : '-'}`;
    case 'via': return `via:${op.part}:${op.param}`;
    case 'shift': return `shift:${op.ms >= 0 ? '+' : '-'}`;
    case 'secondary': return `secondary:${op.knob}`;
    case 'keypose': return `keypose:${op.part}`;
    case 'reach': return `reach:${op.arm}:${op.fwd !== undefined ? 'fwd' : ''}${op.height !== undefined ? 'height' : ''}${op.side !== undefined ? 'side' : ''}`;
    case 'cycle': return `cycle:${op.radius !== undefined ? 'radius' : ''}${op.carrier ? `:${op.carrier}` : ''}${op.height !== undefined ? ':height' : ''}${op.tilt !== undefined ? ':tilt' : ''}${op.lead !== undefined ? ':lead' : ''}`;
    case 'gallop': return `gallop:${['dip', 'hop', 'lift', 'pump', 'pattern'].filter((k) => (op as Record<string, unknown>)[k] !== undefined).join(',')}`;
  }
}

/** The same edit at `f` times the step (line search over magnitude: small steps drown in critic noise). */
export function scaleOp(op: EditOp, f: number): EditOp {
  const s1 = (x: number | undefined) => (x === undefined ? undefined : 1 + (x - 1) * f);
  switch (op.op) {
    case 'pose': return { ...op, delta: op.delta * f };
    case 'legs': return { ...op, ...(op.width !== undefined ? { width: s1(op.width)! } : {}), ...(op.depth !== undefined ? { depth: op.depth * f } : {}), ...(op.turnout !== undefined ? { turnout: op.turnout * f } : {}) };
    case 'footwork': return { op: 'footwork', ...(op.dip !== undefined ? { dip: s1(op.dip)! } : {}), ...(op.lift !== undefined ? { lift: s1(op.lift)! } : {}), ...(op.shift !== undefined ? { shift: s1(op.shift)! } : {}), ...(op.heel !== undefined ? { heel: op.heel * f } : {}) };
    case 'lag': return { ...op, ms: op.ms * f };
    case 'amplitude': return { ...op, scale: s1(op.scale)! };
    case 'sharpness': return { ...op, amount: op.amount * f };
    case 'via': return { ...op, delta: op.delta * f };
    case 'shift': return { ...op, ms: op.ms * f };
    default: return op;
  }
}
const SCALABLE = new Set(['pose', 'legs', 'footwork', 'lag', 'amplitude', 'sharpness', 'via', 'shift']);

const describe = (ops: EditOp[]) => ops.map(describeOp).join('; ');
let seq = 0;
const pid = () => `e${(++seq).toString(36)}`;

// ---------------- rule proposer ----------------

/** Card key poses that are on screen during [t0, t1] (from the moments). */
function keysIn(moments: Array<{ t: number; key?: string }>, t0: number, t1: number): string[] {
  return [...new Set(moments.filter((m) => m.key && m.t >= t0 - 200 && m.t <= t1 + 200).map((m) => m.key!))];
}

export function ruleProposals(d: SequenceDecision, clip: HumanoidClip, critiques: Critique[], moments: Array<{ t: number; key?: string; beat: number }>, prior: (type: string) => number, tried: Set<string>): EditProposal[] {
  const anchor = planAnchor(d.plan);
  const grid = gridOf(clip);
  const scope = grid ? 'dance' : 'acting';
  const out: EditProposal[] = [];
  const add = (ops: EditOp[], c: Critique, source: EditProposal['source'] = 'rules') => {
    const o = ops.map(clampOp);
    const label = describe(o);
    if (!o.length || tried.has(label) || out.some((p) => p.label === label)) return;
    const pr = o.reduce((a, x) => a * prior(editType(x)), 1) ** (1 / o.length);
    out.push({ id: pid(), ops: o, label, prior: c.severity * (0.4 + 0.6 * c.confidence) * pr, answers: [c.ref ?? c.issue.slice(0, 40)], source });
  };
  for (const c of critiques) {
    const sugg = (c as MotionCritique).suggest;
    if (sugg?.length) {
      for (const s of sugg) {
        add([s], c);
        // strongly off the reference (|z| large): also the double step
        if (SCALABLE.has(s.op) && c.severity >= 0.7) add([scaleOp(s, 2)], { ...c, severity: c.severity * 0.95 });
      }
      continue;
    }
    const keys = anchor ? keysIn(moments, c.t0, c.t1) : [];
    const beats = [...new Set(moments.filter((m) => m.t >= c.t0 - 200 && m.t <= c.t1 + 200).map((m) => m.beat))];
    const target = (k?: string) => (k ? { key: k } : beats.length ? { beat: beats[0] } : anchor ? { key: '*' } : { beat: d.beats[0]?.beatIndex ?? 0 });
    const t = c.direction.toLowerCase() + ' ' + c.issue.toLowerCase();
    const win = { t0: c.t0, t1: c.t1 };
    switch (c.part) {
      case 'left_arm': case 'right_arm': {
        const tg = target(keys[0]);
        const down = /\b(lower|drop|down|below|too high)\b/.test(t), up = /\b(raise|higher|above|up|overhead|lift)\b/.test(t);
        const out_ = /\b(out|away|wider|forward|project)\b/.test(t);
        if (up || !down) add([{ op: 'pose', target: tg, part: c.part, param: 'upper_raise', delta: 12 }], c);
        if (down || !up) add([{ op: 'pose', target: tg, part: c.part, param: 'upper_raise', delta: -12 }], c);
        add([{ op: 'pose', target: tg, part: c.part, param: 'fore_raise', delta: out_ || up ? 15 : -15 }], c);
        if (/\b(path|swing|sweep|wave)\b/.test(t)) add([{ op: 'amplitude', part: c.part, scale: 0.8, ...win }], c);
        break;
      }
      case 'whole': {
        if (/\b(wrist|hand|arm|rein)/.test(t) && anchor) {
          for (const k of keys.slice(0, 1)) for (const part of ['left_arm', 'right_arm'] as const) add([{ op: 'pose', target: { key: k }, part, param: 'fore_raise', delta: 12 }], c);
          add(keys.length ? keys.slice(0, 1).flatMap((k) => (['left_arm', 'right_arm'] as const).map((part) => ({ op: 'pose' as const, target: { key: k }, part, param: 'upper_raise' as const, delta: 12 }))) : [], c);
        }
        if (/\b(stiff|rigid|mechanical|robot|lockstep|together|puppet)\b/.test(t)) {
          add([{ op: 'secondary', scope, knob: 'inertia', value: 1.5 }], c);
          add([{ op: 'lag', part: 'head', ms: 60, ...win }], c);
        }
        if (/\b(natural|awkward|exaggerat|deep|wide|squat)\b/.test(t) && anchor) add([{ op: 'legs', target: { key: '*' }, width: 0.88, depth: -0.04 }], c);
        if (/\b(recogni|real)\b/.test(t) && grid) add([{ op: 'footwork', dip: 1.4 }], c);
        break;
      }
      case 'legs': {
        const tg = anchor ? { key: '*' } : target();
        if (/\b(narrow|too wide|closer)\b/.test(t)) add([{ op: 'legs', target: tg, width: 0.85 }], c);
        else if (/\b(wide|wider|straddle|apart)\b/.test(t)) add([{ op: 'legs', target: tg, width: 1.12 }], c);
        if (/\b(taller|too deep|higher|less bend|straighter)\b/.test(t)) add([{ op: 'legs', target: tg, depth: -0.05 }], c);
        else if (/\b(bend|low|squat|deeper|sit)\b/.test(t)) add([{ op: 'legs', target: tg, depth: 0.04 }], c);
        if (grid) {
          if (/\b(bounce|groove|pulse|rhythm)\b/.test(t)) add([{ op: 'footwork', dip: 1.5 }], c);
          if (/\b(lift|hop|step|gallop|foot)\b/.test(t)) add([{ op: 'footwork', lift: 1.4 }], c);
          if (/\b(weight|side to side|shift)\b/.test(t)) add([{ op: 'footwork', shift: 1.4 }], c);
        }
        if (!out.length) add([{ op: 'legs', target: tg, width: 0.9, depth: -0.03 }], c);
        break;
      }
      case 'spine': {
        const tg = target(keys[0]);
        if (/\b(forward|lean in|hunch)\b/.test(t)) add([{ op: 'pose', target: anchor ? { key: '*' } : tg, part: 'spine', param: 'lean', delta: /\b(too|less|upright)\b/.test(t) ? -6 : 6 }], c);
        add([{ op: 'amplitude', part: 'spine', scale: 1.35, ...win }], c);
        add([{ op: 'secondary', scope, knob: 'bounceCoupling', value: 1.8 }], c);
        break;
      }
      case 'head': {
        add([{ op: 'secondary', scope, knob: 'headLag', value: 1.1 }], c);
        add([{ op: 'amplitude', part: 'head', scale: 1.4, ...win }], c);
        add([{ op: 'lag', part: 'head', ms: 60, ...win }], c);
        break;
      }
      case 'timing': {
        add([{ op: 'sharpness', part: 'upper', amount: /\b(soft|smooth|jerk|snappy)\b/.test(t) ? -0.4 : 0.6, ...win }], c);
        if (grid) add([{ op: 'footwork', dip: 1.4 }], c);
        break;
      }
    }
  }
  out.push(...structuralProposals(d, clip, critiques, moments, prior, tried, out));
  return out.sort((a, b) => b.prior - a.prior);
}

/** Hands closer than this to the belly surface (m) read as "folded against the chest" when a critique asks for forward. */
export const HANDS_TUCKED = 0.2;
/** Torso half depth at the belly (m): hand placements are measured from the centreline. */
const BELLY = 0.09;
/** A loop with a smaller hand-path radius (m) reads as a fist pump, not a circle. */
export const LOOP_INVISIBLE = 0.13;
/** Pelvis bounce (m, p95 - p5) under which a critique asking for bounce / hop gets a structural gallop edit. */
export const BOUNCE_SMALL = 0.06;
/**
 * The holding hand of a circle phase (the hand that is not circling, on the rein): its low point (p5 of the wrist
 * height above the hips joint, m) under this reads as hanging at the hip.
 */
export const HOLD_LOW = 0.2;
/** A lone holding hand sits this much (m) above the paired cycle-phase hands, so it reads at the belly / lower chest. */
export const HOLD_LIFT = 0.045;
/** A holding hand whose world height correlates with the pelvis under this hangs still while the body bounces. */
export const HOLD_FOLLOW = 0.3;

/**
 * Structural candidates (docs/structural.md), from what the critiques say AND what the clip measures (no move names):
 *   hands asked to go forward / away from the chest while they measure tucked -> reach (both hands, each key in view);
 *   a circle / loop / lasso critique while the loop measures under LOOP_INVISIBLE -> cycle radius (+ a carrier variant);
 *   bounce / hop / gallop critiques while the pelvis bounce measures small -> gallop (hop + dip, and a lift variant);
 *   a hand / rein critique while the circle phase's holding hand (structure.ts offHand) measures low, tucked or
 *   behind the cycle-phase hands -> reach for that hand on the circle cycle's keys (to the cycle-phase hands'
 *   forward distance, HOLD_LIFT higher, at the midline; and a variant at their height), or, when it is placed well
 *   but hangs still while the body bounces, a gallop pump.
 */
export function structuralProposals(d: SequenceDecision, clip: HumanoidClip, critiques: Critique[], moments: Array<{ t: number; key?: string; beat: number }>, prior: (type: string) => number, tried: Set<string>, already: EditProposal[] = []): EditProposal[] {
  const anchor = planAnchor(d.plan);
  const st = clipStructure(d, clip);
  const out: EditProposal[] = [];
  const add = (ops: EditOp[], c: Critique, boost = 1) => {
    const o = ops.map(clampOp);
    const label = describe(o);
    if (!o.length || tried.has(label) || out.some((p) => p.label === label) || already.some((p) => p.label === label)) return;
    const pr = o.reduce((a, x) => a * prior(editType(x)), 1) ** (1 / o.length);
    out.push({ id: pid(), ops: o, label, prior: c.severity * (0.4 + 0.6 * c.confidence) * pr * boost, answers: [c.ref ?? c.issue.slice(0, 40)], source: 'rules' });
  };
  const circ = d.beats.find((b) => b.alternate?.circle)?.alternate?.circle;
  for (const c of critiques) {
    const t = `${c.direction} ${c.issue}`.toLowerCase();
    const handWords = /\b(wrist|wrists|hand|hands|arm|arms|forearm|forearms|rein|reins|elbow)/.test(t) || c.part === 'left_arm' || c.part === 'right_arm';
    // hand placement
    if (handWords && /\b(forward|away from|in front|project|out from|extend|tucked|folded|against the (chest|body|torso)|close to the (chest|body|torso)|too close)/.test(t) && anchor) {
      const keys = [...new Set(moments.filter((m) => m.key && m.t >= c.t0 - 200 && m.t <= c.t1 + 200).map((m) => m.key!))];
      const holdKeys = st?.offHand ? anchor.card.cycles.filter((x) => x.circle).flatMap((x) => [x.a, x.b]) : [];
      for (const key of keys.filter((k) => !holdKeys.includes(k)).slice(0, 2)) { // circle-phase keys: the holding-hand rule below
        const j = keyPoseJoints(d, key);
        if (!j) continue;
        const arms = (['left_arm', 'right_arm'] as const).filter((a) => !(circ && circ.arm === a && /lasso|circle|twirl|overhead/i.test(anchor.card.keyPoses.find((k) => k.id === key)?.body[a] ?? '')));
        const hs = arms.map((a) => handPlacementOf(j, a)).filter((h) => h.height < 0.45);
        if (!hs.length) continue;
        const fwd = Math.max(...hs.map((h) => h.fwd));
        if (fwd - BELLY > HANDS_TUCKED) continue; // already held away from the body
        const crossed = hs.every((h) => h.side < 0);
        const both = arms.length === 2 && hs.length === 2;
        const h0 = hs.reduce((a, h) => a + h.height, 0) / hs.length;
        const lower = /\b(lower|navel|belly|waist|droop|down)\b/.test(t) ? -0.04 : /\b(higher|raise|chest height|up)\b/.test(t) ? 0.04 : 0;
        // the key and its cycle partner (the other phase of the same A <-> B cycle) move together
        const cy = anchor.card.cycles.find((x) => x.a === key || x.b === key);
        const tks = cy ? [cy.a, cy.b] : [key];
        const arm = both ? 'both' as const : arms[0];
        add(tks.map((k) => ({ op: 'reach' as const, target: { key: k }, arm, fwd: Math.min(0.42, fwd + 0.1), ...(lower ? { height: h0 + lower } : {}), ...(crossed ? { side: -0.04 } : {}) })), c, 1.2);
        add(tks.map((k) => ({ op: 'reach' as const, target: { key: k }, arm, fwd: Math.min(0.42, fwd + 0.06) })), c, 1.05);
      }
    }
    // loop shape
    if (circ && /\b(circle|circling|loop|lasso|twirl|swirl|rotat|round|fist pump|pumping)/.test(t) && (!st?.lasso || st.lasso.radius < LOOP_INVISIBLE)) {
      const g = circleGeometry(circ);
      add([{ op: 'cycle', radius: Math.max(0.17, g.radius + 0.06) }], c, 1.2);
      add([{ op: 'cycle', radius: Math.max(0.15, g.radius + 0.04), carrier: circ.carrier === 'shoulder' ? 'mixed' : 'shoulder' }], c, 1.05);
    }
    // the holding hand of a circle phase (measured: low, tucked, or behind the cycle-phase hands)
    const oh = st?.offHand;
    if (oh && anchor && handWords && /\b(low|lower|hang|hangs|hanging|hip|hips|drop|drops|droop|dangl\w*|limp|rein|reins|hold|holding|other hand|off hand|free hand|forward|in front|belly|chest|bob|bounce)/.test(t)) {
      const ref = st.reins;
      const fwd = Math.min(0.42, Math.max(oh.fwd, ref?.fwd ?? 0.3));
      const misplaced = oh.low < HOLD_LOW || oh.front < HANDS_TUCKED || (!!ref && oh.fwd < ref.fwd - 0.06);
      const cy = anchor.card.cycles.find((x) => x.circle);
      const tks = cy ? [cy.a, cy.b] : [...new Set(moments.filter((m) => m.key && d.beats.find((b) => b.beatIndex === m.beat)?.alternate?.circle).map((m) => m.key!))];
      if (misplaced && tks.length) {
        const h0 = Math.max(0.2, ref?.height ?? 0.22);
        add(tks.map((k) => ({ op: 'reach' as const, target: { key: k }, arm: oh.arm, fwd, height: h0 + HOLD_LIFT, side: 0 })), c, 1.2);
        add(tks.map((k) => ({ op: 'reach' as const, target: { key: k }, arm: oh.arm, fwd, height: h0 + 0.02 })), c, 1.05);
      } else if (!misplaced && oh.follow < HOLD_FOLLOW && anchor.card.dance?.footwork && /\b(bob|bounce|bouncing|still|frozen|stiff|rigid|hang|hangs|hanging)/.test(t)) {
        add([{ op: 'gallop', pump: Math.min(0.06, (anchor.card.dance.footwork.pump ?? 0) + 0.015) }], c, 1.05);
      }
    }
    // bounce / gallop
    const fw = anchor?.card.dance?.footwork;
    if (fw && gridOf(clip) && /\b(bounce|bouncy|bouncing|hop|hopping|gallop|galloping|spring|springy|skip|vertical|knee lift|lift)/.test(t) && (!st || st.gallop.pelvisAmp < BOUNCE_SMALL)) {
      add([{ op: 'gallop', hop: (fw.hop ?? 0) + 0.02, dip: (fw.dip ?? 0.02) * 1.2 }], c, 1.15);
      add([{ op: 'gallop', lift: Math.max(0.08, (fw.lift ?? 0) + 0.03), hop: (fw.hop ?? 0) + 0.01 }], c, 1.0);
    }
  }
  return out;
}

// ---------------- LLM director ----------------

const OPS = ['pose', 'legs', 'footwork', 'energy', 'circle', 'timing', 'lag', 'amplitude', 'sharpness', 'via', 'shift', 'secondary', 'keypose', 'reach', 'cycle', 'gallop'] as const;
const PARTS = ['head', 'spine', 'left_arm', 'right_arm', 'legs', 'upper', 'both', ''] as const;
const PARAMS = [...ARM_PARAMS, ...SPINE_PARAMS, ...HEAD_PARAMS, 'dip', 'lift', 'shift', 'heel', 'hop', 'pump', 'pattern', 'low', 'medium', 'high', 'small', 'big', ...SECONDARY_KNOBS, ...CIRCLE_CARRIERS, ''] as const;

export const DIRECTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    diagnosis: { type: 'string', description: 'Two or three sentences: what makes it look wrong, which critiques agree, and how conflicts are resolved (say which critic you trust and why).' },
    proposals: {
      type: 'array',
      description: 'Up to 5 alternative proposals, best first. Each proposal is 1-3 small edits applied together.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          why: { type: 'string' },
          answers: { type: 'array', items: { type: 'integer' }, description: 'Indices of the critiques it addresses.' },
          edits: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                op: { type: 'string', enum: [...OPS] },
                key: { type: 'string', description: "Card key pose id, '*' for every key pose, or '' (pose / legs ops on a card move)." },
                beat: { type: 'integer', description: 'Beat index (0-based) for pose / legs / timing ops without a card, else -1.' },
                part: { type: 'string', enum: [...PARTS] },
                param: { type: 'string', enum: [...PARAMS] },
                text: { type: 'string', description: "gallop + param pattern: the footwork tokens (e.g. 'L l R r'), else ''." },
                value: { type: 'number' },
                value2: { type: 'number' },
                value3: { type: 'number' },
                t0_s: { type: 'number', description: '-1 = whole clip' },
                t1_s: { type: 'number', description: '-1 = whole clip' },
              },
              required: ['op', 'key', 'beat', 'part', 'param', 'text', 'value', 'value2', 'value3', 't0_s', 't1_s'],
            },
          },
        },
        required: ['why', 'answers', 'edits'],
      },
    },
  },
  required: ['diagnosis', 'proposals'],
};

export const EDIT_SPACE_DOC = [
  'EDIT SPACE (each edit is small; the loop composes them over rounds):',
  "- pose: key (card key id or '*') or beat; part left_arm|right_arm (param upper_raise = raise the upper arm, upper_out = swing it out to its side (negative = across), fore_raise = raise the forearm, fore_out = turn the forearm out), spine (lean = forward, side = toward the right, twist = toward the left), head (pitch = down, yaw = left); value = degrees (-25..25).",
  "- legs: key or '*' or beat; value = stance width scale (0.7..1.3, 1 = unchanged), value2 = pelvis depth in metres (+ = lower / deeper knees, - = taller; max 0.12), value3 = foot turn-out degrees.",
  '- footwork (dance only): param dip (bounce depth) | lift (free-foot lift) | shift (side-to-side weight shift): value = scale (0.5..2); param heel: value = degrees added to the heel raise.',
  '- energy (dance): param low|medium|high (accent size: chest pops, head bobs, dips).',
  '- circle (lasso): param small|medium|big for the loop size and/or value = counts per loop (1, 2 or 4; 0 = unchanged).',
  '- timing: dance: value = counts per A-B-A cycle (1, 2 or 4); acting: beat, value = move-time scale, value2 = hold-time scale (0.7..1.4).',
  '- lag: part head|spine|left_arm|right_arm, value = ms (+ = follows later; -160..160), t0_s/t1_s window.',
  '- amplitude: part, value = scale of the part motion around its local mean (0.6..1.6), window.',
  '- sharpness (dance): part head|spine|left_arm|right_arm|upper, value = -0.6 (softer) .. 1.5 (sharper hits that land on the count and hold), window.',
  '- via: part left_arm|right_arm, param an arm param, value = degrees at the via moment, value2 = time (s), value3 = width (ms): bends the arm path around that moment.',
  '- shift: value = ms (whole body later / earlier against the count), window.',
  '- secondary (follow-through springs): param inertia|bounceCoupling|counterRotation|headLag|armMomentum (0..2.5), lag (0..120 ms), accentPop (0..8 deg), preset (value 0..3 = off, subtle, natural, dancer).',
  'STRUCTURAL EDITS (change what the move is when nudges cannot fix it: hands in the wrong place, a loop nobody can see, a bounce too small to read; absolute targets, see CURRENT STRUCTURE for the values now):',
  "- keypose: key (card key id or '*') or beat; part left_arm|right_arm|spine|head; param one semantic param (as in pose); value = its ABSOLUTE target in degrees. Several keypose edits on the same key and part are one rewrite.",
  "- reach (hand placement by IK): key or '*' or beat; part left_arm|right_arm|both; value = wrist distance in front of the torso centreline (m, 0.12..0.5; the belly surface is ~0.09 in front of it), value2 = wrist height above the hips joint (m; navel ~0.12, lower chest ~0.28, shoulders ~0.48), value3 = sideways toward the hand's own side (m; negative = crossed past the midline, e.g. -0.04 for crossed wrists); 0 = keep. The hand that holds while the other circles (a rein) is placed on the circle cycle's keys.",
  '- cycle (overhead circle / lasso shape): value = hand-path radius (m, 0.04..0.26; a loop under ~0.12 reads as a fist pump), value2 = loop centre above the shoulder (m, 0.3..0.5, 0 = keep), value3 = plane tilt (deg, -30..30), param shoulder|mixed|forearm = which joints carry it (or ""); t0_s = phase offset (0..1 of a loop, -1 = keep).',
  '- gallop (dance footwork shape): param dip (pelvis drop on each step, m 0..0.08) | hop (spring above the stance between steps, m 0..0.06) | lift (free-foot lift, m 0..0.14) | pump (hands bob with the bounce, m 0..0.06): value = absolute metres; or param pattern with text = the footwork tokens (L/R = weight on that foot, upper case accented, B both, - rest).',
  'Unused fields: key "", beat -1, part "", param "", text "", value/value2/value3 0, t0_s/t1_s -1.',
].join('\n');

type FlatEdit = { op: (typeof OPS)[number]; key: string; beat: number; part: string; param: string; text?: string; value: number; value2: number; value3: number; t0_s: number; t1_s: number };

/** Map one flat edit (the director's schema) to a typed op; undefined when it does not make sense. */
export function fromFlat(e: FlatEdit, ctx: { dance: boolean }): EditOp | undefined {
  const target = e.key ? { key: e.key } : e.beat >= 0 ? { beat: e.beat } : undefined;
  const win = e.t0_s >= 0 && e.t1_s > e.t0_s ? { t0: Math.round(e.t0_s * 1000), t1: Math.round(e.t1_s * 1000) } : {};
  const isArm = (p: string): p is 'left_arm' | 'right_arm' => p === 'left_arm' || p === 'right_arm';
  const upper = (p: string): p is 'head' | 'spine' | 'left_arm' | 'right_arm' => ['head', 'spine', 'left_arm', 'right_arm'].includes(p);
  switch (e.op) {
    case 'pose': {
      if (!target || !upper(e.part)) return undefined;
      const ok = isArm(e.part) ? (ARM_PARAMS as readonly string[]).includes(e.param) : e.part === 'spine' ? (SPINE_PARAMS as readonly string[]).includes(e.param) : (HEAD_PARAMS as readonly string[]).includes(e.param);
      return ok && e.value ? { op: 'pose', target, part: e.part, param: e.param as PoseParamName, delta: e.value } : undefined;
    }
    case 'legs': return target ? { op: 'legs', target, ...(e.value && e.value !== 1 ? { width: e.value } : {}), ...(e.value2 ? { depth: e.value2 } : {}), ...(e.value3 ? { turnout: e.value3 } : {}) } : undefined;
    case 'footwork': return ctx.dance && ['dip', 'lift', 'shift', 'heel'].includes(e.param) ? { op: 'footwork', [e.param]: e.value } as EditOp : undefined;
    case 'energy': return ['low', 'medium', 'high'].includes(e.param) ? { op: 'energy', level: e.param as 'low' } : undefined;
    case 'circle': return { op: 'circle', ...(['small', 'medium', 'big'].includes(e.param) ? { size: e.param as 'small' } : {}), ...([1, 2, 4].includes(e.value) ? { counts: e.value as 1 } : {}) };
    case 'timing': return ctx.dance ? ([1, 2, 4].includes(e.value) ? { op: 'timing', cycleCounts: e.value as 1 } : undefined) : e.beat >= 0 ? { op: 'timing', beat: e.beat, ...(e.value ? { moveScale: e.value } : {}), ...(e.value2 ? { holdScale: e.value2 } : {}) } : undefined;
    case 'lag': return upper(e.part) && e.value ? { op: 'lag', part: e.part, ms: e.value, ...win } : undefined;
    case 'amplitude': return upper(e.part) && e.value ? { op: 'amplitude', part: e.part, scale: e.value, ...win } : undefined;
    case 'sharpness': return ctx.dance && (upper(e.part) || e.part === 'upper') ? { op: 'sharpness', part: e.part as 'upper', amount: e.value, ...win } : undefined;
    case 'via': return isArm(e.part) && (ARM_PARAMS as readonly string[]).includes(e.param) ? { op: 'via', part: e.part, param: e.param as 'upper_raise', delta: e.value, t: Math.round(e.value2 * 1000), widthMs: e.value3 || 400 } : undefined;
    case 'shift': return e.value && 't0' in win ? { op: 'shift', ms: e.value, t0: win.t0!, t1: win.t1! } : undefined;
    case 'secondary': return (SECONDARY_KNOBS as readonly string[]).includes(e.param) ? { op: 'secondary', scope: ctx.dance ? 'dance' : 'acting', knob: e.param as SecondaryKnob, value: e.value } : undefined;
    case 'keypose': {
      if (!target || !upper(e.part)) return undefined;
      const ok = isArm(e.part) ? (ARM_PARAMS as readonly string[]).includes(e.param) : e.part === 'spine' ? (SPINE_PARAMS as readonly string[]).includes(e.param) : (HEAD_PARAMS as readonly string[]).includes(e.param);
      return ok && Number.isFinite(e.value) ? { op: 'keypose', target, part: e.part, params: { [e.param]: e.value } } : undefined;
    }
    case 'reach': {
      if (!target || !(isArm(e.part) || e.part === 'both')) return undefined;
      const op: EditOp = { op: 'reach', target, arm: e.part as 'both', ...(e.value ? { fwd: e.value } : {}), ...(e.value2 ? { height: e.value2 } : {}), ...(e.value3 ? { side: e.value3 } : {}) };
      return Object.keys(op).length > 3 ? op : undefined;
    }
    case 'cycle': {
      const op: EditOp = { op: 'cycle', ...(e.value ? { radius: e.value } : {}), ...(e.value2 ? { height: e.value2 } : {}), ...(e.value3 ? { tilt: e.value3 } : {}), ...((CIRCLE_CARRIERS as readonly string[]).includes(e.param) ? { carrier: e.param as CircleCarrier } : {}), ...(e.t0_s >= 0 && e.t0_s <= 1 && e.t1_s < 0 ? { lead: e.t0_s } : {}) };
      return Object.keys(op).length > 1 ? op : undefined;
    }
    case 'gallop': {
      if (!ctx.dance) return undefined;
      if (e.param === 'pattern') return e.text && /^[LlRrBb\-\s]+$/.test(e.text) ? { op: 'gallop', pattern: e.text } : undefined;
      return ['dip', 'hop', 'lift', 'pump'].includes(e.param) && Number.isFinite(e.value) ? { op: 'gallop', [e.param]: e.value } as EditOp : undefined;
    }
  }
}

/** Merge the director's one-field structural edits that belong together (keypose on one key + part, gallop fields). */
export function mergeStructural(ops: EditOp[]): EditOp[] {
  const out: EditOp[] = [];
  for (const op of ops) {
    const prev = out.find((o) => (o.op === 'keypose' && op.op === 'keypose' && o.part === op.part && JSON.stringify(o.target) === JSON.stringify(op.target)) || (o.op === 'gallop' && op.op === 'gallop'));
    if (prev && prev.op === 'keypose' && op.op === 'keypose') prev.params = { ...prev.params, ...op.params };
    else if (prev && prev.op === 'gallop' && op.op === 'gallop') Object.assign(prev, op);
    else out.push({ ...op } as EditOp);
  }
  return out;
}

const m2 = (x: number) => x.toFixed(2);
/** Measured structure of the clip (dance clips with a grid), or undefined. */
export function clipStructure(d: SequenceDecision, clip: HumanoidClip): Structure | undefined {
  try { return gridOf(clip) ? structureOf(clip as CompiledClip, d, 20) : undefined; } catch { return undefined; }
}

/** The structure a structural edit starts from: hand placements per key pose, the circle's shape, the gallop. */
export function structureState(d: SequenceDecision, clip: HumanoidClip, st = clipStructure(d, clip)): string {
  const anchor = planAnchor(d.plan);
  const lines: string[] = ['CURRENT STRUCTURE (metres; hands: forward of the torso centreline / above the hips / toward the own side, negative = crossed):'];
  if (anchor) {
    for (const k of anchor.card.keyPoses) {
      const j = keyPoseJoints(d, k.id);
      if (!j) continue;
      const circ = d.beats.find((b) => b.alternate?.circle)?.alternate?.circle;
      const arms = (['left_arm', 'right_arm'] as const).filter((a) => !(circ && circ.arm === a && /lasso|circle|twirl/i.test(k.body[a] ?? '')));
      lines.push(`- ${k.id}: ${arms.map((a) => { const h = handPlacementOf(j, a); return `${a.replace('_arm', '')} hand fwd ${m2(h.fwd)} height ${m2(h.height)} side ${m2(h.side)}`; }).join('; ')}`);
    }
  }
  const circ = d.beats.find((b) => b.alternate?.circle)?.alternate?.circle;
  if (circ) {
    const g = circleGeometry(circ);
    if (st?.offHand) lines.push(`- holding hand during the lasso (${st.offHand.arm}): measured fwd ${m2(st.offHand.fwd)} (${m2(st.offHand.front)} in front of the belly) height ${m2(st.offHand.height)} (low point ${m2(st.offHand.low)}), bob ${m2(st.offHand.bob)}, follows the pelvis bounce ${st.offHand.follow.toFixed(2)} (1 = rides it, 0 = hangs still)`);
    lines.push(`- lasso (${circ.arm}): radius ${m2(g.radius)} (size ${circ.size ?? 'medium'}), centre ${m2(g.centre.y)} above the shoulder, tilt ${g.tilt}, carrier ${circ.carrier ?? 'mixed'}${st?.lasso ? `; measured hand-path radius ${m2(st.lasso.radius)} (axes ${m2(st.lasso.major)} x ${m2(st.lasso.minor)}), ${st.lasso.turns.toFixed(2)} loops per expected loop, ${m2(st.lasso.above)} above the head top` : ''}`);
  }
  const fw = anchor?.card.dance?.footwork;
  if (fw || st) lines.push(`- gallop:${fw ? ` pattern "${fw.pattern}" dip ${fw.dip ?? 0.02} hop ${fw.hop ?? 0} lift ${fw.lift ?? 0} pump ${fw.pump ?? 0}` : ''}${st ? `; measured pelvis bounce ${m2(st.gallop.pelvisAmp)} (per count ${m2(st.gallop.perCount)}), foot lift L ${m2(st.gallop.liftL)} R ${m2(st.gallop.liftR)}` : ''}${st?.reins ? `; cycle-phase hands measured fwd ${m2(st.reins.fwd)} (${m2(st.reins.front)} in front of the belly) height ${m2(st.reins.height)}, bob ${m2(st.reins.bob)}` : ''}`);
  return lines.length > 1 ? lines.join('\n') : '';
}

/** The current values the director edits from (card keys, footwork, energy, circle, secondary). */
export function editState(d: SequenceDecision, clip: HumanoidClip): string {
  const anchor = planAnchor(d.plan);
  const grid = gridOf(clip);
  const lines: string[] = [];
  if (anchor) {
    lines.push(`Card ${anchor.card.id} key poses: ${anchor.card.keyPoses.map((k) => k.id).join(', ')}. Beats -> keys: ${d.beats.map((b) => `b${b.beatIndex}=${anchor.beats[b.beatIndex]?.key ?? '-'}${anchor.beats[b.beatIndex]?.cycle ? `/${anchor.beats[b.beatIndex]!.cycle}` : ''}`).join(' ')}.`);
    if (anchor.card.dance) lines.push(`Dance block: ${JSON.stringify(anchor.card.dance)}.`);
  } else lines.push(`Beats: ${(d.plan.script?.beats ?? []).map((b, i) => `b${i} "${b.action}" ${b.startS.toFixed(1)}-${(b.endS + b.holdS).toFixed(1)}s`).join('; ')}.`);
  const circ = d.beats.find((b) => b.alternate?.circle)?.alternate?.circle;
  if (circ) lines.push(`Lasso circle: ${circ.arm}, size ${circ.size ?? 'medium'}.`);
  const en = d.beats.find((b) => b.dance?.energy)?.dance?.energy;
  if (en) lines.push(`Dance energy: ${en}.`);
  lines.push(`Secondary motion: ${JSON.stringify(d.secondary ?? 'defaults (acting off, dance "dancer")')}.`);
  if (grid) lines.push(`Grid: ${grid.bpm} bpm, downbeat ${(grid.t0Ms / 1000).toFixed(2)} s, ${grid.counts} counts.`);
  return lines.join('\n');
}

export interface DirectorResult { diagnosis: string; proposals: EditProposal[]; latencyMs: number; costUsd: number }

export async function llmDirector(d: SequenceDecision, clip: HumanoidClip, critiques: Critique[], rejected: string[], opts: { model?: string } = {}): Promise<DirectorResult> {
  const dance = !!gridOf(clip);
  const anchor = planAnchor(d.plan);
  const notes = critiques.map((c, i) => `[${i}] ${c.critic} ${(c.t0 / 1000).toFixed(1)}-${(c.t1 / 1000).toFixed(1)}s ${c.part} (severity ${c.severity.toFixed(2)}, confidence ${c.confidence.toFixed(2)}): ${c.issue} -> ${c.direction}${(c as MotionCritique).suggest?.length ? ` [suggested: ${describe((c as MotionCritique).suggest!)}]` : ''}`);
  const r = await callResponsesJson<{ diagnosis: string; proposals: Array<{ why: string; answers: number[]; edits: FlatEdit[] }> }>({
    developer: [
      'You are the animation director of an actor-critic loop. Several critics with different blind spots reviewed one animation: a VLM choreographer (vision), a decision model checking the move card frame by frame (decision), a motion critic measuring against real dance / action mocap statistics and reference key poses (motion), and possibly the user.',
      'Merge their notes, resolve conflicts (the vision and decision critics see the pictures; the motion critic sees numbers against real people; prefer notes several critics agree on; the user wins), and propose concrete edits in the edit space below. Prefer edits that fix what makes it look weird or unlike the real move. Do not repeat rejected edits.',
      EDIT_SPACE_DOC,
    ].join('\n\n'),
    user: [
      `Prompt: ${JSON.stringify(d.prompt)}.${anchor ? ` Move: ${anchor.card.name}. ${anchor.card.summary}` : ''}`,
      editState(d, clip),
      structureState(d, clip),
      `Critiques:\n${notes.join('\n')}`,
      rejected.length ? `Already tried and rejected:\n${rejected.map((x) => `- ${x}`).join('\n')}` : '',
    ].filter(Boolean).join('\n\n'),
    schemaName: 'director_edits',
    schema: DIRECTOR_SCHEMA,
  }, { model: opts.model ?? process.env.CRITIC_DIRECTOR_MODEL ?? 'gpt-6.3-astra', reasoningEffort: 'low', timeoutMs: 120_000 });
  const proposals: EditProposal[] = [];
  r.parsed.proposals.forEach((p, i) => {
    const ops = mergeStructural(p.edits.map((e) => fromFlat(e, { dance })).filter((x): x is EditOp => !!x)).map(clampOp).slice(0, 3);
    if (!ops.length) return;
    const label = describe(ops);
    if (rejected.includes(label) || proposals.some((x) => x.label === label)) return;
    proposals.push({ id: pid(), ops, label, prior: 1 - i * 0.15, answers: p.answers.map((a) => critiques[a]?.ref ?? String(a)), source: 'director' });
  });
  return { diagnosis: r.parsed.diagnosis, proposals, latencyMs: r.latencyMs, costUsd: r.costUsd };
}
