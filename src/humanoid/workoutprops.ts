// The workout props (workout.ts, docs/workout.md), drawn by props.ts's seat layer (clip.seats kinds 'pullup_bar' /
// 'trampoline', their geometry in seat.flw, the prop's frame: origin on the floor, +Z the way the figure faces):
//   - pullup_bar: a free-standing pull-up rig: two uprights on long feet along Z, braced, a top crossbar, and the bar
//     between them (flw.h the bar's centre height, flw.w the uprights' spacing), its grips knurled.
//   - trampoline: a round frame ring on W legs, springs from the ring to the bed's rim, and the bed (a disc of radius
//     flw.d at height flw.h; flw.w the ring's radius) that dips under the feet: flw.dips rows [tMs, cx, cz, depth]
//     (the dip's centre in the prop's frame, its depth there; linear between rows, held beyond the ends). The bed's
//     surface is bedTop(): the depth over a flat patch round the centre, falling off smoothly with the distance from it
//     and to nothing at the rim (the rim is held by the springs). Shared by the solve (the feet stand on it), the judge
//     (checks.ts: the ground under a foot on the bed) and the renderer (the bed's mesh moves per frame).
import * as THREE from 'three';

/** The trampoline (m): the bed's radius / height, the frame ring's radius / tube, the dip's flat patch and fall-off, the rim's soft band, the springs and the W legs. */
export const TRAMPOLINE = { bed: 0.82, frame: 0.98, h: 0.38, tube: 0.022, flat: 0.2, spread: 0.6, rim: 0.25, springs: 44, legs: 6 } as const;
/** The pull-up rig (m): the bar's height and radius, the uprights' spacing and height, the feet's length. */
export const PULLUP_BAR = { h: 2.3, r: 0.016, w: 1.24, post: 2.48, foot: 1.3 } as const;

export interface WorkoutSeatLike { h?: number; w?: number; d?: number; dips?: readonly (readonly number[])[] }

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** The dip at tMs: [cx, cz, depth] (linear between rows, held beyond the ends). */
export function dipAt(dips: readonly (readonly number[])[] | undefined, tMs: number): [number, number, number] {
  if (!dips?.length) return [0, 0, 0];
  if (tMs <= dips[0][0]) return [dips[0][1], dips[0][2], dips[0][3]];
  const n = dips.length;
  if (tMs >= dips[n - 1][0]) return [dips[n - 1][1], dips[n - 1][2], dips[n - 1][3]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (dips[m][0] <= tMs) lo = m; else hi = m; }
  const a = dips[lo], b = dips[hi], u = (tMs - a[0]) / Math.max(1e-6, b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
}
/** The bed's depression at a point (prop frame) for a dip [cx, cz, depth]. */
export function bedDepth(bedR: number, dip: readonly number[], lx: number, lz: number): number {
  const T = TRAMPOLINE;
  const r = Math.hypot(lx, lz);
  if (r >= bedR || dip[2] <= 0) return 0;
  const d = Math.hypot(lx - dip[0], lz - dip[1]);
  const f = d <= T.flat ? 1 : ss(1 - (d - T.flat) / T.spread);
  return dip[2] * f * ss((bedR - r) / T.rim);
}
/** The bed's top under a point (prop frame) at tMs, or undefined off the bed. */
export function bedTop(F: WorkoutSeatLike, lx: number, lz: number, tMs: number): number | undefined {
  const R = F.d ?? TRAMPOLINE.bed;
  if (Math.hypot(lx, lz) > R) return undefined;
  return (F.h ?? TRAMPOLINE.h) - bedDepth(R, dipAt(F.dips, tMs), lx, lz);
}

const cm = (color: string, rough = 0.6, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const Y = new THREE.Vector3(0, 1, 0);
/** A cylinder of radius r from a to b. */
function strut(g: THREE.Group, a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material, seg = 10): THREE.Mesh {
  const d = b.clone().sub(a), L = Math.max(1e-4, d.length());
  const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, L, seg), m);
  o.position.copy(a).lerp(b, 0.5);
  o.quaternion.setFromUnitVectors(Y, d.normalize());
  o.castShadow = true; o.receiveShadow = true;
  g.add(o);
  return o;
}
const NR = 14, NS = 48;

