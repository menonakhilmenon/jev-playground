// The mount props (mount.ts, docs/mount.md), drawn by props.ts's board-seat layer (clip.seats[].board, kind car / horse /
// lasso; its paths' rows [tMs, x, z, yaw, y, pitch, roll, ...scalars, ...points (x, y, z), ...directions (x, y, z)],
// world; MOUNT_ROW gives each kind's counts):
//   - car (no points): the steering wheel's turn (deg, + clockwise as the driver sees it), the front wheels' steer
//     (deg, + left), the road wheels' turn (deg), the gas and brake pads' tilt (deg up from the floor). An open
//     right-hand-drive roadster round the driver: the floor pan, the seats, the dashboard with its gauges, the steering
//     column and a three-spoke wheel, the windscreen and its frame with the rear-view mirror, the door mirrors, the
//     bonnet and boot, four wheels; the scenery: a road ribbon along the car's path through grass, its centre dashes,
//     trees.
//   - horse (points: the left / right fist, the left / right ball of the foot): the gait's weights (walk, trot, canter),
//     the stride phase (strides, unwrapped), the speed (m/s), the stride's period (ms). A bay horse: the barrel, chest
//     and quarters, the neck and head (nodding with the gait), ears, mane, tail; four two-segment legs posed per frame
//     by horseLegs (each hoof planted through its stance, swung forward through its swing); the saddle on its pad, the
//     stirrup leathers to stirrups under the rider's feet, the bridle and the reins from the bit to the fists; the
//     scenery: a dirt track along the path through grass, a post-and-rail fence on the far side.
//   - lasso (points: the throwing fist, the coils' fist, the loop's centre, the dummy's spot; directions: the loop's
//     plane axes u, v): the state (0 held, 1 circling, 2 flying, 3 caught), the loop's radius, the honda's angle on the
//     loop (deg from u toward v), the rope's slack (0 taut .. 1). The loop (drawn as rods round its circle), the spoke /
//     the rope from the fist to the honda (sagging with the slack), the coils hanging from the other fist, the rope
//     between the fists; a roping dummy (a hay bale with a steer's head and horns) on a dirt patch.
// Pure geometry, browser-safe (three only).
import * as THREE from 'three';

export type MountKind = 'car' | 'horse' | 'lasso';
export const MOUNT_KINDS: readonly string[] = ['car', 'horse', 'lasso'];
export const isMountKind = (k: string): k is MountKind => MOUNT_KINDS.includes(k);
/** Each kind's row: scalars after the 7 pose columns, then points, then directions (3 numbers each). */
export const MOUNT_ROW: Record<MountKind, { s: number; p: number; d: number }> = { car: { s: 5, p: 0, d: 0 }, horse: { s: 6, p: 4, d: 0 }, lasso: { s: 4, p: 4, d: 2 } };

/**
 * The car (m; car frame: the origin on the road under the driver's hip point, +Z ahead, +X the driver's left, y up;
 * right-hand drive: the car's centre line is cx to the driver's left): the floor pan (the heels' rest), the seat's
 * cushion top and its back's recline (deg), the steering wheel (its centre, rim radius, the column's tilt from
 * horizontal), the steering ratio, the wheelbase and the axles' spots, the road wheels' radius and track, the heels'
 * spots for the gas / brake / the left foot's rest (x, z), the pads' length, the rear-view and door mirrors, the body's
 * length / width and the door top.
 */
export const MOUNT_CAR = {
  floor: 0.28, seat: 0.52, recline: 14,
  wheel: { c: [0, 0.98, 0.38] as const, r: 0.19, tilt: 24 },
  ratio: 15, base: 2.7, axleF: 1.5, axleR: -1.2, wheelR: 0.32, track: 1.48, cx: 0.37,
  gas: [-0.15, 0.6] as const, brake: [-0.0, 0.6] as const, rest: [0.17, 0.56] as const, pad: 0.2,
  mirror: [0.37, 1.43, 0.6] as const, door: [-0.52, 1.0, 0.7] as const,
  len: [-1.95, 2.35] as const, width: 1.74, doorTop: 0.92, driverDoor: 0.78,
} as const;
/**
 * The horse (m; horse frame: the origin on the ground under the saddle's seat, +Z ahead, +X the horse's left): the
 * seat's top (the rider's pelvis rests there), the stirrup treads (x out, z, height), the stirrup bars on the saddle,
 * the legs' top pivots (front / hind: x out, z, height) and their two segments (to the joint, to the hoof's sole), the
 * neck's pivot, the gaits (speed m/s, stride period ms, stance share, hoof lift m, footfall phases per leg [lf, rf, lh,
 * rh]).
 */
export const MOUNT_HORSE = {
  seat: 1.42, stirrup: { x: 0.25, z: 0.1, y: 0.76 }, bar: [0.15, 1.38, 0.13] as const,
  front: { x: 0.14, z: 0.6, y: 1.0 }, hind: { x: 0.15, z: -0.66, y: 1.04 }, up: 0.53, low: 0.53, hoofX: 0.12,
  neck: [0, 1.27, 0.74] as const,
  walk: { v: 1.6, T: 1100, stance: 0.62, lift: 0.12, off: [0.25, 0.75, 0, 0.5] as const },
  trot: { v: 3.4, T: 720, stance: 0.42, lift: 0.2, off: [0, 0.5, 0.5, 0] as const },
  canter: { v: 5.4, T: 640, stance: 0.38, lift: 0.24, off: [0.3, 0.55, 0, 0.3] as const },
} as const;
/** The lasso: the rope's thickness, the loop's radius held / open, the roping dummy (its spot ahead of the roper, the bale's size, the horns' height). */
export const MOUNT_LASSO = { rope: 0.009, loop0: 0.32, loop: 0.78, dummy: { z: 3.6, bale: [0.42, 0.42, 0.95] as const, horns: 0.86 } } as const;

