// Seat props (chair.ts, docs/sit.md): a plain chair / bench / stool (and a desk for typing) under a staged sit, so the
// figure reads as seated on something. Shared by the render page (src/app/render.ts, the sheets and the judge's
// frames) and the dashboard viewport (src/app/humanoid/viewport.ts). Browser-safe (three only).
import * as THREE from 'three';

/** A seat of the clip (compile.ts ClipSeat): world centre x/z of the seat, its facing yaw (deg), top height (m), shown t0..t1 (ms; -1 = to the end). */
export interface SeatLike { kind: string; x: number; z: number; yaw: number; h: number; t0: number; t1: number }

/** The seat's centre is this far ahead of the seated pelvis (m; the backrest just behind the buttocks). */
export const SEAT_DEPTH_OFFSET = 0.05;
/** A desk in front of a seat: its near edge ahead of the seat's centre (clear of the standing sitter), top height, depth; the scoot in to type (m). */
export const DESK = { nearEdge: 0.6, top: 0.74, depth: 0.6, scoot: 0.2 } as const;
const SEAT_COLOR = '#7a6552';
const DESK_COLOR = '#6a7480';

/** The seat's local geometry: origin on the floor under the seat's centre, +Z = the way the sitter faces. */
export function seatObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const wood = new THREE.MeshStandardMaterial({ color: SEAT_COLOR, roughness: 0.7, metalness: 0 });
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material = wood, rx = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.rotation.x = rx;
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };
  const bench = seat.kind === 'bench', stool = seat.kind === 'stool';
  const W = bench ? 1.3 : 0.46, D = bench ? 0.4 : 0.44, T = 0.045, h = seat.h;
  box(W, T, D, 0, h - T / 2, 0);
  // legs
  const lx = W / 2 - 0.04, lz = D / 2 - 0.04;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.035, h - T, 0.035, sx * lx, (h - T) / 2, sz * lz);
  if (!bench && !stool) {
    // backrest, tilted back a little, from the seat's back edge
    const bh = 0.46, tilt = (12 * Math.PI) / 180;
    const back = box(W, bh, 0.03, 0, 0, 0, wood, -tilt);
    back.position.set(0, h + (bh / 2) * Math.cos(tilt), -D / 2 + 0.015 - (bh / 2) * Math.sin(tilt));
    for (const sx of [-1, 1]) {
      const post = box(0.035, bh, 0.035, 0, 0, 0, wood, -tilt);
      post.position.set(sx * lx, h + (bh / 2) * Math.cos(tilt), -D / 2 + 0.02 - (bh / 2) * Math.sin(tilt));
    }
  }
  if (seat.kind === 'desk') {
    // a desk in front: the top at 74 cm, its near edge clear of the sitter standing up, four thin legs
    const dm = new THREE.MeshStandardMaterial({ color: DESK_COLOR, roughness: 0.6, metalness: 0 });
    const dz = DESK.nearEdge + DESK.depth / 2, dw = 1.1;
    box(dw, 0.035, DESK.depth, 0, DESK.top - 0.0175, dz, dm);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.035, DESK.top - 0.035, 0.035, sx * (dw / 2 - 0.04), (DESK.top - 0.035) / 2, dz + sz * (DESK.depth / 2 - 0.04), dm);
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

/** Is the seat shown at `tMs`? */
export function seatVisible(seat: SeatLike, tMs: number): boolean {
  return tMs >= seat.t0 && (seat.t1 < 0 || tMs <= seat.t1 + 600);
}

/** Keeps a group of seat objects in step with a clip: `set(seats)` on a new clip, `update(tMs, dx, dz)` per frame (dx/dz: the shown root minus the clip's, when root motion is off). */
export function seatLayer(scene: THREE.Scene): { set(seats: readonly SeatLike[] | undefined): void; update(tMs: number, dx?: number, dz?: number): void } {
  const group = new THREE.Group();
  group.name = 'seats';
  scene.add(group);
  let items: { seat: SeatLike; obj: THREE.Group }[] = [];
  return {
    set(seats) {
      for (const it of items) {
        group.remove(it.obj);
        it.obj.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
      }
      items = (seats ?? []).map((seat) => ({ seat, obj: seatObject(seat) }));
      for (const it of items) group.add(it.obj);
    },
    update(tMs, dx = 0, dz = 0) {
      for (const it of items) {
        it.obj.visible = seatVisible(it.seat, tMs);
        it.obj.position.set(it.seat.x + dx, 0, it.seat.z + dz);
      }
    },
  };
}