/** The prop's object (into g, in the prop's frame). */
export function workoutObject(kind: string, F: WorkoutSeatLike, g: THREE.Group): void {
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  if (kind === 'pullup_bar') {
    const P = PULLUP_BAR, h = F.h ?? P.h, w = F.w ?? P.w;
    const steel = cm('#2d3138', 0.45, 0.6), chrome = cm('#d4d8dd', 0.18, 0.95), grip = cm('#9aa0a8', 0.55, 0.7);
    for (const sx of [-1, 1]) {
      const x = sx * (w / 2);
      const up = new THREE.Mesh(new THREE.BoxGeometry(0.06, P.post, 0.06), steel);
      up.position.set(x, P.post / 2, 0); up.castShadow = true; g.add(up);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, P.foot), steel);
      foot.position.set(x, 0.025, 0); foot.castShadow = true; g.add(foot);
      for (const sz of [-1, 1]) strut(g, V(x, 0.05, sz * (P.foot / 2 - 0.08)), V(x, 0.95, 0), 0.016, steel, 8);
      // the bar's bracket on the upright
      const br = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.08), steel);
      br.position.set(x, h, 0); g.add(br);
    }
    const top = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.06, 0.06), steel);
    top.position.set(0, P.post - 0.03, 0); top.castShadow = true; g.add(top);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(P.r, P.r, w, 20), chrome);
    bar.rotation.z = Math.PI / 2; bar.position.set(0, h, 0); bar.castShadow = true; g.add(bar);
    for (const sx of [-1, 1]) {
      const k = new THREE.Mesh(new THREE.CylinderGeometry(P.r + 0.002, P.r + 0.002, 0.3, 20), grip);
      k.rotation.z = Math.PI / 2; k.position.set(sx * 0.28, h, 0); g.add(k);
    }
    return;
  }
  if (kind !== 'trampoline') return;
  const T = TRAMPOLINE, h = F.h ?? T.h, R = F.d ?? T.bed, RF = F.w ?? T.frame;
  const steel = cm('#5d6672', 0.35, 0.7), spring = cm('#c9ced4', 0.25, 0.9);
  // the frame ring
  const ring = new THREE.Mesh(new THREE.TorusGeometry(RF, T.tube, 10, 72), steel);
  ring.rotation.x = Math.PI / 2; ring.position.y = h + 0.005; ring.castShadow = true; g.add(ring);
  // the W legs: two uprights each joined by a floor rail along the ring
  for (let i = 0; i < T.legs; i++) {
    const a0 = (2 * Math.PI * i) / T.legs, a1 = a0 + 0.42;
    const p0 = V(RF * Math.sin(a0), 0, RF * Math.cos(a0)), p1 = V(RF * Math.sin(a1), 0, RF * Math.cos(a1));
    strut(g, p0.clone().setY(0.02), p0.clone().setY(h), 0.018, steel, 8);
    strut(g, p1.clone().setY(0.02), p1.clone().setY(h), 0.018, steel, 8);
    strut(g, p0.clone().setY(0.02), p1.clone().setY(0.02), 0.018, steel, 8);
  }
  // the springs from the rim to the ring
  for (let i = 0; i < T.springs; i++) {
    const a = (2 * Math.PI * (i + 0.5)) / T.springs;
    strut(g, V(R * Math.sin(a), h, R * Math.cos(a)), V((RF - T.tube) * Math.sin(a), h + 0.004, (RF - T.tube) * Math.cos(a)), 0.006, spring, 6);
  }
  // the bed: a polar grid whose rings move with the dip (workoutPose); a blue edge band at the rim
  const pos = new Float32Array((1 + NR * NS) * 3), idx: number[] = [];
  const vi = (ri: number, si: number) => (ri === 0 ? 0 : 1 + (ri - 1) * NS + (si % NS));
  for (let si = 0; si < NS; si++) idx.push(0, vi(1, si), vi(1, si + 1));
  for (let ri = 1; ri < NR; ri++) for (let si = 0; si < NS; si++) { const a = vi(ri, si), b = vi(ri, si + 1), c = vi(ri + 1, si), d = vi(ri + 1, si + 1); idx.push(a, c, b, b, c, d); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  const bed = new THREE.Mesh(geo, cm('#1b1e24', 0.85, 0, { side: THREE.DoubleSide }));
  bed.name = 'trampoline_bed'; bed.receiveShadow = true; bed.castShadow = true; bed.frustumCulled = false;
  bed.userData.flw = F;
  g.add(bed);
  bedGeometry(bed, F, 0);
  const band = new THREE.Mesh(new THREE.RingGeometry(R - 0.035, R, NS), cm('#2f6fd1', 0.6, 0, { side: THREE.DoubleSide }));
  band.rotation.x = -Math.PI / 2; band.position.y = h + 0.002; g.add(band);
}
/** The bed's vertices at tMs (its rings over the dip). */
function bedGeometry(bed: THREE.Mesh, F: WorkoutSeatLike, tMs: number): void {
  const T = TRAMPOLINE, h = F.h ?? T.h, R = F.d ?? T.bed;
  const dip = dipAt(F.dips, tMs);
  const a = (bed.geometry as THREE.BufferGeometry).getAttribute('position') as THREE.BufferAttribute;
  a.setXYZ(0, 0, h - bedDepth(R, dip, 0, 0), 0);
  for (let ri = 1; ri <= NR; ri++) {
    const r = (R * ri) / NR - (ri === NR ? 0.004 : 0);
    for (let si = 0; si < NS; si++) {
      const ang = (2 * Math.PI * si) / NS, x = r * Math.sin(ang), z = r * Math.cos(ang);
      a.setXYZ(1 + (ri - 1) * NS + si, x, h - bedDepth(R, dip, x, z), z);
    }
  }
  a.needsUpdate = true;
  (bed.geometry as THREE.BufferGeometry).computeVertexNormals();
}
/** The prop at tMs: the trampoline's bed over its dip. */
export function workoutPose(obj: THREE.Object3D, tMs: number): void {
  const bed = obj.getObjectByName('trampoline_bed') as THREE.Mesh | undefined;
  if (bed) bedGeometry(bed, bed.userData.flw as WorkoutSeatLike, tMs);
}
