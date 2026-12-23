// Playing an instrument (docs/instrument.md): "play the guitar", "play air guitar", "play the drums", "play the
// violin", "play the piano", "play the trumpet".
//
// Why: the pose library has no instrument hold. The router staged "play the guitar" with cross_chest / reach_forward /
// point_forward / clap arms (one arm pointing out, then the forearms folded or a hand on the hip), "play the drums"
// and "play the piano" standing and bent over with both arms reaching forward, "play the violin" with cross_chest and
// tilt_left, "play the trumpet" with reach_forward / hand_to_mouth / clap; self-correct added custom arm poses. Nothing
// was held, nothing cycled at the instrument's rate, and the drums and the piano were played standing.
//
// The run of the decision's playing beats is staged here, solved per frame and played raw (a real-motion window, like
// box.ts / clap.ts). The instrument is a frame on the body (props.ts guitarFrame / violinFrame / trumpetFrame: the
// renderer draws the prop on the same frame) or on the seat (props.ts KIT / PIANO); the hands are solved onto it
// (floorreach.solveArm):
//   - guitar (right-handed): the body across the belly over the right hip, the neck up to the left ~26 deg; the
//     fretting (left) hand under the neck ~0.4-0.5 m out along it, the elbow bent ~90-110 deg, changing position each
//     bar with a small press on the beat; the strumming (right) hand over the sound hole, down-up once a beat (~2 Hz,
//     16ths now and then), the forearm on the upper bout; the head down to the neck now and then, a nod on the beat, a
//     sway every two beats, a knee bob and a toe tap on the beat;
//   - air guitar: the same hold without a prop, wilder: a wide stance stepped into, the knees bent, 16th strums, a
//     windmill (the arm circling back, over the top and down across the strings), head banging on the beat; a solo
//     leans back, the neck up, the fretting hand high up the neck, a fast tremolo, the face up;
//   - violin: under the chin on the left shoulder, the head tilted onto it; the left hand under the neck (vibrato,
//     position shifts); the bow arm sawing across the strings over the bridge (long strokes and short ones), a sway;
//   - trumpet: both hands at the mouth (the right on the valves, tapping, the left round the casing), the bell
//     forward, rising on the long notes, a breath between phrases (the shoulders up), a sway and a knee bob;
//   - drums: seated on a stool (chair.ts staging) at a kit: the right stick on the ride in eighths, the left on the
//     snare on 2 and 4, the right foot on the kick (heel down, the toe on the pedal) on 1 and 3, the left foot's
//     hi-hat on 2 and 4; a fill down the toms every other bar into a crash; sticks that cock up and strike down;
//   - piano: seated on a bench at a keyboard ~73 cm high: both hands on the keys (the right melody, the left chords),
//     pressing and stepping along, moving to new positions each phrase; the trunk leaning in and swaying with them, the
//     head down to the keys.
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, clampEuler, fkFull, groundOffset, type FkResult, type JointPose } from './skeleton.js';
import { solveArm, type HandTarget } from './floorreach.js';
import { solveLeg } from './gait.js';
import { slerpEuler } from './motionlib/adapt.js';
import { aimHead } from './handlook.js';
import { JOINTS } from './types.js';
import type { InstrumentObject } from './carry.js';
import { GUITAR, KIT, PIANO, TRUMPET, VIOLIN, bowContact, guitarFrame, leftGripOf, seatPoint, trumpetFrame, violinFrame, type InstFrame, type KitPiece } from './props.js';

/** false = the old behaviour (the beat's picks; env HUMANOID_INSTRUMENT=0). */
export const INSTRUMENT_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_INSTRUMENT !== '0' };

export type InstrumentKind = 'guitar' | 'drums' | 'violin' | 'piano' | 'trumpet';
export interface InstrumentSpec { kind: InstrumentKind; /** air guitar / air drums: no prop, wilder. */ air: boolean }
/** Played seated (chair.ts staging on an implied stool / bench). */
export const SEATED_INSTRUMENTS: ReadonlySet<InstrumentKind> = new Set(['drums', 'piano']);

// ---------- words ----------
const KIND_W: [InstrumentKind, RegExp][] = [
  ['guitar', /\bguitars?\b|\bukuleles?\b|\bbanjos?\b|\bbass guitars?\b/],
  ['drums', /\bdrums?\b|\bdrum ?(?:kit|set)s?\b|\bdrumm(?:ing|er|ers)\b|\bdrumsticks?\b/],
  ['violin', /\bviolins?\b|\bviolas?\b|\bfiddles?\b(?! (?:with|around|about))|\bfiddling\b(?! (?:with|around|about))/],
  ['piano', /\bpianos?\b|\b(?:play|plays|playing|played)\b[^.;]{0,20}\b(?:keyboard|the keys)\b/],
  ['trumpet', /\btrumpets?\b|\bbugles?\b|\bcornets?\b/],
];
/** Drumming the fingers (a fidget), an eardrum, an instrument handled but not played. */
const NOT_INST = /\bdrum\w* (?:(?:his|her|their|your|my|the) )?fingers\b|\bdrum(?:s|med|ming)? (?:on|against) (?:the |a |his |her |their |your )?(?:table|desk|chest|steering|wall|knees?|thighs?)\b|\b(?:oil|ear) ?drums?\b|\b(?:carr\w*|lift\w*|pick\w* up|smash\w*|throw\w*|tun(?:e|es|ed|ing)|buy\w*|sell\w*|clean\w*|polish\w*|pack\w*|unpack\w*|break\w*|mov(?:e|es|ing)|push\w*|drag\w*|hand\w* over)\b[^.;]{0,25}\b(?:guitar|violin|fiddle|trumpet|drums?|piano|ukulele|banjo)\b/;

/** The instrument a prompt plays, or undefined. */
export function instrumentOf(text: string): InstrumentSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (NOT_INST.test(s)) return undefined;
  let best: { kind: InstrumentKind; at: number } | undefined;
  for (const [kind, re] of KIND_W) {
    const m = re.exec(s);
    if (m && (!best || m.index < best.at)) best = { kind, at: m.index };
  }
  if (!best) return undefined;
  return { kind: best.kind, air: /\bair[- ](?:guitar|drum)/.test(s) || (best.kind === 'guitar' && /\b(?:imaginary|invisible|pretend)\b/.test(s) && /\b(?:rock|shred|wild|crazy|solo)\w*/.test(s)) };
}

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string }[] } }
export type InstrumentRole = 'play' | 'drop' | 'rise';
export interface InstrumentBeat { beatIndex: number; role: InstrumentRole; budgetMs?: number; /** air guitar: the beat's words solo (lean back, the neck up). */ solo?: boolean }
export interface InstrumentRun { spec: InstrumentSpec; beats: InstrumentBeat[]; seated: boolean }

