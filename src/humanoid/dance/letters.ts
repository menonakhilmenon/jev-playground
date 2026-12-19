// Letter shapes of the YMCA (docs/dance.md "YMCA"): what each arm letter measures in a posed body, so the card's
// reviewed key poses, the compiled clips and the eval runs are checked against the same numbers. Pure, browser-safe.
//
// Frame: the torso's facing F comes from the shoulder line ((l - r) x up, horizontal); L = the character's left.
//   Y  armDeg (each arm's angle from vertical in the frontal plane, out = +), both wrists above the head top
//   M  hand-to-head (fingertip to the head surface), elbows out (lateral from the midline) and up (above the shoulder)
//   C  each wrist's lateral position (+ = character's left), the hands' vertical gap, elbow bends, torso lean
//   A  wrist gap and fingertip gap at the peak, the hands' height above the head top, elbow bends
import { Vector3, type Quaternion } from 'three';
import type { JointName } from '../types.js';

export type LetterId = 'y' | 'm' | 'c' | 'a';
/** Fingertip in the wrist frame (the mannequin's hand box ends 11 cm down the wrist bone, rig.ts). */
const TIP = new Vector3(0, -0.11, 0.005);
/** Head top above the head joint and the head sphere (centre / radius) of the mannequin (rig.ts). */
const HEAD_TOP = 0.21, HEAD_C = 0.1, HEAD_R = 0.105;

export interface LetterShape {
  /** Y: each arm's angle from vertical in the frontal plane (deg, outward = +). */
  armDegL: number; armDegR: number;
  /** Wrist heights above the head top (m). */
  aboveHeadL: number; aboveHeadR: number;
  /** Lateral wrist position from the chest midline (m, + = character's left). */
  latL: number; latR: number;
  /** Wrist heights above the hips joint (m). */
  heightL: number; heightR: number;
  /** Elbow bends (deg, 0 = straight). */
  bendL: number; bendR: number;
  /** Elbow lateral distance from the midline (m, toward its own side) and height above its shoulder (m). */
  elbowOutL: number; elbowOutR: number; elbowUpL: number; elbowUpR: number;
  /** Fingertip distance to the head surface (m; <= 0 = touching / inside). */
  tipToHeadL: number; tipToHeadR: number;
  /** Distance between the wrists and between the fingertips (m). */
  wristGap: number; tipGap: number;
  /** Torso lean in the frontal plane (deg, + = toward the character's left). */
  leanDeg: number;
}

type Pos = Record<JointName, Vector3>;
type Rot = Record<JointName, Quaternion>;

/** Measure the letter quantities of one posed body (skeleton.fkFull output). */
export function letterShape(f: { pos: Pos; rot: Rot }): LetterShape {
  const { pos, rot } = f;
  const lr = pos.l_shoulder.clone().sub(pos.r_shoulder);
  const F = new Vector3(-lr.z, 0, lr.x).normalize();
  const L = new Vector3(F.z, 0, -F.x);
  const up = new Vector3(0, 1, 0);
  const mid = pos.chest.clone();
  const headUp = up.clone().applyQuaternion(rot.head);
  const top = pos.head.clone().add(headUp.clone().multiplyScalar(HEAD_TOP));
  const hc = pos.head.clone().add(headUp.clone().multiplyScalar(HEAD_C));
  const tip = (s: 'l' | 'r') => pos[`${s}_wrist`].clone().add(TIP.clone().applyQuaternion(rot[`${s}_wrist`]));
  const armDeg = (s: 'l' | 'r') => {
    const v = pos[`${s}_wrist`].clone().sub(pos[`${s}_shoulder`]);
    const out = v.dot(L) * (s === 'l' ? 1 : -1);
    return (Math.atan2(out, v.y) * 180) / Math.PI;
  };
  const bend = (s: 'l' | 'r') => {
    const a = pos[`${s}_shoulder`].clone().sub(pos[`${s}_elbow`]), b = pos[`${s}_wrist`].clone().sub(pos[`${s}_elbow`]);
    return 180 - (a.angleTo(b) * 180) / Math.PI;
  };
  const lat = (p: Vector3) => p.clone().sub(mid).dot(L);
  const tl = tip('l'), tr = tip('r');
  const trunk = pos.neck.clone().sub(pos.hips);
  return {
    armDegL: armDeg('l'), armDegR: armDeg('r'),
    aboveHeadL: pos.l_wrist.y - top.y, aboveHeadR: pos.r_wrist.y - top.y,
    latL: lat(pos.l_wrist), latR: lat(pos.r_wrist),
    heightL: pos.l_wrist.y - pos.hips.y, heightR: pos.r_wrist.y - pos.hips.y,
    bendL: bend('l'), bendR: bend('r'),
    elbowOutL: lat(pos.l_elbow), elbowOutR: -lat(pos.r_elbow),
    elbowUpL: pos.l_elbow.y - pos.l_shoulder.y, elbowUpR: pos.r_elbow.y - pos.r_shoulder.y,
    tipToHeadL: tl.distanceTo(hc) - HEAD_R, tipToHeadR: tr.distanceTo(hc) - HEAD_R,
    wristGap: pos.l_wrist.distanceTo(pos.r_wrist), tipGap: tl.distanceTo(tr),
    leanDeg: (Math.atan2(trunk.dot(L), trunk.y) * 180) / Math.PI,
  };
}

