// Wooden-mannequin rig built from primitives. The Object3D hierarchy and joint offsets mirror
// skeleton.ts exactly (one Group per joint, positioned at OFFSETS[joint] under its parent), so
// applyPose(rig, joints, root) reproduces fk() in world space. Works in the browser and in Node.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { JOINTS, type Euler, type JointName, type RootTransform } from './types.js';
import { DEG, OFFSETS, PARENT, FOOT_HEEL, FOOT_TOE, ANKLE_HEIGHT, shoulderOffset } from './skeleton.js';

export interface Rig {
  /** Add this to the scene. Its position/rotation.y carry the RootTransform. */
  root: THREE.Group;
  joints: Record<JointName, THREE.Group>;
  materials: { wood: THREE.MeshStandardMaterial; joint: THREE.MeshStandardMaterial; dark: THREE.MeshStandardMaterial };
  /** Eyeball groups (left, right) under the head: rotate to aim the pupils (applyPose's `eyes`). */
  eyes: THREE.Group[];
}

export interface MannequinOptions { wood?: string; joint?: string; castShadow?: boolean }

export function buildMannequin(opts: MannequinOptions = {}): Rig {
  const wood = new THREE.MeshStandardMaterial({ color: opts.wood ?? '#d9b38c', roughness: 0.55, metalness: 0 });
  const jointMat = new THREE.MeshStandardMaterial({ color: opts.joint ?? '#a8754d', roughness: 0.5, metalness: 0 });
  const dark = new THREE.MeshStandardMaterial({ color: '#3a2a20', roughness: 0.4, metalness: 0 });
  const cast = opts.castShadow ?? true;

  const root = new THREE.Group();
  root.name = 'root';
  const joints = {} as Record<JointName, THREE.Group>;
  for (const j of JOINTS) {
    const g = new THREE.Group();
    g.name = j;
    g.position.set(...OFFSETS[j]);
    (PARENT[j] ? joints[PARENT[j]!] : root).add(g);
    joints[j] = g;
  }

  const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, pos: [number, number, number], scale?: [number, number, number], rot?: [number, number, number]) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    if (scale) m.scale.set(...scale);
    if (rot) m.rotation.set(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG);
    m.castShadow = cast;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const sphere = (r: number) => new THREE.SphereGeometry(r, 32, 20);
  /** Capsule whose total length (incl. caps) is `len`, centered on its origin, along Y. */
  const capsule = (r: number, len: number) => new THREE.CapsuleGeometry(r, Math.max(0.001, len - 2 * r), 8, 20);

  // ---- torso (lathed ovoids, flattened front-to-back) ----
  /** Smooth body of revolution around Y from [y, radius] control points, depth-scaled on Z. */
  const ovoid = (profile: [number, number][], depth: number) => {
    const curve = new THREE.SplineCurve(profile.map(([y, r]) => new THREE.Vector2(r, y)));
    const pts = curve.getPoints(40).map((p) => new THREE.Vector2(Math.max(0.0005, p.x), p.y));
    const geo = new THREE.LatheGeometry(pts, 40);
    geo.scale(1, 1, depth);
    geo.computeVertexNormals();
    return geo;
  };
  // pelvis: wide at the hip joints, rounded under
  add(joints.hips, ovoid([[-0.135, 0.0], [-0.12, 0.08], [-0.07, 0.145], [0.0, 0.15], [0.06, 0.125], [0.085, 0.095], [0.09, 0.0]], 0.72), wood, [0, 0, -0.005]);
  // waist joint
  add(joints.spine, sphere(1), jointMat, [0, 0.0, 0], [0.1, 0.06, 0.08]);
  // abdomen (mostly hidden between pelvis and chest)
  add(joints.spine, ovoid([[-0.02, 0.0], [0.0, 0.08], [0.06, 0.112], [0.14, 0.12], [0.2, 0.09], [0.21, 0.0]], 0.75), wood, [0, 0, 0]);
  // chest: egg, broad at the shoulders
  add(joints.chest, ovoid([[-0.02, 0.0], [0.0, 0.1], [0.06, 0.14], [0.14, 0.165], [0.2, 0.16], [0.245, 0.1], [0.255, 0.0]], 0.68), wood, [0, 0, -0.01]);
  // ---- neck & head ----
  add(joints.neck, capsule(0.042, 0.11), jointMat, [0, 0.04, 0]);
  add(joints.head, sphere(1), wood, [0, 0.1, 0.005], [0.093, 0.112, 0.103]);
  add(joints.head, new THREE.ConeGeometry(0.018, 0.045, 16), wood, [0, 0.09, 0.115], undefined, [90, 0, 0]); // nose
  // eyes: a light eyeball with a dark pupil, each in a group that turns to aim the pupil (sample.eyes)
  const sclera = new THREE.MeshStandardMaterial({ color: '#f3ede3', roughness: 0.35, metalness: 0 });
  const eyes: THREE.Group[] = [];
  for (const sx of [1, -1]) {
    const eye = new THREE.Group();
    eye.name = sx > 0 ? 'l_eye' : 'r_eye';
    eye.position.set(sx * 0.034, 0.115, 0.087);
    joints.head.add(eye);
    add(eye, sphere(0.0165), sclera, [0, 0, 0]);
    add(eye, sphere(0.0085), dark, [0, 0, 0.0115]);
    eyes.push(eye);
  }
  add(joints.head, capsule(0.006, 0.04), dark, [0, 0.055, 0.094], undefined, [0, 0, 90]); // mouth

  for (const s of ['l', 'r'] as const) {
    const sh = joints[`${s}_shoulder`];
    const el = joints[`${s}_elbow`];
    const wr = joints[`${s}_wrist`];
    const hip = joints[`${s}_hip`];
    const kn = joints[`${s}_knee`];
    const an = joints[`${s}_ankle`];
    const upper = -OFFSETS[`${s}_elbow`][1];
    const fore = -OFFSETS[`${s}_wrist`][1];
    const thigh = -OFFSETS[`${s}_knee`][1];
    const shin = -OFFSETS[`${s}_ankle`][1];
    // arms
    add(sh, sphere(0.05), jointMat, [0, 0, 0]);
    add(sh, capsule(0.043, upper), wood, [0, -upper / 2, 0]);
    add(el, sphere(0.041), jointMat, [0, 0, 0]);
    add(el, capsule(0.036, fore), wood, [0, -fore / 2, 0]);
    add(wr, sphere(0.03), jointMat, [0, 0, 0]);
    add(wr, new RoundedBoxGeometry(0.03, 0.1, 0.075, 3, 0.014), wood, [0, -0.06, 0.005]);
    add(wr, capsule(0.013, 0.05), wood, [0, -0.04, 0.045], undefined, [-35, 0, 0]); // thumb
    // legs
    add(hip, sphere(0.06), jointMat, [0, 0, 0]);
    add(hip, capsule(0.066, thigh), wood, [0, -thigh / 2, 0]);
    add(kn, sphere(0.055), jointMat, [0, 0, 0]);
    add(kn, capsule(0.05, shin), wood, [0, -shin / 2, 0]);
    add(an, sphere(0.04), jointMat, [0, 0, 0]);
    const len = FOOT_TOE[2] - FOOT_HEEL[2];
    add(an, new RoundedBoxGeometry(0.095, 0.065, len, 3, 0.025), wood, [0, -ANKLE_HEIGHT + 0.0325, (FOOT_TOE[2] + FOOT_HEEL[2]) / 2]);
  }

  return { root, joints, materials: { wood, joint: jointMat, dark }, eyes };
}