const OTHER_W = /\bkick\w*|\bjump\w*|\bleap\w*|\bhop(?:s|ping|ped)?\b|\bwalk\w*|\bstrut\w*|\brun(?:s|ning)?\b|\bjog\w*|\bdanc\w*|\bspin\w*|\btwirl\w*|\bkneel\w*|\bon (?:his|her|their|your|my|one|both) knees?\b|\bbows?\b(?! (?:arm|hand|stroke|across|the strings|back|down|up|change))|\bbowing\b(?! (?:arm|hand|stroke|across|the strings))|\btakes? a bow\b|\bwav(?:e|es|ing)\b(?! (?:the|of) (?:bow|sound))|\bclap\w*|\bstomp\w*|\bmarch\w*|\blies? down\b|(?<!(?:arms?|hands?|sticks?|bow) )\bfalls?\b|\bturns? around\b|\bpick\w* up\b|\bpoint\w* (?:at|to)\b|\bsalut\w*/;
const DROP_W = /\b(?:lowers?|lowering|puts? (?:\w+ )?down|putting (?:\w+ )?down|sets? (?:\w+ )?down|lifts? (?:\w+ )?(?:hands?|sticks?|fingers?) (?:off|from|away)|rests?|resting|relax\w*)\b|\bback (?:to|at) (?:the |his |her |their |your )?sides?\b|\barms? (?:fall|drop)\w*|\bhands? (?:fall|drop)\w*|\b(?:takes?|pulls?|brings?) (?:the \w+ |it )?(?:down|away) from\b/;
const SOLO_W = /\bsolo\w*|\bhigh[- ]notes?\b|\bleans? (?:way |far )?back\b|\bbends? (?:back|the strings?)\b|\bshred\w*/;
const NOT_STANDING = /^(?:squat|kneel_left|kneel_right|sit|jump_tuck|kick_right|march)$/;
const RISE_W = /\bstands? (?:back |straight )?up\b|\bgets? (?:back )?up\b|\brises?\b|\bto (?:his|her|their|your|my) feet\b/;
const wordsOf = (d: { plan: PlanLike }, b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();

/**
 * The playing run of a decision: from the first beat on the spot that does not do something else (walk, jump, kick,
 * kneel, bow, ...) through the following beats, and a beat that lowers the instrument / rests after them; a beat that
 * does something else ends it. Seated instruments get the beat after the run (if any) as the stand-up.
 */
export function instrumentRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): InstrumentRun | undefined {
  if (!INSTRUMENT_STAGING.on || !d.plan) return undefined;
  const spec = instrumentOf(d.prompt);
  if (!spec) return undefined;
  const seated = SEATED_INSTRUMENTS.has(spec.kind);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const still = (b: BeatLike) => (b.root ?? 'stay') === 'stay';
  const onFeet = (b: BeatLike) => still(b) && (seated || !NOT_STANDING.test(b.poses?.legs ?? 'stand'));
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const out: InstrumentBeat[] = [];
  let k = 0;
  for (; k < beats.length; k++) {
    const b = beats[k];
    const w = wordsOf(d, b);
    // a seated instrument's sit-down ("sits at the piano") is part of the run
    // (a violin's "bows" is the bow on the strings; a bow to the audience is not)
    const ww = spec.kind === 'violin' ? w.replace(/\bbow(?:s|ed|ing)?\b(?! (?:to|deeply|low|before|toward|towards|his head|her head|their head|your head))/g, ' stroke ') : w;
    const other = OTHER_W.test(ww) || (!seated && /\bsits?\b|\bsitting\b/.test(ww));
    if (!out.length) {
      if (onFeet(b) && !other) out.push({ beatIndex: b.beatIndex, role: 'play', budgetMs: budget(b), ...(SOLO_W.test(w) ? { solo: true } : {}) });
      continue;
    }
    // a beat that lowers the instrument / lets the arms fall ends the run (its own lowering)
    const drop = DROP_W.test(w) && !/\b(?:strum|play|bow(?:s|ing)? (?:across|the)|saw|hit|strik|drum|tap|press|blow|blast)\w*/.test(w.replace(DROP_W, ' '));
    if (!onFeet(b) || (other && !drop) || (seated && RISE_W.test(w))) break;
    if (drop) { out.push({ beatIndex: b.beatIndex, role: 'drop', budgetMs: budget(b) }); k++; break; }
    out.push({ beatIndex: b.beatIndex, role: 'play', budgetMs: budget(b), ...(SOLO_W.test(w) ? { solo: true } : {}) });
  }
  if (!out.some((b) => b.role === 'play')) return undefined;
  if (seated) {
    // the stand-up: the beat after the run (it has to get up first)
    const last = out[out.length - 1];
    const next = beats.find((b) => b.beatIndex > last.beatIndex);
    if (next) out.push({ beatIndex: next.beatIndex, role: 'rise', budgetMs: budget(next) });
  }
  return { spec, beats: out, seated };
}

/**
 * A move card anchors the plan and it is not an instrument's (a card's own staging keeps it): the air guitar card
 * ('air_guitar') is staged here (its card poses held no guitar: the hands at the chest, the head thrown back).
 */
export function instrumentBlockedByCard(plan: unknown): boolean {
  const a = (plan as { anchor?: { card?: { id?: string; keyPoses?: unknown } } } | undefined)?.anchor;
  if (!a || typeof a !== 'object' || !a.card || !Array.isArray(a.card.keyPoses)) return false;
  return a.card.id !== 'air_guitar';
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function instrumentParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/** The hands come up onto the instrument (ms), and down off it. */
export const INST_MS = { raise: 700, lower: 650, blendIn: 260, seatedIn: 520, seatedOut: 480 } as const;
/** Playing time (ms) of a run: the beats' budgets x1.2 within [min, max] (a standing showcase; air guitar longer). */
const PLAY_SPAN: Record<InstrumentKind | 'air', [number, number]> = { guitar: [5200, 8000], air: [6500, 10000], violin: [5200, 8000], trumpet: [5000, 7600], drums: [5600, 8000], piano: [5600, 8000] };
/** Guitar: the strum (m peak, the strings' half sweep), the tempo range (bpm), the toe tap (deg), the knee bob (m). */
/** Air guitar: the imaginary neck raised higher (deg). */
export const AIR_NECK = 36;
export const STRUM = { amp: 0.065, bpm: [112, 132] as const, toe: 11, bob: 0.012, glanceMs: 900, airAmp: 0.085, windmillMs: [430, 230] as const };
/** Violin: the bow's travel along its stick from the contact to the hand (m), the long and short strokes (ms). */
export const BOW = { near: 0.12, far: 0.5, shortFar: 0.3, longMs: [820, 1150] as const, shortMs: [300, 380] as const };
/** Drums: the stick from the palm to its tip (m), its tilt at the strike (deg down), the lift between strokes (m). */
export const STICK = { len: 0.32, tilt: 12, hover: 0.07, prep: 0.17, bpm: [104, 118] as const, kickToe: 14, hatToe: 9 };
/** Piano: the palm above the key tops (m), the press depth (m), the melody / chord rates (notes / s). */
export const KEYS = { palm: 0.048, press: 0.014, chord: 0.02, rate: [4.2, 5.6] as const };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const ortho = (fingers: Vector3, palm: Vector3) => { const f = fingers.clone().normalize(); const p = palm.clone().addScaledVector(f, -palm.dot(f)).normalize(); return { fingers: f, palm: p }; };
const target = (side: 'l' | 'r', point: Vector3, fingers: Vector3, palm: Vector3): HandTarget => ({ side, point, at: 'palm', ...ortho(fingers, palm) });
/** The palm point (face.ts PALM; props.ts heldPlacement draws the held things there). */
export function palmOf(g: FkResult, s: 'l' | 'r'): Vector3 { return V(0, -0.06, 0.005).applyQuaternion(g.rot[`${s}_wrist`]).add(g.pos[`${s}_wrist`]); }
const FRAME_MS = 1000 / 30;
const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const armOf = (s: 'l' | 'r') => ARMS.filter((a) => a.startsWith(s));
const lowOf = (q: Quaternion) => Math.min(V(...FOOT_HEEL).applyQuaternion(q).y, V(...FOOT_TOE).applyQuaternion(q).y);
const footQ = (yaw: number, pitch: number) => new Quaternion().setFromAxisAngle(V(0, 1, 0), yaw * DEG).multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), pitch * DEG));
type Root = typeof ZERO;

/** A toe tap / pedal stroke (deg of the toe up, heel down) between strokes at times `hits` (the toe down at each). */
function toeAt(hits: readonly number[], t: number, up: number): number {
  let i = 0;
  while (i < hits.length && hits[i] <= t) i++;
  const tp = i > 0 ? hits[i - 1] : -Infinity, tn = i < hits.length ? hits[i] : Infinity;
  // down fast onto the stroke, up after it, ready (up) before the next one
  const a = t - tp, b = tn - t;
  const after = Number.isFinite(tp) ? ss(a / 140) : 1;
  const before = Number.isFinite(tn) ? ss(b / 110) : 1;
  return up * Math.min(after, before);
}

