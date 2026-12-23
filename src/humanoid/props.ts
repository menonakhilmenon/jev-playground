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