// ---------- held props (carry.ts, docs/carry.md) ----------
// A suitcase / bucket / shopping bag hanging from the loaded hand, a box between the palms, a sack on the shoulder;
// before the grasp it stands on the floor where the hand takes it, after the release where it was set down. Placed
// from the clip's own sampled pose (fkFull), so the render page, the sheets and the dashboard draw the same thing.

/** A held prop of the clip (compile.ts clip.held, carry.ts ClipHeld). */
export interface HeldLike { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number }

const PROP_COLOR: Record<string, string> = { suitcase: '#3f5873', bucket: '#8c9aa6', bag: '#c9b48a', box: '#a8834f', basket: '#b89660', sack: '#9c8a64', phone: '#22262b', book: '#7a3b32' };
/** Grip (the palm) to the prop's bottom (m) of a hanging prop: the pick-up's handle height (floorreach.ts 'handle'). */
export const HANG_DROP = 0.4;

/** The prop's mesh, origin at its grip (hanging props: the handle; box: its centre; sack: its centre). */
export function heldObject(h: HeldLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `held_${h.object}`;
  const mat = new THREE.MeshStandardMaterial({ color: PROP_COLOR[h.object] ?? '#8a7a66', roughness: 0.75, metalness: h.object === 'bucket' ? 0.35 : 0 });
  const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, m: THREE.Material = mat) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    o.castShadow = true;
    o.receiveShadow = true;
    g.add(o);
    return o;
  };
  const dark = new THREE.MeshStandardMaterial({ color: '#2b2b2b', roughness: 0.6 });
  if (h.object === 'phone') {
    // a phone in the palm (handlook.ts): 7 x 15 x 0.8 cm, the screen (+Z) away from the palm; origin at its centre
    add(new THREE.BoxGeometry(0.072, 0.15, 0.009), 0, 0, 0);
    add(new THREE.PlaneGeometry(0.064, 0.136), 0, 0, 0.0047, new THREE.MeshStandardMaterial({ color: '#8fb8e0', emissive: '#3d6d99', emissiveIntensity: 0.5, roughness: 0.3 }));
    return g;
  }
  if (h.object === 'book') {
    // an open book (handlook.ts): two covers 15 x 22 cm in a shallow V about the spine (Y), the pages (+Z) toward the reader
    const page = new THREE.MeshStandardMaterial({ color: '#efe8d8', roughness: 0.9 });
    for (const sx of [-1, 1]) {
      const half = new THREE.Group();
      half.rotation.y = sx * 0.18;
      const cover = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.22, 0.006), mat);
      cover.position.set(sx * 0.075, 0, -0.004);
      const leaves = new THREE.Mesh(new THREE.BoxGeometry(0.142, 0.21, 0.012), page);
      leaves.position.set(sx * 0.073, 0, 0.005);
      for (const m of [cover, leaves]) { m.castShadow = true; m.receiveShadow = true; half.add(m); }
      g.add(half);
    }
    return g;
  }
  if (h.object === 'suitcase') {
    // the long side along the walk, hanging 5 cm under the handle
    const H = HANG_DROP - 0.05;
    add(new THREE.BoxGeometry(0.14, H, 0.5), 0, -0.05 - H / 2, 0);
    add(new THREE.BoxGeometry(0.03, 0.035, 0.13), 0, -0.035, 0, dark);
  } else if (h.object === 'bucket') {
    const H = 0.27;
    add(new THREE.CylinderGeometry(0.125, 0.1, H, 24, 1, true), 0, -HANG_DROP + H / 2, 0);
    add(new THREE.CircleGeometry(0.1, 24), 0, -HANG_DROP + 0.003, 0).rotation.x = -Math.PI / 2;
    // water near the rim, the bail up to the hand
    add(new THREE.CircleGeometry(0.118, 24), 0, -HANG_DROP + H - 0.04, 0, new THREE.MeshStandardMaterial({ color: '#5d86a8', roughness: 0.2 })).rotation.x = -Math.PI / 2;
    const bail = add(new THREE.TorusGeometry(0.125, 0.006, 6, 24, Math.PI), 0, -HANG_DROP + H, 0, dark);
    bail.scale.set(1, (HANG_DROP - H) / 0.125, 1);
  } else if (h.object === 'bag') {
    const H = 0.3;
    add(new THREE.BoxGeometry(0.13, H, 0.3), 0, -HANG_DROP + H / 2, 0);
    const loop = add(new THREE.TorusGeometry(0.06, 0.006, 6, 16, Math.PI), 0, -HANG_DROP + H, 0, dark);
    loop.rotation.y = Math.PI / 2;
    loop.scale.set(1, (HANG_DROP - H) / 0.06, 1);
  } else if (h.object === 'sack') {
    // lying over the shoulder: most of it hangs down the back
    const s = add(new THREE.SphereGeometry(0.2, 18, 12), 0, 0, -0.04);
    s.scale.set(0.7, 0.65, 1.3);
  } else {
    // box / basket: 36 x 28 x 32 cm, the origin at its centre
    add(new THREE.BoxGeometry(0.36, 0.28, 0.32), 0, 0, 0);
    if (h.object === 'box') add(new THREE.BoxGeometry(0.362, 0.03, 0.05), 0, 0.126, 0, new THREE.MeshStandardMaterial({ color: '#c9b48a', roughness: 0.8 }));
  }
  return g;
}

