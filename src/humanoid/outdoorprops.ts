// The outdoor props (outdoor.ts, docs/outdoor.md), drawn by props.ts's held layer (clip.held kind 'stroll', its rows
// per sample [tMs, points (x, y, z) x np, scalars ...] world, and its scenery spots [x, z, yaw, kind] world):
//   - umbrella (np 2): the fist's point on the shaft, the shaft's top | the canopy's opening (0..1), the runner's spot
//     up the shaft (m from the fist), rain (0 / 1). A shaft with a crook handle below the fist and a ferrule on top, a
//     runner that slides up it with eight stretchers to the ribs, an eight-panel canopy whose ribs spread as it opens
//     (folded along the shaft when closed); rain: streaks falling round the walker, none under the open canopy.
//   - kite (np 4): the reel's centre, + its axle, the line hand's pinch, the kite's centre | the kite's sway (deg, its
//     roll), the reel's turn (deg). A diamond kite (two colours, its spars) facing down its line with a tail of bows
//     that waves; the line from the reel to the pinch and on to the kite with a slight sag; the reel a drum.
//   - snowman (np 9): the base ball's centre, + its rolling axle, the middle's and the head's centres, the sticks (each
//     from its inner end to its outer end), the carrot (base, tip) | the radii (base, middle, head), the base's turn
//     (deg). Speckled balls (the base's speckles turn with it), coal eyes on the head, coal buttons on the middle, the
//     stick arms with a twig, an orange carrot; the scenery: a snow field, the rolled trail, a snow mound.
//   - textwalk (np 3): the phone's centre, + its long axis, + its screen's normal | the left / right thumbs' taps
//     (0..1), the holding hands (0 both, 1 left, 2 right). The phone (a body and a lit screen) and the thumbs over it.
import * as THREE from 'three';

export type OutdoorKind = 'umbrella' | 'kite' | 'snowman' | 'textwalk';
/** Sizes (m), shared by the solve (outdoor.ts) and the renderer. */
export const OUTDOOR_PROPS = {
  umbrella: { shaft: 0.8, rib: 0.56, ribs: 8, open: 68, handle: 0.11 },
  kite: { top: 0.42, bottom: 0.34, half: 0.27, across: 0.12, tail: 1.1, bows: 6 },
  snowman: { mound: { r: 0.25, h: 0.5 }, drift: { r: 0.28, h: 0.26 }, stick: 0.6, field: 4.2 },
  phone: { w: 0.072, h: 0.15, t: 0.009 },
} as const;

