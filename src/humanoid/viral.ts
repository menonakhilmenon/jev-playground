// The thriller dance, the Carlton and the sprinkler (docs/viral.md): "do the thriller dance" (and "thriller dance",
// "dance like a zombie in thriller"), "do the carlton" (and "carlton dance", "the carlton") and "do the sprinkler
// dance" (and "the sprinkler", "do the sprinkler") are staged for the whole clip by mlb.ts's frame loop (mlbOf asks
// viralHits; the kinds thriller / carlton / sprinkler): each a Prog solved per frame on door.ts's standing body model,
// the hands through table.ts's goal solve, the feet through the loop's steps, the shoulders' lift per key (the shrug
// channel). Original approximations of the famous moves from generic steps, not a recreation of any video.
//
// Why (audit-1225 batch 4; out/viral/before, seeds 8501-8506, scripts/viral-metrics.ts): "do the thriller dance" named
// no catalog move, the decision model answered Gangnam Style (the first choice, and the detection preamble's example)
// and the Gangnam card played (reins and lasso); "do the carlton" got a written card that leaned back with both bent
// arms up and held it for 6 s (no swing, no step-touch); "do the sprinkler dance" had the pose (a hand behind the head,
// the other arm out) but one slow sweep on 3-4 keys, no tick, no bounce. (The anchor's pick is fixed for every
// uncatalogued move in anchor/detect.ts ANCHOR_MATCH.)
//
//   - thriller (thrillerProg, 117-121 BPM, 20 counts in 8-count phrases + a finish): the hands come up as claws
//     (in front of the shoulders, the wrists bent down, the trunk hunched 8 deg); phrase 1: the head jerks to a side on 1, 3, 5, 7 (130 ms snaps, held),
//     the shoulders shrug on 2, 4, 6, 8, a knee bounce on every count; phrase 2: the claw-hand side shuffle, four
//     step-drags to the left then four back to the right (22 cm each, the trailing foot dragged in low), the claw hands
//     swinging together left and right across the chest, the chest turned with them; phrase 3 (half): a lunge forward
//     with the right foot (45 cm, the knees down 13 cm, the trunk over it) and a clap at the bottom, the foot back, four
//     hip pumps on the half counts (the pelvis thrust 5 cm, the trunk back), the finish: claws high, the head tilted.
//   - carlton (carltonProg, 110-118 BPM, 16 counts): step-touch side to side (the lead foot out, the other touched in
//     beside it on its toe), the hips swaying over the lead foot, both arms swinging together across the body the
//     other way (a pendulum: lower in the middle), the shoulder on the swing side lifted and the chest turned with the
//     arms, a knee bounce on every count (phrase 1 and half of phrase 2); then the side step with an arm thrown up
//     (the right on 13, the left on 15, the palm forward) and a snap (a flick of that hand) on the next count, the
//     other arm swung across low.
//   - sprinkler (sprinklerProg, 116-124 BPM, 3 rounds of 5 counts): a wide stance (one foot out 14 cm), the free hand
//     behind the head (the palm on the back of the head, the elbow out), the other arm straight out at shoulder height;
//     8 staccato ticks on the eighth notes, 11.25 deg each (90 deg across: from 30 deg across the body to 60 deg out to
//     the arm's own side), each a 120 ms snap and a hold with a small knee bounce (1.2 cm); then a fast sweep back
//     (450 ms) and the next round. The turn is shared by the heading (0.2), the trunk's twist (0.45) and the arm in the
//     chest's frame (0.35). "with the left arm" puts the left arm out.
// This module imports mlb.ts's machinery (HandKeys, Track, the goals): mlb.ts imports this one, so nothing of theirs is
// touched at the top level here (only inside functions). No mocap; ordinary timings. Pure; browser-safe.
import { Vector3 } from 'three';
import type { FkResult } from './skeleton.js';
import { PALM_PT, scalp } from './groom.js';
import { HandKeys, Track, asIs, fnGoal, frameOf, swOf, swUp, type Ctx2, type FStep, type Fr, type GF, type MlbEvents, type MlbSpec, type Prog } from './mlb.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the anchor's card / the beats' picks; env HUMANOID_THRILLER=0 / HUMANOID_CARLTON=0 / HUMANOID_SPRINKLER=0). */
export const THRILLER_STAGING = { on: env?.HUMANOID_THRILLER !== '0' };
export const CARLTON_STAGING = { on: env?.HUMANOID_CARLTON !== '0' };
export const SPRINKLER_STAGING = { on: env?.HUMANOID_SPRINKLER !== '0' };