/** Failed criteria of a letter (empty = the letter reads). `side` = the side a C reaches to (card: 'left'). */
export function letterFaults(id: LetterId, s: LetterShape, side: 'left' | 'right' = 'left'): string[] {
  const out: string[] = [];
  const f = (ok: boolean, msg: string) => { if (!ok) out.push(msg); };
  if (id === 'y') {
    for (const [n, d] of [['left', s.armDegL], ['right', s.armDegR]] as const) f(d >= 22 && d <= 50, `${n} arm ${d.toFixed(0)} deg from vertical (Y wants 22-50)`);
    f(Math.min(s.aboveHeadL, s.aboveHeadR) >= 0.05, `a hand only ${Math.min(s.aboveHeadL, s.aboveHeadR).toFixed(2)} m above the head (Y wants both up)`);
    f(Math.max(s.bendL, s.bendR) <= 25, `elbow bent ${Math.max(s.bendL, s.bendR).toFixed(0)} deg (Y wants straight arms)`);
  } else if (id === 'm') {
    f(Math.max(s.tipToHeadL, s.tipToHeadR) <= 0.06, `a hand ${Math.max(s.tipToHeadL, s.tipToHeadR).toFixed(2)} m off the head (M wants hands on the head)`);
    f(Math.min(s.elbowOutL, s.elbowOutR) >= 0.3, `elbow only ${Math.min(s.elbowOutL, s.elbowOutR).toFixed(2)} m out (M wants elbows wide)`);
    f(Math.min(s.elbowUpL, s.elbowUpR) >= 0.05, `elbow ${Math.min(s.elbowUpL, s.elbowUpR).toFixed(2)} m above the shoulder (M wants elbows up)`);
  } else if (id === 'c') {
    const sg = side === 'left' ? 1 : -1;
    f(Math.min(s.latL * sg, s.latR * sg) >= 0.08, `hands at ${s.latL.toFixed(2)} / ${s.latR.toFixed(2)} m lateral (C wants both to the ${side})`);
    f(Math.abs(s.heightL - s.heightR) >= 0.25, `hands only ${Math.abs(s.heightL - s.heightR).toFixed(2)} m apart vertically (C wants an upper and a lower arc)`);
    f(Math.min(s.bendL, s.bendR) >= 25, `elbow bent only ${Math.min(s.bendL, s.bendR).toFixed(0)} deg (C wants curved arms)`);
    f(s.leanDeg * sg >= 4, `torso leans ${s.leanDeg.toFixed(1)} deg (C wants a lean into it)`);
  } else {
    f(s.tipGap <= 0.08, `fingertips ${s.tipGap.toFixed(2)} m apart (A wants them touching)`);
    f(Math.min(s.aboveHeadL, s.aboveHeadR) >= 0.06, `hands ${Math.min(s.aboveHeadL, s.aboveHeadR).toFixed(2)} m above the head (A wants a peak over it)`);
    f(Math.max(s.bendL, s.bendR) <= 50, `elbow bent ${Math.max(s.bendL, s.bendR).toFixed(0)} deg (A wants nearly straight arms)`);
  }
  return out;
}