const Y = new THREE.Vector3(0, 1, 0);
const cm = (color: string, rough = 0.6, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, name?: string) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; o.receiveShadow = true; if (name) o.name = name; o.frustumCulled = false; return o; };
/** A rod (unit length along +Y, centred) between two points. */
function rod(o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  const d = b.clone().sub(a), L = Math.max(1e-4, d.length());
  o.position.copy(a).lerp(b, 0.5);
  o.scale.set(1, L, 1);
  o.quaternion.setFromUnitVectors(Y, d.normalize());
}
/** A row at tMs: every column linear between the samples, held beyond the ends. */
function rowAt(path: readonly (readonly number[])[], tMs: number): number[] {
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
const RAIN_N = 260, RAIN_BOX = 2.6, RAIN_H = 3.2, RAIN_V = 6.5;

export interface OutdoorRec { kind: OutdoorKind; path: readonly (readonly number[])[]; np: number; spots?: readonly (readonly number[])[] }

/** Builds the props of a record (the group stays at the origin: world points). */
export function outdoorObject(S: OutdoorRec, g: THREE.Group): void {
  if (S.kind === 'umbrella') {
    const U = OUTDOOR_PROPS.umbrella;
    const u = new THREE.Group(); u.name = 'umb'; g.add(u);
    const metal = cm('#9aa1a8', 0.35, 0.7), dark = cm('#24262a', 0.5), cloth = cm('#2f5d8a', 0.7, 0, { side: THREE.DoubleSide });
    const shaft = mesh(new THREE.CylinderGeometry(0.0065, 0.0065, U.shaft + 0.02, 10), metal); shaft.position.y = (U.shaft - 0.02) / 2; u.add(shaft);
    // the crook handle under the fist
    const grip = mesh(new THREE.CylinderGeometry(0.015, 0.015, U.handle, 12), dark); grip.position.y = -U.handle / 2 + 0.03; u.add(grip);
    const crook = mesh(new THREE.TorusGeometry(0.045, 0.014, 8, 16, Math.PI), dark); crook.position.set(-0.045, -U.handle + 0.03, 0); crook.rotation.z = Math.PI; u.add(crook);
    const ferrule = mesh(new THREE.CylinderGeometry(0.002, 0.007, 0.05, 8), metal); ferrule.position.y = U.shaft + 0.03; u.add(ferrule);
    const runner = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.035, 12), dark, 'runner'); u.add(runner);
    for (let i = 0; i < U.ribs; i++) { u.add(mesh(new THREE.CylinderGeometry(0.0025, 0.0025, 1, 5), metal, `rib_${i}`)); u.add(mesh(new THREE.CylinderGeometry(0.002, 0.002, 1, 5), metal, `str_${i}`)); }
    // the canopy: a fan of panels from the top to the ribs' tips (3 rings per rib), its vertices set per frame
    const nR = 3, n = U.ribs * 2;
    const pos = new Float32Array((1 + n * nR) * 3);
    const idx: number[] = [];
    for (let a = 0; a < n; a++) {
      const b = (a + 1) % n;
      idx.push(0, 1 + a * nR, 1 + b * nR);
      for (let r = 0; r < nR - 1; r++) { const a0 = 1 + a * nR + r, a1 = a0 + 1, b0 = 1 + b * nR + r, b1 = b0 + 1; idx.push(a0, a1, b1, a0, b1, b0); }
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx);
    const can = mesh(geo, cloth, 'canopy'); u.add(can);
    // the rain: streaks round the walker (world), instanced
    const rain = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0035, 0.0035, 0.28, 4), new THREE.MeshBasicMaterial({ color: '#b9d4ea', transparent: true, opacity: 0.6 }), RAIN_N);
    rain.name = 'rain'; rain.frustumCulled = false; rain.visible = false; g.add(rain);
    return;
  }
  if (S.kind === 'kite') {
    const K = OUTDOOR_PROPS.kite;
    const kt = new THREE.Group(); kt.name = 'kite'; g.add(kt);
    // (the kite's plane: local XY, +Y its top, +Z its face toward the flyer)
    const T = new THREE.Vector3(0, K.top, 0), B = new THREE.Vector3(0, -K.bottom, 0), Lp = new THREE.Vector3(K.half, K.across, 0), Rp = new THREE.Vector3(-K.half, K.across, 0), O = new THREE.Vector3(0, K.across, 0);
    const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, col: string) => { const geo = new THREE.BufferGeometry().setFromPoints([a, b, c]); geo.computeVertexNormals(); kt.add(mesh(geo, cm(col, 0.6, 0, { side: THREE.DoubleSide }))); };
    tri(T, Lp, O, '#d9412e'); tri(T, O, Rp, '#f2c230'); tri(O, Lp, B, '#f2c230'); tri(O, B, Rp, '#d9412e');
    const spar = cm('#5a3d22', 0.8);
    const s1 = mesh(new THREE.CylinderGeometry(0.005, 0.005, 1, 5), spar); rod(s1, T, B); kt.add(s1);
    const s2 = mesh(new THREE.CylinderGeometry(0.005, 0.005, 1, 5), spar); rod(s2, Lp, Rp); kt.add(s2);
    const tailM = cm('#e8e3da', 0.8), bowM = [cm('#3b7fd1', 0.6, 0, { side: THREE.DoubleSide }), cm('#d9412e', 0.6, 0, { side: THREE.DoubleSide })];
    for (let i = 0; i < 8; i++) g.add(mesh(new THREE.CylinderGeometry(0.003, 0.003, 1, 4), tailM, `tail_${i}`));
    for (let i = 0; i < K.bows; i++) { const b = mesh(new THREE.ConeGeometry(0.035, 0.07, 3), bowM[i % 2], `bow_${i}`); g.add(b); }
    const lineM = cm('#f4f1ec', 0.7);
    for (let i = 0; i < 17; i++) g.add(mesh(new THREE.CylinderGeometry(0.003, 0.003, 1, 4), lineM, `line_${i}`));
    const reel = new THREE.Group(); reel.name = 'reel'; g.add(reel);
    const drum = mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.05, 18), cm('#c9a36a', 0.7)); reel.add(drum);
    for (const y of [-0.028, 0.028]) { const f = mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.006, 18), cm('#8a5a2b', 0.7)); f.position.y = y; reel.add(f); }
    const wound = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.046, 18), cm('#f4f1ec', 0.8)); reel.add(wound);
    const knob = mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.04, 8), cm('#24262a', 0.5), 'reel_knob'); knob.position.set(0.05, 0.045, 0); reel.add(knob);
    return;
  }
  if (S.kind === 'snowman') {
    const snow = cm('#f3f6f8', 0.95), coal = cm('#1d1e21', 0.6), speck = cm('#8d97a0', 0.9);
    const ball = (name: string, nS: number) => {
      const b = new THREE.Group(); b.name = name; g.add(b);
      b.add(mesh(new THREE.SphereGeometry(1, 28, 20), snow));
      // speckles (twigs, grit) on its surface: they show the ball turning
      for (let i = 0; i < nS; i++) { const a = i * 2.39996, z = 1 - (2 * (i + 0.5)) / nS, r = Math.sqrt(1 - z * z); const s = mesh(new THREE.SphereGeometry(0.06, 6, 4), speck); s.position.set(Math.cos(a) * r * 0.97, z * 0.97, Math.sin(a) * r * 0.97); s.scale.set(1, 1, 0.35); s.lookAt(0, 0, 0); b.add(s); }
      return b;
    };
    ball('sm_base', 18); ball('sm_mid', 10); ball('sm_head', 6);
    // the face (coal eyes, a coal smile) and the buttons, shown once each ball is on the stack
    const face = new THREE.Group(); face.name = 'sm_face'; g.add(face);
    for (const x of [-0.045, 0.045]) { const e = mesh(new THREE.SphereGeometry(0.014, 8, 6), coal); e.position.set(x, 0.035, 0); face.add(e); }
    for (let i = 0; i < 5; i++) { const a = ((i - 2) / 2) * 0.7; const e = mesh(new THREE.SphereGeometry(0.008, 6, 4), coal); e.position.set(Math.sin(a) * 0.06, -0.035 - Math.cos(a) * 0.012 + 0.012, 0); face.add(e); }
    const btn = new THREE.Group(); btn.name = 'sm_buttons'; g.add(btn);
    for (const y of [-0.06, 0.03, 0.12]) { const e = mesh(new THREE.SphereGeometry(0.017, 8, 6), coal); e.position.set(0, y, 0); btn.add(e); }
    const wood = cm('#6b4a2b', 0.9);
    for (const s of ['l', 'r']) { g.add(mesh(new THREE.CylinderGeometry(0.009, 0.012, 1, 6), wood, `stick_${s}`)); g.add(mesh(new THREE.CylinderGeometry(0.005, 0.007, 1, 5), wood, `twig_${s}`)); }
    const car = mesh(new THREE.ConeGeometry(0.019, 1, 12), cm('#ee7a1f', 0.6), 'carrot'); g.add(car);
    // the scenery: the snow field, the rolled trail, the mound
    for (const [x, z, , kind] of S.spots ?? []) {
      if (kind === 10) {
        const f = mesh(new THREE.CircleGeometry(OUTDOOR_PROPS.snowman.field, 48), cm('#e9eef2', 0.97)); f.rotation.x = -Math.PI / 2; f.position.set(x, 0.004, z); f.castShadow = false; g.add(f);
      } else if (kind === 11 || kind === 12) {
        const M = kind === 11 ? OUTDOOR_PROPS.snowman.mound : OUTDOOR_PROPS.snowman.drift;
        const m = mesh(new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), cm('#f0f4f7', 0.97)); m.scale.set(M.r, M.h, M.r); m.position.set(x, 0, z); g.add(m);
      }
    }
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(2 * 24 * 3), 3));
    const ti: number[] = []; for (let i = 0; i < 23; i++) ti.push(2 * i, 2 * i + 1, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 2);
    trailGeo.setIndex(ti);
    const trail = mesh(trailGeo, cm('#b9c4c9', 0.97, 0, { side: THREE.DoubleSide }), 'sm_trail'); trail.castShadow = false; g.add(trail);
    return;
  }
  // the phone and the thumbs
  const PH = OUTDOOR_PROPS.phone;
  const ph = new THREE.Group(); ph.name = 'tw_phone'; g.add(ph);
  ph.add(mesh(new THREE.BoxGeometry(PH.w, PH.h, PH.t), cm('#22262b', 0.5)));
  const scr = mesh(new THREE.PlaneGeometry(PH.w - 0.008, PH.h - 0.014), cm('#8fb8e0', 0.3, 0, { emissive: '#3d6d99', emissiveIntensity: 0.5 })); scr.position.z = PH.t / 2 + 0.0005; ph.add(scr);
  // (message bubbles on the screen)
  for (let i = 0; i < 4; i++) { const b = mesh(new THREE.PlaneGeometry(0.036, 0.012), cm(i % 2 ? '#f4f1ec' : '#5fb36a', 0.4, 0, { emissive: i % 2 ? '#8a8a8a' : '#2f6a38', emissiveIntensity: 0.4 })); b.position.set(i % 2 ? -0.01 : 0.01, 0.05 - i * 0.02, PH.t / 2 + 0.001); ph.add(b); }
  const kb = mesh(new THREE.PlaneGeometry(PH.w - 0.012, 0.04), cm('#d7dde3', 0.4, 0, { emissive: '#7d8790', emissiveIntensity: 0.4 })); kb.position.set(0, -0.045, PH.t / 2 + 0.001); ph.add(kb);
  const skin = cm('#d9b38c', 0.6);
  for (const s of ['l', 'r']) { const th = mesh(new THREE.CapsuleGeometry(0.0085, 0.035, 4, 8), skin, `thumb_${s}`); g.add(th); const dot = mesh(new THREE.CircleGeometry(0.006, 10), cm('#ffffff', 0.2, 0, { emissive: '#ffffff', emissiveIntensity: 0.8 }), `tap_${s}`); g.add(dot); }
}

