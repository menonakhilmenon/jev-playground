// Video-guided motion, optional realism layers (opt-in; docs/video-guided.md "Realism layers").
// Variant A's clip used to bypass most of what the text pipeline puts between the keys and the screen. This module
// adds those layers back, each switchable on its own (ablations):
//   motion level (before the keys are chosen):
//     anatomy  every video frame projected into the human joint ranges (the retarget of a bad MediaPipe frame can be
//              a hip rotated 130 deg past its limit), re-grounded; the key-to-key paths then get the compile's
//              clearance via keys (finalizeKeys), as generated clips do
//     ground   ballistic flight: a lift (jump) the 2D floor line reports is kept only while it is physically a jump
//              (at most FLIGHT_MAX_MS, no higher than a ballistic arc of that length, feet below the knees); a crouch
//              into a close-up or a plank no longer floats in the air
//   clip level (sampling layers of the engine):
//     c1       keys where the video does not stop are passed through (C1 Hermite) instead of an ease_in_out stop
//              at every key; keys at the video's own stops (a speed minimum below PEAK_DROP x the local top speed)
//              and holds still stop there
//     idle     the engine's idle layer (breathing, sway, weight shift) with the 100STYLE style idle from the prompt's
//              style words (the text default); weight shift and posture muted while the body moves
//     lively   the liveliness layer's arm carriage (relaxed free arms, wrist follow-through) and per-run posture;
//              stance and gaze off (the video owns the feet and the head)
//     secondary  pre-simulated secondary springs (preset 'subtle'); off by default in the text pipeline too
//     coupling   learned joint-angle coupling (on preset); off by default in the text pipeline too
// Pure.
import { JOINTS, type Euler, type JointName } from '../types.js';
import { groundOffset, restJoints } from '../skeleton.js';
import { projectFeasible } from '../anatomy/feasible.js';
import { finalizeKeys } from '../anatomy/apply.js';
import { idleSeed, IDLE_STRENGTH } from '../idle.js';
import { resolveStyle100, styledIdleStrength, STYLE100_DEFAULT } from '../style100/style.js';
import { idleStyleOf, hashString, type CompiledClip, type CompiledPoseKey } from '../compile.js';
import { postureOf } from '../lively/spec.js';
import type { LivelySpec } from '../lively/spec.js';
import { resolveSecondary } from '../secondary/params.js';
import { resolveCoupling } from '../coupling/params.js';
import { couplingSpecOf } from '../coupling/spec.js';
import type { LaggedClip } from '../sample.js';
import type { VideoMotion } from './motion.js';
import { PEAK_DROP, PEAK_WIN_MS, poseVector, speedCurve, type KeyPick } from './keys.js';

export const VIDEO_LAYERS = ['anatomy', 'ground', 'c1', 'idle', 'lively', 'secondary', 'coupling'] as const;
export type VideoLayer = (typeof VIDEO_LAYERS)[number];
/** The "+L" set (docs/video-guided.md "Realism layers"): the layers that bought realism without costing fidelity. */
export const VIDEO_LAYERS_DEFAULT: readonly VideoLayer[] = ['anatomy', 'ground', 'c1', 'idle', 'lively'];

/** Parse 'all' / 'default' / a comma list ('anatomy,ground,-idle' removes from the default set). */
export function parseLayers(s: string | undefined): VideoLayer[] {
  if (!s || s === 'none') return [];
  if (s === 'all') return [...VIDEO_LAYERS];
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean);
  const base = new Set<VideoLayer>(parts.some((p) => p === 'default' || p.startsWith('-')) ? VIDEO_LAYERS_DEFAULT : []);
  for (const p of parts) {
    if (p === 'default') continue;
    const name = p.replace(/^[-+]/, '') as VideoLayer;
    if (!(VIDEO_LAYERS as readonly string[]).includes(name)) throw new Error(`unknown video layer "${p}"`);
    if (p.startsWith('-')) base.delete(name);
    else base.add(name);
  }
  return VIDEO_LAYERS.filter((l) => base.has(l));
}

// ---------------- motion level ----------------

/** Longest flight kept (ms): a standing jump is ~0.5 s in the air; longer "lift" is a misread floor line. */
export const FLIGHT_MAX_MS = 700;
const G = 9.81;

const copyJ = (j: Record<JointName, Euler>) => Object.fromEntries(JOINTS.map((n) => [n, [...j[n]] as Euler])) as Record<JointName, Euler>;

