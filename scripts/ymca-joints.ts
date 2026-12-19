// Reviewed joint targets for the YMCA seed card (data/anchor/cards/ymca.json keyPoses[].joints), built from hand
// placements (anatomy/reach.ts placeHand) and bone directions, so they are anatomically feasible by construction
// (docs/anatomy.md, docs/dance.md "YMCA"):
//   npx tsx scripts/ymca-joints.ts [--write]     prints the joints and a letter-shape / feasibility / balance report
// Legs: feet at the standing stance (ankles 20 cm apart, turned out 6 deg, knees soft), so the dance starts without a
// step (run.ts keeps the dancer's own feet when they are within 5 cm). Y: straight arms in a V, 35 deg from vertical. M: hands on the crown, elbows flared out at temple height.
// C: both hands to the character's LEFT (a C to the viewer): the right arm arcs over the head (hand past the left
// temple), the left arm curves out below shoulder height (hand up, elbow down), the torso bends 13 deg into it, weight
// a little onto the left foot. A: nearly straight arms, hands meeting above the head (fingertips touching). Clap: the
// interlude between repeats, palm to palm at shoulder height, fingers up (and its open pose, palms 27 cm apart).
import { readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import type { Euler, JointName } from '../src/humanoid/types.js';
import { legFromDirs, legIK } from '../src/humanoid/anatomy/legs.js';
import { leftArm, mirrorJoints } from '../src/humanoid/poses.js';
import { restJoints, fk, fkFull, groundOffset, type JointPose } from '../src/humanoid/skeleton.js';
import { balanceOf, jointViolations, projectFeasible } from '../src/humanoid/anatomy/feasible.js';
import { armIntrusion } from '../src/humanoid/compile.js';
import { handPlacementOf, placeHand } from '../src/humanoid/anatomy/reach.js';
import { clapShape, letterShape } from '../src/humanoid/dance/letters.js';

type Parts = Partial<Record<JointName, Euler>>;
const r1 = (e: Euler): Euler => e.map((x) => Math.round(x * 10) / 10 + 0) as Euler;
const round = (j: Parts) => Object.fromEntries(Object.entries(j).map(([k, e]) => [k, r1(e!)])) as Parts;
const pick = (j: Parts, names: JointName[]) => Object.fromEntries(names.map((n) => [n, j[n]!])) as Parts;
const ARM_L: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist'], ARM_R: JointName[] = ['r_shoulder', 'r_elbow', 'r_wrist'];

// ---- legs (pelvis frame): the rest stance, knees soft; `shift` m moves the pelvis toward the character's left ----
const HIP_X = 0.095, ANKLE_X = 0.1, ANKLE_Y = -0.862, FOOT_YAW = 6;
function legs(shift = 0): Parts {
  const out: Parts = { hips: [0, 0, 0] };
  for (const side of ['l', 'r'] as const) {
    const m = side === 'l' ? 1 : -1;
    const hip = new Vector3(HIP_X * m, -0.05, 0);
    const ankle = new Vector3(ANKLE_X * m - shift, ANKLE_Y, 0);
    const kd = new Vector3(0.12 * m, 0, 1).normalize();
    const { thigh, shin } = legIK(hip, ankle, kd);
    Object.assign(out, legFromDirs(side, thigh, shin, FOOT_YAW));
  }
  return round(out);
}
const STAND = legs();
const LEAN_LEFT = legs(0.03);

/**
 * Wrist flexion / deviation of a symmetric pair (left arm joints, mirrored for the right) whose fingertips end `gap` m
 * apart without crossing (the hands meet: an A's peak, a clap). Grid search inside the wrist range.
 */
function meetWrist(full: JointPose, arm: Parts, gap = 0.03): Parts {
  let best: { e: number; w: Euler } | undefined;
  for (let x = -40; x <= 40; x += 2) for (let z = -40; z <= 40; z += 2) {
    const l = { ...arm, l_wrist: [x, 0, z] as Euler };
    const j = { ...full, ...l, ...mirrorJoints(l) } as JointPose;
    const { pos, rot } = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
    const tipL = pos.l_wrist.clone().add(new Vector3(0, -0.11, 0.005).applyQuaternion(rot.l_wrist));
    const half = tipL.x; // the body faces +Z at rest yaw: x = lateral, + = character's left
    const e = Math.abs(half - gap / 2) + (half < 0 ? 1 : 0) + (Math.abs(x) + Math.abs(z)) * 1e-4;
    if (!best || e < best.e) best = { e, w: [x, 0, z] };
  }
  return { ...arm, l_wrist: best!.w };
}
const body = (spine: Parts, head: Parts, lg: Parts) => ({ ...restJoints(), ...spine, ...head, ...lg }) as JointPose;

// ---- Y: straight arms in a wide V, 35 deg from vertical, a little in front of the shoulder plane ----
const yDir = (deg: number) => new Vector3(Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180), 0.14).normalize();
const yUp = yDir(35);
const yFore = yUp.clone().add(new Vector3(0, 0, 0.07)).normalize();
// the twist (palm forward) from the hint that leaves the shoulder inside its twist range
const yArmL = round([[0, 0, 1], [1, 0, 0], [0, 0, -1], [-1, 0, 0], [1, 0, 1], [-1, 0, 1]].map((h) => leftArm([yUp.x, yUp.y, yUp.z], [yFore.x, yFore.y, yFore.z], [0, 0, 0], h as [number, number, number]))
  .reduce((a, b) => (jointViolations({ ...restJoints(), ...b } as JointPose).length < jointViolations({ ...restJoints(), ...a } as JointPose).length ? b : a)));
