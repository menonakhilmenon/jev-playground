// Reviewed joint targets for the Gangnam Style seed card (data/anchor/cards/gangnam_style.json keyPoses[].joints),
// built from bone directions / foot targets so they are anatomically feasible by construction (docs/anatomy.md):
//   npx tsx scripts/gangnam-joints.ts [--write]     prints the joints and a feasibility / balance report
// Straddle: feet ~2x shoulder width, turned out 35 deg, knees bent ~75 deg pointing out over the toes, pelvis level
// and ~0.2 m low; the gallop lifts one foot 5 cm (the other phase is the mirror). Reins: upper arms down and forward
// near the torso, elbows ~90 deg, forearms across in front of the belly, wrists crossed (left over right). Torso
// upright (6 deg forward), head level. The lasso keeps the legs; its left hand holds the rein alone (HOLD, placeHand), its right arm is the parametric
// overhead circle (cycles.ts overheadCircleArm).
import { readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import type { Euler, JointName } from '../src/humanoid/types.js';
import { legFromDirs, legIK } from '../src/humanoid/anatomy/legs.js';
import { leftArm, mirrorJoints } from '../src/humanoid/poses.js';
import { restJoints, fk, groundOffset, type JointPose } from '../src/humanoid/skeleton.js';
import { balanceOf, jointViolations } from '../src/humanoid/anatomy/feasible.js';
import { decomposeJoint } from '../src/humanoid/anatomy/swing.js';
import { armIntrusion } from '../src/humanoid/compile.js';
import { handPlacementOf, placeHand } from '../src/humanoid/anatomy/reach.js';

const r1 = (e: Euler): Euler => e.map((x) => Math.round(x * 10) / 10 + 0) as Euler;
const round = (j: Partial<Record<JointName, Euler>>) => Object.fromEntries(Object.entries(j).map(([k, e]) => [k, r1(e!)])) as Partial<Record<JointName, Euler>>;

// ---- legs (pelvis frame; left leg, the right is the mirror) ----
const HIP = new Vector3(0.095, -0.05, 0);
const ANKLE = new Vector3(0.355, -0.655, -0.02);
const KNEE_DIR = new Vector3(Math.sin(50 * Math.PI / 180), -0.05, Math.cos(50 * Math.PI / 180)).normalize();
const FOOT_YAW = 35;
/** The free foot: heel raised onto the ball of the foot (ankle up 2.4 cm, heel ~3 cm, toes still on the floor), a little
 *  out: a gallop step that keeps both feet in contact, so the weight stays centred between them. */
const LIFT = new Vector3(0.02, 0.024, -0.005);
const LIFT_PITCH = 9;
function leg(side: 'l' | 'r', lifted: boolean) {
  const m = side === 'l' ? 1 : -1;
  const hip = new Vector3(HIP.x * m, HIP.y, HIP.z);
  const a = ANKLE.clone().add(lifted ? LIFT : new Vector3());
  const ankle = new Vector3(a.x * m, a.y, a.z);
  const kd = new Vector3(KNEE_DIR.x * m, KNEE_DIR.y, KNEE_DIR.z);
  const { thigh, shin } = legIK(hip, ankle, kd);
  return legFromDirs(side, thigh, shin, FOOT_YAW, undefined, lifted ? LIFT_PITCH : 0);
}
const legsA = round({ hips: [0, 0, 0], ...leg('l', false), ...leg('r', true) }); // weight left, right foot lifted
const legsB = round({ hips: [0, 0, 0], ...leg('l', true), ...leg('r', false) });

// ---- arms: hand placement targets (anatomy/reach.ts placeHand; docs/structural.md) ----
// The real reins: arms reaching forward and down, elbows bent ~40-60 deg, wrists crossed (left over right) about
// 25-30 cm in front of the belly at navel / lower-chest height. (The first version folded the forearms against the
// belly, wrists 14 cm in front of it: "arms folded against the chest", the card's own named mistake.)
const spine = { spine: [4, 0, 0] as Euler, chest: [2, 0, 0] as Euler };
const head = { neck: [0, 0, 0] as Euler, head: [0, 0, 0] as Euler };
export const REINS = { left: { fwd: 0.34, height: 0.225, side: -0.04 }, right: { fwd: 0.32, height: 0.215, side: -0.035 } };
const reinsBody = { ...restJoints(), ...spine, ...head, ...legsA } as JointPose;
const ELBOW_POLE = new Vector3(1, -0.6, -0.5);
const reinsL = round(placeHand(reinsBody, 'left_arm', REINS.left, { pole: ELBOW_POLE, wrist: [10, 0, -8] }).joints);
const reinsR = round(placeHand(reinsBody, 'right_arm', REINS.right, { pole: ELBOW_POLE, wrist: [10, 0, -8] }).joints);
// The lasso's holding hand: alone on the rein, in front of the belly / lower chest, just across the midline. A little higher than
// the crossed reins: a single hand at the reins' height reads as hanging at the hip in the front views, and it drops
// a few cm more at the top of each hop (the arm springs lag the bounce; docs/structural.md).
export const HOLD = { fwd: 0.33, height: 0.27, side: -0.02 };
const holdL = round(placeHand(reinsBody, 'left_arm', HOLD, { pole: ELBOW_POLE, wrist: [10, 0, -8] }).joints);
void leftArm; void mirrorJoints;

const keys = {
  reins_left: { head, spine, left_arm: reinsL, right_arm: reinsR, legs: legsA },
  reins_right: { head, spine, left_arm: reinsL, right_arm: reinsR, legs: legsB },
  lasso_left: { head, spine, left_arm: holdL, legs: legsA },
  lasso_right: { head, spine, left_arm: holdL, legs: legsB },
};

for (const [id, parts] of Object.entries(keys)) {
  const j = { ...restJoints(), ...Object.assign({}, ...Object.values(parts)) } as JointPose;
  const w = fk(j, { x: 0, y: groundOffset(j, { x: 0, y: 0, z: 0, yaw: 0 }), z: 0, yaw: 0 });
  const bal = balanceOf(j);
  const sh = decomposeJoint('l_shoulder', j.l_shoulder)!, hp = decomposeJoint('l_hip', j.l_hip)!, hr = decomposeJoint('r_hip', j.r_hip)!;
  console.log(id, {
    hipsHeight: +w.hips[1].toFixed(3), knees: [j.l_knee[0], j.r_knee[0]], stanceWidth: +(w.l_ankle[0] - w.r_ankle[0]).toFixed(3),
    kneeOverFoot: [+(w.l_knee[0] - w.l_ankle[0]).toFixed(3), +(w.l_knee[2] - w.l_ankle[2]).toFixed(3)],
    lHip: { elev: +hp.elev.toFixed(0), plane: +hp.plane.toFixed(0), twist: +hp.twist.toFixed(0) }, rHip: { elev: +hr.elev.toFixed(0), twist: +hr.twist.toFixed(0) },
    ankles: [j.l_ankle, j.r_ankle], feetY: [+w.l_ankle[1].toFixed(3), +w.r_ankle[1].toFixed(3)],
    wrists: { l: w.l_wrist.map((x) => +x.toFixed(3)), r: w.r_wrist.map((x) => +x.toFixed(3)), hipsY: +w.hips[1].toFixed(3) },
    hands: { l: handPlacementOf(j, 'left_arm'), r: handPlacementOf(j, 'right_arm') },
    lShoulder: { elev: +sh.elev.toFixed(0), twist: +sh.twist.toFixed(0) }, elbows: [j.l_elbow[0], j.r_elbow[0]],
    intrusion: [+armIntrusion(j, 'l').toFixed(3), +armIntrusion(j, 'r').toFixed(3)],
    balance: { both: bal.bothPlanted, outside: +bal.outside.toFixed(3) },
    violations: jointViolations(j).map((v) => v.msg),
  });
}
if (process.argv.includes('--write')) {
  const p = 'data/anchor/cards/gangnam_style.json';
  const card = JSON.parse(readFileSync(p, 'utf8'));
  for (const k of card.keyPoses) k.joints = keys[k.id as keyof typeof keys];
  writeFileSync(p, JSON.stringify(card, null, 2) + '\n');
  console.log('wrote', p);
}