/** The swivel of an arm solve (deg, one per run: the elbow never flips) whose elbow is nearest `elbow`. */
function pickSwivel(j: JointPose, root: Root, T: HandTarget, elbow: Vector3): number {
  let best = { sw: 0, v: Infinity };
  for (let sw = -90; sw <= 90; sw += 15) {
    const r = solveArm(j, root, T, [sw]);
    const g = fkFull({ ...j, ...r.arm } as JointPose, root);
    const v = r.err * 60 + Math.max(0, r.clash) * 80 + g.pos[`${T.side}_elbow`].distanceTo(elbow) * 4 + Math.abs(sw) / 600;
    if (v < best.v) best = { sw, v };
  }
  return best.sw;
}

// ---------- standing instruments: the routine ----------
export interface InstrumentKey { tMs: number; joints: JointPose; beatIndex: number; kind: 'pose' | 'hold'; shoulders?: [number, number] }
export interface InstrumentHeld { object: InstrumentObject; kind: InstrumentObject; side: 'l' | 'r'; t0: number; t1: number }
export interface InstrumentRoutine {
  keys: InstrumentKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The hands on the instrument (ms from the run's start): the raise's end to the lowering's start (or the end). */
  playMs: [number, number];
  /** Strokes (ms): strum down-strokes / bow changes / valve presses / stick hits / key presses. */
  strokesMs: number[];
  /** Held props (ms from the run's start; t1 -1 = to the clip's end). */
  held: InstrumentHeld[];
  /** The run ends playing (the clip's last beat): the window plays to the clip's end. */
  endsUp: boolean;
}
export interface InstrumentInput { run: InstrumentRun; from: JointPose; rest: JointPose; seed?: number; /** The run is not the clip's end: lower the instrument (default: a drop beat does). */ endDown?: boolean }

/** The run's playing time (ms). */
export function playSpanMs(run: InstrumentRun): number {
  const span = PLAY_SPAN[run.spec.air && run.spec.kind === 'guitar' ? 'air' : run.spec.kind];
  const budget = run.beats.filter((b) => b.role === 'play').reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
  return Math.round(Math.max(span[0], Math.min(span[1], budget * 1.2)));
}

interface Section { t0: number; t1: number; kind: 'riff' | 'solo'; windmills: number[] }

export function instrumentRoutine(inp: InstrumentInput): InstrumentRoutine {
  const { run, rest } = inp;
  const kind = run.spec.kind;
  if (SEATED_INSTRUMENTS.has(kind)) throw new Error('instrumentRoutine: seated instruments play on the chair routine (seatedPlay)');
  const air = run.spec.air && kind === 'guitar';
  const R = rng((inp.seed ?? 0) * 7919 + 101);
  const endDown = inp.endDown ?? run.beats.some((b) => b.role === 'drop');
  const P = playSpanMs(run);
  const a0: number = INST_MS.raise, a1 = a0 + P;
  const total = Math.round(a1 + (endDown ? INST_MS.lower : 0));
  const lowerAt = endDown ? a1 : undefined;
  const bpm = kind === 'guitar' ? lerp(STRUM.bpm[0], STRUM.bpm[1], R()) : kind === 'trumpet' ? lerp(100, 120, R()) : lerp(66, 80, R());
  const beat = 60000 / bpm;
  /** Up (0..1): the hands on the instrument. */
  const upAt = (t: number) => Math.min(ss((t - 40) / (a0 - 40)), lowerAt !== undefined ? 1 - ss((t - lowerAt) / INST_MS.lower) : 1);
  const playing = (t: number) => t >= a0 - 60 && (lowerAt === undefined || t <= lowerAt + 60);

  // ---- the air guitar's sections (riff / solo from the beats' words; windmills in the riffs) ----
  const sections: Section[] = [];
  if (air) {
    const play = run.beats.filter((b) => b.role === 'play');
    const sum = play.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
    let t = a0;
    const kinds = play.map((b) => (b.solo ? 'solo' : 'riff') as Section['kind']);
    // no solo named: the middle of the run is one (an air guitar always gets a solo)
    if (!kinds.includes('solo') && kinds.length >= 3) kinds[Math.floor(kinds.length / 2)] = 'solo';
    play.forEach((b, i) => {
      const t1 = i === play.length - 1 ? a1 : t + (P * (b.budgetMs ?? 1300)) / sum;
      sections.push({ t0: t, t1, kind: kinds[i], windmills: [] });
      t = t1;
    });
    if (sections.length === 1 && P > 4000) {
      // one beat: riff, solo, riff
      const s0 = sections[0];
      const m1 = s0.t0 + P * 0.42, m2 = s0.t0 + P * 0.72;
      sections.splice(0, 1, { t0: s0.t0, t1: m1, kind: 'riff', windmills: [] }, { t0: m1, t1: m2, kind: 'solo', windmills: [] }, { t0: m2, t1: s0.t1, kind: 'riff', windmills: [] });
    }
    // a windmill a bar into each riff (and at its end when long enough)
    for (const s of sections) {
      if (s.kind !== 'riff') continue;
      const w = STRUM.windmillMs[0] + STRUM.windmillMs[1];
      const first = s.t0 + Math.max(beat * 2, 600);
      if (first + w + 200 < s.t1) s.windmills.push(first);
      const second = first + beat * 4;
      if (second + w + 300 < s.t1) s.windmills.push(second);
    }
  }
  const sectionAt = (t: number) => sections.find((s) => t >= s.t0 && t < s.t1) ?? sections[sections.length - 1];
  /** The solo's weight at t (0..1, eased in / out over 300 ms). */
  const soloAt = (t: number) => {
    let w = 0;
    for (const s of sections) if (s.kind === 'solo') w = Math.max(w, Math.min(ss((t - s.t0) / 320), ss((s.t1 - t) / 320)));
    return w;
  };
  const windmillAt = (t: number): number | undefined => {
    for (const s of sections) for (const w0 of s.windmills) { const u = (t - w0) / (STRUM.windmillMs[0] + STRUM.windmillMs[1]); if (u >= 0 && u < 1) return t - w0; }
    return undefined;
  };

  // ---- the guitar's chord changes (the fretting hand's place on the neck, a new one each bar) ----
  const chords: { t: number; s: number }[] = [];
  if (kind === 'guitar') {
    let s = 0.22;
    for (let t = a0; t < a1 + 1000; t += beat * 4) {
      chords.push({ t, s });
      s = Math.max(GUITAR.fret[0], Math.min(GUITAR.fret[1], s + (R() < 0.5 ? -1 : 1) * (0.04 + R() * 0.06)));
    }
  }
  const fretS = (t: number) => {
    let i = 0;
    while (i + 1 < chords.length && chords[i + 1].t <= t) i++;
    const c = chords[i], p = i > 0 ? chords[i - 1] : c;
    // a 140 ms slide into the new position, then small finger shifts (a press on each beat)
    return lerp(p.s, c.s, ss((t - c.t) / 140));
  };
  // 16ths for a bar now and then (the guitar), the head down to the neck now and then
  const busyBars = new Set<number>();
  const glances: number[] = [];
  if (kind === 'guitar' && !air) {
    for (let b = 1; b * beat * 4 < P; b++) if (R() < 0.3) busyBars.add(b);
    for (let t = a0 + 500 + R() * 600; t < a1 - STRUM.glanceMs; t += 1900 + R() * 1300) glances.push(t);
  }
  const glanceAt = (t: number) => { let w = 0; for (const g of glances) w = Math.max(w, Math.min(ss((t - g) / 260), ss((g + STRUM.glanceMs - t) / 300))); return w; };

  // ---- the violin's bow strokes (alternating down / up; long ones and short détaché passages) ----
  const strokes: { t0: number; t1: number; down: boolean; far: number }[] = [];
  if (kind === 'violin') {
    let t = a0 + 80, down = true, k = 0;
    while (t < a1 - 200) {
      const short = k > 2 && R() < 0.35;
      const n = short ? 4 : 1;
      for (let i = 0; i < n && t < a1 - 200; i++) {
        const d = short ? lerp(BOW.shortMs[0], BOW.shortMs[1], R()) : lerp(BOW.longMs[0], BOW.longMs[1], R());
        strokes.push({ t0: t, t1: Math.min(a1, t + d), down, far: short ? BOW.shortFar : BOW.far });
        t += d;
        down = !down;
      }
      k++;
    }
  }
  /** The bow's hand distance from the contact along the bow (m) at t. */
  const bowD = (t: number) => {
    if (!strokes.length) return BOW.near;
    if (t <= strokes[0].t0) return BOW.near;
    let i = strokes.findIndex((s) => t >= s.t0 && t < s.t1);
    if (i < 0) i = strokes.length - 1;
    const s = strokes[i];
    const u = clamp01((t - s.t0) / (s.t1 - s.t0));
    // the bow moves at a near-even speed with soft turns (smoothstep blended with linear)
    const e = 0.55 * u + 0.45 * ss(u);
    const near = s.far === BOW.shortFar ? 0.2 : BOW.near;
    return s.down ? lerp(near, s.far, e) : lerp(s.far, near, e);
  };
  const leftShift = (t: number) => {
    // the violin's left hand: a shift every other long stroke, vibrato (6 Hz) on the long notes
    const k = strokes.filter((s) => s.t0 <= t).length;
    const pos = VIOLIN.neck[0] + ((Math.floor(k / 2) % 3) / 2) * (VIOLIN.neck[1] - VIOLIN.neck[0]);
    return pos + 0.005 * Math.sin((2 * Math.PI * t) / 165);
  };

  // ---- the trumpet's phrases (valve presses, the bell up on the long notes, a breath between phrases) ----
  const presses: number[] = [];
  const breaths: number[] = [];
  const longNotes: [number, number][] = [];
  if (kind === 'trumpet') {
    let t = a0 + 150;
    while (t < a1 - 400) {
      const len = 1500 + R() * 900;
      const end = Math.min(a1 - 250, t + len);
      let x = t;
      while (x < end - 450) { presses.push(Math.round(x)); x += (R() < 0.5 ? 0.5 : 0.25) * beat; }
      longNotes.push([end - 420, end]);
      breaths.push(end + 40);
      t = end + 420;
    }
  }
  const pressAt = (t: number) => { let w = 0; for (const p of presses) { const a = t - p; if (a > -50 && a < 140) w = Math.max(w, a < 0 ? ss((a + 50) / 50) : 1 - ss(a / 140)); } return w; };
  const bellAt = (t: number) => { let w = 0; for (const [x, y] of longNotes) w = Math.max(w, Math.min(ss((t - x) / 200), ss((y + 150 - t) / 250))); return w; };
  const breathAt = (t: number) => { let w = 0; for (const b of breaths) w = Math.max(w, Math.min(ss((t - b) / 160), ss((b + 420 - t) / 220))); return w; };

  // ---- the rhythm: down-strokes / taps on the beat ----
  const beatsMs: number[] = [];
  for (let t = a0; t < a1; t += beat) beatsMs.push(Math.round(t));
  const phaseOf = (t: number) => (t - a0) / beat;

  // ---- feet: rest, or (air guitar) a wide stance stepped into ----
  const fr = fkFull(rest, ZERO);
  const restAnk = { l: fr.pos.l_ankle.clone(), r: fr.pos.r_ankle.clone() };
  const flatLow = lowOf(new Quaternion());
  const floorRest = restAnk.l.y + flatLow;
  const STANCE = air ? { l: [0.09, 0.1], r: [-0.08, -0.05], yawL: 14, yawR: -22, dip: 0.035 } : kind === 'violin' ? { l: [0.03, 0.05], r: [-0.02, -0.03], yawL: 8, yawR: -12, dip: 0.012 } : { l: [0.035, 0.02], r: [-0.035, -0.02], yawL: 6, yawR: -8, dip: 0.015 };
  const stepAt = (t: number, s: 'l' | 'r'): { u: number; lift: number } => {
    const [a, b] = s === 'l' ? [40, 380] : [240, 600];
    let u = ss((t - a) / (b - a));
    let lift = t > a && t < b ? Math.sin((Math.PI * (t - a)) / (b - a)) * (air ? 0.05 : 0.02) : 0;
    if (lowerAt !== undefined && t > lowerAt) {
      const [c, d] = s === 'r' ? [lowerAt + 40, lowerAt + 340] : [lowerAt + 260, lowerAt + INST_MS.lower - 20];
      const v = (t - c) / (d - c);
      u = 1 - ss(v);
      lift = v > 0 && v < 1 ? Math.sin(Math.PI * v) * (air ? 0.05 : 0.02) : 0;
    }
    return { u, lift };
  };
  const stanceAt = (t: number) => Math.min(ss(t / 650), lowerAt !== undefined ? 1 - ss((t - lowerAt) / INST_MS.lower) : 1);
  const tapHits = kind === 'violin' ? [] : beatsMs;

  // ---- the body at t ----
  const body = (t: number) => {
    const st = stanceAt(t);
    const play = playing(t) ? Math.min(ss((t - a0 + 60) / 300), lowerAt !== undefined ? 1 - ss((t - lowerAt + 150) / 200) : 1) : 0;
    const ph = phaseOf(t);
    // a sway every two beats, a knee bob on each beat
    const sway = Math.sin(Math.PI * ph) * play;
    const bob = (0.5 + 0.5 * Math.cos(2 * Math.PI * ph)) * play;
    let pitch = 0, yaw = 0, roll = 0, dip = STANCE.dip * st, neckP = 0, neckY = 0, neckR = 0, headP = 0;
    const solo = soloAt(t);
    if (kind === 'guitar' && !air) {
      pitch = 4 * st; yaw = 3 * sway; roll = 1.6 * sway; dip += STRUM.bob * (1 - bob);
      neckP = 6 * st + 3 * Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * ph), 3) * play; headP = 3 * st;
    } else if (air) {
      // a crouched rock stance, head banging on the beat; the solo leans back, the face up
      pitch = lerp(9, -12, solo) * st; yaw = 5 * sway * (1 - solo); roll = 2.5 * sway;
      dip += (0.025 * (1 - bob) + 0.015 * solo) * st;
      const bang = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * ph), 2) * play * (1 - solo) * (windmillAt(t) !== undefined ? 0.3 : 1);
      neckP = lerp(10 + 22 * bang, -26, solo) * st; headP = lerp(4 + 14 * bang, -14, solo) * st;
    } else if (kind === 'violin') {
      // a slow sway with the phrase, the head tilted onto the chinrest
      const sw = Math.sin((2 * Math.PI * t) / 2600) * play;
      pitch = 3 * st; yaw = 4 * sw; roll = 2.5 * sw; dip += 0.008 * (0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 1300)) * play;
      neckP = 12 * st; neckY = 20 * st; neckR = -12 * st; headP = 10 * st;
    } else {
      // trumpet: chest up, a little lean back, the bell up on the long notes, a sway
      const bell = bellAt(t);
      pitch = -4 * st; yaw = 3 * sway; roll = 1.2 * sway; dip += 0.01 * (1 - bob);
      neckP = (-3 - 3 * bell) * st; headP = (-2 - 2.5 * bell) * st;
    }
    return { st, play, pitch, yaw, roll, dip, neckP, neckY, neckR, headP, solo };
  };

  const pose = (t: number, sw: Record<'l' | 'r', number> | undefined): { j: JointPose; shoulders: [number, number] } => {
    const B = body(t);
    const j = { ...rest } as JointPose;
    j.hips = clampEuler('hips', [rest.hips[0] + B.pitch * 0.25, rest.hips[1] + B.yaw * 0.5, rest.hips[2] + B.roll * 0.3]);
    j.spine = clampEuler('spine', [rest.spine[0] + B.pitch * 0.4, rest.spine[1] + B.yaw * 0.3, rest.spine[2] + B.roll * 0.4]);
    j.chest = clampEuler('chest', [rest.chest[0] + B.pitch * 0.35, rest.chest[1] + B.yaw * 0.2, rest.chest[2] + B.roll * 0.3]);
    j.neck = clampEuler('neck', [rest.neck[0] + B.neckP * 0.55, rest.neck[1] + B.neckY * 0.5 - B.yaw * 0.6, rest.neck[2] + B.neckR * 0.5 - B.roll * 0.5]);
    j.head = clampEuler('head', [rest.head[0] + B.neckP * 0.45 + B.headP, rest.head[1] + B.neckY * 0.5 - B.yaw * 0.4, rest.head[2] + B.neckR * 0.5 - B.roll * 0.3]);
    // ---- the legs: each foot planted (stepped into the stance), the knees bobbing, a toe tap on the beat ----
    for (const s of ['l', 'r'] as const) {
      const { u, lift } = stepAt(t, s);
      const off = STANCE[s];
      const yawS = (s === 'l' ? STANCE.yawL : STANCE.yawR) * u;
      const toe = s === 'r' && B.play > 0 ? toeAt(tapHits, t, air ? 0 : STRUM.toe) * B.play : 0;
      const q0 = footQ(yawS, 0);
      const a = V(restAnk[s].x + off[0] * u, floorRest + B.dip - flatLow, restAnk[s].z + off[1] * u);
      // the toe comes up about the heel (the heel stays on the floor)
      const heel = a.clone().add(V(...FOOT_HEEL).applyQuaternion(q0));
      const q = footQ(yawS, -toe);
      const ank = heel.sub(V(...FOOT_HEEL).applyQuaternion(q));
      ank.y += lift;
      solveLeg(j, ZERO, s, ank, q, 0);
    }
    // ---- the arms onto the instrument ----
    const w = upAt(t);
    let shoulders: [number, number] = [0, 0];
    if (kind === 'trumpet') { const br = breathAt(t) * B.play; shoulders = [0.018 * br, 0.018 * br]; }
    if (air && B.solo > 0) shoulders = [0.01 * B.solo, 0.01 * B.solo];
    if (w > 0.001 && sw) {
      const g = fkFull(j, ZERO);
      const T = targetsAt(g, t, B);
      // the head down to the guitar's neck now and then (aimed at the fretting hand)
      if (kind === 'guitar' && !air) {
        const gl = glanceAt(t) * w;
        if (gl > 0.001) {
          const a = aimHead(j, T.l.point.clone().lerp(T.r.point, 0.25), 0.3);
          j.neck = slerpEuler(j.neck, a.neck, gl);
          j.head = slerpEuler(j.head, [a.head[0], a.head[1], a.head[2] - 6], gl);
        }
      }
      for (const s of ['l', 'r'] as const) {
        const r = solveArm(j, ZERO, T[s], [sw[s]]);
        for (const n of armOf(s)) {
          const solved = (r.arm[n] ?? j[n]) as Euler;
          j[n] = w >= 0.999 ? solved : slerpEuler(rest[n], solved, w);
        }
      }
    }
    return { j, shoulders };
  };

  /** The hands' targets on the instrument at t (the body already posed: g = its fk). */
  const targetsAt = (g: FkResult, t: number, B: ReturnType<typeof body>): Record<'l' | 'r', HandTarget> => {
    if (kind === 'guitar') {
      const F = guitarFrame(g, air ? lerp(AIR_NECK, 50, B.solo) : GUITAR.neckUp);
      const ph = phaseOf(t);
      // fretting: a new place each bar, a small press on each beat; the solo high up the neck with vibrato
      const s = lerp(fretS(t), 0.07, B.solo) + (air ? 0.006 * B.solo * Math.sin((2 * Math.PI * t) / 150) : 0);
      const press = 0.006 * Math.pow(Math.max(0, Math.cos(2 * Math.PI * ph)), 4) * B.play;
      const lp = leftGripOf('guitar', F, s).addScaledVector(F.t, -press);
      const L = target('l', lp, F.u.clone().multiplyScalar(0.75).addScaledVector(F.t, 0.6), F.u.clone().addScaledVector(F.t, -0.25));
      // strumming: down-up over the sound hole once a beat (16ths in a busy bar / an air riff), the wrist turning with it
      const hole = F.o.clone().addScaledVector(F.n, GUITAR.hole).addScaledVector(F.t, GUITAR.top + 0.04);
      const bar = Math.floor(ph / 4);
      const rate = air ? (B.solo > 0.5 ? 4 : 2) : busyBars.has(bar) ? 2 : 1;
      const amp = (air ? lerp(STRUM.airAmp, 0.015, B.solo) : busyBars.has(bar) ? STRUM.amp * 0.6 : STRUM.amp) * B.play;
      // the stroke: cos (down through the strings on the beat), a little faster on the way down
      const x = ph * rate;
      const c = Math.cos(2 * Math.PI * (x - 0.05 * Math.sin(2 * Math.PI * x)));
      let rp = hole.clone().addScaledVector(F.u, amp * c).addScaledVector(F.n, -0.01 * c);
      const vel = -Math.sin(2 * Math.PI * x);
      let fingers = F.u.clone().multiplyScalar(-0.85).addScaledVector(F.t, -0.45).addScaledVector(F.n, 0.2 + 0.25 * vel * B.play);
      let palm = F.t.clone().negate().addScaledVector(F.n, 0.3);
      const wm = air ? windmillAt(t) : undefined;
      if (wm !== undefined) {
        // the windmill: the arm circles back, up over the top and down across the strings (fast at the end)
        const sh = g.pos.r_shoulder;
        const up = V(0, 1, 0).applyQuaternion(g.rot.chest), fw = V(0, 0, 1).applyQuaternion(g.rot.chest), right = V(-1, 0, 0).applyQuaternion(g.rot.chest);
        const [u1, u2] = STRUM.windmillMs;
        const th = wm < u1 ? 1.45 * Math.PI * ss(wm / u1) * 0.98 + 0.02 * Math.PI * (wm / u1) : 1.45 * Math.PI + 0.55 * Math.PI * Math.pow((wm - u1) / u2, 1.3);
        const d0 = hole.clone().sub(sh);
        const r0 = d0.length();
        const rr = lerp(r0, 0.6, Math.sin(Math.min(Math.PI, th * 0.5 + 0.0)));
        // the circle in the plane of down and back (the hand passes behind, over the shoulder, then down in front)
        const down = up.clone().negate();
        const p = sh.clone().addScaledVector(down, rr * Math.cos(th)).addScaledVector(fw, -rr * Math.sin(th)).addScaledVector(right, 0.1 * Math.sin(th / 2));
        const k = Math.min(ss(wm / 120), ss((u1 + u2 - wm) / 60));
        rp = rp.clone().lerp(p, k);
        fingers = fingers.clone().lerp(p.clone().sub(sh).normalize(), k);
        palm = palm.clone().lerp(fw.clone().negate(), k);
      }
      const Rt = target('r', rp, fingers, palm);
      return { l: L, r: Rt };
    }
    if (kind === 'violin') {
      const F = violinFrame(g);
      const lp = leftGripOf('violin', F, leftShift(t));
      const L = target('l', lp, F.t.clone().multiplyScalar(0.9).addScaledVector(F.n, 0.25), F.u.clone().negate());
      // the bow across the strings over the bridge: its stick perpendicular to the strings (b = -u), the hand on it
      const b = F.u.clone().negate();
      // a string crossing now and then (the bow tips around the strings' axis)
      const cross = 0.12 * Math.sin((2 * Math.PI * t) / 3100);
      const bb = b.clone().addScaledVector(F.t, cross).normalize();
      const c = bowContact(F);
      const d = lerp(0.22, bowD(t), B.play);
      const rp = c.clone().addScaledVector(bb, d).addScaledVector(F.t, 0.03);
      const Rt = target('r', rp, bb.clone().negate().multiplyScalar(0.75).addScaledVector(F.t, -0.55), F.t.clone().negate().addScaledVector(bb, -0.2));
      return { l: L, r: Rt };
    }
    // trumpet: the right hand's fingers on the valves (pressing), the left round the valve casing
    const F = trumpetFrame(g);
    const pr = pressAt(t) * B.play;
    const valves = F.o.clone().addScaledVector(F.n, TRUMPET.valves);
    // the palm behind and above the valves, the fingers forward and down onto the buttons (pressing)
    const rp = valves.clone().addScaledVector(F.n, -0.05).addScaledVector(F.t, 0.03 - 0.01 * pr).addScaledVector(F.u, -0.04);
    const Rt = target('r', rp, F.n.clone().multiplyScalar(0.85).addScaledVector(F.t, -0.4 - 0.15 * pr).addScaledVector(F.u, 0.2), F.t.clone().negate().addScaledVector(F.u, 0.6));
    const L = target('l', leftGripOf('trumpet', F), F.t.clone().multiplyScalar(0.8).addScaledVector(F.n, 0.35), F.u.clone().negate());
    return { l: L, r: Rt };
  };

  // ---- the swivel of each arm (one per run): elbows where a player's are ----
  const swivel: Record<'l' | 'r', number> = { l: 0, r: 0 };
  {
    const tRef = a0 + 2 * beat;
    const { j } = pose(tRef, undefined);
    const g = fkFull(j, ZERO);
    const B = body(tRef);
    const T = targetsAt(g, tRef, B);
    const C = (x: number, y: number, z: number) => V(x, y, z).applyQuaternion(g.rot.chest).add(g.pos.chest);
    if (kind === 'guitar') {
      const F = guitarFrame(g);
      // the strumming forearm across the upper bout (the elbow on its edge, out to the right); the fretting elbow down and out
      swivel.r = pickSwivel(j, ZERO, T.r, F.o.clone().addScaledVector(F.n, -0.2).addScaledVector(F.u, 0.18).addScaledVector(F.t, -0.02));
      swivel.l = pickSwivel(j, ZERO, T.l, T.l.point.clone().add(V(0.06, -0.24, -0.1)));
    } else if (kind === 'violin') {
      swivel.l = pickSwivel(j, ZERO, T.l, T.l.point.clone().add(V(-0.04, -0.24, -0.12)));
      swivel.r = pickSwivel(j, ZERO, T.r, C(-0.3, -0.06, 0.12));
    } else {
      // trumpet: the elbows down and a little out
      swivel.l = pickSwivel(j, ZERO, T.l, C(0.25, -0.13, 0.1));
      swivel.r = pickSwivel(j, ZERO, T.r, C(-0.33, -0.1, 0.04));
    }
  }

  // ---- frames (30 fps, plus a key at each beat) ----
  const times = new Set<number>();
  for (let i = 0; i <= Math.ceil(total / FRAME_MS); i++) times.add(Math.min(total, Math.round(i * FRAME_MS)));
  for (const b of beatsMs) times.add(b);
  const ts = [...times].sort((a, b) => a - b).filter((x, i, a) => i === 0 || x > a[i - 1]);
  const beatMs = new Map<number, [number, number]>();
  {
    const pl = run.beats.filter((b) => b.role === 'play');
    const drop = run.beats.find((b) => b.role === 'drop');
    const end = drop && lowerAt !== undefined ? lowerAt : total;
    const sum = pl.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
    let a = 0;
    for (const b of pl) { const z = a + (end * (b.budgetMs ?? 1300)) / sum; beatMs.set(b.beatIndex, [Math.round(a), Math.round(z)]); a = z; }
    if (drop) beatMs.set(drop.beatIndex, [Math.round(end), total]);
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const keys: InstrumentKey[] = [];
  for (const [ki, tt] of ts.entries()) {
    const { j, shoulders } = pose(tt, swivel);
    let out = j;
    if (tt < INST_MS.blendIn) {
      const u = ss(tt / INST_MS.blendIn);
      out = Object.fromEntries(JOINTS.map((n) => [n, slerpEuler(inp.from[n], j[n], u)])) as JointPose;
    }
    keys.push({ tMs: tt, joints: out, beatIndex: beatAt(tt), kind: ki === ts.length - 1 ? 'pose' : 'hold', ...(shoulders[0] > 0.0005 || shoulders[1] > 0.0005 ? { shoulders: [Math.round(shoulders[0] * 1e4) / 1e4, Math.round(shoulders[1] * 1e4) / 1e4] as [number, number] } : {}) });
  }
  const strokesMs = kind === 'violin' ? strokes.map((s) => Math.round(s.t0)) : kind === 'trumpet' ? presses : beatsMs;
  const held: InstrumentHeld[] = [];
  const t1 = lowerAt === undefined ? -1 : total;
  if (!air) {
    if (kind === 'guitar') held.push({ object: 'guitar', kind: 'guitar', side: 'l', t0: 0, t1 });
    if (kind === 'violin') {
      held.push({ object: 'violin', kind: 'violin', side: 'l', t0: Math.round(a0 * 0.35), t1: lowerAt === undefined ? -1 : Math.round(lowerAt + INST_MS.lower * 0.75) });
      held.push({ object: 'bow', kind: 'bow', side: 'r', t0: Math.round(a0 * 0.75), t1: lowerAt === undefined ? -1 : Math.round(lowerAt + INST_MS.lower * 0.25) });
    }
    if (kind === 'trumpet') held.push({ object: 'trumpet', kind: 'trumpet', side: 'l', t0: Math.round(a0 * 0.35), t1: lowerAt === undefined ? -1 : Math.round(lowerAt + INST_MS.lower * 0.75) });
  }
  return { keys, durationMs: total, beatMs, playMs: [a0, lowerAt ?? total], strokesMs, held, endsUp: lowerAt === undefined };
}

