// The craft props (craft.ts, docs/craft.md), drawn by props.ts: the furniture is a seat (clip.seats kind 'cooktop' /
// 'easel' / 'pool_table' with its `craft` record in the seat frame, absolute ms), the things in the hands are a held
// 'stroll' record (rows per sample [tMs, points (x, y, z) x np, scalars ...] world, as outdoorprops.ts):
//   - pancake: the seat is a cooktop (a cooker with four burners, the front one lit, the counter beside it on the free
//     side with a plate on it). The held record (np 6): the pan's bottom centre, + its up, + toward its handle; the
//     pancake's centre, + its up (the golden side), + its x. A frying pan (a dark bowl, a long handle) and a pancake
//     (golden on one face, pale on the other, so a flip reads).
//   - canvas: the seat is an easel with a canvas (white, on a tripod with a ledge) and its paint ([tMs, u, v, colour]
//     rows in the canvas's plane, u along the seat's x, v up the canvas; colour -1 lifts the brush: a new stroke).
//     The held record (np 5): the brush's bristle tip, its handle's end; the palette's centre, + its normal, + its x |
//     the colour on the bristles (-1 none). A brush (a wooden handle, a ferrule, the bristles in the loaded colour) and
//     a kidney palette with its thumb hole and paint blobs.
//   - pool: the seat is a pool table (the slate bed in green cloth, rails, six pockets, legs) and its balls (rows
//     [tMs, x, y, z, roll deg] per moving ball, seat frame; the others standing). The held record (np 2): the cue's tip
//     and its butt | the chalk's side (0 none). A two-tone cue with a ferrule and a blue tip.
import * as THREE from 'three';

export type CraftKind = 'pancake' | 'canvas' | 'pool';
/** Sizes (m), shared by the solve (craft.ts) and the renderer. */
export const CRAFT_PROPS = {
  /** The cooker (its centre out to the tool side `cx`, its near edge, depth, width, top), the front burner, the counter on the free side (to `cw` out), the plate. */
  stove: { cx: 0.2, near: 0.3, depth: 0.56, w: 0.62, top: 0.9, burner: { x: 0.15, z: 0.5, grate: 0.012 }, cw: 0.8, plate: { x: 0.25, z: 0.47, r: 0.115, h: 0.016 } },
  /** The pan: the rim's radius, the bottom's, its depth, the handle's length and rise (deg), the fist's spot along it (m from the rim). */
  pan: { r: 0.125, rb: 0.1, depth: 0.042, handle: 0.21, rise: 14, grip: 0.12, t: 0.004 },
  pancake: { r: 0.078, t: 0.009 },
  /** The easel: the canvas (width, height, thickness, its centre's height, its face's distance ahead, the tilt back, deg, its centre out to the tool side), the ledge. */
  easel: { w: 0.5, h: 0.62, t: 0.022, cy: 1.34, z: 0.64, tilt: 8, cx: 0.06 },
  brush: { len: 0.27, bristle: 0.022, r: 0.0042 },
  /** The palette: width, depth (its plane), thickness; the thumb hole (palette terms: x across, y along), the blobs (x, y). */
  palette: { w: 0.34, d: 0.25, t: 0.006, hole: [-0.11, -0.06] as const },
  /** Paint colours (index = colour). */
  paints: ['#3f7fd0', '#4f9a3c', '#f2c230', '#c8372d', '#f4f1ea', '#7a4a26'] as const,
  /** The blobs on the palette (palette terms, per colour). */
  blobs: [[0.02, 0.07], [0.08, 0.04], [0.11, -0.02], [0.08, -0.08], [-0.03, 0.09], [0.0, -0.1]] as const,
  /** The pool table: the cloth's height, the bed (along x, along z), the rails' width and height over the cloth, the pockets' radius, the ball's radius, the cue's length. */
  pool: { cloth: 0.79, w: 2.34, d: 1.17, rail: 0.13, cushion: 0.038, pocket: 0.062, ball: 0.0286, cue: 1.47 },
  /** Pool ball colours (cue ball first). */
  balls: ['#f5f2e8', '#e2b520', '#2a4fae', '#c53428', '#5a2a86', '#e2772a', '#1f7a43', '#7a2630', '#151515'] as const,
} as const;