/** World placement of a held prop on a sampled pose (fkFull output): position of its origin and its yaw (rad). */
export function heldPlacement(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; yaw: number; pitch: number; quat?: THREE.Quaternion } {
  const fw = new THREE.Vector3(0, 0, 1).applyQuaternion(f.rot.hips);
  const yaw = Math.atan2(fw.x, fw.z);
  const palm = (s: 'l' | 'r') => new THREE.Vector3(0, -0.06, 0.005).applyQuaternion(f.rot[`${s}_wrist`]).add(f.pos[`${s}_wrist`]);
  /** The palm normal (left convention: local -X; mirrored for the right hand). */
  const palmN = (s: 'l' | 'r') => new THREE.Vector3(s === 'l' ? -1 : 1, 0, 0).applyQuaternion(f.rot[`${s}_wrist`]).normalize();
  const basis = (x: THREE.Vector3, z: THREE.Vector3) => {
    const zz = z.clone().normalize();
    const xx = x.clone().addScaledVector(zz, -x.dot(zz)).normalize();
    const yy = new THREE.Vector3().crossVectors(zz, xx);
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xx, yy, zz));
  };
  const eye = new THREE.Vector3(0, 0.1, 0.06).applyQuaternion(f.rot.head).add(f.pos.head);
  if (h.kind === 'palm') {
    // the phone's back in the palm, the screen off the palm, its long axis up its plane (the top away from the eyes)
    const n = palmN(h.side);
    const upP = new THREE.Vector3(0, 1, 0).addScaledVector(n, -n.y);
    if (upP.lengthSq() < 1e-4) upP.set(0, 0, 1).applyQuaternion(f.rot.chest);
    const across = new THREE.Vector3().crossVectors(upP.normalize(), n);
    return { pos: palm(h.side).addScaledVector(n, 0.012).addScaledVector(upP, 0.03), yaw, pitch: 0, quat: basis(across, n) };
  }
  if (h.kind === 'open') {
    // the open book between the palms (its spine midway), its pages toward the eyes
    const l = palm('l'), r = palm('r');
    const mid = l.clone().add(r).multiplyScalar(0.5);
    const n = eye.clone().sub(mid).normalize();
    return { pos: mid.addScaledVector(n, 0.02), yaw, pitch: 0, quat: basis(l.clone().sub(r), n) };
  }
  if (h.kind === 'side' || h.kind === 'both') return { pos: palm(h.side), yaw, pitch: 0 };
  const mid = palm('l').add(palm('r')).multiplyScalar(0.5);
  if (h.kind === 'shoulder') {
    const sh = f.pos[`${h.side}_shoulder`];
    // on the shoulder once the hand is up there (else still between the hands, coming up from the floor)
    if (f.pos[`${h.side}_wrist`].y > sh.y - 0.15) {
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(f.rot.chest), back = new THREE.Vector3(0, 0, -1).applyQuaternion(f.rot.chest);
      const inward = new THREE.Vector3(h.side === 'l' ? -1 : 1, 0, 0).applyQuaternion(f.rot.chest);
      return { pos: sh.clone().addScaledVector(up, 0.09).addScaledVector(back, 0.1).addScaledVector(inward, 0.02), yaw, pitch: 0.5 };
    }
    return { pos: mid.add(new THREE.Vector3(0, 0.02, 0)), yaw, pitch: 0 };
  }
  return { pos: mid.add(new THREE.Vector3(0, 0.07, 0)), yaw, pitch: 0 };
}