const yArmP = round(pick(projectFeasible({ ...restJoints(), ...yArmL } as JointPose), ARM_L));
const Y = { head: { neck: [-4, 0, 0], head: [-8, 0, 0] } as Parts, spine: { spine: [0, 0, 0], chest: [-2, 0, 0] } as Parts, left_arm: yArmP, right_arm: round(mirrorJoints(yArmP)), legs: STAND };

// ---- M: hands on the crown, elbows flared out wide at temple height ----
const mBody = body({ spine: [0, 0, 0], chest: [0, 0, 0] }, { neck: [0, 0, 0], head: [0, 0, 0] }, STAND);
export const M_HAND = { fwd: 0.02, height: 0.81, side: 0.1 };
const mL = round(pick(placeHand(mBody, 'left_arm', M_HAND, { pole: new Vector3(1, 0.45, -0.25), wrist: [0, 0, 25] }).joints, ARM_L));
const M = { head: { neck: [0, 0, 0], head: [0, 0, 0] } as Parts, spine: { spine: [0, 0, 0], chest: [0, 0, 0] } as Parts, left_arm: mL, right_arm: round(mirrorJoints(mL)), legs: STAND };

// ---- C: both hands to the character's left; torso bends into it ----
const cSpine: Parts = { spine: [0, 0, -7], chest: [0, 0, -8] };
const cHead: Parts = { neck: [0, 0, -4], head: [0, 0, -7] };
// (the mannequin's arm is too short to bend round its head, so the upper arc is a soft curve over the head that the
// torso's lean carries to the left; bone directions in the leaned chest frame, left-arm convention, x = outward)
const dir = (x: number, y: number, z: number): [number, number, number] => { const v = new Vector3(x, y, z).normalize(); return [v.x, v.y, v.z]; };
/** Upper arc (right arm): upper arm nearly vertical, tipped in over the head; the forearm curls on toward the left. */
const cR = round(mirrorJoints(leftArm(dir(-0.12, 0.99, 0.06), dir(-0.8, 0.55, 0.06), [0, 0, -35], [0, 0, 1])));
/** Lower arc (left arm): upper arm out and down, the forearm curving back up (elbow below the hand). */
const cL = round(leftArm(dir(0.75, -0.62, 0.15), dir(0.6, 0.75, 0.2), [0, 0, 25], [0, 0, 1]));
const C = { head: cHead, spine: cSpine, left_arm: cL, right_arm: cR, legs: LEAN_LEFT };

// ---- A: nearly straight arms, hands meeting above the head ----
const aBody = body({ spine: [0, 0, 0], chest: [-2, 0, 0] }, { neck: [-4, 0, 0], head: [-6, 0, 0] }, STAND);
export const A_HAND = { fwd: 0.06, height: 0.97, side: 0.045 };
const aL = round(meetWrist(aBody, pick(placeHand(aBody, 'left_arm', A_HAND, { pole: new Vector3(1, 0, -0.35) }).joints, ARM_L)));
const A = { head: { neck: [-4, 0, 0], head: [-6, 0, 0] } as Parts, spine: { spine: [0, 0, 0], chest: [-2, 0, 0] } as Parts, left_arm: aL, right_arm: round(mirrorJoints(aL)), legs: STAND };

// ---- clap: palm to palm at shoulder height, fingers up, forearms rising in a V from the elbows (the interlude) ----
// Before: hands at mid-chest with the forearms level and converging, which read as crossed forearms. The clap is on
// every count (dance.between.open: the same arms with the palms ~27 cm apart on the 'and').
const clBody = body({ spine: [3, 0, 0], chest: [2, 0, 0] }, { neck: [0, 0, 0], head: [0, 0, 0] }, STAND);
export const CLAP_HAND = { fwd: 0.3, height: 0.45 };
const CLAP_POLE = new Vector3(1, -1.5, 0);
/**
 * Left-arm joints (mirrored for the right) with the hand centres `gap` m apart palm to palm (the palm gap: the hand
 * boxes' facing surfaces), palms facing each other and the fingers up: grid search over the wrist's side offset and
 * its joint inside the wrist range (clapShape measures it).
 */