/** A row at tMs: every column linear between the samples (the yaw the shortest way), held beyond the ends. */
export function mountRowAt(path: readonly (readonly number[])[], tMs: number): number[] {
  const n = path.length;
  if (!n) return [tMs, 0, 0, 0, 0, 0, 0];
  if (tMs <= path[0][0]) return [...path[0]];
  if (tMs >= path[n - 1][0]) return [...path[n - 1]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m][0] <= tMs) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], u = (tMs - a[0]) / Math.max(1e-6, b[0] - a[0]);
  const out = a.map((v, i) => v + ((b[i] ?? v) - v) * u);
  let dy = (b[3] - a[3]) % 360; if (dy > 180) dy -= 360; if (dy < -180) dy += 360;
  out[3] = a[3] + dy * u;
  return out;
}
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const DEG = Math.PI / 180;
const ss = (x: number) => { const u = x <= 0 ? 0 : x >= 1 ? 1 : x; return u * u * (3 - 2 * u); };
const frac = (x: number) => x - Math.floor(x);

// ---------- the car's steering wheel ----------
/** The steering wheel's frame (car frame): its centre, the axis toward the driver, the in-plane up (12 o'clock) and the driver's right (3 o'clock). */
export function carWheelFrame(): { c: THREE.Vector3; n: THREE.Vector3; up: THREE.Vector3; right: THREE.Vector3 } {
  const W = MOUNT_CAR.wheel, t = W.tilt * DEG;
  return { c: V(W.c[0], W.c[1], W.c[2]), n: V(0, Math.sin(t), -Math.cos(t)), up: V(0, Math.cos(t), Math.sin(t)), right: V(-1, 0, 0) };
}
/** A rim point (car frame) at a clock angle (deg, 0 = 12 o'clock, + clockwise as the driver sees it), `out` m toward the driver; and its tangent (toward + angle). */
export function carRim(phi: number, out = 0): { p: THREE.Vector3; tan: THREE.Vector3 } {
  const F = carWheelFrame(), r = MOUNT_CAR.wheel.r, a = phi * DEG;
  const p = F.c.clone().addScaledVector(F.right, r * Math.sin(a)).addScaledVector(F.up, r * Math.cos(a)).addScaledVector(F.n, out);
  return { p, tan: F.right.clone().multiplyScalar(Math.cos(a)).addScaledVector(F.up, -Math.sin(a)).normalize() };
}
/** A pedal pad (car frame): hinged on the floor ahead of the heel, its top surface the plane through the heel line tilted `tilt` deg; the pad's centre on that plane `along` m from the heel. */
export function carPad(which: 'gas' | 'brake', tilt: number, along = 0.17): { c: THREE.Vector3; tilt: number } {
  const H = MOUNT_CAR[which], a = tilt * DEG;
  return { c: V(H[0], MOUNT_CAR.floor + along * Math.sin(a), H[1] + along * Math.cos(a)), tilt };
}

// ---------- the horse's gait ----------
export interface HorseState { ww: number; wt: number; wc: number; ph: number; v: number; T: number }
const LEGS = [
  { id: 'lf', front: true, k: 1 }, { id: 'rf', front: true, k: -1 }, { id: 'lh', front: false, k: 1 }, { id: 'rh', front: false, k: -1 },
] as const;
/** The body's bob (m), pitch (deg, + nose up), roll (deg, + to the left) and the neck's nod (deg, + head down) for a gait state. */
export function horseBody(s: HorseState): { bob: number; pitch: number; roll: number; nod: number } {
  const P = 2 * Math.PI * s.ph;
  const bob = s.ww * 0.012 * Math.cos(2 * P) - s.wt * 0.026 * Math.cos(2 * (P - 2 * Math.PI * 0.21)) + s.wc * 0.034 * Math.sin(P - 0.6);
  const pitch = s.wc * 3.5 * Math.sin(P + 0.9) + s.ww * 0.6 * Math.sin(2 * P);
  const roll = s.ww * 1.2 * Math.sin(P) + s.wt * 0.8 * Math.sin(P);
  const nod = s.ww * 5 * Math.sin(2 * P + 0.4) + s.wc * 9 * Math.sin(P + 2.2) + s.wt * 1.2 * Math.sin(2 * P);
  return { bob, pitch, roll, nod };
}
/** A point of the horse's body (horse frame, the body at rest) moved with the bob / pitch / roll (about the seat). */
export function horseBodyPoint(b: { bob: number; pitch: number; roll: number }, p: THREE.Vector3): THREE.Vector3 {
  const S = MOUNT_HORSE.seat;
  return p.clone().sub(V(0, S, 0)).applyEuler(new THREE.Euler(-b.pitch * DEG, 0, b.roll * DEG, 'YXZ')).add(V(0, S + b.bob, 0));
}
/**
 * The four legs (horse frame, yaw only): each leg's top pivot (on the moving body), its joint (the front knee points
 * forward, the hind hock back) and its hoof's sole. A hoof is planted through its stance (from half the stance's
 * travel ahead of its pivot to as far behind it) and swung forward through the rest of the stride with a lift; the
 * gaits' hoof spots are blended by their weights (a halt: under the pivot).
 */
