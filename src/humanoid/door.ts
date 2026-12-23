// Door interactions (docs/door.md): "open a door and walk through" / "open the door", "push open a door", "pull a
// door open", "knock on a door" (then open it), "close the door behind you" and "lock / unlock the door with a key" are
// staged for the whole clip, solved per frame, with a door drawn in front (props.ts doorObject: a frame with short wall
// stubs and a glazed leaf on its hinges, a lever or a knob on both faces; the leaf's angle is animated in the clip).
//
// Why: the library has no door, so the beats picked the nearest arm poses (audit; out/door/before, seeds 5001-5006).
// "open a door and walk through" reached forward (reach_forward) with a trunk twist and then marched in place or
// stepped forward: no door, no handle, the hand never closed on anything, and nothing was walked through; "pull a door
// open" reached and then crossed the arm over the chest; "knock on a door" held a reach at chest height with no raps.
//
// The door is in a wall plane 1.36 m ahead of the start (run frame: +z forward, +x the character's left). The opening
// hand's side has the handle (a right hand: the handle on the right, the hinges on the left). The leaf turns about the
// hinge's vertical axis: away from the body for a push, toward it for a pull. The body is solved per frame on the fall
// pass's body model (fall.solveBody with a heading, the feet planted or stepping, the trunk lean / twist; the palm on a
// goal through ball.ts solveHand in the body's heading frame; the head aimed through handlook.aimHead):
//   - the approach: three steps to a stance 0.5 m from the door, the eyes on the handle, the hand coming up to it;
//   - the grip: the palm over a lever (pressed 30 deg down) or round a knob (turned 50 deg), the hand solved onto the
//     handle every frame while the leaf turns;
//   - push: the leaf swings away (to ~42 deg on the handle, then let go: it coasts to ~85), the body stepping into the
//     doorway behind the hand, then three steps through on the latch side, clear of the leaf and the jambs;
//   - pull: the weight back, two steps back and out to the latch side (outside the leaf's sweep) while the leaf swings
//     toward the body (to ~55 deg on the handle, then let go: it coasts to ~80), then a turn back and four steps through;
//   - close behind: through a push door, a turn toward the hinges, the hand on the inside lever, the leaf swung shut
//     (let go at ~28 deg, it latches);
//   - knock: the fist up at head height on the latch stile, 2-4 raps at ~4.5 Hz (the knuckles on the leaf, the wrist
//     cocking back between), a pause (the head tilted, listening), sometimes a second, shorter knock, then the opening;
//   - lock / unlock: the key (carried in the hand) into the cylinder under the handle, a quarter turn and back, out;
//     a lock tries the handle after (the lever goes down, the door rattles shut); an unlock opens it and walks through.
// No mocap; the timings are of ordinary door use (a door opened and walked through in ~2.5-3.5 s, knocks 4-5 Hz).
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { ANKLE_HEIGHT, DEG, OFFSETS, clampEuler, eulerToQuat, quatToEuler, type JointPose } from './skeleton.js';
import { ankleFrom } from './gait.js';
import { solveBody, type ArmDir, type Body, type LegPlant } from './fall.js';
import { aimHead } from './handlook.js';
import { armSwing, ctxOf, solveHand, type Ctx, type Goal } from './ball.js';
import { slerpEuler } from './motionlib/adapt.js';
import { PALM_PT } from './groom.js';
import { clearArmsOfTorso } from './throw.js';
import { DOOR_PROPS, KEY_HAND } from './props.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_DOOR=0). */
export const DOOR_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_DOOR !== '0' };

export type DoorKind = 'open' | 'knock' | 'lock';
export interface DoorSpec {
  /** open (and walk through), knock (then open and walk through), lock / unlock with a key. */
  kind: DoorKind;
  /** The hand on the handle (the right unless the words name the left). */
  side: 'l' | 'r';
  /** Named push / pull (else from the script's words, else by seed). */
  swing?: 'push' | 'pull';
  /** Named lever / knob (else by seed). */
  handle?: 'lever' | 'knob';
  /** Walk through after it opens (else: stand holding it open). */
  through: boolean;
  /** Turn and close it behind (a push door). */
  closeBehind?: boolean;
  /** An unlock (then open and walk through) rather than a lock. */
  unlock?: boolean;
  /** A named number of raps ("knock three times"). */
  raps?: number;
}

/**
 * The door (m): the clear opening, the leaf (width, height, thickness), the jambs (width, depth), the lever's height,
 * its rose's inset from the latch edge, how far the lever / the knob stands off the leaf's face, the lever's length,
 * the knob's height, the key cylinder's height, the wall stubs' width / height, the wall plane ahead of the start.
 */
export const DOOR = { ...DOOR_PROPS, dist: 1.36 } as const;
/** The hinge's x (run frame) from the door's centre, by the hinge side's sign. */
const HINGE_X = DOOR.leaf / 2;