export type ViralKind = 'thriller' | 'carlton' | 'sprinkler';

// ---------- words ----------
const DO = String.raw`(?:do|does|doing|did|dance|dances|dancing|danced|perform|performs|performing|performed|bust\w*\s+out|break\w*\s+into|try|trying|show\s+me)`;
/** The thriller dance: "do the thriller (dance)", "thriller dance", "dance like a zombie in thriller", "thriller" alone. */
const THRILLER_W = new RegExp([
  String.raw`\b${DO}\s+(?:the\s+|a\s+)?thriller\b`,
  String.raw`\bthriller\s+(?:dance|dancing|routine|moves?|choreography|zombie\s+dance)\b`,
  String.raw`\bdanc\w*\b.*\bthriller\b`,
  String.raw`\bthriller\b.*\bdanc\w*`,
  String.raw`^\s*(?:the\s+)?thriller\s*[.!]?\s*$`,
].join('|'));
/** Not the dance: a thriller as a story (a psychological thriller, a thriller movie / novel, reading or watching one). */
const NOT_THRILLER = new RegExp([
  String.raw`\b(?:psychological|crime|political|spy|legal|erotic|action|techno|medical|sci-?fi|horror|mystery|suspense|tense|gripping|new|good|great)\s+thrillers?\b`,
  String.raw`\bthrillers?\s+(?:movies?|films?|novels?|books?|series|shows?|writers?|authors?|genre|plots?|stor(?:y|ies)|episodes?)\b`,
  String.raw`\b(?:read|reads|reading|watch|watches|watching|watched|write|writes|writing|wrote|film|films|filming|stream\w*)\s+(?:a\s+|the\s+|an?\s+)?(?:\w+\s+)?thrillers?\b`,
].join('|'));
/** The Carlton: "do the carlton", "carlton dance", "the carlton", "dance like carlton". */
const CARLTON_W = new RegExp([
  String.raw`\b${DO}\s+(?:the\s+|a\s+)?carlton\b`,
  String.raw`\bcarlton\s+(?:dance|dancing|moves?|shuffle)\b`,
  String.raw`^\s*(?:the\s+)?carlton\s*[.!]?\s*$`,
  String.raw`\bdanc\w*\s+like\s+carlton\b`,
].join('|'));
/** Not the dance: the Carlton hotel / club / Ritz-Carlton, Carlton the doorman, being at the Carlton, other Carltons. */
const NOT_CARLTON = new RegExp([
  String.raw`\bcarlton\s+(?:hotel|club|cigarettes?|towers?|house|street|road|avenue|banks|cole|fisk|palmer|draught|beer|football|blues|the\s+doorman)\b`,
  String.raw`\britz[- ]carlton\b|\bdoorman\b`,
  String.raw`\b(?:at|in|to|from|into|outside|near|inside)\s+the\s+carlton\b`,
].join('|'));
/** The sprinkler: "do the sprinkler (dance)", "sprinkler dance", "the sprinkler" alone, a dance with the sprinkler. */
const SPRINKLER_W = new RegExp([
  String.raw`\b${DO}\s+(?:the\s+|a\s+)?sprinkler\b`,
  String.raw`\bsprinkler\s+(?:dance|dancing|move|moves)\b`,
  String.raw`^\s*(?:the\s+)?sprinkler\s*[.!]?\s*$`,
  String.raw`\bdanc\w*\b.*\bsprinkler\b`,
].join('|'));
/** Not the dance: a lawn / garden / fire sprinkler, one fixed / turned on / run through, a sprinkler system. */
const NOT_SPRINKLER = new RegExp([
  String.raw`\b(?:lawn|garden|fire|water|yard|ceiling|irrigation|oscillating|rotating|impact|broken|leaky)\s+sprinklers?\b`,
  String.raw`\bsprinklers?\s+(?:system|systems|head|heads|valve|repair|line|pipe|timer|controller|went\s+off|goes\s+off|go\s+off|is\s+on|spray\w*)\b`,
  String.raw`\b(?:fix|fixes|fixing|fixed|repair\w*|install\w*|turn\w*\s+(?:on|off)|adjust\w*|replac\w*|move|moves|moving|moved|set\w*\s+up|unclog\w*|clean\w*)\s+(?:the\s+|a\s+)?(?:\w+\s+)?sprinklers?\b`,
  String.raw`\b(?:in|through|under|over|past|around|near)\s+(?:the\s+|a\s+)?sprinklers?\b`,
].join('|'));
/** Prompts that walk, run, sit, lie, drive or swim: left to the router ("walk like a zombie" is walkstyle.ts's). */
const NOT_STAGE = /\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bsit(?:s|ting)?\b|\bseated\b|\blie down\b|\blying\b|\bdriv\w*|\bswim\w*|\bskat\w*|\bshambl\w*/;
const LEFT_W = /\bleft\s+(?:arm|hand)\b|\bwith\s+(?:the|your|his|her|their|my)\s+left\b/;