export function horseLegs(s: HorseState): { id: string; front: boolean; top: THREE.Vector3; joint: THREE.Vector3; hoof: THREE.Vector3 }[] {
  const H = MOUNT_HORSE, b = horseBody(s);
  const gaits = [['walk', s.ww], ['trot', s.wt], ['canter', s.wc]] as const;
  return LEGS.map((L, i) => {
    const P0 = L.front ? H.front : H.hind;
    const top = horseBodyPoint(b, V(L.k * P0.x, P0.y, P0.z));
    let dz = 0, lift = 0, wsum = 0;
    for (const [g, w] of gaits) {
      if (w <= 1e-4) continue;
      const G = H[g];
      const a = (s.v * G.stance * (s.T / 1000)) / 2;
      const u = frac(s.ph - G.off[i]);
      let z: number, l = 0;
      if (u < G.stance) z = a * (1 - (2 * u) / G.stance);
      else { const q = (u - G.stance) / (1 - G.stance); z = -a + 2 * a * ss(q); l = G.lift * Math.sin(Math.PI * q) ** 1.2; }
      dz += w * z; lift += w * l; wsum += w;
    }
    const zc = P0.z + 0.04;
    const hoof = V(L.k * H.hoofX, lift, zc + dz + (1 - Math.min(1, wsum)) * 0);
    // two-bone in the leg's sagittal plane (y, z), the joint forward (front) / back (hind) of the line
    const d = V(0, hoof.y - top.y, hoof.z - top.z);
    const len = Math.min(H.up + H.low - 1e-3, Math.max(0.2, d.length()));
    const along = (H.up * H.up - H.low * H.low + len * len) / (2 * len);
    const h = Math.sqrt(Math.max(0, H.up * H.up - along * along));
    const u1 = d.clone().normalize();
    const perp = V(0, -u1.z, u1.y).multiplyScalar(L.front ? -1 : 1);
    // (perp is the line's normal in the plane: +z side for a front leg)
    if (perp.z < 0 === L.front) perp.multiplyScalar(-1);
    const joint = top.clone().addScaledVector(u1, along).addScaledVector(perp, h);
    joint.x = (top.x + hoof.x) / 2;
    const hf = top.clone().addScaledVector(u1, len); hf.x = hoof.x;
    return { id: L.id, front: L.front, top, joint, hoof: hf };
  });
}

// ---------- meshes ----------
const cm = (color: string, rough = 0.6, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, name?: string) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; if (name) o.name = name; return o; };
const Y = V(0, 1, 0);
/** A unit rod (a cylinder of height 1 along +Y) set between two points. */
function rodTo(o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  const d = b.clone().sub(a), L = Math.max(1e-4, d.length());
  o.position.copy(a).lerp(b, 0.5);
  o.scale.set(1, L, 1);
  o.quaternion.setFromUnitVectors(Y, d.normalize());
}
function fixedRod(g: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material, r2 = r): THREE.Mesh {
  const o = mesh(new THREE.CylinderGeometry(r2, r, 1, 12), m);
  rodTo(o, a, b); g.add(o); return o;
}
const blob = (g: THREE.Object3D, m: THREE.Material, p: [number, number, number], s: [number, number, number], name?: string) => { const o = mesh(new THREE.SphereGeometry(1, 28, 16), m, name); o.position.set(...p); o.scale.set(...s); g.add(o); return o; };
const box = (g: THREE.Object3D, m: THREE.Material, p: [number, number, number], s: [number, number, number], name?: string) => { const o = mesh(new THREE.BoxGeometry(...s), m, name); o.position.set(...p); g.add(o); return o; };

/** A mount's mesh (its origin on the ground under the rider's seat / the roper's spot, +Z ahead). */
export function mountMesh(kind: MountKind, i: number): THREE.Group {
  const g = new THREE.Group();
  g.name = `board_${i}`;
  if (kind === 'car') carMesh(g);
  else if (kind === 'horse') horseMesh(g);
  else lassoMesh(g);
  return g;
}