/** Lowest point (m) of the prop under its origin (keeps it on the floor before the grasp / after the release). */
function heldBottom(h: HeldLike): number {
  if (h.kind === 'palm' || h.kind === 'open') return -10;
  return h.kind === 'side' || h.kind === 'both' ? HANG_DROP : h.object === 'sack' ? 0.16 : 0.14;
}

/** The time (ms) a held prop is placed at: the grasp before it, the release after it. */
export function heldTime(h: HeldLike, tMs: number): number {
  // a phone / book is in the hand(s) the whole clip
  if (h.kind === 'palm' || h.kind === 'open') return tMs;
  return Math.max(h.t0, h.t1 >= 0 ? Math.min(h.t1, tMs) : tMs);
}

type PoseAt = (tMs: number) => { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> };
/** Keeps the held props in step with a clip: `set(held, poseAt)` on a new clip (poseAt = fkFull of the sampled clip), `update(tMs, dx, dz)` per frame. */
export function heldLayer(scene: THREE.Scene): { set(held: readonly HeldLike[] | undefined, poseAt?: PoseAt): void; update(tMs: number, dx?: number, dz?: number): void } {
  const group = new THREE.Group();
  group.name = 'held';
  scene.add(group);
  let items: { h: HeldLike; objs: THREE.Group[] }[] = [];
  let at: PoseAt | undefined;
  return {
    set(held, poseAt) {
      for (const it of items) for (const o of it.objs) {
        group.remove(o);
        o.traverse((x) => { const m = x as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
      }
      at = poseAt;
      items = (held ?? []).map((h) => {
        const sides: ('l' | 'r')[] = h.kind === 'both' ? ['l', 'r'] : [h.side];
        const objs = sides.map((s) => heldObject({ ...h, side: s }));
        return { h, objs };
      });
      for (const it of items) for (const o of it.objs) group.add(o);
    },
    update(tMs, dx = 0, dz = 0) {
      if (!at) return;
      for (const it of items) {
        const tc = heldTime(it.h, tMs);
        const f = at(tc);
        const sides: ('l' | 'r')[] = it.h.kind === 'both' ? ['l', 'r'] : [it.h.side];
        sides.forEach((s, i) => {
          const p = heldPlacement({ ...it.h, side: s }, f);
          const o = it.objs[i];
          // never under the floor (it stands on it before the grasp and after the release)
          o.position.set(p.pos.x + dx, Math.max(p.pos.y, heldBottom(it.h)), p.pos.z + dz);
          o.rotation.set(0, 0, 0);
          // (a book is only shown while it is up)
          o.visible = it.h.kind !== 'open' || (tMs >= it.h.t0 && (it.h.t1 < 0 || tMs <= it.h.t1));
          if (p.quat) { o.quaternion.copy(p.quat); return; }
          o.rotation.y = p.yaw;
          o.rotateX(-p.pitch);
        });
      }
    },
  };
}