/** The viral dances the words name ([kind, index of the words]: mlbOf sorts every staged kind by where it is named). */
export function viralHits(s: string): [ViralKind, number][] {
  const out: [ViralKind, number][] = [];
  if (NOT_STAGE.test(s)) return out;
  if (THRILLER_STAGING.on && !NOT_THRILLER.test(s)) { const i = s.search(THRILLER_W); if (i >= 0) out.push(['thriller', i]); }
  if (CARLTON_STAGING.on && !NOT_CARLTON.test(s)) { const i = s.search(CARLTON_W); if (i >= 0) out.push(['carlton', i]); }
  if (SPRINKLER_STAGING.on && !NOT_SPRINKLER.test(s)) { const i = s.search(SPRINKLER_W); if (i >= 0) out.push(['sprinkler', i]); }
  return out;
}
/** The spec: the sprinkler's straight arm (the right unless the left is named); the thriller's lunge / the Carlton's first step to the right. */
export function viralSpec(kind: ViralKind, s: string): MlbSpec {
  return { kind, side: kind === 'sprinkler' && LEFT_W.test(s) ? 'l' : 'r' };
}

// ---------- numbers ----------
/**
 * Timing and geometry (BPM, ms, m, deg).
 *   thriller: 117-121 BPM; the hunch 8 deg; the head's jerk 16 deg of roll (and 8 of turn) in 130 ms; the shrug 4.5 cm; the shuffle's
 *     steps 22 cm (the drag lifting 3 cm); the lunge 45 cm forward, 13 cm down, 14 deg over; the hip pump 5 cm; the
 *     soft knees 2.5 cm with a 1.2 cm bounce.
 *   carlton: 110-118 BPM; the lead step 10 cm out past the stance, the touch 55% of the stance's width in; the arms'
 *     swing 27 cm each way of the middle; the hips 4 cm over the lead foot; the shoulder 3 cm; the chest 12 deg.
 *   sprinkler: 116-124 BPM; 3 rounds; 8 ticks of 11.25 deg (snap 120 ms) from +30 to -60 deg (+ = across the body);
 *     the sweep back 450 ms; the bounce 1.2 cm on 3.5 cm soft knees; the foot out 14 cm.
 */
export const THRILLER = { bpm: [117, 121] as const, hunch: 8, counts: 20, jerk: 130, roll: 16, turn: 8, shrug: 0.045, shuffle: 0.22, drag: 0.03, lunge: 0.45, low: 0.13, over: 14, pump: 0.05, soft: 0.025, bounce: 0.012 };
export const CARLTON = { bpm: [110, 118] as const, counts: 16, out: 0.1, touch: 0.55, swing: 0.27, hip: 0.04, shoulder: 0.03, twist: 12, soft: 0.025, bounce: 0.012 };
export const SPRINKLER = { bpm: [116, 124] as const, rounds: 3, ticks: 8, from: 30, to: -60, snap: 120, sweep: 450, bounce: 0.012, soft: 0.035, wide: 0.14, share: { yaw: 0.2, twist: 0.45, arm: 0.35 }, reach: 0.58 };

// ---------- helpers ----------
type Side = 'l' | 'r';
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const k_ = (s: Side) => (s === 'l' ? 1 : -1);
const other = (s: Side): Side => (s === 'l' ? 'r' : 'l');
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
const evOf = (): MlbEvents => ({ counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] });
const span = (a: number, b: number): [number, number] => [Math.round(a), Math.round(b)];
type Spot = { x: number; z: number; yaw: number };
/** The steps' book-keeping: each foot's spot, the steps, their span (the judge's dyn window). */
function stepper(X: Ctx2) {
  const { C } = X;
  const cur: Record<Side, Spot> = { l: { x: C.foot.l.x, z: C.foot.l.z, yaw: 0 }, r: { x: C.foot.r.x, z: C.foot.r.z, yaw: 0 } };
  const steps: FStep[] = [];
  return {
    cur, steps,
    step(s: Side, t0: number, t1: number, to: Spot, arc: number) { steps.push({ s, t0, t1, to, arc }); cur[s] = to; },
    home(s: Side): Spot { return { x: C.foot[s].x, z: C.foot[s].z, yaw: 0 }; },
    dyn(ev: MlbEvents, pad = 120) { if (steps.length) ev.dyn.push(span(Math.min(...steps.map((x) => x.t0)) - pad, Math.max(...steps.map((x) => x.t1)) + pad)); },
  };
}
/** A bounce on the dip: down by `d` into the count, back over the next 0.45 of it. */
function bounce(dip: Track, c: number, B: number, base: number, d: number): void {
  dip.to(c - 0.25 * B, c, base + d).to(c + 0.05 * B, c + 0.45 * B, base);
}