/** Every frame's joints projected into the feasible set, root re-grounded with the frame's lift kept. */
export function projectMotion(m: VideoMotion): VideoMotion {
  const Z = { x: 0, y: 0, z: 0, yaw: 0 };
  return {
    ...m,
    frames: m.frames.map((f) => {
      const j = projectFeasible(f.joints);
      if (j === f.joints) return f;
      const lift = f.root.y - groundOffset(f.joints, Z);
      return { ...f, joints: copyJ(j), root: { ...f.root, y: Math.round((groundOffset(j, Z) + lift) * 1e4) / 1e4 } };
    }),
  };
}

/**
 * Ballistic flight: per run of airborne frames (lift > 2 cm), drop the run when it lasts more than FLIGHT_MAX_MS or the
 * body is folded (a squat / plank / bow: knees past 70 deg or trunk pitched past 45 deg on most of its frames), else
 * cap the lift at the apex of a ballistic arc of the run's length (g T^2 / 8) shaped as that arc. Feet contacts of
 * dropped runs come back from the grounded pose.
 */
export function groundMotion(m: VideoMotion, maxMs = FLIGHT_MAX_MS): VideoMotion {
  const Z = { x: 0, y: 0, z: 0, yaw: 0 };
  const fr = m.frames.map((f) => ({ ...f, root: { ...f.root }, contact: { ...f.contact } }));
  const lift = fr.map((f) => f.root.y - groundOffset(f.joints, Z));
  const folded = (f: (typeof fr)[number]) => Math.max(f.joints.l_knee[0], f.joints.r_knee[0]) > 70 || f.joints.hips[0] + f.joints.spine[0] + f.joints.chest[0] > 45;
  for (let i = 0; i < fr.length; ) {
    if (lift[i] <= 0.02) { i++; continue; }
    let j = i;
    while (j < fr.length && lift[j] > 0.02) j++;
    const a = Math.max(0, i - 1), b = Math.min(fr.length - 1, j);
    const T = (fr[b].tMs - fr[a].tMs) / 1000;
    const foldedShare = fr.slice(i, j).filter(folded).length / (j - i);
    const drop = T * 1000 > maxMs || foldedShare > 0.5;
    for (let k = i; k < j; k++) {
      const g0 = groundOffset(fr[k].joints, Z);
      if (drop) {
        fr[k].root.y = Math.round(g0 * 1e4) / 1e4;
        fr[k].contact = { l: true, r: true };
        continue;
      }
      const u = T > 0 ? (fr[k].tMs - fr[a].tMs) / 1000 / T : 0.5;
      const arc = 4 * u * (1 - u) * ((G * T * T) / 8); // ballistic height at u
      fr[k].root.y = Math.round((g0 + Math.min(lift[k], arc)) * 1e4) / 1e4;
    }
    i = j;
  }
  return { ...m, frames: fr };
}

/** Motion-level layers (anatomy, ground), in that order. */
export function layerMotion(m: VideoMotion, layers: readonly VideoLayer[]): VideoMotion {
  let out = m;
  if (layers.includes('anatomy')) out = projectMotion(out);
  if (layers.includes('ground')) out = groundMotion(out);
  return out;
}

// ---------------- clip level ----------------

/**
 * Per key: pass through it (true) or stop on it (false). A key stops where the video stops: its frame's whole-body speed
 * is below PEAK_DROP x the fastest speed within +-PEAK_WIN_MS (the key selector's peak rule), or it is a hold or an end.
 */
export function passThroughKeys(motion: VideoMotion, keys: KeyPick[]): boolean[] {
  const fr = motion.frames;
  const tMs = fr.map((f) => f.tMs);
  const sp = speedCurve(fr.map(poseVector), tMs);
  return keys.map((k, i) => {
    if (i === 0 || i === keys.length - 1 || k.kind === 'hold' || keys[i + 1]?.kind === 'hold') return false;
    let mx = 0;
    for (let j = 0; j < fr.length; j++) if (Math.abs(tMs[j] - tMs[k.index]) <= PEAK_WIN_MS) mx = Math.max(mx, sp[j]);
    return !(sp[k.index] < PEAK_DROP * mx);
  });
}