/** The furniture's record (seat frame: the run's frame, origin under the start pelvis; absolute ms). */
export interface CraftSeatLike {
  kind: CraftKind;
  /** The tool side's sign along x (the left +1). */
  m: 1 | -1;
  /** canvas: the paint ([tMs, u, v, colour]; colour -1 = the brush lifted). */
  ink?: readonly (readonly number[])[];
  /** pool: the table's centre (x, z), the moving balls' rows ([tMs, x, y, z, roll deg] each: the colour index first in `moving`), the standing balls [x, z, colour], the pocket the object ball drops into. */
  table?: { x: number; z: number };
  moving?: readonly { c: number; path: readonly (readonly number[])[] }[];
  rack?: readonly (readonly number[])[];
}
export interface CraftHeldLike { kind: CraftKind; path: readonly (readonly number[])[]; np: number; spots?: readonly (readonly number[])[] }

const Y = new THREE.Vector3(0, 1, 0);
const cm = (color: string, rough = 0.6, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, name?: string) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; o.receiveShadow = true; if (name) o.name = name; o.frustumCulled = false; return o; };
const box = (g: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, name?: string) => { const o = mesh(new THREE.BoxGeometry(w, h, d), m, name); o.position.set(x, y, z); g.add(o); return o; };
/** A rod (unit length along +Y, centred) between two points. */
function rod(o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  const d = b.clone().sub(a), L = Math.max(1e-4, d.length());
  o.position.copy(a).lerp(b, 0.5);
  o.scale.set(1, L, 1);
  o.quaternion.setFromUnitVectors(Y, d.normalize());
}
/** A [tMs, ...] row at tMs: every column linear between the samples, held beyond the ends. */
export function craftRowAt(path: readonly (readonly number[])[], tMs: number): number[] {
  const n = path.length;
  if (!n) return [tMs];
  if (tMs <= path[0][0]) return [...path[0]];
  if (tMs >= path[n - 1][0]) return [...path[n - 1]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m][0] <= tMs) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], u = (tMs - a[0]) / Math.max(1e-6, b[0] - a[0]);
  return a.map((v, i) => v + ((b[i] ?? v) - v) * u);
}
const pt = (r: readonly number[], i: number) => new THREE.Vector3(r[1 + 3 * i], r[2 + 3 * i], r[3 + 3 * i]);
/** A frame from an origin and two tips (+ up, + x): the basis (x, up, x cross up). */
function frameOf(o: THREE.Vector3, upTip: THREE.Vector3, xTip: THREE.Vector3): THREE.Matrix4 {
  const u = upTip.clone().sub(o).normalize();
  const x = xTip.clone().sub(o); x.addScaledVector(u, -x.dot(u)).normalize();
  const z = new THREE.Vector3().crossVectors(x, u).normalize();
  return new THREE.Matrix4().makeBasis(x, u, z);
}
/** The canvas's frame (seat frame): its face's centre, its u (along x) and v (up the canvas) axes, its normal (toward the painter). */
export function canvasFrame(m: 1 | -1): { c: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; n: THREE.Vector3 } {
  const E = CRAFT_PROPS.easel, a = (E.tilt * Math.PI) / 180;
  return { c: new THREE.Vector3(m * E.cx, E.cy, E.z), u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, Math.cos(a), Math.sin(a)), n: new THREE.Vector3(0, Math.sin(a), -Math.cos(a)) };
}
/** The pool table's pockets (seat frame, the table centred at (x, z) with its long side along x). */
export function poolPockets(tx: number, tz: number): THREE.Vector3[] {
  const P = CRAFT_PROPS.pool, hw = P.w / 2, hd = P.d / 2;
  return [[-hw, -hd], [0, -hd - 0.012], [hw, -hd], [-hw, hd], [0, hd + 0.012], [hw, hd]].map(([x, z]) => new THREE.Vector3(tx + x, P.cloth, tz + z));
}