function carMesh(g: THREE.Group): void {
  const C = MOUNT_CAR;
  const paint = cm('#b8322c', 0.35, 0.3), dark = cm('#24272b', 0.7), trim = cm('#c9ced3', 0.3, 0.8), seatM = cm('#5a3b28', 0.8), glass = cm('#bfd9e6', 0.1, 0, { transparent: true, opacity: 0.22, side: THREE.DoubleSide });
  const cx = C.cx, W = C.width, [zb, zf] = C.len;
  // the floor pan and the sills
  box(g, dark, [cx, C.floor - 0.02, 0.1], [W - 0.12, 0.04, 2.6]);
  box(g, paint, [cx, 0.42, (zb + zf) / 2], [W, 0.3, zf - zb]);
  // the doors / sides up to the door top (the cockpit open above), the driver's side cut lower round the elbow
  for (const sx of [1, -1]) { const top = sx > 0 ? C.doorTop : C.driverDoor; box(g, paint, [cx + sx * (W / 2 - 0.04), (0.57 + top) / 2, 0.05], [0.08, top - 0.57, 2.3]); }
  // the bonnet and the boot, the nose and the tail
  box(g, paint, [cx, 0.74, (0.8 + zf) / 2], [W, 0.22, zf - 0.8]);
  box(g, paint, [cx, 0.72, (zb - 0.85) / 2 - 0.0], [W, 0.2, -0.85 - zb]);
  box(g, dark, [cx, 0.5, zf + 0.01], [W * 0.62, 0.14, 0.03]);
  for (const sx of [1, -1]) { box(g, cm('#f4f1e2', 0.3, 0, { emissive: '#706a50' }), [cx + sx * (W / 2 - 0.22), 0.66, zf - 0.005], [0.22, 0.09, 0.04]); box(g, cm('#c23a2e', 0.4, 0, { emissive: '#501010' }), [cx + sx * (W / 2 - 0.2), 0.68, zb - 0.005], [0.2, 0.07, 0.04]); }
  // the dashboard: the cowl, the gauges in front of the driver
  box(g, dark, [cx, 0.9, 0.74], [W - 0.18, 0.2, 0.2]);
  box(g, cm('#15171a', 0.5), [0, 0.98, 0.64], [0.34, 0.1, 0.03]);
  for (const sx of [1, -1]) { const d = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.01, 20), cm('#e8e4d6', 0.5)); d.rotation.x = Math.PI / 2; d.position.set(sx * 0.07, 0.98, 0.625); g.add(d); }
  // the windscreen and its frame, the rear-view mirror on it
  const ws = new THREE.Group(); ws.position.set(cx, C.doorTop + 0.02, 0.84); ws.rotation.x = -32 * DEG; g.add(ws);
  box(ws, glass, [0, 0.27, 0], [W - 0.2, 0.54, 0.01]);
  for (const sx of [1, -1]) box(ws, trim, [sx * (W / 2 - 0.1), 0.27, 0], [0.03, 0.56, 0.03]);
  box(ws, trim, [0, 0.55, 0], [W - 0.17, 0.03, 0.03]);
  box(g, dark, [C.mirror[0], C.mirror[1], C.mirror[2]], [0.2, 0.06, 0.02]);
  box(g, dark, [C.door[0], C.door[1], C.door[2]], [0.03, 0.08, 0.13]);
  box(g, dark, [cx + W / 2 + 0.03, C.door[1], C.door[2]], [0.03, 0.08, 0.13]);
  // the seats (the driver's and the passenger's): the cushion, the reclined back, the headrest
  for (const x of [0, 2 * cx]) {
    box(g, seatM, [x, C.seat - 0.05, -0.04], [0.48, 0.1, 0.5]);
    const back = new THREE.Group(); back.position.set(x, C.seat, -0.3); back.rotation.x = -C.recline * DEG; g.add(back);
    box(back, seatM, [0, 0.3, -0.04], [0.48, 0.6, 0.1]);
    box(back, seatM, [0, 0.7, -0.05], [0.26, 0.16, 0.09]);
  }
  // the steering column and the wheel (spun in 'car_wheel_spin' about the column)
  const F = carWheelFrame();
  fixedRod(g, F.c.clone().addScaledVector(F.n, -0.05), F.c.clone().addScaledVector(F.n, -0.36), 0.028, dark);
  const wg = new THREE.Group(); wg.name = 'car_wheel';
  wg.position.copy(F.c);
  wg.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(1, 0, 0), F.up, F.n.clone().negate()));
  g.add(wg);
  const spin = new THREE.Group(); spin.name = 'car_wheel_spin'; wg.add(spin);
  const rim = mesh(new THREE.TorusGeometry(C.wheel.r, 0.016, 10, 48), cm('#1c1d20', 0.55)); spin.add(rim);
  const hub = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 20), cm('#2b2d31', 0.5)); hub.rotation.x = Math.PI / 2; spin.add(hub);
  for (const a of [90, 210, 330]) { const s = mesh(new THREE.BoxGeometry(C.wheel.r - 0.03, 0.03, 0.012), trim); const r = a * DEG; s.position.set(Math.cos(r) * (C.wheel.r / 2 + 0.01), Math.sin(r) * (C.wheel.r / 2 + 0.01), 0); s.rotation.z = r; spin.add(s); }
  // a mark at 12 o'clock on the rim: the wheel's turn reads
  box(spin, cm('#d8b23a', 0.5), [0, C.wheel.r, 0], [0.03, 0.035, 0.035]);
  // the pedals' pads (tilted per frame) and the left foot's rest
  for (const w of ['gas', 'brake'] as const) { const p = mesh(new THREE.BoxGeometry(w === 'gas' ? 0.07 : 0.1, 0.015, C.pad), cm('#3a3d42', 0.6, 0.4), `car_${w}`); g.add(p); }
  // the road wheels (front ones steered in 'car_steer_*', all spun in '*_spin')
  for (const [nm, z] of [['f', C.axleF], ['r', C.axleR]] as const) for (const sx of [1, -1]) {
    const wh = new THREE.Group(); wh.name = `car_steer_${nm}${sx > 0 ? 'l' : 'r'}`; wh.position.set(cx + (sx * C.track) / 2, C.wheelR, z); g.add(wh);
    const sp = new THREE.Group(); sp.name = `car_spin_${nm}${sx > 0 ? 'l' : 'r'}`; wh.add(sp);
    const tyre = mesh(new THREE.CylinderGeometry(C.wheelR, C.wheelR, 0.22, 28), cm('#18191b', 0.9)); tyre.rotation.z = Math.PI / 2; sp.add(tyre);
    const hubc = mesh(new THREE.CylinderGeometry(C.wheelR * 0.6, C.wheelR * 0.6, 0.226, 6), trim); hubc.rotation.z = Math.PI / 2; sp.add(hubc);
    box(sp, cm('#e0a030', 0.5), [0, C.wheelR * 0.42, 0], [0.235, 0.06, 0.05]);
  }
}

