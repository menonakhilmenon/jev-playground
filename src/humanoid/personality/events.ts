// Personality style events, applied at sampling time (sample.ts), browser-safe and deterministic: short additive
// joint offsets with a smooth envelope - per-beat flourishes (head tilt, shrug, hand flick, little bounce, lean in)
// and idle mannerisms (fidget, head tilt, weight shift, hand on hip, shrug) scheduled by the compiler (apply.ts).
//
// Safety: every offset is small, joints are clamped to JOINT_LIMITS, the sample is re-grounded (lowest contact on the
// floor, airborne lift kept), and arm events are gated: a fidget or hand-on-hip only plays on an arm that is near its
// rest pose at that moment (it fades out if the arm is busy), so they never fight a gesture or swing into the body.
import { Quaternion } from 'three';
import { JOINTS, type Euler, type JointName, type RootTransform } from '../types.js';
import { clampEuler, eulerToQuat, groundOffset, quatToEuler } from '../skeleton.js';
import { getPose } from '../poses.js';

export const STYLE_EVENT_KINDS = ['head_tilt', 'shrug', 'hand_flick', 'bounce', 'lean_in', 'fidget', 'weight_shift', 'hand_on_hip'] as const;
export type StyleEventKind = (typeof STYLE_EVENT_KINDS)[number];

export interface StyleEvent {
  kind: StyleEventKind;
  tMs: number;
  durMs: number;
  /** 0..~1.2: probability-weighted strength. */
  amp: number;
  /** Which side: 1 = character's left, -1 = right (arm events: that arm; head tilt: toward that shoulder). */
  side: 1 | -1;
  /** 'flourish' = per-beat accent chosen by the decision model; 'mannerism' = idle habit. */
  source: 'flourish' | 'mannerism';
}

export interface StyleSpec { events: StyleEvent[] }

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Held envelope: ease in over the first `a` of the event, out over the last `a`. */
const held = (u: number, a = 0.3) => (u <= 0 || u >= 1 ? 0 : ss(u / a) * ss((1 - u) / a));
/** One-shot pulse. */
const pulse = (u: number) => (u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u) ** 2);

const ZERO: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
const _q = new Quaternion();
const _r = new Quaternion();

/** Angle (deg) between two local rotations. */
function angle(a: Euler, b: Euler): number {
  eulerToQuat(a, _q);
  eulerToQuat(b, _r);
  return (2 * Math.acos(Math.min(1, Math.abs(_q.dot(_r)))) * 180) / Math.PI;
}

const REST_SHOULDER: Record<'l' | 'r', Euler> = {
  l: getPose('left_arm', 'rest')!.joints.l_shoulder!,
  r: getPose('right_arm', 'rest')!.joints.r_shoulder!,
};
const HIP_POSE: Record<'l' | 'r', Partial<Record<JointName, Euler>>> = {
  l: getPose('left_arm', 'hand_on_hip')!.joints,
  r: getPose('right_arm', 'hand_on_hip')!.joints,
};

/** 1 when the arm hangs near rest (shoulder within 18 deg, elbow bent < 35 deg), fading to 0 by 30 deg / 50 deg. */
export function armFree(joints: Record<JointName, Euler>, s: 'l' | 'r'): number {
  const a = angle(joints[`${s}_shoulder`], REST_SHOULDER[s]);
  const el = -joints[`${s}_elbow`][0];
  return (1 - ss((a - 18) / 12)) * (1 - ss((el - 35) / 15));
}

/**
 * Per-joint onset delay of an event (ms): the body part that initiates it moves first and the rest follow down the
 * chain (like the compiler's overlap lag), so an event does not start every joint on the same frame (lockstep).
 */
export const EVENT_DELAY_MS: Partial<Record<JointName, number>> = {
  spine: 0, chest: 30, neck: 50, head: 100,
  l_shoulder: 40, l_elbow: 90, l_wrist: 140, r_shoulder: 40, r_elbow: 90, r_wrist: 140,
  l_hip: 0, r_hip: 0, l_knee: 15, r_knee: 15, l_ankle: 30, r_ankle: 30,
};

let curEv: { ev: StyleEvent; tMs: number; env: (u: number) => number } | undefined;

/** Add offset d scaled by k x the current event's envelope evaluated at this joint's delayed progress. */
function add(out: Record<JointName, Euler>, j: JointName, d: Euler, k: number) {
  let w = k;
  if (curEv) {
    const { ev, tMs, env } = curEv;
    const dl = EVENT_DELAY_MS[j] ?? 0;
    // stretch: the event still ends on time for the most delayed joint (durMs covers delay + envelope)
    w = k * env((tMs - ev.tMs - dl) / Math.max(1, ev.durMs - 140));
  }
  const e = out[j];
  out[j] = [e[0] + d[0] * w, e[1] + d[1] * w, e[2] + d[2] * w];
}

/** 1 when both knees are nearly straight (standing), fading to 0 by 25 deg: leg events never act on a sit/kneel/crouch. */
function standing(joints: Record<JointName, Euler>): number {
  return 1 - ss((Math.max(joints.l_knee[0], joints.r_knee[0]) - 12) / 13);
}