// ---------- the furniture ----------
export function craftSeatObject(seat: { kind: string; x: number; z: number; yaw: number; craft?: CraftSeatLike }): THREE.Group {
  const g = new THREE.Group();
  g.name = `seat_${seat.kind}`;
  const C = seat.craft!, m = C.m;
  if (C.kind === 'pancake') {
    const S = CRAFT_PROPS.stove;
    const cab = cm('#e4e0d8', 0.6), steel = cm('#b9bcc0', 0.35, 0.6), hob = cm('#1d1f22', 0.3, 0.2), stone = cm('#7c8086', 0.45), knob = cm('#2b2d30', 0.5);
    const zc = S.near + S.depth / 2, cx = m * S.cx;
    // the cooker: a steel body, a black glass hob with four rings, the knobs on its front
    box(g, S.w, S.top - 0.03, S.depth, cx, (S.top - 0.03) / 2, zc, steel);
    box(g, S.w, 0.03, S.depth, cx, S.top - 0.015, zc, hob);
    box(g, S.w - 0.08, 0.32, 0.01, cx, 0.38, S.near - 0.002, cm('#2c2f33', 0.25, 0.3));
    for (let i = 0; i < 4; i++) { const k = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.022, 14), knob); k.rotation.x = Math.PI / 2; k.position.set(cx + (i - 1.5) * 0.12, S.top - 0.07, S.near - 0.01); g.add(k); }
    const ring = (x: number, z: number, r: number, lit: boolean) => {
      const o = mesh(new THREE.TorusGeometry(r, 0.006, 6, 28), lit ? cm('#e0522a', 0.4, 0, { emissive: '#d8401c', emissiveIntensity: 0.9 }) : cm('#4a4d52', 0.4));
      o.rotation.x = Math.PI / 2; o.position.set(x, S.top + 0.002, z); o.castShadow = false; g.add(o);
    };
    const bx = m * S.burner.x, bz = S.burner.z;
    ring(bx, bz, 0.085, true); ring(bx, bz, 0.05, true);
    ring(cx + m * 0.17, S.near + S.depth - 0.14, 0.06, false); ring(cx - m * 0.17, S.near + S.depth - 0.14, 0.07, false); ring(cx - m * 0.17, S.near + 0.15, 0.06, false);
    // the counter on the free side, a plate on it
    const cw = S.cw - S.w / 2 + S.cx, ccx = cx - m * (S.w / 2 + cw / 2);
    box(g, cw, S.top - 0.04, S.depth, ccx, (S.top - 0.04) / 2, zc, cab);
    box(g, cw + 0.01, 0.04, S.depth + 0.02, ccx, S.top - 0.02, zc, stone);
    const P = S.plate;
    const plate = mesh(new THREE.CylinderGeometry(P.r, P.r * 0.72, P.h, 32), cm('#f3f1ec', 0.35));
    plate.position.set(-m * P.x, S.top + P.h / 2, P.z); g.add(plate);
    const well = mesh(new THREE.CylinderGeometry(P.r * 0.68, P.r * 0.68, 0.002, 28), cm('#e6e2da', 0.4)); well.position.set(-m * P.x, S.top + P.h + 0.0005, P.z); well.castShadow = false; g.add(well);
  } else if (C.kind === 'canvas') {
    const E = CRAFT_PROPS.easel, F = canvasFrame(m);
    const wood = cm('#9a6b3f', 0.7), white = cm('#f7f6f2', 0.9);
    const cv = new THREE.Group(); cv.name = 'canvas';
    cv.position.copy(F.c).addScaledVector(F.n, -E.t / 2);
    cv.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(F.u, F.v, F.n.clone().negate()));
    g.add(cv);
    box(cv, E.w, E.h, E.t, 0, 0, 0, white);
    // the stretcher's edges, the easel's mast behind, its ledge under the canvas
    box(cv, E.w + 0.008, 0.012, E.t + 0.004, 0, E.h / 2, 0, cm('#e9e4d8', 0.9));
    box(cv, 0.05, 1.7, 0.03, 0, 0.12, E.t / 2 + 0.03, wood);
    box(cv, E.w + 0.1, 0.03, 0.07, 0, -E.h / 2 - 0.015, -0.01, wood);
    // the tripod's legs (world: from the mast's top to the floor)
    const top = F.c.clone().addScaledVector(F.v, E.h / 2 + 0.1).addScaledVector(F.n, -0.06);
    for (const [dx, dz] of [[-0.32, -0.05], [0.32, -0.05], [0, 0.42]]) { const l = mesh(new THREE.CylinderGeometry(0.014, 0.016, 1, 8), wood); rod(l, top, new THREE.Vector3(F.c.x + dx, 0, F.c.z + dz)); g.add(l); }
    // the paint: strokes as ribbons on the face (built per frame from the rows shown so far)
    const geo = new THREE.BufferGeometry();
    const n = Math.max(2, (C.ink ?? []).length);
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3));
    const paint = mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide }), 'paint');
    paint.castShadow = false;
    g.add(paint);
  } else {
    const P = CRAFT_PROPS.pool, T = C.table!;
    const cloth = cm('#1f6e4a', 0.95), rail = cm('#5b3519', 0.55), cush = cm('#1b5f40', 0.9), dark = cm('#0e0f10', 0.9), sight = cm('#e8dcb0', 0.4);
    const tg = new THREE.Group(); tg.position.set(T.x, 0, T.z); g.add(tg);
    box(tg, P.w, 0.05, P.d, 0, P.cloth - 0.025, 0, cloth);
    // the cushions and the rails round the bed, a skirt and legs under it
    const RW = P.rail, RH = 0.045;
    for (const sz of [-1, 1]) {
      for (const sx of [-1, 1]) {
        box(tg, P.w / 2 - 2 * P.pocket, RH, P.cushion, sx * P.w / 4, P.cloth + RH / 2, sz * (P.d / 2 + P.cushion / 2 - 0.004), cush);
      }
      box(tg, P.w + 2 * RW, RH + 0.02, RW - P.cushion, 0, P.cloth + (RH + 0.02) / 2 - 0.01, sz * (P.d / 2 + RW / 2 + P.cushion / 2), rail);
    }
    for (const sx of [-1, 1]) {
      box(tg, P.cushion, RH, P.d - 2 * P.pocket, sx * (P.w / 2 + P.cushion / 2 - 0.004), P.cloth + RH / 2, 0, cush);
      box(tg, RW - P.cushion, RH + 0.02, P.d + 2 * RW, sx * (P.w / 2 + RW / 2 + P.cushion / 2), P.cloth + (RH + 0.02) / 2 - 0.01, 0, rail);
    }
    box(tg, P.w + 2 * RW, 0.18, P.d + 2 * RW, 0, P.cloth - 0.14, 0, rail);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(tg, 0.12, P.cloth - 0.22, 0.12, sx * (P.w / 2 - 0.05), (P.cloth - 0.22) / 2, sz * (P.d / 2 - 0.05), rail);
    for (const p of poolPockets(0, 0)) { const h = mesh(new THREE.CylinderGeometry(P.pocket, P.pocket, 0.01, 20), dark); h.position.set(p.x, P.cloth + 0.001, p.z); h.castShadow = false; tg.add(h); }
    // the sights on the rails
    for (const sz of [-1, 1]) for (let i = -3; i <= 3; i++) { if (i === 0) continue; const d = mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.002, 8), sight); d.position.set(i * P.w / 8, P.cloth + RH + 0.012, sz * (P.d / 2 + RW / 2 + P.cushion / 2)); tg.add(d); }
    const ballMesh = (c: number, name: string) => {
      const b = new THREE.Group(); b.name = name;
      const s = mesh(new THREE.SphereGeometry(P.ball, 20, 14), cm(CRAFT_PROPS.balls[c % CRAFT_PROPS.balls.length], 0.25));
      b.add(s);
      if (c > 0) { const dot = mesh(new THREE.CircleGeometry(P.ball * 0.45, 14), cm('#f5f2e8', 0.3)); dot.position.z = P.ball * 0.995; b.add(dot); const dot2 = dot.clone(); dot2.position.z = -P.ball * 0.995; dot2.rotation.y = Math.PI; b.add(dot2); }
      else { const sp = mesh(new THREE.CircleGeometry(P.ball * 0.18, 10), cm('#c0392b', 0.4)); sp.position.z = P.ball * 0.995; b.add(sp); }
      return b;
    };
    for (const [i, mv] of (C.moving ?? []).entries()) g.add(ballMesh(mv.c, `ball_${i}`));
    for (const r of C.rack ?? []) { const b = ballMesh(r[2], 'ball_rack'); b.position.set(r[0], P.cloth + P.ball, r[1]); b.rotation.set(0.4 * r[2], 0.9 * r[2], 0); g.add(b); }
    // a chalk cube on the rail
    const ch = mesh(new THREE.BoxGeometry(0.022, 0.022, 0.022), cm('#3d6fc4', 0.8)); ch.position.set(T.x - m * 0.55, P.cloth + RH + 0.011, T.z - P.d / 2 - RW / 2); g.add(ch);
  }
  g.position.set(seat.x, 0, seat.z);
  g.rotation.y = (seat.yaw * Math.PI) / 180;
  return g;
}
const COLS = CRAFT_PROPS.paints.map((c) => new THREE.Color(c));
/** The furniture at tMs: the paint shown so far, the balls on their paths. */
export function craftSeatPose(obj: THREE.Group, seat: { craft?: CraftSeatLike }, tMs: number): void {
  const C = seat.craft!;
  if (C.kind === 'canvas') {
    const paint = obj.getObjectByName('paint') as THREE.Mesh | undefined;
    if (!paint) return;
    const F = canvasFrame(C.m);
    const geo = paint.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute, col = geo.getAttribute('color') as THREE.BufferAttribute;
    const ink = C.ink ?? [];
    const idx: number[] = [];
    const W = 0.0085;
    let prev: readonly number[] | undefined;
    let n = 0;
    for (let i = 0; i < ink.length; i++) {
      const r = ink[i];
      if (r[0] > tMs || r[3] < 0) { prev = undefined; if (r[0] > tMs) break; continue; }
      // the ribbon's side across the stroke's direction (in the canvas's plane)
      const nx = ink[i + 1] && ink[i + 1][3] >= 0 ? ink[i + 1] : prev ?? r;
      const du = (nx === r ? 0 : nx[1] - r[1]) * (nx === prev ? -1 : 1), dv = (nx === r ? 1 : nx[2] - r[2]) * (nx === prev ? -1 : 1);
      const L = Math.hypot(du, dv) || 1;
      const su = -dv / L, sv = du / L;
      // (wider in the middle of a stroke, a dry tail at its end)
      const w = W * (prev ? 1 : 0.6);
      for (const sg of [-1, 1]) {
        const p = F.c.clone().addScaledVector(F.u, r[1] + sg * su * w).addScaledVector(F.v, r[2] + sg * sv * w).addScaledVector(F.n, 0.0008 + 0.00002 * i);
        pos.setXYZ(2 * n + (sg < 0 ? 0 : 1), p.x, p.y, p.z);
        const c = COLS[r[3] % COLS.length];
        col.setXYZ(2 * n + (sg < 0 ? 0 : 1), c.r, c.g, c.b);
      }
      if (prev) idx.push(2 * n - 2, 2 * n - 1, 2 * n + 1, 2 * n - 2, 2 * n + 1, 2 * n);
      prev = r; n++;
    }
    pos.needsUpdate = true; col.needsUpdate = true;
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return;
  }
  if (C.kind === 'pool') {
    for (const [i, mv] of (C.moving ?? []).entries()) {
      const b = obj.getObjectByName(`ball_${i}`);
      if (!b) continue;
      const r = craftRowAt(mv.path, tMs);
      b.position.set(r[1], r[2], r[3]);
      // (rolling: turned about the axis across its travel)
      const a = mv.path.length > 1 ? Math.atan2(mv.path[mv.path.length - 1][1] - mv.path[0][1], mv.path[mv.path.length - 1][3] - mv.path[0][3]) : 0;
      b.quaternion.setFromAxisAngle(new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)), ((r[4] ?? 0) * Math.PI) / 180);
      b.visible = r[2] > CRAFT_PROPS.pool.cloth - 0.05;
    }
  }
}

