// Seat props (chair.ts, docs/sit.md): a plain chair / bench / stool (and a desk for typing) under a staged sit, so the
// figure reads as seated on something. Shared by the render page (src/app/render.ts, the sheets and the judge's
// frames) and the dashboard viewport (src/app/humanoid/viewport.ts). Browser-safe (three only).
import * as THREE from 'three';
import { PERFORM_OBJECTS, performObject, performPose } from './performprops.js';
import { SELFCARE_OBJECTS, selfcareObject, selfcarePose } from './selfcareprops.js';
import { outdoorObject, outdoorPose, type OutdoorKind } from './outdoorprops.js';
import { MOUNT_CAR, MOUNT_HORSE, isMountKind, mountMesh, mountScenery, mountSeatPose } from './mountprops.js';
import { workoutObject, workoutPose } from './workoutprops.js';
import { craftHeldObject, craftHeldPose, craftSeatObject, craftSeatPose, type CraftKind, type CraftSeatLike } from './craftprops.js';

/** A seat of the clip (compile.ts ClipSeat): world centre x/z of the seat, its facing yaw (deg), top height (m), shown t0..t1 (ms; -1 = to the end). */
export interface SeatLike { kind: string; x: number; z: number; yaw: number; h: number; t0: number; t1: number; /** A staircase / ladder (stairs.ts): its risers / rungs, the handrail's side (local x sign, default +1). */ n?: number; rail?: number; /** A wall / a paint strip (tool.ts): its width and its bottom (m). */ w?: number; lo?: number; /** A pool (swim.ts): its length along +Z (m; w = its width, h = the waterline). */ len?: number; /** A door (door.ts): the hinge side (local x sign), the handle, the leaf's turn and the lever's press / knob's turn over time ([tMs, deg], linear between samples). */ door?: { hinge: 1 | -1; handle: 'lever' | 'knob'; path: readonly (readonly number[])[]; press: readonly (readonly number[])[] }; /** A chore's furniture (chores.ts): its free side, the plates, the tap, the shirt's slide, the pots. */ chore?: ChoreSeatLike; /** A workbench's nail (handtool.ts): its spot (seat frame) and its exposed length over time ([tMs, m]). */ nail?: NailLike; /** A kitchen counter's / the saw bench's work (prep.ts): the food, the dough, the plank. */ prep?: PrepSeatLike; /** A ride's boards (board.ts): their paths (world), the scenery. */ board?: BoardSeatLike; /** A bowling lane (fencebowl.ts): the ball reaching the pins (ms; -1 none) and its line across the lane (lane frame x). */ bowl?: { strike: number; bx: number }; /** A crawl's laser beams / bar, a climbing wall's holds and pad, a breaking mat (floorwall.ts): the geometry in the prop's frame. */ flw?: FlwSeatLike; /** A cooker / an easel / a pool table (craft.ts, craftprops.ts): the paint, the balls (seat frame, absolute ms). */ craft?: CraftSeatLike }

/** The seat's centre is this far ahead of the seated pelvis (m; the backrest just behind the buttocks). */
export const SEAT_DEPTH_OFFSET = 0.05;
/** A desk in front of a seat: its near edge ahead of the seat's centre (clear of the standing sitter), top height, depth; the scoot in to type (m). */
export const DESK = { nearEdge: 0.6, top: 0.74, depth: 0.6, scoot: 0.2 } as const;
const SEAT_COLOR = '#7a6552';
const DESK_COLOR = '#6a7480';

/** The seat's local geometry: origin on the floor under the seat's centre, +Z = the way the sitter faces. */
export function seatObject(seat: SeatLike): THREE.Group {
  if (seat.kind === 'stairs' || seat.kind === 'ladder') return climbObject(seat);
  if (TOOL_SEATS.has(seat.kind)) return toolSeatObject(seat);
  if (seat.kind === 'pool') return poolObject(seat);
  if (seat.kind === 'hopscotch') return hopscotchObject(seat);
  if (seat.kind === 'hoop') return hoopObject(seat);
  if (seat.kind === 'stove') return stoveObject(seat);
  if (seat.kind === 'gaming') return gamingObject(seat);
  if (seat.kind === 'door') return doorObject(seat);
  if (CHORE_SEATS.has(seat.kind)) return choreSeatObject(seat);
  if (seat.prep && (seat.kind === 'kitchen' || seat.kind === 'workbench')) return prepSeatObject(seat);
  if (seat.craft) return craftSeatObject(seat);
  if (seat.kind === 'workbench') return workbenchObject(seat);
  if (BOARD_SEATS.has(seat.kind) && seat.board) return boardSeatObject(seat);
  if (seat.kind === 'pond' || seat.kind === 'archery_target') return fishBowSeatObject(seat);
  if (seat.kind === 'coatstand') return coatStandObject(seat);
  if (seat.kind === 'bowling_lane') return bowlingLaneObject(seat);
  if (SPORT_SEATS.has(seat.kind)) return sportSceneObject(seat);
  if (seat.kind === 'rope') return ropeObject(seat);
  if (FLW_SEATS.has(seat.kind)) return flwObject(seat);
  if (seat.kind === 'tightrope') return tightropeObject(seat);
  if (seat.kind === 'catwalk') return catwalkObject(seat);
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
  const bench = seat.kind === 'bench' || seat.kind === 'piano', stool = seat.kind === 'stool' || seat.kind === 'drums';
  const W = seat.kind === 'piano' ? PIANO.benchW : bench ? 1.3 : stool ? 0.4 : 0.46, D = bench ? (seat.kind === 'piano' ? 0.36 : 0.4) : stool ? 0.36 : 0.44, T = 0.045, h = seat.h;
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
  if (TABLE_SEATS.has(seat.kind)) tableTop(g, seat.kind);
  if (seat.kind === 'drums') drumKit(g);
  if (seat.kind === 'piano') piano(g);
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

// ---------- instruments (instrument.ts, docs/instrument.md) ----------
// The drum kit and the piano stand in front of the seat (seat frame: origin on the floor under the seat's centre, +X =
// the sitter's left, +Z = the way they face); the guitar, violin, trumpet, bow and sticks are held (heldLayer). The
// frames below are shared by the solve (instrument.ts puts the hands on them) and the renderer (the props are drawn on
// them), so the hands and the props agree on every frame.

/** Drum kit pieces (seat frame, m): playing surface centre (the top of a drum, a cymbal's face), radius; kick / pedals. */
export const KIT = {
  snare: { x: 0.05, y: 0.72, z: 0.4, r: 0.17, depth: 0.13, tilt: 6 },
  rack: { x: 0.11, y: 0.87, z: 0.62, r: 0.12, depth: 0.2, tilt: 22 },
  floor: { x: -0.43, y: 0.62, z: 0.44, r: 0.18, depth: 0.4, tilt: 4 },
  ride: { x: -0.47, y: 0.95, z: 0.47, r: 0.21, depth: 0.004, tilt: 12 },
  hihat: { x: 0.36, y: 0.88, z: 0.38, r: 0.18, depth: 0.004, tilt: 0 },
  crash: { x: 0.36, y: 1.16, z: 0.64, r: 0.21, depth: 0.004, tilt: 18 },
  kick: { x: 0, y: 0.28, z: 0.64, r: 0.27, depth: 0.38 },
} as const;
export type KitPiece = 'snare' | 'rack' | 'floor' | 'ride' | 'hihat' | 'crash';
/** The piano (seat frame, m): the keys' front edge, depth, top; the keyboard's width; the case behind; the bench. */
export const PIANO = { keysZ: 0.26, keysD: 0.15, keysY: 0.73, width: 1.22, caseZ: 0.41, caseD: 0.3, caseH: 0.83, lowZ: 0.56, benchW: 0.78 } as const;

function drumKit(g: THREE.Group): void {
  const shell = new THREE.MeshStandardMaterial({ color: '#8c2f2f', roughness: 0.45, metalness: 0.1 });
  const head = new THREE.MeshStandardMaterial({ color: '#ece7dc', roughness: 0.8 });
  const brass = new THREE.MeshStandardMaterial({ color: '#c9a548', roughness: 0.35, metalness: 0.7 });
  const steel = new THREE.MeshStandardMaterial({ color: '#9aa0a6', roughness: 0.4, metalness: 0.6 });
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true; return m; };
  const stand = (x: number, z: number, y: number) => { const m = mesh(new THREE.CylinderGeometry(0.008, 0.008, y, 8), steel); m.position.set(x, y / 2, z); g.add(m); };
  for (const k of ['snare', 'rack', 'floor'] as const) {
    const d = KIT[k];
    const grp = new THREE.Group();
    grp.position.set(d.x, d.y, d.z);
    grp.rotation.x = (-d.tilt * Math.PI) / 180;
    const body = mesh(new THREE.CylinderGeometry(d.r, d.r, d.depth, 28), shell);
    body.position.y = -d.depth / 2;
    const top = mesh(new THREE.CylinderGeometry(d.r * 0.97, d.r * 0.97, 0.004, 28), head);
    top.position.y = 0.001;
    grp.add(body, top);
    g.add(grp);
    stand(d.x, d.z, d.y - d.depth - 0.02);
  }
  for (const k of ['ride', 'hihat', 'crash'] as const) {
    const d = KIT[k];
    const c = mesh(new THREE.CylinderGeometry(d.r, d.r * 0.98, 0.004, 32), brass);
    c.position.set(d.x, d.y, d.z);
    c.rotation.x = (-d.tilt * Math.PI) / 180;
    g.add(c);
    if (k === 'hihat') { const c2 = c.clone(); c2.position.y -= 0.025; g.add(c2); }
    stand(d.x, d.z, d.y - 0.01);
  }
  // the kick on its side, its batter head toward the drummer; the pedals under the feet
  const kk = KIT.kick;
  const kick = mesh(new THREE.CylinderGeometry(kk.r, kk.r, kk.depth, 32), shell);
  kick.rotation.x = Math.PI / 2;
  kick.position.set(kk.x, kk.y, kk.z + kk.depth / 2);
  const kh = mesh(new THREE.CircleGeometry(kk.r * 0.97, 32), head);
  kh.position.set(kk.x, kk.y, kk.z - 0.002);
  kh.rotation.y = Math.PI;
  g.add(kick, kh);
  for (const px of [-0.11, 0.13]) { const p = mesh(new THREE.BoxGeometry(0.09, 0.015, 0.26), steel); p.position.set(px, 0.02, 0.45); p.rotation.x = -0.12; g.add(p); }
}

function piano(g: THREE.Group): void {
  const P = PIANO;
  const wood = new THREE.MeshStandardMaterial({ color: '#23201e', roughness: 0.35, metalness: 0.1 });
  const ivory = new THREE.MeshStandardMaterial({ color: '#f4f1e8', roughness: 0.5 });
  const ebony = new THREE.MeshStandardMaterial({ color: '#141414', roughness: 0.4 });
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  const W = P.width + 0.16;
  // the case (above the keys and the lower panel below the keybed: the knees go under the keys)
  box(W, P.caseH, P.caseD, 0, P.caseH / 2, P.caseZ + P.caseD / 2, wood);
  box(W, 0.06, P.keysD + 0.02, 0, P.keysY - 0.045, P.keysZ + P.keysD / 2, wood);
  box(W, 0.62, 0.03, 0, 0.31, P.lowZ, wood);
  for (const sx of [-1, 1]) box(0.08, 0.1, P.keysD + 0.04, sx * (P.width / 2 + 0.04), P.keysY, P.keysZ + P.keysD / 2, wood);
  // the white keys (one slab) and the black keys (2-3 groups)
  box(P.width, 0.022, P.keysD, 0, P.keysY - 0.011, P.keysZ + P.keysD / 2, ivory);
  const wk = P.width / 52;
  for (let i = 0; i < 52; i++) {
    const n = i % 7;
    if (n === 2 || n === 6 || i === 51) continue;
    box(wk * 0.55, 0.018, P.keysD * 0.6, -P.width / 2 + (i + 1) * wk, P.keysY + 0.009, P.keysZ + P.keysD * 0.7, ebony);
  }
}

/** A world point of the seat frame (the kit / the piano) of a seat at (x, z, yaw). */
export function seatPoint(seat: { x: number; z: number; yaw: number }, lx: number, ly: number, lz: number): THREE.Vector3 {
  const r = (seat.yaw * Math.PI) / 180;
  return new THREE.Vector3(seat.x + lx * Math.cos(r) + lz * Math.sin(r), ly, seat.z - lx * Math.sin(r) + lz * Math.cos(r));
}

type FK = { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> };
/** An instrument's frame: origin o, n along it (the neck / the axis), t its top's normal, u = t x n. */
export interface InstFrame { o: THREE.Vector3; n: THREE.Vector3; t: THREE.Vector3; u: THREE.Vector3 }
const lv = (q: THREE.Quaternion, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(q);
const frameOf = (o: THREE.Vector3, n0: THREE.Vector3, t0: THREE.Vector3): InstFrame => {
  const n = n0.clone().normalize();
  const t = t0.clone().addScaledVector(n, -t0.dot(n)).normalize();
  return { o, n, t, u: new THREE.Vector3().crossVectors(t, n) };
};
/**
 * The guitar (right-handed): strapped on, its body across the belly over the right hip, the neck up to the left
 * (neckUp deg above the trunk's horizontal, neckFwd deg forward), the top facing out and a little up. Spine frame.
 * half = the body's half length along the neck; hole = the sound hole along the neck; top = the strings above the
 * body's centre plane; fret = the fretting hand's range along the neck from the body (m).
 */
export const GUITAR = { at: [-0.1, -0.045, 0.165] as const, neckUp: 26, neckFwd: 16, topUp: 0.14, half: 0.25, neck: 0.47, hole: 0.085, top: 0.05, fret: [0.14, 0.3] as const };
export function guitarFrame(f: FK, neckUp: number = GUITAR.neckUp): InstFrame {
  const q = f.rot.spine, a = (neckUp * Math.PI) / 180, b = (GUITAR.neckFwd * Math.PI) / 180;
  return frameOf(lv(q, ...GUITAR.at).add(f.pos.spine), lv(q, Math.cos(a) * Math.cos(b), Math.sin(a), Math.cos(a) * Math.sin(b)), lv(q, 0, GUITAR.topUp, 1));
}
/** The violin: its chinrest end on the left collarbone under the jaw, pointing forward-left, tipped up a little, the top rolled toward the bow. Chest frame. */
export const VIOLIN = { at: [0.075, 0.205, 0.075] as const, yaw: 46, up: 9, roll: 32, len: 0.6, bridge: 0.2, top: 0.045, neck: [0.4, 0.47] as const };
export function violinFrame(f: FK): InstFrame {
  const q = f.rot.chest, y = (VIOLIN.yaw * Math.PI) / 180, p = (VIOLIN.up * Math.PI) / 180, r = (VIOLIN.roll * Math.PI) / 180;
  return frameOf(lv(q, ...VIOLIN.at).add(f.pos.chest), lv(q, Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)), lv(q, -Math.sin(r), Math.cos(r), 0));
}
/** The trumpet: the mouthpiece at the lips (head frame, the mouth at [0, 0.055, 0.099]), the bell forward. */
export const TRUMPET = { at: [0, 0.055, 0.108] as const, down: 0.12, valves: 0.21, len: 0.5 };
export function trumpetFrame(f: FK): InstFrame {
  const q = f.rot.head;
  return frameOf(lv(q, ...TRUMPET.at).add(f.pos.head), lv(q, 0, -TRUMPET.down, 1), lv(q, 0, 1, 0));
}
/** Where the instrument wants the left hand's palm (the grip the prop follows while it is carried up or down). */
export function leftGripOf(kind: 'guitar' | 'violin' | 'trumpet', F: InstFrame, s?: number): THREE.Vector3 {
  if (kind === 'guitar') return F.o.clone().addScaledVector(F.n, GUITAR.half + (s ?? 0.22)).addScaledVector(F.t, 0.018).addScaledVector(F.u, -0.038);
  if (kind === 'violin') return F.o.clone().addScaledVector(F.n, s ?? 0.43).addScaledVector(F.t, -0.012).addScaledVector(F.u, 0.032);
  return F.o.clone().addScaledVector(F.n, TRUMPET.valves + 0.02).addScaledVector(F.t, -0.035).addScaledVector(F.u, 0.05);
}
/** The violin's bow contact (on the strings, over the bridge). */
export function bowContact(F: InstFrame): THREE.Vector3 { return F.o.clone().addScaledVector(F.n, VIOLIN.bridge).addScaledVector(F.t, VIOLIN.top); }

// ---------- stairs and ladders (stairs.ts, docs/stairs.md) ----------
// A staircase (local frame: origin on the floor at the foot of the first riser, centred across its width, +Z up the
// flight): riser i (1..n) at lz = (i-1) * tread rises to i * rise; treads 1..n-1 are `tread` deep, the top one is the
// landing. A ladder: rungs every `rung` m from the floor, the rails leaning back `lean` deg from vertical. The height
// field below is shared by the solve (the feet are put on the treads), the checks (judge/checks.ts terrainAt) and the
// renderer, so all three agree on where the floor is.

/** Staircase / ladder geometry (m): a domestic stair (rise 15-18 cm, going 25-30 cm), its width and top landing; a ladder's rung spacing and lean. */
export const STAIRS = { rise: 0.17, tread: 0.28, width: 1.0, landing: 1.2, n: 8, railX: 0.46, railH: 0.9 } as const;
export const LADDER = { rung: 0.3, width: 0.46, lean: 15, n: 9, rail: 0.035 } as const;

/** Height of a staircase's walking surface at a local point (0 = the floor around it). */
export function stairHeightLocal(n: number, lx: number, lz: number): number {
  if (Math.abs(lx) > STAIRS.width / 2 || lz < 0 || lz > (n - 1) * STAIRS.tread + STAIRS.landing) return 0;
  return Math.min(n, Math.floor(lz / STAIRS.tread) + 1) * STAIRS.rise;
}

/** World point -> the climb prop's local frame (x across, z up the flight). */
export function climbLocal(s: { x: number; z: number; yaw: number }, x: number, z: number): { lx: number; lz: number } {
  const r = (s.yaw * Math.PI) / 180, dx = x - s.x, dz = z - s.z;
  return { lx: dx * Math.cos(r) - dz * Math.sin(r), lz: dx * Math.sin(r) + dz * Math.cos(r) };
}

/**
 * A tightrope (walkstyle.ts, docs/walkstyle.md): a wire `h` m up between two platforms, along +Z of the prop's frame
 * (origin on the floor under the walker's start). The start platform ends at z0 (the wire's start), the far one starts
 * at z0 + len; the wire's top is the ground within `half` of its line (a foot on it: the ankle over the wire). Posts at
 * the wire's ends, a guy line from each post to the floor.
 */
export const TIGHTROPE = { h: 0.5, len: 2.2, z0: 0.24, plat: { w: 0.78, d: 0.72 }, half: 0.06, r: 0.011, post: 0.45 } as const;
/** The tightrope's ground height in its frame (m): a platform's top, the wire's top within `half` of its line, else the floor. */
export function tightropeHeightLocal(len: number, lx: number, lz: number): number {
  const T = TIGHTROPE;
  if (Math.abs(lx) <= T.plat.w / 2 && ((lz >= T.z0 - T.plat.d && lz <= T.z0) || (lz >= T.z0 + len && lz <= T.z0 + len + T.plat.d))) return T.h;
  if (Math.abs(lx) <= T.half && lz > T.z0 && lz < T.z0 + len) return T.h;
  return 0;
}
/** A catwalk (walkstyle.ts): a raised-edge strip on the floor along +Z (from z0, `len` long, `w` wide), lights along its edges, a backdrop at the start. */
export const CATWALK = { w: 1.3, z0: -1.4, len: 7.0, h: 0.012 } as const;

/** Is there a climbing prop (a staircase, a ladder) in the clip's seats? */
export function hasTerrain(seats: readonly SeatLike[] | undefined): boolean {
  return !!seats?.some((s) => s.kind === 'stairs' || s.kind === 'ladder' || s.kind === 'tightrope');
}

/** A ladder rung's top (m) and its z along the ladder (local) for rung i (1..n). */
export function rungOf(i: number): { top: number; lz: number } {
  const y = i * LADDER.rung;
  return { top: y + 0.016, lz: y * Math.tan((LADDER.lean * Math.PI) / 180) };
}

/**
 * Ground height at a world point (m): 0 on the floor, the tread / landing of a staircase of the clip. With the point's
 * height `y`, a ladder's rungs count too: the highest rung at most 3 cm above the point whose footprint (a foot on it:
 * the ball on the rung, the heel behind) contains it.
 */
export function terrainAt(seats: readonly SeatLike[] | undefined, x: number, z: number, y?: number): number {
  if (!seats) return 0;
  let h = 0;
  for (const s of seats) {
    if (s.kind === 'stairs') {
      const { lx, lz } = climbLocal(s, x, z);
      h = Math.max(h, stairHeightLocal(s.n ?? STAIRS.n, lx, lz));
    } else if (s.kind === 'tightrope') {
      const { lx, lz } = climbLocal(s, x, z);
      h = Math.max(h, tightropeHeightLocal(s.len ?? TIGHTROPE.len, lx, lz));
    } else if (s.kind === 'ladder' && y !== undefined) {
      const { lx, lz } = climbLocal(s, x, z);
      if (Math.abs(lx) > LADDER.width / 2 + 0.05) continue;
      for (let i = 1; i <= (s.n ?? LADDER.n); i++) {
        const r = rungOf(i);
        if (r.top > y + 0.03) break;
        if (lz >= r.lz - 0.21 && lz <= r.lz + 0.09) h = Math.max(h, r.top);
      }
    }
  }
  return h;
}

// ---------- tool work (tool.ts, docs/tool.md) ----------
// Long-handled tools held in both hands (a broom, a mop, a rake, a shovel, a paint roller): the shaft runs through
// both palms' grips, the head at a fixed distance below the top hand's grip, so the drawn tool always sits in the
// hands the solve put on it. Tool local frame: +Z up the shaft from the head's contact point (0), +X across the head
// (horizontal; the shovel's from the top hand's knuckle line, so the blade turns over with the wrist), +Y = Z x X.
// Rowing: a rowboat seat prop (the hull, a thwart, the stretcher, the oarlocks) and an oar per hand from the handle
// in the palm through its oarlock. A wall (translucent, so the painter stays visible from the front) and paint strips.

/**
 * Shaft tools (m along the shaft from the head's contact): `top` the top hand's grip axis, `low` the lower hand's
 * (the shovel's lower hand slides down to `lowLift` to lift), `len` the shaft's end. Broom 1.5 m (a long-handled
 * broom), mop 1.5 m, a leaf rake 1.6 m, a D-handle garden shovel 1.1 m (the blade's step 0.29 m up), a hand roller
 * 0.5 m.
 */
export const TOOL = {
  broom: { len: 1.5, top: 1.32, low: 0.97 },
  mop: { len: 1.5, top: 1.32, low: 0.97 },
  rake: { len: 1.6, top: 1.36, low: 1.0 },
  shovel: { len: 1.12, top: 1.07, low: 0.78, lowLift: 0.62, blade: 0.29 },
  roller: { len: 0.5, top: 0.44, low: 0.3, r: 0.035, w: 0.23 },
} as const;
export type ShaftTool = keyof typeof TOOL;
/** The palm surface to the shaft's axis (m): the palm point + its normal x GRIP_R is on the axis. */
export const GRIP_R = 0.02;
/**
 * A fixed-seat rowboat (seat frame: origin on the floorboards under the thwart's centre, +Z toward the rower's feet =
 * the stern): the thwart's top `seat`, the oarlocks at (+-lockX, lockY, lockZ), each oar `oar` long with `inboard`
 * from the oarlock to the handle; the stretcher (the feet) at footZ; the hull `beam` wide, from len[0] to len[1]; the
 * water's surface outside the hull `water` above the floorboards.
 */
export const BOAT = { water: 0.1, seat: 0.25, lockX: 0.7, lockY: 0.44, lockZ: 0.34, inboard: 0.6, oar: 2.15, footZ: 0.7, footX: 0.13, beam: 1.15, len: [-1.35, 1.75] as const, side: 0.38 } as const;
const TOOL_SEATS = new Set(['boat', 'wall', 'paint', 'pile']);

// ---------- the pool (swim.ts, docs/swim.md) ----------
/**
 * A swimming pool standing on the floor (seat frame: origin on the floor under the pool's centre, +Z along its length,
 * the way the swimmer travels): the waterline `water` above the floor (deep enough to tread water), a lane `width`
 * wide. The water is a translucent volume so the body under the surface is seen through it; the far side and the near
 * end are tiled walls, the near side and the far end glass (the sheets' front34 / side cameras look in from -X / +Z).
 */
export const POOL = { water: 1.7, width: 3.0 } as const;
/** Is there a pool in the clip's seats (a staged swim)? */
export function poolOf(seats: readonly SeatLike[] | undefined): SeatLike | undefined {
  return seats?.find((s) => s.kind === 'pool');
}
/** Hopscotch grid (hop.ts SCOTCH): square size (m) and its rows from the seat's origin (its near edge) along +Z (s = one square, d = two side by side). */
export const HOPSCOTCH = { square: 0.42, rows: ['s', 's', 's', 'd', 's', 'd'] as const } as const;

/** A chalk hopscotch grid on the floor: 1-3 single, 4|5 side by side, 6 single, 7|8 side by side, a half-round "home". */
function hopscotchObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_hopscotch';
  const chalk = new THREE.MeshStandardMaterial({ color: '#f3f1ea', roughness: 1, metalness: 0, transparent: true, opacity: 0.85 });
  const W = 0.028, Hh = 0.004;
  const line = (x0: number, z0: number, x1: number, z1: number) => {
    const L = Math.hypot(x1 - x0, z1 - z0);
    const m = new THREE.Mesh(new THREE.BoxGeometry(W, Hh, L + W), chalk);
    m.position.set((x0 + x1) / 2, Hh / 2 + 0.001, (z0 + z1) / 2);
    m.rotation.y = Math.atan2(x1 - x0, z1 - z0);
    m.receiveShadow = true;
    g.add(m);
  };
  const S = HOPSCOTCH.square;
  HOPSCOTCH.rows.forEach((r, i) => {
    const z0 = i * S, z1 = z0 + S, hw = r === 's' ? S / 2 : S;
    line(-hw, z0, hw, z0);
    line(-hw, z1, hw, z1);
    line(-hw, z0, -hw, z1);
    line(hw, z0, hw, z1);
    if (r === 'd') line(0, z0, 0, z1);
  });
  // "home": a half circle past the last row
  const zH = HOPSCOTCH.rows.length * S, R = S * 0.75, N = 10;
  for (let k = 0; k < N; k++) {
    const a0 = Math.PI * (k / N), a1 = Math.PI * ((k + 1) / N);
    line(-R * Math.cos(a0), zH + R * Math.sin(a0), -R * Math.cos(a1), zH + R * Math.sin(a1));
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

/** A basketball hoop (ball.ts): origin on the floor under the rim's centre, the rim at seat.h, the backboard and the post behind it (+Z). */
function hoopObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_hoop';
  const H = seat.h, R = 0.23;
  const M = (color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0, ...extra });
  const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, m: THREE.Material) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  const rim = add(new THREE.TorusGeometry(R, 0.01, 8, 40), 0, H, 0, M('#e0561f', { metalness: 0.4 }));
  rim.rotation.x = Math.PI / 2;
  // the net: an open cone of white cord under the rim
  add(new THREE.CylinderGeometry(R, R * 0.62, 0.42, 16, 4, true), 0, H - 0.21, 0, new THREE.MeshBasicMaterial({ color: '#f4f4f4', wireframe: true }));
  // the backboard (1.8 x 1.05 m, 15 cm behind the rim) with its target square, the bracket, the post
  const bz = R + 0.15;
  add(new THREE.BoxGeometry(1.8, 1.05, 0.03), 0, H + 0.375, bz, M('#f2f4f6', { transparent: true, opacity: 0.85 }));
  const line = M('#d23b2a');
  add(new THREE.BoxGeometry(0.59, 0.03, 0.005), 0, H + 0.15, bz - 0.018, line);
  add(new THREE.BoxGeometry(0.59, 0.03, 0.005), 0, H + 0.6, bz - 0.018, line);
  add(new THREE.BoxGeometry(0.03, 0.45, 0.005), -0.28, H + 0.375, bz - 0.018, line);
  add(new THREE.BoxGeometry(0.03, 0.45, 0.005), 0.28, H + 0.375, bz - 0.018, line);
  add(new THREE.BoxGeometry(0.06, 0.06, 0.16), 0, H - 0.02, R + 0.06, M('#e0561f', { metalness: 0.4 }));
  const post = M('#3d4650', { metalness: 0.3 });
  add(new THREE.BoxGeometry(0.08, 0.08, 0.9), 0, H + 0.2, bz + 0.46, post);
  add(new THREE.CylinderGeometry(0.075, 0.09, H + 0.25, 16), 0, (H + 0.25) / 2, bz + 0.9, post);
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

function poolObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_pool';
  const H = seat.h, Wd = seat.w ?? POOL.width, Ln = seat.len ?? 8;
  const M = (color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0, ...extra });
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, shadow = true) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y, z);
    o.castShadow = shadow;
    o.receiveShadow = true;
    g.add(o);
    return o;
  };
  // the floor of the pool (tiles) with a dark lane line along the middle
  box(Wd, 0.01, Ln, 0, 0.005, 0, M('#cfe6ee'), false);
  box(0.22, 0.004, Ln - 1.0, 0, 0.012, 0, M('#24486b'), false);
  // the walls: tiled at the far side (+X) and the near end (-Z), glass at the near side (-X) and the far end (+Z)
  const tile = M('#bcdbe6'), glass = M('#d8eef5', { transparent: true, opacity: 0.12, depthWrite: false });
  const top = H + 0.12;
  box(0.08, top, Ln, Wd / 2 + 0.04, top / 2, 0, tile);
  box(Wd + 0.16, top, 0.08, 0, top / 2, -Ln / 2 - 0.04, tile);
  box(0.03, top, Ln, -Wd / 2 - 0.015, top / 2, 0, glass, false);
  box(Wd + 0.16, top, 0.03, 0, top / 2, Ln / 2 + 0.015, glass, false);
  // the coping round the rim
  const rim = M('#e9e4da');
  box(0.2, 0.05, Ln + 0.2, Wd / 2 + 0.1, top + 0.025, 0, rim);
  box(Wd + 0.4, 0.05, 0.2, 0, top + 0.025, -Ln / 2 - 0.1, rim);
  // the water: a translucent volume, its surface a little denser
  const vol = new THREE.Mesh(new THREE.BoxGeometry(Wd, H, Ln), M('#3f8fb8', { transparent: true, opacity: 0.32, depthWrite: false, roughness: 0.2 }));
  vol.position.set(0, H / 2, 0);
  g.add(vol);
  const surf = new THREE.Mesh(new THREE.PlaneGeometry(Wd, Ln), M('#5aa7cf', { transparent: true, opacity: 0.45, depthWrite: false, roughness: 0.15, side: THREE.DoubleSide }));
  surf.rotation.x = -Math.PI / 2;
  surf.position.y = H;
  g.add(surf);
  // a lane rope on the surface along the far side (red / white floats; none on the near side, in front of the cameras)
  for (const k of [1]) {
    const n = Math.max(2, Math.floor(Ln / 0.3));
    for (let i = 0; i < n; i++) {
      const f = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.22, 10), M(i % 6 < 3 ? '#c8463c' : '#f2f2f2'));
      f.rotation.x = Math.PI / 2;
      f.position.set(k * (Wd / 2 - 0.25), H + 0.01, -Ln / 2 + 0.15 + i * 0.3);
      g.add(f);
    }
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
const SHAFT_TOOLS = new Set(['broom', 'mop', 'rake', 'shovel', 'roller']);

/** The world oarlock of a side on a sampled pose (the pelvis stays on the thwart: the hips joint is over its centre). */
export function oarlockOf(f: FK, s: 'l' | 'r'): THREE.Vector3 {
  const fw = new THREE.Vector3(0, 0, 1).applyQuaternion(f.rot.hips);
  const yaw = Math.atan2(fw.x, fw.z);
  const k = s === 'l' ? 1 : -1;
  const x = k * BOAT.lockX, z = BOAT.lockZ;
  return new THREE.Vector3(f.pos.hips.x + x * Math.cos(yaw) + z * Math.sin(yaw), BOAT.lockY, f.pos.hips.z - x * Math.sin(yaw) + z * Math.cos(yaw));
}
/** The grip's point on the shaft axis of a hand (the palm point pushed out along its normal). */
export function gripAxisOf(f: FK, s: 'l' | 'r'): THREE.Vector3 {
  const palm = new THREE.Vector3(0, -0.06, 0.005).applyQuaternion(f.rot[`${s}_wrist`]).add(f.pos[`${s}_wrist`]);
  const n = new THREE.Vector3(s === 'l' ? -1 : 1, 0, 0).applyQuaternion(f.rot[`${s}_wrist`]).normalize();
  return palm.addScaledVector(n, GRIP_R);
}
/** A shaft tool's frame from its head point and shaft direction (X across: horizontal, or `across` made square to Z). */
export function toolBasis(z: THREE.Vector3, across?: THREE.Vector3): { x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3 } {
  const Z = z.clone().normalize();
  let X = across ? across.clone().addScaledVector(Z, -across.dot(Z)) : new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), Z);
  if (X.lengthSq() < 1e-6) X = new THREE.Vector3(1, 0, 0).addScaledVector(Z, -Z.x);
  X.normalize();
  return { x: X, y: new THREE.Vector3().crossVectors(Z, X), z: Z };
}
/** The shaft tool's placement on a sampled pose: the shaft from the lower hand's grip through the top hand's, the head `top` below the top grip. */
export function shaftPlacement(object: string, top: 'l' | 'r', f: FK): { head: THREE.Vector3; quat: THREE.Quaternion; z: THREE.Vector3 } {
  const T = TOOL[(SHAFT_TOOLS.has(object) ? object : 'broom') as ShaftTool];
  const a = gripAxisOf(f, top), b = gripAxisOf(f, top === 'l' ? 'r' : 'l');
  const z = a.clone().sub(b).normalize();
  // the shovel's blade turns with the top hand on the D-handle (its knuckle line: the wrist's local Z)
  const across = object === 'shovel' ? new THREE.Vector3(0, 0, 1).applyQuaternion(f.rot[`${top}_wrist`]) : undefined;
  const B = toolBasis(z, across);
  const head = a.clone().addScaledVector(z, -T.top);
  return { head, z, quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(B.x, B.y, B.z)) };
}

/** A shaft tool's mesh (tool local frame, the origin at the head's contact). */
function toolObject(object: string, g: THREE.Group, add: (geo: THREE.BufferGeometry, x: number, y: number, z: number, m?: THREE.Material) => THREE.Mesh): boolean {
  const M = (color: string, rough = 0.6, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  const alongZ = (o: THREE.Mesh) => { o.rotation.x = Math.PI / 2; return o; };
  const shaft = (z0: number, z1: number, r: number, m: THREE.Material) => alongZ(add(new THREE.CylinderGeometry(r, r, z1 - z0, 10), 0, 0, (z0 + z1) / 2, m));
  if (!SHAFT_TOOLS.has(object) && object !== 'oar' && object !== 'dirt') return false;
  const wood = M('#b08a5a', 0.6);
  if (object === 'broom') {
    shaft(0.13, TOOL.broom.len, 0.012, M('#4f7fa6', 0.5));
    // the bristles: a fan along the shaft, 30 cm across, the bottom edge on the floor
    add(new THREE.BoxGeometry(0.3, 0.035, 0.13), 0, 0, 0.065, M('#c9a24a', 0.9));
    add(new THREE.BoxGeometry(0.22, 0.045, 0.04), 0, 0, 0.14, M('#3d5f80', 0.5));
  } else if (object === 'mop') {
    shaft(0.08, TOOL.mop.len, 0.012, M('#8a8f96', 0.4, 0.5));
    // a string mop head splayed on the floor
    const h = add(new THREE.SphereGeometry(0.13, 16, 10), 0, 0, 0.06, M('#e8e2d0', 0.95));
    h.scale.set(1.25, 1.1, 0.55);
    add(new THREE.CylinderGeometry(0.03, 0.03, 0.05, 10), 0, 0, 0.12, M('#5d6670', 0.5)).rotation.x = Math.PI / 2;
  } else if (object === 'rake') {
    shaft(0.36, TOOL.rake.len, 0.012, wood);
    // a leaf rake: tines fanning out from the shaft's end to the floor, 50 cm across
    const tine = M('#4a8a3a', 0.6);
    for (let i = 0; i < 13; i++) {
      const xa = -0.25 + (i * 0.5) / 12;
      const len = Math.hypot(xa, 0.36);
      const o = add(new THREE.BoxGeometry(0.008, 0.004, len), xa / 2, 0.012, 0.18, tine);
      o.rotation.y = Math.atan2(-xa, 0.36);
    }
    add(new THREE.BoxGeometry(0.42, 0.01, 0.012), 0, 0.012, 0.12, tine);
  } else if (object === 'shovel') {
    const S = TOOL.shovel;
    shaft(S.blade - 0.02, S.top - 0.03, 0.014, wood);
    // the blade (its face +Y), the step on its top edge, the D-handle at the top
    const steel = M('#7d858c', 0.35, 0.7);
    const b = add(new THREE.BoxGeometry(0.22, 0.008, S.blade - 0.05), 0, 0, (S.blade - 0.05) / 2 + 0.05, steel);
    void b;
    const tip = add(new THREE.CylinderGeometry(0.11, 0.11, 0.008, 3, 1, false, -Math.PI / 6, Math.PI / 3 * 2), 0, 0, 0.05, steel);
    tip.scale.set(1, 1, 0.45);
    add(new THREE.BoxGeometry(0.22, 0.02, 0.025), 0, -0.01, S.blade - 0.01, steel);
    add(new THREE.BoxGeometry(0.03, 0.03, 0.12), 0.055, 0, S.top - 0.03, wood);
    add(new THREE.BoxGeometry(0.03, 0.03, 0.12), -0.055, 0, S.top - 0.03, wood);
    alongZ(add(new THREE.CylinderGeometry(0.014, 0.014, 0.13, 8), 0, 0, S.top, wood)).rotation.set(0, 0, Math.PI / 2);
  } else if (object === 'roller') {
    const R = TOOL.roller;
    // the roller (its axis across), a wire frame from its end back to the handle
    const roll = add(new THREE.CylinderGeometry(R.r, R.r, R.w, 16), 0, 0, 0, M('#e9e3d2', 0.95));
    roll.rotation.z = Math.PI / 2;
    const wire = M('#9aa0a6', 0.35, 0.7);
    add(new THREE.BoxGeometry(0.006, 0.006, 0.08), R.w / 2 + 0.01, 0, 0.04, wire);
    const diag = add(new THREE.BoxGeometry(0.006, 0.006, Math.hypot(R.w / 2 + 0.01, 0.12)), (R.w / 2 + 0.01) / 2, 0, 0.14, wire);
    diag.rotation.y = Math.atan2(R.w / 2 + 0.01, 0.12);
    shaft(0.2, R.len, 0.016, M('#c0392b', 0.5));
  } else if (object === 'oar') {
    // from the handle (the origin, in the palm) along +Z through the oarlock: the grip, the loom, the blade
    const B = BOAT;
    alongZ(add(new THREE.CylinderGeometry(0.018, 0.018, 0.14, 10), 0, 0, 0, M('#5a3a22', 0.6)));
    alongZ(add(new THREE.CylinderGeometry(0.02, 0.016, B.oar - 0.6, 10), 0, 0, 0.07 + (B.oar - 0.6) / 2, wood));
    add(new THREE.BoxGeometry(0.012, 0.15, 0.5), 0, 0, B.oar - 0.27, wood);
  } else if (object === 'dirt') {
    // a load of soil on the shovel's blade (its face +Y)
    const d = add(new THREE.SphereGeometry(0.09, 12, 8), 0, 0.03, 0.15, M('#6b4a2b', 1));
    d.scale.set(1, 0.45, 1.1);
  }
  return true;
}

/** The boat, the wall, a paint strip, a pile of soil (seat local frame). */
function toolSeatObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const M = (color: string, rough = 0.7, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, ...extra });
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, ry = 0) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y, z);
    o.rotation.y = ry;
    o.castShadow = true;
    o.receiveShadow = true;
    g.add(o);
    return o;
  };
  if (seat.kind === 'boat') {
    const B = BOAT;
    const hull = M('#2f6f8f', 0.6), inside = M('#c8b48a', 0.8), trim = M('#7a5a3a', 0.6);
    // the hull's plan: full beam amidships, narrowing to the bow (-z) and a transom at the stern (+z)
    const half = (z: number) => (z < 0 ? (B.beam / 2) * Math.sqrt(Math.max(0.02, 1 - Math.pow(z / B.len[0], 2))) : (B.beam / 2) * (1 - 0.35 * Math.pow(z / B.len[1], 2)));
    const N = 10;
    for (const k of [-1, 1]) {
      for (let i = 0; i < N; i++) {
        const za = B.len[0] + ((B.len[1] - B.len[0]) * i) / N, zb = B.len[0] + ((B.len[1] - B.len[0]) * (i + 1)) / N;
        const xa = k * half(za), xb = k * half(zb);
        const L = Math.hypot(xb - xa, zb - za);
        box(0.03, B.side + 0.06, L + 0.01, (xa + xb) / 2, B.side / 2 - 0.03, (za + zb) / 2, hull, Math.atan2(xb - xa, zb - za));
        box(0.05, 0.03, L + 0.01, (xa + xb) / 2, B.side + 0.0, (za + zb) / 2, trim, Math.atan2(xb - xa, zb - za));
      }
    }
    box(2 * half(B.len[1]), B.side + 0.06, 0.03, 0, B.side / 2 - 0.03, B.len[1], hull);
    // the water outside the hull (the blades go under it in the drive)
    const sh = new THREE.Shape();
    sh.moveTo(-9, -9); sh.lineTo(9, -9); sh.lineTo(9, 9); sh.lineTo(-9, 9); sh.lineTo(-9, -9);
    const hole = new THREE.Path();
    const NH = 24;
    for (let i = 0; i <= NH; i++) { const z = B.len[0] + ((B.len[1] - B.len[0]) * i) / NH; const x = half(z) + 0.02; if (i === 0) hole.moveTo(x, -z); else hole.lineTo(x, -z); }
    for (let i = NH; i >= 0; i--) { const z = B.len[0] + ((B.len[1] - B.len[0]) * i) / NH; hole.lineTo(-half(z) - 0.02, -z); }
    sh.holes.push(hole);
    const water = new THREE.Mesh(new THREE.ShapeGeometry(sh), M('#3f7fa8', 0.25, { transparent: true, opacity: 0.88 }));
    water.rotation.x = -Math.PI / 2;
    water.position.y = B.water;
    water.receiveShadow = true;
    g.add(water);
    box(B.beam - 0.06, 0.012, B.len[1] - B.len[0] - 0.4, 0, 0.006, (B.len[0] + B.len[1]) / 2 + 0.15, inside);
    // the thwart (the seat) across the boat, the stretcher for the feet, the oarlocks on short outriggers
    box(2 * half(0) - 0.04, 0.04, 0.24, 0, B.seat - 0.02, 0, trim);
    box(2 * half(0) - 0.04, 0.025, 0.08, 0, 0.0, 0, trim);
    box(0.5, 0.1, 0.03, 0, 0.05, B.footZ + 0.13, trim);
    for (const k of [-1, 1]) {
      box(B.lockX - half(B.lockZ) + 0.04, 0.03, 0.05, k * (half(B.lockZ) + B.lockX) / 2, B.lockY - 0.04, B.lockZ, trim);
      box(0.03, 0.06, 0.03, k * B.lockX, B.lockY - 0.0, B.lockZ, M('#9aa0a6', 0.4));
    }
  } else if (seat.kind === 'wall') {
    // translucent, so the painter is seen through it from the front; the face at local z = 0, toward -Z
    const w = seat.w ?? 3;
    const o = box(w, seat.h, 0.06, 0, seat.h / 2, 0.03, M('#d9d4c8', 0.9, { transparent: true, opacity: 0.32, depthWrite: false }));
    o.castShadow = false;
    box(w, 0.08, 0.07, 0, 0.04, 0.035, M('#b5ac99', 0.8, { transparent: true, opacity: 0.5, depthWrite: false })).castShadow = false;
  } else if (seat.kind === 'paint') {
    const lo = seat.lo ?? 0.4;
    const o = box(seat.w ?? 0.23, seat.h - lo, 0.004, 0, (seat.h + lo) / 2, -0.004, M('#4f8fc9', 0.6, { transparent: true, opacity: 0.62, depthWrite: false }));
    o.castShadow = false;
  } else {
    // a pile of soil on the floor
    const o = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), M('#6b4a2b', 1));
    o.scale.set(1, 0.42, 1);
    o.receiveShadow = true;
    g.add(o);
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

function climbObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };
  if (seat.kind === 'stairs') {
    const n = seat.n ?? STAIRS.n, R = STAIRS.rise, T = STAIRS.tread, W = STAIRS.width;
    const body = new THREE.MeshStandardMaterial({ color: '#8a7764', roughness: 0.8, metalness: 0 });
    const nose = new THREE.MeshStandardMaterial({ color: '#b39a7c', roughness: 0.7, metalness: 0 });
    const rail = new THREE.MeshStandardMaterial({ color: '#5e4c3c', roughness: 0.6, metalness: 0 });
    // each step a solid block from the floor up to its tread (the top one the landing), a lighter nosing strip
    for (let i = 1; i <= n; i++) {
      const d = i === n ? STAIRS.landing : T, z0 = (i - 1) * T;
      mesh(new THREE.BoxGeometry(W, i * R, d), body, 0, (i * R) / 2, z0 + d / 2);
      mesh(new THREE.BoxGeometry(W, 0.012, 0.035), nose, 0, i * R - 0.005, z0 + 0.0175);
    }
    // a handrail on the climber's left (+X: the far side from the sheets' front34 / side cameras), 0.9 m above the
    // nosing line, on posts at the bottom and the top
    const len = Math.hypot((n - 1) * T, (n - 1) * R), ang = Math.atan2((n - 1) * R, (n - 1) * T);
    {
      const x = (seat.rail ?? 1) * STAIRS.railX;
      const r = mesh(new THREE.CylinderGeometry(0.022, 0.022, len, 10), rail, x, R + STAIRS.railH + ((n - 1) * R) / 2, ((n - 1) * T) / 2 + 0.02);
      r.rotation.x = Math.PI / 2 - ang;
      for (const [pz, py] of [[0.02, R], [(n - 1) * T + 0.02, n * R]] as const) mesh(new THREE.CylinderGeometry(0.025, 0.025, STAIRS.railH, 10), rail, x, py + STAIRS.railH / 2, pz);
    }
  } else {
    const n = seat.n ?? LADDER.n, lean = (LADDER.lean * Math.PI) / 180, W = LADDER.width;
    const al = new THREE.MeshStandardMaterial({ color: '#a9b0b6', roughness: 0.4, metalness: 0.6 });
    const L = ((n + 1) * LADDER.rung) / Math.cos(lean);
    // the rails lean away from the climber (+Z), from the floor at lz = 0
    for (const sx of [-1, 1]) {
      const r = mesh(new THREE.BoxGeometry(LADDER.rail, L, 0.06), al, sx * W / 2, (L / 2) * Math.cos(lean), (L / 2) * Math.sin(lean));
      r.rotation.x = lean;
    }
    for (let i = 1; i <= n; i++) {
      const y = i * LADDER.rung;
      const r = mesh(new THREE.CylinderGeometry(0.016, 0.016, W, 10), al, 0, y, y * Math.tan(lean));
      r.rotation.z = Math.PI / 2;
    }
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
        if (it.seat.door) doorPose(it.obj, it.seat.door, tMs);
        if (it.seat.chore) chorePose(it.obj, it.seat, tMs);
        if (it.seat.nail) nailPose(it.obj, it.seat.nail, tMs);
        if (it.seat.prep) prepSeatPose(it.obj, it.seat, tMs);
        if (it.seat.craft) craftSeatPose(it.obj, it.seat, tMs);
        if (it.seat.board) boardSeatPose(it.obj, it.seat.board, tMs);
        if (it.seat.bowl) bowlingLanePose(it.obj, it.seat.bowl, tMs);
        if (it.seat.flw?.dips) workoutPose(it.obj, tMs);
      }
    },
  };
}

// ---------- a door (door.ts, docs/door.md) ----------
/**
 * The door's sizes (m), shared with door.ts: the clear opening, the leaf (width, height, thickness), the jambs, the
 * lever's height, the rose's inset from the latch edge, how far the lever / knob stands off the face, the lever's
 * length, the knob's height, the key cylinder's height, the wall stubs' width and height.
 */
export const DOOR_PROPS = { open: 0.9, leaf: 0.86, h: 2.03, t: 0.04, jamb: 0.06, depth: 0.14, lever: 1.0, inset: 0.065, out: 0.058, len: 0.12, knob: 0.96, key: 0.91, stub: 0.3, wallH: 2.3 } as const;
/** A value of a [tMs, v] path at t (linear between samples, flat beyond the ends). */
function pathValue(path: readonly (readonly number[])[], t: number): number {
  if (!path.length) return 0;
  if (t <= path[0][0]) return path[0][1];
  for (let i = 1; i < path.length; i++) if (t <= path[i][0]) { const a = path[i - 1], b = path[i]; return a[1] + ((b[1] - a[1]) * (t - a[0])) / Math.max(1e-6, b[0] - a[0]); }
  return path[path.length - 1][1];
}
/**
 * The door's local geometry: origin on the floor at the opening's centre in the wall plane, +Z = through it (the way
 * the character walks), +X its left. Two jambs and a head, a short stub of wall each side, and the leaf on a pivot at
 * the hinge (a wooden frame round two glass panes, so the body shows through it; a lever or a knob on both faces with
 * a key cylinder under it). doorPose turns the leaf and presses the lever / turns the knob.
 */
function doorObject(seat: SeatLike): THREE.Group {
  const D = DOOR_PROPS, info = seat.door!, hs = info.hinge;
  const g = new THREE.Group();
  g.name = 'seat_door';
  const M = (color: string, rough = 0.7, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
  const box = (parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y, z);
    o.castShadow = true;
    o.receiveShadow = true;
    parent.add(o);
    return o;
  };
  const trim = M('#e9e4da', 0.6, 0, { transparent: true, opacity: 0.45, depthWrite: false }), wall = M('#cfc8bc', 0.9, 0, { transparent: true, opacity: 0.3, depthWrite: false }), wood = M('#8a5a36', 0.55), steel = M('#b9bec4', 0.3, 0.85);
  const glass = M('#bcd3dc', 0.1, 0.1, { transparent: true, opacity: 0.28, depthWrite: false });
  const half = D.open / 2;
  // the jambs, the head, the wall stubs
  // (the wall is a see-through cutaway: the cameras in front of it see the body behind it)
  for (const sgn of [-1, 1]) {
    box(g, D.jamb, D.h + D.jamb, D.depth, sgn * (half + D.jamb / 2), (D.h + D.jamb) / 2, 0, trim);
    box(g, D.stub, D.wallH, D.depth - 0.02, sgn * (half + D.jamb + D.stub / 2), D.wallH / 2, 0, wall);
  }
  box(g, D.open + 2 * D.jamb, D.jamb, D.depth, 0, D.h + D.jamb / 2, 0, trim);
  box(g, D.open, D.wallH - D.h - D.jamb, D.depth - 0.02, 0, (D.wallH + D.h + D.jamb) / 2, 0, wall);
  for (const o of g.children) o.castShadow = false;
  // the leaf on its pivot at the hinge (+x local = toward the latch edge is -hs)
  const pivot = new THREE.Group();
  pivot.name = 'door_leaf';
  pivot.position.set(hs * (D.leaf / 2), 0, 0);
  g.add(pivot);
  const L = D.leaf, T = D.t, cx = -hs * (L / 2);
  const stile = 0.11, rail = 0.12, bottom = 0.3, lock = [0.9, 1.1] as const;
  box(pivot, stile, D.h, T, -hs * (stile / 2), D.h / 2, 0, wood);
  box(pivot, stile, D.h, T, -hs * (L - stile / 2), D.h / 2, 0, wood);
  box(pivot, L - 2 * stile, rail, T, cx, D.h - rail / 2, 0, wood);
  box(pivot, L - 2 * stile, bottom, T, cx, bottom / 2, 0, wood);
  box(pivot, L - 2 * stile, lock[1] - lock[0], T, cx, (lock[0] + lock[1]) / 2, 0, wood);
  box(pivot, L - 2 * stile, D.h - rail - lock[1], 0.008, cx, (lock[1] + D.h - rail) / 2, 0, glass);
  box(pivot, L - 2 * stile, lock[0] - bottom, 0.008, cx, (bottom + lock[0]) / 2, 0, glass);
  // hinges
  for (const y of [0.25, 1.0, 1.75]) box(pivot, 0.02, 0.1, T + 0.006, 0, y, 0, steel);
  // the handles on both faces (+z local is the far face): a lever pressed about the rose, or a knob turned about its stem
  const xr = -hs * (L - D.inset);
  for (const face of [-1, 1]) {
    const rose = new THREE.Group();
    rose.name = face < 0 ? 'door_handle_near' : 'door_handle_far';
    const y = info.handle === 'lever' ? D.lever : D.knob;
    rose.position.set(xr, y, face * T / 2);
    pivot.add(rose);
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.01, 20), steel);
    plate.rotation.x = Math.PI / 2;
    plate.position.z = face * 0.005;
    rose.add(plate);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, D.out, 12), steel);
    stem.rotation.x = Math.PI / 2;
    stem.position.z = face * D.out / 2;
    rose.add(stem);
    if (info.handle === 'lever') {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(D.len, 0.018, 0.022), steel);
      bar.position.set(hs * (D.len / 2 - 0.01), 0, face * D.out);
      bar.castShadow = true;
      rose.add(bar);
    } else {
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03, 20, 14), steel);
      knob.scale.set(1, 1, 0.75);
      knob.position.z = face * D.out;
      knob.castShadow = true;
      rose.add(knob);
    }
    // the key cylinder under the handle
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.012, 16), M('#a89254', 0.35, 0.8));
    cyl.rotation.x = Math.PI / 2;
    cyl.position.set(xr, D.key, face * (T / 2 + 0.006));
    pivot.add(cyl);
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
/** The door at tMs: the leaf turned on its hinge, the levers pressed (about the rose, the bar going down) / the knobs turned. */
function doorPose(obj: THREE.Group, info: NonNullable<SeatLike['door']>, tMs: number): void {
  const leaf = obj.getObjectByName('door_leaf');
  if (leaf) leaf.rotation.y = (pathValue(info.path, tMs) * Math.PI) / 180;
  const p = (pathValue(info.press, tMs) * Math.PI) / 180;
  for (const n of ['door_handle_near', 'door_handle_far']) {
    const h = obj.getObjectByName(n);
    if (!h) continue;
    // a lever's bar points toward the hinges (+hs x): pressed, its free end goes down
    h.rotation.z = info.handle === 'lever' ? -info.hinge * p : 0;
    h.rotation.x = 0;
    if (info.handle === 'knob') h.rotation.z = p * (n === 'door_handle_near' ? 1 : -1);
  }
}

/**
 * A key (door.ts) in hand terms (groom.ts handPoint: n out of the palm, f along the fingers, z along the thumb side):
 * its bow pinched between the thumb and the side of the index finger at `at`, the blade `len` m along the fingers.
 */
export const KEY_HAND = { at: [0.012, 0.105, 0.03] as [number, number, number], len: 0.055 } as const;
/** The key's placement: the bow at the pinch, +Y along the blade (the fingers), +Z out of the palm (the blade's flat). */
function keyPlacement(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  const A = handAxes(f, h.side);
  const y = A.f.clone().normalize(), z = A.n.clone().addScaledVector(y, -A.n.dot(y)).normalize(), x = new THREE.Vector3().crossVectors(y, z);
  return { pos: handPt(A, KEY_HAND.at), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)) };
}
/**
 * The phone of a call / a selfie (phone.ts, docs/phone.md) in hand terms [n, f, z] (n out of the palm, f along the
 * fingers, z along the thumb side): its centre `c`, its back on the palm, the screen facing out of the palm (`t` = half
 * its thickness); its long axis along the fingers ('call': the top toward the fingertips, the speaker `spk` m from the
 * centre) or along the thumb side ('selfie': held up in the fingers, the thumb up its side, the screen tipped `tilt` deg
 * from the palm's normal back toward the wrist, so it faces back along the outstretched arm). 7.2 x 15 x 0.9 cm.
 */
export const PHONE_HAND = { call: { c: [0.02, 0.07, 0] as [number, number, number], axis: 'f' as const, tilt: 0 }, selfie: { c: [0.026, 0.08, 0.012] as [number, number, number], axis: 'z' as const, tilt: 40 }, t: 0.0045, spk: 0.058, half: [0.036, 0.075] as [number, number] } as const;
/** The screen's normal in hand terms [n, f, z] (phoneScreenOf). */
export const phoneNormalOf = (kind: 'call' | 'selfie'): [number, number, number] => { const a = (PHONE_HAND[kind].tilt * Math.PI) / 180; return [Math.cos(a), -Math.sin(a), 0]; };
/** The phone's screen (world): its centre, its normal (out of the palm), the long axis toward the top. */
export function phoneScreenOf(f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, s: 'l' | 'r', kind: 'call' | 'selfie'): { p: THREE.Vector3; n: THREE.Vector3; up: THREE.Vector3 } {
  const A = handAxes(f, s);
  const H = PHONE_HAND[kind];
  const u = phoneNormalOf(kind);
  const n = A.n.clone().multiplyScalar(u[0]).addScaledVector(A.f, u[1]).normalize();
  const up = (H.axis === 'f' ? A.f : A.z).clone().addScaledVector(n, -(H.axis === 'f' ? A.f : A.z).dot(n)).normalize();
  return { p: handPt(A, [H.c[0] + PHONE_HAND.t * u[0], H.c[1] + PHONE_HAND.t * u[1], H.c[2]]), n, up };
}
/** The phone's placement (its centre; +Y its long axis, +Z the screen's normal). */
function phonePlacement(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  const kind = h.kind === 'selfie' ? 'selfie' : 'call';
  const sc = phoneScreenOf(f, h.side, kind);
  const x = new THREE.Vector3().crossVectors(sc.up, sc.n);
  return { pos: handPt(handAxes(f, h.side), PHONE_HAND[kind].c), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, sc.up, sc.n)) };
}
/** A peace sign (phone.ts selfie): the index and middle fingers out of the fist in a V, in the free hand. */
export const PEACE_HAND = { base: [0.004, 0.1, 0.012] as [number, number, number], len: 0.075, spread: 13, r: 0.0085 } as const;
function peacePlacement(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  const A = handAxes(f, h.side);
  const y = A.f.clone().normalize(), z = A.n.clone().addScaledVector(y, -A.n.dot(y)).normalize(), x = new THREE.Vector3().crossVectors(y, z);
  return { pos: handPt(A, h.kind === 'point' ? [0.004, 0.1, 0.016] : PEACE_HAND.base), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)) };
}
function peaceObject(g: THREE.Group): void {
  const wood = new THREE.MeshStandardMaterial({ color: '#d9b38c', roughness: 0.55, metalness: 0 });
  for (const sx of [-1, 1]) {
    const a = (sx * PEACE_HAND.spread * Math.PI) / 180;
    const fin = new THREE.Mesh(new THREE.CapsuleGeometry(PEACE_HAND.r, PEACE_HAND.len - 2 * PEACE_HAND.r, 4, 8), wood);
    fin.position.set(Math.sin(a) * PEACE_HAND.len * 0.5, Math.cos(a) * PEACE_HAND.len * 0.5, 0);
    fin.rotation.z = -a;
    fin.castShadow = true;
    g.add(fin);
  }
}
/** A pointing index finger (react.ts: "point and laugh"): one finger straight out of the fist along the fingers. */
export const POINT_HAND = { len: 0.08, r: 0.009 } as const;
function pointObject(g: THREE.Group): void {
  const wood = new THREE.MeshStandardMaterial({ color: '#d9b38c', roughness: 0.55, metalness: 0 });
  const fin = new THREE.Mesh(new THREE.CapsuleGeometry(POINT_HAND.r, POINT_HAND.len - 2 * POINT_HAND.r, 4, 8), wood);
  fin.position.set(0, POINT_HAND.len * 0.5, 0);
  fin.castShadow = true;
  g.add(fin);
}
const PHONE_KINDS = new Set(['call', 'selfie', 'peace', 'point']);

function keyObject(g: THREE.Group): void {
  const brass = new THREE.MeshStandardMaterial({ color: '#c9a64a', roughness: 0.3, metalness: 0.85 });
  const bow = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.003, 18), brass);
  bow.rotation.x = Math.PI / 2;
  g.add(bow);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.008, KEY_HAND.len, 0.0025), brass);
  blade.position.y = 0.012 + KEY_HAND.len / 2 - 0.012;
  g.add(blade);
  for (let i = 0; i < 3; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.006, 0.0025), brass); b.position.set(0.005, 0.02 + i * 0.012, 0); g.add(b); }
}

// ---------- grooming props (groom.ts, docs/groom.md) ----------
/**
 * Grooming props (groom.ts), in hand terms [n, f, z] from the wrist (m: n along the palm normal, f along the fingers, z
 * along the thumb side; groom.ts handPoint). toothbrush: the handle through the fist just off the palm (n 0.02) along the thumb side
 * from z -0.03 to 0.17, the bristles 0.135-0.17 pointing against the fingers; comb: its spine along the thumb side
 * (z -0.035..0.135) 2 cm off the palm, its teeth out of the palm to n 0.052; hairbrush: the handle in the fist, the
 * paddle 0.08-0.19 beyond the thumb, its bristles out of the palm to n 0.05. The effector is the point that touches.
 * hat: a brimmed hat, origin at the brim's centre (brim radius 0.15, crown radius 0.1, 0.11 high), held by the brim at
 * its sides; on the head its origin sits at `onHead` in the head frame.
 */
export const GROOM_PROPS = {
  toothbrush: { n: 0.02, f: 0.06, z0: -0.03, z1: 0.17, head: [0.135, 0.17] as const, bristle: 0.012, effector: [0.02, 0.048, 0.155] as [number, number, number] },
  comb: { n: 0.022, f: 0.06, z0: -0.035, z1: 0.135, teeth: 0.03, effector: [0.052, 0.06, 0.05] as [number, number, number] },
  hairbrush: { n: 0.02, f: 0.06, z0: -0.05, z1: 0.08, head: [0.08, 0.19] as const, width: 0.07, bristle: 0.03, effector: [0.05, 0.06, 0.135] as [number, number, number] },
  hat: { brim: 0.15, crown: 0.1, height: 0.11, grip: 0.165, onHead: [0, 0.15, -0.005] as [number, number, number] },
} as const;

const GROOM_OBJECTS = new Set(['toothbrush', 'comb', 'hairbrush', 'hat']);
/** The grooming props' meshes: hand props in hand terms (X = n, Y = f, Z = z on the left hand, -z on the right), the hat from its brim's centre (+Y up). */
function groomObject(h: HeldLike, add: (geo: THREE.BufferGeometry, x: number, y: number, z: number, m?: THREE.Material) => THREE.Mesh): boolean {
  if (!GROOM_OBJECTS.has(h.object)) return false;
  const M = (color: string, rough = 0.5) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
  const k = h.side === 'l' ? 1 : -1;
  const alongZ = (o: THREE.Mesh) => { o.rotation.x = Math.PI / 2; return o; };
  if (h.object === 'toothbrush') {
    const T = GROOM_PROPS.toothbrush, body = M('#3b82c4', 0.35);
    alongZ(add(new THREE.CylinderGeometry(0.0055, 0.0065, T.z1 - T.z0, 10), T.n, T.f, (k * (T.z0 + T.z1)) / 2, body));
    add(new THREE.BoxGeometry(0.008, 0.01, T.head[1] - T.head[0]), T.n, T.f - 0.002, (k * (T.head[0] + T.head[1])) / 2, body);
    add(new THREE.BoxGeometry(0.009, T.bristle, T.head[1] - T.head[0] - 0.004), T.n, T.f - 0.006 - T.bristle / 2, (k * (T.head[0] + T.head[1])) / 2, M('#f2f5f8', 0.9));
    return true;
  }
  if (h.object === 'comb') {
    const C = GROOM_PROPS.comb, dark = M('#2d2a28', 0.4);
    add(new THREE.BoxGeometry(0.009, 0.004, C.z1 - C.z0), C.n + 0.0045, C.f, (k * (C.z0 + C.z1)) / 2, dark);
    const nT = 22;
    for (let i = 0; i < nT; i++) {
      const z = C.z0 + 0.006 + ((C.z1 - C.z0 - 0.012) * i) / (nT - 1);
      add(new THREE.BoxGeometry(C.teeth - 0.004, 0.0025, 0.0028), C.n + 0.009 + (C.teeth - 0.004) / 2, C.f, k * z, dark);
    }
    return true;
  }
  if (h.object === 'hairbrush') {
    const B = GROOM_PROPS.hairbrush, wood = M('#8b5a33', 0.55);
    alongZ(add(new THREE.CylinderGeometry(0.011, 0.013, B.z1 - B.z0, 12), B.n, B.f, (k * (B.z0 + B.z1)) / 2, wood));
    add(new THREE.BoxGeometry(0.016, B.width, B.head[1] - B.head[0]), B.n, B.f, (k * (B.head[0] + B.head[1])) / 2, wood);
    add(new THREE.BoxGeometry(B.bristle - 0.008, B.width - 0.012, B.head[1] - B.head[0] - 0.014), B.n + 0.008 + (B.bristle - 0.008) / 2, B.f, (k * (B.head[0] + B.head[1])) / 2, M('#26221f', 0.9));
    return true;
  }
  const Hh = GROOM_PROPS.hat, felt = M('#4d4237', 0.85);
  add(new THREE.CylinderGeometry(Hh.brim, Hh.brim, 0.008, 36), 0, 0, 0, felt);
  add(new THREE.CylinderGeometry(Hh.crown * 0.92, Hh.crown, Hh.height, 32), 0, Hh.height / 2 + 0.004, 0, felt);
  add(new THREE.CylinderGeometry(Hh.crown + 0.002, Hh.crown + 0.003, 0.022, 32), 0, 0.016, 0, M('#1e1a17', 0.6));
  return true;
}
/** The palm centre (wrist frame [0, -0.06, 0.005]). */
const palmCentre = (f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, s: 'l' | 'r') => new THREE.Vector3(0, -0.06, 0.005).applyQuaternion(f.rot[`${s}_wrist`]).add(f.pos[`${s}_wrist`]);
/** A grooming prop's placement: a hand prop in the hand's frame (origin at the wrist); the hat on the head, or by its brim between the palms. */
export function groomPlacement(h: HeldLike, tMs: number, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion; onHead?: boolean } {
  if (h.object !== 'hat') {
    const q = f.rot[`${h.side}_wrist`];
    const palm = new THREE.Vector3(h.side === 'l' ? -1 : 1, 0, 0).applyQuaternion(q).normalize(), fingers = new THREE.Vector3(0, -1, 0).applyQuaternion(q).normalize();
    const z = new THREE.Vector3().crossVectors(palm, fingers).normalize();
    return { pos: f.pos[`${h.side}_wrist`].clone(), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(palm, fingers, z)) };
  }
  const onHead = h.kind === 'hat_on' ? h.t1 >= 0 && tMs >= h.t1 : tMs < h.t0;
  if (onHead) return { pos: new THREE.Vector3(...GROOM_PROPS.hat.onHead).applyQuaternion(f.rot.head).add(f.pos.head), quat: f.rot.head.clone(), onHead };
  const pl = palmCentre(f, 'l'), pr = palmCentre(f, 'r');
  const X = pl.clone().sub(pr).normalize();
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(f.rot.head);
  const Y = up.addScaledVector(X, -up.dot(X)).normalize();
  const Z = new THREE.Vector3().crossVectors(X, Y);
  return { pos: pl.add(pr).multiplyScalar(0.5).addScaledVector(Y, -0.005), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z)), onHead };
}

// ---------- held props (carry.ts, docs/carry.md) ----------
// A suitcase / bucket / shopping bag hanging from the loaded hand, a box between the palms, a sack on the shoulder;
// before the grasp it stands on the floor where the hand takes it, after the release where it was set down. Placed
// from the clip's own sampled pose (fkFull), so the render page, the sheets and the dashboard draw the same thing.

// ---------- desk / table / counter tasks (table.ts, docs/table.md) ----------
/**
 * The furniture and the things on it (seat frame: origin on the floor under the seat's centre, +X = the sitter's left,
 * +Z = the way they face; the stove's origin is on the floor under the standing cook's pelvis), shared by the solve
 * (table.ts puts the hands on them) and the renderer. desk: its near edge's z, top height, depth, width; keyboard /
 * mouse / paper / plate / bowl: centres (z from the desk's near edge) and sizes; monitor: the screen's centre over the
 * top; stove: a counter-height cooker, its near edge and top; pot: on the front burner, its long handle out to the
 * left (+X) at `handle` from the centre.
 */
export const TABLE_PROPS = {
  desk: { near: 0.22, top: 0.74, depth: 0.72, w: 1.25 },
  keyboard: { z: 0.12, w: 0.44, d: 0.14, h: 0.024 },
  mouse: { x: -0.34, z: 0.16 },
  monitor: { z: 0.55, y: 0.34, w: 0.56, h: 0.33 },
  paper: { x: 0.02, z: 0.2, w: 0.21, d: 0.297 },
  plate: { z: 0.16, r: 0.13, h: 0.018 },
  bowl: { z: 0.15, r: 0.085, h: 0.065 },
  stove: { near: 0.25, top: 0.9, depth: 0.62, w: 0.76 },
  pot: { x: 0.02, z: 0.18, r: 0.115, h: 0.14, handle: 0.27 },
} as const;
/**
 * Hand props of the table tasks in hand terms [n, f, z] from the wrist (groom.ts handPoint: n out of the palm, f along
 * the fingers, z along the thumb side), each from its handle's end `a` to its `tip`, the last `head` of it the tines /
 * blade / bowl. fork / knife / spoon: an overhand grip, the handle in the palm out past the index finger's root (the
 * axis ~0.77 f + 0.64 z); ladle: a wooden spoon in the fist out of the little-finger side (-z); pen: from the thumb web
 * to its tip just past the fingertips (utensilPoint: the tines' tips, a bowl's centre, the pen's tip);
 * cup / mug / glass: the vessel's axis along the thumb side, its centre `c` out of the palm, `lip` the rim's point
 * nearest the face (against the fingers' side of the rim), radius / height.
 */
export const TABLE_HAND = {
  fork: { a: [0.016, 0.03, -0.025] as [number, number, number], tip: [0.026, 0.184, 0.102] as [number, number, number], head: 0.055 },
  knife: { a: [0.016, 0.03, -0.025] as [number, number, number], tip: [0.027, 0.192, 0.109] as [number, number, number], head: 0.1 },
  spoon: { a: [0.016, 0.03, -0.025] as [number, number, number], tip: [0.025, 0.169, 0.09] as [number, number, number], head: 0.05 },
  ladle: { a: [0.022, 0.062, 0.045] as [number, number, number], tip: [0.022, 0.062, -0.285] as [number, number, number], head: 0.07 },
  pen: { a: [-0.005, 0.035, 0.06] as [number, number, number], tip: [0.022, 0.13, 0.008] as [number, number, number] },
  cup: { c: [0.052, 0.058, 0.004] as [number, number, number], r: 0.04, h: 0.095, lip: [0.052, 0.022, 0.054] as [number, number, number] },
  mug: { c: [0.085, 0.058, 0.0] as [number, number, number], r: 0.045, h: 0.1, lip: [0.085, 0.017, 0.052] as [number, number, number] },
  glass: { c: [0.05, 0.058, 0.0] as [number, number, number], r: 0.035, h: 0.13, lip: [0.05, 0.026, 0.07] as [number, number, number] },
} as const;
/** The point of a hand prop that works (hand terms): the tines' tips, a bowl's / blade's middle, the pen's tip. */
export function utensilPoint(o: 'fork' | 'knife' | 'spoon' | 'ladle' | 'pen'): [number, number, number] {
  const U = TABLE_HAND[o];
  if (o === 'fork' || o === 'pen') return [...U.tip] as [number, number, number];
  const h = (TABLE_HAND[o] as { head: number }).head * (o === 'knife' ? 0.55 : 0.45);
  const d = [U.tip[0] - U.a[0], U.tip[1] - U.a[1], U.tip[2] - U.a[2]], L = Math.hypot(d[0], d[1], d[2]);
  return [U.tip[0] - (d[0] / L) * h, U.tip[1] - (d[1] / L) * h, U.tip[2] - (d[2] / L) * h];
}
const TABLE_SEATS = new Set(['computer', 'writing', 'dining', 'dining_soup']);
export const TABLE_HELD = new Set(['fork', 'knife', 'spoon', 'ladle', 'pen', 'cup', 'mug', 'glass']);
const tm = (color: string, rough = 0.6, metal = 0, emissive?: string) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...(emissive ? { emissive, emissiveIntensity: 0.45 } : {}) });

/** The desk / table in front of a seat and what is on it (seat frame). */
function tableTop(g: THREE.Group, kind: string): void {
  const T = TABLE_PROPS, dk = T.desk;
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o;
  };
  const cyl = (r0: number, r1: number, h: number, x: number, y: number, z: number, m: THREE.Material, seg = 28) => {
    const o = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, seg), m);
    o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o;
  };
  const top = dk.top, zc = dk.near + dk.depth / 2;
  const wood = tm(kind.startsWith('dining') ? '#8a6a4a' : DESK_COLOR, 0.6);
  box(dk.w, 0.035, dk.depth, 0, top - 0.0175, zc, wood);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.04, top - 0.035, 0.04, sx * (dk.w / 2 - 0.05), (top - 0.035) / 2, zc + sz * (dk.depth / 2 - 0.05), wood);
  const z = (dz: number) => dk.near + dz;
  if (kind === 'computer') {
    const K = T.keyboard, M = T.monitor, dark = tm('#2a2d31', 0.5), keys = tm('#4a4f56', 0.7);
    box(K.w, K.h * 0.6, K.d, 0, top + K.h * 0.3, z(K.z), dark);
    for (let r = 0; r < 4; r++) box(K.w - 0.03, K.h * 0.4, 0.022, 0, top + K.h * 0.6 + K.h * 0.2, z(K.z) - K.d / 2 + 0.025 + r * 0.03, keys);
    // the mouse on its pad
    box(0.22, 0.003, 0.18, T.mouse.x, top + 0.0015, z(T.mouse.z), tm('#3a3f47', 0.9));
    const ms = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 10), dark); ms.scale.set(0.75, 0.45, 1.15); ms.position.set(T.mouse.x, top + 0.014, z(T.mouse.z)); g.add(ms);
    // the monitor: a stand, the screen (lit, facing the sitter)
    box(0.22, 0.012, 0.16, 0, top + 0.006, z(M.z) + 0.04, dark);
    box(0.04, M.y - 0.02, 0.03, 0, top + (M.y - 0.02) / 2, z(M.z) + 0.04, dark);
    box(M.w, M.h, 0.025, 0, top + M.y, z(M.z), dark);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(M.w - 0.03, M.h - 0.03), tm('#9cc3e8', 0.3, 0, '#4a7fb0'));
    scr.position.set(0, top + M.y, z(M.z) - 0.0135); scr.rotation.y = Math.PI; g.add(scr);
  }
  if (kind === 'writing') {
    const Pp = T.paper;
    box(Pp.w, 0.002, Pp.d, Pp.x, top + 0.001, z(Pp.z), tm('#f4f1e8', 0.95));
    for (let i = 0; i < 6; i++) box(Pp.w - 0.05, 0.0005, 0.002, Pp.x, top + 0.0023, z(Pp.z) - Pp.d / 2 + 0.06 + i * 0.03, tm('#8aa0c0', 0.9));
  }
  if (kind === 'dining' || kind === 'dining_soup') {
    const Pl = T.plate, white = tm('#f2f0ea', 0.4);
    cyl(Pl.r, Pl.r * 0.8, Pl.h, 0, top + Pl.h / 2, z(Pl.z), white, 36);
    if (kind === 'dining') {
      // food on the plate: a few pieces
      const food = [tm('#c98a3d', 0.8), tm('#5f8f3a', 0.8), tm('#d9c27a', 0.8)];
      [[0.03, 0.02], [-0.04, 0.01], [0.0, -0.045], [-0.02, 0.05], [0.05, -0.03]].forEach(([x, dz], i) => {
        const b = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), food[i % 3]); b.scale.set(1, 0.55, 1); b.position.set(x, top + Pl.h + 0.008, z(Pl.z) + dz); g.add(b);
      });
    } else {
      const B = T.bowl;
      const bowl = new THREE.Mesh(new THREE.CylinderGeometry(B.r, B.r * 0.6, B.h, 32, 1, true), tm('#e9e4d8', 0.4)); bowl.position.set(0, top + Pl.h + B.h / 2, z(B.z)); g.add(bowl);
      const soup = new THREE.Mesh(new THREE.CircleGeometry(B.r * 0.92, 28), tm('#c7792e', 0.5)); soup.rotation.x = -Math.PI / 2; soup.position.set(0, top + Pl.h + B.h * 0.8, z(B.z)); g.add(soup);
    }
  }
}

/** A cooker at counter height with a pot on the front burner (the stove's origin under the cook). */
function stoveObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_stove';
  const S = TABLE_PROPS.stove, Pt = TABLE_PROPS.pot;
  const add = (o: THREE.Mesh, x: number, y: number, z: number) => { o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  const zc = S.near + S.depth / 2;
  add(new THREE.Mesh(new THREE.BoxGeometry(S.w, S.top - 0.03, S.depth), tm('#d8d6d0', 0.6)), 0, (S.top - 0.03) / 2, zc);
  add(new THREE.Mesh(new THREE.BoxGeometry(S.w + 0.02, 0.03, S.depth + 0.02), tm('#2b2c2e', 0.35, 0.2)), 0, S.top - 0.015, zc);
  // the oven door, the burners
  add(new THREE.Mesh(new THREE.BoxGeometry(S.w - 0.1, S.top * 0.45, 0.01), tm('#3a3c40', 0.3)), 0, S.top * 0.42, S.near - 0.004);
  for (const [x, dz] of [[Pt.x, Pt.z], [-0.2, Pt.z], [0.2, 0.42], [-0.2, 0.42]] as const) add(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.006, 24), tm('#151515', 0.5, 0.4)), x, S.top + 0.003, S.near + dz);
  // the pot: open walls, a bottom, the stew, the long handle out to the left
  const steel = tm('#a9afb6', 0.3, 0.8), px = Pt.x, pz = S.near + Pt.z, y0 = S.top + 0.006;
  add(new THREE.Mesh(new THREE.CylinderGeometry(Pt.r, Pt.r * 0.97, Pt.h, 32, 1, true), steel), px, y0 + Pt.h / 2, pz);
  steel.side = THREE.DoubleSide;
  add(new THREE.Mesh(new THREE.CylinderGeometry(Pt.r * 0.97, Pt.r * 0.97, 0.006, 32), steel), px, y0 + 0.003, pz);
  const stew = add(new THREE.Mesh(new THREE.CircleGeometry(Pt.r * 0.96, 30), tm('#9a5a2a', 0.6)), px, y0 + Pt.h * 0.6, pz); stew.rotation.x = -Math.PI / 2;
  const handle = add(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, Pt.handle - Pt.r, 10), tm('#222222', 0.5)), px + (Pt.r + Pt.handle) / 2, y0 + Pt.h - 0.015, pz);
  handle.rotation.z = Math.PI / 2;
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

/** The table tasks' hand props (hand terms: X = n, Y = f, Z = z on the left hand, -z on the right). */
function tableObject(h: HeldLike, g: THREE.Group, add: (geo: THREE.BufferGeometry, x: number, y: number, z: number, m?: THREE.Material) => THREE.Mesh): boolean {
  if (!TABLE_HELD.has(h.object)) return false;
  const k = h.side === 'l' ? 1 : -1;
  const alongZ = (o: THREE.Mesh) => { o.rotation.x = Math.PI / 2; return o; };
  const steel = tm('#c4c9cf', 0.25, 0.85);
  if (h.object === 'fork' || h.object === 'knife' || h.object === 'spoon' || h.object === 'ladle') {
    const U = TABLE_HAND[h.object as 'fork'];
    const wood = h.object === 'ladle';
    const hm = wood ? tm('#b0814f', 0.6) : steel;
    const a = new THREE.Vector3(U.a[0], U.a[1], k * U.a[2]), b = new THREE.Vector3(U.tip[0], U.tip[1], k * U.tip[2]);
    const u = b.clone().sub(a).normalize();
    const hs = b.clone().addScaledVector(u, -U.head);
    const handle = add(new THREE.CylinderGeometry(wood ? 0.009 : 0.005, wood ? 0.01 : 0.006, a.distanceTo(hs), 8), (a.x + hs.x) / 2, (a.y + hs.y) / 2, (a.z + hs.z) / 2, hm);
    handle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), u);
    // the head in its own frame (+Y along the prop, +X across it in the palm's plane)
    const head = new THREE.Group();
    head.position.copy(hs);
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), u);
    const hadd = (geo: THREE.BufferGeometry, x: number, y: number, z: number, m: THREE.Material) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; head.add(o); return o; };
    if (h.object === 'fork') {
      hadd(new THREE.BoxGeometry(0.022, U.head * 0.35, 0.003), 0, U.head * 0.17, 0, steel);
      for (const dx of [-0.0075, -0.0025, 0.0025, 0.0075]) hadd(new THREE.BoxGeometry(0.0024, U.head * 0.66, 0.0024), dx, U.head * 0.67, 0, steel);
    } else if (h.object === 'knife') {
      hadd(new THREE.BoxGeometry(0.018, U.head, 0.0025), 0.003, U.head / 2, 0, steel);
    } else {
      const bw = hadd(new THREE.SphereGeometry(wood ? 0.03 : 0.021, 12, 8), 0, U.head * 0.55, 0, hm);
      bw.scale.set(1, 1.35, 0.4);
    }
    g.add(head);
    return true;
  }
  if (h.object === 'pen') {
    const P = TABLE_HAND.pen;
    const a = new THREE.Vector3(P.a[0], P.a[1], k * P.a[2]), b = new THREE.Vector3(P.tip[0], P.tip[1], k * P.tip[2]);
    const d = b.clone().sub(a);
    const o = add(new THREE.CylinderGeometry(0.0045, 0.003, d.length() + 0.04, 8), (a.x + b.x) / 2 - d.x * 0.1, (a.y + b.y) / 2 - d.y * 0.1, (a.z + b.z) / 2 - d.z * 0.1, tm('#1f3f8a', 0.4));
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    return true;
  }
  const C = TABLE_HAND[h.object as 'cup'];
  const body = h.object === 'glass' ? new THREE.MeshStandardMaterial({ color: '#cfe6f2', roughness: 0.1, metalness: 0, transparent: true, opacity: 0.55 }) : h.object === 'mug' ? tm('#b5473a', 0.45) : tm('#3f7fb5', 0.4);
  const zb = C.c[2] - C.h / 2;
  const vessel = add(new THREE.CylinderGeometry(C.r, C.r * (h.object === 'glass' ? 0.85 : 0.9), C.h, 24, 1, h.object === 'glass'), C.c[0], C.c[1], k * C.c[2], body);
  vessel.rotation.x = (k * Math.PI) / 2;
  (vessel.material as THREE.Material).side = THREE.DoubleSide;
  // the drink inside (coffee / water), near the rim
  const drink = add(new THREE.CircleGeometry(C.r * 0.9, 20), C.c[0], C.c[1], k * (zb + C.h * 0.8), tm(h.object === 'glass' ? '#9fd0ea' : '#4a2c1a', 0.3));
  if (k < 0) drink.rotation.y = Math.PI;
  if (h.object === 'mug') {
    // the handle in the hand, between the palm and the mug
    const hd = add(new THREE.TorusGeometry(0.028, 0.007, 8, 16, Math.PI), (C.c[0] - C.r) - 0.002, C.c[1], k * C.c[2], body);
    hd.rotation.set(0, k > 0 ? Math.PI / 2 : -Math.PI / 2, Math.PI / 2);
  }
  return true;
}

// ---------- swung implements and a disc (swing.ts, docs/swing.md) ----------
export type SwingObject = 'bat' | 'club' | 'racket' | 'frisbee' | 'stick';
const SW_U_STICK: [number, number, number] = (() => { const v = [0, 1.1, 1]; const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l] as [number, number, number]; })();
const SW_U: [number, number, number] = (() => { const v = [0, 0.35, 1]; const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l] as [number, number, number]; })();
/**
 * The implements in the butt hand's terms (groom.ts handPoint: n out of the palm, f along the fingers, z along the
 * thumb side): the handle's axis passes through `grip` (2 cm out of the palm, at the fist's middle) along `u` (out of
 * the thumb side, tipped 20 deg toward the fingers: the handle lies across the fingers' roots, the knob under the heel
 * of the hand). Lengths along the axis from the grip (m): `knob` back to the butt, `head` to the far end (the bat's
 * tip, the club's sole, the racket's tip), `sweet` the sweet spot / the strings' centre, `gap` the other hand's grip
 * (toward the head), `throat` the racket's throat (the free hand holds it in the ready position). bat: a 33 in (0.84 m)
 * wooden bat, the barrel r 3.3 cm; club: a 7-iron (0.94 m), the head's face along the back of the butt hand; racket:
 * 0.685 m, a 0.33 x 0.25 m head, its face in the palm's plane (an eastern grip); frisbee: a 27 cm disc (175 g), its
 * normal along the thumb, its centre `c` out of the palm (the rim in the fingers, the thumb on top).
 */
export const SWING_HAND = {
  bat: { grip: [0.02, 0.065, 0] as [number, number, number], u: SW_U, knob: 0.045, head: 0.795, sweet: 0.64, gap: 0.095, r: 0.033 },
  club: { grip: [0.02, 0.065, 0] as [number, number, number], u: SW_U, knob: 0.035, head: 0.87, sweet: 0.87, gap: 0.085, r: 0.006 },
  racket: { grip: [0.02, 0.065, 0] as [number, number, number], u: SW_U, knob: 0.05, head: 0.635, sweet: 0.47, gap: 0.1, throat: 0.29, r: 0.014, a: 0.165, b: 0.125 },
  frisbee: { grip: [0, 0.06, 0.005] as [number, number, number], u: [0, 0, 1] as [number, number, number], knob: 0, head: 0, sweet: 0, gap: 0, c: [0.12, 0.07, -0.004] as [number, number, number], r: 0.135, h: 0.026 },
  /**
   * An ice hockey stick (sport.ts slapshot): the top hand's grip 4 cm under the butt end, the shaft 1.42 m from it to
   * the heel, the other hand `gap` down the shaft; the blade (0.3 x 0.075 m) leaves the heel at the lie (45 deg off the
   * shaft's line, so it lies flat on the ice with the shaft 45 deg up), in the shaft's plane square to the face.
   */
  // (a hockey stick: the shaft runs more steeply across the palm, from the knob toward the little finger's base)
  stick: { grip: [0.02, 0.065, 0] as [number, number, number], u: SW_U_STICK, knob: 0.04, head: 1.42, sweet: 1.42, gap: 0.34, r: 0.014, blade: { len: 0.3, h: 0.075, t: 0.012, lie: 36, mid: 0.15 } },
} as const;
const SWING_OBJECTS = new Set(['bat', 'club', 'racket', 'frisbee', 'stick']);
/** The stick blade's direction in the implement's frame (+Y the shaft toward the heel, x = y x z): toward the ice, away from the player (the top hand's side flips it). */
export function stickBladeLocal(top: 'l' | 'r'): [number, number, number] { const a = (SWING_HAND.stick.blade.lie * Math.PI) / 180; return [(top === 'l' ? -1 : 1) * Math.sin(a), Math.cos(a), 0]; }
/** An implement's mesh in its own frame (origin at the grip's axis point, +Y along the axis toward the head, +Z the face normal); the disc's frame: its centre, +Y its normal. */
function swingObject(object: string, g: THREE.Group, side: 'l' | 'r' = 'l'): boolean {
  if (!SWING_OBJECTS.has(object)) return false;
  const M = (color: string, rough = 0.6, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  const seg = (y0: number, y1: number, r0: number, r1: number, m: THREE.Material, n = 14) => add(new THREE.CylinderGeometry(r1, r0, y1 - y0, n), m, 0, (y0 + y1) / 2, 0);
  if (object === 'stick') {
    const S = SWING_HAND.stick, B = S.blade, shaft = M('#2b2d31', 0.5), tape = M('#f2f0ea', 0.85);
    // the shaft (a rounded rectangle, taped at the butt), the blade off the heel, taped
    const sh = add(new THREE.BoxGeometry(0.03, S.head + S.knob, 0.022), shaft, 0, (S.head - S.knob) / 2, 0);
    void sh;
    add(new THREE.BoxGeometry(0.033, 0.12, 0.025), tape, 0, -S.knob + 0.06, 0);
    const bd = new THREE.Vector3(...stickBladeLocal(side));
    const up = new THREE.Vector3(0, 0, 1).cross(bd).normalize();
    const blade = add(new THREE.BoxGeometry(B.len, B.h, B.t), tape, 0, 0, 0);
    blade.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(bd, up, new THREE.Vector3(0, 0, 1)));
    blade.position.set(0, S.head, 0).addScaledVector(bd, B.len / 2).addScaledVector(up, B.h / 2 - 0.01);
    return true;
  }
  if (object === 'bat') {
    const B = SWING_HAND.bat, wood = M('#c99b5e', 0.55);
    add(new THREE.CylinderGeometry(0.021, 0.021, 0.012, 16), M('#6e4a2a', 0.6), 0, -B.knob, 0);
    seg(-B.knob, 0.3, 0.012, 0.013, M('#3b3b3b', 0.8));
    seg(0.3, 0.52, 0.013, B.r, wood);
    seg(0.52, B.head - 0.02, B.r, B.r, wood, 18);
    const cap = add(new THREE.SphereGeometry(B.r, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), wood, 0, B.head - 0.02, 0);
    cap.scale.set(1, 0.6, 1);
    return true;
  }
  if (object === 'club') {
    const C = SWING_HAND.club;
    seg(-C.knob, 0.24, 0.0125, 0.01, M('#1f1f1f', 0.85));
    seg(0.24, C.head - 0.04, 0.0075, 0.0055, M('#c7ccd2', 0.25, 0.85));
    // an iron's head: the hosel, the blade toward the toe (+X), the face (+Z)
    const steel = M('#9aa2aa', 0.3, 0.8);
    seg(C.head - 0.075, C.head - 0.005, 0.009, 0.007, steel, 10);
    const blade = add(new THREE.BoxGeometry(0.078, 0.048, 0.016), steel, 0.04, C.head - 0.012, -0.002);
    blade.rotation.z = -0.12;
    return true;
  }
  if (object === 'racket') {
    const Rk = SWING_HAND.racket, frame = M('#2b3f8c', 0.4, 0.2);
    add(new THREE.CylinderGeometry(Rk.r, Rk.r, Rk.knob + 0.2, 8), M('#e9e4d6', 0.8), 0, (0.2 - Rk.knob) / 2, 0);
    // the throat (two arms to the head)
    const c = Rk.sweet;
    for (const sx of [-1, 1]) {
      const a = new THREE.Vector3(0, 0.2, 0), b = new THREE.Vector3(sx * Rk.b * 0.72, c - Rk.a * 0.7, 0);
      const o = add(new THREE.CylinderGeometry(0.008, 0.009, a.distanceTo(b), 8), frame, (a.x + b.x) / 2, (a.y + b.y) / 2, 0);
      o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    }
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 40; i++) { const a = (i / 40) * Math.PI * 2; pts.push(new THREE.Vector3(Math.sin(a) * Rk.b, c + Math.cos(a) * Rk.a, 0)); }
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), 60, 0.009, 8, true), frame);
    const strings = add(new THREE.CircleGeometry(1, 32), new THREE.MeshStandardMaterial({ color: '#f4f2e8', roughness: 0.9, transparent: true, opacity: 0.55, side: THREE.DoubleSide }), 0, c, 0);
    strings.scale.set(Rk.b * 0.97, Rk.a * 0.97, 1);
    return true;
  }
  // the disc: a shallow dome, a rim, a stripe across the top (shows the spin)
  const D = SWING_HAND.frisbee, plastic = M('#e8562a', 0.45);
  add(new THREE.CylinderGeometry(D.r * 0.93, D.r, D.h, 32, 1, true), plastic, 0, 0, 0);
  const top = add(new THREE.SphereGeometry(D.r * 2.2, 32, 8, 0, Math.PI * 2, 0, 0.36), plastic, 0, D.h / 2 - D.r * 2.2 * Math.cos(0.36), 0);
  void top;
  add(new THREE.BoxGeometry(D.r * 1.5, 0.003, 0.02), M('#f6f2e6', 0.5), 0, D.h / 2 + 0.006, 0);
  return true;
}
/** A hand's frame on a sampled pose (groom.ts handFrame, without the import). */
function handAxes(f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, s: 'l' | 'r') {
  const q = f.rot[`${s}_wrist`];
  return { o: f.pos[`${s}_wrist`].clone(), n: new THREE.Vector3(s === 'l' ? -1 : 1, 0, 0).applyQuaternion(q), f: new THREE.Vector3(0, -1, 0).applyQuaternion(q), z: new THREE.Vector3(0, 0, 1).applyQuaternion(q) };
}
const handPt = (A: ReturnType<typeof handAxes>, e: readonly number[]) => A.o.clone().addScaledVector(A.n, e[0]).addScaledVector(A.f, e[1]).addScaledVector(A.z, e[2]);
/** An implement's placement: in its butt hand (the grip point, the axis, the face along the palm); a released disc on its flight, flat and spinning. */
export function swingPlacement(h: HeldLike, tMs: number, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  const A = handAxes(f, h.side);
  if (h.object === 'frisbee') {
    const D = SWING_HAND.frisbee;
    if (h.ball && h.t1 >= 0 && tMs > h.t1) {
      const spin = ((tMs - h.t1) / 1000) * 2 * Math.PI * 7;
      return { pos: ballAt(h.ball, tMs), quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spin) };
    }
    const y = A.z.clone().normalize(), x = A.n.clone().addScaledVector(y, -A.n.dot(y)).normalize(), z = new THREE.Vector3().crossVectors(x, y);
    return { pos: handPt(A, D.c), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)) };
  }
  const H = SWING_HAND[h.object as 'bat'];
  const y = A.n.clone().multiplyScalar(H.u[0]).addScaledVector(A.f, H.u[1]).addScaledVector(A.z, H.u[2]).normalize();
  const z = A.n.clone().addScaledVector(y, -A.n.dot(y)).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  return { pos: handPt(A, H.grip), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)) };
}

/** A held prop of the clip (compile.ts clip.held, carry.ts ClipHeld). */
export interface HeldLike { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number; /** Taken from / put back on a rack (gym.ts back squat): only shown while held. */ racked?: boolean; /** A ball (ball.ts): its type, radius, its centre's path (world [tMs, x, y, z]). */ ball?: { type: string; r: number; path: readonly (readonly number[])[] }; /** The shirt (chores.ts fold): its fold state over time, its spots. */ cloth?: ClothLike; /** A watering can (chores.ts): its pours ([t0, t1]) and the soil's height the stream falls to. */ pour?: { on: readonly (readonly number[])[]; floor: number }; /** A rod / bow / arrow / quiver (fishbow.ts): the line, the bend, the crank, the draws, the flight. */ fb?: FishBowHeldLike; /** The jacket (jugyoga.ts): its cloth points per sample. */ jacket?: JacketLike; /** The laces / the binoculars (mlb.ts): their points per sample. */ mlb?: MlbPropLike; /** A shopping cart / a stroller / a dog on its leash (stroll.ts): its frame and state per sample, the scenery. */ stroll?: StrollPropLike }

// ---------- a ball (ball.ts, docs/ball.md) ----------
/** A ball's centre at tMs on its path (world; linear between the path's samples, held beyond its ends). */
export function ballAt(b: { path: readonly (readonly number[])[] }, tMs: number): THREE.Vector3 {
  const p = b.path;
  if (!p.length) return new THREE.Vector3();
  if (tMs <= p[0][0]) return new THREE.Vector3(p[0][1], p[0][2], p[0][3]);
  const n = p.length;
  if (tMs >= p[n - 1][0]) return new THREE.Vector3(p[n - 1][1], p[n - 1][2], p[n - 1][3]);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m][0] <= tMs) lo = m; else hi = m; }
  const a = p[lo], c = p[hi];
  const u = (tMs - a[0]) / Math.max(1e-6, c[0] - a[0]);
  return new THREE.Vector3(a[1] + (c[1] - a[1]) * u, a[2] + (c[2] - a[2]) * u, a[3] + (c[3] - a[3]) * u);
}
/** The ball's mesh (origin at its centre): a basketball's orange with black seams, a football's white with dark patches, a red play ball with a white band. */
function ballObject(h: HeldLike, g: THREE.Group): void {
  const r = h.ball?.r ?? 0.1, type = h.ball?.type ?? 'ball';
  const M = (color: string, rough = 0.6) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  const body = { bowling: '#27368a', basketball: '#d4652a', football: '#f4f4f2', ball: '#c9342e', small: '#f1efe6', baseball: '#f3f1ea', tennis: '#d6e23a', golf: '#fbfbf8', juggle_red: '#d1352b', juggle_yellow: '#e9be22', juggle_blue: '#2d6cc9', volleyball: '#f4f1e6', cricket: '#a8231d', puck: '#151517' }[type] ?? '#c9342e';
  // a hockey puck (sport.ts): a flat black disc, 7.6 cm across and 2.5 cm thick
  if (type === 'puck') { add(new THREE.CylinderGeometry(r, r, 0.025, 28), M(body, 0.5)); return; }
  add(new THREE.SphereGeometry(r, 28, 20), M(body, type === 'basketball' ? 0.75 : 0.45));
  // a volleyball's coloured panels; a cricket ball's raised seam (sport.ts)
  if (type === 'volleyball') {
    for (const [i, c] of (['#2f5fb3', '#e8c52a', '#2f5fb3'] as const).entries()) { const t = add(new THREE.TorusGeometry(r * 0.985, r * 0.2, 6, 36), M(c, 0.5)); t.rotation.set(Math.PI / 2, (i - 1) * 0.75, 0); t.scale.set(1, 1, 0.35); }
    return;
  }
  if (type === 'cricket') { const t = add(new THREE.TorusGeometry(r * 1.004, r * 0.06, 6, 40), M('#efe7d6', 0.6)); t.rotation.set(0, Math.PI / 2, 0); return; }
  if (type === 'golf') return;
  if (type === 'bowling') { bowlingHoles(g, r); return; }
  // a juggling ball (jugyoga.ts): a beanbag's two seams
  if (type.startsWith('juggle_')) {
    const seam = M('#f2efe6', 0.6);
    for (const [rx, ry] of [[Math.PI / 2, 0], [0, Math.PI / 2]] as const) { const t = add(new THREE.TorusGeometry(r * 1.004, r * 0.05, 6, 32), seam); t.rotation.set(rx, ry, 0); }
    return;
  }
  if (type === 'basketball' || type === 'small' || type === 'baseball') {
    const seam = M(type === 'basketball' ? '#1b1b1b' : '#c23b33', 0.6);
    for (const [rx, ry] of [[Math.PI / 2, 0], [0, 0], [0, Math.PI / 2]] as const) { const t = add(new THREE.TorusGeometry(r * 1.003, r * 0.035, 6, 40), seam); t.rotation.set(rx, ry, 0); }
  } else if (type === 'football') {
    const patch = M('#1d1d1f', 0.5);
    const phi = (1 + Math.sqrt(5)) / 2;
    const dirs = [[0, 1, phi], [0, -1, phi], [0, 1, -phi], [0, -1, -phi], [1, phi, 0], [-1, phi, 0], [1, -phi, 0], [-1, -phi, 0], [phi, 0, 1], [-phi, 0, 1], [phi, 0, -1], [-phi, 0, -1]];
    for (const d of dirs) {
      const v = new THREE.Vector3(...(d as [number, number, number])).normalize();
      const o = add(new THREE.CylinderGeometry(r * 0.36, r * 0.36, r * 0.06, 5), patch);
      o.position.copy(v.clone().multiplyScalar(r * 0.985));
      o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v);
    }
  } else {
    const t = add(new THREE.TorusGeometry(r * 1.003, r * 0.09, 6, 40), M('#f4f1ea', 0.5));
    t.rotation.x = Math.PI / 2;
  }
}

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
  if (h.object === 'ball') { ballObject(h, g); return g; }
  if (h.object === 'key') { keyObject(g); return g; }
  if (h.object === 'peace') { peaceObject(g); return g; }
  if (h.object === 'point') { pointObject(g); return g; }
  if (h.object === 'jacket') { jacketObject(g); return g; }
  if (h.kind === 'mlb') { mlbObject(h, g); return g; }
  if (h.kind === 'stroll' && h.stroll) { strollObject(h, g); return g; }
  if (FOIL_OBJECTS.has(h.object)) { foilObject(g); return g; }
  if (h.object === 'phone' && (h.kind === 'call' || h.kind === 'selfie')) {
    // the call / selfie phone (phone.ts): the body, the lit screen (+Z), a camera on the back
    add(new THREE.BoxGeometry(0.072, 0.15, 0.009), 0, 0, 0);
    add(new THREE.PlaneGeometry(0.064, 0.136), 0, 0, 0.0047, new THREE.MeshStandardMaterial({ color: '#8fb8e0', emissive: '#3d6d99', emissiveIntensity: 0.5, roughness: 0.3 }));
    add(new THREE.CylinderGeometry(0.007, 0.007, 0.003, 14), -0.02, 0.055, -0.0055, new THREE.MeshStandardMaterial({ color: '#0d0f12', roughness: 0.2, metalness: 0.4 })).rotation.x = Math.PI / 2;
    return g;
  }
  if (swingObject(h.object, g, h.side)) return g;
  if (choreObject(h, g)) return g;
  if (handToolObject(h, g)) return g;
  if (fishBowObject(h, g)) return g;
  if (gymObject(h.object, add)) return g;
  if (groomObject(h, add)) return g;
  if (tableObject(h, g, add)) return g;
  if (instrumentObject(h.object, g, add, dark)) return g;
  if (toolObject(h.object, g, add)) return g;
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

// ---------- gym props (gym.ts, docs/gym.md) ----------
/** A dumbbell (its handle along local Z, the origin at the grip) and a barbell (the bar along local Z through both grips, the origin midway): plates and collars. */
export const GYM_PROPS = { db: { handle: 0.13, r: 0.016, head: 0.055, headW: 0.065 }, bar: { len: 2.0, r: 0.014, plate: 0.225, plateW: 0.05, sleeve: 0.62 } } as const;
function gymObject(object: string, add: (geo: THREE.BufferGeometry, x: number, y: number, z: number, m?: THREE.Material) => THREE.Mesh): boolean {
  const M = (color: string, rough = 0.5, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  const alongZ = (o: THREE.Mesh) => { o.rotation.x = Math.PI / 2; return o; };
  if (object === 'dumbbell') {
    const D = GYM_PROPS.db, steel = M('#9aa1a8', 0.35, 0.7), iron = M('#2c2f33', 0.55, 0.3);
    alongZ(add(new THREE.CylinderGeometry(D.r, D.r, D.handle + 2 * D.headW, 12), 0, 0, 0, steel));
    for (const sz of [-1, 1]) alongZ(add(new THREE.CylinderGeometry(D.head, D.head, D.headW, 6), 0, 0, sz * (D.handle / 2 + D.headW / 2), iron));
    return true;
  }
  if (object === 'barbell') {
    const B = GYM_PROPS.bar, steel = M('#b4b9bf', 0.3, 0.8), plate = M('#1f2226', 0.6, 0.2), rim = M('#3a3f45', 0.5, 0.3);
    alongZ(add(new THREE.CylinderGeometry(B.r, B.r, B.len, 12), 0, 0, 0, steel));
    for (const sz of [-1, 1]) {
      alongZ(add(new THREE.CylinderGeometry(B.plate, B.plate, B.plateW, 32), 0, 0, sz * (B.sleeve + B.plateW / 2), plate));
      alongZ(add(new THREE.CylinderGeometry(B.plate * 0.55, B.plate * 0.55, B.plateW + 0.004, 24), 0, 0, sz * (B.sleeve + B.plateW / 2), rim));
      alongZ(add(new THREE.CylinderGeometry(0.03, 0.03, 0.04, 12), 0, 0, sz * (B.sleeve + B.plateW + 0.02), steel));
    }
    return true;
  }
  return false;
}
/** A gym prop's grip centre in a hand (gym.ts GRIP): off the palm along its normal, a little toward the fingers. */
export function gymGrip(f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, s: 'l' | 'r'): THREE.Vector3 {
  const n = new THREE.Vector3(s === 'l' ? -1 : 1, 0, 0).applyQuaternion(f.rot[`${s}_wrist`]);
  return new THREE.Vector3(0, -0.075, 0.005).applyQuaternion(f.rot[`${s}_wrist`]).add(f.pos[`${s}_wrist`]).addScaledVector(n, 0.025);
}

/** The held instruments' meshes (local: +Z along the instrument, +Y its top's normal, +X = Y x Z); false = not one. */
function instrumentObject(object: string, g: THREE.Group, add: (geo: THREE.BufferGeometry, x: number, y: number, z: number, m?: THREE.Material) => THREE.Mesh, dark: THREE.Material): boolean {
  const M = (color: string, rough = 0.5, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  const alongZ = (o: THREE.Mesh) => { o.rotation.x = Math.PI / 2; return o; };
  if (object === 'guitar') {
    // origin at the body's centre: two bouts, a waist, the sound hole, the neck and the headstock
    const wood = M('#b5652b', 0.45), top = M('#d9a066', 0.5), neck = M('#5a3a22', 0.6);
    const lower = add(new THREE.CylinderGeometry(0.19, 0.19, 0.095, 32), 0, 0, -0.075, wood); lower.scale.set(1, 1, 1.05);
    add(new THREE.CylinderGeometry(0.148, 0.148, 0.095, 32), 0, 0, 0.13, wood);
    add(new THREE.CylinderGeometry(0.183, 0.183, 0.004, 32), 0, 0.048, -0.075, top);
    add(new THREE.CylinderGeometry(0.141, 0.141, 0.004, 32), 0, 0.048, 0.13, top);
    add(new THREE.CylinderGeometry(0.045, 0.045, 0.006, 24), 0, 0.05, GUITAR.hole, dark);
    add(new THREE.BoxGeometry(0.12, 0.012, 0.025), 0, 0.054, -0.13, neck);
    add(new THREE.BoxGeometry(0.052, 0.028, GUITAR.neck), 0, 0.02, GUITAR.half + GUITAR.neck / 2 - 0.02, neck);
    add(new THREE.BoxGeometry(0.075, 0.018, 0.17), 0, 0.012, GUITAR.half + GUITAR.neck + 0.07, neck).rotation.x = 0.22;
    for (const x of [-0.012, 0, 0.012]) add(new THREE.BoxGeometry(0.0015, 0.0015, GUITAR.neck + 0.38), x, 0.056, 0.13, M('#dddddd', 0.3, 0.8));
    return true;
  }
  if (object === 'violin') {
    // origin at the chinrest end: the body along +Z (0..0.36), the neck and the scroll, strings over the bridge
    const wood = M('#8a3d16', 0.35), dk = M('#1e1410', 0.5);
    for (const [z, r] of [[0.08, 0.1], [0.27, 0.085]] as const) { const o = add(new THREE.CylinderGeometry(r, r, 0.045, 28), 0, 0, z, wood); o.scale.set(1, 1, 1.15); }
    add(new THREE.BoxGeometry(0.1, 0.045, 0.1), 0, 0, 0.175, wood);
    add(new THREE.BoxGeometry(0.03, 0.02, 0.27), 0, 0.03, 0.42, dk);
    add(new THREE.SphereGeometry(0.022, 12, 8), 0, 0.025, 0.575, wood);
    add(new THREE.BoxGeometry(0.06, 0.03, 0.006), 0, 0.035, VIOLIN.bridge, M('#d8c49a'));
    add(new THREE.BoxGeometry(0.07, 0.012, 0.07), 0.02, 0.028, 0.04, dk);
    return true;
  }
  if (object === 'trumpet') {
    // origin at the mouthpiece: the lead pipe along +Z, three valves, the tuning loop below, the bell
    const brass = M('#d4a94a', 0.28, 0.85);
    alongZ(add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.33, 10), 0, 0, 0.165, brass));
    alongZ(add(new THREE.CylinderGeometry(0.012, 0.004, 0.03, 10), 0, 0, 0.012, brass));
    alongZ(add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.25, 10), 0, -0.06, 0.2, brass));
    for (const dz of [-0.022, 0, 0.022]) {
      add(new THREE.CylinderGeometry(0.0085, 0.0085, 0.085, 12), 0, -0.03, TRUMPET.valves + dz, brass);
      add(new THREE.CylinderGeometry(0.008, 0.008, 0.012, 12), 0, 0.022, TRUMPET.valves + dz, M('#efe6d0', 0.4));
    }
    alongZ(add(new THREE.CylinderGeometry(0.062, 0.008, 0.16, 24, 1, true), 0, 0, TRUMPET.len - 0.08, brass));
    return true;
  }
  if (object === 'bow') {
    // origin at the frog (in the hand), the stick along +Z
    alongZ(add(new THREE.CylinderGeometry(0.004, 0.0035, 0.74, 8), 0, 0.012, 0.34, M('#3b2416', 0.5)));
    alongZ(add(new THREE.CylinderGeometry(0.002, 0.002, 0.68, 6), 0, -0.004, 0.35, M('#ece4d2', 0.8)));
    add(new THREE.BoxGeometry(0.012, 0.025, 0.04), 0, 0, 0, M('#1e1410', 0.5));
    return true;
  }
  if (object === 'stick') {
    // a drumstick from the palm along +Z (the butt 9 cm behind the grip)
    alongZ(add(new THREE.CylinderGeometry(0.0055, 0.0075, 0.41, 8), 0, 0, 0.115, M('#e3c48f', 0.6)));
    add(new THREE.SphereGeometry(0.008, 8, 6), 0, 0, 0.32, M('#e3c48f', 0.6));
    return true;
  }
  return false;
}
const INSTRUMENT_KINDS = new Set(['guitar', 'violin', 'trumpet', 'bow', 'stick', 'shaft', 'oar', 'dirt']);

/** The rotation taking an instrument's local axes (X = u, Y = t, Z = n) to its frame. */
export function frameQuat(F: InstFrame): THREE.Quaternion {
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(F.u, F.t, F.n));
}

/** World placement of a held prop on a sampled pose (fkFull output): position of its origin and its yaw (rad). */
export function heldPlacement(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, tMs = 0): { pos: THREE.Vector3; yaw: number; pitch: number; quat?: THREE.Quaternion } {
  if (h.object === 'ball' && h.ball) {
    // (a slow roll about the way it travels, so the seams show the spin)
    const p = ballAt(h.ball, tMs), q = ballAt(h.ball, tMs - 33);
    const d = p.clone().sub(q);
    const axis = new THREE.Vector3(d.z, 0, -d.x);
    if (h.ball.type === 'bowling') return { pos: p, yaw: 0, pitch: 0, quat: bowlingQuat(h, f, tMs) };
    const quat = axis.lengthSq() > 1e-8 ? new THREE.Quaternion().setFromAxisAngle(axis.normalize(), (tMs / 1000) * 6) : new THREE.Quaternion();
    return { pos: p, yaw: 0, pitch: 0, quat };
  }
  if (GROOM_OBJECTS.has(h.object) || TABLE_HELD.has(h.object)) { const p = groomPlacement(h, tMs, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (SWING_OBJECTS.has(h.object)) { const p = swingPlacement(h, tMs, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (FOIL_OBJECTS.has(h.object)) { const p = foilPlacement(h, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (CHORE_HELD.has(h.object)) { const p = chorePlacement(h, tMs, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (h.kind === 'fishbow') { const p = fishBowPlacement(h, tMs, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (HANDTOOL_HELD.has(h.object) && h.kind === 'handtool') { const p = handToolPlacement(h, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (h.object === 'key') { const p = keyPlacement(h, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (PHONE_KINDS.has(h.kind)) { const p = h.kind === 'peace' || h.kind === 'point' ? peacePlacement(h, f) : phonePlacement(h, f); return { pos: p.pos, yaw: 0, pitch: 0, quat: p.quat }; }
  if (h.kind === 'dumbbell' || h.kind === 'barbell') {
    // a dumbbell: its handle across the palm (the wrist's Z); a barbell: through both grips, level-ish as the hands hold it
    const at = gymGrip(f, h.side);
    const z = h.kind === 'dumbbell' ? new THREE.Vector3(0, 0, 1).applyQuaternion(f.rot[`${h.side}_wrist`]).normalize() : gymGrip(f, 'l').sub(gymGrip(f, 'r')).normalize();
    const pos = h.kind === 'dumbbell' ? at : gymGrip(f, 'l').add(gymGrip(f, 'r')).multiplyScalar(0.5);
    const up = Math.abs(z.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const x = new THREE.Vector3().crossVectors(up, z).normalize(), y = new THREE.Vector3().crossVectors(z, x);
    return { pos, yaw: 0, pitch: 0, quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)) };
  }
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
  if (h.kind === 'guitar' || h.kind === 'violin' || h.kind === 'trumpet') {
    const F = h.kind === 'guitar' ? guitarFrame(f) : h.kind === 'violin' ? violinFrame(f) : trumpetFrame(f);
    const pos = F.o.clone();
    // a violin / trumpet on its way up or down travels with the left hand (the guitar hangs on its strap)
    if (h.kind !== 'guitar') {
      const d = palm('l').sub(leftGripOf(h.kind, F));
      if (d.length() > 0.05) pos.add(d.multiplyScalar(Math.min(1, (d.length() - 0.05) / 0.06)));
    }
    return { pos, yaw, pitch: 0, quat: frameQuat(F) };
  }
  if (h.kind === 'shaft' || h.kind === 'dirt') {
    // a long-handled tool in both hands (tool.ts): the shaft through both grips, the head below the top hand's grip
    const p = shaftPlacement(h.kind === 'dirt' ? 'shovel' : h.object, h.side, f);
    return { pos: p.head, yaw, pitch: 0, quat: p.quat };
  }
  if (h.kind === 'oar') {
    // from the handle in the palm through its oarlock
    const a = gripAxisOf(f, h.side);
    const z = oarlockOf(f, h.side).sub(a).normalize();
    const B = toolBasis(z, new THREE.Vector3(0, 1, 0).cross(z));
    return { pos: a, yaw, pitch: 0, quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(B.x, B.y, B.z)) };
  }
  if (h.kind === 'bow') {
    // from the frog in the right hand through the strings over the bridge
    const p = palm('r');
    const c = bowContact(violinFrame(f));
    const z = c.clone().sub(p).normalize();
    const up = violinFrame(f).t;
    return { pos: p.clone().addScaledVector(z, -0.06), yaw, pitch: 0, quat: frameQuat({ o: p, n: z, t: up.clone().addScaledVector(z, -up.dot(z)).normalize(), u: new THREE.Vector3().crossVectors(up, z).normalize() }) };
  }
  if (h.kind === 'stick') {
    // along the hand's fingers axis (the wrist's -Y) from the palm
    const z = new THREE.Vector3(0, -1, 0).applyQuaternion(f.rot[`${h.side}_wrist`]).normalize();
    const n = palmN(h.side);
    const t = n.clone().addScaledVector(z, -n.dot(z)).normalize();
    return { pos: palm(h.side), yaw, pitch: 0, quat: frameQuat({ o: palm(h.side), n: z, t, u: new THREE.Vector3().crossVectors(t, z) }) };
  }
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
  if (h.object === 'ball') return -10;
  if (h.kind === 'barbell') return GYM_PROPS.bar.plate;
  if (h.kind === 'dumbbell') return GYM_PROPS.db.head;
  if (h.kind === 'palm' || h.kind === 'open' || INSTRUMENT_KINDS.has(h.kind) || GROOM_OBJECTS.has(h.object) || TABLE_HELD.has(h.object) || SWING_OBJECTS.has(h.object) || CHORE_HELD.has(h.object) || h.object === 'key' || PHONE_KINDS.has(h.kind) || h.kind === 'handtool' || h.kind === 'fishbow' || h.kind === 'fence') return -10;
  return h.kind === 'side' || h.kind === 'both' ? HANG_DROP : h.object === 'sack' ? 0.16 : 0.14;
}

/** The time (ms) a held prop is placed at: the grasp before it, the release after it. */
export function heldTime(h: HeldLike, tMs: number): number {
  if (h.object === 'ball') return tMs;
  // a dumbbell / a barbell held from the start (t0 0, no release) is in the hands throughout; a deadlift's bar lies on the floor until the grip
  if ((h.kind === 'dumbbell' || h.kind === 'barbell') && h.t0 <= 0 && h.t1 < 0) return tMs;
  // a phone / book is in the hand(s) the whole clip
  if (h.kind === 'palm' || h.kind === 'open' || INSTRUMENT_KINDS.has(h.kind) || GROOM_OBJECTS.has(h.object) || TABLE_HELD.has(h.object) || SWING_OBJECTS.has(h.object) || CHORE_HELD.has(h.object) || h.object === 'key' || PHONE_KINDS.has(h.kind) || h.kind === 'fishbow' || h.kind === 'fence') return tMs;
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
          if (it.h.object === 'jacket' && it.h.jacket) { jacketPose(it.objs[i], it.h.jacket, tMs, dx, dz); return; }
          if (it.h.kind === 'mlb' && it.h.mlb) { mlbPose(it.objs[i], it.h, it.h.mlb, tMs, dx, dz); return; }
          if (it.h.kind === 'stroll' && it.h.stroll) { strollPose(it.objs[i], it.h, tMs, dx, dz); return; }
          const p = heldPlacement({ ...it.h, side: s }, f, tMs);
          const o = it.objs[i];
          // never under the floor (it stands on it before the grasp and after the release)
          o.position.set(p.pos.x + dx, Math.max(p.pos.y, heldBottom(it.h)), p.pos.z + dz);
          o.rotation.set(0, 0, 0);
          // (a book / an instrument is only shown while it is up)
          o.visible = it.h.racked ? tMs >= it.h.t0 && (it.h.t1 < 0 || tMs <= it.h.t1) : it.h.object === 'ball' || it.h.object === 'shirt' ? tMs >= it.h.t0 : it.h.kind === 'hat_on' ? tMs >= it.h.t0 : it.h.kind === 'hat_off' ? true : (it.h.kind !== 'open' && !INSTRUMENT_KINDS.has(it.h.kind) && !PHONE_KINDS.has(it.h.kind)) || (tMs >= it.h.t0 && (it.h.t1 < 0 || tMs <= it.h.t1));
          if (p.quat) { o.quaternion.copy(p.quat); if (CHORE_HELD.has(it.h.object)) chorePropPose(o, it.h, tMs); if (it.h.kind === 'handtool') handToolPropPose(o); if (it.h.kind === 'fishbow') fishBowPropPose(o, it.h, tMs, f, dx, dz); return; }
          o.rotation.y = p.yaw;
          o.rotateX(-p.pitch);
        });
      }
    },
  };
}

// ---------- household chores (chores.ts, docs/chores.md) ----------
/**
 * The chores' furniture (seat frame: origin on the floor under the standing worker's pelvis, +X = their left, +Z = the
 * way they face; every x is mirrored by the seat's `chore.m`, +1 = the free (non-working) hand's side on +X), shared by
 * the solve (chores.ts puts the hands on it) and the renderer. sink: a counter with a basin (its centre's x, z from the
 * counter's near edge, size, depth, the water under the top), a tap at the basin's back (its base's z from the near
 * edge, the spout's height and reach), a dish rack on the free side (its centre, size, the slot pitch along x) and the
 * dirty plates' stack; board: an ironing board (its top, centre z, width, length, centre x: the narrow tip on the free
 * side); shirtOnBoard: the shirt lying on it; laundry: a folding counter with a basket of clean laundry on the free
 * side and a stack of folded shirts on the working side, the shirt's spot (its shoulder line's centre); plants: two
 * potted plants on low stands, `gap` apart toward the working side.
 */
export const CHORE_PROPS = {
  sink: { near: 0.24, top: 0.9, depth: 0.6, w: 1.6, basin: { x: -0.06, z: 0.25, w: 0.46, d: 0.34, deep: 0.17, water: 0.1 }, tap: { z: 0.45, h: 0.28, reach: 0.2 }, rack: { x: 0.43, z: 0.3, w: 0.26, d: 0.18, gap: 0.042 }, stack: { x: 0.31, z: 0.1 } },
  plate: { r: 0.11, t: 0.012 },
  board: { top: 0.86, z: 0.4, w: 0.36, len: 1.24, x: 0.06 },
  shirtOnBoard: { x: 0.04, w: 0.72, d: 0.42 },
  laundry: { near: 0.2, top: 0.92, depth: 0.62, w: 1.5, basket: { x: 0.55, z: 0.36, w: 0.32, d: 0.26, h: 0.15 }, stack: { x: -0.42, z: 0.42, n0: 2, h: 0.024 }, spot: { x: 0.02, z: 0.22 } },
  shirt: { W: 0.4, L: 0.44, sw: 0.105, sleeve: 0.1, sleeveL: 0.12, t: 0.005, grip: 0.17 },
  plants: { gap: 0.9, x: 0.22, z: 0.56, stand: 0.28, standR: 0.15, pot: { h: 0.22, r0: 0.115, r1: 0.085 }, soil: 0.03 },
} as const;
/**
 * The chores' hand props in hand terms [n, f, z] from the wrist (groom.ts handPoint). plate: its centre (the rim in
 * the hand between the thumb and the fingers, its normal along the thumb side z); sponge: its centre in the palm, its
 * size (n, f, z) and the face that scrubs (out of the palm); iron: the handle in the fist along the thumb side, the
 * soleplate's centre (its up = -n, the tip toward +z), length, width, height; can: a watering can by its top handle
 * in the fist as a suitcase is carried (it hangs along the fingers: its up = -f, the spout ahead along +z), the body's centre, radius, height, the spout from its base to the rose;
 * pinch: the cloth between the thumb and the fingers.
 */
export const CHORE_HAND = {
  plate: { c: [0.085, 0.075, -0.008] as [number, number, number] },
  sponge: { c: [0.032, 0.068, 0.0] as [number, number, number], n: 0.035, f: 0.095, z: 0.065, face: [0.0495, 0.068, 0.0] as [number, number, number] },
  iron: { grip: [0.028, 0.068, 0.0] as [number, number, number], sole: [0.14, 0.068, -0.02] as [number, number, number], len: 0.25, w: 0.115, h: 0.1 },
  can: { grip: [0.03, 0.075, 0.0] as [number, number, number], body: [0.03, 0.285, 0.0] as [number, number, number], r: 0.085, h: 0.22, spout: { a: [0.03, 0.345, 0.07] as [number, number, number], tip: [0.03, 0.21, 0.36] as [number, number, number] } },
  pinch: [0.012, 0.1, 0.02] as [number, number, number],
} as const;
/** A chore seat's animation (clip.seats chore): the free side's sign, the plates' pick / rack times, the tap's runs, the shirt's slide on the board ([tMs, dx]), the pots. */
export interface ChoreSeatLike { m: 1 | -1; plates?: readonly (readonly number[])[]; pre?: number; tap?: readonly (readonly number[])[]; shift?: readonly (readonly number[])[]; pots?: readonly (readonly number[])[] }
const CHORE_SEATS = new Set(['sink', 'ironing', 'laundry', 'plants']);
export const CHORE_HELD = new Set(['plate', 'sponge', 'iron', 'can', 'shirt']);
const cm = (color: string, rough = 0.6, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const inWindows = (w: readonly (readonly number[])[] | undefined, t: number) => !!w?.some((x) => t >= x[0] && t <= x[1]);

/** A plate's mesh (origin at its centre, its normal along +Y): a white disc with a rim, a dirty one with a smear of food. */
function plateMesh(dirty: boolean): THREE.Group {
  const g = new THREE.Group();
  const P = CHORE_PROPS.plate;
  const white = cm('#f3f1ec', 0.35);
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(P.r, P.r * 0.72, P.t, 32), white);
  disc.castShadow = true; disc.receiveShadow = true; g.add(disc);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(P.r * 0.97, 0.005, 6, 32), white);
  rim.rotation.x = Math.PI / 2; rim.position.y = P.t / 2; g.add(rim);
  const smear = new THREE.Mesh(new THREE.CircleGeometry(P.r * 0.45, 18), cm('#9a6a35', 0.8));
  smear.name = 'plate_smear';
  smear.rotation.x = -Math.PI / 2; smear.position.set(0.015, P.t / 2 + 0.001, -0.01); smear.scale.set(1, 0.7, 1);
  smear.visible = dirty; g.add(smear);
  return g;
}

/** The chores' furniture (seat frame), with named parts the per-frame pose animates. */
function choreSeatObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const m = seat.chore?.m ?? 1;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, parent: THREE.Object3D = g) => add(new THREE.BoxGeometry(w, h, d), mat, x, y, z, parent);
  if (seat.kind === 'sink') {
    const S = CHORE_PROPS.sink, B = S.basin, T = S.tap, R = S.rack;
    const cab = cm('#e4e0d8', 0.6), stone = cm('#6f7378', 0.45), steel = cm('#b9c0c7', 0.25, 0.85);
    steel.side = THREE.DoubleSide;
    const zc = S.near + S.depth / 2, bx = m * B.x, bz = S.near + B.z;
    box(S.w, S.top - 0.04, S.depth, 0, (S.top - 0.04) / 2, zc, cab);
    // the worktop round the basin's hole
    const x0 = -S.w / 2, x1 = S.w / 2, bl = bx - B.w / 2, br = bx + B.w / 2, bn = bz - B.d / 2, bf = bz + B.d / 2;
    box(bl - x0, 0.04, S.depth, (x0 + bl) / 2, S.top - 0.02, zc, stone);
    box(x1 - br, 0.04, S.depth, (br + x1) / 2, S.top - 0.02, zc, stone);
    box(B.w, 0.04, bn - S.near, bx, S.top - 0.02, (S.near + bn) / 2, stone);
    box(B.w, 0.04, S.near + S.depth - bf, bx, S.top - 0.02, (bf + S.near + S.depth) / 2, stone);
    // the basin: a steel tub, the water in it
    box(B.w, 0.006, B.d, bx, S.top - B.deep, bz, steel);
    for (const sx of [-1, 1]) box(0.006, B.deep, B.d, bx + (sx * B.w) / 2, S.top - B.deep / 2, bz, steel);
    for (const sz of [-1, 1]) box(B.w, B.deep, 0.006, bx, S.top - B.deep / 2, bz + (sz * B.d) / 2, steel);
    const water = add(new THREE.PlaneGeometry(B.w - 0.01, B.d - 0.01), cm('#8fc3dd', 0.1, 0, { transparent: true, opacity: 0.55 }), bx, S.top - B.water, bz);
    water.rotation.x = -Math.PI / 2;
    // foam on the water
    for (let i = 0; i < 9; i++) { const f = add(new THREE.SphereGeometry(0.022 + 0.008 * (i % 3), 10, 6), cm('#fbfbfb', 0.9), bx + 0.16 * Math.cos(i * 2.3), S.top - B.water + 0.005, bz + 0.1 * Math.sin(i * 1.7)); f.scale.y = 0.35; }
    // the tap: a post at the basin's back, a gooseneck reaching over it
    const tz = S.near + T.z;
    add(new THREE.CylinderGeometry(0.018, 0.022, T.h, 14), steel, bx, S.top + T.h / 2, tz);
    const arm = add(new THREE.CylinderGeometry(0.014, 0.014, T.reach, 12), steel, bx, S.top + T.h, tz - T.reach / 2);
    arm.rotation.x = Math.PI / 2;
    add(new THREE.CylinderGeometry(0.016, 0.012, 0.05, 12), steel, bx, S.top + T.h - 0.025, tz - T.reach);
    add(new THREE.BoxGeometry(0.012, 0.012, 0.06), steel, bx + 0.035, S.top + T.h - 0.05, tz + 0.02);
    // the tap's stream (shown while it runs)
    const streamL = T.h - 0.05 + B.deep - B.water;
    const stream = add(new THREE.CylinderGeometry(0.007, 0.009, streamL, 10), cm('#bfe3f5', 0.05, 0, { transparent: true, opacity: 0.7 }), bx, S.top + T.h - 0.05 - streamL / 2, tz - T.reach);
    stream.name = 'tap_stream'; stream.visible = false;
    // the dish rack: a wire tray, the slots' pins
    const wire = cm('#d8dde2', 0.3, 0.6), rx = m * R.x, rz = S.near + R.z;
    box(R.w, 0.01, R.d, rx, S.top + 0.005, rz, wire);
    for (let i = 0; i <= 6; i++) for (const sz of [-1, 1]) box(0.004, 0.09, 0.004, rx - R.w / 2 + 0.02 + i * R.gap, S.top + 0.05, rz + sz * (R.d / 2 - 0.015), wire);
    for (const sz of [-1, 1]) box(R.w, 0.004, 0.004, rx, S.top + 0.095, rz + sz * (R.d / 2 - 0.015), wire);
    // the plates: the clean one already in the rack, the dirty ones stacked by the basin (named for the pose)
    const n = seat.chore?.plates?.length ?? 0, pre = seat.chore?.pre ?? 0;
    for (let i = 0; i < pre + n; i++) {
      const p = plateMesh(false);
      p.name = `rack_plate_${i}`;
      p.position.copy(rackPlate(m, i)); p.rotation.z = Math.PI / 2; p.visible = i < pre;
      g.add(p);
    }
    for (let i = 0; i < n; i++) {
      const p = plateMesh(true);
      p.name = `stack_plate_${i}`;
      p.position.copy(stackPlate(m, i, n));
      g.add(p);
    }
  } else if (seat.kind === 'ironing') {
    const Bd = CHORE_PROPS.board, Sh = CHORE_PROPS.shirtOnBoard;
    const cover = cm('#d9d3c4', 0.85), metal = cm('#9aa1a8', 0.4, 0.6);
    // the board: a rounded-off rectangle narrowing to a tip on the free side
    const shape = new THREE.Shape();
    const L = Bd.len, W = Bd.w;
    shape.moveTo(-L / 2, -W / 2); shape.lineTo(L / 2 - 0.3, -W / 2);
    shape.quadraticCurveTo(L / 2, -W * 0.22, L / 2, 0); shape.quadraticCurveTo(L / 2, W * 0.22, L / 2 - 0.3, W / 2);
    shape.lineTo(-L / 2, W / 2); shape.lineTo(-L / 2, -W / 2);
    const top = add(new THREE.ExtrudeGeometry(shape, { depth: 0.025, bevelEnabled: false }), cover, m * Bd.x, Bd.top, Bd.z);
    top.rotation.x = Math.PI / 2;
    if (m < 0) top.scale.x = -1;
    // the X legs, the iron rest at the wide end
    for (const sx of [-1, 1]) {
      const leg = box(0.025, Bd.top * 1.06, 0.025, m * Bd.x + sx * 0.0, Bd.top / 2, Bd.z, metal);
      leg.rotation.z = sx * 0.36;
    }
    box(0.5, 0.02, 0.02, m * Bd.x, 0.02, Bd.z - 0.12, metal); box(0.5, 0.02, 0.02, m * Bd.x, 0.02, Bd.z + 0.12, metal);
    box(0.06, 0.004, 0.26, m * (Bd.x - L / 2 - 0.02), Bd.top - 0.01, Bd.z, metal);
    // the shirt on the board (its own group: it slides when it is shifted): a striped cloth draped over the edges, a collar
    const sh = new THREE.Group();
    sh.name = 'board_shirt';
    sh.position.set(m * Sh.x, Bd.top + 0.002, Bd.z);
    const cloth = cm('#8fb4d8', 0.85);
    cloth.side = THREE.DoubleSide;
    box(Sh.w, 0.004, W + 0.02, 0, 0, 0, cloth, sh);
    for (const sz of [-1, 1]) { const d = box(Sh.w, (Sh.d - W) / 2 + 0.04, 0.004, 0, -((Sh.d - W) / 2 + 0.04) / 2, sz * (W / 2 + 0.012), cloth, sh); d.castShadow = false; }
    for (let i = 0; i < 7; i++) box(0.012, 0.0045, W + 0.02, -Sh.w / 2 + 0.06 + i * 0.1, 0.0005, 0, cm('#5b7fa8', 0.85), sh);
    box(0.05, 0.008, 0.16, m * (Sh.w / 2 - 0.03), 0.003, 0, cm('#f2f2f2', 0.8), sh);
    g.add(sh);
  } else if (seat.kind === 'laundry') {
    const Lt = CHORE_PROPS.laundry, Bk = Lt.basket, St = Lt.stack;
    const wood = cm('#9b7b5a', 0.6), wicker = cm('#c8a46a', 0.9);
    const zc = Lt.near + Lt.depth / 2;
    box(Lt.w, 0.04, Lt.depth, 0, Lt.top - 0.02, zc, wood);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.045, Lt.top - 0.04, 0.045, sx * (Lt.w / 2 - 0.05), (Lt.top - 0.04) / 2, zc + sz * (Lt.depth / 2 - 0.05), wood);
    // the basket of clean laundry: open wicker sides, rumpled cloth in it
    const bx = m * Bk.x;
    box(Bk.w, 0.008, Bk.d, bx, Lt.top + 0.004, Bk.z, wicker);
    for (const sx of [-1, 1]) box(0.012, Bk.h, Bk.d, bx + (sx * Bk.w) / 2, Lt.top + Bk.h / 2, Bk.z, wicker);
    for (const sz of [-1, 1]) box(Bk.w, Bk.h, 0.012, bx, Lt.top + Bk.h / 2, Bk.z + (sz * Bk.d) / 2, wicker);
    const rumple = ['#e7e2d6', '#c94f4f', '#5d8fc9', '#9fbf7a', '#f0c75e'];
    for (let i = 0; i < 7; i++) { const b = add(new THREE.SphereGeometry(0.07, 12, 8), cm(rumple[i % rumple.length], 0.9), bx + 0.09 * Math.cos(i * 2.1), Lt.top + 0.09 + 0.02 * (i % 2), Bk.z + 0.07 * Math.sin(i * 1.7)); b.scale.set(1.1, 0.55, 0.9); b.rotation.y = i; }
    // the stack of folded shirts on the working side
    const folded = ['#d8d4c8', '#6c8cb5'];
    for (let i = 0; i < St.n0; i++) box(CHORE_PROPS.shirt.W - 2 * CHORE_PROPS.shirt.sw, St.h - 0.002, CHORE_PROPS.shirt.L / 2, m * St.x, Lt.top + St.h * (i + 0.5), St.z, cm(folded[i % 2], 0.85));
  } else if (seat.kind === 'plants') {
    const Pl = CHORE_PROPS.plants, Po = Pl.pot;
    const stand = cm('#6b5440', 0.6), pot = cm('#b5643c', 0.75), soil = cm('#5a3d28', 0.95), leaf = cm('#4f8a3c', 0.7), leaf2 = cm('#6aa64b', 0.7);
    (seat.chore?.pots ?? []).forEach((p, i) => {
      const x = p[0], z = p[1];
      add(new THREE.CylinderGeometry(Pl.standR, Pl.standR, 0.03, 20), stand, x, Pl.stand - 0.015, z);
      for (let a = 0; a < 3; a++) add(new THREE.CylinderGeometry(0.012, 0.012, Pl.stand - 0.03, 8), stand, x + 0.1 * Math.cos((a * 2 * Math.PI) / 3), (Pl.stand - 0.03) / 2, z + 0.1 * Math.sin((a * 2 * Math.PI) / 3));
      const pt = add(new THREE.CylinderGeometry(Po.r0, Po.r1, Po.h, 22, 1, true), pot, x, Pl.stand + Po.h / 2, z);
      (pt.material as THREE.Material).side = THREE.DoubleSide;
      add(new THREE.CylinderGeometry(Po.r1, Po.r1, 0.01, 22), pot, x, Pl.stand + 0.005, z);
      const so = add(new THREE.CircleGeometry(Po.r0 * 0.95, 22), soil, x, Pl.stand + Po.h - Pl.soil, z);
      so.rotation.x = -Math.PI / 2;
      so.name = `plant_soil_${i}`;
      // the plant: a few stems with leaves fanning out of the soil
      for (let q = 0; q < 9; q++) {
        const a = q * 2.4 + i, r = 0.03 + 0.015 * (q % 3), hgt = 0.22 + 0.08 * ((q * 7) % 3);
        const lf = add(new THREE.SphereGeometry(0.05, 10, 6), q % 2 ? leaf : leaf2, x + r * Math.cos(a) * 2.2, Pl.stand + Po.h + hgt, z + r * Math.sin(a) * 2.2);
        lf.scale.set(0.7, 1.9, 0.35); lf.rotation.set(0.5 * Math.sin(a), a, 0.6 * Math.cos(a));
        const st = add(new THREE.CylinderGeometry(0.004, 0.005, hgt, 5), leaf, x + r * Math.cos(a), Pl.stand + Po.h - Pl.soil + hgt / 2, z + r * Math.sin(a));
        st.rotation.set(0.25 * Math.sin(a), 0, 0.25 * Math.cos(a));
      }
    });
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
/** A plate standing in the rack's slot i (seat frame, its normal along x). */
export function rackPlate(m: number, i: number): THREE.Vector3 {
  const S = CHORE_PROPS.sink, R = S.rack, P = CHORE_PROPS.plate;
  return new THREE.Vector3(m * (R.x - R.w / 2 + 0.04 + i * R.gap), S.top + 0.012 + P.r, S.near + R.z);
}
/** The dirty plate i (0 = the top one, picked first) of n on the stack by the basin (seat frame, its centre). */
export function stackPlate(m: number, i: number, n: number): THREE.Vector3 {
  const S = CHORE_PROPS.sink, P = CHORE_PROPS.plate;
  return new THREE.Vector3(m * S.stack.x, S.top + P.t * (n - i - 0.5), S.near + S.stack.z);
}
/** The chores' furniture at tMs: the plates on the stack / in the rack, the tap running, the shirt slid along the board. */
function chorePose(obj: THREE.Group, seat: SeatLike, tMs: number): void {
  const c = seat.chore!;
  if (seat.kind === 'sink') {
    const pl = c.plates ?? [], pre = c.pre ?? 0;
    pl.forEach((w, i) => {
      const s = obj.getObjectByName(`stack_plate_${i}`); if (s) s.visible = tMs < w[0];
      const r = obj.getObjectByName(`rack_plate_${pre + i}`); if (r) r.visible = tMs >= w[1];
    });
    const st = obj.getObjectByName('tap_stream'); if (st) st.visible = inWindows(c.tap, tMs);
  }
  if (seat.kind === 'ironing' && c.shift) {
    const sh = obj.getObjectByName('board_shirt');
    if (sh) sh.position.x = c.m * (CHORE_PROPS.shirtOnBoard.x + pathValue(c.shift, tMs));
  }
}

/** A cloth's state at tMs (chores.ts fold): hand weight, one hand, bunched, laid (deg), shake, the sides' and the half's fold (0..1), the move to the stack (0..1). */
export interface ClothState { hand: number; one: number; bunch: number; lay: number; shake: number; sl: number; sr: number; half: number; go: number }
export const CLOTH_COLS = ['hand', 'one', 'bunch', 'lay', 'shake', 'sl', 'sr', 'half', 'go'] as const;
/** The shirt's record (clip.held cloth): the state's path ([tMs, ...CLOTH_COLS]), its spot on the table (world: the shoulder line's centre, the table's yaw), where its origin goes on the stack, the hand that lifts it out of the basket. */
export interface ClothLike { path: readonly (readonly number[])[]; lay: readonly number[]; to: readonly number[]; first: 'l' | 'r' }
export function clothAt(path: readonly (readonly number[])[], t: number): ClothState {
  const n = path.length;
  let v: readonly number[] = path[0];
  if (n && t > path[0][0]) {
    v = path[n - 1];
    for (let i = 1; i < n; i++) if (t <= path[i][0]) { const a = path[i - 1], b = path[i]; const u = (t - a[0]) / Math.max(1e-6, b[0] - a[0]); v = a.map((x, k) => x + (b[k] - x) * u); break; }
  }
  const o = {} as ClothState;
  CLOTH_COLS.forEach((c, i) => { o[c] = v ? v[i + 1] : 0; });
  return o;
}
/** The shirt's fold geometry (local: origin at the shoulder line's centre, +X its left, -Y toward the hem, +Z its front): the side folds' hinge x, the half fold's hinge y. */
export const SHIRT_HINGE = { x: CHORE_PROPS.shirt.W / 2 - CHORE_PROPS.shirt.sw, y: -CHORE_PROPS.shirt.L / 2 } as const;
/**
 * A T-shirt as rigid panels hinged at the fold lines: the hem half (the middle strip and its two side strips) and the
 * collar half on a hinge across the middle (the middle strip, its side strips with the sleeves, the collar); each side
 * strip on a hinge along the length. Origin at the shoulder line's centre, +X its left, -Y toward the hem, +Z its front.
 */
function shirtObject(g: THREE.Group): void {
  const S = CHORE_PROPS.shirt, hx = SHIRT_HINGE.x, hy = SHIRT_HINGE.y, t = S.t;
  const cloth = cm('#d9564f', 0.9), trim = cm('#b8423c', 0.9);
  cloth.side = THREE.DoubleSide;
  const root = new THREE.Group(); root.name = 'shirt_root'; g.add(root);
  const panel = (parent: THREE.Object3D, w: number, h: number, x: number, y: number, z = 0) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, t), cloth); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  const half = (name: string, y0: number, y1: number, top: boolean): THREE.Group => {
    const hg = new THREE.Group(); hg.name = name;
    const h = Math.abs(y1 - y0), yc = (y0 + y1) / 2;
    panel(hg, 2 * hx, h, 0, yc);
    for (const sx of [-1, 1]) {
      // a side strip on its hinge (+t/2 above the body, so it lies on top when folded)
      const p = new THREE.Group(); p.name = `${name}_${sx > 0 ? 'l' : 'r'}`; p.position.set(sx * hx, 0, t);
      panel(p, S.sw, h, (sx * S.sw) / 2, yc, -t);
      if (top) {
        const sl = panel(p, S.sleeve, S.sleeveL, sx * (S.sw + S.sleeve / 2 - 0.01), -S.sleeveL / 2 - 0.01, -t);
        sl.rotation.z = sx * -0.35;
      }
      hg.add(p);
    }
    if (top) {
      const col = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.008, 6, 20, Math.PI), trim);
      col.rotation.z = Math.PI; col.position.set(0, -0.005, t); hg.add(col);
    } else {
      panel(hg, 2 * hx - 0.004, 0.012, 0, y1 + 0.006, t * 0.6).material = trim;
    }
    return hg;
  };
  root.add(half('shirt_hem', hy, -S.L, false));
  const pv = new THREE.Group(); pv.name = 'shirt_pivot'; pv.position.set(0, hy, 3 * t);
  const top = half('shirt_collar', 0, hy, true); top.position.set(0, -hy, -3 * t);
  pv.add(top); root.add(pv);
}
/** The shirt's internal pose: the side strips and the collar half folded over, bunched up in a fist, shaken. */
function shirtPose(obj: THREE.Object3D, c: ClothState, tMs: number): void {
  const root = obj.getObjectByName('shirt_root');
  if (!root) return;
  root.scale.set(1 - 0.45 * c.bunch, 1 - 0.8 * c.bunch, 1);
  root.rotation.x = (22 * Math.PI) / 180 * c.shake * Math.sin((2 * Math.PI * 3.4 * tMs) / 1000);
  for (const h of ['shirt_hem', 'shirt_collar']) {
    const l = obj.getObjectByName(`${h}_l`), r = obj.getObjectByName(`${h}_r`);
    if (l) l.rotation.y = -Math.PI * c.sl;
    if (r) r.rotation.y = Math.PI * c.sr;
  }
  const pv = obj.getObjectByName('shirt_pivot');
  if (pv) pv.rotation.x = Math.PI * c.half;
}
/** The shirt's placement: between the hands (by its shoulders; one hand while it comes out of the basket; laid over by `lay`), or on the table at its spot / on its way to the stack. */
export function shirtPlacement(h: HeldLike, tMs: number, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  const C = h.cloth!;
  const c = clothAt(C.path, tMs);
  const basis = (x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  const yw = (C.lay[3] * Math.PI) / 180;
  const Xw = new THREE.Vector3(Math.cos(yw), 0, -Math.sin(yw)), Fw = new THREE.Vector3(Math.sin(yw), 0, Math.cos(yw)), Up = new THREE.Vector3(0, 1, 0);
  const lay = new THREE.Vector3(C.lay[0], C.lay[1], C.lay[2]), to = new THREE.Vector3(C.to[0], C.to[1], C.to[2]);
  const pT = lay.clone().lerp(to, c.go).addScaledVector(Up, 0.07 * Math.sin(Math.PI * c.go));
  const qT = basis(Xw, Fw.clone().negate(), Up);
  if (c.hand <= 1e-4) return { pos: pT, quat: qT };
  const pin = (s: 'l' | 'r') => handPt(handAxes(f, s), CHORE_HAND.pinch);
  const gl = pin('l'), gr = pin('r');
  const lat = new THREE.Vector3(1, 0, 0).applyQuaternion(f.rot.hips).setY(0).normalize();
  const X = gl.clone().sub(gr).setY(0).normalize().lerp(lat, c.one).normalize();
  const Y = Up.clone().addScaledVector(X, -X.y).normalize(), Z = new THREE.Vector3().crossVectors(X, Y);
  const G = CHORE_PROPS.shirt.grip;
  const one = C.first === 'l' ? gl.clone().addScaledVector(X, -G) : gr.clone().addScaledVector(X, G);
  const pH = gl.clone().add(gr).multiplyScalar(0.5).lerp(one, c.one);
  const qH = basis(X, Y, Z).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (-c.lay * Math.PI) / 180));
  return { pos: pT.lerp(pH, c.hand), quat: qT.slerp(qH, c.hand) };
}
/** The chores' hand props (hand-terms meshes: X = n, Y = f, Z = z on the left hand, -z on the right): a plate, a sponge, an iron, a watering can (and its stream), the shirt. */
function choreObject(h: HeldLike, g: THREE.Group): boolean {
  if (!CHORE_HELD.has(h.object)) return false;
  const k = h.side === 'l' ? 1 : -1;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  if (h.object === 'shirt') { shirtObject(g); return true; }
  if (h.object === 'plate') { g.add(plateMesh(true)); return true; }
  if (h.object === 'sponge') {
    const S = CHORE_HAND.sponge;
    add(new THREE.BoxGeometry(S.n * 0.6, S.f, S.z), cm('#e9d24a', 0.95), S.c[0] - S.n * 0.2, S.c[1], k * S.c[2]);
    add(new THREE.BoxGeometry(S.n * 0.4, S.f, S.z), cm('#3f8a4c', 0.9), S.c[0] + S.n * 0.3, S.c[1], k * S.c[2]);
    return true;
  }
  if (h.object === 'iron') {
    // iron frame: origin at the soleplate's centre, +Y up, +Z the tip
    const I = CHORE_HAND.iron;
    const sh = new THREE.Shape();
    sh.moveTo(-I.w / 2, -I.len / 2); sh.lineTo(I.w / 2, -I.len / 2); sh.lineTo(I.w / 2, I.len * 0.05); sh.quadraticCurveTo(I.w * 0.3, I.len * 0.42, 0, I.len / 2); sh.quadraticCurveTo(-I.w * 0.3, I.len * 0.42, -I.w / 2, I.len * 0.05); sh.lineTo(-I.w / 2, -I.len / 2);
    // (the shape's +y is the tip: turned +90 deg about x it lies along +Z, extruded downward from its position)
    const sole = add(new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: false }), cm('#c9cfd6', 0.2, 0.9));
    sole.rotation.x = Math.PI / 2; sole.position.y = 0.012;
    const body = add(new THREE.ExtrudeGeometry(sh, { depth: 0.045, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.01, bevelSegments: 2 }), cm('#3f6fb0', 0.35));
    body.rotation.x = Math.PI / 2; body.position.y = 0.012 + 0.045 + 0.01; body.scale.set(0.92, 0.9, 1);
    const handle = add(new THREE.CylinderGeometry(0.014, 0.014, I.len * 0.55, 10), cm('#e8e8e8', 0.5), 0, I.h - 0.005, -0.01);
    handle.rotation.x = Math.PI / 2;
    for (const z of [-0.07, 0.06]) add(new THREE.BoxGeometry(0.02, I.h - 0.06, 0.02), cm('#e8e8e8', 0.5), 0, 0.06 + (I.h - 0.06) / 2 - 0.005, z);
    return true;
  }
  if (h.object === 'can') {
    // can frame: origin at the grip, +Y up (-f), +Z ahead (the spout)
    const C = CHORE_HAND.can;
    const tin = cm('#4f9a6a', 0.45, 0.3);
    tin.side = THREE.DoubleSide;
    const y = (e: readonly number[]) => -(e[1] - C.grip[1]);
    add(new THREE.CylinderGeometry(C.r, C.r * 1.05, C.h, 24), tin, 0, y(C.body), C.body[2]);
    const water = add(new THREE.CircleGeometry(C.r * 0.95, 20), cm('#8fc3dd', 0.1), 0, y(C.body) + C.h / 2 + 0.001, C.body[2]); water.rotation.x = -Math.PI / 2;
    const arch = add(new THREE.TorusGeometry(C.r * 0.9, 0.009, 8, 20, Math.PI), tin, 0, y(C.body) + C.h / 2, C.body[2]);
    arch.rotation.y = Math.PI / 2; arch.scale.set(1, (y(C.grip) - y(C.body) - C.h / 2) / (C.r * 0.9), 1);
    const a = new THREE.Vector3(0, y(C.spout.a), C.spout.a[2]), b = new THREE.Vector3(0, y(C.spout.tip), C.spout.tip[2]);
    const sp = add(new THREE.CylinderGeometry(0.009, 0.016, a.distanceTo(b), 10), tin, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    sp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    const rose = add(new THREE.CylinderGeometry(0.03, 0.014, 0.035, 14), cm('#3d7c55', 0.5, 0.3), b.x, b.y, b.z);
    rose.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    // the stream from the rose (posed per frame: straight down in the world, to the soil)
    const stream = new THREE.Group(); stream.name = 'can_stream'; stream.position.copy(b); stream.visible = false;
    const sw = cm('#cfeeff', 0.05, 0, { transparent: true, opacity: 0.85, emissive: '#5aa9d6', emissiveIntensity: 0.35 });
    const core = add(new THREE.CylinderGeometry(0.011, 0.017, 1, 10), sw, 0, -0.5, 0, stream); core.castShadow = false; core.name = 'can_stream_line';
    for (const [dx, dz] of [[-0.016, 0], [0.016, 0], [0, -0.016], [0, 0.016]]) { const c = add(new THREE.CylinderGeometry(0.003, 0.005, 1, 6), sw, dx, -0.5, dz, stream); c.castShadow = false; c.name = 'can_stream_line'; }
    for (let i = 0; i < 8; i++) { const d = add(new THREE.SphereGeometry(0.008, 8, 6), sw, 0.018 * Math.cos(i * 2), 0, 0.018 * Math.sin(i * 2), stream); d.name = `can_drop_${i}`; d.castShadow = false; }
    g.add(stream);
    return true;
  }
  return false;
}
/** A chore prop's placement on the sampled pose: in its hand (a plate by its rim, the sponge in the palm, the iron by its handle, the can by its top handle), the shirt between the hands / on the table. */
export function chorePlacement(h: HeldLike, tMs: number, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  if (h.object === 'shirt') return shirtPlacement(h, tMs, f);
  const A = handAxes(f, h.side);
  const basis = (x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  if (h.object === 'plate') return { pos: handPt(A, CHORE_HAND.plate.c), quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), A.z.clone().normalize()) };
  if (h.object === 'iron' || h.object === 'can') {
    // (the iron sits under the palm: its up = -n; the can hangs from the fist: its up = -f)
    const up = (h.object === 'iron' ? A.n : A.f).clone().negate().normalize(), fw = A.z.clone().addScaledVector(up, -A.z.dot(up)).normalize(), x = new THREE.Vector3().crossVectors(up, fw);
    return { pos: handPt(A, h.object === 'iron' ? CHORE_HAND.iron.sole : CHORE_HAND.can.grip), quat: basis(x, up, fw) };
  }
  // the sponge: a hand-terms mesh (groom.ts's frame)
  const palm = A.n.clone().normalize(), fingers = A.f.clone().normalize();
  return { pos: A.o.clone(), quat: basis(palm, fingers, new THREE.Vector3().crossVectors(palm, fingers).normalize()) };
}
/** A chore prop's own motion at tMs: the shirt's folds, the can's stream (straight down from the rose to the soil while it pours). */
function chorePropPose(o: THREE.Group, h: HeldLike, tMs: number): void {
  if (h.object === 'shirt' && h.cloth) shirtPose(o, clothAt(h.cloth.path, tMs), tMs);
  if (h.object === 'can') {
    const st = o.getObjectByName('can_stream');
    if (!st) return;
    st.visible = !!h.pour && inWindows(h.pour.on, tMs);
    if (!st.visible || !h.pour) return;
    o.updateMatrixWorld(true);
    const tip = st.getWorldPosition(new THREE.Vector3());
    const len = Math.max(0.02, tip.y - h.pour.floor);
    // (world-vertical: undo the can's turn)
    st.quaternion.copy(o.quaternion.clone().invert());
    st.children.forEach((c) => {
      if (c.name === 'can_stream_line') { c.scale.set(1, len, 1); c.position.y = -len / 2; }
      else { const i = Number(c.name.split('_').pop()); c.position.y = -(((tMs / 1000) * 1.6 + i / 8) % 1) * len; }
    });
  }
}

// ---------- one-handed tools (handtool.ts, docs/handtool.md) ----------
/**
 * The one-handed tools in hand terms [n, f, z] from the wrist (groom.ts handPoint). vacuum: an upright vacuum held by
 * its handle bar (the bar through the fist along the thumb side z, its centre `grip`: held palm in, thumb up, like a
 * stick); the handle leaves the bar's bottom along `u` (ahead along the fingers and down toward the little finger: a
 * pistol-grip upright) for `len` to the nozzle's contact with the floor (`nozzle`, the tool point the solve lands on
 * the floor), the motor body on its lower part; the nozzle
 * swivels (drawn level on the floor, turned with the handle). hammer: a 16 oz claw hammer (a 0.33 m handle, a 0.12 m
 * head): the handle through the fist across the palm, tipped `tilt` (~22 deg) toward the fingers (the oblique grip), its
 * axis `u` from the butt to the head; the head's centre `head` along it from the grip, the face `face` along `v` (square
 * to the handle, the fingers' side: the face meets the nail with the wrist uncocked), the claw on the other side.
 */
const HT_TILT = 22 * Math.PI / 180;
const HT_U = [0, Math.sin(HT_TILT), Math.cos(HT_TILT)] as const;
const HT_V = [0, Math.cos(HT_TILT), -Math.sin(HT_TILT)] as const;
const VAC_U = [0, 0.819, -0.574] as const;
const VAC_GRIP = [0.028, 0.068, 0] as const;
const VAC_LEN = 1.15;
const POLE_U = [0, 0.17, -0.985] as const;
const POLE_LEN = 1.12;
const HAM_GRIP = [0.028, 0.068, 0] as const;
const HAM_HEAD = 0.25, HAM_FACE = 0.045, HAM_CLAW = 0.075, HAM_BUTT = 0.08;
const hp = (a: readonly number[], ...terms: [readonly number[], number][]): [number, number, number] => { const o: [number, number, number] = [a[0], a[1], a[2]]; for (const [v, w] of terms) { o[0] += v[0] * w; o[1] += v[1] * w; o[2] += v[2] * w; } return o; };
export const HANDTOOL_HAND = {
  vacuum: { grip: VAC_GRIP, u: VAC_U, len: VAC_LEN, nozzle: hp(VAC_GRIP, [VAC_U, VAC_LEN]), bar: 0.13, body: [0.42, 0.82] as const, nozzleW: 0.3, nozzleD: 0.2, nozzleH: 0.07 },
  hammer: { grip: HAM_GRIP, u: HT_U, v: HT_V, head: HAM_HEAD, faceOff: HAM_FACE, claw: HAM_CLAW, butt: HAM_BUTT, centre: hp(HAM_GRIP, [HT_U, HAM_HEAD]), face: hp(HAM_GRIP, [HT_U, HAM_HEAD], [HT_V, HAM_FACE]), faceR: 0.015 },
  /** A ski pole (board.ts): the grip in the fist, the shaft out of the little finger's side along u (-z, tipped toward the fingers), `len` from the grip to the tip; the grip's top `top` above it; the basket `basket` above the tip. */
  pole: { grip: VAC_GRIP, u: POLE_U, len: POLE_LEN, top: 0.075, tip: hp(VAC_GRIP, [POLE_U, POLE_LEN]), basket: 0.09 },
} as const;
/**
 * The workbench (seat frame: origin on the floor under the worker's start pelvis, +Z the way they face): its near
 * edge, top, depth, width; the board on it (its thickness, size); the nail (its spot: x toward the tool hand's side,
 * mirrored by handtool.ts; its length, how much stands proud when it is set on the board, and when it is driven home).
 */
export const WORKBENCH = { near: 0.3, top: 0.88, depth: 0.6, w: 1.25, board: { t: 0.022, w: 0.36, d: 0.22 }, nail: { x: 0.04, z: 0.5, len: 0.065, out0: 0.05, flush: 0.002, r: 0.0018, headR: 0.0048 } } as const;
export interface NailLike { x: number; z: number; path: readonly (readonly number[])[] }
export const HANDTOOL_HELD = new Set(['vacuum', 'hammer', 'pole', 'chef_knife', 'handsaw']);

/** The tool's placement: the hand-terms frame at the wrist (the mesh carries the hand-terms offsets; z mirrored on the right hand). */
export function handToolPlacement(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  const A = handAxes(f, h.side);
  const n = A.n.clone().normalize(), fi = A.f.clone().normalize();
  return { pos: A.o.clone(), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(n, fi, new THREE.Vector3().crossVectors(n, fi).normalize())) };
}
/** A tool point (hand terms) in the world on a sampled pose (the metrics: the nozzle, the hammer's face). */
export function handToolPoint(f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, s: 'l' | 'r', e: readonly number[]): THREE.Vector3 { return handPt(handAxes(f, s), e); }
/** A hand-terms direction in the world. */
export function handToolDir(f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, s: 'l' | 'r', e: readonly number[]): THREE.Vector3 { const A = handAxes(f, s); return A.n.clone().multiplyScalar(e[0]).addScaledVector(A.f, e[1]).addScaledVector(A.z, e[2]).normalize(); }

/** The vacuum / the hammer (hand-terms meshes: X = n, Y = f, Z = z on the left hand, -z on the right). */
function handToolObject(h: HeldLike, g: THREE.Group): boolean {
  if (!HANDTOOL_HELD.has(h.object) || h.kind !== 'handtool') return false;
  const k = h.side === 'l' ? 1 : -1;
  const P = (e: readonly number[]) => new THREE.Vector3(e[0], e[1], k * e[2]);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, at: THREE.Vector3, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, mat); o.position.copy(at); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  /** A rod from a to b (hand terms). */
  const rod = (a: readonly number[], b: readonly number[], r0: number, r1: number, mat: THREE.Material, seg = 12) => {
    const A = P(a), B = P(b);
    const o = add(new THREE.CylinderGeometry(r1, r0, A.distanceTo(B), seg), mat, A.clone().add(B).multiplyScalar(0.5));
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
    return o;
  };
  if (h.object === 'pole') {
    // a ski pole: the grip (rubber, a strap loop), the aluminium shaft to the tip, a basket just above it
    const H = HANDTOOL_HAND.pole;
    const grip = cm('#22262b', 0.8), shaft = cm('#b7bec6', 0.3, 0.8), basket = cm('#2b2f35', 0.7);
    rod(hp(H.grip, [H.u, -H.top]), hp(H.grip, [H.u, 0.07]), 0.016, 0.014, grip);
    rod(hp(H.grip, [H.u, 0.07]), H.tip, 0.008, 0.005, shaft, 10);
    const b = rod(hp(H.grip, [H.u, H.len - H.basket - 0.006]), hp(H.grip, [H.u, H.len - H.basket + 0.006]), 0.045, 0.045, basket, 16);
    void b;
    return true;
  }
  if (h.object === 'vacuum') {
    const H = HANDTOOL_HAND.vacuum;
    const red = cm('#c0392b', 0.45), grey = cm('#3a3f45', 0.5), light = cm('#d9dde2', 0.4, 0.2);
    // the bar across the fist, the handle down to the nozzle, the motor body on its lower part
    rod(hp(H.grip, [[0, 0, 1], -H.bar / 2]), hp(H.grip, [[0, 0, 1], H.bar / 2]), 0.017, 0.017, grey);
    rod(hp(H.grip, [[0, 0, 1], -H.bar / 2]), hp(H.grip, [H.u, H.len - 0.07]), 0.013, 0.013, light);
    const b0 = hp(H.grip, [H.u, H.len * H.body[0]]), b1 = hp(H.grip, [H.u, H.len * H.body[1]]);
    const body = rod(b0, b1, 0.075, 0.06, red, 18);
    body.scale.set(1, 1, 0.8);
    // a bag / bin window on the body's top side
    rod(hp(b0, [[-1, 0, 0], 0.02]), hp(b1, [[-1, 0, 0], 0.05]), 0.05, 0.045, cm('#9fb7c9', 0.2, 0, { transparent: true, opacity: 0.7 }), 14);
    // the nozzle (posed level on the floor per frame: handToolPropPose), its origin at the contact point
    const nz = new THREE.Group(); nz.name = 'vac_nozzle'; nz.position.copy(P(H.nozzle)); g.add(nz);
    add(new THREE.BoxGeometry(H.nozzleW, H.nozzleH, H.nozzleD), grey, new THREE.Vector3(0, H.nozzleH / 2, 0.04), nz);
    add(new THREE.BoxGeometry(H.nozzleW - 0.02, 0.012, 0.03), red, new THREE.Vector3(0, H.nozzleH + 0.006, 0.08), nz);
    add(new THREE.CylinderGeometry(0.022, 0.022, 0.06, 12), grey, new THREE.Vector3(0, 0.07, -0.04), nz);
    return true;
  }
  /** A flat polygon through hand-terms points (a blade), both faces. */
  const blade = (pts: readonly (readonly number[])[], mat: THREE.Material) => {
    const v = pts.map(P);
    const pos: number[] = [];
    for (let i = 1; i + 1 < v.length; i++) for (const p of [v[0], v[i], v[i + 1]]) pos.push(p.x, p.y, p.z);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const m = mat.clone() as THREE.MeshStandardMaterial; m.side = THREE.DoubleSide;
    return add(geo, m, new THREE.Vector3());
  };
  if (h.object === 'chef_knife') {
    // a chef's knife: a black handle, a steel bolster, the blade (its spine on the axis, the edge curving up to the tip)
    const K = PREP_HAND.knife;
    const black = cm('#1f2226', 0.6), steel = cm('#d4dade', 0.3, 0.35);
    rod(hp(K.grip, [K.u, -K.butt]), hp(K.grip, [K.u, K.bolster - 0.008]), 0.0125, 0.012, black);
    rod(hp(K.grip, [K.u, K.bolster - 0.008]), hp(K.grip, [K.u, K.bolster + 0.004]), 0.011, 0.01, steel);
    const sp = (a: number) => hp(K.grip, [K.u, a], [K.v, K.spine]);
    const ed = (a: number, d: number) => hp(K.grip, [K.u, a], [K.v, d]);
    blade([sp(K.bolster), ed(K.bolster, 0.048), ed(0.14, 0.047), ed(0.2, 0.041), ed(0.24, 0.03), K.tip, sp(0.26), sp(0.17)], steel);
    return true;
  }
  if (h.object === 'handsaw') {
    // a handsaw: a wooden pistol grip, the blade tapering from the heel to the toe, the teeth along its lower edge
    const S = PREP_HAND.saw;
    const wood = cm('#9c5a2e', 0.6), steel = cm('#cdd3d8', 0.35, 0.35), teeth = cm('#6f777e', 0.5, 0.4);
    rod(hp(S.grip, [S.u, -S.butt], [S.v, -0.01]), hp(S.grip, [S.u, S.heel - 0.01], [S.v, 0.01]), 0.016, 0.016, wood);
    rod(hp(S.grip, [S.u, -S.butt], [S.v, -0.03]), hp(S.grip, [S.u, S.heel], [S.v, -0.03]), 0.012, 0.012, wood);
    rod(hp(S.grip, [S.u, -S.butt], [S.v, -0.03]), hp(S.grip, [S.u, -S.butt], [S.v, S.teeth - 0.02]), 0.012, 0.012, wood);
    rod(hp(S.grip, [S.u, S.heel], [S.v, -0.03]), hp(S.grip, [S.u, S.heel], [S.v, S.teeth]), 0.013, 0.013, wood);
    blade([hp(S.grip, [S.u, S.heel], [S.v, -0.025]), hp(S.grip, [S.u, S.toe], [S.v, S.back]), sawTooth(S.toe), sawTooth(S.heel)], steel);
    rod(sawTooth(S.heel), sawTooth(S.toe), 0.0016, 0.0016, teeth, 4);
    return true;
  }
  const H = HANDTOOL_HAND.hammer;
  const wood = cm('#b8864f', 0.6), rubber = cm('#2d2f33', 0.85), steel = cm('#8b939b', 0.3, 0.85);
  rod(hp(H.grip, [H.u, -H.butt]), hp(H.grip, [H.u, H.head - 0.01]), 0.014, 0.011, wood);
  rod(hp(H.grip, [H.u, -H.butt]), hp(H.grip, [H.u, 0.06]), 0.0165, 0.0165, rubber);
  // the head: the face end (round), the claw end (flat, tapering, split)
  rod(hp(H.centre, [H.v, -0.015]), hp(H.centre, [H.v, H.faceOff - 0.004]), 0.014, 0.014, steel, 16);
  rod(hp(H.centre, [H.v, H.faceOff - 0.006]), H.face, 0.0155, 0.015, steel, 16);
  for (const sgn of [-1, 1]) rod(hp(H.centre, [H.v, -0.01], [[0, 0, 0], 0], [[1, 0, 0], sgn * 0.004]), hp(H.centre, [H.v, -H.claw], [H.u, -0.025], [[1, 0, 0], sgn * 0.007]), 0.009, 0.004, steel, 8);
  return true;
}
/** The vacuum's nozzle level on the floor, turned with the handle (it swivels at its neck). */
function handToolPropPose(o: THREE.Group): void {
  const nz = o.getObjectByName('vac_nozzle');
  if (!nz) return;
  // the handle's direction in the world (grip to nozzle), its heading
  const d = nz.position.clone().applyQuaternion(o.quaternion);
  const yaw = Math.atan2(d.x, d.z);
  nz.quaternion.copy(o.quaternion.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)));
}

/** The workbench: a top on four legs, a board on it, the nail (posed per frame: nailPose). */
function workbenchObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_workbench';
  const W = WORKBENCH, B = W.board, N = W.nail;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  const top = cm('#a7834f', 0.65), leg = cm('#6b5236', 0.7), pine = cm('#e2c48f', 0.7);
  const zc = W.near + W.depth / 2, nx = seat.nail?.x ?? 0, nzz = seat.nail?.z ?? N.z;
  add(new THREE.BoxGeometry(W.w, 0.05, W.depth), top, nx * 0.5, W.top - 0.025, zc);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.BoxGeometry(0.06, W.top - 0.05, 0.06), leg, nx * 0.5 + sx * (W.w / 2 - 0.06), (W.top - 0.05) / 2, zc + sz * (W.depth / 2 - 0.06));
  add(new THREE.BoxGeometry(W.w - 0.14, 0.03, 0.04), leg, nx * 0.5, 0.2, zc + W.depth / 2 - 0.06);
  add(new THREE.BoxGeometry(B.w, B.t, B.d), pine, nx * 0.6, W.top + B.t / 2, nzz);
  // the nail: its head at the group's origin, the shank down from it
  const nail = new THREE.Group(); nail.name = 'nail'; nail.position.set(nx, W.top + B.t + N.out0, nzz); g.add(nail);
  const steel = cm('#9aa1a8', 0.3, 0.85);
  add(new THREE.CylinderGeometry(N.r, N.r * 0.6, N.len, 8), steel, 0, -N.len / 2, 0, nail);
  add(new THREE.CylinderGeometry(N.headR, N.headR, 0.0018, 14), steel, 0, -0.0009, 0, nail);
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
/** The nail's head at its exposed length at tMs. */
function nailPose(obj: THREE.Group, nail: NailLike, tMs: number): void {
  const n = obj.getObjectByName('nail');
  if (n) n.position.y = WORKBENCH.top + WORKBENCH.board.t + pathValue(nail.path, tMs);
}
/** The nail head's world point at tMs (metrics): the seat's origin, yaw and the nail's spot / path. */
export function nailHeadAt(seat: SeatLike, tMs: number): THREE.Vector3 {
  const nl = seat.nail!;
  const r = (seat.yaw * Math.PI) / 180;
  return new THREE.Vector3(seat.x + nl.x * Math.cos(r) + nl.z * Math.sin(r), WORKBENCH.top + WORKBENCH.board.t + pathValue(nl.path, tMs), seat.z - nl.x * Math.sin(r) + nl.z * Math.cos(r));
}

// ---------- kitchen prep and sawing (prep.ts, docs/prep.md) ----------
/**
 * The hand tools (hand terms [n, f, z] from the wrist, as HANDTOOL_HAND; z mirrored on the right hand). knife: a chef's
 * knife (a 20 cm blade) in the fist as a hammer is held, its axis `u` out of the thumb side, tipped `tilt` toward the
 * fingers; the handle behind the bolster, the blade's spine on the axis, its edge along `v` (the fingers' side: the
 * edge down with the knuckles up), `heel` / `tip` the edge's ends (the tip is the rock-chop's pivot on the board).
 * saw: a 50 cm handsaw by its pistol grip, the blade forward along `u` (tipped 22 deg toward the fingers, as the
 * hammer's handle), the teeth along `v` `teeth` under the axis from `heel` to `toe`; `back` its spine's drop at the toe.
 */
const KN_TILT = 68 * Math.PI / 180;
const SAW_TILT = 90 * Math.PI / 180;
const SAW_U = [0, Math.sin(SAW_TILT), Math.cos(SAW_TILT)] as const;
const SAW_V = [0, Math.cos(SAW_TILT), -Math.sin(SAW_TILT)] as const;
const KN_U = [0, Math.sin(KN_TILT), Math.cos(KN_TILT)] as const;
const KN_V = [0, Math.cos(KN_TILT), -Math.sin(KN_TILT)] as const;
const KN_GRIP = [0.028, 0.068, 0] as const;
export const PREP_HAND = {
  knife: { grip: KN_GRIP, u: KN_U, v: KN_V, butt: 0.055, bolster: 0.065, len: 0.27, heel: hp(KN_GRIP, [KN_U, 0.075], [KN_V, 0.046]), tip: hp(KN_GRIP, [KN_U, 0.27], [KN_V, 0.012]), spine: -0.004 },
  saw: { grip: HAM_GRIP, u: SAW_U, v: SAW_V, heel: 0.08, toe: 0.58, teeth: 0.1, back: 0.05, butt: 0.05 },
} as const;
/** A point on the saw's teeth `a` (m) along the blade from the grip (hand terms). */
export const sawTooth = (a: number): [number, number, number] => hp(PREP_HAND.saw.grip, [PREP_HAND.saw.u, a], [PREP_HAND.saw.v, PREP_HAND.saw.teeth]);
/**
 * The kitchen counter (seat frame: origin on the floor under the worker's start pelvis, +Z the way they face): its near
 * edge, top, depth, width; the cutting board on it (thickness, size, centre z); the foods (radius, colours: skin /
 * flesh, a dome = an onion half lying on its flat face); the dough (radius, its height / width over its radius).
 * The saw's plank (on handtool.ts's workbench, along X, its tool-side end over the bench's edge): thickness, width,
 * centre z, the bench's edge and the cut line (x on the tool side, mirrored by prep.ts), its two ends.
 */
export const KITCHEN = {
  near: 0.24, top: 0.9, depth: 0.6, w: 1.5,
  board: { t: 0.022, w: 0.42, d: 0.28, z: 0.44 },
  food: {
    carrot: { r: 0.016, skin: '#e0731f', flesh: '#f29a3a', dome: false },
    cucumber: { r: 0.02, skin: '#2f6b2a', flesh: '#d9e8b0', dome: false },
    zucchini: { r: 0.021, skin: '#3b5f25', flesh: '#eef0c8', dome: false },
    celery: { r: 0.012, skin: '#8fbf5a', flesh: '#c4e09a', dome: false },
    potato: { r: 0.027, skin: '#b48a55', flesh: '#f1e2b0', dome: false },
    pepper: { r: 0.03, skin: '#c8261d', flesh: '#e8553f', dome: false },
    onion: { r: 0.034, skin: '#c99a5b', flesh: '#f3ead8', dome: true },
    tomato: { r: 0.03, skin: '#d1301f', flesh: '#e9634c', dome: true },
  },
  dough: { r: 0.075, h: 0.62, color: '#efdcb3' },
  plank: { top: 0.88, t: 0.038, d: 0.09, z: 0.47, edge: 0.07, cut: 0.19, x0: 0.42, x1: 0.47, color: '#e2c48f' },
} as const;
export type PrepFood = keyof typeof KITCHEN.food;
/**
 * A prep seat's animation (clip.seats prep; seat frame, x already on its side): chop: the food (its kind, its axis's z,
 * its free-side end x and the tool-side end), the cut line over time ([tMs, x]: the remaining food is from it to the far
 * end), the slices ([tMs, x0, x1]: each appears at its cut) and the sweep ([tMs, x]: the blade pushing the slices to the
 * tool side); knead: the dough's centre and its shape over time ([tMs, flat, stretch, dz, yaw deg, fold]); saw: the
 * plank (its z, its two ends, the cut line) and the kerf ([tMs, p]: 0 none, 1 through) and the offcut's drop (ms).
 */
export interface PrepSeatLike {
  kind: 'chop' | 'knead' | 'saw';
  m: 1 | -1;
  food?: string; fz?: number; fx0?: number; fx1?: number;
  cut?: readonly (readonly number[])[]; slices?: readonly (readonly number[])[]; sweep?: readonly (readonly number[])[];
  dough?: { x: number; z: number; path: readonly (readonly number[])[] };
  plank?: { z: number; x0: number; x1: number; cut: number; edge: number };
  kerf?: readonly (readonly number[])[]; drop?: number;
}
/** A [tMs, ...v] path's row at t (linear between samples, flat beyond its ends). */
export function prepRow(path: readonly (readonly number[])[], t: number): number[] {
  if (!path.length) return [];
  if (t <= path[0][0]) return path[0].slice(1);
  for (let i = 1; i < path.length; i++) if (t <= path[i][0]) { const a = path[i - 1], b = path[i]; const u = (t - a[0]) / Math.max(1e-6, b[0] - a[0]); return a.slice(1).map((v, j) => v + (b[j + 1] - v) * u); }
  return path[path.length - 1].slice(1);
}
/** The saw kerf's line (seat frame, in the cut plane): y + m_z z = c, from the plank's far top corner (p 0) to its near bottom one (p 1). */
export function kerfC(p: number): number {
  const P = KITCHEN.plank;
  const z0 = P.z - P.d / 2, z1 = P.z + P.d / 2, yT = P.top + P.t, yB = P.top;
  return z1 + yT + (z0 + yB - (z1 + yT)) * Math.max(0, Math.min(1, p));
}

/** A prep seat's work spot (world; the close-up's focus): the food's cut end, the dough, the saw's cut line. */
export function prepFocusAt(seat: SeatLike): THREE.Vector3 {
  const pr = seat.prep!;
  const r = (seat.yaw * Math.PI) / 180;
  const [x, y, z] = pr.kind === 'saw' && pr.plank ? [pr.plank.cut, KITCHEN.plank.top, pr.plank.z] : pr.kind === 'knead' && pr.dough ? [pr.dough.x, KITCHEN.top, pr.dough.z] : [((pr.fx0 ?? 0) + (pr.fx1 ?? 0)) / 2, KITCHEN.top, pr.fz ?? KITCHEN.board.z];
  return new THREE.Vector3(seat.x + x * Math.cos(r) + z * Math.sin(r), y, seat.z - x * Math.sin(r) + z * Math.cos(r));
}
/** The kitchen counter with its board and food / dough, or the workbench with the plank (prep.ts). */
function prepSeatObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const pr = seat.prep!;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, parent: THREE.Object3D = g) => add(new THREE.BoxGeometry(w, h, d), mat, x, y, z, parent);
  if (pr.kind === 'saw') {
    // handtool.ts's workbench, offset to the free side so its tool-side edge is just inside the cut line
    const W = { ...WORKBENCH, top: KITCHEN.plank.top }, P = pr.plank!;
    const top = cm('#a7834f', 0.65), leg = cm('#6b5236', 0.7), pine = cm(KITCHEN.plank.color, 0.7), dark = cm('#3a2b1c', 0.9);
    const zc = W.near + W.depth / 2, cx = P.edge - pr.m * W.w / 2;
    box(W.w, 0.05, W.depth, cx, W.top - 0.025, zc, top);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.06, W.top - 0.05, 0.06, cx + sx * (W.w / 2 - 0.06), (W.top - 0.05) / 2, zc + sz * (W.depth / 2 - 0.06), leg);
    box(W.w - 0.14, 0.03, 0.04, cx, 0.2, zc + W.depth / 2 - 0.06, leg);
    const T = KITCHEN.plank.t, D = KITCHEN.plank.d;
    // the plank in two parts (the bench side and the offcut beyond the cut line), the kerf's slots on its faces
    const lenA = Math.abs(P.cut - P.x0), lenB = Math.abs(P.x1 - P.cut);
    box(lenA - 0.0015, T, D, (P.x0 + P.cut) / 2 + pr.m * 0.00075, W.top + T / 2, P.z, pine);
    const off = new THREE.Group(); off.name = 'prep_offcut'; off.position.set(P.cut, W.top, P.z); g.add(off);
    box(lenB - 0.0015, T, D, pr.m * (lenB / 2 + 0.00075), T / 2, 0, pine, off);
    const kt = box(0.003, 0.0015, 1, P.cut, W.top + T + 0.0004, P.z, dark); kt.name = 'kerf_top'; kt.castShadow = false;
    const kf = box(0.003, 1, 0.0015, P.cut, W.top + T / 2, P.z + D / 2 + 0.0004, dark); kf.name = 'kerf_far'; kf.castShadow = false;
    const kn = box(0.003, 1, 0.0015, P.cut, W.top + T / 2, P.z - D / 2 - 0.0004, dark); kn.name = 'kerf_near'; kn.castShadow = false;
    // a pencil line across the top where the cut goes
    const pl = box(0.0012, 0.0006, D, P.cut, W.top + T + 0.0003, P.z, cm('#55575c', 0.8)); pl.castShadow = false;
  } else {
    const K = KITCHEN, B = K.board;
    const cab = cm('#e4e0d8', 0.6), stone = cm('#7c8086', 0.45), wood = cm('#c79a5e', 0.6);
    const zc = K.near + K.depth / 2;
    box(K.w, K.top - 0.04, K.depth, 0, (K.top - 0.04) / 2, zc, cab);
    box(K.w + 0.02, 0.04, K.depth + 0.02, 0, K.top - 0.02, zc, stone);
    if (pr.kind === 'chop') {
      box(B.w, B.t, B.d, 0, K.top + B.t / 2, B.z, wood);
      const F = (K.food as Record<string, { r: number; skin: string; flesh: string; dome: boolean }>)[pr.food ?? 'carrot'] ?? K.food.carrot;
      const skin = cm(F.skin, 0.55), flesh = cm(F.flesh, 0.5);
      const y0 = K.top + B.t;
      // the food along X (a unit length, scaled per frame to the uncut part), its cut face toward the tool side
      const food = new THREE.Group(); food.name = 'prep_food'; food.position.set(pr.fx1 ?? 0, y0, pr.fz ?? B.z); g.add(food);
      const body = F.dome ? new THREE.Mesh(new THREE.SphereGeometry(F.r, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), skin) : new THREE.Mesh(new THREE.CylinderGeometry(F.r, F.r * 0.82, 1, 18), skin);
      body.name = 'prep_food_body'; body.castShadow = true;
      food.add(body);
      const face = new THREE.Mesh(F.dome ? new THREE.CircleGeometry(F.r, 20) : new THREE.CircleGeometry(F.r * 0.98, 18), flesh);
      face.name = 'prep_food_face'; food.add(face);
      // the slices (shown from their cut), coins on edge leaning a little
      for (const [i, sl] of (pr.slices ?? []).entries()) {
        const w = Math.abs(sl[2] - sl[1]);
        const s = new THREE.Group(); s.name = `prep_slice_${i}`; g.add(s);
        const m = F.dome ? new THREE.Mesh(new THREE.CylinderGeometry(F.r * 0.9, F.r * 0.9, w * 0.9, 16, 1, false, 0, Math.PI), flesh) : new THREE.Mesh(new THREE.CylinderGeometry(F.r * 0.95, F.r * 0.95, w * 0.9, 16), flesh);
        m.rotation.z = Math.PI / 2; if (F.dome) m.rotation.y = Math.PI / 2;
        m.castShadow = true; s.add(m);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(F.r * 0.95, 0.0016, 4, 18, F.dome ? Math.PI : Math.PI * 2), skin);
        rim.rotation.y = Math.PI / 2; s.add(rim);
        s.userData = { x: (sl[1] + sl[2]) / 2, t: sl[0], lean: ((i * 37) % 11 - 5) * 0.03, r: F.r, dome: F.dome };
      }
    } else {
      box(0.5, 0.004, 0.36, 0, K.top + 0.002, 0.45, cm('#ece6da', 0.95));
      const D = K.dough;
      const dough = new THREE.Mesh(new THREE.SphereGeometry(D.r, 28, 18), cm(D.color, 0.85));
      dough.name = 'prep_dough'; dough.castShadow = true;
      dough.position.set(pr.dough?.x ?? 0, K.top + D.r * D.h, pr.dough?.z ?? 0.45);
      g.add(dough);
      // a seam line on its top (shows the quarter turns)
      const seam = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.002, D.r * 1.2), cm('#d8c193', 0.9));
      seam.name = 'prep_seam'; dough.add(seam);
    }
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
/** A prep seat at tMs: the food's uncut part and the slices (and their sweep), the dough's shape, the kerf and the offcut. */
function prepSeatPose(obj: THREE.Group, seat: SeatLike, tMs: number): void {
  const pr = seat.prep!;
  if (pr.kind === 'chop') {
    const food = obj.getObjectByName('prep_food'), body = obj.getObjectByName('prep_food_body'), face = obj.getObjectByName('prep_food_face');
    const F = (KITCHEN.food as Record<string, { r: number; dome: boolean }>)[pr.food ?? 'carrot'] ?? KITCHEN.food.carrot;
    const cut = prepRow(pr.cut ?? [], tMs)[0] ?? pr.fx0 ?? 0;
    const far = pr.fx1 ?? 0;
    const len = Math.max(0.004, Math.abs(cut - far));
    if (food && body && face) {
      food.position.x = far;
      // the body from the far end to the cut (a cylinder along X: its axis turned from Y)
      body.position.set((cut - far) / 2, F.dome ? 0 : F.r, 0);
      if (F.dome) { body.scale.set(len / (2 * F.r), 0.8, 1); }
      else { body.scale.set(1, len, 1); body.rotation.z = pr.m * Math.PI / 2; }
      face.position.set(cut - far + pr.m * 0.0005, F.dome ? 0.0005 : F.r, 0);
      face.rotation.set(F.dome ? -Math.PI / 2 : 0, F.dome ? 0 : pr.m * Math.PI / 2, 0);
      if (F.dome) face.scale.set(len / (2 * F.r), 1, 1);
      face.visible = !F.dome;
    }
    const sw = pr.sweep?.length ? prepRow(pr.sweep, tMs)[0] : undefined;
    const sweeping = !!pr.sweep?.length && tMs >= pr.sweep[0][0];
    obj.traverse((o) => {
      if (!o.name.startsWith('prep_slice_')) return;
      const u = o.userData as { x: number; t: number; lean: number; r: number; dome: boolean };
      o.visible = tMs >= u.t;
      // pushed ahead of the blade on the sweep (they pile up just past it)
      let x = u.x;
      if (sweeping && sw !== undefined && pr.m * (sw - x) > -0.006) x = sw + pr.m * 0.006 + pr.m * 0.004 * (Number(o.name.slice(11)) % 3);
      const fallen = tMs - u.t > 120 ? 1 : (tMs - u.t) / 120;
      o.position.set(x + pr.m * 0.003 * fallen, KITCHEN.top + KITCHEN.board.t + (u.dome ? 0.0005 : u.r * 0.95), pr.fz ?? KITCHEN.board.z);
      o.rotation.set(0, 0, pr.m * u.lean * fallen);
    });
  } else if (pr.kind === 'knead' && pr.dough) {
    const d = obj.getObjectByName('prep_dough'), seam = obj.getObjectByName('prep_seam');
    const D = KITCHEN.dough;
    const [flat, stretch, dz, yaw, fold] = prepRow(pr.dough.path, tMs);
    if (d) {
      const sy = D.h * (1 - 0.5 * flat) * (1 + 0.12 * fold), sx = 1 + 0.18 * flat - 0.05 * fold, sz = 1 + 0.55 * stretch;
      d.scale.set(sx, sy, sz);
      d.position.set(pr.dough.x, KITCHEN.top + D.r * sy, pr.dough.z + dz);
      d.rotation.set(0, (yaw * Math.PI) / 180, 0);
      if (seam) { seam.position.set(0, D.r * 0.985, 0); seam.scale.set(1 / sx, 1, 1); }
    }
  } else if (pr.kind === 'saw' && pr.plank) {
    const P = pr.plank, K = KITCHEN.plank, W = { top: K.top };
    const p = prepRow(pr.kerf ?? [], tMs)[0] ?? 0;
    const c = kerfC(p);
    const z0 = P.z - K.d / 2, z1 = P.z + K.d / 2, yT = W.top + K.t, yB = W.top;
    const kt = obj.getObjectByName('kerf_top'), kf = obj.getObjectByName('kerf_far'), kn = obj.getObjectByName('kerf_near');
    if (kt) { const a = Math.max(z0, c - yT), len = Math.max(0, z1 - a); kt.visible = len > 0.001; kt.scale.z = Math.max(1e-3, len); kt.position.z = a + len / 2; }
    if (kf) { const a = Math.max(yB, c - z1), len = Math.max(0, yT - a); kf.visible = len > 0.0005; kf.scale.y = Math.max(1e-3, len); kf.position.y = a + len / 2; }
    if (kn) { const a = Math.max(yB, c - z0), len = Math.max(0, yT - a); kn.visible = len > 0.0005; kn.scale.y = Math.max(1e-3, len); kn.position.y = a + len / 2; }
    const off = obj.getObjectByName('prep_offcut');
    if (off) {
      // the offcut drops off the end: tips about the cut's bottom edge, then falls to the floor
      const td = pr.drop ?? -1;
      const u = td < 0 || tMs < td ? 0 : (tMs - td) / 1000;
      const fall = 0.5 * 9.81 * u * u;
      if (fall < W.top) {
        off.position.set(P.cut + pr.m * 0.01 * Math.min(1, u * 4), W.top - fall, P.z);
        off.rotation.set(0, 0, -pr.m * Math.min(1.1, u * 4.5));
      } else {
        // landed: lying flat on the floor a little out from the bench
        off.position.set(P.cut + pr.m * 0.06, 0, P.z + 0.03);
        off.rotation.set(0, 0.35 * pr.m, 0);
      }
    }
  }
}

// ---------- board sports (board.ts, docs/board.md) ----------
/**
 * The boards (m): a skateboard (deck length / width, the deck top's height over the floor on its wheels, the trucks'
 * spot from the centre along the deck, the wheels' radius / width / track), a pair of skis (each ski's length / width,
 * the boot sole's height on its binding), a surfboard (length, width, thickness = the deck's top on the water), a
 * snowboard (length, width, the boot sole's height on its bindings) and a ski pole (props.ts HANDTOOL_HAND.pole: held in
 * the fist, its shaft out of the little finger's side). The rider's feet stand on `top` (board.ts), the judge's board
 * window takes the deck as the support (judge/checks.ts rideGround).
 */
export const BOARD_PROPS = {
  skate: { len: 0.8, w: 0.21, top: 0.1, truck: 0.19, wheelR: 0.027, wheelW: 0.034, track: 0.165, kick: 0.12 },
  ski: { len: 1.65, w: 0.075, top: 0.045 },
  surf: { len: 1.95, w: 0.52, top: 0.07 },
  snow: { len: 1.55, w: 0.26, top: 0.04 },
  // rides (ride.ts, docs/ride.md): a bicycle (its footprint; the feet stand on its pedals, not a deck: RIDE_BIKE), a
  // kayak / canoe (the hull's length, beam and the floor the heels rest on), a pair of ice skates (the sole's height
  // over the ice on the blade; the paths are the skates themselves)
  bike: { len: 1.8, w: 0.6, top: 0 },
  kayak: { len: 3.8, w: 0.64, top: 0.05 },
  canoe: { len: 4.6, w: 0.9, top: 0.05 },
  iceskate: { len: 0.3, w: 0.09, top: 0.07 },
  // mounts (mount.ts, docs/mount.md): a car (its floor pan: the heels' rest), a horse (its stirrups' treads: the feet's
  // rest, bobbing with the horse), the lasso's roping ground (no deck: the floor)
  car: { len: 4.3, w: 1.9, top: MOUNT_CAR.floor },
  horse: { len: 2.6, w: 0.9, top: MOUNT_HORSE.stirrup.y },
  lasso: { len: 1, w: 1, top: 0 },
} as const;
export type BoardKind = keyof typeof BOARD_PROPS;
/** A board seat (board.ts): the boards' paths ([tMs, x, z, yaw deg, lift y, pitch deg, roll deg] rows, world; the seat at the origin), the board kind, the scenery's area [x0, z0, x1, z1] and the wave's side (surf: -1 = behind the rider at -Z). */
export interface BoardSeatLike { kind: BoardKind; paths: readonly (readonly (readonly number[])[])[]; area: readonly number[]; wave?: number }
const BOARD_SEATS = new Set(['skateboard', 'skis', 'surfboard', 'snowboard', 'bicycle', 'kayak', 'canoe', 'iceskates', 'car', 'horse', 'roping']);
/** A board's pose at tMs on its path (linear between rows; flat beyond the ends). */
export function boardPoseAt(path: readonly (readonly number[])[], tMs: number): { x: number; z: number; yaw: number; y: number; pitch: number; roll: number } {
  const row = (r: readonly number[]) => ({ x: r[1], z: r[2], yaw: r[3], y: r[4] ?? 0, pitch: r[5] ?? 0, roll: r[6] ?? 0 });
  if (!path.length) return { x: 0, z: 0, yaw: 0, y: 0, pitch: 0, roll: 0 };
  if (tMs <= path[0][0]) return row(path[0]);
  let lo = 0, hi = path.length - 1;
  if (tMs >= path[hi][0]) return row(path[hi]);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m][0] <= tMs) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], u = (tMs - a[0]) / Math.max(1e-6, b[0] - a[0]);
  const l = (i: number) => (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * u;
  let dy = (b[3] - a[3]) % 360; if (dy > 180) dy -= 360; if (dy < -180) dy += 360;
  return { x: l(1), z: l(2), yaw: a[3] + dy * u, y: l(4), pitch: l(5), roll: l(6) };
}
/** A board point (board frame: lx across to the board's left, lz along to the nose) in the world at a pose. */
export function boardToWorld(p: { x: number; z: number; yaw: number }, lx: number, lz: number): { x: number; z: number } {
  const r = (p.yaw * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return { x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c };
}
/** A world point in a board's frame. */
export function worldToBoard(p: { x: number; z: number; yaw: number }, x: number, z: number): { lx: number; lz: number } {
  const r = (p.yaw * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), dx = x - p.x, dz = z - p.z;
  return { lx: dx * c - dz * s, lz: dx * s + dz * c };
}

/** One board's mesh (its origin on the floor under the board's centre, +Z to the nose). */
function boardMesh(kind: BoardKind, i: number): THREE.Group {
  if (kind === 'bike' || kind === 'kayak' || kind === 'canoe' || kind === 'iceskate') return rideMesh(kind, i);
  if (isMountKind(kind)) return mountMesh(kind, i);
  const g = new THREE.Group();
  g.name = `board_${i}`;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  if (kind === 'skate') {
    const S = BOARD_PROPS.skate;
    const grip = cm('#25272b', 0.95), ply = cm('#c98a4b', 0.6), metal = cm('#a9b0b7', 0.35, 0.8), urethane = cm('#f2e6c8', 0.5);
    const T = 0.012, flat = S.len - 2 * S.kick, y0 = S.top - T / 2;
    add(new THREE.BoxGeometry(S.w, T, flat), ply, 0, y0, 0);
    add(new THREE.BoxGeometry(S.w - 0.006, 0.002, flat), grip, 0, S.top + 0.001, 0);
    // the kicked nose and tail (15 deg up), rounded at their ends
    for (const sg of [1, -1]) {
      const k = new THREE.Group(); k.position.set(0, y0, (sg * flat) / 2); k.rotation.x = -sg * 15 * Math.PI / 180; g.add(k);
      add(new THREE.BoxGeometry(S.w, T, S.kick), ply, 0, 0, (sg * S.kick) / 2, k);
      add(new THREE.BoxGeometry(S.w - 0.006, 0.002, S.kick), grip, 0, T / 2 + 0.001, (sg * S.kick) / 2, k);
      const cap = add(new THREE.CylinderGeometry(S.w / 2, S.w / 2, T, 20, 1, false, 0, Math.PI), ply, 0, 0, sg * S.kick, k);
      cap.rotation.y = sg > 0 ? -Math.PI / 2 : Math.PI / 2;
    }
    // the trucks (baseplate, hanger, axle) and the four wheels
    for (const sg of [1, -1]) {
      const zt = sg * S.truck;
      add(new THREE.BoxGeometry(0.06, 0.012, 0.08), metal, 0, S.top - T - 0.006, zt);
      add(new THREE.BoxGeometry(0.03, S.top - T - S.wheelR - 0.012, 0.03), metal, 0, (S.top - T - 0.012 + S.wheelR) / 2, zt);
      const ax = add(new THREE.CylinderGeometry(0.006, 0.006, S.track + S.wheelW, 8), metal, 0, S.wheelR, zt); ax.rotation.z = Math.PI / 2;
      add(new THREE.BoxGeometry(S.track - S.wheelW, 0.018, 0.022), metal, 0, S.wheelR + 0.004, zt);
      for (const sx of [1, -1]) { const w = add(new THREE.CylinderGeometry(S.wheelR, S.wheelR, S.wheelW, 18), urethane, (sx * S.track) / 2, S.wheelR, zt); w.rotation.z = Math.PI / 2; }
    }
    return g;
  }
  if (kind === 'ski') {
    const S = BOARD_PROPS.ski;
    const base = cm(i === 0 ? '#c0392b' : '#c0392b', 0.4), top = cm('#f0f0f0', 0.4), bind = cm('#2d3136', 0.5, 0.2);
    add(new THREE.BoxGeometry(S.w, 0.014, S.len - 0.18), base, 0, 0.007, -0.03);
    add(new THREE.BoxGeometry(S.w * 0.7, 0.003, S.len - 0.3), top, 0, 0.0155, -0.03);
    // the shovel at the tip, curving up
    const tip = new THREE.Group(); tip.position.set(0, 0.007, (S.len - 0.18) / 2 - 0.03); tip.rotation.x = -22 * Math.PI / 180; g.add(tip);
    add(new THREE.BoxGeometry(S.w, 0.012, 0.16), base, 0, 0, 0.08, tip);
    // the binding (toe and heel pieces) and the boot's sole plate
    add(new THREE.BoxGeometry(S.w + 0.012, S.top - 0.016, 0.3), bind, 0, 0.014 + (S.top - 0.016) / 2, 0.03);
    return g;
  }
  if (kind === 'surf') {
    const S = BOARD_PROPS.surf;
    const foam = cm('#f6f1e4', 0.35), stripe = cm('#2f7fb8', 0.45), wax = cm('#e8dcb5', 0.9);
    const b = add(new THREE.SphereGeometry(1, 36, 14), foam, 0, S.top / 2, 0);
    b.scale.set(S.w / 2, S.top / 2, S.len / 2);
    // a pointed nose: the front half a little narrower toward the tip
    const n = add(new THREE.SphereGeometry(1, 30, 12), foam, 0, S.top / 2 - 0.004, S.len * 0.18);
    n.scale.set(S.w * 0.36, S.top / 2 * 0.96, S.len * 0.34);
    add(new THREE.BoxGeometry(0.012, 0.004, S.len * 0.92), stripe, 0, S.top - 0.001, 0);
    add(new THREE.BoxGeometry(S.w * 0.62, 0.002, 0.62), wax, 0, S.top - 0.002, -0.12);
    for (const [x, z] of [[0, -S.len / 2 + 0.12], [0.12, -S.len / 2 + 0.2], [-0.12, -S.len / 2 + 0.2]] as [number, number][]) add(new THREE.BoxGeometry(0.008, 0.09, 0.1), stripe, x, -0.04, z);
    return g;
  }
  const S = BOARD_PROPS.snow;
  const deck = cm('#3a6ea5', 0.45), edge = cm('#1d2126', 0.5, 0.3), bind = cm('#1f2226', 0.6);
  add(new THREE.BoxGeometry(S.w, 0.014, S.len - S.w), deck, 0, 0.007, 0);
  for (const sg of [1, -1]) { const c = add(new THREE.CylinderGeometry(S.w / 2, S.w / 2, 0.014, 24, 1, false, 0, Math.PI), deck, 0, 0.007, (sg * (S.len - S.w)) / 2); c.rotation.y = sg > 0 ? -Math.PI / 2 : Math.PI / 2; }
  add(new THREE.BoxGeometry(S.w * 0.9, 0.002, S.len - S.w), edge, 0, 0.0145, 0);
  for (const z of [0.26, -0.24]) add(new THREE.BoxGeometry(S.w * 0.92, S.top - 0.014, 0.26), bind, 0, 0.014 + (S.top - 0.014) / 2, z);
  return g;
}
/** The scenery under a ride: snow (with a few pines along the run) or water with a wave rising behind the rider. */
function boardScenery(b: BoardSeatLike, g: THREE.Group): void {
  const [x0, z0, x1, z1] = b.area;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, W = Math.max(1, x1 - x0), D = Math.max(1, z1 - z0);
  if (b.kind === 'skate') return;
  if (b.kind === 'bike' || b.kind === 'kayak' || b.kind === 'canoe' || b.kind === 'iceskate') { rideScenery(b, g); return; }
  if (isMountKind(b.kind)) { mountScenery(b, g); return; }
  if (b.kind === 'surf') {
    const water = new THREE.Mesh(new THREE.BoxGeometry(W, 0.01, D), cm('#3f8fb5', 0.25, 0, { transparent: true, opacity: 0.8 }));
    water.position.set(cx, -0.003, cz); water.receiveShadow = true; water.name = 'water'; g.add(water);
    // the wave: a long ridge behind the rider (along X), its face rising toward a feathering lip
    const sh = new THREE.Shape();
    const pr: [number, number][] = [[0, 0], [-0.5, 0.12], [-1.0, 0.42], [-1.35, 0.85], [-1.45, 1.2], [-1.3, 1.42], [-1.6, 1.38], [-2.3, 0.9], [-3.2, 0.35], [-4.2, 0]];
    sh.moveTo(pr[0][0], pr[0][1]);
    for (const [a, c] of pr.slice(1)) sh.lineTo(a, c);
    const geo = new THREE.ExtrudeGeometry(sh, { depth: W, bevelEnabled: false, steps: 1 });
    const wave = new THREE.Mesh(geo, cm('#2f7d9e', 0.3, 0, { transparent: true, opacity: 0.72 }));
    // shape x -> world -z (behind), shape y -> up, the extrusion along +x
    wave.rotation.y = -Math.PI / 2;
    const zb = b.wave !== undefined && b.wave > 0 ? z1 : z0;
    wave.position.set(x1, 0, zb + 0.4);
    if (b.wave !== undefined && b.wave > 0) { wave.rotation.y = Math.PI / 2; wave.position.set(x0, 0, zb - 0.4); }
    wave.name = 'wave'; g.add(wave);
    const lip = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, W, 10), cm('#f4f8fa', 0.6, 0, { transparent: true, opacity: 0.9 }));
    lip.rotation.z = Math.PI / 2; lip.position.set(cx, 1.38, zb + 0.4 - (b.wave !== undefined && b.wave > 0 ? -1.4 : 1.4));
    g.add(lip);
    return;
  }
  const snow = new THREE.Mesh(new THREE.BoxGeometry(W, 0.01, D), cm('#f3f6fa', 0.9));
  snow.position.set(cx, -0.003, cz); snow.receiveShadow = true; snow.name = 'snow'; g.add(snow);
  // pines along both sides of the run, every ~5 m along its length
  const along = D >= W ? 'z' : 'x';
  const L = along === 'z' ? D : W;
  const pine = cm('#2f5d3a', 0.8), trunk = cm('#5a4030', 0.8);
  // (the pines only on the run's far side from the cameras: +X of a run along Z, -Z of one along X)
  for (let q = 0; q * 5 <= L; q++) for (const sg of [along === 'z' ? 1 : -1]) {
    const u = (along === 'z' ? z0 : x0) + q * 5 + (sg > 0 ? 1.2 : 3.4);
    const side = along === 'z' ? (sg > 0 ? x1 : x0) : sg > 0 ? z1 : z0;
    const px = along === 'z' ? side : u, pz = along === 'z' ? u : side;
    const h = 1.6 + ((q * 7 + (sg > 0 ? 3 : 0)) % 5) * 0.15;
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.35, 8), trunk); t.position.set(px, 0.17, pz); g.add(t);
    const c = new THREE.Mesh(new THREE.ConeGeometry(0.55, h, 12), pine); c.position.set(px, 0.3 + h / 2, pz); c.castShadow = true; g.add(c);
  }
}
/** A board seat's object: the boards (posed per frame on their paths: boardSeatPose) and the scenery. */
function boardSeatObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const b = seat.board!;
  b.paths.forEach((_, i) => g.add(boardMesh(b.kind, i)));
  boardScenery(b, g);
  boardSeatPose(g, b, 0);
  g.position.set(seat.x, 0, seat.z);
  return g;
}
/** The boards on their paths at tMs. */
function boardSeatPose(obj: THREE.Group, b: BoardSeatLike, tMs: number): void {
  if (b.kind === 'bike' || b.kind === 'kayak' || b.kind === 'canoe' || b.kind === 'iceskate') { rideSeatPose(obj, b, tMs); return; }
  if (isMountKind(b.kind)) { mountSeatPose(obj, b, tMs); return; }
  b.paths.forEach((path, i) => {
    const o = obj.getObjectByName(`board_${i}`);
    if (!o) return;
    const p = boardPoseAt(path, tMs);
    o.position.set(p.x, p.y, p.z);
    o.rotation.set(0, 0, 0);
    o.rotation.order = 'YXZ';
    o.rotation.set((-p.pitch * Math.PI) / 180, (p.yaw * Math.PI) / 180, (p.roll * Math.PI) / 180);
  });
}

// ---------- rides: a bicycle, a kayak / canoe, ice skates (ride.ts, docs/ride.md) ----------
/**
 * The bicycle (m; bike frame: the origin on the floor midway between the wheels' contacts, +Z ahead, +X its left, y up;
 * points as [y, z]): the wheels' radius and the axles' spot fore / aft, the bottom bracket, the cranks' length, the
 * pedals' spindles out from the centreline, the pedal's top over its spindle and its length; the saddle's top, the
 * grips (height, spot ahead; their half spread), the stem on the steering axis (the axis runs from the front axle up
 * through the stem). A bike path row is [tMs, x, z, yaw, 0, 0, roll, crank, steer, wheel] (world; deg: the crank is the
 * right crank's angle from straight up turning forward, the wheel's turn the same way, both unwrapped; + steer = to
 * the left). ride.ts puts the rider's feet on the pedals and hands on the grips with these; the judge's bike window
 * takes the pedals as the feet's support (judge/checks.ts groundAt).
 */
export const RIDE_BIKE = { r: 0.34, axle: 0.53, bb: [0.28, -0.1] as const, crank: 0.17, pedalX: 0.115, pedalTop: 0.014, pedalL: 0.1, saddle: [0.87, -0.31] as const, grip: [1.02, 0.3] as const, gripX: 0.28, stem: [0.98, 0.36] as const } as const;
/**
 * A boat (ride.ts; boat frame: the origin on the water under the paddler's pelvis, +Z ahead): the kayak / canoe hull's
 * length, beam, its deck / gunwale height and its floor (the heels' rest); the paddle (shaft length; the blades' centre
 * from the shaft's middle, length, width; a canoe paddle's grip end and blade from its middle). A boat path row is
 * [tMs, x, z, yaw, 0, 0, roll, cx, cy, cz, qx, qy, qz, qw]: the hull's spot and the paddle's middle and turn (world; its
 * local +X runs along the shaft to the right hand's end, +Z is the blade's face).
 */
export const RIDE_BOAT = {
  kayak: { len: 3.8, beam: 0.64, deck: 0.22, floor: 0.05, shaft: 2.2, blade: 0.98, bladeL: 0.46, bladeW: 0.17 },
  canoe: { len: 4.6, beam: 0.9, deck: 0.36, floor: 0.05, shaft: 1.45, blade: 0.5, bladeL: 0.5, bladeW: 0.2 },
} as const;
/** An ice skate (ride.ts): the boot over the foot (ankle frame: its sole's height under the ankle, its toe / heel, half width, top) and the blade under it (its height, length, the spot of its middle along the foot). A skate path row is [tMs, x, z, yaw, y, pitch, roll]: the ankle's spot and the foot's turn (world). */
export const RIDE_SKATE = { sole: 0.08, toe: 0.19, heel: -0.07, half: 0.046, cuff: 0.075, blade: BOARD_PROPS.iceskate.top, bladeL: 0.3, mid: 0.06 } as const;

export interface BikePose { x: number; z: number; yaw: number; roll: number; crank: number; steer: number; wheel: number }
/** A path's row at tMs: every column linear between rows (the yaw by boardPoseAt, the shortest way), flat beyond the ends. */
export function rideRowAt(path: readonly (readonly number[])[], tMs: number): number[] {
  if (!path.length) return [tMs, 0, 0, 0, 0, 0, 0];
  if (tMs <= path[0][0]) return [...path[0]];
  let lo = 0, hi = path.length - 1;
  if (tMs >= path[hi][0]) return [...path[hi]];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m][0] <= tMs) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], u = (tMs - a[0]) / Math.max(1e-6, b[0] - a[0]);
  const out = a.map((v, i) => v + ((b[i] ?? v) - v) * u);
  const p = boardPoseAt(path, tMs);
  out[3] = p.yaw;
  return out;
}
/** The bike's pose at tMs on its path. */
export function bikeAt(path: readonly (readonly number[])[], tMs: number): BikePose {
  const r = rideRowAt(path, tMs);
  return { x: r[1], z: r[2], yaw: r[3], roll: r[6] ?? 0, crank: r[7] ?? 0, steer: r[8] ?? 0, wheel: r[9] ?? 0 };
}
const BIKE_E = new THREE.Euler(0, 0, 0, 'YXZ');
/** A bike-frame point (x across to its left, y up, z ahead) in the world at a pose (the bike rolled about its contact line, then turned). */
export function bikeLocal(p: { x: number; z: number; yaw: number; roll: number }, lx: number, ly: number, lz: number): THREE.Vector3 {
  BIKE_E.set(0, (p.yaw * Math.PI) / 180, (p.roll * Math.PI) / 180, 'YXZ');
  return new THREE.Vector3(lx, ly, lz).applyEuler(BIKE_E).add(new THREE.Vector3(p.x, 0, p.z));
}
/** A bike-frame direction in the world. */
export function bikeDir(p: { yaw: number; roll: number }, dx: number, dy: number, dz: number): THREE.Vector3 {
  BIKE_E.set(0, (p.yaw * Math.PI) / 180, (p.roll * Math.PI) / 180, 'YXZ');
  return new THREE.Vector3(dx, dy, dz).applyEuler(BIKE_E);
}
/** The steering axis (bike frame): the front axle and its unit direction up through the stem. */
function bikeSteerAxis(): { a: THREE.Vector3; d: THREE.Vector3 } {
  const B = RIDE_BIKE;
  const a = new THREE.Vector3(0, B.r, B.axle);
  return { a, d: new THREE.Vector3(0, B.stem[0], B.stem[1]).sub(a).normalize() };
}
/** A grip's centre (world) at a pose: the bars turned about the steering axis. */
export function bikeGrip(p: BikePose, side: 'l' | 'r'): THREE.Vector3 {
  const B = RIDE_BIKE, { a, d } = bikeSteerAxis();
  const q = new THREE.Vector3((side === 'l' ? 1 : -1) * B.gripX, B.grip[0], B.grip[1]).sub(a).applyAxisAngle(d, (p.steer * Math.PI) / 180).add(a);
  return bikeLocal(p, q.x, q.y, q.z);
}
/** A pedal's spindle (world) at a pose: the right pedal at the crank's angle, the left half a turn on. */
export function bikePedal(p: BikePose, side: 'l' | 'r'): THREE.Vector3 {
  const B = RIDE_BIKE, th = ((p.crank + (side === 'l' ? 180 : 0)) * Math.PI) / 180;
  return bikeLocal(p, (side === 'l' ? 1 : -1) * B.pedalX, B.bb[0] + B.crank * Math.cos(th), B.bb[1] + B.crank * Math.sin(th));
}
/** The saddle's top (world) at a pose. */
export function bikeSaddle(p: BikePose): THREE.Vector3 { return bikeLocal(p, 0, RIDE_BIKE.saddle[0], RIDE_BIKE.saddle[1]); }

/** A rod (cylinder) between two points. */
function rideRod(g: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material, seg = 10): THREE.Mesh {
  const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, Math.max(1e-4, a.distanceTo(b)), seg), mat);
  o.position.copy(a.clone().add(b).multiplyScalar(0.5));
  o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  o.castShadow = true; o.receiveShadow = true;
  g.add(o);
  return o;
}
const v3r = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
/** A wheel (its axle along X at the origin): the tyre, the rim, the hub and spokes in a child 'spin' that turns about X. */
function bikeWheel(name: string): THREE.Group {
  const B = RIDE_BIKE;
  const g = new THREE.Group(); g.name = name;
  const spin = new THREE.Group(); spin.name = `${name}_spin`; g.add(spin);
  const tyre = new THREE.Mesh(new THREE.TorusGeometry(B.r - 0.017, 0.018, 10, 40), cm('#202326', 0.85));
  tyre.rotation.y = Math.PI / 2; tyre.castShadow = true; spin.add(tyre);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(B.r - 0.04, 0.008, 6, 40), cm('#b9c0c7', 0.3, 0.8));
  rim.rotation.y = Math.PI / 2; spin.add(rim);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.1, 12), cm('#9aa1a8', 0.35, 0.7));
  hub.rotation.z = Math.PI / 2; spin.add(hub);
  const spoke = cm('#d5d9dd', 0.35, 0.7);
  for (let k = 0; k < 12; k++) { const a = (k * Math.PI) / 6; rideRod(spin, v3r(0, 0, 0), v3r(0, (B.r - 0.045) * Math.cos(a), (B.r - 0.045) * Math.sin(a)), 0.0025, spoke, 4); }
  // a reflector on two spokes: the turn reads even when the spokes blur
  const refl = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.05, 0.03), cm('#e8a33a', 0.4));
  refl.position.set(0, B.r * 0.62, 0); spin.add(refl);
  return g;
}
/** A ride's mesh: a bicycle (frame, the front assembly turning about the steering axis, the wheels, the cranks and pedals), a kayak / canoe hull, one ice skate (boot and blade, its origin at the ankle). */
function rideMesh(kind: 'bike' | 'kayak' | 'canoe' | 'iceskate', i: number): THREE.Group {
  const g = new THREE.Group();
  g.name = `board_${i}`;
  if (kind === 'bike') {
    const B = RIDE_BIKE;
    const paint = cm('#2f8f83', 0.4, 0.3), black = cm('#1c1e21', 0.7), alloy = cm('#aeb5bc', 0.3, 0.8);
    const { a: A, d } = bikeSteerAxis();
    const onAxis = (y: number) => A.clone().addScaledVector(d, (y - A.y) / d.y);
    const BB = v3r(0, B.bb[0], B.bb[1]), RA = v3r(0, B.r, -B.axle);
    const SC = BB.clone().lerp(v3r(0, B.saddle[0], B.saddle[1]), 0.8), HB = onAxis(0.72), HT = onAxis(0.9);
    // the step-through frame: the down tube swooping low from the head tube to the bottom bracket, the seat tube,
    // the stays to the rear axle
    rideRod(g, HB, HT, 0.022, paint);
    const low = v3r(0, 0.4, 0.06);
    rideRod(g, HB, low, 0.02, paint); rideRod(g, low, BB, 0.02, paint);
    rideRod(g, BB, SC, 0.018, paint);
    rideRod(g, SC, v3r(0, B.saddle[0] - 0.04, B.saddle[1] + 0.01), 0.012, alloy);
    for (const sx of [1, -1]) { rideRod(g, BB.clone().setX(sx * 0.04), RA.clone().setX(sx * 0.055), 0.011, paint); rideRod(g, SC.clone().setX(sx * 0.02), RA.clone().setX(sx * 0.055), 0.01, paint); }
    const saddle = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8), black);
    saddle.scale.set(0.075, 0.025, 0.14); saddle.position.set(0, B.saddle[0] - 0.02, B.saddle[1] + 0.01); saddle.castShadow = true; g.add(saddle);
    // a rack and a mudguard over the rear wheel (the bike's back reads in profile)
    rideRod(g, v3r(0, B.r + 0.06, -B.axle - 0.1), v3r(0, B.r + 0.06, -B.axle + 0.25), 0.008, alloy);
    const rw = bikeWheel('wheel_r'); rw.position.copy(RA); g.add(rw);
    // the front assembly (origin at the front axle on the steering axis): the fork, the stem, the bars, the wheel
    const fr = new THREE.Group(); fr.name = 'bike_front'; fr.position.copy(A); g.add(fr);
    const L = (p: THREE.Vector3) => p.clone().sub(A);
    for (const sx of [1, -1]) rideRod(fr, L(v3r(sx * 0.05, B.r, B.axle)), L(onAxis(0.72).setX(sx * 0.035)), 0.011, paint);
    rideRod(fr, L(onAxis(0.72)), L(v3r(0, B.stem[0], B.stem[1])), 0.014, alloy);
    const bar0 = v3r(0, B.stem[0] + 0.01, B.stem[1] + 0.01);
    for (const sx of [1, -1]) {
      const gp = v3r(sx * B.gripX, B.grip[0], B.grip[1]);
      const mid = v3r(sx * 0.12, B.stem[0] + 0.02, B.stem[1]);
      rideRod(fr, L(bar0), L(mid), 0.011, alloy); rideRod(fr, L(mid), L(gp.clone().setX(sx * (B.gripX - 0.06))), 0.011, alloy);
      rideRod(fr, L(gp.clone().setX(sx * (B.gripX - 0.065))), L(gp.clone().setX(sx * (B.gripX + 0.055))), 0.017, black);
      // the brake lever under the bar, ahead of the grip
      rideRod(fr, L(gp.clone().setX(sx * (B.gripX - 0.08)).add(v3r(0, -0.005, 0.02))), L(gp.clone().setX(sx * (B.gripX - 0.01)).add(v3r(0, -0.03, 0.07))), 0.006, alloy);
    }
    const fw = bikeWheel('wheel_f'); fw.position.copy(L(v3r(0, B.r, B.axle))); fr.add(fw);
    // the drive: the chainring on the right, the cranks and pedals (in 'cranks', turning about X at the bottom bracket)
    const cr = new THREE.Group(); cr.name = 'bike_cranks'; cr.position.copy(BB); g.add(cr);
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.006, 32), alloy); ring.rotation.z = Math.PI / 2; ring.position.x = -0.06; cr.add(ring);
    const chain = cm('#55595e', 0.5, 0.6);
    rideRod(g, BB.clone().add(v3r(-0.06, 0.1, 0)), RA.clone().add(v3r(-0.06, 0.045, 0)), 0.004, chain, 4);
    rideRod(g, BB.clone().add(v3r(-0.06, -0.1, 0)), RA.clone().add(v3r(-0.06, -0.045, 0)), 0.004, chain, 4);
    for (const sd of ['r', 'l'] as const) {
      const sx = sd === 'l' ? 1 : -1, up = sd === 'r' ? 1 : -1;
      rideRod(cr, v3r(sx * 0.075, 0, 0), v3r(sx * 0.085, up * B.crank, 0), 0.01, alloy);
      const pd = new THREE.Group(); pd.name = `bike_pedal_${sd}`; pd.position.set(sx * B.pedalX, up * B.crank, 0); cr.add(pd);
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.022, B.pedalL), black); body.position.y = B.pedalTop - 0.011; body.castShadow = true; pd.add(body);
    }
    return g;
  }
  if (kind === 'kayak' || kind === 'canoe') {
    const K = RIDE_BOAT[kind];
    const shell = cm(kind === 'kayak' ? '#d2512b' : '#3d6e3a', 0.45, 0.05, { side: THREE.DoubleSide });
    if (kind === 'kayak') {
      const hull = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 16), shell);
      hull.scale.set(K.beam / 2, (K.deck + 0.04) / 2, K.len / 2); hull.position.set(0, (K.deck - 0.04) / 2, 0.1); hull.castShadow = true; hull.receiveShadow = true; g.add(hull);
      // the cockpit: a dark opening with its coaming, the paddler's seat in it
      const pit = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.01, 32), cm('#1d1f22', 0.9));
      pit.scale.set(0.23, 1, 0.5); pit.position.set(0, K.deck - 0.004, 0.2); g.add(pit);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(1, 0.03, 8, 40), cm('#2a2c30', 0.6));
      rim.rotation.x = Math.PI / 2; rim.scale.set(0.24, 0.51, 1); rim.position.set(0, K.deck + 0.01, 0.2); g.add(rim);
      // the deck lines fore and aft
      const line = cm('#e9e4d6', 0.8);
      for (const z0 of [0.9, -0.55]) rideRod(g, v3r(0, K.deck + 0.012, z0), v3r(0, K.deck * 0.6, z0 + Math.sign(z0) * 0.9), 0.004, line, 4);
    } else {
      // an open canoe: the lower half shell, the gunwales, a thwart and the seat
      const hull = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), shell);
      hull.scale.set(K.beam / 2, K.deck, K.len / 2); hull.position.set(0, K.deck - 0.01, 0.35); hull.castShadow = true; hull.receiveShadow = true; g.add(hull);
      const gun = new THREE.Mesh(new THREE.TorusGeometry(1, 0.022, 6, 48), cm('#6b4a2e', 0.7));
      gun.rotation.x = Math.PI / 2; gun.scale.set(K.beam / 2, K.len / 2, 1); gun.position.set(0, K.deck, 0.35); g.add(gun);
      const wood = cm('#8a6440', 0.7);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(K.beam * 0.78, 0.03, 0.26), wood); seat.position.set(0, 0.265, -0.02); g.add(seat);
      const th = new THREE.Mesh(new THREE.BoxGeometry(K.beam * 0.95, 0.025, 0.07), wood); th.position.set(0, K.deck - 0.03, 1.1); g.add(th);
    }
    return g;
  }
  // an ice skate (origin at the ankle, +Z along the foot): a white boot over the foot, the steel blade under the sole
  const S = RIDE_SKATE;
  const boot = cm('#eeeae2', 0.55), steel = cm('#cfd5db', 0.2, 0.9), holder = cm('#2a2c30', 0.6);
  const b = new THREE.Mesh(new THREE.BoxGeometry(S.half * 2, S.sole + S.cuff - 0.01, S.toe - S.heel), boot);
  b.position.set(0, (S.cuff - S.sole) / 2 + 0.005, (S.toe + S.heel) / 2); b.castShadow = true; g.add(b);
  const toe = new THREE.Mesh(new THREE.CylinderGeometry(S.half, S.half, 0.06, 16, 1, false, 0, Math.PI), boot);
  toe.rotation.y = -Math.PI / 2; toe.position.set(0, -S.sole + 0.035, S.toe); g.add(toe);
  const hd = new THREE.Mesh(new THREE.BoxGeometry(0.03, S.blade * 0.55, S.bladeL - 0.04), holder);
  hd.position.set(0, -S.sole - S.blade * 0.27, S.mid); g.add(hd);
  const bl = new THREE.Mesh(new THREE.BoxGeometry(0.005, S.blade * 0.5, S.bladeL), steel);
  bl.position.set(0, -S.sole - S.blade * 0.75, S.mid); bl.castShadow = true; g.add(bl);
  return g;
}
/** A paddle (its middle at the origin, the shaft along +X to the right hand's end, the blades' faces along +Z): a kayak's double blade or a canoe's single blade with its T grip at -X. */
function paddleMesh(kind: 'kayak' | 'canoe'): THREE.Group {
  const K = RIDE_BOAT[kind];
  const g = new THREE.Group(); g.name = 'paddle';
  const shaft = cm('#30353b', 0.5, 0.3), blade = cm(kind === 'kayak' ? '#f2c230' : '#a7774a', 0.45);
  if (kind === 'kayak') {
    rideRod(g, v3r(-K.shaft / 2, 0, 0), v3r(K.shaft / 2, 0, 0), 0.016, shaft);
    for (const sx of [1, -1]) {
      const bl = new THREE.Mesh(new THREE.BoxGeometry(K.bladeL, K.bladeW, 0.008), blade);
      bl.position.set(sx * K.blade, 0, 0); bl.castShadow = true; g.add(bl);
    }
    return g;
  }
  // canoe: the grip end at -X (the top hand), the blade at +X (in the water)
  rideRod(g, v3r(-K.shaft / 2, 0, 0), v3r(K.shaft / 2 - K.bladeL * 0.8, 0, 0), 0.016, blade);
  rideRod(g, v3r(-K.shaft / 2 - 0.01, -0.05, 0), v3r(-K.shaft / 2 - 0.01, 0.05, 0), 0.016, blade);
  const bl = new THREE.Mesh(new THREE.BoxGeometry(K.bladeL, K.bladeW, 0.012), blade);
  bl.position.set(K.shaft / 2 - K.bladeL / 2, 0, 0); bl.castShadow = true; g.add(bl);
  return g;
}
/** The scenery under a ride: a road through grass (a bicycle), open water with a far shore (a boat), an ice rink with its boards (skates). */
function rideScenery(b: BoardSeatLike, g: THREE.Group): void {
  const [x0, z0, x1, z1] = b.area;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, W = Math.max(1, x1 - x0), D = Math.max(1, z1 - z0);
  const alongZ = D >= W;
  const plane = (w: number, d: number, mat: THREE.Material, x: number, y: number, z: number, name: string) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.01, d), mat); m.position.set(x, y, z); m.receiveShadow = true; m.name = name; g.add(m); return m; };
  const L = alongZ ? D : W;
  if (b.kind === 'bike') {
    plane(W + 50, D + 50, cm('#5f7d4a', 0.95), cx, 0.006, cz, 'grass');
    const rw = (alongZ ? W : D) - 2.2;
    plane(alongZ ? rw : W, alongZ ? D : rw, cm('#55585c', 0.9), cx, 0.009, cz, 'road');
    // the dashed centre line and trees on the far side
    for (let q = 0; q * 3 < L; q++) {
      const u = (alongZ ? z0 : x0) + q * 3 + 0.5;
      plane(alongZ ? 0.1 : 1.4, alongZ ? 1.4 : 0.1, cm('#e8e4d6', 0.7), alongZ ? cx : u, 0.0115, alongZ ? u : cz, 'dash');
    }
    const leaf = cm('#3d6b35', 0.85), trunk = cm('#5a4030', 0.8);
    for (let q = 0; q * 6 <= L; q++) {
      const u = (alongZ ? z0 : x0) + q * 6 + 2;
      const px = alongZ ? x1 + 1.2 : u, pz = alongZ ? u : z0 - 1.2;
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.4, 8), trunk); t.position.set(px, 0.7, pz); g.add(t);
      const c = new THREE.Mesh(new THREE.SphereGeometry(0.8 + (q % 3) * 0.12, 14, 10), leaf); c.position.set(px, 1.9, pz); c.castShadow = true; g.add(c);
    }
    return;
  }
  if (b.kind === 'kayak' || b.kind === 'canoe') {
    // (the floor's grid is hidden under it; a blade under the surface is hidden)
    plane(W + 50, D + 50, cm('#3f8fb5', 0.25, 0, { transparent: true, opacity: 0.93 }), cx, 0.003, cz, 'water');
    // the far shore: a strip of sand and trees beyond it
    const sx = alongZ ? x1 + 4 : cx, sz = alongZ ? cz : z0 - 4;
    plane(alongZ ? 2 : W + 8, alongZ ? D + 8 : 2, cm('#cdb98b', 0.9), sx, 0.02, sz, 'shore');
    const leaf = cm('#33602f', 0.85);
    for (let q = 0; q * 4 <= L + 8; q++) {
      const u = (alongZ ? z0 : x0) - 4 + q * 4;
      const c = new THREE.Mesh(new THREE.ConeGeometry(0.6, 2 + (q % 3) * 0.3, 10), leaf);
      c.position.set(alongZ ? sx + 0.5 : u, 1.1, alongZ ? u : sz - 0.5); c.castShadow = true; g.add(c);
    }
    return;
  }
  // ice: a white-blue sheet, the red centre line and blue lines across it, the boards along the far side
  // (wide, its top 1.5 cm up: the floor's grid never shows through or past its end)
  plane(W + 50, D + 50, cm('#e9f2f7', 0.15, 0.05), cx, 0.01, cz, 'ice');
  for (let q = 0; q * 9 <= L; q++) {
    const u = (alongZ ? z0 : x0) + q * 9 + 3;
    plane(alongZ ? W + 50 : 0.3, alongZ ? 0.3 : D + 50, cm(q % 3 === 1 ? '#c8423a' : '#3a6fc8', 0.4), alongZ ? cx : u, 0.0125, alongZ ? u : cz, 'line');
  }
  const wall = new THREE.Mesh(new THREE.BoxGeometry(alongZ ? 0.12 : W + 50, 1.0, alongZ ? D + 50 : 0.12), cm('#f4f4f2', 0.5));
  wall.position.set(alongZ ? x1 + 3 : cx, 0.5, alongZ ? cz : z0 - 3); wall.castShadow = true; g.add(wall);
  const kick = new THREE.Mesh(new THREE.BoxGeometry(alongZ ? 0.13 : W + 50, 0.2, alongZ ? D + 50 : 0.13), cm('#e2c23a', 0.5));
  kick.position.set(alongZ ? x1 + 3 : cx, 0.1, alongZ ? cz : z0 - 3); g.add(kick);
}
/** A ride's moving parts at tMs: the bike on its path (the bars steered, the wheels and cranks turned, the pedals level), the hull and the paddle, the skates on the feet. */
function rideSeatPose(obj: THREE.Group, b: BoardSeatLike, tMs: number): void {
  if (b.kind === 'iceskate') {
    b.paths.forEach((path, i) => {
      const o = obj.getObjectByName(`board_${i}`);
      if (!o) return;
      const r = rideRowAt(path, tMs);
      o.position.set(r[1], r[4], r[2]);
      o.rotation.order = 'YXZ';
      o.rotation.set((-r[5] * Math.PI) / 180, (r[3] * Math.PI) / 180, (r[6] * Math.PI) / 180);
    });
    return;
  }
  const path = b.paths[0];
  const o = obj.getObjectByName('board_0');
  if (!o || !path) return;
  const r = rideRowAt(path, tMs);
  o.position.set(r[1], r[4] ?? 0, r[2]);
  o.rotation.order = 'YXZ';
  o.rotation.set((-(r[5] ?? 0) * Math.PI) / 180, (r[3] * Math.PI) / 180, ((r[6] ?? 0) * Math.PI) / 180);
  if (b.kind === 'bike') {
    const { d } = bikeSteerAxis();
    const fr = o.getObjectByName('bike_front');
    if (fr) fr.quaternion.setFromAxisAngle(d, ((r[8] ?? 0) * Math.PI) / 180);
    for (const n of ['wheel_f_spin', 'wheel_r_spin']) { const w = o.getObjectByName(n); if (w) w.rotation.x = ((r[9] ?? 0) * Math.PI) / 180; }
    const cr = o.getObjectByName('bike_cranks');
    if (cr) cr.rotation.x = ((r[7] ?? 0) * Math.PI) / 180;
    for (const sd of ['l', 'r']) { const pd = o.getObjectByName(`bike_pedal_${sd}`); if (pd) pd.rotation.x = -((r[7] ?? 0) * Math.PI) / 180; }
    return;
  }
  // the paddle: posed in the world from its row (a child of the seat group, not of the hull)
  let pd = obj.getObjectByName('paddle');
  if (!pd) { pd = paddleMesh(b.kind as 'kayak' | 'canoe'); obj.add(pd); }
  if (r.length >= 14) {
    pd.position.set(r[7], r[8], r[9]);
    pd.quaternion.set(r[10], r[11], r[12], r[13]).normalize();
  }
}

// ---------- fishing and archery (fishbow.ts, docs/fishbow.md) ----------
/**
 * A spinning rod in hand terms [n, f, z] from the wrist (groom.ts handPoint): the handle through the fist (its centre
 * `grip`, the fist's centre as VAC_GRIP), the rod's axis `u` out of the thumb side tipped 50 deg toward the fingers (the
 * forearm ~40 deg under the rod: the index finger along the handle, the wrist neutral); `w` square to it toward the
 * fingers (away from the thumb: the reel's side, below the rod held thumb up); `len` from the grip to the tip, `butt` to
 * the butt's end, `cork` the handle's fore end; the reel's body hangs `reel.drop` below the rod at the grip (its stem
 * between the fingers), its spool along the rod, the crank's axle out `reel.axle` along the palm normal n (the free
 * hand's side), its arm `reel.arm` turning in the rod's plane (u, w): the knob at angle phi (deg, 0 = along w).
 */
const ROD_T = (50 * Math.PI) / 180;
export const ROD_HAND = {
  grip: [0.028, 0.068, 0] as const,
  u: [0, Math.sin(ROD_T), Math.cos(ROD_T)] as const,
  w: [0, Math.cos(ROD_T), -Math.sin(ROD_T)] as const,
  len: 1.83, butt: 0.3, cork: 0.12,
  reel: { at: 0.015, drop: 0.085, spoolR: 0.026, spoolL: 0.04, axle: 0.05, arm: 0.048 },
} as const;
/** A rod point (hand terms): `a` along the rod from the grip, `b` along w (toward the reel), `c` along n. */
export const rodPt = (a: number, b = 0, c = 0): [number, number, number] => hp(ROD_HAND.grip, [ROD_HAND.u, a], [ROD_HAND.w, b], [[1, 0, 0], c]);
/** The reel's crank knob (hand terms) at angle phi (deg). */
export function crankKnob(phi: number): [number, number, number] {
  const R = ROD_HAND.reel, p = (phi * Math.PI) / 180;
  return hp(rodPt(R.at, R.drop, R.axle + 0.012), [ROD_HAND.w, R.arm * Math.cos(p)], [ROD_HAND.u, R.arm * Math.sin(p)]);
}
/** The reel's centre (hand terms: the crank's hub on the axle's end). */
export const crankHub = (): [number, number, number] => rodPt(ROD_HAND.reel.at, ROD_HAND.reel.drop, ROD_HAND.reel.axle + 0.012);
/**
 * A recurve bow in the bow hand's terms: the grip through the fist (`grip`, the pivot point), the bow's axis `u` along
 * the thumb side z (the riser upright, thumb up), `face` the way the bow points (toward the target: between the palm
 * normal and the fingers, the knuckles at ~35 deg), the string `brace` behind the pivot, the arrow rest `rest` above the
 * grip, the riser's half length, the limb tips' reach along u at brace (`tip`) and how far behind the pivot they sit
 * (`tipBack`) and come back at full draw (`tipDraw`); the arrow's length (nock to point) and the draw length the solve
 * anchors at (nock to pivot: a 28 in AMO draw); the draw hand's hook (the string in the first joints of the fingers),
 * the anchor under the chin on the draw side (head frame: x toward the head's left, y up, z forward).
 */
export const BOW_HAND = {
  grip: [0.028, 0.068, 0] as const,
  u: [0, 0, 1] as const,
  face: [Math.sin((35 * Math.PI) / 180), Math.cos((35 * Math.PI) / 180), 0] as const,
  brace: 0.21, rest: 0.04, nockUp: 0.012, riser: 0.31, tip: 0.8, tipBack: 0.13, tipDraw: 0.09,
  arrow: 0.76, draw: 0.66, hook: [0.012, 0.1, 0.004] as const,
  chin: [0, -0.005, 0.088] as const, anchor: 0.026,
} as const;
/** A bow point (hand terms): `a` along the bow's axis (up), `b` along its facing (toward the target). */
export const bowPt = (a: number, b = 0): [number, number, number] => hp(BOW_HAND.grip, [BOW_HAND.u, a], [BOW_HAND.face, b]);
/** The string's nocking point at brace (hand terms of the bow hand) and the arrow rest. */
export const bowNock = (): [number, number, number] => bowPt(BOW_HAND.rest + BOW_HAND.nockUp, -BOW_HAND.brace);
export const bowRest = (): [number, number, number] => bowPt(BOW_HAND.rest, 0.012);
/** The chin (head frame) and the anchor on the draw side of it (the string hand's hook under the jaw). */
export function chinOf(f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, side?: 'l' | 'r'): THREE.Vector3 {
  const c = BOW_HAND.chin;
  const x = side ? (side === 'l' ? 1 : -1) * BOW_HAND.anchor : 0;
  return new THREE.Vector3(c[0] + x, c[1] - (side ? 0.012 : 0), c[2] - (side ? 0.012 : 0)).applyQuaternion(f.rot.head).add(f.pos.head);
}
/** The archery target (seat frame: its centre's height, the boss's radius and depth, the rings' colours outward), the pond (its near edge ahead of the angler, its size). */
export const ARCHERY_TARGET = { y: 1.3, r: 0.62, d: 0.3, rings: ['#f2c230', '#d9352b', '#2f6fc0', '#22262b', '#f4f1ea'] } as const;
export const POND = { near: 1.25, len: 30, w: 34 } as const;
/** A rod / bow / arrow / quiver's records (fishbow.ts, compile.ts; world, absolute ms). */
export interface FishBowHeldLike {
  /** rod: the lure (or the fish) [t, x, y, z, slack], the rod's bend toward the line [t, load], the crank's angle [t, deg], the fish on from */
  line?: readonly (readonly number[])[]; load?: readonly (readonly number[])[]; crank?: readonly (readonly number[])[]; fish?: number;
  /** bow: the string on the draw hand ([t0, t1]: the nock to the release), the draw hand; the releases */
  draw?: readonly (readonly number[])[]; hand?: 'l' | 'r';
  /** arrow: taken from the quiver, nocked, released; its flight [t, x, y, z (the nock), dx, dy, dz]; the bow hand */
  pick?: number; out?: number; nock?: number; rel?: number; path?: readonly (readonly number[])[]; bow?: 'l' | 'r';
  /** quiver: the arrows' pick times */
  picks?: readonly number[];
}
const lerpRows = (rows: readonly (readonly number[])[] | undefined, t: number): number[] | undefined => {
  if (!rows?.length) return undefined;
  if (t <= rows[0][0]) return [...rows[0]];
  for (let i = 1; i < rows.length; i++) if (t <= rows[i][0]) { const a = rows[i - 1], b = rows[i]; const u = (t - a[0]) / Math.max(1e-6, b[0] - a[0]); return a.map((x, k) => x + (b[k] - x) * u); }
  return [...rows[rows.length - 1]];
};
/** A rod / bow record's value at t (linear between rows; metrics too). */
export const fishBowRow = lerpRows;
type FK2 = { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> };
/** The arrow's nock and direction at tMs (world): in the draw hand, on the string, or on its flight. */
export function arrowAt(h: HeldLike & { fb?: FishBowHeldLike }, tMs: number, f: FK2): { nock: THREE.Vector3; dir: THREE.Vector3 } {
  const fb = h.fb ?? {};
  const rel = fb.rel ?? Infinity;
  if (tMs >= rel && fb.path?.length) {
    const r = lerpRows(fb.path, tMs)!;
    return { nock: new THREE.Vector3(r[1], r[2], r[3]), dir: new THREE.Vector3(r[4], r[5], r[6]).normalize() };
  }
  const bow = fb.bow ?? (h.side === 'l' ? 'r' : 'l');
  const hook = handPt(handAxes(f, h.side), BOW_HAND.hook);
  const rest = handPt(handAxes(f, bow), bowRest());
  const toRest = rest.clone().sub(hook).normalize();
  const nock = fb.nock ?? 0, out = fb.out ?? fb.pick ?? 0;
  if (tMs < nock) {
    // (hanging down from the fingers out of the quiver, swung up onto the bow)
    const u = Math.max(0, Math.min(1, (tMs - out) / Math.max(1, nock - out)));
    const w = u * u * (3 - 2 * u);
    const down = quiverAt(f, h.side).axis.negate();
    return { nock: hook, dir: down.lerp(toRest, w).normalize() };
  }
  return { nock: hook, dir: toRest };
}
/** The quiver's frame at the draw-side hip (world): its mouth and its axis (up out of it). */
export function quiverAt(f: FK2, s: 'l' | 'r'): { mouth: THREE.Vector3; axis: THREE.Vector3 } {
  const k = s === 'l' ? 1 : -1;
  const q = f.rot.hips;
  const axis = new THREE.Vector3(k * 0.18, 1, 0.28).normalize().applyQuaternion(q);
  const mouth = new THREE.Vector3(k * 0.2, 0.07, 0.03).applyQuaternion(q).add(f.pos.hips);
  return { mouth, axis };
}
const FB_OBJECTS = new Set(['rod', 'bow', 'arrow', 'quiver']);
/** The rod, the bow, an arrow, the quiver (hand-terms meshes for the rod / bow: X = n, Y = f, Z = z on the left hand, -z on the right; an arrow along +Z from its nock; the quiver along +Y from its mouth). */
function fishBowObject(h: HeldLike, g: THREE.Group): boolean {
  if (!FB_OBJECTS.has(h.object) || h.kind !== 'fishbow') return false;
  const k = h.side === 'l' ? 1 : -1;
  const P = (e: readonly number[]) => new THREE.Vector3(e[0], e[1], k * e[2]);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, at: THREE.Vector3, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, mat); o.position.copy(at); o.castShadow = true; o.receiveShadow = true; parent.add(o); return o; };
  const rodAB = (A: THREE.Vector3, B: THREE.Vector3, r0: number, r1: number, mat: THREE.Material, seg = 10, parent: THREE.Object3D = g) => {
    const o = add(new THREE.CylinderGeometry(r1, r0, Math.max(1e-4, A.distanceTo(B)), seg), mat, A.clone().add(B).multiplyScalar(0.5), parent);
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
    return o;
  };
  if (h.object === 'rod') {
    const H = ROD_HAND, R = H.reel;
    const cork = cm('#c8a272', 0.85), blank = cm('#1f2a44', 0.35, 0.3), metal = cm('#9aa3ab', 0.3, 0.8), dark = cm('#24272b', 0.5, 0.4);
    rodAB(P(rodPt(-H.butt)), P(rodPt(H.cork)), 0.014, 0.012, cork);
    add(new THREE.SphereGeometry(0.015, 10, 8), dark, P(rodPt(-H.butt)));
    // the blank: unit segments posed per frame (bent toward the line: fishBowPropPose)
    const bl = new THREE.Group(); bl.name = 'rod_blank'; g.add(bl);
    for (let i = 0; i < 10; i++) { const o = add(new THREE.CylinderGeometry(0.0062 - i * 0.00045, 0.0066 - i * 0.00045, 1, 8), blank, new THREE.Vector3(), bl); o.name = `rod_${i}`; }
    // the reel: the stem down from the rod, the body, the spool along the rod, the crank (turned per frame)
    rodAB(P(rodPt(R.at)), P(rodPt(R.at, R.drop - 0.02)), 0.005, 0.005, metal);
    rodAB(P(rodPt(R.at - R.spoolL * 0.4, R.drop)), P(rodPt(R.at + R.spoolL * 0.6, R.drop)), R.spoolR, R.spoolR * 0.85, dark, 16);
    rodAB(P(rodPt(R.at + R.spoolL * 0.6, R.drop)), P(rodPt(R.at + R.spoolL * 1.1, R.drop)), R.spoolR * 0.8, R.spoolR * 0.5, metal, 16);
    rodAB(P(rodPt(R.at, R.drop)), P(crankHub()), 0.004, 0.004, metal);
    const cr = new THREE.Group(); cr.name = 'rod_crank'; g.add(cr);
    const arm = add(new THREE.CylinderGeometry(0.0035, 0.0035, 1, 6), metal, new THREE.Vector3(), cr); arm.name = 'crank_arm';
    const knob = add(new THREE.CylinderGeometry(0.008, 0.008, 0.022, 10), dark, new THREE.Vector3(), cr); knob.name = 'crank_knob';
    // the line (a tube rebuilt per frame) and the bobber / the fish at its end
    const line = new THREE.Mesh(new THREE.BufferGeometry(), cm('#2a2d31', 0.6)); line.name = 'rod_line'; g.add(line);
    const lure = new THREE.Group(); lure.name = 'rod_lure'; g.add(lure);
    add(new THREE.SphereGeometry(0.022, 12, 10, 0, Math.PI * 2, 0, Math.PI / 2), cm('#d9352b', 0.4), new THREE.Vector3(0, 0, 0), lure);
    add(new THREE.SphereGeometry(0.022, 12, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), cm('#f4f1ea', 0.4), new THREE.Vector3(0, 0, 0), lure);
    const fish = new THREE.Group(); fish.name = 'rod_fish'; fish.visible = false; g.add(fish);
    const scales = cm('#7f9a6a', 0.45, 0.25), belly = cm('#d8d2b8', 0.5);
    const body = add(new THREE.SphereGeometry(0.05, 14, 10), scales, new THREE.Vector3(0, 0, -0.12), fish); body.scale.set(0.55, 0.8, 2.4);
    const bel = add(new THREE.SphereGeometry(0.046, 14, 10), belly, new THREE.Vector3(0, -0.012, -0.12), fish); bel.scale.set(0.5, 0.6, 2.2);
    const tail = add(new THREE.ConeGeometry(0.045, 0.07, 3), scales, new THREE.Vector3(0, 0, -0.265), fish); tail.rotation.x = -Math.PI / 2; tail.scale.set(0.25, 1, 1);
    return true;
  }
  if (h.object === 'bow') {
    const H = BOW_HAND;
    const riser = cm('#5b3b26', 0.5, 0.1), limb = cm('#1c1d20', 0.4, 0.2), grip = cm('#2b2420', 0.8), str = cm('#e8e4da', 0.6);
    rodAB(P(bowPt(-H.riser, 0.005)), P(bowPt(H.riser, 0.005)), 0.017, 0.017, riser, 12);
    rodAB(P(bowPt(-0.05, 0.003)), P(bowPt(0.06, 0.003)), 0.021, 0.021, grip, 12);
    // the arrow shelf: a small block on the riser just above the grip
    add(new THREE.BoxGeometry(0.012, 0.012, 0.03), riser, P(bowPt(H.rest - 0.008, 0.006)));
    // the limbs (posed per frame by the draw: two segments each) and the string (two segments to the nock point)
    for (const nm of ['limb_t0', 'limb_t1', 'limb_b0', 'limb_b1']) { const o = add(new THREE.CylinderGeometry(0.008, 0.011, 1, 8), limb, new THREE.Vector3()); o.name = nm; o.scale.set(1, 1, 0.45); }
    for (const nm of ['str_t', 'str_b']) { const o = add(new THREE.CylinderGeometry(0.0016, 0.0016, 1, 5), str, new THREE.Vector3()); o.name = nm; }
    return true;
  }
  if (h.object === 'arrow') {
    const L = BOW_HAND.arrow;
    const shaft = cm('#3a3f47', 0.4, 0.4), vane = cm('#e2502c', 0.6), pt = cm('#b9c0c7', 0.3, 0.85);
    rodAB(new THREE.Vector3(0, 0, 0.005), new THREE.Vector3(0, 0, L - 0.025), 0.0035, 0.0035, shaft, 6);
    rodAB(new THREE.Vector3(0, 0, L - 0.025), new THREE.Vector3(0, 0, L), 0.0042, 0.0005, pt, 6);
    rodAB(new THREE.Vector3(0, 0, -0.004), new THREE.Vector3(0, 0, 0.012), 0.0045, 0.0045, cm('#f2c230', 0.5), 6);
    for (let i = 0; i < 3; i++) { const a = (i * 2 * Math.PI) / 3; const v = add(new THREE.BoxGeometry(0.0008, 0.016, 0.06), vane, new THREE.Vector3(Math.cos(a) * 0.01, Math.sin(a) * 0.01, 0.055)); v.rotation.z = a - Math.PI / 2; }
    return true;
  }
  // the quiver: a tube along +Y from its mouth down, the arrows' fletchings out of the top (shown per remaining arrow)
  const leather = cm('#7a4b2a', 0.8);
  add(new THREE.CylinderGeometry(0.046, 0.04, 0.5, 14, 1, true), leather, new THREE.Vector3(0, -0.25, 0)).material.side = THREE.DoubleSide;
  add(new THREE.CircleGeometry(0.04, 14), leather, new THREE.Vector3(0, -0.5, 0)).rotation.x = Math.PI / 2;
  const n = h.fb?.picks?.length ?? 3;
  for (let i = 0; i < n + 1; i++) {
    const a = (i * 2 * Math.PI) / (n + 1);
    const q = new THREE.Group(); q.name = `quiver_${i}`; q.position.set(Math.cos(a) * 0.018, 0, Math.sin(a) * 0.018); g.add(q);
    rodAB(new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(0, 0.1, 0), 0.0035, 0.0035, cm('#3a3f47', 0.4, 0.4), 6, q);
    for (let v = 0; v < 3; v++) { const b = add(new THREE.BoxGeometry(0.0008, 0.06, 0.016), cm('#e2502c', 0.6), new THREE.Vector3(0, 0.06, 0), q); b.rotation.y = (v * 2 * Math.PI) / 3; b.position.x = Math.cos((v * 2 * Math.PI) / 3) * 0.008; b.position.z = Math.sin((v * 2 * Math.PI) / 3) * 0.008; }
  }
  return true;
}
/** A rod / bow / arrow / quiver's placement (world). */
export function fishBowPlacement(h: HeldLike & { fb?: FishBowHeldLike }, tMs: number, f: FK2): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  if (h.object === 'arrow') {
    const a = arrowAt(h, tMs, f);
    return { pos: a.nock, quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), a.dir) };
  }
  if (h.object === 'quiver') {
    const q = quiverAt(f, h.side);
    return { pos: q.mouth, quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), q.axis) };
  }
  const A = handAxes(f, h.side);
  const n = A.n.clone().normalize(), fi = A.f.clone().normalize();
  return { pos: A.o.clone(), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(n, fi, new THREE.Vector3().crossVectors(n, fi).normalize())) };
}
/** The rod's blank bent toward the line by `load` (local points from the cork to the tip; the tip is the last). */
export function rodCurve(load: number, toLine: THREE.Vector3 | undefined, k: number): THREE.Vector3[] {
  const H = ROD_HAND;
  const P = (e: readonly number[]) => new THREE.Vector3(e[0], e[1], k * e[2]);
  const a = P(rodPt(H.cork)), b = P(rodPt(H.len));
  const uL = b.clone().sub(a);
  const Lb = uL.length();
  uL.normalize();
  let side = new THREE.Vector3();
  if (toLine && load > 1e-3) { side = toLine.clone().addScaledVector(uL, -toLine.dot(uL)); if (side.lengthSq() > 1e-8) side.normalize(); }
  const pts: THREE.Vector3[] = [];
  // the tip deflects ~ 0.3 L at full load, the blank shortening along its axis so its length is kept (roughly)
  const dmax = 0.32 * Lb * Math.max(0, Math.min(1.2, load));
  for (let i = 0; i <= 10; i++) {
    const s = i / 10;
    const d = dmax * s * s;
    pts.push(a.clone().addScaledVector(uL, Lb * s - (d * d) / (2.2 * Lb)).addScaledVector(side, d));
  }
  return pts;
}
/** Per frame: the rod's bend, its crank, its line and the bobber / the fish; the bow's limbs and string; an arrow's / the quiver's arrows' visibility. */
function fishBowPropPose(o: THREE.Group, h: HeldLike & { fb?: FishBowHeldLike }, tMs: number, f: FK2, dx: number, dz: number): void {
  const fb = h.fb ?? {};
  const k = h.side === 'l' ? 1 : -1;
  const inv = o.quaternion.clone().invert();
  const toLocal = (w: THREE.Vector3) => w.clone().add(new THREE.Vector3(dx, 0, dz)).sub(o.position).applyQuaternion(inv);
  const seg = (name: string, A: THREE.Vector3, B: THREE.Vector3) => {
    const m = o.getObjectByName(name);
    if (!m) return;
    const d = B.clone().sub(A);
    m.position.copy(A).addScaledVector(d, 0.5);
    m.scale.y = Math.max(1e-4, d.length());
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  };
  if (h.object === 'arrow') { o.visible = tMs >= (fb.pick ?? 0); return; }
  if (h.object === 'quiver') {
    const left = (fb.picks ?? []).filter((t) => tMs < t).length;
    for (let i = 0; i < 12; i++) { const q = o.getObjectByName(`quiver_${i}`); if (q) q.visible = i < left + 1; }
    return;
  }
  if (h.object === 'rod') {
    const row = lerpRows(fb.line, tMs);
    const lureW = row ? new THREE.Vector3(row[1], row[2], row[3]) : undefined;
    const slack = row ? row[4] : 0;
    const load = lerpRows(fb.load, tMs)?.[1] ?? 0;
    const lureL = lureW ? toLocal(lureW) : undefined;
    const P = (e: readonly number[]) => new THREE.Vector3(e[0], e[1], k * e[2]);
    const tipS = P(rodPt(ROD_HAND.len));
    const pts = rodCurve(load, lureL ? lureL.clone().sub(tipS) : undefined, k);
    for (let i = 0; i < 10; i++) seg(`rod_${i}`, pts[i], pts[i + 1]);
    const phi = lerpRows(fb.crank, tMs)?.[1] ?? 0;
    const hub = P(crankHub()), kn = P(crankKnob(phi));
    seg('crank_arm', hub, kn);
    const knob = o.getObjectByName('crank_knob');
    if (knob) { knob.position.copy(kn).add(P([0.011, 0, 0])); knob.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), P([1, 0, 0]).normalize()); }
    const line = o.getObjectByName('rod_line') as THREE.Mesh | undefined;
    const lure = o.getObjectByName('rod_lure'), fish = o.getObjectByName('rod_fish');
    if (line && lureL) {
      const tip = pts[pts.length - 1];
      const d = tip.distanceTo(lureL);
      // a sagging line: a parabola under the chord (world down), kept above the water
      const down = new THREE.Vector3(0, -1, 0).applyQuaternion(inv);
      const n = 28, cps: THREE.Vector3[] = [];
      for (let i = 0; i <= n; i++) {
        const s = i / n;
        const p = tip.clone().lerp(lureL, s).addScaledVector(down, slack * d * 0.12 * 4 * s * (1 - s));
        const wy = p.clone().applyQuaternion(o.quaternion).add(o.position).y;
        if (wy < 0.004) p.addScaledVector(down, wy - 0.004);
        cps.push(p);
      }
      line.geometry.dispose();
      line.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cps), 40, 0.0022, 4, false);
    }
    const fishOn = fb.fish !== undefined && tMs >= fb.fish;
    if (lure && lureL) { lure.position.copy(lureL); lure.visible = !fishOn; }
    if (fish && lureL) {
      fish.visible = fishOn;
      fish.position.copy(lureL);
      // in the water: level, nose toward the angler; out of it: hanging nose up under the line
      const wy = lureW!.y;
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(inv);
      const tip = pts[pts.length - 1];
      const toTip = tip.clone().sub(lureL).normalize();
      const flat = toTip.clone().addScaledVector(up, -toTip.dot(up));
      const nose = wy > 0.12 ? toTip : flat.lengthSq() > 1e-6 ? flat.normalize() : toTip;
      fish.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nose);
      fish.rotateZ(Math.sin(tMs / 90) * 0.25);
    }
    return;
  }
  // the bow: the limbs bend and the string comes back to the nock point while it is on the draw hand
  const H = BOW_HAND;
  const P = (e: readonly number[]) => new THREE.Vector3(e[0], e[1], k * e[2]);
  const brace = P(bowNock());
  const face = P(bowPt(0, 1)).sub(P(bowPt(0, 0))).normalize();
  let N = brace.clone();
  const on = (fb.draw ?? []).find((w) => tMs >= w[0] && tMs <= w[1]);
  if (on && fb.hand) {
    const hook = toLocal(handPt(handAxes(f, fb.hand), H.hook));
    // (the string comes back with the hand; it never goes past brace toward the bow)
    const back = -hook.clone().sub(P(bowPt(0, 0))).dot(face);
    if (back > H.brace) N = hook;
  } else {
    const last = (fb.draw ?? []).filter((w) => tMs > w[1]).map((w) => w[1]).pop();
    if (last !== undefined && tMs - last < 220) N.addScaledVector(face, 0.012 * Math.sin(((tMs - last) / 38) * Math.PI * 2) * Math.exp(-(tMs - last) / 70));
  }
  const drawn = Math.max(0, Math.min(1, (-N.clone().sub(P(bowPt(0, 0))).dot(face) - H.brace) / (H.draw - H.brace)));
  for (const sg of [1, -1]) {
    const r0 = P(bowPt(sg * H.riser, 0.005));
    const tip = P(bowPt(sg * (H.tip - 0.05 * drawn), -(H.tipBack + H.tipDraw * drawn)));
    const mid = P(bowPt(sg * (H.riser + (H.tip - H.riser) * 0.55), -0.02 - 0.04 * drawn));
    const nm = sg > 0 ? 't' : 'b';
    seg(`limb_${nm}0`, r0, mid);
    seg(`limb_${nm}1`, mid, tip);
    seg(`str_${nm}`, tip, N);
  }
}
/** The pond (seat frame: the near shore `POND.near` ahead, a bank strip) and the archery target (a boss on a stand facing the archer: the seat's +Z). */
function fishBowSeatObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  if (seat.kind === 'pond') {
    const water = new THREE.Mesh(new THREE.BoxGeometry(POND.w, 0.01, POND.len), cm('#3f8fb5', 0.25, 0, { transparent: true, opacity: 0.85 }));
    water.position.set(0, -0.003, POND.near + POND.len / 2); water.receiveShadow = true; water.name = 'water'; g.add(water);
    const bank = new THREE.Mesh(new THREE.BoxGeometry(POND.w, 0.012, 0.18), cm('#7d8a55', 0.9));
    bank.position.set(0, -0.002, POND.near - 0.06); g.add(bank);
  } else {
    const T = ARCHERY_TARGET;
    const wood = cm('#8a6a44', 0.8);
    for (const sx of [-1, 1]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, T.y + T.r * 0.8, 0.05), wood); leg.position.set(sx * T.r * 0.7, (T.y + T.r * 0.8) / 2, -T.d * 0.6); leg.rotation.x = -0.12; g.add(leg); }
    const boss = new THREE.Mesh(new THREE.CylinderGeometry(T.r, T.r, T.d, 32), cm('#d8c89a', 0.95));
    boss.rotation.x = Math.PI / 2; boss.position.set(0, T.y, 0); boss.castShadow = true; g.add(boss);
    T.rings.forEach((c, i) => {
      const r1 = (T.r * 0.95 * (i + 1)) / T.rings.length, r0 = (T.r * 0.95 * i) / T.rings.length;
      const ring = new THREE.Mesh(i === 0 ? new THREE.CircleGeometry(r1, 32) : new THREE.RingGeometry(r0, r1, 32), cm(c, 0.7));
      ring.position.set(0, T.y, T.d / 2 + 0.002); g.add(ring);
    });
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

// ---------- a jacket and its coat stand (jugyoga.ts, docs/jugyoga.md) ----------
/**
 * The jacket's record (clip.held 'jacket'): per sample [tMs, then 27 points x, y, z (world)]: the body panel's 3 rows
 * (the collar line, the waist, the hem) x 7 columns (the left lapel, the left front, the left shoulder seam, the back of
 * the neck, the right seam, the right front, the right lapel), then the left and the right sleeve's centre line (the
 * shoulder, the elbow, the cuff). Drawn as a cloth surface and two tubes, linear between the samples.
 */
export interface JacketLike { path: readonly (readonly number[])[] }
/** The jacket's cloth: its colour, the sleeves' radii (shoulder, elbow, cuff), the collar's rise. */
export const JACKET_PROPS = { color: '#365a86', lining: '#2a3f5c', sleeve: [0.07, 0.059, 0.05] as const, collar: 0.035, hook: 1.62, standH: 1.78 } as const;
/** The jacket's 27 points at tMs (world; linear between the samples, held beyond the ends). */
export function jacketAt(J: JacketLike, tMs: number): THREE.Vector3[] {
  const p = J.path;
  const n = p.length;
  let a = p[0], c = p[0], u = 0;
  if (tMs >= p[n - 1][0]) { a = c = p[n - 1]; } else if (tMs > p[0][0]) {
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m][0] <= tMs) lo = m; else hi = m; }
    a = p[lo]; c = p[hi]; u = (tMs - a[0]) / Math.max(1e-6, c[0] - a[0]);
  }
  const out: THREE.Vector3[] = [];
  for (let q = 1; q + 2 < a.length; q += 3) out.push(new THREE.Vector3(a[q] + (c[q] - a[q]) * u, a[q + 1] + (c[q + 1] - a[q + 1]) * u, a[q + 2] + (c[q + 2] - a[q + 2]) * u));
  return out;
}
const JK_COLS = 13, JK_ROWS = 7, JK_RING = 12, JK_SLV = 5;
function jacketObject(g: THREE.Group): void {
  const cloth = cm(JACKET_PROPS.color, 0.85);
  cloth.side = THREE.DoubleSide;
  const body = new THREE.BufferGeometry();
  body.setAttribute('position', new THREE.BufferAttribute(new Float32Array(JK_COLS * JK_ROWS * 3), 3));
  const idx: number[] = [];
  for (let r = 0; r < JK_ROWS - 1; r++) for (let c = 0; c < JK_COLS - 1; c++) { const a = r * JK_COLS + c, b = a + 1, d = a + JK_COLS, e = d + 1; idx.push(a, d, b, b, d, e); }
  body.setIndex(idx);
  const bm = new THREE.Mesh(body, cloth); bm.name = 'jk_body'; bm.castShadow = true; bm.receiveShadow = true; bm.frustumCulled = false; g.add(bm);
  for (const sd of ['l', 'r']) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(JK_SLV * JK_RING * 3), 3));
    const ix: number[] = [];
    for (let r = 0; r < JK_SLV - 1; r++) for (let c = 0; c < JK_RING; c++) { const a = r * JK_RING + c, b = r * JK_RING + ((c + 1) % JK_RING), d = a + JK_RING, e = b + JK_RING; ix.push(a, d, b, b, d, e); }
    geo.setIndex(ix);
    const m = new THREE.Mesh(geo, cloth); m.name = `jk_sleeve_${sd}`; m.castShadow = true; m.frustumCulled = false; g.add(m);
  }
  // the zip's pull: a small tab at the front's bottom (moved with the zip)
  const tab = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.026, 0.006), cm('#c8c8c8', 0.3, 0.8)); tab.name = 'jk_tab'; g.add(tab);
}
/** A quadratic B-spline-ish subdivision of a column line (7 -> 13 points: the midpoints pulled toward the curve). */
function jkSub(p: THREE.Vector3[]): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < p.length; i++) {
    out.push(p[i].clone());
    if (i < p.length - 1) {
      const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)];
      out.push(b.clone().add(c).multiplyScalar(9 / 16).sub(a.clone().add(d).multiplyScalar(1 / 16)));
    }
  }
  return out;
}
/** Sets the jacket's meshes to its points at tMs (world, shifted by the view's dx / dz). */
function jacketPose(o: THREE.Group, J: JacketLike, tMs: number, dx: number, dz: number): void {
  o.position.set(dx, 0, dz);
  o.rotation.set(0, 0, 0);
  o.visible = true;
  const P = jacketAt(J, tMs);
  if (P.length < 27) return;
  const row = (r: number) => jkSub(P.slice(r * 7, r * 7 + 7));
  const top = row(0), mid = row(1), bot = row(2);
  // the collar: the top line raised toward the neck at the back, folded flat at the lapels
  const collar = top.map((p, i) => { const w = Math.cos(((i - (JK_COLS - 1) / 2) / ((JK_COLS - 1) / 2)) * Math.PI * 0.5); return p.clone().add(new THREE.Vector3(0, JACKET_PROPS.collar * Math.max(0, w), 0)); });
  const lines = [collar, top, top.map((p, i) => p.clone().lerp(mid[i], 0.5)), mid, mid.map((p, i) => p.clone().lerp(bot[i], 0.5)), bot, bot.map((p) => p.clone().add(new THREE.Vector3(0, -0.015, 0)))];
  const body = (o.getObjectByName('jk_body') as THREE.Mesh).geometry as THREE.BufferGeometry;
  const pa = body.getAttribute('position') as THREE.BufferAttribute;
  lines.forEach((ln, r) => ln.forEach((p, c) => pa.setXYZ(r * JK_COLS + c, p.x, p.y, p.z)));
  pa.needsUpdate = true;
  body.computeVertexNormals();
  body.computeBoundingSphere();
  (['l', 'r'] as const).forEach((sd, k) => {
    const s0 = P[21 + 3 * k], s1 = P[22 + 3 * k], s2 = P[23 + 3 * k];
    // (the tube runs on past the shoulder point a little: it covers the shoulder's ball)
    const s00 = s0.clone().addScaledVector(s0.clone().sub(s1).normalize(), 0.06);
    const cl = [s00, s0.clone().lerp(s1, 0.4), s1, s1.clone().lerp(s2, 0.5), s2];
    const rad = [JACKET_PROPS.sleeve[0], (JACKET_PROPS.sleeve[0] + JACKET_PROPS.sleeve[1]) / 2, JACKET_PROPS.sleeve[1], (JACKET_PROPS.sleeve[1] + JACKET_PROPS.sleeve[2]) / 2, JACKET_PROPS.sleeve[2]];
    const geo = (o.getObjectByName(`jk_sleeve_${sd}`) as THREE.Mesh).geometry as THREE.BufferGeometry;
    const at = geo.getAttribute('position') as THREE.BufferAttribute;
    let ref = new THREE.Vector3(1, 0, 0);
    for (let i = 0; i < JK_SLV; i++) {
      const t = cl[Math.min(JK_SLV - 1, i + 1)].clone().sub(cl[Math.max(0, i - 1)]);
      if (t.lengthSq() < 1e-10) t.set(0, -1, 0);
      t.normalize();
      let u = ref.clone().addScaledVector(t, -ref.dot(t));
      if (u.lengthSq() < 1e-6) u = new THREE.Vector3(0, 0, 1).addScaledVector(t, -t.z);
      u.normalize();
      const v = new THREE.Vector3().crossVectors(t, u).normalize();
      ref = u;
      for (let c = 0; c < JK_RING; c++) {
        const a = (c / JK_RING) * Math.PI * 2;
        const p = cl[i].clone().addScaledVector(u, Math.cos(a) * rad[i]).addScaledVector(v, Math.sin(a) * rad[i]);
        at.setXYZ(i * JK_RING + c, p.x, p.y, p.z);
      }
    }
    at.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  });
  // the zip's pull: at the lowest closed point of the front (the hem when open)
  const tab = o.getObjectByName('jk_tab');
  if (tab) {
    const gap = (r: number) => P[r * 7].distanceTo(P[r * 7 + 6]);
    const closed = [2, 1, 0].filter((r) => gap(r) < 0.04);
    const r = closed.length ? closed[closed.length - 1] : 2;
    const c = P[r * 7].clone().lerp(P[r * 7 + 6], 0.5);
    tab.position.copy(c).add(new THREE.Vector3(0, r === 2 ? 0.01 : -0.02, 0));
  }
}
/** A coat stand (jugyoga.ts): a pole on a cross base with hooks round its top (one toward the person at JACKET_PROPS.hook). */
function coatStandObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_coatstand';
  const wood = cm('#6f4a2c', 0.6), brass = cm('#b8954a', 0.35, 0.7);
  const H = JACKET_PROPS.standH;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m); return m; };
  add(new THREE.CylinderGeometry(0.018, 0.024, H, 10), wood, 0, H / 2, 0);
  add(new THREE.SphereGeometry(0.03, 12, 10), wood, 0, H, 0);
  for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2 + Math.PI / 4; const f = add(new THREE.BoxGeometry(0.32, 0.03, 0.04), wood, Math.cos(a) * 0.13, 0.02, Math.sin(a) * 0.13); f.rotation.y = -a; }
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const hk = add(new THREE.CylinderGeometry(0.007, 0.007, 0.09, 6), brass, Math.sin(a) * 0.045, JACKET_PROPS.hook + 0.03, Math.cos(a) * 0.045);
    hk.rotation.set(Math.cos(a) * 0.9, 0, -Math.sin(a) * 0.9);
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

// ---------- a foil, a bowling lane and a climbing rope (fencebowl.ts, docs/fencebowl.md) ----------
/**
 * The foil in the sword hand (hand terms, groom.ts handPoint: out of the palm, along the fingers, the thumb side): its
 * grip point in the fist, its axis (a French grip: the handle along the palm out past the fingers' roots, tipped a little
 * toward the thumb), the bell guard's distance along it, the blade's length past the guard, the pommel behind the grip.
 */
export const FENCE_HAND = { grip: [0.022, 0.07, 0.0] as [number, number, number], u: [0, 0.958, 0.287] as [number, number, number], guard: 0.05, blade: 0.88, pommel: 0.085, bell: 0.05 } as const;
/** The bowling ball (r 10.8 cm, 8.5 in), the lane (1.05 m wide, its gutters, the pins' head pin 18.29 m past the foul line, the rows 0.264 m apart, the pins 0.305 m apart, a pin 0.38 m tall). */
export const BOWL_PROPS = { r: 0.108, laneW: 1.05, gutter: 0.24, pinsAt: 18.29, row: 0.264, pin: 0.305, pinH: 0.38, len: 19.4 } as const;
/** The climbing rope: its radius, its top (out of the frame), the coil on the floor. */
export const ROPE_PROPS = { r: 0.019, top: 7.5 } as const;
const FOIL_OBJECTS = new Set(['foil']);
/** The foil's mesh (its frame: the origin at the grip, +Y along the blade, +Z the bell's face side). */
function foilObject(g: THREE.Group): void {
  const F = FENCE_HAND;
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, y: number) => { const o = new THREE.Mesh(geo, m); o.position.set(0, y, 0); o.castShadow = true; g.add(o); return o; };
  const steel = cm('#d9dde3', 0.25, 0.9), grip = cm('#2b2b2e', 0.7);
  add(new THREE.SphereGeometry(0.014, 12, 8), steel, -F.pommel);
  add(new THREE.CylinderGeometry(0.012, 0.014, F.pommel + F.guard - 0.01, 10), grip, (F.guard - 0.01 - F.pommel) / 2);
  // the bell guard: a shallow cup opening toward the blade
  const bell = add(new THREE.SphereGeometry(F.bell, 20, 8, 0, Math.PI * 2, 0, 0.9), steel, F.guard - 0.035);
  bell.scale.set(1, 0.55, 1);
  add(new THREE.CylinderGeometry(0.0022, 0.0045, F.blade, 8), steel, F.guard + F.blade / 2);
  add(new THREE.SphereGeometry(0.005, 8, 6), cm('#3a3a3a', 0.5), F.guard + F.blade);
}
/** The foil's placement: the grip in the sword hand, the blade along the hand's FENCE_HAND.u. */
export function foilPlacement(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }): { pos: THREE.Vector3; quat: THREE.Quaternion } {
  const A = handAxes(f, h.side);
  const F = FENCE_HAND;
  const y = A.n.clone().multiplyScalar(F.u[0]).addScaledVector(A.f, F.u[1]).addScaledVector(A.z, F.u[2]).normalize();
  const z = A.n.clone().addScaledVector(y, -A.n.dot(y)).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  return { pos: handPt(A, F.grip), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)) };
}
/** The foil's tip (world) on a sampled pose. */
export function foilTip(f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, s: 'l' | 'r'): THREE.Vector3 {
  const p = foilPlacement({ object: 'foil', kind: 'fence', side: s, t0: 0, t1: -1 }, f);
  return new THREE.Vector3(0, FENCE_HAND.guard + FENCE_HAND.blade, 0).applyQuaternion(p.quat).add(p.pos);
}
/** A bowling ball's orientation: in the hand the finger holes toward the palm; rolling down the lane, turned by the distance it has rolled. */
function bowlingQuat(h: HeldLike, f: { pos: Record<string, THREE.Vector3>; rot: Record<string, THREE.Quaternion> }, tMs: number): THREE.Quaternion {
  const c = ballAt(h.ball!, tMs);
  if (h.t1 < 0 || tMs <= h.t1) {
    const palm = new THREE.Vector3(0, -0.06, 0.005).applyQuaternion(f.rot[`${h.side}_wrist`]).add(f.pos[`${h.side}_wrist`]);
    const d = palm.sub(c);
    return d.lengthSq() > 1e-8 ? new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.normalize()) : new THREE.Quaternion();
  }
  const c0 = ballAt(h.ball!, h.t1), c1 = ballAt(h.ball!, tMs);
  const mv = c1.clone().sub(c0).setY(0);
  const dist = mv.length();
  const axis = dist > 1e-6 ? new THREE.Vector3(mv.z, 0, -mv.x).normalize() : new THREE.Vector3(1, 0, 0);
  const base = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0.6, -0.8).normalize());
  return new THREE.Quaternion().setFromAxisAngle(axis, dist / BOWL_PROPS.r).multiply(base);
}
/** The bowling ball's three finger holes (on its local +Z side). */
function bowlingHoles(g: THREE.Group, r: number): void {
  const hole = cm('#0b0c10', 0.9);
  for (const [a, b, rr] of [[-0.2, 0.22, 0.13], [0.2, 0.22, 0.13], [0, -0.3, 0.16]] as const) {
    const d = new THREE.Vector3(a, b, 1).normalize();
    const o = new THREE.Mesh(new THREE.CircleGeometry(r * rr, 14), hole);
    o.position.copy(d.clone().multiplyScalar(r * 1.004));
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
    g.add(o);
  }
}
/** The pins' spots on the deck (lane frame: x across, z past the head pin), rows of 1-4. */
export function pinSpots(): { x: number; z: number; row: number }[] {
  const B = BOWL_PROPS, out: { x: number; z: number; row: number }[] = [];
  for (let row = 0; row < 4; row++) for (let j = 0; j <= row; j++) out.push({ x: (j - row / 2) * B.pin, z: row * B.row, row });
  return out;
}
/** A pin's scatter after the strike (deterministic): its offset (lane frame), its tip from upright (rad) and its fall's heading. */
export function pinScatter(i: number, strike: number, bx: number, tMs: number): { dx: number; dz: number; tip: number; head: number } {
  const p = pinSpots()[i];
  if (strike < 0) return { dx: 0, dz: 0, tip: 0, head: 0 };
  const t0 = strike + p.row * 45 + ((i * 37) % 23);
  if (tMs <= t0) return { dx: 0, dz: 0, tip: 0, head: 0 };
  const dt = (tMs - t0) / 1000;
  const rnd = (k: number) => { const x = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
  const side = p.x - bx * 0.3 + (rnd(1) - 0.5) * 0.25;
  const vx = Math.sign(side || 1) * (0.6 + 1.6 * rnd(2)), vz = 1.2 + 2.4 * rnd(3);
  const k = (1 - Math.exp(-dt * 3.2)) / 3.2;
  return { dx: vx * k, dz: vz * k, tip: Math.min(Math.PI / 2, dt * 9), head: Math.atan2(vx, vz) };
}
/** The lane (its frame: the origin on the foul line's middle, +Z down the lane): the boards, the gutters, the foul line, the arrows, the pins on their deck. */
function bowlingLaneObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_bowling_lane';
  const B = BOWL_PROPS;
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.receiveShadow = true; g.add(o); return o; };
  add(new THREE.BoxGeometry(B.laneW, 0.006, B.len), cm('#d9b77e', 0.35), 0, 0.003, B.len / 2);
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(B.gutter, 0.004, B.len), cm('#5c5f66', 0.5, 0.3), sx * (B.laneW / 2 + B.gutter / 2), 0.001, B.len / 2);
    add(new THREE.BoxGeometry(0.06, 0.08, B.len + 1.2), cm('#3c3f47', 0.6), sx * (B.laneW / 2 + B.gutter + 0.03), 0.04, B.len / 2 - 0.6);
  }
  add(new THREE.BoxGeometry(B.laneW + 2 * B.gutter, 0.008, 0.02), cm('#1c1c1f', 0.6), 0, 0.004, 0);
  // the aiming arrows, 4.6 m down
  for (let i = -3; i <= 3; i++) {
    const tri = add(new THREE.CircleGeometry(0.035, 3), cm('#6b3f22', 0.5), i * 0.127, 0.0068, 4.6 + Math.abs(i) * 0.15);
    tri.rotation.x = -Math.PI / 2; tri.rotation.z = Math.PI / 2;
  }
  const white = cm('#f6f4ee', 0.35), red = cm('#c6302b', 0.4);
  const prof: THREE.Vector2[] = [[0.026, 0], [0.05, 0.05], [0.06, 0.115], [0.05, 0.19], [0.022, 0.255], [0.019, 0.28], [0.03, 0.325], [0.032, 0.35], [0.022, 0.375], [0, 0.38]].map(([r, y]) => new THREE.Vector2(r, y));
  pinSpots().forEach((p, i) => {
    const pin = new THREE.Group();
    pin.name = `pin${i}`;
    const body = new THREE.Mesh(new THREE.LatheGeometry(prof, 16), white);
    body.castShadow = true;
    pin.add(body);
    for (const y of [0.24, 0.265]) { const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0215, 0.0215, 0.008, 14), red); band.position.y = y; pin.add(band); }
    pin.position.set(p.x, 0.006, B.pinsAt + p.z);
    g.add(pin);
  });
  // the pit behind the deck
  add(new THREE.BoxGeometry(B.laneW + 2 * B.gutter + 0.2, 0.9, 0.08), cm('#18191d', 0.9), 0, 0.45, B.len + 0.1);
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
function bowlingLanePose(obj: THREE.Group, b: NonNullable<SeatLike['bowl']>, tMs: number): void {
  const B = BOWL_PROPS;
  pinSpots().forEach((p, i) => {
    const pin = obj.getObjectByName(`pin${i}`);
    if (!pin) return;
    const s = pinScatter(i, b.strike, b.bx, tMs);
    pin.position.set(p.x + s.dx, 0.006, B.pinsAt + p.z + s.dz);
    pin.rotation.set(0, 0, 0);
    if (s.tip > 0) { pin.rotateY(s.head); pin.rotateX(s.tip); pin.position.y = 0.006 + 0.05 * Math.sin(s.tip); }
  });
}
/** The climbing rope: hanging straight from out of the frame (ROPE_PROPS.top) to a coil on the floor. */
function ropeObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_rope';
  const R = ROPE_PROPS;
  const m = cm('#b99a62', 0.85);
  const rope = new THREE.Mesh(new THREE.CylinderGeometry(R.r, R.r, R.top - 0.03, 10), m);
  rope.position.set(0, 0.03 + (R.top - 0.03) / 2, 0); rope.castShadow = true; g.add(rope);
  const coil = new THREE.Mesh(new THREE.TorusGeometry(0.11, R.r, 8, 24), m);
  coil.rotation.x = Math.PI / 2; coil.position.set(0.09, R.r, 0.02); g.add(coil);
  const mount = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 0.3), cm('#55585e', 0.5, 0.4));
  mount.position.set(0, R.top, 0); g.add(mount);
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

// ---------- a tightrope and a catwalk (walkstyle.ts, docs/walkstyle.md) ----------
/** The tightrope (TIGHTROPE): two boxed platforms with a ladder-less front, a steel wire between two posts, guy lines. */
function tightropeObject(seat: SeatLike): THREE.Group {
  const T = TIGHTROPE, len = seat.len ?? T.len;
  const g = new THREE.Group();
  g.name = 'seat_tightrope';
  const wood = cm('#8a6f55', 0.75), dark = cm('#4a4f57', 0.45, 0.5), wire = cm('#c9ccd2', 0.3, 0.8);
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o);
    return o;
  };
  for (const zc of [T.z0 - T.plat.d / 2, T.z0 + len + T.plat.d / 2]) {
    box(T.plat.w, 0.04, T.plat.d, 0, T.h - 0.02, zc, wood);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.05, T.h - 0.04, 0.05, sx * (T.plat.w / 2 - 0.04), (T.h - 0.04) / 2, zc + sz * (T.plat.d / 2 - 0.04), dark);
  }
  // the wire (its top at h) and the posts at its ends, a little out from the platforms' edges
  const w0 = T.z0 - 0.04, w1 = T.z0 + len + 0.04;
  const line = new THREE.Mesh(new THREE.CylinderGeometry(T.r, T.r, w1 - w0, 8), wire);
  line.rotation.x = Math.PI / 2; line.position.set(0, T.h - T.r * 0.2, (w0 + w1) / 2); line.castShadow = true; g.add(line);
  // at each end a pair of posts either side of the wire (clear of the walker's feet) joined by a crossbar under it,
  // a guy line from each post's top down to the floor beyond the platform
  for (const [z, d] of [[w0, -1], [w1, 1]] as const) {
    box(0.64, 0.035, 0.04, 0, T.h - 0.03, z, dark);
    for (const sx of [-1, 1]) {
      const post = box(0.045, T.h + T.post, 0.045, sx * 0.32, (T.h + T.post) / 2, z, dark);
      post.name = 'tightrope_post';
      const top = new THREE.Vector3(sx * 0.32, T.h + T.post - 0.03, z), foot = new THREE.Vector3(sx * 0.5, 0, z + d * (T.plat.d + 0.55));
      const gl = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, top.distanceTo(foot), 6), wire);
      gl.position.copy(top).add(foot).multiplyScalar(0.5);
      gl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), foot.clone().sub(top).normalize());
      g.add(gl);
    }
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
/** The catwalk (CATWALK): a pale strip with dark edges, small lights along both edges, a backdrop panel behind the start. */
function catwalkObject(seat: SeatLike): THREE.Group {
  const C = CATWALK;
  const g = new THREE.Group();
  g.name = 'seat_catwalk';
  const strip = new THREE.Mesh(new THREE.BoxGeometry(C.w, C.h, C.len), cm('#e9e4dc', 0.35, 0.05));
  strip.position.set(0, C.h / 2, C.z0 + C.len / 2); strip.receiveShadow = true; g.add(strip);
  const edgeM = cm('#26262b', 0.5), lightM = cm('#fff2c4', 0.3, 0, { emissive: '#ffe08a', emissiveIntensity: 0.8 });
  for (const sx of [-1, 1]) {
    const e = new THREE.Mesh(new THREE.BoxGeometry(0.06, C.h + 0.02, C.len), edgeM);
    e.position.set(sx * (C.w / 2 + 0.03), (C.h + 0.02) / 2, C.z0 + C.len / 2); g.add(e);
    for (let z = C.z0 + 0.3; z < C.z0 + C.len; z += 0.6) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), lightM);
      l.position.set(sx * (C.w / 2 + 0.03), C.h + 0.03, z); g.add(l);
    }
  }
  const back = new THREE.Mesh(new THREE.BoxGeometry(C.w + 1.2, 2.4, 0.06), cm('#3b3550', 0.6));
  back.position.set(0, 1.2, C.z0 - 0.05); back.receiveShadow = true; g.add(back);
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

// ---------- laces and binoculars (mlb.ts, docs/mlb.md) ----------
/**
 * The record of clip.held 'laces' / 'binoculars' (kind 'mlb'): per sample [tMs, then points x, y, z (world)], linear
 * between the samples (jacketAt). Laces: two strands of 12 points each (the left strand first) from the top eyelets of
 * the shoe, drawn as thin tubes; binoculars: the frame's centre (between the barrels' middles), the centre + its
 * forward (the barrels' axis, toward the objectives) and the centre + its up.
 */
export interface MlbPropLike { path: readonly (readonly number[])[] }
/** The laces' colour and radius; the binoculars' barrels (half spacing, radius, length), mirrored from mlb.ts BINO_GEO. */
export const MLB_PROPS = {
  lace: '#e2492f', laceR: 0.0035, half: 0.034, r: 0.021, len: 0.12,
  /** The camera (mlb.ts CAM_GEO): the body, the lens, the grip, the shutter, the eyecup; the strap's length and radius. */
  cam: { w: 0.135, h: 0.095, d: 0.075, lensR: 0.034, lensL: 0.085, lensY: -0.006, grip: { x: -0.0515, w: 0.033, z: 0.055, d: 0.035 }, shutter: [-0.05, 0.05, 0.058] as const, eyecup: [0.0, 0.036, -0.046] as const, strap: 0.44, strapR: 0.006 },
  /** The swaddled baby (mlb.ts BABY_GEO): the head, the swaddle's ellipsoid. */
  baby: { head: { z: -0.215, r: 0.064 }, body: { z: 0.07, rx: 0.088, ry: 0.078, rz: 0.2 }, cloth: '#bcd4ea', skin: '#f3c2b0' },
  /** The game controller (table.ts GAME.pad). */
  pad: { w: 0.15, t: 0.028, d: 0.062, grip: { x: 0.052, y: -0.014, z: -0.034, r: 0.023, l: 0.045 }, stick: { x: 0.03, y: 0.019, z: 0.004 } },
  /** The TV and its stand in front of the sofa (table.ts GAME.tv), the sofa. */
  tv: { z: 1.75, y: 0.9, w: 0.98, h: 0.56, stand: 0.46 }, sofa: { w: 1.7, back: 0.34, depth: 0.62, front: 0.22 },
  /** The hula hoop (mlb.ts HOOP_GEO): the radius, the tube, its 8 striped segments' colours. */
  hoop: { R: 0.5, tube: 0.013, colors: ['#e8407a', '#f5d547', '#3fb6e8', '#f5d547'] },
} as const;
/** A controller's grip point for a hand (the palm on it; world), from the clip's held record at a time. */
export function gamepadGrip(M: MlbPropLike, tMs: number, s: 'l' | 'r'): THREE.Vector3 {
  const P = jacketAt(M as JacketLike, tMs);
  const c = P[0], f = P[1].clone().sub(c).normalize(), u0 = P[2].clone().sub(c), u = u0.addScaledVector(f, -u0.dot(f)).normalize(), x = new THREE.Vector3().crossVectors(u, f).normalize();
  const k = s === 'l' ? 1 : -1;
  return c.clone().addScaledVector(x, k * 0.068).addScaledVector(u, -0.022).addScaledVector(f, -0.036);
}
/** The video-game set: a sofa (the seat at the chair's height and front edge, a back and arms) and a TV on a low stand in front, its screen lit. */
function gamingObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = 'seat_gaming';
  const S = MLB_PROPS.sofa, T = MLB_PROPS.tv;
  const fab = cm('#6d7d8e', 0.9), fab2 = cm('#5d6c7c', 0.9), legM = cm('#3a2f26', 0.6), dark = cm('#1b1d21', 0.5);
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, rx = 0) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.rotation.x = rx; o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  const h = seat.h, zc = S.front - S.depth / 2;
  box(S.w, h - 0.14, S.depth + 0.1, 0, 0.06 + (h - 0.14) / 2, zc - 0.05, fab2);
  for (const sx of [-0.25, 0.25]) box(S.w / 2 - 0.02, 0.12, S.depth, sx * S.w, h - 0.06, zc, fab);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.04, 0.06, 0.04, sx * (S.w / 2 - 0.06), 0.03, zc - 0.05 + sz * (S.depth / 2), legM);
  const back = box(S.w, 0.46, 0.16, 0, h + 0.18, zc - S.depth / 2 - 0.02, fab, -0.16);
  void back;
  // the TV on a low stand (a see-through cut-away from behind: the screen's back is not drawn)
  box(1.2, T.stand, 0.4, 0, T.stand / 2, T.z, cm('#4a3c30', 0.6));
  box(0.24, 0.02, 0.18, 0, T.stand + 0.01, T.z + 0.02, dark);
  box(0.05, T.y - T.h / 2 - T.stand - 0.01, 0.04, 0, T.stand + (T.y - T.h / 2 - T.stand) / 2, T.z + 0.03, dark);
  box(T.w + 0.03, T.h + 0.03, 0.035, 0, T.y, T.z + 0.03, dark);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(T.w, T.h), cm('#7fb6e0', 0.3, 0, { emissive: '#3c79b0', emissiveIntensity: 0.6 }));
  scr.position.set(0, T.y, T.z + 0.03 - 0.0185); scr.rotation.y = Math.PI; g.add(scr);
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
/** The camera: the body, the prism hump, the grip, the lens with its zoom ring and mark, the shutter, the eyecup, the lit back screen; the strap's segments (posed in mlbPose). */
function cameraObject(g: THREE.Group): void {
  const C = MLB_PROPS.cam;
  const body = cm('#24272b', 0.5), rub = cm('#121416', 0.85), glass = cm('#4f6f92', 0.15, 0.4);
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.castShadow = true; g.add(o); return o; };
  const cyl = (r0: number, r1: number, l: number, x: number, y: number, z: number, m: THREE.Material, seg = 24) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, l, seg), m); o.rotation.x = Math.PI / 2; o.position.set(x, y, z); o.castShadow = true; g.add(o); return o; };
  box(C.w, C.h, C.d, 0, 0, 0, body);
  box(0.052, 0.026, 0.05, 0, C.h / 2 + 0.012, -0.004, body);
  box(C.grip.w, C.h * 0.96, C.grip.d, C.grip.x, -0.002, C.grip.z, rub);
  cyl(C.lensR, C.lensR * 0.96, C.lensL, 0, C.lensY, C.d / 2 + C.lensL / 2, body);
  const ring = cyl(C.lensR * 1.07, C.lensR * 1.07, 0.026, 0, C.lensY, C.d / 2 + C.lensL * 0.55, rub, 20);
  ring.name = 'zoom_ring';
  const lens = new THREE.Mesh(new THREE.CircleGeometry(C.lensR * 0.86, 22), glass);
  lens.position.set(0, C.lensY, C.d / 2 + C.lensL + 0.001); g.add(lens);
  const mark = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.004, 0.02), cm('#f2f2f2', 0.4));
  mark.name = 'zoom_mark'; g.add(mark);
  cyl(0.0065, 0.0065, 0.006, C.shutter[0], C.shutter[1], C.shutter[2], cm('#b9bec4', 0.3, 0.6), 14).rotation.set(0, 0, 0);
  box(0.03, 0.024, 0.014, C.eyecup[0], C.eyecup[1], C.eyecup[2] + 0.004, rub);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.072, 0.048), cm('#8fb4d8', 0.3, 0, { emissive: '#3b6a96', emissiveIntensity: 0.55 }));
  scr.position.set(0.012, -0.014, -C.d / 2 - 0.001); scr.rotation.y = Math.PI; g.add(scr);
  const sm = cm('#1a1c1f', 0.8);
  for (let i = 0; i < 4; i++) { const o = new THREE.Mesh(new THREE.CylinderGeometry(C.strapR, C.strapR, 1, 6), sm); o.name = `strap_${i}`; o.frustumCulled = false; g.add(o); }
}
/** The swaddled baby: the swaddle, a hood round the back of the head, the head and the face's closed eyes. */
function babyObject(g: THREE.Group): void {
  const Bb = MLB_PROPS.baby;
  const cloth = cm(Bb.cloth, 0.85), skin = cm(Bb.skin, 0.7);
  const sw = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), cloth);
  sw.scale.set(Bb.body.rx, Bb.body.ry, Bb.body.rz); sw.position.set(0, 0, Bb.body.z); sw.castShadow = true; g.add(sw);
  // the swaddle's wrap: a fold across it
  const fold = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 6, 24, Math.PI), cm('#a7c3de', 0.85));
  fold.scale.set(Bb.body.rx * 1.01, Bb.body.ry * 1.01, Bb.body.rx); fold.rotation.set(0, 0, 0); fold.position.set(0, 0, Bb.body.z - 0.05); g.add(fold);
  // (the hood round the back of the head only: the face and the crown show)
  const hood = new THREE.Mesh(new THREE.SphereGeometry(Bb.head.r * 1.12, 20, 14, 0, Math.PI * 2, Math.PI * 0.42, Math.PI * 0.58), cloth);
  hood.position.set(0, -Bb.head.r * 0.05, Bb.head.z - Bb.head.r * 0.05); hood.castShadow = true; g.add(hood);
  const hd = new THREE.Mesh(new THREE.SphereGeometry(Bb.head.r, 20, 14), skin);
  hd.position.set(0, Bb.head.r * 0.12, Bb.head.z); hd.castShadow = true; g.add(hd);
  for (const sx of [-1, 1]) {
    const e = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.0025, 0.003), cm('#5a4032', 0.8));
    e.position.set(sx * 0.02, Bb.head.r * 1.1, Bb.head.z - 0.012); e.rotation.x = Math.PI / 2; g.add(e);
  }
}
/** The game controller (table.ts GAME.pad): the body, the two grips, the sticks (posed in mlbPose), the D-pad and the face buttons. */
function gamepadObject(g: THREE.Group): void {
  const D = MLB_PROPS.pad;
  const body = cm('#2b2e35', 0.55), dark = cm('#17191d', 0.7);
  const b = new THREE.Mesh(new THREE.BoxGeometry(D.w - 0.04, D.t, D.d), body); b.castShadow = true; g.add(b);
  for (const sx of [-1, 1]) {
    const gr = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), body);
    gr.scale.set(D.grip.r, D.grip.r * 0.95, D.grip.l); gr.position.set(sx * D.grip.x, D.grip.y, D.grip.z); gr.rotation.y = sx * 0.28; gr.castShadow = true; g.add(gr);
    const sh = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.01, 0.012), dark); sh.position.set(sx * 0.045, 0.004, D.d / 2 + 0.003); g.add(sh);
    const st = new THREE.Group(); st.name = `stick_${sx > 0 ? 'l' : 'r'}`; st.position.set(sx * D.stick.x, D.t / 2, D.stick.z);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.005, 0.012, 10), dark); stem.position.y = 0.006; st.add(stem);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.0105, 0.005, 16), dark); cap.position.y = 0.013; st.add(cap);
    g.add(st);
  }
  // the D-pad on the left, the face buttons on the right
  const dp = cm('#3d4048', 0.6);
  for (const [w, d] of [[0.02, 0.006], [0.006, 0.02]]) { const o = new THREE.Mesh(new THREE.BoxGeometry(w, 0.004, d), dp); o.position.set(0.05, D.t / 2 + 0.002, 0.012); g.add(o); }
  const cols = ['#3fae5a', '#d8483f', '#3f7fd8', '#e2c23c'];
  [[0, -0.009], [0.009, 0], [-0.009, 0], [0, 0.009]].forEach(([dx, dz], i) => { const o = new THREE.Mesh(new THREE.SphereGeometry(0.0042, 10, 8), cm(cols[i], 0.4)); o.position.set(-0.05 + dx, D.t / 2 + 0.002, 0.012 + dz); g.add(o); });
}
/** The hula hoop: a ring of 8 striped arcs lying in the frame's x-z plane (its normal the frame's up), so its own turn shows. */
function hulaHoopObject(g: THREE.Group): void {
  const H = MLB_PROPS.hoop;
  const ring = new THREE.Group();
  ring.rotation.x = -Math.PI / 2;
  for (let i = 0; i < 8; i++) {
    const o = new THREE.Mesh(new THREE.TorusGeometry(H.R, H.tube, 8, 24, Math.PI / 4), cm(H.colors[i % H.colors.length], 0.5));
    o.rotation.z = (i * Math.PI) / 4; o.castShadow = true; o.frustumCulled = false;
    ring.add(o);
  }
  g.add(ring);
}
function mlbObject(h: HeldLike, g: THREE.Group): void {
  // (the whiteboard, the marker, the baton and stand, the magician's props: performprops.ts, docs/perform.md)
  if (PERFORM_OBJECTS.has(h.object)) { performObject(h, g); return; }
  // (the vanity, the hand mirror, the lipstick / mascara / brush: selfcareprops.ts, docs/selfcare.md)
  if (SELFCARE_OBJECTS.has(h.object)) { selfcareObject(h, g); return; }
  if (h.object === 'hoop') { hulaHoopObject(g); return; }
  if (h.object === 'gamepad') { gamepadObject(g); return; }
  if (h.object === 'camera') { cameraObject(g); return; }
  if (h.object === 'baby') { babyObject(g); return; }
  if (h.object === 'laces') {
    const m = cm(MLB_PROPS.lace, 0.7);
    for (let i = 0; i < 22; i++) {
      const o = new THREE.Mesh(new THREE.CylinderGeometry(MLB_PROPS.laceR, MLB_PROPS.laceR, 1, 6), m);
      o.name = `lace_${i}`; o.castShadow = true; o.frustumCulled = false;
      g.add(o);
    }
    return;
  }
  // binoculars: two barrels (wider at the objectives), the eyepieces, the hinge bridge and the focus wheel; +Z forward
  const body = cm('#22262a', 0.55), rub = cm('#111315', 0.8), glass = cm('#5f7fa0', 0.2, 0.3);
  const { half, r, len } = MLB_PROPS;
  for (const sx of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.12, r * 0.92, len, 18), body);
    b.rotation.x = Math.PI / 2; b.position.set(sx * half, 0, 0); b.castShadow = true; g.add(b);
    const e = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.72, r * 0.72, 0.025, 14), rub);
    e.rotation.x = Math.PI / 2; e.position.set(sx * half, 0, -len / 2 - 0.0125); g.add(e);
    const l = new THREE.Mesh(new THREE.CircleGeometry(r * 1.05, 16), glass);
    l.position.set(sx * half, 0, len / 2 + 0.001); g.add(l);
  }
  const br = new THREE.Mesh(new THREE.BoxGeometry(2 * half - r, 0.012, len * 0.55), body);
  br.position.set(0, 0.004, -0.01); g.add(br);
  const w = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.016, 14), cm('#3a3f44', 0.4, 0.3));
  w.rotation.z = Math.PI / 2; w.position.set(0, 0.014, -len * 0.22); g.add(w);
}
function mlbPose(o: THREE.Group, h: HeldLike, M: MlbPropLike, tMs: number, dx: number, dz: number): void {
  o.visible = true;
  if (PERFORM_OBJECTS.has(h.object)) { performPose(o, h, M, tMs, dx, dz); return; }
  if (SELFCARE_OBJECTS.has(h.object)) { selfcarePose(o, h, M, tMs, dx, dz); return; }
  const P = jacketAt(M as JacketLike, tMs);
  const d = new THREE.Vector3(dx, 0, dz);
  if (h.object === 'laces') {
    o.position.set(0, 0, 0); o.rotation.set(0, 0, 0);
    const n = P.length / 2;
    for (let s = 0; s < 2; s++) for (let i = 0; i < n - 1; i++) {
      const seg = o.getObjectByName(`lace_${s * (n - 1) + i}`);
      if (!seg) continue;
      const a = P[s * n + i].clone().add(d), b = P[s * n + i + 1].clone().add(d);
      const L = Math.max(1e-4, a.distanceTo(b));
      seg.position.copy(a).lerp(b, 0.5);
      seg.scale.set(1, L + MLB_PROPS.laceR, 1);
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    }
    return;
  }
  if (P.length < 3) return;
  const c = P[0], f = P[1].clone().sub(c).normalize(), u0 = P[2].clone().sub(c);
  const u = u0.addScaledVector(f, -u0.dot(f)).normalize();
  const x = new THREE.Vector3().crossVectors(u, f).normalize();
  o.position.copy(c).add(d);
  o.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, u, f));
  if (h.object === 'camera' && P.length >= 6) cameraPose(o, P, c, x, u, f);
  if (h.object === 'gamepad' && P.length >= 5) {
    // the sticks tilted toward their recorded directions (pad frame)
    for (const [i, nm] of [[3, 'stick_l'], [4, 'stick_r']] as const) {
      const st = o.getObjectByName(nm);
      if (!st) continue;
      const d = P[i].clone().sub(c);
      const dl = new THREE.Vector3(d.dot(x), d.dot(u), d.dot(f)).normalize();
      st.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dl);
    }
  }
}
/** The camera's zoom mark (round the lens with the ring) and the strap (each side two segments from the lug to the neck, sagging with the slack). */
function cameraPose(o: THREE.Group, P: THREE.Vector3[], c: THREE.Vector3, x: THREE.Vector3, u: THREE.Vector3, f: THREE.Vector3): void {
  const C = MLB_PROPS.cam;
  const inv = o.quaternion.clone().invert();
  const loc = (w: THREE.Vector3) => w.clone().sub(c).applyQuaternion(inv);
  const m = P[3].clone().sub(c);
  const ml = new THREE.Vector3(m.dot(x), m.dot(u), m.dot(f));
  const mark = o.getObjectByName('zoom_mark');
  if (mark) {
    const r = C.lensR * 1.07 + 0.001;
    const a = Math.atan2(-ml.x, ml.y);
    mark.position.set(-Math.sin(a) * r, C.lensY + Math.cos(a) * r, C.d / 2 + C.lensL * 0.55);
    mark.rotation.set(0, 0, a);
  }
  const up = new THREE.Vector3(0, 1, 0);
  for (const [i, sx] of [[0, 1], [1, -1]] as const) {
    const a = c.clone().addScaledVector(x, sx * (C.w / 2 + 0.004)).addScaledVector(u, 0.03), b = P[4 + i];
    const sag = Math.max(0, C.strap - a.distanceTo(b)) * 0.55;
    const mid = a.clone().lerp(b, 0.5).addScaledVector(up, -sag);
    const segs: [THREE.Vector3, THREE.Vector3][] = [[a, mid], [mid, b]];
    segs.forEach(([p0, p1], q) => {
      const seg = o.getObjectByName(`strap_${i * 2 + q}`);
      if (!seg) return;
      const l0 = loc(p0), l1 = loc(p1);
      seg.position.copy(l0).lerp(l1, 0.5);
      seg.scale.set(1, Math.max(1e-4, l0.distanceTo(l1)), 1);
      seg.quaternion.setFromUnitVectors(up, l1.clone().sub(l0).normalize());
    });
  }
}

// ---------- a shopping cart, a stroller, a dog on a leash (stroll.ts, docs/stroll.md) ----------
/**
 * The pushed props and the dog (m), shared by the solve (stroll.ts puts the hands on them) and the renderer. A cart /
 * stroller frame: the origin on the floor under the handle bar's centre, +Z ahead (into the basket), +X its left, y up.
 * cart: the bar (height, half length, radius), the hands' spread from its centre and the palm's height over its axis,
 * the wire basket (from z0 to z1, its floor and its rim, its width at the back / front), the casters (wheel radius, the
 * rear and the front ones' spots; the front ones swivel), the picked item (a bottle: radius, height), the shelf beside
 * the aisle (length, depth, height, the shelves' heights). stroller: the bar, the hands, the rear / front wheels, the
 * bassinet, the canopy (its pivot across the bassinet, radius, the back edge's angle; the front edge's angle is
 * animated, deg from straight up toward +Z), the kerb strip (height, depth). dog (dog frame: the origin on the floor
 * under the standing body's centre, +Z the way it faces): the body's centre height and its radii, the hips (half
 * spread, drop under the centre, front / rear z), the legs' two segments, the trot's cycle length (m of travel) and
 * duty factor and the paw's lift, the neck's base, the neck / head sizes, the collar, the tail's root, the leash's length.
 */
export const STROLL_PROPS = {
  cart: { bar: { y: 1.0, half: 0.27, r: 0.016 }, grip: 0.19, gripUp: 0.03, basket: { z0: 0.1, z1: 0.92, yb: 0.56, yt: 0.98, w0: 0.54, w1: 0.5 }, wheel: { r: 0.06, rear: { x: 0.21, z: 0.17 }, front: { x: 0.19, z: 0.84 }, trail: 0.035 }, item: { r: 0.038, h: 0.22 }, shelf: { len: 2.6, depth: 0.42, h: 1.62, levels: [0.12, 0.5, 0.88, 1.26] } },
  stroller: { bar: { y: 1.02, half: 0.25, r: 0.019 }, grip: 0.17, gripUp: 0.034, rear: { r: 0.15, x: 0.27, z: 0.22 }, front: { r: 0.09, x: 0.22, z: 0.86 }, bass: { z0: 0.22, z1: 0.9, yb: 0.5, yt: 0.78, w: 0.4 }, canopy: { y: 0.78, z: 0.36, r: 0.3, back: -100 }, kerb: { h: 0.03, d: 0.1, len: 1.6 } },
  dog: { y: 0.44, body: { rx: 0.1, ry: 0.115, rz: 0.29 }, hip: { x: 0.075, y: -0.05, zf: 0.2, zr: -0.21 }, leg: [0.2, 0.21] as const, lambda: 0.8, duty: 0.55, lift: 0.06, neck: [0, 0.07, 0.25] as const, neckL: 0.2, headR: 0.075, snout: 0.12, collar: 0.05, tail: [0, 0.07, -0.29] as const, tailL: 0.26, leash: 1.6, color: '#b98a52' },
} as const;
export type StrollKind = 'cart' | 'stroller' | 'dog';
/**
 * A stroll prop's record (clip.held kind 'stroll'): its kind, per sample [tMs, points (x, y, z) x np, scalars...]
 * (world), the scenery's spots ([x, z, yaw deg, kind] world: a shelf, a kerb strip, a grass tuft). Cart: the bar's
 * centre, + its forward, + its up, the item's centre | the wheels' turn (deg), the front casters' swivel (deg, left,
 * right). Stroller: the bar's centre, + forward, + up | the rear / front wheels' turn (deg), the canopy's front edge
 * (deg). Dog: the floor under its body's centre, + its forward, the leash's loop in the hand | its travel (m: the trot's
 * phase), the trot's amplitude (0..1), the tail's wag (deg), the head's drop (deg, + down), the sit (0..1), the head's turn (deg).
 */
export interface StrollPropLike { /** (also the outdoor props: outdoor.ts / outdoorprops.ts, docs/outdoor.md; the craft's things in the hands: craft.ts / craftprops.ts, docs/craft.md) */ kind: StrollKind | OutdoorKind | CraftKind; path: readonly (readonly number[])[]; np: number; spots?: readonly (readonly number[])[] }
/** A stroll row at tMs: every column linear between the samples, held beyond the ends. */
export function strollRowAt(path: readonly (readonly number[])[], tMs: number): number[] {
  const n = path.length;
  if (!n) return [tMs];
  if (tMs <= path[0][0]) return [...path[0]];
  if (tMs >= path[n - 1][0]) return [...path[n - 1]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m][0] <= tMs) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], u = (tMs - a[0]) / Math.max(1e-6, b[0] - a[0]);
  return a.map((v, i) => v + ((b[i] ?? v) - v) * u);
}
const sv3 = (r: readonly number[], i: number) => new THREE.Vector3(r[1 + 3 * i], r[2 + 3 * i], r[3 + 3 * i]);
/** A pushed frame from a row (cart / stroller): the bar's centre, the axes (x left, u up, f forward), the floor origin's height under the bar. */
export interface PushFrame { o: THREE.Vector3; x: THREE.Vector3; u: THREE.Vector3; f: THREE.Vector3; barY: number }
export function pushFrameOf(kind: 'cart' | 'stroller', row: readonly number[]): PushFrame {
  const o = sv3(row, 0), f = sv3(row, 1).sub(o).normalize(), u0 = sv3(row, 2).sub(o);
  const u = u0.addScaledVector(f, -u0.dot(f)).normalize();
  return { o, f, u, x: new THREE.Vector3().crossVectors(u, f).normalize(), barY: STROLL_PROPS[kind].bar.y };
}
/** A frame point (x left, y up from the floor origin, z ahead) in the world. */
export function pushPoint(F: PushFrame, lx: number, ly: number, lz: number): THREE.Vector3 {
  return F.o.clone().addScaledVector(F.x, lx).addScaledVector(F.u, ly - F.barY).addScaledVector(F.f, lz);
}
/** The palm's spot on the bar for a hand (world): the hands' spread, the palm over the bar. */
export function pushGrip(kind: 'cart' | 'stroller', F: PushFrame, s: 'l' | 'r'): THREE.Vector3 {
  const P = STROLL_PROPS[kind];
  return pushPoint(F, (s === 'l' ? 1 : -1) * P.grip, P.bar.y + P.gripUp, 0);
}
/** The stroller canopy's front edge (frame point) at an angle (deg from straight up toward +Z), at x across. */
export function canopyEdge(a: number, lx = 0): [number, number, number] {
  const C = STROLL_PROPS.stroller.canopy, r = (a * Math.PI) / 180;
  return [lx, C.y + C.r * Math.cos(r), C.z + C.r * Math.sin(r)];
}
/** The dog's pose from a row: its body (centre, the quaternion: the heading, the sit's pitch), the hips, the paws (world, on the floor in stance), the knees, the collar, the head, the head's top, the nose, the tail's root. */
export interface DogPose { c: THREE.Vector3; q: THREE.Quaternion; yaw: number; hips: Record<DogLeg, THREE.Vector3>; paws: Record<DogLeg, THREE.Vector3>; knees: Record<DogLeg, THREE.Vector3>; neck: THREE.Vector3; collar: THREE.Vector3; head: THREE.Vector3; headQ: THREE.Quaternion; top: THREE.Vector3; nose: THREE.Vector3; tail: THREE.Vector3; tailTip: THREE.Vector3; stance: Record<DogLeg, boolean> }
export type DogLeg = 'lf' | 'rf' | 'lh' | 'rh';
const DOG_LEGS: DogLeg[] = ['lf', 'rf', 'lh', 'rh'];
export function dogPose(row: readonly number[]): DogPose {
  const D = STROLL_PROPS.dog;
  const g = sv3(row, 0), f0 = sv3(row, 1).sub(g); f0.y = 0; f0.normalize();
  const yaw = Math.atan2(f0.x, f0.z);
  const nS = 1 + 3 * 3;
  const dist = row[nS] ?? 0, amp = row[nS + 1] ?? 0, wag = row[nS + 2] ?? 0, drop = row[nS + 3] ?? 0, sit = row[nS + 4] ?? 0, hTurn = row[nS + 5] ?? 0;
  const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  // the sit pitches the body up about the front hips; the sniff tips it a little forward
  const pitch = -sit * 30 + Math.max(0, drop - 40) * 0.12;
  const qp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (pitch * Math.PI) / 180);
  const q = qy.clone().multiply(qp);
  const pivot = new THREE.Vector3(0, D.y + D.hip.y, D.hip.zf);
  const L = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).sub(pivot).applyQuaternion(qp).add(pivot).applyQuaternion(qy).add(g);
  const G = (x: number, z: number) => new THREE.Vector3(x, 0, z).applyQuaternion(qy).add(g);
  const c = L(0, D.y, 0);
  const hips = {} as Record<DogLeg, THREE.Vector3>, paws = {} as Record<DogLeg, THREE.Vector3>, knees = {} as Record<DogLeg, THREE.Vector3>, stance = {} as Record<DogLeg, boolean>;
  const A = Math.max(0, Math.min(1, amp)) * D.duty * D.lambda;
  for (const leg of DOG_LEGS) {
    const sx = leg[0] === 'l' ? 1 : -1, front = leg[1] === 'f';
    const hz = front ? D.hip.zf : D.hip.zr;
    hips[leg] = L(sx * D.hip.x, D.y + D.hip.y, hz);
    // the diagonal pairs (lf + rh, rf + lh) half a cycle apart
    const off = leg === 'lf' || leg === 'rh' ? 0 : 0.5;
    let u = dist / D.lambda + off; u -= Math.floor(u);
    let dz: number, y: number;
    if (u < D.duty) { dz = A * (0.5 - u / D.duty); y = 0; stance[leg] = true; } else { const w = (u - D.duty) / (1 - D.duty); dz = A * (-0.5 + w * w * (3 - 2 * w)); y = D.lift * Math.min(1, amp * 1.5) * Math.sin(Math.PI * w); stance[leg] = false; }
    const sitZ = !front ? sit * 0.16 : 0;
    const p = G(sx * (D.hip.x + 0.005), hz + dz + sitZ);
    p.y = y;
    paws[leg] = p;
    // the knee: in the leg's plane, the front legs' elbow bending back, the hind legs' hock back
    const hp0 = hips[leg], d = p.clone().sub(hp0), len = d.length();
    const [a, b] = D.leg, Lc = Math.min(len, a + b - 1e-4);
    const ca = Math.max(-1, Math.min(1, (a * a + Lc * Lc - b * b) / (2 * a * Lc)));
    const back = new THREE.Vector3(0, 0, -1).applyQuaternion(qy);
    const dn = d.clone().normalize();
    const perp = back.clone().addScaledVector(dn, -back.dot(dn)).normalize();
    knees[leg] = hp0.clone().addScaledVector(dn, a * ca).addScaledVector(perp, a * Math.sqrt(1 - ca * ca) * (front ? 0.6 : 1));
  }
  const neck = L(D.neck[0], D.y + D.neck[1], D.neck[2]);
  // the neck up and forward (35 deg from straight up), further forward and down as the head drops; the head turns about the neck
  const th = ((35 + drop) * Math.PI) / 180, ty = (hTurn * Math.PI) / 180;
  const nd = new THREE.Vector3(Math.sin(ty) * Math.sin(th), Math.cos(th), Math.cos(ty) * Math.sin(th)).applyQuaternion(q);
  const head = neck.clone().addScaledVector(nd, D.neckL);
  const sp = (Math.min(drop, 70) * Math.PI) / 180;
  const headQ = q.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(sp, ty, 0, 'YXZ')));
  const top = head.clone().add(new THREE.Vector3(0, D.headR * 0.9, -0.01).applyQuaternion(headQ));
  const nose = head.clone().add(new THREE.Vector3(0, -0.01, D.snout + D.headR * 0.6).applyQuaternion(headQ));
  const collar = neck.clone().addScaledVector(nd, D.collar);
  const tail = L(D.tail[0], D.y + D.tail[1], D.tail[2]);
  const wr = (wag * Math.PI) / 180;
  const tailTip = tail.clone().add(new THREE.Vector3(Math.sin(wr) * 0.7, 0.55 - sit * 0.5, -Math.cos(wr) * 0.7).normalize().multiplyScalar(D.tailL).applyQuaternion(q));
  return { c, q, yaw: (yaw * 180) / Math.PI, hips, paws, knees, neck, collar, head, headQ, top, nose, tail, tailTip, stance };
}
/** The leash from the hand's loop to the collar: a sagging curve (a parabola whose length is about the leash's), `n` + 1 points; taut (straight) when the span reaches the length. */
export function leashPoints(h: THREE.Vector3, c: THREE.Vector3, len: number = STROLL_PROPS.dog.leash, n = 12): THREE.Vector3[] {
  const d = h.distanceTo(c);
  const sag = d < len ? Math.sqrt((3 * d * (len - d)) / 8) : 0;
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const p = h.clone().lerp(c, u);
    // (the low point never under the floor)
    p.y = Math.max(0.01, p.y - 4 * sag * u * (1 - u));
    out.push(p);
  }
  return out;
}
/** A cylinder segment (unit height along +Y) set between two points. */
function strollSeg(o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  const L = Math.max(1e-4, a.distanceTo(b));
  o.position.copy(a).lerp(b, 0.5);
  o.scale.set(1, L, 1);
  o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
}
const sRod = (g: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material, seg = 8) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, seg), m); strollSeg(o, a, b); o.castShadow = true; g.add(o); return o; };
/** A caster / wheel (its axle along X at the origin) whose 'spin' child turns about X. */
function strollWheel(name: string, r: number, w: number, tyre: THREE.Material, hub: THREE.Material): THREE.Group {
  const g = new THREE.Group(); g.name = name;
  const spin = new THREE.Group(); spin.name = `${name}_spin`; g.add(spin);
  const t = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 20), tyre); t.rotation.z = Math.PI / 2; t.castShadow = true; spin.add(t);
  const h = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.45, r * 0.45, w + 0.004, 12), hub); h.rotation.z = Math.PI / 2; spin.add(h);
  // two spokes: the turn shows
  for (const a of [0, Math.PI / 2]) { const s = new THREE.Mesh(new THREE.BoxGeometry(w + 0.006, r * 1.7, r * 0.18), hub); s.rotation.x = a; spin.add(s); }
  return g;
}
const v3s = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
/** The cart (frame: the floor under the bar's centre): a wire basket (posts, rails and see-through mesh panels), the red handle bar, the chassis, a bottom tray, the four casters (the front ones on swivel forks); the picked item (a bottle, its own child 'item' posed in the world). */
function cartObject(g: THREE.Group): void {
  const C = STROLL_PROPS.cart, B = C.basket, W = C.wheel;
  const body = new THREE.Group(); body.name = 'push_body'; g.add(body);
  const wire = cm('#b8bec4', 0.35, 0.75), red = cm('#c8352d', 0.5), dark = cm('#2a2c2f', 0.8), hub = cm('#8d939a', 0.4, 0.5);
  const panel = cm('#c9ced3', 0.4, 0.5, { transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false });
  const hw = (z: number) => (B.w0 + (B.w1 - B.w0) * (z - B.z0) / (B.z1 - B.z0)) / 2;
  const corners = (y: number, z: number) => [v3s(hw(z), y, z), v3s(-hw(z), y, z)];
  // the rim and the floor rails, the corner posts, mid rails
  for (const y of [B.yb, (B.yb + B.yt) / 2, B.yt]) {
    const [a0, b0] = corners(y, B.z0), [a1, b1] = corners(y, B.z1);
    for (const [p, q] of [[a0, a1], [b0, b1], [a0, b0], [a1, b1]] as const) sRod(body, p, q, y === B.yt ? 0.007 : 0.004, wire, 6);
  }
  for (const z of [B.z0, B.z1]) for (const sx of [1, -1]) sRod(body, v3s(sx * hw(z), B.yb, z), v3s(sx * hw(z), B.yt, z), 0.006, wire, 6);
  for (let i = 1; i < 6; i++) { const z = B.z0 + ((B.z1 - B.z0) * i) / 6; for (const sx of [1, -1]) sRod(body, v3s(sx * hw(z), B.yb, z), v3s(sx * hw(z), B.yt, z), 0.0025, wire, 4); }
  // the see-through mesh panels (sides, front, back, floor)
  const zc = (B.z0 + B.z1) / 2, L = B.z1 - B.z0, H = B.yt - B.yb;
  for (const sx of [1, -1]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(L, H), panel); p.rotation.y = Math.PI / 2; p.position.set(sx * (B.w0 + B.w1) / 4, (B.yb + B.yt) / 2, zc); body.add(p); }
  for (const z of [B.z0, B.z1]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(2 * hw(z), H), panel); p.position.set(0, (B.yb + B.yt) / 2, z); body.add(p); }
  const fl = new THREE.Mesh(new THREE.PlaneGeometry((B.w0 + B.w1) / 2, L), panel); fl.rotation.x = -Math.PI / 2; fl.position.set(0, B.yb, zc); body.add(fl);
  // the handle bar (red grip over a steel bar) on two arms from the basket's back posts
  sRod(body, v3s(C.bar.half, C.bar.y, 0), v3s(-C.bar.half, C.bar.y, 0), C.bar.r, red, 14);
  for (const sx of [1, -1]) sRod(body, v3s(sx * (C.bar.half - 0.01), C.bar.y, 0), v3s(sx * hw(B.z0), B.yt - 0.03, B.z0), 0.009, wire, 8);
  // the chassis: two side rails from the back down to the front casters, a bottom tray
  for (const sx of [1, -1]) {
    sRod(body, v3s(sx * hw(B.z0), B.yb, B.z0), v3s(sx * W.rear.x, 0.16, W.rear.z), 0.011, wire, 8);
    sRod(body, v3s(sx * W.rear.x, 0.16, W.rear.z), v3s(sx * W.front.x, 0.14, W.front.z), 0.011, wire, 8);
    sRod(body, v3s(sx * hw(B.z1), B.yb, B.z1 - 0.02), v3s(sx * W.front.x, 0.14, W.front.z), 0.009, wire, 8);
  }
  const tray = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.6), panel); tray.rotation.x = -Math.PI / 2; tray.position.set(0, 0.2, 0.5); body.add(tray);
  // the casters: the rear ones fixed, the front ones in swivel forks ('caster_l' / 'caster_r'), each wheel's 'spin'
  for (const [nm, x, z, swivel] of [['rl', W.rear.x, W.rear.z, false], ['rr', -W.rear.x, W.rear.z, false], ['fl', W.front.x, W.front.z, true], ['fr', -W.front.x, W.front.z, true]] as const) {
    const fork = new THREE.Group(); fork.name = swivel ? `caster_${nm[1]}` : `fixed_${nm}`; fork.position.set(x, 0.14, z); body.add(fork);
    const wl = strollWheel(`wheel_${nm}`, W.r, 0.03, dark, hub);
    wl.position.set(0, W.r - 0.14, swivel ? -W.trail : 0); fork.add(wl);
    for (const sx of [1, -1]) sRod(fork, v3s(sx * 0.02, 0, 0), v3s(sx * 0.02, W.r - 0.14, swivel ? -W.trail : 0), 0.004, wire, 4);
  }
  // the picked item: a bottle of juice (body, shoulder, cap, a label)
  const item = new THREE.Group(); item.name = 'item'; g.add(item);
  const I = C.item;
  const bt = new THREE.Mesh(new THREE.CylinderGeometry(I.r, I.r, I.h * 0.72, 16), cm('#f0a32a', 0.35)); bt.position.y = -I.h * 0.14; bt.castShadow = true; item.add(bt);
  const lab = new THREE.Mesh(new THREE.CylinderGeometry(I.r + 0.001, I.r + 0.001, I.h * 0.3, 16), cm('#2f7d4a', 0.6)); lab.position.y = -I.h * 0.16; item.add(lab);
  const sh = new THREE.Mesh(new THREE.CylinderGeometry(I.r * 0.4, I.r, I.h * 0.18, 16), cm('#f0a32a', 0.35)); sh.position.y = I.h * 0.31; item.add(sh);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(I.r * 0.42, I.r * 0.42, I.h * 0.08, 12), cm('#e8e8e8', 0.5)); cap.position.y = I.h * 0.45; item.add(cap);
}
/** The stroller (frame: the floor under the bar's centre): the frame tubes, the foam bar, the bassinet with a baby in it, the canopy ('canopy': turned about its pivot), the rear and front wheels ('spin'), a basket under. */
function strollerObject(g: THREE.Group): void {
  const S = STROLL_PROPS.stroller, Bs = S.bass, Cn = S.canopy;
  const body = new THREE.Group(); body.name = 'push_body'; g.add(body);
  const tube = cm('#3a3d42', 0.4, 0.6), foam = cm('#1d1f22', 0.85), fab = cm('#3f6f8f', 0.8), fab2 = cm('#355f7c', 0.85), tyre = cm('#1c1d1f', 0.85), hub = cm('#a7adb3', 0.4, 0.5), lining = cm('#e9e2d4', 0.9);
  sRod(body, v3s(S.bar.half, S.bar.y, 0), v3s(-S.bar.half, S.bar.y, 0), S.bar.r, foam, 14);
  for (const sx of [1, -1]) {
    // the push arms from the bar down to the rear axle, the front leg to the front wheel, a cross brace
    sRod(body, v3s(sx * S.bar.half, S.bar.y, 0), v3s(sx * S.rear.x * 0.92, S.rear.r, S.rear.z), 0.012, tube, 10);
    sRod(body, v3s(sx * Bs.w / 2, Bs.yb - 0.04, 0.4), v3s(sx * S.front.x, S.front.r + 0.05, S.front.z - 0.02), 0.011, tube, 10);
    sRod(body, v3s(sx * S.front.x, S.front.r + 0.05, S.front.z - 0.02), v3s(sx * S.front.x, S.front.r, S.front.z), 0.009, tube, 8);
  }
  sRod(body, v3s(S.rear.x, S.rear.r, S.rear.z), v3s(-S.rear.x, S.rear.r, S.rear.z), 0.009, tube, 8);
  // the bassinet: a rounded tub, its lining, a little baby (the head at the bar's end under the canopy)
  const tub = new THREE.Mesh(new THREE.BoxGeometry(Bs.w, Bs.yt - Bs.yb, Bs.z1 - Bs.z0), fab); tub.position.set(0, (Bs.yb + Bs.yt) / 2, (Bs.z0 + Bs.z1) / 2); tub.castShadow = true; body.add(tub);
  const lin = new THREE.Mesh(new THREE.BoxGeometry(Bs.w - 0.04, 0.012, Bs.z1 - Bs.z0 - 0.04), lining); lin.position.set(0, Bs.yt - 0.004, (Bs.z0 + Bs.z1) / 2); body.add(lin);
  const blanket = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), cm('#f2c7d6', 0.9)); blanket.scale.set(0.12, 0.05, 0.2); blanket.position.set(0, Bs.yt + 0.015, (Bs.z0 + Bs.z1) / 2 + 0.08); body.add(blanket);
  const babyH = new THREE.Mesh(new THREE.SphereGeometry(0.058, 16, 12), cm(MLB_PROPS.baby.skin, 0.7)); babyH.position.set(0, Bs.yt + 0.03, Bs.z0 + 0.13); babyH.name = 'baby_head'; body.add(babyH);
  const bonnet = new THREE.Mesh(new THREE.SphereGeometry(0.064, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), cm('#f2c7d6', 0.9)); bonnet.rotation.x = -Math.PI / 2.4; bonnet.position.copy(babyH.position).add(v3s(0, 0.004, -0.012)); body.add(bonnet);
  const under = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.1, 0.42), cm('#2b2d30', 0.9, 0, { transparent: true, opacity: 0.75 })); under.position.set(0, 0.24, 0.5); body.add(under);
  // the canopy: a half shell over the head end, turned about its pivot (x) from its back edge to its front edge
  const can = new THREE.Group(); can.name = 'canopy'; can.position.set(0, Cn.y, Cn.z); body.add(can);
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(Cn.r, Cn.r, Bs.w + 0.02, 24, 1, true, 0, Math.PI * 0.55), cm('#2f5873', 0.85, 0, { side: THREE.DoubleSide }));
  shell.name = 'canopy_shell'; shell.castShadow = true; can.add(shell);
  const visor = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, Bs.w + 0.03, 8), tube); visor.rotation.z = Math.PI / 2; visor.name = 'canopy_visor'; can.add(visor);
  for (const sx of [1, -1]) { const hubC = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 14), tube); hubC.rotation.z = Math.PI / 2; hubC.position.set(sx * (Bs.w / 2 + 0.012), Cn.y, Cn.z); body.add(hubC); }
  for (const [nm, x, z, r] of [['rl', S.rear.x, S.rear.z, S.rear.r], ['rr', -S.rear.x, S.rear.z, S.rear.r], ['fl', S.front.x, S.front.z, S.front.r], ['fr', -S.front.x, S.front.z, S.front.r]] as const) {
    const wl = strollWheel(`wheel_${nm}`, r, nm[0] === 'r' ? 0.045 : 0.035, tyre, hub); wl.position.set(x, r, z); body.add(wl);
  }
  void fab2;
}
/** The dog: the body, the chest, the neck and the head (ears, snout, nose, eyes), the collar, four two-segment legs with paws, the tail; the leash (segments) is a child too, posed in the world. */
function dogObject(g: THREE.Group): void {
  const D = STROLL_PROPS.dog;
  const fur = cm(D.color, 0.85), dark = cm('#5a3c22', 0.85), black = cm('#141414', 0.4), white = cm('#efe6d8', 0.85), red = cm('#c23a30', 0.5), leashM = cm('#2f4f8f', 0.6);
  const mk = (name: string, geo: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(geo, m); o.name = name; o.castShadow = true; o.frustumCulled = false; g.add(o); return o; };
  const body = mk('dog_body', new THREE.SphereGeometry(1, 20, 14), fur); body.scale.set(D.body.rx, D.body.ry, D.body.rz);
  const chest = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), white); chest.scale.set(0.7, 0.75, 0.4); chest.position.set(0, -0.15, 0.62); body.add(chest);
  mk('dog_neck', new THREE.CylinderGeometry(0.05, 0.062, 1, 12), fur);
  const head = new THREE.Group(); head.name = 'dog_head'; g.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(D.headR, 16, 12), fur); skull.scale.set(1, 0.92, 1.05); skull.castShadow = true; head.add(skull);
  const snout = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.046, D.snout, 12), fur); snout.rotation.x = Math.PI / 2; snout.position.set(0, -0.015, D.headR * 0.6 + D.snout / 2 - 0.02); head.add(snout);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.019, 10, 8), black); nose.position.set(0, -0.005, D.headR * 0.6 + D.snout - 0.015); head.add(nose);
  for (const sx of [1, -1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), dark); ear.scale.set(0.022, 0.06, 0.04); ear.position.set(sx * 0.058, 0.02, -0.01); ear.rotation.z = sx * 0.35; head.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.011, 8, 6), black); eye.position.set(sx * 0.032, 0.03, D.headR * 0.85); head.add(eye);
  }
  const tongue = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.004, 0.04), cm('#d9667a', 0.6)); tongue.position.set(0, -0.045, D.headR * 0.6 + D.snout * 0.6); tongue.name = 'tongue'; head.add(tongue);
  mk('dog_collar', new THREE.TorusGeometry(0.058, 0.011, 8, 18), red);
  for (const leg of DOG_LEGS) { mk(`leg_${leg}_a`, new THREE.CylinderGeometry(0.032, 0.026, 1, 10), fur); mk(`leg_${leg}_b`, new THREE.CylinderGeometry(0.024, 0.02, 1, 10), fur); const p = mk(`paw_${leg}`, new THREE.SphereGeometry(1, 10, 8), white); p.scale.set(0.028, 0.02, 0.04); }
  mk('dog_tail', new THREE.CylinderGeometry(0.014, 0.026, 1, 8), fur);
  for (let i = 0; i < 12; i++) mk(`leash_${i}`, new THREE.CylinderGeometry(0.006, 0.006, 1, 6), leashM);
  const loop = mk('leash_loop', new THREE.TorusGeometry(0.035, 0.006, 6, 14), leashM); void loop;
}
/** The scenery spots (world): a supermarket shelf (with goods), a low kerb strip across the path, a grass tuft. */
function strollScenery(g: THREE.Group, spots: readonly (readonly number[])[]): void {
  for (const [x, z, yaw, kind] of spots) {
    const s = new THREE.Group(); s.position.set(x, 0, z); s.rotation.y = (yaw * Math.PI) / 180; s.name = 'stroll_scene'; g.add(s);
    if (kind === 0) {
      // a gondola shelf (its long side along +Z, its front face at x = 0 facing -X... the aisle at local -X)
      const Sh = STROLL_PROPS.cart.shelf;
      const steel = cm('#d7dade', 0.5, 0.3), back = cm('#bfc4c9', 0.7);
      const bx = (w: number, h: number, d: number, px: number, py: number, pz: number, m: THREE.Material) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(px, py, pz); o.castShadow = true; o.receiveShadow = true; s.add(o); return o; };
      bx(0.03, Sh.h, Sh.len, Sh.depth - 0.015, Sh.h / 2, 0, back);
      for (const pz of [-Sh.len / 2, 0, Sh.len / 2]) bx(Sh.depth, Sh.h, 0.03, Sh.depth / 2, Sh.h / 2, pz, steel);
      const cols = ['#d94f3d', '#3d7dd9', '#e8c13a', '#4aa35f', '#9a5bc4', '#f08a2a', '#e7e3da', '#2f2f35'];
      Sh.levels.forEach((ly, li) => {
        bx(Sh.depth, 0.02, Sh.len, Sh.depth / 2, ly, 0, steel);
        // goods: a row of boxes / bottles per shelf, the colours by shelf and spot
        for (let i = 0; i < 14; i++) {
          const pz = -Sh.len / 2 + 0.1 + i * ((Sh.len - 0.2) / 13);
          const col = cols[(i * 3 + li * 5) % cols.length];
          const h = 0.16 + ((i * 7 + li * 3) % 4) * 0.04;
          if ((i + li) % 3 === 0) { const o = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, h, 12), cm(col, 0.45)); o.position.set(0.12, ly + 0.01 + h / 2, pz); o.castShadow = true; s.add(o); }
          else bx(0.16, h, 0.11, 0.16, ly + 0.01 + h / 2, pz, cm(col, 0.6));
        }
      });
      // a price rail on each shelf's front
      for (const ly of Sh.levels) bx(0.01, 0.035, Sh.len, 0.005, ly - 0.02, 0, cm('#f4f4f0', 0.6));
    } else if (kind === 1) {
      const K = STROLL_PROPS.stroller.kerb;
      const o = new THREE.Mesh(new THREE.BoxGeometry(K.len, K.h, K.d), cm('#6b6e72', 0.9)); o.position.set(0, K.h / 2, 0); o.castShadow = true; o.receiveShadow = true; s.add(o);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(K.len, 0.002, 0.03), cm('#e8c13a', 0.6)); stripe.position.set(0, K.h + 0.001, 0); s.add(stripe);
    } else {
      // a tuft of grass and a few leaves (the sniff spot)
      const gr = cm('#4f8a3a', 0.9);
      for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; const b = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.16 + (i % 3) * 0.04, 5), gr); b.position.set(Math.cos(a) * 0.05, 0.08, Math.sin(a) * 0.05); b.rotation.set(Math.sin(a) * 0.35, 0, Math.cos(a) * 0.35); s.add(b); }
      const patch = new THREE.Mesh(new THREE.CircleGeometry(0.16, 16), cm('#5c7f3e', 0.95)); patch.rotation.x = -Math.PI / 2; patch.position.y = 0.002; s.add(patch);
    }
  }
}
function strollObject(h: HeldLike, g: THREE.Group): void {
  const S = h.stroll!;
  if (S.kind === 'umbrella' || S.kind === 'kite' || S.kind === 'snowman' || S.kind === 'textwalk') { outdoorObject(S as Parameters<typeof outdoorObject>[0], g); return; }
  if (S.kind === 'pancake' || S.kind === 'canvas' || S.kind === 'pool') { craftHeldObject(S as Parameters<typeof craftHeldObject>[0], g); return; }
  if (S.kind === 'cart') cartObject(g); else if (S.kind === 'stroller') strollerObject(g); else dogObject(g);
  const scene = new THREE.Group(); scene.name = 'stroll_world'; g.add(scene);
  if (S.spots?.length) strollScenery(scene, S.spots);
}
/** A stroll prop at tMs: the cart / stroller body on its frame (the wheels turned, the casters swivelled, the canopy at its angle, the item at its spot), the dog's body, legs, head, tail and leash. The group stays at the origin (world points). */
function strollPose(o: THREE.Group, h: HeldLike, tMs: number, dx: number, dz: number): void {
  const S = h.stroll!;
  if (S.kind === 'umbrella' || S.kind === 'kite' || S.kind === 'snowman' || S.kind === 'textwalk') { outdoorPose(o, S as Parameters<typeof outdoorPose>[1], tMs, dx, dz); return; }
  if (S.kind === 'pancake' || S.kind === 'canvas' || S.kind === 'pool') { craftHeldPose(o, S as Parameters<typeof craftHeldPose>[1], tMs, dx, dz); return; }
  o.visible = true;
  o.position.set(dx, 0, dz); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1);
  const row = strollRowAt(S.path, tMs);
  const nS = 1 + 3 * S.np;
  if (S.kind === 'cart' || S.kind === 'stroller') {
    const F = pushFrameOf(S.kind, row);
    const body = o.getObjectByName('push_body');
    if (body) {
      body.position.copy(pushPoint(F, 0, 0, 0));
      body.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(F.x, F.u, F.f));
    }
    const spin = (nm: string, deg: number) => { const w = o.getObjectByName(`${nm}_spin`); if (w) w.rotation.x = (deg * Math.PI) / 180; };
    if (S.kind === 'cart') {
      for (const nm of ['wheel_rl', 'wheel_rr', 'wheel_fl', 'wheel_fr']) spin(nm, row[nS] ?? 0);
      const cl = o.getObjectByName('caster_l'), cr = o.getObjectByName('caster_r');
      if (cl) cl.rotation.y = ((row[nS + 1] ?? 0) * Math.PI) / 180;
      if (cr) cr.rotation.y = ((row[nS + 2] ?? 0) * Math.PI) / 180;
      const it = o.getObjectByName('item');
      if (it) { it.position.copy(sv3(row, 3)); it.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(F.f.x, F.f.z)); }
    } else {
      for (const nm of ['wheel_rl', 'wheel_rr']) spin(nm, row[nS] ?? 0);
      for (const nm of ['wheel_fl', 'wheel_fr']) spin(nm, row[nS + 1] ?? 0);
      const can = o.getObjectByName('canopy');
      // the shell spans its back edge to its front edge (deg from straight up toward +Z); rebuilt as the span changes
      if (can) {
        const Cn = STROLL_PROPS.stroller.canopy;
        const a = row[nS + 2] ?? 20;
        const shell = can.getObjectByName('canopy_shell') as THREE.Mesh | undefined;
        if (shell) {
          const key = Math.round((a - Cn.back) * 2);
          if (shell.userData.key !== key) {
            shell.geometry.dispose();
            shell.geometry = new THREE.CylinderGeometry(Cn.r, Cn.r, STROLL_PROPS.stroller.bass.w + 0.02, 24, 1, true, 0, Math.max(0.05, ((a - Cn.back) * Math.PI) / 180));
            shell.userData.key = key;
          }
          // (the cylinder's axis onto X: its theta = the angle from up + 90 deg; then turned by back - 90 about X)
          shell.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), ((Cn.back - 90) * Math.PI) / 180).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2));
        }
        const vis = can.getObjectByName('canopy_visor');
        if (vis) { const e = canopyEdge(a); vis.position.set(0, e[1] - Cn.y, e[2] - Cn.z); }
      }
    }
    return;
  }
  // the dog
  const P = dogPose(row);
  const D = STROLL_PROPS.dog;
  const body = o.getObjectByName('dog_body');
  if (body) { body.position.copy(P.c); body.quaternion.copy(P.q); }
  const neck = o.getObjectByName('dog_neck');
  if (neck) strollSeg(neck, P.neck, P.head);
  const head = o.getObjectByName('dog_head');
  if (head) { head.position.copy(P.head); head.quaternion.copy(P.headQ); }
  const col = o.getObjectByName('dog_collar');
  if (col) { col.position.copy(P.collar); col.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), P.head.clone().sub(P.neck).normalize()); }
  for (const leg of DOG_LEGS) {
    const a = o.getObjectByName(`leg_${leg}_a`), b = o.getObjectByName(`leg_${leg}_b`), pw = o.getObjectByName(`paw_${leg}`);
    const paw = P.paws[leg].clone().add(new THREE.Vector3(0, 0.02, 0));
    if (a) strollSeg(a, P.hips[leg], P.knees[leg]);
    if (b) strollSeg(b, P.knees[leg], paw);
    if (pw) { pw.position.copy(paw).add(new THREE.Vector3(0, -0.002, 0.012).applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (P.yaw * Math.PI) / 180))); pw.rotation.set(0, (P.yaw * Math.PI) / 180, 0); }
  }
  const tail = o.getObjectByName('dog_tail');
  if (tail) strollSeg(tail, P.tail, P.tailTip);
  const hand = sv3(row, 2);
  const pts = leashPoints(hand, P.collar, D.leash, 12);
  for (let i = 0; i < 12; i++) { const s = o.getObjectByName(`leash_${i}`); if (s) strollSeg(s, pts[i], pts[i + 1]); }
  const loop = o.getObjectByName('leash_loop');
  if (loop) { loop.position.copy(hand); loop.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)); }
}

// ---------- stick and ball sports' scenery (sport.ts, docs/sport.md) ----------
/** A volleyball net (2.24 m to its top tape, 9.5 m wide, posts outside the court); a cricket pitch (20.12 m between the stumps, creases, the stumps 0.71 m); a hockey goal (1.83 x 1.22 m, its mouth facing -Z in its own frame). */
export const SPORT_PROPS = {
  net: { top: 2.24, depth: 1.0, w: 9.5, post: 0.05, court: 9 },
  pitch: { len: 20.12, w: 3.05, crease: 1.22, stumpH: 0.71, stumpGap: 0.115, stumpR: 0.018 },
  goal: { w: 1.83, h: 1.22, d: 1.0, r: 0.028 },
} as const;
export const SPORT_SEATS = new Set(['volleyball_net', 'cricket_pitch', 'hockey_goal']);
function sportSceneObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
  if (seat.kind === 'volleyball_net') {
    const N = SPORT_PROPS.net;
    // the court (the attack line 3 m back, the centre line under the net), the net's mesh and tapes, the posts
    add(new THREE.BoxGeometry(N.court, 0.006, 2 * N.court), cm('#d98a4a', 0.7), 0, 0.003, 0);
    for (const z of [0, -3, 3]) add(new THREE.BoxGeometry(N.court, 0.008, 0.05), cm('#f4f1ea', 0.6), 0, 0.004, z);
    // (the mesh see-through and casting no shadow, so the hitter shows through it)
    add(new THREE.BoxGeometry(N.w, N.depth, 0.004), cm('#202226', 0.9, 0, { transparent: true, opacity: 0.2, depthWrite: false }), 0, N.top - N.depth / 2, 0).castShadow = false;
    for (const y of [N.top - 0.03, N.top - N.depth + 0.025]) add(new THREE.BoxGeometry(N.w, 0.05, 0.01), cm('#f4f2ec', 0.6), 0, y, 0);
    for (const sx of [-1, 1]) add(new THREE.CylinderGeometry(N.post, N.post, N.top + 0.1, 12), cm('#c9ccd1', 0.3, 0.7), sx * (N.w / 2 + 0.3), (N.top + 0.1) / 2, 0);
  } else if (seat.kind === 'cricket_pitch') {
    const C = SPORT_PROPS.pitch;
    // the outfield, the strip (z 0 = the bowler's popping crease), the creases, both sets of stumps and bails
    add(new THREE.BoxGeometry(60, 0.004, 60), cm('#5f8d46', 0.95), 0, 0.002, C.len / 2);
    add(new THREE.BoxGeometry(C.w, 0.006, C.len + 2 * C.crease + 2), cm('#cdb47e', 0.9), 0, 0.005, C.len / 2 - C.crease);
    const white = cm('#f6f4ee', 0.6);
    for (const z of [0, C.len - 2 * C.crease]) add(new THREE.BoxGeometry(3.66, 0.008, 0.05), white, 0, 0.009, z);
    for (const z of [-C.crease, C.len - C.crease]) {
      add(new THREE.BoxGeometry(2.64, 0.008, 0.05), white, 0, 0.009, z);
      for (const i of [-1, 0, 1]) add(new THREE.CylinderGeometry(C.stumpR, C.stumpR, C.stumpH, 10), cm('#efe2c4', 0.5), i * C.stumpGap, C.stumpH / 2, z);
      for (const i of [-0.5, 0.5]) add(new THREE.BoxGeometry(C.stumpGap, 0.016, 0.016), cm('#efe2c4', 0.5), i * C.stumpGap, C.stumpH + 0.01, z);
    }
  } else {
    const G = SPORT_PROPS.goal, red = cm('#c8302b', 0.4, 0.2), net = cm('#f4f4f2', 0.9, 0, { transparent: true, opacity: 0.4, side: THREE.DoubleSide });
    // the goal's frame (the posts and the bar), its net box behind, the crease in front (blue)
    for (const sx of [-1, 1]) add(new THREE.CylinderGeometry(G.r, G.r, G.h, 10), red, sx * G.w / 2, G.h / 2, 0);
    const bar = add(new THREE.CylinderGeometry(G.r, G.r, G.w, 10), red, 0, G.h, 0); bar.rotation.z = Math.PI / 2;
    add(new THREE.BoxGeometry(G.w, G.h, 0.01), net, 0, G.h / 2, G.d);
    for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.01, G.h, G.d), net, sx * G.w / 2, G.h / 2, G.d / 2);
    add(new THREE.BoxGeometry(G.w, 0.01, G.d), net, 0, G.h, G.d / 2);
    const crease = add(new THREE.CylinderGeometry(1.8, 1.8, 0.004, 32, 1, false, -Math.PI / 2, Math.PI), cm('#6f9fe0', 0.4, 0, { transparent: true, opacity: 0.7 }), 0, 0.016, 0);
    crease.rotation.y = Math.PI;
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}

// ---------- laser beams, a crawl bar / fence, a climbing wall, a breaking mat (floorwall.ts, docs/floorwall.md) ----------
/** floorwall.ts FlwProp's geometry (prop frame: origin on the floor, +Z along the crawl / into the wall). */
export interface FlwSeatLike {
  /** laser_beams: [z, height, tilt deg] per beam; crawl_bar: the bar's height; the width across the path; a fence over the bar. */
  beams?: readonly (readonly number[])[]; h?: number; w?: number; fence?: boolean;
  /** climb_wall: holds [x, y, colour index, size] on the face (z = 0), the wall's top, the pad's thickness. */
  holds?: readonly (readonly number[])[]; top?: number; pad?: number;
  /** grass_pitch (celebrate.ts): its length along the path (w its width); limbo_bar: h the bar's height, w the stands' spacing. */
  d?: number;
  /** trampoline (workout.ts, workoutprops.ts): the bed's dip over time [tMs, cx, cz, depth] (h the bed's height, d its radius, w the frame ring's); pullup_bar: h the bar's height, w the uprights' spacing. */
  dips?: readonly (readonly number[])[];
}
export const FLW_SEATS = new Set(['laser_beams', 'crawl_bar', 'climb_wall', 'break_mat', 'grass_pitch', 'limbo_bar', 'pullup_bar', 'trampoline']);
/** The climbing wall's panel: its thickness behind the face, the holds' colours; the crash pad's depth out from the wall and its width. */
export const FLW_PROPS = { wallT: 0.2, holdColors: ['#e0362c', '#2f7de1', '#f2c230', '#3bb36b', '#9b51e0', '#f07c2a'], padD: 1.5, padW: 2.4, matW: 2.4 } as const;
function flwObject(seat: SeatLike): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const F = seat.flw ?? {};
  const add = (m: THREE.Mesh, x: number, y: number, z: number) => { m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m); return m; };
  if (seat.kind === 'laser_beams') {
    const w = F.w ?? 1.8;
    const post = cm('#2c2f36', 0.5, 0.3), red = cm('#ff1a1a', 0.3, 0, { emissive: new THREE.Color('#ff2a1a'), emissiveIntensity: 1.6 });
    for (const b of F.beams ?? []) {
      const [z, h, tilt] = [b[0], b[1], b[2] ?? 0];
      const dy = (w / 2) * Math.tan((tilt * Math.PI) / 180);
      for (const sx of [-1, 1]) {
        const hh = h + sx * dy;
        add(new THREE.Mesh(new THREE.BoxGeometry(0.06, hh + 0.08, 0.06), post), sx * (w / 2 + 0.03), (hh + 0.08) / 2, z);
        add(new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), red), sx * (w / 2), hh, z);
      }
      const len = Math.hypot(w, 2 * dy);
      const beam = add(new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, len, 6), red), 0, h, z);
      beam.rotation.z = Math.PI / 2 + Math.atan2(2 * dy, w) * -1;
      beam.castShadow = false;
    }
  } else if (seat.kind === 'crawl_bar') {
    const w = F.w ?? 1.6, h = F.h ?? 0.95;
    const wood = cm('#8a6a48', 0.7), metal = cm('#9aa1a8', 0.4, 0.6);
    const top = F.fence ? h + 0.9 : h + 0.02;
    for (const sx of [-1, 1]) add(new THREE.Mesh(new THREE.BoxGeometry(0.08, top, 0.08), wood), sx * (w / 2), top / 2, 0);
    const bar = add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, w, 12), F.fence ? wood : cm('#d8402c', 0.5)), 0, h, 0);
    bar.rotation.z = Math.PI / 2;
    if (F.fence) {
      // a wire mesh panel above the bottom rail, a top rail
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.86, 1, 1), new THREE.MeshStandardMaterial({ color: '#7d8590', roughness: 0.5, metalness: 0.5, transparent: true, opacity: 0.45, side: THREE.DoubleSide, wireframe: false }));
      add(mesh, 0, h + 0.45, 0);
      const rail = add(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, w, 10), metal), 0, top - 0.02, 0);
      rail.rotation.z = Math.PI / 2;
    }
  } else if (seat.kind === 'climb_wall') {
    const w = F.w ?? 2.6, top = F.top ?? 4.2, T = FLW_PROPS.wallT;
    add(new THREE.Mesh(new THREE.BoxGeometry(w, top, T), cm('#c9c2b6', 0.9)), 0, top / 2, T / 2);
    // the top's edge cap
    add(new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, 0.04, T + 0.04), cm('#6f6a62', 0.8)), 0, top + 0.02, T / 2);
    for (const hd of F.holds ?? []) {
      const [x, y, ci, sz] = [hd[0], hd[1], hd[2] ?? 0, hd[3] ?? 0.05];
      const m = new THREE.Mesh(new THREE.SphereGeometry(sz, 12, 8), cm(FLW_PROPS.holdColors[Math.abs(Math.round(ci)) % FLW_PROPS.holdColors.length], 0.75));
      m.scale.set(1.25, 0.8, 0.7);
      add(m, x, y, -sz * 0.25);
    }
    const pd = F.pad ?? 0.04;
    add(new THREE.Mesh(new THREE.BoxGeometry(FLW_PROPS.padW, pd, FLW_PROPS.padD), cm('#2a4f8f', 0.95)), 0, pd / 2, -FLW_PROPS.padD / 2 - 0.02);
  } else if (seat.kind === 'pullup_bar' || seat.kind === 'trampoline') {
    // (workout.ts: the pull-up rig, the trampoline with its bed that dips: workoutprops.ts)
    workoutObject(seat.kind, F, g);
  } else if (seat.kind === 'grass_pitch') {
    // (celebrate.ts's knee slide: a strip of mown grass in light and dark bands, a white touchline down one side)
    const w = F.w ?? 5, d = F.d ?? 8, band = 1.2;
    const nb = Math.max(1, Math.round(d / band));
    for (let i = 0; i < nb; i++) {
      const m = add(new THREE.Mesh(new THREE.BoxGeometry(w, 0.003, d / nb), cm(i % 2 ? '#4f9a3d' : '#5aa846', 0.95)), 0, 0.0015, -d / 2 + (i + 0.5) * (d / nb));
      m.castShadow = false;
    }
    const line = add(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.004, d), cm('#f4f4ee', 0.8)), -w / 2 + 0.3, 0.002, 0);
    line.castShadow = false;
  } else if (seat.kind === 'limbo_bar') {
    // (celebrate.ts's limbo: a striped bar resting in the cups of two stands on round bases)
    const w = F.w ?? 2.2, h = F.h ?? 1.0;
    const pole = cm('#d9d9d9', 0.4, 0.5), base = cm('#3a3d44', 0.6, 0.3);
    for (const sx of [-1, 1]) {
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, h + 0.12, 12), pole), sx * (w / 2), (h + 0.12) / 2, 0);
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.19, 0.03, 20), base), sx * (w / 2), 0.015, 0);
      add(new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.07), base), sx * (w / 2 - 0.02), h - 0.02, 0);
    }
    const segs = 8;
    for (let i = 0; i < segs; i++) {
      const bar = add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, w / segs, 12), cm(i % 2 ? '#f2c230' : '#e0362c', 0.5)), -w / 2 + (i + 0.5) * (w / segs), h, 0);
      bar.rotation.z = Math.PI / 2;
    }
  } else {
    const mat = add(new THREE.Mesh(new THREE.BoxGeometry(FLW_PROPS.matW, 0.004, FLW_PROPS.matW), cm('#b8b2a6', 0.35, 0.05)), 0, 0.002, 0);
    mat.castShadow = false;
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