// ---------- the thriller ----------
export function thrillerProg(X: Ctx2): Prog {
  const { rr } = X;
  const P = THRILLER;
  const bpm = Math.round(rr(P.bpm) * 10) / 10;
  const B = 60000 / bpm;
  const ev = evOf();
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const F = stepper(X);
  const T0 = 750;
  const cnt = (i: number) => T0 + i * B;
  for (let i = 0; i <= P.counts; i++) ev.counts.push(Math.round(cnt(i)));
  const dip = new Track(0).to(250, T0 - 0.3 * B, P.soft);
  // (the zombie's hunch: the trunk over 8 deg)
  const shx = new Track(0), shz = new Track(0), lean = new Track(0).to(250, T0, P.hunch), twist = new Track(0);
  const hp = new Track(0).to(250, T0, 5), hy = new Track(0), hr = new Track(0), sh = new Track(0);
  /** The claws' height (0 at the waist, 1 in front of the shoulders) and their swing (+1 = both hands to the left). */
  const clawH = new Track(0).to(250, T0 - 0.2 * B, 1), swing = new Track(0);
  const clap = new Track(0);
  const clawG = (s: Side): GF => (g, t) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const h = clawH.at(t), q = swing.at(t);
    const S = g.pos[`${s}_shoulder`];
    const pt = S.clone().addScaledVector(Cf.r, k * lerp(0.03, 0.07, h) + q * 0.2 - k * 0.04 * Math.abs(q)).addScaledVector(Cf.u, lerp(-0.3, 0.02, h)).addScaledVector(Cf.f, lerp(0.32, 0.34, h));
    return fnGoal(s, pt, PALM_PT, dir(Cf, q * 0.35 - k * 0.1, lerp(-0.45, -0.3, h), 1), dir(Cf, 0, -1, lerp(0.25, 0.55, h)), 20);
  };
  /** The clap: the palms to each other in front of the chest (u 0 apart, 1 together). */
  const clapG = (s: Side): GF => (g, t) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    return fnGoal(s, at(Cf, k * lerp(0.17, 0.013, clap.at(t)), -0.14, 0.36), PALM_PT, dir(Cf, -k * 0.1, 0.45, 1), dir(Cf, -k, 0, 0), 20);
  };
  const restG = (s: Side): GF => (g) => asIs(g, s);
  const SW = { l: { claw: swOf(X, clawG('l')), clap: swOf(X, clapG('l')) }, r: { claw: swOf(X, clawG('r')), clap: swOf(X, clapG('r')) } };
  const G = { l: { claw: withSw(clawG('l'), SW.l.claw), clap: withSw(clapG('l'), SW.l.clap) }, r: { claw: withSw(clawG('r'), SW.r.claw), clap: withSw(clapG('r'), SW.r.clap) } };
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s)).add(T0 - 0.2 * B, 'claw', G[s].claw);
  // ---- phrase 1 (counts 0-7): the head jerks, the shrugs, the bounce ----
  for (let i = 0; i < 8; i++) {
    const c = cnt(i);
    bounce(dip, c, B, P.soft, P.bounce);
    if (i % 2 === 0) {
      const q = i % 4 === 0 ? -1 : 1;
      hr.to(c - 40, c - 40 + P.jerk, q * P.roll);
      hy.to(c - 40, c - 40 + P.jerk, q * P.turn);
      ev.moves.push([q > 0 ? 'l' : 'r', 'jerk', Math.round(c - 40), Math.round(c - 40 + P.jerk)]);
    } else {
      sh.to(c - 60, c + 80, P.shrug).to(c + 0.35 * B, c + 0.8 * B, 0);
      ev.moves.push(['l', 'shrug', Math.round(c - 60), Math.round(c + 0.8 * B)]);
    }
  }
  ev.phases.jerks = span(cnt(0) - 40, cnt(8) - 0.2 * B);
  // ---- phrase 2 (counts 8-15): the claw-hand side shuffle, four step-drags to the left and four back ----
  const c8 = cnt(8);
  hr.to(c8 - 0.6 * B, c8 - 0.1 * B, 0); hy.to(c8 - 0.6 * B, c8 - 0.1 * B, 0);
  clawH.to(c8 - 0.6 * B, c8 - 0.1 * B, 0.55);
  for (let i = 8; i < 16; i++) {
    const c = cnt(i), q = i < 12 ? 1 : -1;
    const lead: Side = q > 0 ? 'l' : 'r', drag = other(lead);
    const L = F.cur[lead], D = F.cur[drag];
    F.step(lead, c - 0.45 * B, c - 0.05 * B, { x: L.x + q * P.shuffle, z: L.z, yaw: 0 }, 0.04);
    F.step(drag, c + 0.05 * B, c + 0.45 * B, { x: D.x + q * P.shuffle, z: D.z, yaw: 0 }, P.drag);
    ev.moves.push([lead, 'shuffle', Math.round(c - 0.45 * B), Math.round(c + 0.45 * B)]);
    const sw = i % 2 === 0 ? 1 : -1;
    swing.to(c - 0.5 * B, c, sw);
    twist.to(c - 0.5 * B, c, sw * 12);
    bounce(dip, c, B, P.soft, P.bounce);
  }
  ev.phases.shuffle = span(c8 - 0.45 * B, cnt(15) + 0.45 * B);
  // ---- phrase 3 (counts 16-20): the lunge and the clap, the hip pumps, the finish ----
  const c16 = cnt(16), c17 = cnt(17), c18 = cnt(18);
  swing.to(c16 - B, c16 - 0.4 * B, 0); twist.to(c16 - B, c16 - 0.4 * B, 0);
  const R0 = F.cur.r;
  F.step('r', c16 - 0.55 * B, c16 - 0.05 * B, { x: R0.x - 0.04, z: R0.z + P.lunge, yaw: -10 }, 0.05);
  dip.to(c16 - 0.3 * B, c16 + 0.15 * B, P.low);
  lean.to(c16 - 0.4 * B, c16 + 0.1 * B, P.over);
  hp.to(c16 - 0.4 * B, c16, -6);
  clawH.to(c16 - 0.5 * B, c16 - 0.05 * B, 0.35);
  for (const s of ['l', 'r'] as const) hands[s].add(c16, 'claw', G[s].claw).add(c16 + 0.45 * B, 'clap', G[s].clap).add(c17 + 0.45 * B, 'clap', G[s].clap).add(c18, 'claw', G[s].claw);
  clap.to(c16 + 0.45 * B, c17 - 0.05 * B, 1).to(c17 + 0.1 * B, c17 + 0.45 * B, 0);
  ev.pats = [Math.round(c17)];
  ev.phases.lunge = span(c16 - 0.55 * B, c18);
  F.step('r', c17 + 0.4 * B, c18 - 0.05 * B, { ...R0 }, 0.05);
  dip.to(c17 + 0.4 * B, c18, P.soft);
  lean.to(c17 + 0.4 * B, c18, -3);
  hp.to(c17 + 0.4 * B, c18, 4);
  clawH.to(c17 + 0.6 * B, c18, 0.2);
  for (let q = 0; q < 4; q++) {
    const t = c18 + (q + 1) * 0.5 * B;
    shz.to(t - 0.2 * B, t, P.pump).to(t + 0.04 * B, t + 0.28 * B, 0);
    lean.to(t - 0.2 * B, t, -6).to(t + 0.04 * B, t + 0.28 * B, -2);
    ev.moves.push(['l', 'pump', Math.round(t - 0.2 * B), Math.round(t + 0.28 * B)]);
  }
  const c20 = cnt(20);
  ev.phases.pumps = span(c18 + 0.3 * B, c20);
  clawH.to(c20 - 0.4 * B, c20 + 0.1 * B, 1);
  lean.to(c20 - 0.2 * B, c20 + 0.2 * B, P.hunch);
  hr.to(c20 - 0.1 * B, c20 - 0.1 * B + P.jerk, P.roll); hy.to(c20 - 0.1 * B, c20 - 0.1 * B + P.jerk, P.turn);
  ev.phases.finish = span(c20 - 0.4 * B, c20 + 0.9 * B);
  F.dyn(ev);
  const total = c20 + 0.8 * B + 250;
  return {
    total,
    shx: (t) => shx.at(t), shz: (t) => shz.at(t), dip: (t) => dip.at(t), lean: (t) => lean.at(t), roll: () => 0, twist: (t) => twist.at(t), yaw: () => 0,
    hp: (t) => hp.at(t), hy: (t) => hy.at(t), hr: (t) => hr.at(t), lw: () => 0, look: () => V(0, 1.5, 3),
    steps: F.steps, flights: [], fpitch, hands, first: 'l', ev, bpm,
    shoulders: (t) => { const v = sh.at(t); return [v, v]; },
  };
}
/** A goal function with its swivel replaced. */
function withSw(fn: GF, sw: number): GF { return (g: FkResult, t: number) => ({ ...fn(g, t), sw }); }