// ---------- the things in the hands ----------
export function craftHeldObject(S: CraftHeldLike, g: THREE.Group): void {
  if (S.kind === 'pancake') {
    const P = CRAFT_PROPS.pan, K = CRAFT_PROPS.pancake;
    const pan = new THREE.Group(); pan.name = 'pan'; g.add(pan);
    const iron = cm('#2a2b2e', 0.45, 0.5), inner = cm('#3a3c40', 0.35, 0.4, { side: THREE.DoubleSide }), handle = cm('#151515', 0.6);
    // the bowl (a lathe: the bottom, the flared wall), its rim, the handle out along +x, rising
    const prof = [new THREE.Vector2(0.0001, 0), new THREE.Vector2(P.rb, 0), new THREE.Vector2(P.rb + 0.01, 0.006), new THREE.Vector2(P.r, P.depth)];
    pan.add(mesh(new THREE.LatheGeometry(prof, 36), inner));
    const rim = mesh(new THREE.TorusGeometry(P.r, 0.003, 6, 36), iron); rim.rotation.x = Math.PI / 2; rim.position.y = P.depth; pan.add(rim);
    const under = mesh(new THREE.CylinderGeometry(P.rb, P.rb, 0.004, 32), iron); under.position.y = -0.002; pan.add(under);
    const a = (P.rise * Math.PI) / 180;
    const h0 = new THREE.Vector3(P.r - 0.004, P.depth - 0.004, 0), h1 = h0.clone().add(new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(P.handle));
    const hd = mesh(new THREE.CylinderGeometry(0.011, 0.009, 1, 10), handle); rod(hd, h0, h1); pan.add(hd);
    const cap = mesh(new THREE.SphereGeometry(0.011, 10, 8), handle); cap.position.copy(h1); pan.add(cap);
    const ck = new THREE.Group(); ck.name = 'pancake'; g.add(ck);
    const disc = (y: number, col: string, flip: boolean) => { const d = mesh(new THREE.CylinderGeometry(K.r, K.r * 0.98, K.t / 2, 28), cm(col, 0.8)); d.position.y = y; if (flip) d.rotation.x = Math.PI; ck.add(d); };
    disc(K.t / 4, '#c98b3c', false);
    disc(-K.t / 4, '#efd9a2', true);
    // a few darker spots on the golden face
    for (let i = 0; i < 5; i++) { const s = mesh(new THREE.CircleGeometry(0.008 + 0.003 * (i % 2), 10), cm('#a86a2a', 0.85)); s.rotation.x = -Math.PI / 2; s.position.set(0.035 * Math.cos(i * 1.7), K.t / 2 + 0.0004, 0.035 * Math.sin(i * 1.7)); s.castShadow = false; ck.add(s); }
    return;
  }
  if (S.kind === 'canvas') {
    const B = CRAFT_PROPS.brush, PL = CRAFT_PROPS.palette;
    const br = new THREE.Group(); br.name = 'brush'; g.add(br);
    // (along +y from the bristle tip at the origin)
    const bristle = mesh(new THREE.ConeGeometry(B.r * 1.25, B.bristle, 10), cm('#5a4632', 0.9), 'bristle'); bristle.rotation.x = Math.PI; bristle.position.y = B.bristle / 2; br.add(bristle);
    const fer = mesh(new THREE.CylinderGeometry(B.r * 1.2, B.r * 1.3, 0.03, 10), cm('#c0c4c8', 0.3, 0.8)); fer.position.y = B.bristle + 0.015; br.add(fer);
    const hd = mesh(new THREE.CylinderGeometry(B.r * 0.7, B.r * 1.1, B.len - B.bristle - 0.03, 10), cm('#b0462c', 0.55)); hd.position.y = B.bristle + 0.03 + (B.len - B.bristle - 0.03) / 2; br.add(hd);
    const pal = new THREE.Group(); pal.name = 'palette'; g.add(pal);
    // a kidney: an ellipse with a notch, the thumb hole; in its x / z plane (y its normal)
    const sh = new THREE.Shape();
    for (let i = 0; i <= 40; i++) { const a = (i / 40) * Math.PI * 2; const notch = Math.exp(-((a - Math.PI * 1.25) ** 2) / 0.05) * 0.35; sh[i ? 'lineTo' : 'moveTo']((PL.w / 2) * Math.cos(a) * (1 - notch), (PL.d / 2) * Math.sin(a) * (1 - notch)); }
    const hole = new THREE.Path(); hole.absarc(PL.hole[0], PL.hole[1], 0.017, 0, Math.PI * 2, true); sh.holes.push(hole);
    const pg = mesh(new THREE.ExtrudeGeometry(sh, { depth: PL.t, bevelEnabled: false }), cm('#c99a62', 0.6)); pg.rotation.x = -Math.PI / 2; pal.add(pg);
    for (const [i, [bx, by]] of CRAFT_PROPS.blobs.entries()) { const b = mesh(new THREE.SphereGeometry(0.016, 12, 8), cm(CRAFT_PROPS.paints[i], 0.5)); b.scale.set(1, 0.35, 1); b.position.set(bx, PL.t + 0.002, -by); pal.add(b); }
    return;
  }
  const P = CRAFT_PROPS.pool;
  const cue = new THREE.Group(); cue.name = 'cue'; g.add(cue);
  // along +y from the tip at the origin to the butt at P.cue
  const tip = mesh(new THREE.CylinderGeometry(0.0062, 0.0062, 0.008, 12), cm('#3d6fc4', 0.85)); tip.position.y = 0.004; cue.add(tip);
  const fer = mesh(new THREE.CylinderGeometry(0.0064, 0.0064, 0.022, 12), cm('#f2efe6', 0.3)); fer.position.y = 0.019; cue.add(fer);
  const shaft = mesh(new THREE.CylinderGeometry(0.0067, 0.0105, 0.72, 12), cm('#e3c48e', 0.45)); shaft.position.y = 0.03 + 0.36; cue.add(shaft);
  const butt = mesh(new THREE.CylinderGeometry(0.0105, 0.0148, P.cue - 0.75, 12), cm('#2d1a12', 0.4)); butt.position.y = 0.75 + (P.cue - 0.75) / 2; cue.add(butt);
  const wrap = mesh(new THREE.CylinderGeometry(0.0132, 0.0142, 0.26, 12), cm('#151515', 0.8)); wrap.position.y = P.cue - 0.38; cue.add(wrap);
}
/** The things in the hands at tMs (the group stays at the origin: world points). */
export function craftHeldPose(o: THREE.Group, S: CraftHeldLike, tMs: number, dx: number, dz: number): void {
  o.visible = true;
  o.position.set(dx, 0, dz); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1);
  const r = craftRowAt(S.path, tMs);
  const nS = 1 + 3 * S.np;
  const get = (nm: string) => o.getObjectByName(nm);
  if (S.kind === 'pancake') {
    const pan = get('pan'), ck = get('pancake');
    if (pan) { const c = pt(r, 0); pan.position.copy(c); pan.quaternion.setFromRotationMatrix(frameOf(c, pt(r, 1), pt(r, 2))); }
    if (ck) { const c = pt(r, 3); ck.position.copy(c); ck.quaternion.setFromRotationMatrix(frameOf(c, pt(r, 4), pt(r, 5))); }
    return;
  }
  if (S.kind === 'canvas') {
    const br = get('brush'), pal = get('palette');
    if (br) { const a = pt(r, 0), b = pt(r, 1); br.position.copy(a); br.quaternion.setFromUnitVectors(Y, b.clone().sub(a).normalize()); }
    const bristle = get('bristle') as THREE.Mesh | undefined;
    if (bristle) { const c = r[nS] ?? -1; (bristle.material as THREE.MeshStandardMaterial).color.set(c >= 0 ? CRAFT_PROPS.paints[Math.round(c) % CRAFT_PROPS.paints.length] : '#5a4632'); }
    if (pal) { const c = pt(r, 2); pal.position.copy(c); pal.quaternion.setFromRotationMatrix(frameOf(c, pt(r, 3), pt(r, 4))); }
    return;
  }
  const cue = get('cue');
  if (cue) { const a = pt(r, 0), b = pt(r, 1); cue.position.copy(a); cue.quaternion.setFromUnitVectors(Y, b.clone().sub(a).normalize()); }
}