function palmArm(gap: number): Parts {
  let best: { e: number; j: Parts } | undefined;
  for (let side = gap / 2 - 0.02; side <= gap / 2 + 0.06 + 1e-9; side += 0.005) {
    const arm = pick(placeHand(clBody, 'left_arm', { ...CLAP_HAND, side }, { pole: CLAP_POLE }).joints, ARM_L);
    for (let x = -40; x <= 40; x += 5) for (let y = -40; y <= 40; y += 5) for (let z = -60; z <= 60; z += 5) {
      const l = { ...arm, l_wrist: [x, y, z] as Euler };
      const f = fkFull({ ...clBody, ...l, ...mirrorJoints(l) } as JointPose, { x: 0, y: 0, z: 0, yaw: 0 });
      const c = clapShape(f);
      const up = new Vector3(0, -1, 0).applyQuaternion(f.rot.l_wrist).y;
      const e = Math.abs(c.palmGap - gap) * 20 + (1 - c.facing) * 2 + Math.max(0, 0.8 - up) * 2 + (c.crossed ? 5 : 0) + (Math.abs(x) + Math.abs(y) + Math.abs(z)) * 2e-3;
      if (!best || e < best.e) best = { e, j: l };
    }
  }
  return round(best!.j);
}
// (1 cm: the bounce and the hit bring the sampled hands the last centimetre together)
const clL = palmArm(0.01);
const CLAP = { head: { neck: [0, 0, 0], head: [0, 0, 0] } as Parts, spine: { spine: [3, 0, 0], chest: [2, 0, 0] } as Parts, left_arm: clL, right_arm: round(mirrorJoints(clL)), legs: STAND };
/** The clap's open pose (the 'and'): the same height, the palms 27 cm apart and still facing. */
export const CLAP_OPEN_GAP = 0.27;
const opL = palmArm(CLAP_OPEN_GAP);
export const CLAP_OPEN: Parts = { ...opL, ...round(mirrorJoints(opL)) };

export const YMCA_KEYS = { y: Y, m: M, c: C, a: A, clap: CLAP };

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [id, parts] of Object.entries(YMCA_KEYS)) {
    const j = { ...restJoints(), ...Object.assign({}, ...Object.values(parts)) } as JointPose;
    const root = { x: 0, y: groundOffset(j, { x: 0, y: 0, z: 0, yaw: 0 }), z: 0, yaw: 0 };
    const w = fk(j, root);
    const bal = balanceOf(j);
    const p = projectFeasible(j);
    const moved = Math.max(...(['l_wrist', 'r_wrist'] as const).map((n) => { const a = fk(p, root)[n]; return Math.hypot(a[0] - w[n][0], a[1] - w[n][1], a[2] - w[n][2]); }));
    console.log(id, {
      shape: id === 'clap' ? clapShape(fkFull(j, root)) : letterShape(fkFull(j, root)),
      hands: { l: handPlacementOf(j, 'left_arm'), r: handPlacementOf(j, 'right_arm') },
      elbows: [j.l_elbow[0], j.r_elbow[0]], wristsY: [+w.l_wrist[1].toFixed(3), +w.r_wrist[1].toFixed(3)], elbowsXY: [w.l_elbow.map((x) => +x.toFixed(3)), w.r_elbow.map((x) => +x.toFixed(3))],
      intrusion: [+armIntrusion(j, 'l').toFixed(3), +armIntrusion(j, 'r').toFixed(3)],
      balance: { both: bal.bothPlanted, outside: +bal.outside.toFixed(3) }, feetY: [+w.l_ankle[1].toFixed(3), +w.r_ankle[1].toFixed(3)],
      violations: jointViolations(j).map((v) => v.msg), projectionMovesWrist: +moved.toFixed(4),
    });
  }
  {
    const j = { ...restJoints(), ...Object.assign({}, ...Object.values(YMCA_KEYS.clap)), ...CLAP_OPEN } as JointPose;
    console.log('clap open', { shape: clapShape(fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 })), violations: jointViolations(j).map((v) => v.msg), intrusion: [+armIntrusion(j, 'l').toFixed(3), +armIntrusion(j, 'r').toFixed(3)] });
  }
  if (process.argv.includes('--write')) {
    const path = 'data/anchor/cards/ymca.json';
    const card = JSON.parse(readFileSync(path, 'utf8'));
    for (const k of card.keyPoses) if (k.id in YMCA_KEYS) k.joints = YMCA_KEYS[k.id as keyof typeof YMCA_KEYS];
    card.dance.between = { ...card.dance.between, counts: 4, open: CLAP_OPEN, every: 1 };
    writeFileSync(path, JSON.stringify(card, null, 2) + '\n');
    console.log('wrote', path);
  }
}