function horseMesh(g: THREE.Group): void {
  const H = MOUNT_HORSE;
  const coat = cm('#8a5530', 0.7), dark = cm('#2a1d16', 0.8), hoofM = cm('#1d1a18', 0.6), leather = cm('#5b3519', 0.6), steel = cm('#b9c0c7', 0.3, 0.8);
  const body = new THREE.Group(); body.name = 'horse_body'; g.add(body);
  // the body's meshes are placed about the seat (the group sits at the seat, bobbing and pitching about it)
  const B = new THREE.Group(); B.position.y = -H.seat; body.add(B);
  blob(B, coat, [0, 1.07, -0.03], [0.27, 0.31, 0.82]);
  blob(B, coat, [0, 1.12, 0.6], [0.26, 0.31, 0.3]);
  blob(B, coat, [0, 1.13, -0.62], [0.29, 0.31, 0.36]);
  // the neck (in 'horse_neck', nodding about its base) and the head
  const nk = new THREE.Group(); nk.name = 'horse_neck'; nk.position.set(H.neck[0], H.neck[1], H.neck[2]); B.add(nk);
  // (the neck rises 40 deg above the horizontal; the head hangs from its top, the face 55 deg below the horizontal)
  const NA = 50 * DEG, na = V(0, Math.cos(NA), Math.sin(NA)), nup = V(0, Math.sin(NA), -Math.cos(NA));
  const neck = mesh(new THREE.CylinderGeometry(0.11, 0.2, 0.78, 18), coat); neck.position.copy(na.clone().multiplyScalar(0.34)); neck.rotation.x = NA; nk.add(neck);
  const mane = mesh(new THREE.BoxGeometry(0.05, 0.7, 0.07), dark); mane.position.copy(na.clone().multiplyScalar(0.36).addScaledVector(nup, 0.13)); mane.rotation.x = NA; nk.add(mane);
  const hd = new THREE.Group(); hd.name = 'horse_head'; hd.position.copy(na.clone().multiplyScalar(0.72)); hd.rotation.x = -35 * DEG; nk.add(hd);
  blob(hd, coat, [0, -0.04, 0.02], [0.1, 0.13, 0.1]);
  blob(hd, coat, [0, -0.27, 0.02], [0.08, 0.2, 0.085]);
  blob(hd, dark, [0, -0.45, 0.02], [0.075, 0.06, 0.08]);
  for (const sx of [1, -1]) {
    const ear = mesh(new THREE.ConeGeometry(0.03, 0.11, 8), coat); ear.position.set(sx * 0.055, 0.1, -0.03); ear.rotation.z = -sx * 0.2; hd.add(ear);
    blob(hd, dark, [sx * 0.092, -0.08, 0.04], [0.018, 0.022, 0.018]);
    // the bridle's cheek straps and the bit's rings (the reins' ends: 'bit_l' / 'bit_r')
    box(hd, leather, [sx * 0.088, -0.25, 0.02], [0.012, 0.36, 0.025]);
    const bit = new THREE.Object3D(); bit.name = `bit_${sx > 0 ? 'l' : 'r'}`; bit.position.set(sx * 0.085, -0.43, 0.03); hd.add(bit);
    const ring = mesh(new THREE.TorusGeometry(0.022, 0.005, 6, 14), steel); ring.position.copy(bit.position); ring.rotation.y = Math.PI / 2; hd.add(ring);
  }
  box(hd, leather, [0, -0.05, 0.0], [0.2, 0.025, 0.2]);
  // the tail
  const tail = mesh(new THREE.ConeGeometry(0.09, 0.85, 10), dark); tail.position.set(0, 0.88, -1.05); tail.rotation.x = 0.35; B.add(tail);
  // the saddle on its pad: the seat, the pommel and the cantle, the flaps; the stirrup bars ('bar_l' / 'bar_r')
  blob(B, cm('#2e4a7a', 0.85), [0, 1.07, 0.0], [0.283, 0.322, 0.34]);
  const st = blob(B, leather, [0, H.seat - 0.04, 0.0], [0.2, 0.045, 0.3]); void st;
  blob(B, leather, [0, H.seat + 0.0, 0.24], [0.11, 0.06, 0.07]);
  blob(B, leather, [0, H.seat + 0.02, -0.25], [0.16, 0.07, 0.06]);
  for (const sx of [1, -1]) {
    const flap = mesh(new THREE.BoxGeometry(0.02, 0.36, 0.34), leather); flap.position.set(sx * 0.26, H.seat - 0.25, 0.07); flap.rotation.z = sx * 0.26; B.add(flap);
    const bar = new THREE.Object3D(); bar.name = `bar_${sx > 0 ? 'l' : 'r'}`; bar.position.set(sx * H.bar[0], H.bar[1], H.bar[2]); B.add(bar);
  }
  // the legs (posed per frame in the horse's yaw frame: 'leg_<id>_up' / '_low' / '_hoof')
  for (const id of ['lf', 'rf', 'lh', 'rh']) {
    const up = mesh(new THREE.CylinderGeometry(0.05, 0.085, 1, 12), coat, `leg_${id}_up`); g.add(up);
    const low = mesh(new THREE.CylinderGeometry(0.034, 0.042, 1, 10), id.endsWith('h') ? coat : coat, `leg_${id}_low`); g.add(low);
    const hf = mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.07, 14), hoofM, `leg_${id}_hoof`); g.add(hf);
    const sock = mesh(new THREE.SphereGeometry(0.045, 10, 8), dark, `leg_${id}_fet`); g.add(sock);
  }
  // the stirrup leathers, the stirrups, the reins (posed per frame)
  for (const sd of ['l', 'r']) {
    g.add(mesh(new THREE.CylinderGeometry(0.012, 0.012, 1, 6), leather, `leather_${sd}`));
    const s = new THREE.Group(); s.name = `stirrup_${sd}`; g.add(s);
    const tread = mesh(new THREE.BoxGeometry(0.11, 0.012, 0.06), steel); tread.position.y = -0.006; s.add(tread);
    for (const sx of [1, -1]) { const arm = mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.13, 6), steel); arm.position.set(sx * 0.055, 0.06, 0); arm.rotation.z = sx * 0.12; s.add(arm); }
    g.add(mesh(new THREE.CylinderGeometry(0.007, 0.007, 1, 6), dark, `rein_${sd}`));
  }
}