export interface ClipLayerOptions {
  /** c1: per clip key, pass through (true) or stop (false); absent = every key that is not a hold or an end. */
  pass?: boolean[];
  /** Idle strength (default the engine's IDLE_STRENGTH, x the style idle when the prompt has style words). */
  idle?: number;
  /** Mute the idle's weight shift / posture while the body moves (default true): holds idle, moves follow the video. */
  idleQuietMoves?: boolean;
  /** Secondary preset (default 'subtle'). */
  secondary?: 'subtle' | 'natural' | 'dancer';
  /** idle: the 100STYLE style idle from the prompt's style words (default true; false = the plain idle layer). */
  styleIdle?: boolean;
}

/** Spans [t0, t1] (clip ms) between keys that are not holds: the body is moving there. */
function moveWindows(keys: CompiledPoseKey[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < keys.length; i++) {
    if (keys[i + 1].kind === 'hold') continue;
    const a = keys[i].tMs, b = keys[i + 1].tMs;
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = b;
    else out.push([a, b]);
  }
  return out;
}

/** The liveliness layer restricted to what a video does not already say: arm carriage and posture. */
export function videoLivelySpec(seed: number): LivelySpec {
  const place = { dx: 0, dz: 0, yaw: 0 };
  return {
    seed,
    stance: { gate: [[0, 0]], feet0: { l: { ...place }, r: { ...place } }, w0: 0, f0: 0, weight: [], steps: [], knee: 0, hipShift: 0 },
    gaze: { segs: [{ t: 0, dur: 1, yaw: 0, pitch: 0, w: 0, pw: 0 }], tilt: 0 },
    arms: { relax: true, follow: true },
    posture: postureOf(seed),
    keepRange: true,
  };
}

/**
 * Clip-level layers on a video clip (keysToClip output; not mutated). With 'anatomy' the key-to-key paths get the
 * compile's clearance via keys (the keys themselves are already feasible when the motion was projected).
 */
export function layerClip(clip: CompiledClip, layers: readonly VideoLayer[], opts: ClipLayerOptions = {}): CompiledClip {
  const keys: CompiledPoseKey[] = clip.keys.map((k) => ({ ...k, joints: copyJ(k.joints), root: { ...k.root } }));
  if (layers.includes('c1')) {
    // pass-through: every key between the first and the last that is not a hold; a hold keeps its settle
    for (let i = 1; i + 1 < keys.length; i++) if (opts.pass ? opts.pass[i] : keys[i].kind !== 'hold' && keys[i + 1]?.kind !== 'hold') (keys[i] as { role?: string }).role = 'clear';
  }
  let anatomy: CompiledClip['anatomy'];
  if (layers.includes('anatomy')) anatomy = finalizeKeys(keys);
  const durationMs = keys[keys.length - 1].tMs;
  const id = 'vglayer_' + hashString(JSON.stringify({ base: clip.id, layers, opts, n: keys.length, c1: keys.map((k) => ((k as { role?: string }).role === 'clear' ? 1 : 0)).join('') }));
  const out: LaggedClip & CompiledClip = { ...clip, id, keys, durationMs };
  delete (out as { anatomy?: unknown }).anatomy;
  if (anatomy) out.anatomy = anatomy;
  if (layers.includes('idle')) {
    const s100 = opts.styleIdle === false ? undefined : resolveStyle100({ prompt: clip.prompt, plan: {} as never }, STYLE100_DEFAULT);
    const base = opts.idle ?? IDLE_STRENGTH;
    const strength = s100?.layers.idle ? styledIdleStrength(base, s100.idle, IDLE_STRENGTH) : base;
    const quiet = opts.idleQuietMoves === false ? [] : moveWindows(keys);
    out.idle = {
      strength, seed: idleSeed(clip.id), keepRange: true,
      ...(s100 && s100.shift !== 1 ? { shift: s100.shift } : {}),
      ...(quiet.length ? { quiet } : {}),
      ...(s100 ? idleStyleOf(s100) : {}),
    };
  } else delete out.idle;
  if (layers.includes('lively')) out.lively = videoLivelySpec(idleSeed(clip.id + '|lively'));
  if (layers.includes('secondary')) out.secondary = { acting: resolveSecondary(opts.secondary ?? 'subtle', 'subtle') };
  if (layers.includes('coupling')) {
    const cs = couplingSpecOf(resolveCoupling(undefined, 'on'), 'all', restJoints(), {}, []);
    if (cs) out.coupling = cs;
  }
  return out;
}
