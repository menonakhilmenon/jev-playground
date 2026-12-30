// Free-arm measures (docs/gen-bench.md "Free arm"): how a supporting arm sits against the body, on any posed frame
// (a generic clip's sample or a motionlib take's frame). Node and browser safe.
//
//  clear      the hand's gap to the torso surface (m; anatomy/surface.ts, - = into it)
//  bend       the wrist's bend (deg): the hand's axis against the forearm's; flex (+ = toward the palm) and dev (toward
//             the thumb) split it in the forearm's frame
//  fore       the forearm's direction (elbow -> wrist) in the facing frame: fwd, up, out (+ = out to its own side)
//  elbowOut   the elbow's offset out from its shoulder (chest frame, m); abd the upper arm's swing out in the chest's
//             frontal plane (deg)
//  handFwd / handY / handSide   the palm's centre forward of the hips, above them, out from the shoulders' midpoint
//  palmUp     the palm normal's up component (+1 = palm up)
import { Vector3 } from 'three';
import { fkFull } from '../skeleton.js';
import { handClearance } from '../anatomy/surface.js';
import type { Euler, JointName, RootTransform } from '../types.js';

export interface FreeArmM {
  clear: number; bend: number; flex: number; dev: number;
  fore: { fwd: number; up: number; out: number };
  elbowOut: number; abd: number; elbowFlex: number;
  handFwd: number; handY: number; handSide: number; palmUp: number;
}

const DOWN = new Vector3(0, -1, 0);
const R2D = 180 / Math.PI;

export function freeArmMeasures(joints: Partial<Record<JointName, Euler>>, root: RootTransform): Record<'l' | 'r', FreeArmM> {
  const f = fkFull(joints, root);
  const yaw = (root.yaw * Math.PI) / 180;
  const fw = new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), lf = new Vector3(fw.z, 0, -fw.x);
  const chestInv = f.rot.chest.clone().invert();
  const mid = f.pos.l_shoulder.clone().add(f.pos.r_shoulder).multiplyScalar(0.5);
  const out = {} as Record<'l' | 'r', FreeArmM>;
  for (const s of ['l', 'r'] as const) {
    const sg = s === 'l' ? 1 : -1;
    const W = f.pos[`${s}_wrist`], E = f.pos[`${s}_elbow`], S = f.pos[`${s}_shoulder`];
    const wq = f.rot[`${s}_wrist`], eq = f.rot[`${s}_elbow`];
    const ha = DOWN.clone().applyQuaternion(wq), fa = DOWN.clone().applyQuaternion(eq);
    const bend = Math.acos(Math.max(-1, Math.min(1, ha.dot(fa)))) * R2D;
    const hl = ha.clone().applyQuaternion(eq.clone().invert());
    // (rig.ts: the palm faces the body at bind, -x on the left arm; the thumb is +z)
    const flex = Math.atan2(-hl.x * sg, -hl.y) * R2D, dev = Math.atan2(hl.z, -hl.y) * R2D;
    const fd = W.clone().sub(E).normalize();
    const eL = E.clone().sub(S).applyQuaternion(chestInv);
    const hc = W.clone().add(new Vector3(0, -0.06, 0.005).applyQuaternion(wq));
    out[s] = {
      clear: handClearance(f.pos, f.rot, s), bend, flex, dev,
      fore: { fwd: fd.dot(fw), up: fd.y, out: sg * fd.dot(lf) },
      elbowOut: sg * eL.x, abd: Math.atan2(sg * eL.x, -eL.y) * R2D,
      elbowFlex: 180 - S.clone().sub(E).angleTo(W.clone().sub(E)) * R2D,
      handFwd: hc.clone().sub(f.pos.hips).dot(fw), handY: hc.y - f.pos.hips.y, handSide: sg * hc.clone().sub(mid).dot(lf),
      palmUp: new Vector3(-sg, 0, 0).applyQuaternion(wq).y,
    };
  }
  return out;
}

/** The arm's shape class: hanging, bent at the waist (elbow 55-125 deg, the hand from 12 cm below to 30 cm above the hips), raised, other. */
export function armShapeOf(m: FreeArmM): 'hang' | 'waist' | 'high' | 'other' {
  if (m.elbowFlex < 45 && m.handY < 0.02) return 'hang';
  if (m.elbowFlex >= 55 && m.elbowFlex <= 125 && m.handY >= -0.12 && m.handY <= 0.3) return 'waist';
  return m.handY > 0.3 ? 'high' : 'other';
}

/** What an arm line asks of a supporting arm: a guard, a hand on the hip, tucked at the body, relaxed, or other. */
export function armWordsOf(line: string): 'guard' | 'onhip' | 'tucked' | 'relaxed' | 'other' {
  const t = (line ?? '').toLowerCase();
  if (/\bguard\b|fists? (?:\w+ ){0,3}(?:chin|face|cheek|jaw)/.test(t)) return 'guard';
  if (/\bon (?:the |his |her |their )?hips?\b|\bhands? on hips?\b|\bfist on/.test(t)) return 'onhip';
  if (/\bribs?\b|\btuck\w*|\bclose to (?:the )?(?:body|side|torso|ribs|chest)|\b(?:near|at|by|beside) (?:the |his |her |their )?(?:waist|hip|belt)/.test(t)) return 'tucked';
  if (/\brelax\w*|\bat (?:the |his |her |their )?sides?\b|\bhang\w*|\bloose\w*|\bdown by\b|\brest\w*\b|\bnatural\w*/.test(t)) return 'relaxed';
  return 'other';
}