/** Poses a record's props at tMs. */
export function outdoorPose(o: THREE.Group, S: OutdoorRec, tMs: number, dx: number, dz: number): void {
  o.visible = true;
  o.position.set(dx, 0, dz); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1);
  const row = rowAt(S.path, tMs);
  const nS = 1 + 3 * S.np;
  const get = (nm: string) => o.getObjectByName(nm);
  if (S.kind === 'umbrella') {
    const U = OUTDOOR_PROPS.umbrella;
    const grip = pt(row, 0), top = pt(row, 1);
    const ax = top.clone().sub(grip).normalize();
    const open = row[nS] ?? 0, ru = row[nS + 1] ?? 0.24, rain = row[nS + 2] ?? 0;
    const u = get('umb');
    if (!u) return;
    u.position.copy(grip); u.quaternion.setFromUnitVectors(Y, ax);
    const runner = u.getObjectByName('runner'); if (runner) runner.position.set(0, ru, 0);
    // the ribs hinge at the top: folded along the shaft (4 deg) to spread (U.open deg from the shaft, pointing down)
    const phi = ((4 + (U.open - 4) * open) * Math.PI) / 180;
    const T = new THREE.Vector3(0, U.shaft, 0);
    const ribPt = (a: number, f: number) => {
      // (a slight dome: the rib bends down toward its tip as it opens)
      const ph2 = phi + 0.22 * open * f;
      return T.clone().add(new THREE.Vector3(Math.sin(ph2) * Math.cos(a), -Math.cos(ph2), Math.sin(ph2) * Math.sin(a)).multiplyScalar(U.rib * f));
    };
    for (let i = 0; i < U.ribs; i++) {
      const a = (i / U.ribs) * Math.PI * 2;
      const rib = u.getObjectByName(`rib_${i}`); if (rib) rod(rib, T, ribPt(a, 1));
      const st = u.getObjectByName(`str_${i}`); if (st) rod(st, new THREE.Vector3(Math.cos(a) * 0.01, ru, Math.sin(a) * 0.01), ribPt(a, 0.5));
    }
    const can = u.getObjectByName('canopy') as THREE.Mesh | undefined;
    if (can) {
      const pos = can.geometry.getAttribute('position') as THREE.BufferAttribute;
      pos.setXYZ(0, T.x, T.y, T.z);
      const n = U.ribs * 2, nR = 3;
      for (let a = 0; a < n; a++) {
        const ang = (a / n) * Math.PI * 2;
        const mid = a % 2 === 1;
        for (let r = 0; r < nR; r++) {
          const f = (r + 1) / nR;
          // (between the ribs the cloth sags a little and the hem scallops in)
          const p = ribPt(ang, f * (mid ? 0.96 : 1));
          if (mid) p.y -= 0.012 * open * f;
          // closed: the cloth bunched round the shaft
          const shrink = 1 - 0.55 * (1 - open) * (mid ? 1 : 0.6);
          p.x *= shrink; p.z *= shrink;
          pos.setXYZ(1 + a * nR + r, p.x, p.y, p.z);
        }
      }
      pos.needsUpdate = true;
      can.geometry.computeVertexNormals();
      can.geometry.computeBoundingSphere();
    }
    const rn = get('rain') as THREE.InstancedMesh | undefined;
    if (rn) {
      rn.visible = rain > 0.5;
      if (rn.visible) {
        const m = new THREE.Matrix4(), q = new THREE.Quaternion();
        const R = U.rib * Math.sin(phi) + 0.02, cy = grip.y + (U.shaft - U.rib * Math.cos(phi)) * ax.y;
        for (let i = 0; i < RAIN_N; i++) {
          // (a fixed scatter round the umbrella's top, each streak falling at RAIN_V with its own phase)
          const hx = Math.sin(i * 12.9898) * 43758.5453, hz = Math.sin(i * 78.233) * 12543.123, hp = Math.sin(i * 37.719) * 9631.77;
          const fx = (hx - Math.floor(hx)) * 2 - 1, fz = (hz - Math.floor(hz)) * 2 - 1, fp = hp - Math.floor(hp);
          const x = top.x + fx * RAIN_BOX, z = top.z + fz * RAIN_BOX;
          let y = RAIN_H - ((tMs / 1000) * RAIN_V + fp * RAIN_H) % RAIN_H;
          // (none under the open canopy)
          if (open > 0.6 && Math.hypot(x - top.x, z - top.z) < R && y < cy) y = -1;
          m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, y < 0 ? 0.0001 : 1, 1));
          rn.setMatrixAt(i, m);
        }
        rn.instanceMatrix.needsUpdate = true;
      }
    }
    return;
  }
  if (S.kind === 'kite') {
    const K = OUTDOOR_PROPS.kite;
    const c = pt(row, 0), axP = pt(row, 1), pin = pt(row, 2), kc = pt(row, 3);
    const sway = row[nS] ?? 0, spin = row[nS + 1] ?? 0;
    const reel = get('reel');
    if (reel) { reel.position.copy(c); reel.quaternion.setFromUnitVectors(Y, axP.clone().sub(c).normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(Y, (spin * Math.PI) / 180)); }
    // the kite faces down its line (tipped back 25 deg into the wind), its top up, rolled by its sway
    const toward = pin.clone().sub(kc).normalize();
    const flat = toward.clone().setY(0).normalize();
    const face = flat.clone().multiplyScalar(Math.cos(0.44)).add(new THREE.Vector3(0, -Math.sin(0.44), 0)).normalize();
    const up0 = Y.clone().addScaledVector(face, -face.y).normalize();
    const x0 = new THREE.Vector3().crossVectors(up0, face).normalize();
    const kt = get('kite');
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x0, up0, face)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (sway * Math.PI) / 180));
    if (kt) { kt.position.copy(kc); kt.quaternion.copy(q); }
    // the line: the reel to the pinch, the pinch to the kite's bridle (a slight sag)
    const bridle = kc.clone().add(new THREE.Vector3(0, K.across, 0.02).applyQuaternion(q));
    const pts: THREE.Vector3[] = [c.clone().add(new THREE.Vector3(0, 0.05, 0))];
    const L = pin.distanceTo(bridle);
    for (let i = 0; i <= 16; i++) { const u = i / 16; const p = pin.clone().lerp(bridle, u); p.y -= 4 * 0.025 * L * u * (1 - u); pts.push(p); }
    for (let i = 0; i < 17; i++) { const s = get(`line_${i}`); if (s) rod(s, pts[i], pts[i + 1]); }
    // the tail: from the kite's bottom, trailing down and back with a wave
    const bottom = kc.clone().add(new THREE.Vector3(0, -K.bottom, 0).applyQuaternion(q));
    const back = face.clone().negate();
    const tp: THREE.Vector3[] = [bottom];
    for (let i = 1; i <= 8; i++) {
      const u = i / 8;
      const w = 0.09 * u * Math.sin(tMs / 160 - u * 5);
      tp.push(bottom.clone().add(new THREE.Vector3(0, -K.tail * u * 0.85, 0)).addScaledVector(back, K.tail * u * 0.45).addScaledVector(x0, w));
    }
    for (let i = 0; i < 8; i++) { const s = get(`tail_${i}`); if (s) rod(s, tp[i], tp[i + 1]); }
    for (let i = 0; i < K.bows; i++) { const b = get(`bow_${i}`); if (b) { b.position.copy(tp[1 + i]); b.quaternion.setFromUnitVectors(Y, x0); } }
    return;
  }
  if (S.kind === 'snowman') {
    const bc = pt(row, 0), axle = pt(row, 1).sub(bc).normalize(), mc = pt(row, 2), hc = pt(row, 3);
    const rB = row[nS] ?? 0.3, rM = row[nS + 1] ?? 0.21, rH = row[nS + 2] ?? 0.14, spin = row[nS + 3] ?? 0;
    const place = (nm: string, c: THREE.Vector3, r: number, q?: THREE.Quaternion) => { const b = get(nm); if (b) { b.position.copy(c); b.scale.setScalar(r); if (q) b.quaternion.copy(q); } };
    place('sm_base', bc, rB, new THREE.Quaternion().setFromAxisAngle(axle, (spin * Math.PI) / 180));
    place('sm_mid', mc, rM); place('sm_head', hc, rH);
    // the face toward the walker (the axle's left x up), once the head is on the middle; the buttons once the middle is on the base
    const toward = new THREE.Vector3().crossVectors(Y, axle).normalize();
    const qF = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), toward);
    const onM = Math.abs(mc.y - (2 * rB - 0.03 + rM)) < 0.01 && Math.hypot(mc.x - bc.x, mc.z - bc.z) < 0.01;
    const onH = onM && Math.abs(hc.y - (mc.y + rM - 0.02 + rH)) < 0.01 && Math.hypot(hc.x - mc.x, hc.z - mc.z) < 0.01;
    const face = get('sm_face'); if (face) { face.visible = onH; face.position.copy(hc).addScaledVector(toward, rH * 0.93); face.quaternion.copy(qF); }
    const btn = get('sm_buttons'); if (btn) { btn.visible = onM; btn.position.copy(mc).addScaledVector(toward, rM * 0.96); btn.quaternion.copy(qF); }
    for (const [i, s] of (['l', 'r'] as const).entries()) {
      const a = pt(row, 4 + 2 * i), b = pt(row, 5 + 2 * i);
      const st = get(`stick_${s}`); if (st) rod(st, a, b);
      const tw = get(`twig_${s}`);
      if (tw) { const m = a.clone().lerp(b, 0.72); const d = b.clone().sub(a).normalize(); const side = new THREE.Vector3().crossVectors(d, Y).normalize(); if (side.lengthSq() < 0.5) side.set(1, 0, 0); rod(tw, m, m.clone().addScaledVector(d, 0.08).addScaledVector(Y, 0.06).addScaledVector(side, 0.02)); }
    }
    const ca = pt(row, 8), cb = pt(row, 9);
    const car = get('carrot'); if (car) { car.position.copy(ca).lerp(cb, 0.5); car.scale.set(1, Math.max(1e-3, ca.distanceTo(cb)), 1); car.quaternion.setFromUnitVectors(Y, cb.clone().sub(ca).normalize()); }
    // the trail: where the ball rolled, from its first spot to the base, as wide as the ball's contact
    const tr = get('sm_trail') as THREE.Mesh | undefined;
    if (tr && S.path.length) {
      const p0 = pt(S.path[0], 0), r0 = S.path[0][nS] ?? 0.11;
      const pos = tr.geometry.getAttribute('position') as THREE.BufferAttribute;
      const span = bc.clone().sub(p0).setY(0);
      const dir = span.lengthSq() > 1e-6 ? span.clone().normalize() : new THREE.Vector3().crossVectors(axle, Y).normalize().negate();
      const side = new THREE.Vector3().crossVectors(Y, dir).normalize();
      for (let i = 0; i < 24; i++) {
        const u = i / 23;
        const c = p0.clone().addScaledVector(span, u);
        const w = 0.45 * (r0 + (rB - r0) * u);
        pos.setXYZ(2 * i, c.x + side.x * w, 0.006, c.z + side.z * w);
        pos.setXYZ(2 * i + 1, c.x - side.x * w, 0.006, c.z - side.z * w);
      }
      pos.needsUpdate = true; tr.geometry.computeVertexNormals(); tr.geometry.computeBoundingSphere();
      tr.visible = span.length() > 0.05;
    }
    return;
  }
  // the phone and the thumbs
  const PH = OUTDOOR_PROPS.phone;
  const oc = pt(row, 0), up = pt(row, 1).sub(oc).normalize(), n = pt(row, 2).sub(oc).normalize();
  const x = new THREE.Vector3().crossVectors(up, n).normalize();
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, up, n));
  const ph = get('tw_phone'); if (ph) { ph.position.copy(oc); ph.quaternion.copy(q); }
  const who = row[nS + 2] ?? 0;
  for (const [i, s] of (['l', 'r'] as const).entries()) {
    const tap = row[nS + i] ?? 0;
    const th = get(`thumb_${s}`), dot = get(`tap_${s}`);
    const shown = who === 0 || (who === 1 && s === 'l') || (who === 2 && s === 'r');
    const sx = s === 'l' ? 1 : -1;
    // (the thumb's tip over the keyboard, from the phone's lower side inward and up; it dips onto the screen at a tap)
    const tip = oc.clone().addScaledVector(x, -sx * 0.012 * (who === 0 ? 1 : 0)).addScaledVector(up, -0.04).addScaledVector(n, PH.t / 2 + 0.009 - 0.008 * tap);
    const base = tip.clone().addScaledVector(x, -sx * 0.045).addScaledVector(up, -0.035).addScaledVector(n, 0.006);
    if (th) { th.visible = shown; th.position.copy(tip).lerp(base, 0.5); th.quaternion.setFromUnitVectors(Y, tip.clone().sub(base).normalize()); }
    if (dot) { dot.visible = shown && tap > 0.55; dot.position.copy(oc).addScaledVector(x, -sx * 0.012).addScaledVector(up, -0.04).addScaledVector(n, PH.t / 2 + 0.0015); dot.quaternion.copy(q); }
  }
}