/** Hand box centre in the wrist frame and its thickness (rig.ts: 3 cm thick along the wrist's local X, the palm normal). */
const PALM = new Vector3(0, -0.06, 0.005), HAND_T = 0.03;

export interface ClapShape {
  /** Gap between the palms (m): hand-centre distance minus the hand's thickness (0 = palm to palm). */
  palmGap: number;
  /** Distance between the wrists (m). */
  wristGap: number;
  /** Each palm's normal toward the midline (min of the two; 1 = palms face each other across it, < 0 = backs). */
  facing: number;
  /**
   * The forearms read as crossed: they intersect (elbow to 85 % of the way to the wrist) seen from the front or from
   * 35 deg to either side (the renders' front34 view), or the wrists are swapped.
   */
  crossed: boolean;
  /** Forearm rise above horizontal (deg, min of the two; forearms level and converging read as crossed from the side). */
  foreRise: number;
  /** Lower hand centre above the chest joint and above the shoulder line (m). */
  aboveChest: number; aboveShoulder: number;
  /** Hand centres forward of the chest (m, mean). */
  fwd: number;
}

/** Measure a clap: the palms, the forearms and the height (one posed body, skeleton.fkFull output). */
export function clapShape(f: { pos: Pos; rot: Rot }): ClapShape {
  const { pos, rot } = f;
  const lr = pos.l_shoulder.clone().sub(pos.r_shoulder);
  const F = new Vector3(-lr.z, 0, lr.x).normalize();
  const L = new Vector3(F.z, 0, -F.x);
  const centre = (s: 'l' | 'r') => pos[`${s}_wrist`].clone().add(PALM.clone().applyQuaternion(rot[`${s}_wrist`]));
  // palm normal: the hand's thin axis, medial at rest (left hand -X, right hand +X of the wrist frame)
  const normal = (s: 'l' | 'r') => new Vector3(s === 'l' ? -1 : 1, 0, 0).applyQuaternion(rot[`${s}_wrist`]);
  const cl = centre('l'), cr = centre('r');
  const facing = Math.min(normal('l').dot(L.clone().negate()), normal('r').dot(L));
  // projections seen from azimuth az (0 = front; image horizontal axis H, up)
  const cross2 = (o: readonly number[], a: readonly number[], b: readonly number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const intersect = [0, -35, 35].some((az) => {
    const r = (az * Math.PI) / 180;
    const H = L.clone().multiplyScalar(Math.cos(r)).add(F.clone().multiplyScalar(-Math.sin(r)));
    const P = (v: Vector3) => [v.clone().sub(pos.chest).dot(H), v.y] as const;
    const seg = (s: 'l' | 'r') => [P(pos[`${s}_elbow`]), P(pos[`${s}_elbow`].clone().lerp(pos[`${s}_wrist`], 0.85))] as const;
    const [a1, a2] = seg('l'), [b1, b2] = seg('r');
    return cross2(a1, a2, b1) * cross2(a1, a2, b2) < 0 && cross2(b1, b2, a1) * cross2(b1, b2, a2) < 0;
  });
  const swapped = pos.l_wrist.clone().sub(pos.chest).dot(L) < pos.r_wrist.clone().sub(pos.chest).dot(L) - 0.01;
  const rise = (s: 'l' | 'r') => { const v = pos[`${s}_wrist`].clone().sub(pos[`${s}_elbow`]).normalize(); return (Math.asin(Math.max(-1, Math.min(1, v.y))) * 180) / Math.PI; };
  const shoulderY = (pos.l_shoulder.y + pos.r_shoulder.y) / 2;
  const low = Math.min(cl.y, cr.y);
  return {
    palmGap: cl.distanceTo(cr) - HAND_T,
    wristGap: pos.l_wrist.distanceTo(pos.r_wrist),
    facing,
    crossed: intersect || swapped, foreRise: Math.min(rise('l'), rise('r')),
    aboveChest: low - pos.chest.y, aboveShoulder: low - shoulderY,
    fwd: (cl.clone().sub(pos.chest).dot(F) + cr.clone().sub(pos.chest).dot(F)) / 2,
  };
}