/** Additive offsets of one event at local progress u (0..1), into `out`. `tLocal` = ms since the event start. */
function applyOne(out: Record<JointName, Euler>, ev: StyleEvent, tMs: number) {
  const a = ev.amp, s = ev.side;
  const tLocal = tMs - ev.tMs;
  const setEnv = (env: (u: number) => number) => { curEv = { ev, tMs, env }; };
  const sd: 'l' | 'r' = s === 1 ? 'l' : 'r';
  switch (ev.kind) {
    case 'head_tilt': {
      setEnv((u) => held(u));
      const k = a;
      add(out, 'neck', [0, 3 * s, -3 * s], k); // +z tilts toward the character's right: toward the left = -z
      add(out, 'head', [-2, 5 * s, -9 * s], k);
      break;
    }
    case 'shrug': {
      setEnv(pulse);
      const k = a;
      add(out, 'l_shoulder', [-4, 0, 7], k * armFree(out, 'l'));
      add(out, 'r_shoulder', [-4, 0, -7], k * armFree(out, 'r'));
      add(out, 'l_elbow', [-14, 0, 0], k * armFree(out, 'l'));
      add(out, 'r_elbow', [-14, 0, 0], k * armFree(out, 'r'));
      add(out, 'neck', [6, 0, 0], k);
      add(out, 'head', [-4, 0, -3 * s], k);
      add(out, 'chest', [-3, 0, 0], k);
      break;
    }
    case 'hand_flick': {
      setEnv(pulse);
      const k = a;
      add(out, `${sd}_wrist`, [-32, 0, 12 * s], k);
      add(out, `${sd}_elbow`, [-8, 0, 0], k);
      break;
    }
    case 'bounce': {
      // two little knee dips; hip/ankle flex by half the knee each, so the feet stay flat (re-grounded below)
      setEnv((u) => (u <= 0 || u >= 1 ? 0 : Math.abs(Math.sin(2 * Math.PI * u)) * (1 - u * 0.4)));
      const k = a * standing(out);
      for (const side of ['l', 'r'] as const) {
        add(out, `${side}_knee`, [10, 0, 0], k);
        add(out, `${side}_hip`, [-5, 0, 0], k);
        add(out, `${side}_ankle`, [-5, 0, 0], k);
      }
      add(out, 'head', [-2, 0, 0], k);
      break;
    }
    case 'lean_in': {
      setEnv((u) => held(u));
      const k = a;
      add(out, 'spine', [4, 0, 0], k);
      add(out, 'chest', [4, 0, 0], k);
      add(out, 'neck', [-3, 0, 0], k);
      add(out, 'head', [-2, 0, 0], k);
      break;
    }
    case 'fidget': {
      setEnv((u) => held(u, 0.25));
      const k = a * armFree(out, sd);
      add(out, `${sd}_wrist`, [16 * Math.sin((2 * Math.PI * tLocal) / 520), 0, 8 * Math.sin((2 * Math.PI * tLocal) / 760)], k);
      add(out, `${sd}_elbow`, [-14, 0, 0], k);
      add(out, `${sd}_shoulder`, [-5, 0, 0], k);
      break;
    }
    case 'weight_shift': {
      // relax the knee on the side that unloads; the torso counters a little
      setEnv((u) => held(u));
      const k = a * standing(out);
      add(out, `${sd}_knee`, [8, 0, 0], k);
      add(out, `${sd}_hip`, [-4, 0, 0], k);
      add(out, `${sd}_ankle`, [-4, 0, 0], k);
      add(out, 'spine', [0, 0, 2 * s], k);
      add(out, 'neck', [0, 0, -1.5 * s], k);
      break;
    }
    case 'hand_on_hip': {
      const k0 = Math.min(1, a) * armFree(out, sd);
      if (k0 <= 0) break;
      const target = HIP_POSE[sd];
      for (const j of [`${sd}_shoulder`, `${sd}_elbow`, `${sd}_wrist`] as const) {
        const k = k0 * held((tMs - ev.tMs - (EVENT_DELAY_MS[j] ?? 0)) / Math.max(1, ev.durMs - 140), 0.28);
        eulerToQuat(out[j], _q);
        eulerToQuat(target[j]!, _r);
        out[j] = quatToEuler(_q.slerp(_r, k));
      }
      break;
    }
  }
}

/**
 * Add the active style events to a sampled pose; returns new joints/root (inputs not modified), re-grounded with the
 * sample's airborne lift kept. Events are applied in time order; each joint is clamped at the end.
 */
/** Shoulder elevation of a full-amplitude shrug event (m, skeleton.ts shoulderOffset): the girdle lifts with the pulse. */
export const SHRUG_EVENT_LIFT = 0.035;

export function applyStyleEvents(joints: Record<JointName, Euler>, root: RootTransform, spec: StyleSpec, tMs: number, shoulders?: [number, number]): { joints: Record<JointName, Euler>; root: RootTransform; shoulders?: [number, number] } {
  const live = spec.events.filter((e) => tMs > e.tMs && tMs < e.tMs + e.durMs);
  if (!live.length) return { joints, root, ...(shoulders ? { shoulders } : {}) };
  // a shrug lifts both shoulders (on top of any elevation the keys carry), on the shoulder joints' delayed pulse
  let sh = shoulders;
  for (const ev of live) {
    if (ev.kind !== 'shrug') continue;
    const d = SHRUG_EVENT_LIFT * ev.amp * pulse((tMs - ev.tMs - (EVENT_DELAY_MS.l_shoulder ?? 0)) / Math.max(1, ev.durMs - 140));
    if (d > 0) sh = [(sh?.[0] ?? 0) + d, (sh?.[1] ?? 0) + d];
  }
  const lift = root.y - groundOffset(joints, ZERO);
  const out = {} as Record<JointName, Euler>;
  for (const j of JOINTS) out[j] = [...joints[j]] as Euler;
  for (const ev of live) applyOne(out, ev, tMs);
  curEv = undefined;
  for (const j of JOINTS) out[j] = clampEuler(j, out[j]);
  return { joints: out, root: { ...root, y: groundOffset(out, ZERO) + lift }, ...(sh ? { shoulders: sh } : {}) };
}