function lassoMesh(g: THREE.Group): void {
  const L = MOUNT_LASSO;
  const rope = cm('#c7a76a', 0.85), straw = cm('#d8bf6a', 0.95), horn = cm('#ece4cf', 0.5), hide = cm('#6a4a35', 0.8);
  // the roping dummy (placed per frame at its spot): the bale, the steer's head with its horns
  const d = new THREE.Group(); d.name = 'dummy'; g.add(d);
  box(d, straw, [0, L.dummy.bale[1] / 2, -0.25], [L.dummy.bale[0], L.dummy.bale[1], L.dummy.bale[2]]);
  for (const z of [-0.55, 0.05]) box(d, cm('#8a6a3a', 0.9), [0, L.dummy.bale[1] / 2, z], [L.dummy.bale[0] + 0.01, L.dummy.bale[1] + 0.01, 0.02]);
  box(d, hide, [0, 0.62, 0.22], [0.08, 0.4, 0.08]);
  blob(d, hide, [0, L.dummy.horns - 0.04, 0.27], [0.12, 0.11, 0.16]);
  blob(d, hide, [0, L.dummy.horns - 0.1, 0.42], [0.08, 0.07, 0.07]);
  for (const sx of [1, -1]) fixedRod(d, V(sx * 0.08, L.dummy.horns, 0.25), V(sx * 0.3, L.dummy.horns + 0.12, 0.3), 0.025, horn, 0.008);
  // the loop's rods, the rope's rods, the coils
  for (let k = 0; k < 28; k++) g.add(mesh(new THREE.CylinderGeometry(L.rope, L.rope, 1, 6), rope, `loop_${k}`));
  for (let k = 0; k < 14; k++) g.add(mesh(new THREE.CylinderGeometry(L.rope, L.rope, 1, 6), rope, `rope_${k}`));
  for (let k = 0; k < 6; k++) g.add(mesh(new THREE.CylinderGeometry(L.rope, L.rope, 1, 6), rope, `link_${k}`));
  const coils = new THREE.Group(); coils.name = 'coils'; g.add(coils);
  for (let k = 0; k < 4; k++) { const c = mesh(new THREE.TorusGeometry(0.15 + 0.008 * k, L.rope, 6, 30), rope); c.position.set(0.01 * k, -0.14, 0.004 * k); c.rotation.y = Math.PI / 2 + 0.08 * k; coils.add(c); }
}