// ---------- the carlton ----------
export function carltonProg(X: Ctx2): Prog {
  const { rr, C } = X;
  const P = CARLTON;
  const bpm = Math.round(rr(P.bpm) * 10) / 10;
  const B = 60000 / bpm;
  const ev = evOf();
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const F = stepper(X);
  const T0 = 1000;
  const cnt = (i: number) => T0 + i * B;
  for (let i = 0; i <= P.counts; i++) ev.counts.push(Math.round(cnt(i)));
  const dip = new Track(0).to(250, T0 - 0.4 * B, P.soft);
  const shx = new Track(0), twist = new Track(0), hr = new Track(0), shL = new Track(0), shR = new Track(0);
  /** The arms' swing (+1 = both hands to the left), the snap's flick (0..1). */
  const swing = new Track(0), snap = { l: new Track(0), r: new Track(0) };
  const width = C.foot.l.x - C.foot.r.x;
  const carlG = (s: Side): GF => (g, t) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const q = swing.at(t), a = Math.abs(q);
    const pt = at(Cf, k * 0.13 + q * P.swing - (q * k > 0 ? 0 : k * 0.06 * a), -0.3 + 0.1 * a, 0.3 + 0.05 * (1 - a));
    return fnGoal(s, pt, PALM_PT, dir(Cf, q * 0.7 - k * 0.1, -0.25, 0.7), dir(Cf, -q * 0.3, -0.35, -0.9), 20);
  };
  /** The arm thrown up and out (the palm forward), a flick on the snap. */
  const upG = (s: Side): GF => (g, t) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const f = snap[s].at(t);
    const dv = dir(Cf, k * 0.45, 1, 0.15 + 0.12 * f);
    const pt = g.pos[`${s}_shoulder`].clone().addScaledVector(dv, 0.56).addScaledVector(Cf.f, 0.03 * f);
    return fnGoal(s, pt, PALM_PT, dir(Cf, k * 0.4, 1, 0.15 + 0.6 * f), dir(Cf, 0, 0.1, 1), 20);
  };
  /** Out to the side at shoulder height (the way down from up to the swing: no flip of the arm on the way). */
  const sideG = (s: Side): GF => (g) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const dv = dir(Cf, k, 0.1, 0.35);
    return fnGoal(s, g.pos[`${s}_shoulder`].clone().addScaledVector(dv, 0.5), PALM_PT, dv, dir(Cf, 0, -0.2, 1), 20);
  };
  const restG = (s: Side): GF => (g) => asIs(g, s);
  const mk = (s: Side) => { const up = swUp(X, upG(s), s); return { carl: withSw(carlG(s), swOf(X, carlG(s))), up: withSw(upG(s), up), side: withSw(sideG(s), swOf(X, sideG(s))) }; };
  const G = { l: mk('l'), r: mk('r') };
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s)).add(T0 - 0.3 * B, 'carl', G[s].carl);
  // ---- the step-touches (counts 0-11), then the arm-up side steps with a snap (12-15) ----
  for (let i = 0; i < 16; i++) {
    const c = cnt(i);
    if (i >= 12 && i % 2 === 1) continue;
    const q = i < 12 ? (i % 2 === 0 ? -1 : 1) : i === 12 ? -1 : 1;
    const lead: Side = q > 0 ? 'l' : 'r', tch = other(lead);
    const big = i >= 12 ? 0.05 : 0;
    const to = { x: F.home(lead).x + q * (P.out + big), z: F.cur[lead].z, yaw: q * 6 };
    F.step(lead, c - 0.42 * B, c - 0.02 * B, to, 0.035);
    fpitch[lead].to(c - 0.42 * B, c - 0.3 * B, 0);
    F.step(tch, c + 0.05 * B, c + 0.4 * B, { x: to.x - q * width * P.touch, z: F.cur[tch].z, yaw: 0 }, 0.03);
    fpitch[tch].to(c + 0.15 * B, c + 0.45 * B, 18);
    ev.moves.push([lead, i >= 12 ? 'side_step' : 'step_touch', Math.round(c - 0.42 * B), Math.round(c + 0.4 * B)]);
    // the hips over the lead foot, the arms (the chest and the shoulder) the other way, a bounce
    shx.to(c - 0.42 * B, c, q * P.hip);
    if (i < 12) {
      swing.to(c - 0.5 * B, c, -q);
      twist.to(c - 0.5 * B, c, -q * P.twist);
      const up = q > 0 ? shR : shL, dn = q > 0 ? shL : shR;
      up.to(c - 0.5 * B, c - 0.1 * B, P.shoulder);
      dn.to(c - 0.5 * B, c - 0.1 * B, 0);
      bounce(dip, c, B, P.soft, P.bounce);
    } else {
      // the arm on the step's side thrown up, the other swung across low toward it; the snap on the next count
      const s = lead;
      hands[s].add(c - 0.95 * B, 'carl', G[s].carl).add(c - 0.45 * B, 'side', G[s].side, false).add(c - 0.02 * B, 'up', G[s].up).add(c + 1.45 * B, 'up', G[s].up);
      // (the first arm comes down as the second goes up)
      if (i === 12) hands[s].add(c + 1.85 * B, 'side', G[s].side, false).add(c + 2.4 * B, 'carl', G[s].carl);
      swing.to(c - 0.5 * B, c, q * 0.6);
      twist.to(c - 0.5 * B, c, q * 8);
      shL.to(c - 0.5 * B, c - 0.1 * B, 0); shR.to(c - 0.5 * B, c - 0.1 * B, 0);
      hr.to(c - 0.3 * B, c, q * 8);
      const cs = c + B;
      snap[s].to(cs - 90, cs, 1).to(cs + 40, cs + 220, 0);
      ev.moves.push([s, 'snap', Math.round(cs - 90), Math.round(cs + 220)]);
      (ev.shots ??= []).push(Math.round(cs));
      bounce(dip, c, B, P.soft, P.bounce * 1.5);
      bounce(dip, cs, B, P.soft, P.bounce);
    }
  }
  ev.phases.step_touch = span(cnt(0) - 0.42 * B, cnt(12) - 0.42 * B);
  ev.phases.arm_up = span(cnt(12) - 0.42 * B, cnt(15) + 0.5 * B);
  F.dyn(ev);
  const total = cnt(16) + 400;
  return {
    total,
    shx: (t) => shx.at(t), shz: () => 0, dip: (t) => dip.at(t), lean: () => 1, roll: () => 0, twist: (t) => twist.at(t), yaw: () => 0,
    hp: () => 0, hy: () => 0, hr: (t) => hr.at(t), lw: () => 0, look: () => V(0, 1.5, 3),
    steps: F.steps, flights: [], fpitch, hands, first: 'l', ev, bpm, flips: { move: 0.5, half: 7 },
    shoulders: (t) => [shL.at(t), shR.at(t)],
  };
}