// ---------- seated instruments: the play over the chair routine ----------
/** The ChairRun of a seated instrument run: the first beat sits (on a stool / a bench), the rest are seated, a rise stands. */
export function chairRunOfInstrument(run: InstrumentRun): { beats: { beatIndex: number; role: 'sit' | 'seated' | 'rise'; budgetMs?: number }[]; seat: 'stool' | 'bench' } {
  return {
    beats: run.beats.map((b, i) => ({ beatIndex: b.beatIndex, role: b.role === 'rise' ? 'rise' : i === 0 ? 'sit' : 'seated', ...(b.budgetMs !== undefined ? { budgetMs: b.budgetMs } : {}) })),
    seat: run.spec.kind === 'drums' ? 'stool' : 'bench',
  };
}

interface SeatKey { tMs: number; joints: JointPose; offset: { x: number; z: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface SeatedPlayInput {
  run: InstrumentRun;
  /** chair.ts chairRoutine's output for chairRunOfInstrument(run). */
  chair: { keys: SeatKey[]; durationMs: number; seat: { x: number; z: number; h: number }; seatedMs: [number, number][]; beatMs: Map<number, [number, number]>; endsSeated: boolean };
  rest: JointPose;
  seed?: number;
  /** The run opens the clip: it starts seated at the instrument (the sit-down is cut: no stepping through the kit). */
  startSeated?: boolean;
}
export interface SeatedPlay {
  keys: SeatKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  playMs: [number, number];
  strokesMs: number[];
  /** Stick hits / key presses per hand (ms) and their pieces (drums). */
  hits: { side: 'l' | 'r' | 'kick' | 'hat'; tMs: number; piece?: KitPiece }[];
  held: InstrumentHeld[];
}

/** The playing surface point a stick tip strikes (seat frame): a drum near its centre, a cymbal on its bow / edge. */
export function strikePoint(p: KitPiece): Vector3 {
  const d = KIT[p];
  const k = p === 'ride' ? 0.55 : p === 'hihat' ? 0.62 : p === 'crash' ? 0.82 : 0.3;
  const tl = d.tilt * DEG;
  return V(d.x, d.y + 0.008 - k * d.r * Math.sin(tl), d.z - k * d.r * Math.cos(tl));
}

/**
 * The seated play: the chair routine's seated window carries the instrument (the arms solved onto the kit / the keys,
 * the trunk leaning in, the head, the pedal foot); the window is stretched to the run's playing time.
 */
export function seatedPlay(inp: SeatedPlayInput): SeatedPlay {
  const { run, rest } = inp;
  let chair = inp.chair;
  if (inp.startSeated && chair.seatedMs.length) {
    // cut the sit-down: the run starts on the seat (the landing's end at 0)
    const cut = chair.seatedMs[0][0] + 550;
    const at0 = chair.keys.filter((k) => k.tMs <= cut).pop() ?? chair.keys[0];
    const keys = [{ ...at0, tMs: 0 }, ...chair.keys.filter((k) => k.tMs > cut).map((k) => ({ ...k, tMs: k.tMs - cut }))];
    const bm = new Map<number, [number, number]>();
    for (const [bi, [x, y]] of chair.beatMs) bm.set(bi, [Math.max(0, x - cut), Math.max(0, y - cut)]);
    chair = { ...chair, keys, durationMs: chair.durationMs - cut, beatMs: bm, seatedMs: chair.seatedMs.map(([x, y]) => [Math.max(0, x - cut) - 550, y < 0 ? y : y - cut] as [number, number]) };
  }
  const kind = run.spec.kind;
  const R = rng((inp.seed ?? 0) * 7919 + 211);
  const P = playSpanMs(run);
  const seated0 = chair.seatedMs[0]?.[0] ?? 0;
  const a = seated0 + 550 + 120;
  const riseB = run.beats.find((b) => b.role === 'rise');
  const dropB = run.beats.find((b) => b.role === 'drop');
  const bEnd = dropB ? chair.beatMs.get(dropB.beatIndex)?.[0] : riseB ? chair.beatMs.get(riseB.beatIndex)?.[0] : chair.durationMs;
  const b0 = Math.max(a + 400, bEnd ?? chair.durationMs);
  const delta = Math.max(0, Math.round(P + INST_MS.seatedIn - (b0 - a)));
  const b = b0 + delta;
  // ---- stretch the chair keys: everything after b0 moves by delta (the seated hold before it is held longer) ----
  const shifted: SeatKey[] = chair.keys.map((k) => (k.tMs > b0 ? { ...k, tMs: k.tMs + delta } : k));
  const beatMs = new Map<number, [number, number]>();
  for (const [bi, [x, y]] of chair.beatMs) beatMs.set(bi, [x > b0 ? x + delta : x, y >= b0 ? y + delta : y]);
  const durationMs = chair.durationMs + delta;
  const baseAt = (t: number): SeatKey => {
    // the last chair key at or before t (inside the stretch: the one at b0)
    const tq = t > b0 && t <= b ? b0 : t;
    let best = shifted[0];
    for (const k of shifted) { if (k.tMs <= tq + 0.5) best = k; else break; }
    return best;
  };
  // (a run that ends the clip seated plays to the end)
  const toEnd = chair.endsSeated && !dropB;
  const wAt = (t: number) => Math.min(ss((t - a) / INST_MS.seatedIn), toEnd ? 1 : ss((b - t) / INST_MS.seatedOut));
  const p0 = a + INST_MS.seatedIn * 0.8, p1 = toEnd ? b : b - INST_MS.seatedOut * 0.9;
  const seat = { x: chair.seat.x, z: chair.seat.z, yaw: 0 };
  const W = (v: Vector3) => seatPoint(seat, v.x, v.y, v.z);

  // ---- the program ----
  const hits: SeatedPlay['hits'] = [];
  let bpm = 0;
  if (kind === 'drums') {
    bpm = lerp(STICK.bpm[0], STICK.bpm[1], R());
    const beat = 60000 / bpm, e8 = beat / 2;
    let bar = 0;
    // (the last bar may be cut short by the window's end: its hits up to there)
    const end = p1 - 120;
    for (let t0 = p0; t0 < end - e8; t0 += beat * 4, bar++) {
      const fill = bar % 2 === 1 && t0 + beat * 4 <= end;
      const crash = bar > 0 && bar % 2 === 0;
      for (let i = 0; i < 8; i++) {
        const t = t0 + i * e8;
        if (t > end) break;
        if (fill && i >= 4) {
          // the fill: down the toms (R rack, L rack, R floor, L snare)
          const seq: [('l' | 'r'), KitPiece][] = [['r', 'rack'], ['l', 'rack'], ['r', 'floor'], ['l', 'snare']];
          const [s, pc] = seq[i - 4];
          hits.push({ side: s, tMs: t, piece: pc });
          continue;
        }
        if (i === 0 && crash) hits.push({ side: 'l', tMs: t, piece: 'crash' });
        hits.push({ side: 'r', tMs: t, piece: 'ride' });
        if (i === 2 || i === 6) hits.push({ side: 'l', tMs: t, piece: 'snare' });
      }
      const kick = R() < 0.5 ? [0, 4, 5] : [0, 4];
      for (const i of kick) if (t0 + i * e8 <= end) hits.push({ side: 'kick', tMs: t0 + i * e8 });
      if (!fill) for (const i of [2, 6]) if (t0 + i * e8 <= end) hits.push({ side: 'hat', tMs: t0 + i * e8 });
    }
    hits.sort((x, y) => x.tMs - y.tMs);
  } else {
    // piano: the right hand's melody (notes stepping along), the left's chords on the beat
    bpm = lerp(84, 100, R());
    const beat = 60000 / bpm;
    const rate = lerp(KEYS.rate[0], KEYS.rate[1], R());
    for (let t = p0 + 80; t < p1 - 120; t += 1000 / rate * (R() < 0.25 ? 2 : 1)) hits.push({ side: 'r', tMs: t });
    for (let t = p0; t < p1 - 150; t += beat * (R() < 0.3 ? 2 : 1)) hits.push({ side: 'l', tMs: t });
    hits.sort((x, y) => x.tMs - y.tMs);
  }
  const handHits = (s: 'l' | 'r') => hits.filter((h) => h.side === s);
  const kickMs = hits.filter((h) => h.side === 'kick').map((h) => h.tMs);
  const hatMs = hits.filter((h) => h.side === 'hat').map((h) => h.tMs);

  // ---- the drum sticks: the tip on its piece at each hit, cocked up between them ----
  const stickTip = (s: 'l' | 'r', t: number): { tip: Vector3; lift: number } => {
    const hs = handHits(s);
    const home: KitPiece = s === 'r' ? 'ride' : 'snare';
    let i = 0;
    while (i < hs.length && hs[i].tMs <= t) i++;
    const prev = i > 0 ? hs[i - 1] : undefined, next = i < hs.length ? hs[i] : undefined;
    const pA = strikePoint(prev?.piece ?? next?.piece ?? home), pB = strikePoint(next?.piece ?? prev?.piece ?? home);
    let lift: number, mix: number;
    if (!prev || !next) {
      lift = STICK.hover; mix = prev ? 0 : 1;
      if (prev) lift = STICK.hover * ss((t - prev.tMs) / 140);
      if (next) lift = Math.max(STICK.hover * 0.6, prepLift(next.tMs - t));
    } else {
      const d = next.tMs - prev.tMs;
      const u = (t - prev.tMs) / d;
      mix = ss((u - 0.12) / 0.62);
      if (d <= 420) lift = (0.05 + 0.12 * clamp01((d - 140) / 280)) * Math.pow(Math.sin(Math.PI * u), 0.75);
      else lift = Math.max(STICK.hover * ss((t - prev.tMs) / 140), prepLift(next.tMs - t));
    }
    return { tip: W(pA.clone().lerp(pB, mix)), lift };
  };
  /** The up-stroke before a hit `dt` ms ahead (0 at the hit, prep height ~120 ms before it). */
  function prepLift(dt: number): number {
    if (dt <= 0) return 0;
    if (dt < 120) return STICK.prep * Math.pow(dt / 120, 0.8);
    if (dt < 300) return STICK.hover + (STICK.prep - STICK.hover) * (1 - ss((dt - 120) / 180)) + 0 * dt;
    return STICK.hover;
  }

  // ---- the piano hands: a place on the keys per phrase, each note a press and a step ----
  const phrases: { t: number; l: number; r: number }[] = [];
  if (kind === 'piano') {
    for (let t = p0 - 400; t < p1 + 2000; t += 1500 + R() * 1100) phrases.push({ t, l: lerp(0.12, 0.34, R()), r: -lerp(0.06, 0.3, R()) });
  }
  const placeAt = (s: 'l' | 'r', t: number) => {
    let i = 0;
    while (i + 1 < phrases.length && phrases[i + 1].t <= t) i++;
    const c = phrases[i], p = i > 0 ? phrases[i - 1] : c;
    return lerp(p[s], c[s], ss((t - c.t) / 320));
  };
  const keyHand = (s: 'l' | 'r', t: number): { x: number; press: number } => {
    const hs = handHits(s);
    let press = 0, step = 0, n = 0;
    for (const h of hs) {
      const dt = t - h.tMs;
      if (dt < -60) break;
      n++;
      if (dt < 180) press = Math.max(press, dt < 0 ? ss((dt + 60) / 60) : 1 - ss(dt / 180));
    }
    // the melody steps along the keys (a seeded walk, +-2.5 cm per note); the chords stay
    if (s === 'r') step = 0.025 * Math.sin(n * 2.1) + 0.015 * Math.sin(n * 0.7);
    return { x: placeAt(s, t) + step, press: press * (s === 'r' ? KEYS.press : KEYS.chord) };
  };

  // ---- the frames: the chair keys outside the window, new keys inside it (30 fps plus the hits) ----
  const times = new Set<number>();
  for (const k of shifted) if (k.tMs >= a && k.tMs <= b) times.add(k.tMs);
  for (let t = a; t <= b; t += FRAME_MS) times.add(Math.round(t));
  for (const h of hits) if (h.tMs > a && h.tMs < b) { times.add(Math.round(h.tMs)); times.add(Math.round(h.tMs - 50)); times.add(Math.round(h.tMs + 60)); }
  const ts = [...times].sort((x, y) => x - y).filter((x, i, arr) => i === 0 || x > arr[i - 1]);
  const swivel: Record<'l' | 'r', number | undefined> = { l: undefined, r: undefined };
  const beatAt = (tt: number) => { for (const [bi, [x, y]] of beatMs) if (tt >= x && tt < y) return bi; return run.beats[run.beats.length - 1].beatIndex; };
  const overlay = (t: number): SeatKey => {
    const base = baseAt(t);
    const w = wAt(t);
    const j = { ...base.joints } as JointPose;
    const root0 = { x: base.offset.x, y: 0, z: base.offset.z, yaw: 0 };
    const root: Root = { ...root0, y: groundOffset(base.joints, root0) };
    // the trunk leans in (and, at the piano, sways with the hands); the hips stay on the seat
    let lean = 0, yaw = 0, roll = 0;
    if (kind === 'drums') {
      lean = 6; const ph = ((t - p0) * bpm) / 60000;
      lean += 1.5 * Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * ph), 2);
    } else {
      const mid = (keyHand('l', t).x + keyHand('r', t).x) / 2;
      lean = 8 + 2.5 * Math.sin((2 * Math.PI * t) / 3400); yaw = mid * 18; roll = -mid * 10 + 1.2 * Math.sin((2 * Math.PI * t) / 2300);
    }
    j.spine = clampEuler('spine', [j.spine[0] + 0.55 * lean * w, j.spine[1] + 0.5 * yaw * w, j.spine[2] + 0.5 * roll * w]);
    j.chest = clampEuler('chest', [j.chest[0] + 0.45 * lean * w, j.chest[1] + 0.5 * yaw * w, j.chest[2] + 0.5 * roll * w]);
    // the head: down to the snare / the keys, a nod on the beat (the drums)
    const g0 = fkFull(j, root);
    const look = kind === 'drums' ? W(strikePoint('snare')).add(V(0, 0.05, 0)) : W(V((keyHand('l', t).x + keyHand('r', t).x) / 2, PIANO.keysY, PIANO.keysZ + 0.06));
    // aimHead works in the zero root: shift the look point by the root
    const ah = aimHead({ ...j }, look.clone().sub(V(root.x, root.y, root.z)), 0.35);
    void g0;
    const nod = kind === 'drums' ? 5 * Math.pow(0.5 + 0.5 * Math.cos((2 * Math.PI * (t - p0) * bpm) / 60000), 3) : 0;
    // (the eyes do the rest: a full pitch onto the keys / the snare reads as hunched over them)
    const hk = kind === 'drums' ? 0.62 : 0.55;
    j.neck = slerpEuler(j.neck, clampEuler('neck', [ah.neck[0] * hk + nod * 0.5, ah.neck[1], ah.neck[2]]), w);
    j.head = slerpEuler(j.head, clampEuler('head', [ah.head[0] * hk + nod * 0.5, ah.head[1], ah.head[2]]), w);
    // the pedal feet (heel down, the toe on the pedal): the kick on the right, the hi-hat on the left
    if (kind === 'drums') {
      for (const [s, hs, up] of [['r', kickMs, STICK.kickToe], ['l', hatMs, STICK.hatToe]] as const) {
        const toe = toeAt(hs, t, up) * w;
        if (toe < 0.05) continue;
        const f = fkFull(j, root);
        const qf = f.rot[`${s}_ankle`].clone();
        const heel = V(...FOOT_HEEL).applyQuaternion(qf).add(f.pos[`${s}_ankle`]);
        const q = qf.clone().multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), -toe * DEG));
        solveLeg(j, root, s, heel.clone().sub(V(...FOOT_HEEL).applyQuaternion(q)), q, 0);
      }
    }
    // the arms onto the kit / the keys
    if (w > 0.001) {
      const g = fkFull(j, root);
      for (const s of ['l', 'r'] as const) {
        const k = s === 'l' ? 1 : -1;
        let T: HandTarget;
        if (kind === 'drums') {
          const { tip, lift } = stickTip(s, t);
          // the stick from the hand (toward its shoulder, a little out) down onto the tip at the strike
          const sh = g.pos[`${s}_shoulder`];
          const flat = V(tip.x - (sh.x + k * 0.08), 0, tip.z - sh.z).normalize();
          const tl = STICK.tilt * DEG;
          const hand0 = tip.clone().addScaledVector(flat, -STICK.len * Math.cos(tl)).add(V(0, STICK.len * Math.sin(tl), 0));
          const hand = hand0.clone().add(V(0, 0.38 * lift, 0)).addScaledVector(flat, -0.02 * lift / STICK.prep);
          const tipUp = tip.clone().add(V(0, lift, 0));
          const dir = tipUp.clone().sub(hand).normalize();
          T = target(s, hand, dir, V(-k * 0.35, -1, 0));
        } else {
          const kh = keyHand(s, t);
          const p = W(V(kh.x, PIANO.keysY + KEYS.palm - kh.press, PIANO.keysZ + 0.065));
          T = target(s, p, V(k * 0.12, -0.5, 0.86), V(0, -1, 0.25));
        }
        if (swivel[s] === undefined) {
          const sh = g.pos[`${s}_shoulder`];
          swivel[s] = pickSwivel(j, root, T, sh.clone().add(V(k * 0.12, -0.25, kind === 'drums' ? 0.1 : 0.12)));
        }
        const r = solveArm(j, root, T, [swivel[s]!]);
        for (const n of armOf(s)) {
          const solved = (r.arm[n] ?? j[n]) as Euler;
          j[n] = w >= 0.999 ? solved : slerpEuler(base.joints[n], solved, w);
        }
      }
    }
    return { tMs: t, joints: j, offset: base.offset, beatIndex: beatAt(t), kind: 'hold' };
  };
  const keys: SeatKey[] = [];
  for (const k of shifted) if (k.tMs < a) keys.push(k);
  // (the stretched seated hold: keys inside the window come from the overlay)
  for (const t of ts) keys.push(overlay(t));
  for (const k of shifted) if (k.tMs > b) keys.push(k);
  if (chair.endsSeated && keys[keys.length - 1].tMs < durationMs) keys.push(overlay(durationMs));
  keys.sort((x, y) => x.tMs - y.tMs);
  const strokesMs = hits.filter((h) => h.side === 'l' || h.side === 'r').map((h) => Math.round(h.tMs));
  const held: InstrumentHeld[] = [];
  if (kind === 'drums' && !run.spec.air) for (const s of ['l', 'r'] as const) held.push({ object: 'stick', kind: 'stick', side: s, t0: Math.round(a + INST_MS.seatedIn * 0.3), t1: toEnd ? -1 : Math.round(b - INST_MS.seatedOut * 0.3) });
  return { keys, durationMs, beatMs, playMs: [a, b], strokesMs, hits: hits.map((h) => ({ ...h, tMs: Math.round(h.tMs) })), held };
}