// ---------- scenery ----------
/** The scenery under a mount: a road along the car's path, a dirt track and a fence along the horse's, a dirt patch round the roper and the dummy. */
export function mountScenery(b: { kind: string; paths: readonly (readonly (readonly number[])[])[]; area: readonly number[] }, g: THREE.Group): void {
  const [x0, z0, x1, z1] = b.area;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, W = Math.max(1, x1 - x0), D = Math.max(1, z1 - z0);
  const plane = (w: number, d: number, m: THREE.Material, x: number, y: number, z: number, name: string) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, 0.01, d), m); o.position.set(x, y, z); o.receiveShadow = true; o.name = name; g.add(o); return o; };
  if (b.kind === 'lasso') {
    plane(W + 40, D + 40, cm('#7d8a4e', 0.95), cx, 0.004, cz, 'grass');
    const p = b.paths[0]?.[0];
    if (p) {
      const dirt = new THREE.Mesh(new THREE.CircleGeometry(1, 40), cm('#9a7b55', 0.95)); dirt.rotation.x = -Math.PI / 2; dirt.scale.set(3.2, 4.2, 1);
      const r = p.slice(7 + MOUNT_ROW.lasso.s);
      dirt.position.set((p[1] + r[9]) / 2, 0.012, (p[2] + r[11]) / 2); dirt.receiveShadow = true; g.add(dirt);
    }
    return;
  }
  const path = b.paths[0] ?? [];
  plane(W + 60, D + 60, cm(b.kind === 'car' ? '#5f7d4a' : '#6f8a4a', 0.95), cx, 0.004, cz, 'grass');
  // a ribbon along the path (the road / the track), its spots every ~0.8 m, offset across to the lane's centre
  const across = b.kind === 'car' ? MOUNT_CAR.cx : 0;
  const pts: { x: number; z: number; yaw: number }[] = [];
  let last: { x: number; z: number } | undefined;
  const ext = 14;
  if (path.length) {
    const f = path[0], l = path[path.length - 1];
    const step = (r: readonly number[], d: number) => ({ x: r[1] + Math.sin(r[3] * DEG) * d, z: r[2] + Math.cos(r[3] * DEG) * d, yaw: r[3] });
    for (let d = -ext; d < 0; d += 0.8) pts.push(step(f, d));
    for (const r of path) if (!last || Math.hypot(r[1] - last.x, r[2] - last.z) >= 0.8) { pts.push({ x: r[1], z: r[2], yaw: r[3] }); last = { x: r[1], z: r[2] }; }
    for (let d = 0.8; d <= ext; d += 0.8) pts.push(step(l, d));
  }
  const halfW = b.kind === 'car' ? 3.4 : 1.6;
  const centre = b.kind === 'car' ? 1.7 : 0;
  const ribbon = (half: number, off: number, y: number, m: THREE.Material, name: string) => {
    const pos: number[] = [], idx: number[] = [];
    pts.forEach((p, k) => {
      const r = p.yaw * DEG, ax = Math.cos(r), az = -Math.sin(r);
      for (const s of [1, -1]) { const o = across + off + s * half; pos.push(p.x + ax * o, y, p.z + az * o); }
      if (k > 0) { const a = 2 * (k - 1); idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    });
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
    const o = new THREE.Mesh(geo, m); o.receiveShadow = true; o.name = name; (m as THREE.MeshStandardMaterial).side = THREE.DoubleSide; g.add(o); return o;
  };
  if (pts.length < 2) return;
  ribbon(halfW, centre, 0.014, cm(b.kind === 'car' ? '#55585c' : '#9a7b55', 0.92), b.kind === 'car' ? 'road' : 'track');
  const near = (k: number) => pts[Math.min(pts.length - 1, k)];
  if (b.kind === 'car') {
    // the centre dashes, the kerb lines, trees on the far (left) side
    for (let k = 0; k + 2 < pts.length; k += 4) {
      const a = near(k), c = near(k + 2), r = a.yaw * DEG, ax = Math.cos(r), az = -Math.sin(r), o = across + centre;
      const p = V(a.x + ax * o, 0.0175, a.z + az * o), q = V(c.x + ax * o, 0.0175, c.z + az * o);
      const dsh = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.004, Math.max(0.1, p.distanceTo(q))), cm('#e8e4d6', 0.7)); dsh.position.copy(p).lerp(q, 0.5); dsh.rotation.y = Math.atan2(q.x - p.x, q.z - p.z); g.add(dsh);
    }
    const leaf = cm('#3d6b35', 0.85), trunk = cm('#5a4030', 0.8);
    for (let k = 0; k < pts.length; k += 10) {
      const a = pts[k], r = a.yaw * DEG, o = across + centre + halfW + 2.2 + (k % 3) * 0.6;
      const px = a.x + Math.cos(r) * o, pz = a.z - Math.sin(r) * o;
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 1.6, 8), trunk); t.position.set(px, 0.8, pz); g.add(t);
      const c = new THREE.Mesh(new THREE.SphereGeometry(0.9 + (k % 4) * 0.12, 14, 10), leaf); c.position.set(px, 2.1, pz); c.castShadow = true; g.add(c);
    }
    return;
  }
  // the horse: a post-and-rail fence on the track's far (left) side
  const wood = cm('#8a6a48', 0.85);
  let prev: THREE.Vector3 | undefined;
  for (let k = 0; k < pts.length; k += 3) {
    const a = pts[k], r = a.yaw * DEG, o = halfW + 0.9;
    const p = V(a.x + Math.cos(r) * o, 0, a.z - Math.sin(r) * o);
    box(g, wood, [p.x, 0.6, p.z], [0.1, 1.2, 0.1]);
    if (prev) for (const y of [0.55, 1.05]) fixedRod(g, prev.clone().setY(y), p.clone().setY(y), 0.035, wood);
    prev = p;
  }
}

// ---------- per frame ----------
const rowPt = (r: readonly number[], base: number, i: number) => V(r[base + 3 * i], r[base + 3 * i + 1], r[base + 3 * i + 2]);
/** A world point in the mount's frame (its group: at the row's spot, turned by its yaw). */
const toLocal = (r: readonly number[], p: THREE.Vector3) => { const a = -r[3] * DEG, dx = p.x - r[1], dz = p.z - r[2]; return V(dx * Math.cos(a) + dz * Math.sin(a), p.y, -dx * Math.sin(a) + dz * Math.cos(a)); };