// ---------- the sprinkler ----------
export function sprinklerProg(X: Ctx2, spec: MlbSpec): Prog {
  const { rr } = X;
  const P = SPRINKLER;
  const bpm = Math.round(rr(P.bpm) * 10) / 10;
  const B = 60000 / bpm;
  const ev = evOf();
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const F = stepper(X);
  const a = spec.side, b = other(a), ka = k_(a);
  const T0 = 1300;
  const dip = new Track(0).to(300, 900, P.soft);
  /** The turn (deg, world, + = toward the arm's other side, i.e. across the body). */
  const th = new Track(0).to(500, T0 - 200, P.from);
  // the wide stance: the free side's foot out
  const H = F.home(b);
  F.step(b, 300, 750, { x: H.x - ka * P.wide, z: H.z, yaw: -ka * 8 }, 0.04);
  /** The straight arm out at shoulder height, turned in the chest's frame by its share of the turn. */
  const outG = (g: FkResult, t: number) => {
    const Cf = frameOf(g, 'chest');
    const phi = -ka * P.share.arm * th.at(t) * (Math.PI / 180);
    const d = dir(Cf, Math.sin(phi) + ka * 0.04, -0.03, Math.cos(phi));
    const pt = g.pos[`${a}_shoulder`].clone().addScaledVector(d, P.reach);
    return fnGoal(a, pt, PALM_PT, d, dir(Cf, 0, -1, 0), 20);
  };
  /** The palm on the back of the head, the elbow out. */
  const headG = (g: FkResult) => {
    const k = k_(b);
    const sc = scalp(-75, k * 30, 0.012);
    const pt = sc.p.clone().applyQuaternion(g.rot.head).add(g.pos.head);
    const n = sc.n.clone().applyQuaternion(g.rot.head).negate();
    return fnGoal(b, pt, PALM_PT, dir(frameOf(g, 'head'), -k * 0.6, 0.75, 0.15), n, 20);
  };
  /** Beside the head at the ear, the elbow out (the way up to the back of the head and down from it). */
  const earG = (g: FkResult) => {
    const Hf = frameOf(g, 'head'), k = k_(b);
    return fnGoal(b, at(Hf, k * 0.2, 0.02, -0.02), PALM_PT, dir(Hf, -k * 0.2, 1, 0), dir(Hf, -k, 0, 0), 20);
  };
  /** In front of the chest, the fingers forward (between the rest's fingers down and the ear's up: no half turn through nothing). */
  const liftG = (g: FkResult) => {
    const Cf = frameOf(g, 'chest'), k = k_(b);
    return fnGoal(b, at(Cf, k * 0.2, -0.1, 0.3), PALM_PT, dir(Cf, 0, 0.3, 1), dir(Cf, -k, 0, 0), 20);
  };
  const restG = (s: Side): GF => (g) => asIs(g, s);
  // (the ear on the head's swivel: the last stretch up to the back of the head turns the hand, not the elbow)
  const swH = swOf(X, headG, [-20, 0, 20, 40, 60, 80, 100, 120]);
  const G = { lift: withSw(liftG, swOf(X, liftG)), ear: withSw(earG, swH), out: withSw(outG, swOf(X, outG)), head: withSw(headG, swH) };
  hands[a].add(0, 'rest', restG(a)).add(300, 'rest', restG(a)).add(T0 - 250, 'out', G.out);
  hands[b].add(0, 'rest', restG(b)).add(200, 'rest', restG(b)).add(T0 - 850, 'lift', G.lift, false).add(T0 - 580, 'ear', G.ear, false).add(T0 - 300, 'head', G.head);
  // ---- the rounds: 8 ticks on the eighth notes, then the sweep back ----
  const step = (P.from - P.to) / P.ticks;
  let t = T0;
  for (let r = 0; r < P.rounds; r++) {
    const r0 = t;
    for (let k = 0; k < P.ticks; k++) {
      const tk = r0 + k * 0.5 * B;
      th.to(tk, tk + P.snap, P.from - (k + 1) * step);
      dip.to(tk, tk + 0.4 * P.snap + 40, P.soft + P.bounce).to(tk + P.snap, tk + 0.5 * B - 20, P.soft);
      ev.counts.push(Math.round(tk));
      ev.moves.push([a, 'tick', Math.round(tk), Math.round(tk + P.snap)]);
    }
    const ts = r0 + 4 * B;
    th.to(ts, ts + P.sweep, P.from);
    ev.swirls.push(span(ts, ts + P.sweep));
    ev.phases[`round${r + 1}`] = span(r0, ts + P.sweep);
    t = r0 + 5 * B;
  }
  // ---- the end: the arms down, the foot back ----
  const tE = t;
  th.to(tE - 0.5 * B, tE + 200, 0);
  hands[a].add(tE, 'out', G.out).add(tE + 650, 'rest', restG(a));
  hands[b].add(tE, 'head', G.head).add(tE + 260, 'ear', G.ear, false).add(tE + 520, 'lift', G.lift, false).add(tE + 850, 'rest', restG(b));
  dip.to(tE + 300, tE + 900, 0.008);
  F.step(b, tE + 400, tE + 850, { ...H }, 0.04);
  ev.phases.end = span(tE, tE + 900);
  F.dyn(ev);
  const total = tE + 1100;
  return {
    total,
    shx: () => 0, shz: () => 0, dip: (t2) => dip.at(t2), lean: () => 2, roll: () => 0,
    twist: (t2) => -ka * P.share.twist * th.at(t2), yaw: (t2) => -ka * P.share.yaw * th.at(t2),
    hp: () => 0, hy: () => 0, hr: () => 0, lw: () => 0, look: () => V(0, 1.5, 3),
    steps: F.steps, flights: [], fpitch, hands, first: b, ev, bpm, flips: { move: 0.5, half: 7 },
  };
}