// ---------- words ----------
const DOOR_N = /\bdoor(?:way)?s?\b/;
/** Doors of things / the door as a figure of speech: left alone. */
const NOT_DOOR = /\b(?:car|truck|van|taxi|cab|bus|train|fridge|refrigerator|freezer|oven|microwave|dishwasher|washer|dryer|cupboard|cabinet|closet|wardrobe|locker|garage|trap|revolving|sliding|elevator|lift|barn|cellar|shower|stall|safe|vault)[- ]?doors?\b|\btrapdoor|\bdoor[- ]?dash\w*|\bdoors? (?:to|for|of|on) (?:new|opportunit\w*|possibilit\w*|success|ideas?|the (?:future|past|idea|possibility|world)|change|growth|innovation|dialogue|negotiations?|talks|that|this|him|her|them|us|me|you|discussion|love|happiness|freedom|knowledge)\b|\bbehind closed doors\b|\bopen doors\b|\bdoors? (?:open|close) (?:for|to)\b|\b(?:knock|kick|break|bust|bash|smash)\w* (?:the |a )?doors? (?:down|in)\b|\b(?:kick|break|bust|smash)\w* (?:down |in )?(?:the |a )?door\b|\bdoor (?:prize|knocker|hinge|handle) \w+ing\b|\bcarr(?:y|ies|ied|ying)\b|\bhands? (?:are |were )?full\b/;
const VERB = '(?:open(?:s|ed|ing)?|push(?:es|ed|ing)?|pull(?:s|ed|ing)?|shov(?:e|es|ed|ing)|clos(?:e|es|ed|ing)|shut(?:s|ting)?|knock(?:s|ed|ing)?|rap(?:s|ped|ping)?|(?:un)?lock(?:s|ed|ing)?|walk(?:s|ed|ing)?|go(?:es|ing)?|went|step(?:s|ped|ping)?|head(?:s|ed|ing)?|pass(?:es|ed|ing)?|come(?:s)?|came|coming)';
/** A door verb on a door: "open the door", "push open a door", "knock on the door", "lock the front door", "walk through the doorway". */
const ACT_W = new RegExp(`\\b${VERB}\\b(?:\\s+(?:\\w+|\\w+'s)){0,4}?\\s+door(?:way)?s?\\b|\\bdoor(?:way)?s?\\s+(?:\\w+\\s+){0,1}(?:open|shut|closed?)\\b`);
const KNOCK_W = /\b(?:knock(?:s|ed|ing)?|rap(?:s|ped|ping)?|bang(?:s|ed|ing)?|pound(?:s|ed|ing)?)\b(?:\s+\w+){0,3}?\s+(?:on|at|upon)\s+(?:\w+\s+){0,2}?doors?\b|\bknock(?:s|ed|ing)?\s+(?:on\s+)?(?:the|a)\s+(?:\w+\s+)?door\b/;
const LOCK_W = /\b(?:un)?lock(?:s|ed|ing)?\s+(?:\w+\s+){0,2}?doors?\b|\b(?:turn|put|insert|stick)\w*\s+(?:the|a|your|his|her|their)\s+key\b|\bkey\s+in(?:to)?\s+(?:the\s+)?(?:lock|door)\b|\bdoors?\b.*\bwith (?:a|the|your|his|her|their) key\b/;
const UNLOCK_W = /\bunlock\w*/;
const PULL_W = /\bpull(?:s|ed|ing)?\b/;
const PUSH_W = /\bpush(?:es|ed|ing)?\b|\bshov(?:e|es|ed|ing)\b|\bshoulder(?:s|ed|ing)?\b/;
const BEHIND_W = /\b(?:clos|shut)\w*\b(?:\s+\w+){0,4}?\s+behind\b|\b(?:clos|shut)\w*\s+(?:the |a )?door\b.*\b(?:after|behind) (?:you|yourself|him|her|them|me)\b|\bthen (?:clos|shut)\w*\b|\band (?:clos|shut)\w* (?:it|the door)\b/;
const STAY_W = /\bhold\w* (?:the |a )?door(?: open)? for\b|\b(?:peek|peep|peer)\w*\b|\blook\w* (?:in|out|inside|outside)\b|\banswer\w* (?:the |a )?door\b|\bopen\w* (?:the |a )?door (?:a crack|a little|slightly)\b|\b(?:don't|do not|without) (?:walk|go|step)\w*\b/;
const LEVER_W = /\blever\b|\bhandle\b/;
const KNOB_W = /\bknob\b|\bdoorknob\b/;
const LEFT_W = /\bleft hand\b|\bleft[- ]handed\b|\bwith (?:your|his|her|their|the) left\b/;
const N_W: Record<string, number> = { once: 1, twice: 2, two: 2, three: 3, thrice: 3, four: 4 };

/** The door interaction a prompt names, or undefined. */
export function doorOf(text: string): DoorSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  // "next door" / "door to door" are places, not this door
  const s = s0.replace(/\bnext[- ]door\b/g, ' ').replace(/\bdoor[- ]to[- ]door\b/g, ' ');
  if (!DOOR_N.test(s) || NOT_DOOR.test(s)) return undefined;
  const knock = KNOCK_W.test(s), lock = LOCK_W.test(s), act = ACT_W.test(s);
  if (!knock && !lock && !act) return undefined;
  const unlock = UNLOCK_W.test(s);
  // a lock (not an unlock) is done at the closed door; an unlock opens it after
  const kind: DoorKind = knock ? 'knock' : lock ? 'lock' : 'open';
  // a door only closed / locked without opening is not staged unless it is closed behind (the door has to be opened first)
  const closeOnly = /\b(?:clos|shut)\w*\b/.test(s) && !/\bopen\w*|\bpush\w*|\bpull\w*|\bthrough\b|\bbehind\b|\bafter (?:you|yourself)\b|\bknock\w*|\block\w*/.test(s);
  if (closeOnly) return undefined;
  // a bare push / pull on a door ("push a heavy door", "pull the door") is effort.ts's hard push / pull: the door is
  // staged when it is opened, walked through, knocked on or locked
  if (!knock && !lock && /\b(?:push|pull|shov)\w*/.test(s) && !/\bopen\w*|\bthrough\b|\bbehind\b|\b(?:walk|go|step|head|pass)\w*\b/.test(s)) return undefined;
  const spec: DoorSpec = { kind, side: LEFT_W.test(s) ? 'l' : 'r', through: !STAY_W.test(s) };
  if (PULL_W.test(s)) spec.swing = 'pull';
  else if (PUSH_W.test(s)) spec.swing = 'push';
  if (KNOB_W.test(s)) spec.handle = 'knob';
  else if (LEVER_W.test(s)) spec.handle = 'lever';
  if (kind !== 'lock' && BEHIND_W.test(s) && spec.swing !== 'pull') { spec.closeBehind = true; spec.swing = 'push'; spec.through = true; }
  if (kind === 'lock') { if (unlock) spec.unlock = true; else spec.through = false; }
  if (kind === 'knock') {
    const m = /\b(once|twice|thrice|two|three|four)\b(?: times)?/.exec(s);
    if (m) spec.raps = N_W[m[1]];
  }
  return spec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface DoorBeat { beatIndex: number; budgetMs?: number }
export interface DoorRun { spec: DoorSpec; beats: DoorBeat[] }

/** The door run: every beat of the clip (the prompt names the door; the door is there for the whole clip). */
export function doorRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): DoorRun | undefined {
  if (!DOOR_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec = doorOf(d.prompt);
  if (!spec) return undefined;
  // the script's words may say which way it opens
  if (!spec.swing) {
    const words = [...(d.plan.script?.beats.map((b) => b.action) ?? []), ...d.plan.beats.map((b) => b.phrase)].join(' ; ').toLowerCase();
    if (/\bdoor\b/.test(words) || /\bhandle\b/.test(words)) {
      if (PULL_W.test(words) && !PUSH_W.test(words)) spec.swing = 'pull';
      else if (PUSH_W.test(words) && !PULL_W.test(words)) spec.swing = 'push';
    }
  }
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function doorParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- helpers ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const HIPS_Y = OFFSETS.hips[1];
const REACH = 0.812;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
/** A heading turn (deg, + = toward +x, the character's left) of a vector about +y. */
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const r1 = (x: number) => Math.round(x * 10) / 10 + 0;
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;

/** Monotone cubic through (t, v) keys (Fritsch-Carlson; flat beyond the ends). */
function track(keys: readonly (readonly [number, number])[]): (x: number) => number {
  const ks = [...keys].sort((a, b) => a[0] - b[0]).filter((k, i, a) => i === 0 || k[0] - a[i - 1][0] > 1e-6);
  const n = ks.length;
  const xs = ks.map((k) => k[0]), ys = ks.map((k) => k[1]);
  if (n === 1) return () => ys[0];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = [0];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(0);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

// ---------- the door's geometry (run frame) ----------
/** The door of a run: the wall plane z, the hinge side's x sign, the leaf's turn sign when it opens, the handle. */
export interface DoorGeo { z: number; hs: 1 | -1; sigma: 1 | -1; handle: 'lever' | 'knob'; push: boolean }
/** The leaf's turn (deg, about +y at the hinge) at an opening of `a` deg. */
export const leafYaw = (G: DoorGeo, a: number) => G.sigma * a;
/** A point on the leaf (run frame): `s` m from the hinge toward the latch edge, `d` m off its middle plane toward the near face (the start side), height y. */
export function leafPoint(G: DoorGeo, a: number, s: number, d: number, y: number): Vector3 {
  const loc = V(-G.hs * s, y, -d);
  const p = yawV(leafYaw(G, a), V(loc.x, 0, loc.z));
  return V(G.hs * HINGE_X + p.x, y, G.z + p.z);
}
/** A leaf-local direction (x toward the hinge... as built: +x = -hs * toward the latch) turned with the leaf. */
const leafDir = (G: DoorGeo, a: number, v: Vector3) => yawV(leafYaw(G, a), v);
/** The face's outward normal (the near face's points to the start side). */
const faceOut = (G: DoorGeo, a: number, face: 1 | -1) => leafDir(G, a, V(0, 0, -face));
/** Toward the latch edge along the leaf. */
const toLatch = (G: DoorGeo, a: number) => leafDir(G, a, V(-G.hs, 0, 0));

/**
 * The hand on the handle (a goal for the palm): a lever (the palm on top of the bar, the fingers over it toward the
 * leaf; pressed `press` deg down) or a knob (the palm round it facing the leaf, the fingers up and toward the hinges,
 * turned `press` deg), on the near (+1) / far (-1) face, at opening `a`.
 */
function handleGoal(G: DoorGeo, a: number, face: 1 | -1, press: number, k: number): Goal {
  const out = faceOut(G, a, face), lat = toLatch(G, a), up = V(0, 1, 0);
  const off = DOOR.t / 2 + DOOR.out;
  if (G.handle === 'lever') {
    // the bar runs from the rose toward the hinges; the grip is 6 cm along it, lower by the press
    const g0 = 0.06;
    const b = press * DEG;
    const rose = leafPoint(G, a, DOOR.leaf - DOOR.inset, face * off, DOOR.lever);
    const bar = rose.clone().addScaledVector(lat, -g0 * Math.cos(b)).addScaledVector(up, -g0 * Math.sin(b));
    const pt = bar.clone().addScaledVector(up, 0.024).addScaledVector(out, 0.012);
    const fingers = out.clone().multiplyScalar(-0.93).addScaledVector(up, -0.36 - 0.4 * Math.sin(b)).normalize();
    const palm = ortho(V(0, -1, 0).addScaledVector(out, -0.15).addScaledVector(lat, 0.6 * Math.sin(b) * 0), fingers);
    return { pt, palm, fingers, sw: -25 };
  }
  // a knob: gripped like a handshake round it (the palm on its latch side facing the hinges, the fingers round its
  // far side toward the leaf, the thumb over the top), turned about its stem (the forearm's roll)
  const c = leafPoint(G, a, DOOR.leaf - DOOR.inset, face * off, DOOR.knob);
  const tw = face * press * DEG * 0.9;
  // (the palm over its top, half turned in; the turn rolls it in further, a supination)
  const roll = (v: Vector3) => v.applyAxisAngle(out, tw);
  const fingers = roll(out.clone().multiplyScalar(-0.95).addScaledVector(up, -0.3).normalize());
  const palm = ortho(roll(V(0, -1, 0).addScaledVector(lat, -0.8)), fingers);
  const pt = c.clone().addScaledVector(palm, -0.035).addScaledVector(out, 0.01);
  return { pt, palm, fingers, sw: -30 };
}

/** The handle's grip point for the palm (run frame / the door's local frame with z = 0): handleGoal's point. */
export function handleGrip(G: DoorGeo, a: number, face: 1 | -1, press: number): Vector3 { return handleGoal(G, a, face, press, -G.hs).pt; }

/** The fist on the leaf for a knock: the knuckles `gap` m off the near face at the knock spot, the wrist cocked back by `cock` (0..1). */
function knockGoal(G: DoorGeo, k: number, gap: number, cock: number, y: number): Goal {
  const out = faceOut(G, 0, 1);
  const spot = leafPoint(G, 0, DOOR.leaf - 0.085, DOOR.t / 2, y);
  const fingers = out.clone().negate().addScaledVector(V(0, 1, 0), 0.15 + 0.55 * cock).normalize();
  const palm = ortho(V(-k, -0.25, 0), fingers);
  // the knuckles are ~5 cm ahead of the palm's centre along the fingers (the fist)
  const pt = spot.clone().addScaledVector(out, gap).addScaledVector(fingers, -0.052);
  return { pt, palm, fingers, sw: -35 };
}

/** The key's tip in the cylinder (`depth` m in), the blade turned `turn` deg (a goal for the palm through KEY_HAND). */
function keyGoal(G: DoorGeo, k: number, depth: number, turn: number, back: number): Goal {
  const out = faceOut(G, 0, 1);
  const hole = leafPoint(G, 0, DOOR.leaf - DOOR.inset, DOOR.t / 2 + 0.012, DOOR.key);
  const tip = hole.clone().addScaledVector(out, -depth + back);
  const fingers = out.clone().negate();
  // the palm faces in (thumb up) and turns about the key's axis
  const palm = ortho(V(-k, 0, 0).applyAxisAngle(fingers, k * turn * DEG), fingers);
  const thumb = k > 0 ? palm.clone().cross(fingers) : fingers.clone().cross(palm);
  const [n, f, z] = KEY_HAND.at;
  const pt = tip.clone().addScaledVector(fingers, -(f - PALM_PT[1]) - KEY_HAND.len).addScaledVector(palm, -(n - PALM_PT[0])).addScaledVector(thumb, -(z - PALM_PT[2]));
  return { pt, palm, fingers, sw: -30 };
}

// ---------- the walk ----------
interface Spot { x: number; z: number; yaw: number }
interface Step { s: 'l' | 'r'; t0: number; t1: number; to: Spot; arc?: number }
/** The foot's spot under a body centre (the rest stance turned with the heading). */
function footSpot(C: Ctx, s: 'l' | 'r', c: { x: number; z: number; yaw: number }, lead = 0): Spot {
  const o = yawV(c.yaw, V(C.foot[s].x, 0, C.foot[s].z + lead));
  return { x: c.x + o.x, z: c.z + o.z, yaw: c.yaw };
}
/** The body centre a foot's spot implies. */
const centreOf = (C: Ctx, s: 'l' | 'r', f: Spot) => { const o = yawV(f.yaw, V(C.foot[s].x, 0, C.foot[s].z)); return { x: f.x - o.x, z: f.z - o.z }; };

interface Feet { at: (t: number) => { l: LegPlant; r: LegPlant }; spot: (s: 'l' | 'r', t: number) => Spot; steps: Step[] }
function feetOf(C: Ctx, steps: Step[]): Feet {
  const init: Record<'l' | 'r', Spot> = { l: { x: C.foot.l.x, z: C.foot.l.z, yaw: 0 }, r: { x: C.foot.r.x, z: C.foot.r.z, yaw: 0 } };
  const by = { l: steps.filter((x) => x.s === 'l').sort((a, b) => a.t0 - b.t0), r: steps.filter((x) => x.s === 'r').sort((a, b) => a.t0 - b.t0) };
  const one = (s: 'l' | 'r', t: number): { spot: Spot; plant: LegPlant } => {
    let cur = init[s];
    for (const st of by[s]) {
      if (t >= st.t1) { cur = st.to; continue; }
      if (t > st.t0) {
        const u = (t - st.t0) / (st.t1 - st.t0), w = ss(u);
        const dist = Math.hypot(st.to.x - cur.x, st.to.z - cur.z);
        const arc = st.arc ?? (dist > 0.2 ? 0.07 : 0.035);
        const sp = { x: lerp(cur.x, st.to.x, w), z: lerp(cur.z, st.to.z, w), yaw: lerp(cur.yaw, st.to.yaw, w) };
        // the toe-off (heel up), the swing's arc, the heel strike (a short pivot / shuffle barely lifts)
        const pitch = dist > 0.2 ? 22 * (1 - ss(u / 0.35)) * (u < 0.5 ? 1 : 0) - 8 * bump(u, 0.55, 1.08) : 6 * bump(u, 0, 0.6);
        return { spot: sp, plant: { kind: 'plant', x: sp.x, z: sp.z, pitch, yaw: sp.yaw, lift: arc * Math.sin(Math.PI * clamp01(u)) ** 0.8 } };
      }
      break;
    }
    return { spot: cur, plant: { kind: 'plant', x: cur.x, z: cur.z, pitch: 0, yaw: cur.yaw, lift: 0 } };
  };
  return { at: (t) => ({ l: one('l', t).plant, r: one('r', t).plant }), spot: (s, t) => one(s, t).spot, steps };
}
/** The pelvis's path from the feet: keys at the start and after each landing (the stance's centre). */
function pelvisOf(C: Ctx, F: Feet, extra: [number, number, number][] = []): { x: (t: number) => number; z: (t: number) => number } {
  const ks: [number, number, number][] = [[0, 0, 0]];
  const ts = [...new Set(F.steps.flatMap((st) => [st.t0, st.t1 + 50]))].sort((a, b) => a - b);
  for (const t of ts) {
    const a = centreOf(C, 'l', F.spot('l', t + 1)), b = centreOf(C, 'r', F.spot('r', t + 1));
    // (mid-step: where the stance is going, i.e. the next landing's centre is reached at its landing)
    ks.push([t, (a.x + b.x) / 2, (a.z + b.z) / 2]);
  }
  for (const e of extra) { const i = ks.findIndex((k) => Math.abs(k[0] - e[0]) < 1); if (i >= 0) ks[i] = e; else ks.push(e); }
  ks.sort((a, b) => a[0] - b[0]);
  return { x: track(ks.map((k) => [k[0], k[1]])), z: track(ks.map((k) => [k[0], k[2]])) };
}

// ---------- the frame and its solve ----------
type Arm = Goal | ArmDir;
const isDir = (a: Arm): a is ArmDir => (a as ArmDir).kind === 'dir';
interface DFrame {
  px: number; pz: number; hy: number; yaw: number;
  /** Trunk pitch (deg, + forward), roll, twist (the chest's turn against the pelvis, + left). */
  lean: number; roll?: number; twist?: number;
  legs: { l: LegPlant; r: LegPlant };
  arms: { l: Arm; r: Arm };
  look?: { pt: Vector3; w: number };
  head?: { pitch?: number; yaw?: number; roll?: number };
}
const trunkOf = (lean: number, roll = 0, twist = 0) => ({ pelvis: [lean * 0.45, twist * 0.2, roll] as Euler, spine: [lean * 0.32, twist * 0.4, -roll * 0.5] as Euler, chest: [lean * 0.23, twist * 0.4, -roll * 0.3] as Euler });
/** A planted foot's pitch so its ankle is within REACH of the hip (the heel comes up, the toe stays). */
function reachPitch(lg: LegPlant, hip: Vector3, p0: number): number {
  for (let p = Math.max(0, p0); p <= 58; p += 0.5) {
    const a = ankleFrom({ x: lg.x, z: lg.z, yaw: lg.yaw ?? 0 }, p).pos;
    a.y += lg.lift ?? 0;
    if (a.distanceTo(hip) <= REACH) return p;
  }
  return 58;
}
interface Solved { joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; err: { l: number; r: number } }
function solveDoorFrame(C: Ctx, F: DFrame, wrist0: { l?: Euler; r?: Euler }): Solved {
  const tr = trunkOf(F.lean, F.roll ?? 0, F.twist ?? 0);
  const qp = eulerToQuat(tr.pelvis);
  const legs = { l: { ...F.legs.l }, r: { ...F.legs.r } };
  for (const s of ['l', 'r'] as const) {
    if (legs[s].lift ?? 0) continue;
    const hip = V(F.px, F.hy, F.pz).add(yawV(F.yaw, V(...OFFSETS[`${s}_hip`]).applyQuaternion(qp)));
    legs[s].pitch = reachPitch(legs[s], hip, legs[s].pitch);
  }
  const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
  const B: Body = { px: F.px, pz: F.pz, hy: F.hy, yaw: F.yaw, ...tr, neck: [0, 0, 0], head: [0, 0, 0], legs, arms: { l: isDir(F.arms.l) ? F.arms.l : REST, r: isDir(F.arms.r) ? F.arms.r : REST }, ground: 'lift' };
  const fr = solveBody(B, C.rest, undefined, 'lift');
  const j = { ...fr.joints } as JointPose;
  const root = fr.root;
  const toLoc = (p: Vector3) => yawV(-root.yaw, V(p.x - root.x, 0, p.z - root.z)).setY(p.y);
  const err = { l: NaN, r: NaN };
  for (const s of ['l', 'r'] as const) {
    const a = F.arms[s];
    if (isDir(a)) continue;
    const g: Goal = { pt: toLoc(a.pt), palm: yawV(-root.yaw, a.palm), fingers: yawV(-root.yaw, a.fingers), sw: a.sw };
    const r = solveHand(j, root.y, s, g, wrist0[s]);
    Object.assign(j, r.arm);
    err[s] = r.err;
  }
  if (F.look && F.look.w > 0.001) {
    const tl = toLoc(F.look.pt).sub(V(0, root.y, 0));
    const a = aimHead(j, tl);
    j.neck = slerpEuler(j.neck, a.neck, F.look.w);
    j.head = slerpEuler(j.head, a.head, F.look.w);
  }
  return { joints: j, root, err };
}
/** Head offsets after the aim (deg), split between the neck and the head. */
function addHead(j: JointPose, h: DFrame['head']): void {
  if (!h) return;
  const p = h.pitch ?? 0, y = h.yaw ?? 0, r = h.roll ?? 0;
  if (!p && !y && !r) return;
  const on = (n: 'neck' | 'head', share: number) => { j[n] = clampEuler(n, quatToEuler(eulerToQuat(j[n]).multiply(eulerToQuat([p * share, y * share, r * share] as Euler)))); };
  on('neck', 0.45);
  on('head', 0.55);
}

// ---------- the program ----------
/** A hand key: from its time the hand blends toward the next key's goal (equal goals hold; a goal may move with t). */
interface HKey { t: number; g: (t: number) => Goal }
function handAt(keys: HKey[], t: number): Goal {
  if (t <= keys[0].t) return keys[0].g(t);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t <= b.t) return a.g === b.g ? a.g(t) : blendG(a.g(t), b.g(t), ramp(t, a.t, b.t));
  }
  return keys[keys.length - 1].g(t);
}
function blendG(a: Goal, b: Goal, u: number): Goal {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const fingers = a.fingers.clone().lerp(b.fingers, u).normalize();
  return { pt: a.pt.clone().lerp(b.pt, u), palm: ortho(a.palm.clone().lerp(b.palm, u), fingers), fingers, sw: lerp(a.sw, b.sw, u) };
}

export interface DoorEvents { grip: number; release: number; open: [number, number]; knocks: number[]; close?: [number, number]; latch?: number; key?: { in: number; turn: number; out: number }; through?: [number, number] }
interface Prog {
  dur: number;
  G: DoorGeo;
  frame: (t: number) => DFrame;
  /** The opening (deg, >= 0) and the lever's press / the knob's turn (deg). */
  angle: (t: number) => number;
  press: (t: number) => number;
  events: DoorEvents;
  /** The hand on a handle / the leaf / the key in the lock (ms). */
  grips: [number, number][];
  held: { object: 'key'; kind: 'key'; side: 'l' | 'r'; t0: number; t1: number }[];
  inEnd: number; moveEnd: number;
}

function program(C: Ctx, spec: DoorSpec, seed: number): Prog {
  const R = rng(seed * 61 + 17);
  const s = spec.side, k = sx(s), o = other(s);
  const push = spec.swing ? spec.swing === 'push' : R() < 0.55;
  const handle = spec.handle ?? (R() < 0.6 ? 'lever' : 'knob');
  const hs = (-k) as 1 | -1;
  const G: DoorGeo = { z: DOOR.dist, hs, sigma: (push ? hs : -hs) as 1 | -1, handle, push };
  const Dz = G.z;
  const steps: Step[] = [];
  const yawK: [number, number][] = [[0, 0]];
  const angK: [number, number][] = [[0, 0]];
  const pressK: [number, number][] = [[0, 0]];
  const pelX: [number, number, number][] = [];
  const leanK: [number, number][] = [[0, 0]];
  const twistK: [number, number][] = [[0, 0]];
  const hk: HKey[] = [];
  const lookK: { t: number; pt: (t: number) => Vector3 }[] = [];
  const knocks: number[] = [];
  const held: Prog['held'] = [];
  const grips: [number, number][] = [];
  const ev: DoorEvents = { grip: 0, release: 0, open: [0, 0], knocks };
  let listen: [number, number] | undefined;
  const spotAt = (sd: 'l' | 'r', x: number, z: number, yaw = 0, lead = 0) => footSpot(C, sd, { x, z, yaw }, lead);
  const st = (sd: 'l' | 'r', t0: number, t1: number, to: Spot, arc?: number) => steps.push({ s: sd, t0, t1, to, ...(arc !== undefined ? { arc } : {}) });

  // the free hand swings with the walk (a goal path for the busy hand when it is not on the door)
  let feet: Feet | undefined;
  let pel: ReturnType<typeof pelvisOf> | undefined;
  const yawT = () => track(yawK);
  let yawF: (t: number) => number = () => 0;
  const swingAmt = (sd: 'l' | 'r', t: number) => {
    if (!feet) return 0;
    const y = yawF(t);
    const fwd = (q: Spot) => yawV(-y, V(q.x, 0, q.z)).z;
    const d = fwd(feet.spot(other(sd), t)) - fwd(feet.spot(sd, t));
    return Math.max(-1, Math.min(1, d / 0.5));
  };
  const swingG = (sd: 'l' | 'r') => (t: number): Goal => {
    const a = 16 * swingAmt(sd, t) * DEG;
    const y = yawF(t), px = pel!.x(t), pz = pel!.z(t);
    const kk = sx(sd);
    const L = 0.56;
    const loc = V(kk * 0.2, C.hyStand + 0.42 - L * Math.cos(a) * 0.98 - 0.12 * 0, 0.02 + L * Math.sin(a));
    loc.y = C.hyStand - 0.125 + L * (1 - Math.cos(a));
    const w = yawV(y, V(loc.x, 0, loc.z));
    return { pt: V(px + w.x, loc.y, pz + w.z), palm: yawV(y, V(-kk, 0, 0.1)), fingers: yawV(y, V(0, -Math.cos(a), Math.sin(a) + 0.05)), sw: -40 };
  };
  const ahead = (t: number) => { const y = yawF(t); const d = yawV(y, V(0, 0, 3)); return V(pel!.x(t) + d.x, 1.45, pel!.z(t) + d.z); };

  // ----- the approach: three steps to the stance in front of the door -----
  const xs = k * 0.13;
  const zs = Dz - 0.42;
  st(s, 280, 760, spotAt(s, xs * 0.5, zs * 0.48, 0, 0.0));
  st(o, 700, 1190, spotAt(o, xs, zs, 0, 0.02));
  st(s, 1130, 1500, spotAt(s, xs, zs, 0, -0.05));
  let t = 1500;
  hk.push({ t: 0, g: swingG(s) }, { t: 1000, g: swingG(s) });
  lookK.push({ t: 0, pt: ahead }, { t: 500, pt: () => leafPoint(G, 0, DOOR.leaf - DOOR.inset, DOOR.t / 2, 1.0) });

  const nearGrip = (face: 1 | -1) => (tt: number) => handleGoal(G, angF(tt), face, pressF(tt), k);
  let angF: (t: number) => number = () => 0;
  let pressF: (t: number) => number = () => 0;
  const handleLook = (tt: number) => leafPoint(G, angF(tt), DOOR.leaf - DOOR.inset, DOOR.t / 2, 1.0);

  // ----- the knock -----
  if (spec.kind === 'knock') {
    const n1 = spec.raps ?? 2 + Math.floor(R() * 3);
    const P = 205 + R() * 35;
    const y = 1.5 + R() * 0.06;
    const tUp = t - 250, tC = tUp + 420;
    const cocked = () => knockGoal(G, k, 0.07, 0.6, y);
    hk.push({ t: tUp, g: cocked });
    const raps = (t0: number, n: number) => {
      const end = t0 + n * P;
      for (let i = 0; i < n; i++) knocks.push(Math.round(t0 + i * P + P * 0.5));
      return { end, g: (tt: number) => {
        if (tt <= t0 || tt >= end) return cocked();
        const ph = ((tt - t0) % P) / P;
        // in fast to the leaf (contact at the middle of the period), out slower, the wrist cocking back
        const gap = ph < 0.5 ? 0.07 * (1 - ss(ph / 0.5) ** 1.6) : 0.07 * ss((ph - 0.5) / 0.5) ** 0.8;
        return knockGoal(G, k, gap, 0.15 + 0.45 * (gap / 0.07), y);
      } };
    };
    const a1 = raps(tC, n1);
    hk.push({ t: tC, g: a1.g }, { t: a1.end, g: a1.g });
    let tEnd = a1.end;
    const second = R() < 0.4 && !spec.raps;
    const pause = 700 + R() * 300;
    if (second) {
      const a2 = raps(tEnd + pause, 2);
      hk.push({ t: tEnd + 60, g: cocked }, { t: tEnd + pause, g: a2.g }, { t: a2.end, g: a2.g });
      tEnd = a2.end;
    }
    hk.push({ t: tEnd + 80, g: cocked });
    // the listening pause: the head tilts a little, the trunk leans in a touch
    const tL0 = tEnd + 100, tL1 = tEnd + pause + 150;
    lookK.push({ t: tUp, pt: () => leafPoint(G, 0, DOOR.leaf - 0.085, DOOR.t / 2, y) }, { t: tL0, pt: () => leafPoint(G, 0, DOOR.leaf / 2, DOOR.t / 2, 1.55) });
    leanK.push([tL0, 0], [tL0 + 300, 4], [tL1 - 100, 4], [tL1 + 200, 0]);
    hk.push({ t: tL0 + 150, g: (tt) => blendG(cocked(), swingG(s)(tt), 0.55) }, { t: tL1 - 150, g: (tt) => blendG(cocked(), swingG(s)(tt), 0.55) });
    listen = [tL0, tL1];
    t = tL1;
  }

  // ----- the lock / unlock -----
  const keyHeld = spec.kind === 'lock';
  if (keyHeld) {
    const tUp = t - 250, tIn0 = tUp + 450, tIn = tIn0 + 220;
    const turnDir = spec.unlock ? -1 : 1;
    const tT0 = tIn + 120, tT1 = tT0 + 330, tB0 = tT1 + 220, tB1 = tB0 + 280, tO = tB1 + 200;
    const turn = (tt: number) => 90 * turnDir * (ramp(tt, tT0, tT1) - ramp(tt, tB0, tB1));
    const kg = (tt: number) => keyGoal(G, k, 0.026 * ramp(tt, tIn0, tIn) * (1 - ramp(tt, tB1 + 20, tO)), turn(tt), 0.05 * (1 - ramp(tt, tUp + 200, tIn0)) + 0.05 * ramp(tt, tB1 + 20, tO));
    hk.push({ t: tUp, g: kg }, { t: tO, g: kg });
    lookK.push({ t: tUp - 100, pt: () => leafPoint(G, 0, DOOR.leaf - DOOR.inset, DOOR.t / 2, DOOR.key) });
    leanK.push([tUp, 0], [tIn0, 7], [tO, 7], [tO + 400, 2]);
    grips.push([Math.round(tIn), Math.round(tB1 + 20)]);
    ev.key = { in: Math.round(tIn), turn: Math.round(tT1), out: Math.round(tO) };
    ev.knocks = knocks;
    held.push({ object: 'key', kind: 'key', side: s, t0: 0, t1: -1 });
    t = tO + 150;
    if (!spec.unlock) {
      // the handle tried: the lever pressed, the door rattles but stays shut
      const tG = t + 400, tP = tG + 220, tR = tP + 350;
      hk.push({ t: t + 80, g: (tt) => blendG(kg(tO), swingG(s)(tt), 0.4) }, { t: tG, g: nearGrip(1) }, { t: tR + 120, g: nearGrip(1) }, { t: tR + 650, g: swingG(s) });
      pressK.push([tG + 40, 0], [tP, handle === 'lever' ? 32 : 45], [tR - 60, handle === 'lever' ? 32 : 45], [tR + 80, 0]);
      angK.push([tP, 0], [tP + 70, 0.7], [tP + 140, 0], [tP + 210, 0.6], [tP + 280, 0]);
      lookK.push({ t: t, pt: handleLook });
      grips.push([Math.round(tG), Math.round(tR + 120)]);
      ev.grip = Math.round(tG); ev.release = Math.round(tR + 120); ev.open = [Math.round(tP), Math.round(tP + 280)];
      leanK.push([tR + 200, 2], [tR + 600, 0]);
      lookK.push({ t: tR + 300, pt: ahead });
      const dur = tR + 1300;
      return finish(dur, Math.round(tIn), Math.round(tO));
    }
  }

  // ----- the grip and the opening -----
  const tG0 = keyHeld ? t + 380 : spec.kind === 'knock' ? t + 450 : t - 30;
  const tG = tG0 + (spec.kind === 'open' ? 0 : 0);
  const pre = (face: 1 | -1) => (tt: number): Goal => { const g = nearGrip(face)(tt); return { ...g, pt: g.pt.clone().addScaledVector(faceOut(G, angF(tt), face), 0.07).add(V(0, 0.03, 0)) }; };
  hk.push({ t: tG - 230, g: pre(1) }, { t: tG, g: nearGrip(1) });
  if (!lookK.some((x) => x.pt === handleLook)) lookK.push({ t: tG - 600, pt: handleLook });
  const pz0 = handle === 'lever' ? 30 : 50;
  const tP = tG + 200;
  pressK.push([tG + 20, 0], [tP, pz0]);
  ev.grip = Math.round(tG);
  const tU = tP + 120;
  let tRel: number;
  if (push) {
    // the leaf away: unlatched slowly, then pushed with the body stepping in behind the hand; let go at ~42 deg
    tRel = tU + 950;
    angK.push([tU, 0], [tU + 150, 3], [tRel, 42], [tRel + 600, 78], [tRel + 1100, 85]);
    pressK.push([tU + 250, pz0], [tU + 450, 0]);
    st(o, tU + 60, tU + 500, spotAt(o, k * 0.08, Dz - 0.14, 0, 0.0));
    st(s, tU + 440, tU + 900, spotAt(s, k * 0.07, Dz + 0.2, 0, 0.0));
    leanK.push([tU, 3], [tU + 500, 10], [tRel, 8], [tRel + 300, 3]);
    hk.push({ t: tRel, g: nearGrip(1) });
    if (spec.through) {
      st(o, tRel + 20, tRel + 500, spotAt(o, k * 0.06, Dz + 0.42, 0, 0.0));
      st(s, tRel + 440, tRel + 920, spotAt(s, k * 0.06, Dz + 0.82, 0, 0.0));
      st(o, tRel + 860, tRel + 1250, spotAt(o, k * 0.06, Dz + 0.82, 0, -0.02));
      hk.push({ t: tRel + 650, g: swingG(s) });
      lookK.push({ t: tRel - 150, pt: ahead });
      ev.through = [Math.round(tU + 560), Math.round(tRel + 1250)];
      t = tRel + 1250;
    } else {
      t = tRel + 300;
    }
  } else {
    // the leaf toward the body: the weight back, two steps back and out to the latch side, outside its sweep; let go at ~55
    tRel = tU + 1050;
    angK.push([tU, 0], [tU + 180, 3], [tRel, 45], [tRel + 450, 70], [tRel + 900, 80]);
    pressK.push([tU + 250, pz0], [tU + 450, 0]);
    st(o, tU + 40, tU + 500, spotAt(o, k * 0.22, Dz - 0.76, hs * 20, 0.0));
    st(s, tU + 420, tU + 880, spotAt(s, k * 0.32, Dz - 0.84, hs * 40, 0.0));
    yawK.push([tU, 0], [tU + 900, hs * 40], [tRel, hs * 45]);
    twistK.push([tU, 0], [tU + 700, hs * 6], [tRel, hs * 8], [tRel + 400, 0]);
    leanK.push([tU, -2], [tU + 500, -5], [tRel, 0], [tRel + 400, 1]);
    // (let go, the hand comes straight back off the handle toward the chest, out from round the latch edge before the leaf swings on)
    hk.push({ t: tRel, g: nearGrip(1) }, { t: tRel + 200, g: (tt) => { const g = nearGrip(1)(tRel); const ch = V(pel!.x(tt), 1.2, pel!.z(tt)); return { ...g, pt: g.pt.clone().addScaledVector(ch.sub(g.pt).normalize(), 0.2) }; } });
    if (spec.through) {
      // a turn back to the doorway and four steps through on the latch side
      // (the leaf swings on past ~72 deg before the first step toward the gap)
      const w0 = tRel + 380;
      yawK.push([w0 - 150, hs * 45], [w0 + 450, hs * 12], [w0 + 850, 0]);
      st(o, w0, w0 + 460, spotAt(o, k * 0.18, Dz - 0.42, hs * 12, 0.0));
      st(s, w0 + 400, w0 + 880, spotAt(s, k * 0.06, Dz + 0.02, 0, 0.0));
      st(o, w0 + 820, w0 + 1300, spotAt(o, k * 0.05, Dz + 0.45, 0, 0.0));
      st(s, w0 + 1240, w0 + 1720, spotAt(s, k * 0.05, Dz + 0.85, 0, 0.0));
      st(o, w0 + 1660, w0 + 2040, spotAt(o, k * 0.05, Dz + 0.85, 0, -0.02));
      hk.push({ t: tRel + 550, g: swingG(s) });
      lookK.push({ t: tRel - 100, pt: ahead });
      ev.through = [Math.round(w0 + 400), Math.round(w0 + 2040)];
      t = w0 + 2040;
    } else {
      t = tRel + 300;
    }
  }
  grips.push([Math.round(tG), Math.round(tRel)]);
  ev.release = Math.round(tRel);
  ev.open = [Math.round(tU), Math.round(tRel + (push ? 1100 : 900))];
  if (!spec.through) {
    // held open: the hand stays on it (it was let go only to swing a little further), the eyes in through the gap
    lookK.push({ t: tRel - 100, pt: () => V(k * 0.1, 1.5, Dz + (push ? 2 : -2)) });
  }

  // ----- close behind (a push door): a turn toward the hinges, the hand on the inside lever, the leaf swung shut -----
  if (spec.closeBehind && push && spec.through) {
    const tT = t + 150;
    const yaw1 = hs * 118, yaw2 = hs * 162;
    const c1 = { x: k * 0.12, z: Dz + 0.92 };
    st(o, tT, tT + 440, spotAt(o, c1.x, c1.z, hs * 55, 0), 0.04);
    st(s, tT + 380, tT + 820, spotAt(s, c1.x, c1.z, yaw1, 0), 0.04);
    yawK.push([tT - 50, 0], [tT + 850, yaw1]);
    const aC0 = 85;
    const tCg = tT + 820;
    const tC1 = tCg + 1050;
    angK.push([tCg + 120, aC0], [tC1, 34], [tC1 + 280, 6], [tC1 + 380, 0]);
    yawK.push([tCg + 100, yaw1], [tC1 + 100, yaw2]);
    // (following the handle in toward the wall as it shuts, outside the leaf's sweep)
    st(o, tCg + 120, tCg + 540, spotAt(o, k * 0.25, Dz + 0.84, hs * 148, 0), 0.04);
    st(s, tCg + 460, tCg + 880, spotAt(s, k * 0.32, Dz + 0.73, yaw2, 0), 0.04);
    const farGrip = (tt: number) => handleGoal(G, angF(tt), 1, 0, k);
    hk.push({ t: tT + 250, g: swingG(s) }, { t: tCg - 220, g: (tt) => { const g = farGrip(tt); return { ...g, pt: g.pt.clone().addScaledVector(faceOut(G, angF(tt), 1), 0.07).add(V(0, 0.03, 0)) }; } }, { t: tCg, g: farGrip }, { t: tC1, g: farGrip }, { t: tC1 + 220, g: (tt) => blendG(farGrip(tC1), swingG(s)(tt), 0.3) }, { t: tC1 + 800, g: swingG(s) });
    leanK.push([tCg - 200, 0], [tCg, 6], [tC1, 8], [tC1 + 500, 0]);
    lookK.push({ t: tT + 100, pt: handleLook }, { t: tC1 + 500, pt: () => leafPoint(G, 0, DOOR.leaf / 2, 0, 1.4) });
    grips.push([Math.round(tCg), Math.round(tC1)]);
    ev.close = [Math.round(tCg), Math.round(tC1 + 380)];
    ev.latch = Math.round(tC1 + 380);
    t = tC1 + 1100;
  }
  const dur = t + 650;
  return finish(dur, Math.round(tG), Math.round(tRel + 300));

  function finish(dur: number, inEnd: number, moveEnd: number): Prog {
    feet = feetOf(C, steps);
    pel = pelvisOf(C, feet, pelX);
    yawF = yawT();
    angF = track(angK);
    pressF = track(pressK);
    const leanF = track(leanK), twistF = track(twistK);
    hk.sort((a, b) => a.t - b.t);
    lookK.sort((a, b) => a.t - b.t);
    // each step's length (from where that foot was): a real step sways the pelvis and dips it, a pivot does not
    const len = new Map<Step, number>();
    for (const x of steps) { const p = feet.spot(x.s, x.t0 - 1); len.set(x, Math.hypot(x.to.x - p.x, x.to.z - p.z)); }
    const walking = (tt: number) => steps.reduce((m, x) => Math.max(m, len.get(x)! > 0.2 ? ramp(tt, x.t0 - 150, x.t0 + 100) * (1 - ramp(tt, x.t1 - 100, x.t1 + 200)) : 0), 0);
    const lookAt = (tt: number) => {
      if (tt <= lookK[0].t) return lookK[0].pt(tt);
      for (let i = 0; i < lookK.length - 1; i++) {
        const a = lookK[i], b = lookK[i + 1];
        if (tt <= b.t) return a.pt(tt);
        if (tt <= b.t + 350) return a.pt(tt).lerp(b.pt(tt), ramp(tt, b.t, b.t + 350));
      }
      return lookK[lookK.length - 1].pt(tt);
    };
    const frame = (tt: number): DFrame => {
      const y = yawF(tt);
      const legs = feet!.at(tt);
      // the pelvis sways over the stance foot in a step
      let sway = 0;
      for (const x of steps) if (tt > x.t0 && tt < x.t1 && len.get(x)! > 0.2) sway += sx(other(x.s)) * 0.018 * Math.sin((Math.PI * (tt - x.t0)) / (x.t1 - x.t0));
      const lat = yawV(y, V(1, 0, 0));
      const px = pel!.x(tt) + lat.x * sway, pz = pel!.z(tt) + lat.z * sway;
      const hy = C.hyStand - 0.012 * walking(tt);
      const kk = s;
      const arms = { [kk]: handAt(hk, tt), [o]: armSwing(-14 * swingAmt(s, tt) * 1, 14) } as { l: Arm; r: Arm };
      const head = listen ? { roll: -k * 7 * bump(tt, listen[0], listen[1]) * 1, pitch: 0 } : undefined;
      return { px, pz, hy, yaw: y, lean: leanF(tt) + 2.5 * walking(tt), twist: twistF(tt), legs, arms, look: { pt: lookAt(tt), w: 0.85 }, ...(head ? { head } : {}) };
    };
    return { dur, G, frame, angle: angF, press: pressF, events: ev, grips, held, inEnd, moveEnd };
  }
}

// ---------- the routine ----------
export interface DoorKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface DoorRoutine {
  keys: DoorKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  geo: DoorGeo;
  /** The leaf's turn (deg, signed: the door frame's +y) and the lever's press / the knob's turn (deg), per key time. */
  angle: [number, number][];
  press: [number, number][];
  events: DoorEvents;
  grips: [number, number][];
  held: { object: 'key'; kind: 'key'; side: 'l' | 'r'; t0: number; t1: number }[];
  /** Per key: the busy hand's goal miss (m; NaN = no goal). */
  err: number[];
}
export interface DoorInput { run: DoorRun; from: JointPose; rest: JointPose; seed?: number }

/** Drops the samples a straight line through their neighbours gives (within 0.05 deg). */
function thin(a: [number, number][]): [number, number][] {
  if (a.length <= 2) return a;
  const o: [number, number][] = [a[0]];
  for (let i = 1; i < a.length - 1; i++) {
    const p = o[o.length - 1], n = a[i + 1], c = a[i];
    const v = p[1] + ((n[1] - p[1]) * (c[0] - p[0])) / Math.max(1e-6, n[0] - p[0]);
    if (Math.abs(v - c[1]) > 0.05) o.push(c);
  }
  o.push(a[a.length - 1]);
  return o;
}

/** Plans and solves the door's frames. Pure. */
export function doorRoutine(inp: DoorInput): DoorRoutine {
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const C = ctxOf(rest);
  const P = program(C, run.spec, seed);
  const n = Math.max(1, Math.round(P.dur / FRAME_MS));
  const beatMs = new Map<number, [number, number]>();
  const bs = run.beats;
  if (bs.length === 1) beatMs.set(bs[0].beatIndex, [0, P.dur]);
  else if (bs.length === 2) { beatMs.set(bs[0].beatIndex, [0, P.inEnd]); beatMs.set(bs[1].beatIndex, [P.inEnd, P.dur]); }
  else {
    beatMs.set(bs[0].beatIndex, [0, P.inEnd]);
    const mid = bs.slice(1, -1);
    mid.forEach((b, i) => beatMs.set(b.beatIndex, [P.inEnd + ((P.moveEnd - P.inEnd) * i) / mid.length, P.inEnd + ((P.moveEnd - P.inEnd) * (i + 1)) / mid.length]));
    beatMs.set(bs[bs.length - 1].beatIndex, [P.moveEnd, P.dur]);
  }
  const beatAt = (t: number) => { for (const [bi, [a, b]] of beatMs) if (t >= a - 1e-6 && t <= b + 1e-6) return bi; return bs[bs.length - 1].beatIndex; };
  const ARMJ: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
  const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const keys: DoorKey[] = [];
  const err: number[] = [];
  const angle: [number, number][] = [[0, r1(leafYaw(P.G, P.angle(0)))]];
  const press: [number, number][] = [[0, r1(P.press(0))]];
  const wrist0: { l?: Euler; r?: Euler } = {};
  const s = run.spec.side;
  for (let i = 1; i <= n; i++) {
    const tt = (P.dur * i) / n;
    const F = P.frame(tt);
    const sv = solveDoorFrame(C, F, wrist0);
    for (const sd of ['l', 'r'] as const) if (!Number.isNaN(sv.err[sd])) wrist0[sd] = sv.joints[`${sd}_wrist`]; else delete wrist0[sd];
    let j = { ...sv.joints } as JointPose;
    // (an arm on its way between the door and the side never passes through the trunk; on the handle / the key / the
    // knock it is left where the solve put it)
    if (!P.grips.some(([a, b]) => tt >= a - 60 && tt <= b + 60) && !P.events.knocks.some((x) => Math.abs(tt - x) < 260)) {
      const c = clearArmsOfTorso(j);
      if (c !== j) j = c;
    } else {
      const c = clearArmsOfTorso(j);
      if (c !== j) for (const nm of ARMJ[other(s)]) j[nm] = c[nm];
    }
    addHead(j, F.head);
    const wIn = tt < 300 ? ss(tt / 300) : 1;
    if (wIn < 1) {
      const j2 = { ...j } as JointPose;
      for (const nm of UPPER) j2[nm] = slerpE(inp.from[nm], j[nm], wIn);
      j = j2;
    }
    const tk = Math.round(tt);
    keys.push({ tMs: tk, joints: j, root: { ...sv.root }, beatIndex: beatAt(tt), kind: tt >= P.dur - 1e-6 ? 'pose' : 'hold' });
    err.push(sv.err[s]);
    angle.push([tk, r1(leafYaw(P.G, P.angle(tt)))]);
    press.push([tk, r1(P.press(tt))]);
  }
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  return { keys, durationMs: Math.round(P.dur), beatMs, geo: P.G, angle: thin(angle), press: thin(press), events: P.events, grips: P.grips, held: P.held, err };
}

/** The leaf's turn (deg) at t from a clip's sampled path (linear between samples). */
export function pathAt(path: readonly (readonly number[])[], t: number): number {
  if (!path.length) return 0;
  if (t <= path[0][0]) return path[0][1];
  for (let i = 1; i < path.length; i++) if (t <= path[i][0]) { const a = path[i - 1], b = path[i]; return a[1] + ((b[1] - a[1]) * (t - a[0])) / Math.max(1e-6, b[0] - a[0]); }
  return path[path.length - 1][1];
}

/** A staged door interaction (clip.door, compile.ts; absolute ms, world): its window (the judge's moving support), the door and the events. */
export interface ClipDoor {
  kind: DoorKind; side: 'l' | 'r'; swing: 'push' | 'pull'; handle: 'lever' | 'knob'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  /** The door (world): the opening's centre on the floor, its facing yaw (deg: +z local = through), the hinge side (local x sign), the leaf's turn sign when it opens. */
  door: { x: number; z: number; yaw: number; hinge: 1 | -1; sigma: 1 | -1 };
  events: DoorEvents;
  grips: [number, number][];
  closeBehind?: boolean; unlock?: boolean;
}
export { r3 as doorR3 };
export { feetOf, pelvisOf, footSpot, solveDoorFrame, addHead, type DFrame, type Spot, type Step };