/** A mount's moving parts at tMs. */
export function mountSeatPose(obj: THREE.Group, b: { kind: string; paths: readonly (readonly (readonly number[])[])[] }, tMs: number): void {
  const o = obj.getObjectByName('board_0');
  const path = b.paths[0];
  if (!o || !path?.length) return;
  const r = mountRowAt(path, tMs);
  const kind = b.kind as MountKind;
  const S = 7, P = S + MOUNT_ROW[kind].s, Dd = P + 3 * MOUNT_ROW[kind].p;
  if (kind === 'lasso') { lassoPose(o as THREE.Group, r, S, P, Dd); return; }
  o.position.set(r[1], 0, r[2]);
  o.rotation.set(0, r[3] * DEG, 0);
  if (kind === 'car') {
    // (the body rolls a little in the turns about its sills)
    o.rotation.set(0, r[3] * DEG, 0, 'YXZ');
    const sp = o.getObjectByName('car_wheel_spin'); if (sp) sp.rotation.z = r[S] * DEG;
    for (const n of ['fl', 'fr']) { const w = o.getObjectByName(`car_steer_${n}`); if (w) w.rotation.y = r[S + 1] * DEG; }
    for (const n of ['fl', 'fr', 'rl', 'rr']) { const w = o.getObjectByName(`car_spin_${n}`); if (w) w.rotation.x = r[S + 2] * DEG; }
    for (const [w, k] of [['gas', S + 3], ['brake', S + 4]] as const) {
      const pd = o.getObjectByName(`car_${w}`); if (!pd) continue;
      const q = carPad(w, r[k]); pd.position.copy(q.c).add(V(0, -0.012, 0)); pd.rotation.set(-q.tilt * DEG, 0, 0);
    }
    return;
  }
  // the horse
  const st: HorseState = { ww: r[S], wt: r[S + 1], wc: r[S + 2], ph: r[S + 3], v: r[S + 4], T: r[S + 5] };
  const bd = horseBody(st);
  const body = o.getObjectByName('horse_body');
  if (body) { body.position.set(0, MOUNT_HORSE.seat + bd.bob, 0); body.rotation.set(-bd.pitch * DEG, 0, bd.roll * DEG, 'YXZ'); }
  const nk = o.getObjectByName('horse_neck'); if (nk) nk.rotation.x = bd.nod * DEG;
  for (const L of horseLegs(st)) {
    const up = o.getObjectByName(`leg_${L.id}_up`), low = o.getObjectByName(`leg_${L.id}_low`), hf = o.getObjectByName(`leg_${L.id}_hoof`), fet = o.getObjectByName(`leg_${L.id}_fet`);
    // (the upper segment from a little inside the body)
    if (up) rodTo(up, L.top.clone().add(V(0, 0.12, 0)), L.joint);
    const fetlock = L.hoof.clone().add(V(0, 0.1, 0));
    if (low) rodTo(low, L.joint, fetlock);
    if (fet) fet.position.copy(fetlock);
    if (hf) hf.position.copy(L.hoof).add(V(0, 0.035, 0.0));
  }
  o.updateMatrixWorld(true);
  const local = (n: string) => { const x = o.getObjectByName(n); return x ? o.worldToLocal(x.getWorldPosition(new THREE.Vector3())) : undefined; };
  for (const [sd, i] of [['l', 0], ['r', 1]] as const) {
    const fist = toLocal(r, rowPt(r, P, i)), ball = toLocal(r, rowPt(r, P, 2 + i));
    const bit = local(`bit_${sd}`), bar = local(`bar_${sd}`);
    const rein = o.getObjectByName(`rein_${sd}`); if (rein && bit) rodTo(rein, bit, fist);
    const stp = o.getObjectByName(`stirrup_${sd}`); if (stp) { stp.position.copy(ball).add(V(0, -0.012, 0)); stp.rotation.set(0, 0, 0); }
    const lth = o.getObjectByName(`leather_${sd}`); if (lth && bar) rodTo(lth, bar, ball.clone().add(V(0, 0.12, -0.0)));
  }
}

function lassoPose(o: THREE.Group, r: number[], S: number, P: number, Dd: number): void {
  // (the lasso's points are world: its group stays at the origin)
  o.position.set(0, 0, 0); o.rotation.set(0, 0, 0);
  const state = r[S], R = r[S + 1], honda = r[S + 2] * DEG, slack = r[S + 3];
  const fist = rowPt(r, P, 0), coilF = rowPt(r, P, 1), c = rowPt(r, P, 2), dm = rowPt(r, P, 3);
  const u = rowPt(r, Dd, 0).normalize(), v = rowPt(r, Dd, 1).normalize();
  const d = o.getObjectByName('dummy'); if (d) { d.position.set(dm.x, 0, dm.z); d.rotation.y = Math.atan2(r[1] - dm.x, r[2] - dm.z); }
  const at = (a: number) => c.clone().addScaledVector(u, R * Math.cos(a)).addScaledVector(v, R * Math.sin(a));
  const n = 28;
  for (let k = 0; k < n; k++) { const m = o.getObjectByName(`loop_${k}`); if (m) rodTo(m, at(honda + (2 * Math.PI * k) / n), at(honda + (2 * Math.PI * (k + 1)) / n)); }
  // the spoke / the rope: from the fist to the honda, sagging with the slack
  const H = at(honda);
  const L = fist.distanceTo(H);
  const sag = (state >= 2 ? 0.25 : 0.06) * slack * L;
  const q = (s: number) => fist.clone().lerp(H, s).add(V(0, -sag * 4 * s * (1 - s), 0));
  for (let k = 0; k < 14; k++) { const m = o.getObjectByName(`rope_${k}`); if (m) rodTo(m, q(k / 14), q((k + 1) / 14)); }
  // the coils in the other fist and the rope between the fists
  const co = o.getObjectByName('coils'); if (co) { co.position.copy(coilF); co.rotation.set(0, Math.atan2(fist.x - coilF.x, fist.z - coilF.z) + Math.PI / 2, 0); }
  const lk = (s: number) => coilF.clone().lerp(fist, s).add(V(0, -0.25 * Math.sin(Math.PI * s), 0));
  for (let k = 0; k < 6; k++) { const m = o.getObjectByName(`link_${k}`); if (m) rodTo(m, lk(k / 6), lk((k + 1) / 6)); }
}