const _e = new THREE.Euler();

/**
 * Applies local joint Eulers (deg, XYZ) and the root transform to the rig; `eyes` = [yaw (+ = the character's left),
 * pitch (+ = down)] in degrees relative to the head (sample.eyes; absent = straight ahead); `shoulders` = [left, right]
 * shoulder elevation in meters (sample.shoulders, a shrug; absent = 0): the shoulder joint rises along the chest's up
 * axis, the arm with it (shoulderOffset).
 */
export function applyPose(rig: Rig, joints: Partial<Record<JointName, Euler>>, root: RootTransform, eyes?: [number, number], shoulders?: [number, number]): void {
  for (const e of rig.eyes ?? []) e.rotation.set((eyes?.[1] ?? 0) * DEG, (eyes?.[0] ?? 0) * DEG, 0);
  rig.joints.l_shoulder.position.set(...shoulderOffset('l', shoulders?.[0] ?? 0));
  rig.joints.r_shoulder.position.set(...shoulderOffset('r', shoulders?.[1] ?? 0));
  rig.root.position.set(root.x, root.y, root.z);
  rig.root.rotation.set(0, root.yaw * DEG, 0);
  for (const j of JOINTS) {
    const e = joints[j] ?? [0, 0, 0];
    _e.set(e[0] * DEG, e[1] * DEG, e[2] * DEG, 'XYZ');
    rig.joints[j].quaternion.setFromEuler(_e);
  }
  rig.root.updateMatrixWorld(true);
}
