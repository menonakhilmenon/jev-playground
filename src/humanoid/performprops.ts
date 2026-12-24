// The perform props (perform.ts, docs/perform.md), drawn by props.ts's held layer (clip.held kind 'mlb', their
// records per sample [tMs, points x, y, z ..., world]): the whiteboard on its stand with the ink written on it, the
// marker and its cap, the conductor's baton and music stand, the magician's cards, side table and top hat, wand,
// rabbit and coin. A scalar a record carries is a point: the record's first point + its normal * the value.
import * as THREE from 'three';

export const PERFORM_OBJECTS = new Set(['whiteboard', 'marker', 'baton', 'musicstand', 'cards', 'magictable', 'wand', 'rabbit', 'coin']);
/** Mirrored from perform.ts (WHITEBOARD.board, WHITEBOARD.marker, MAGIC). */
export const PERFORM_PROPS = {
  board: { w: 1.7, h: 0.92, t: 0.025, face: 0.003, ink: 0.0016, inkW: 0.0042, ink2: '#1d3fa8' },
  marker: { r: 0.0085, cap: '#163a9c', body: '#3b72dc' },
  baton: { r0: 0.0035, r1: 0.0012, handle: 0.06 },
  stand: { w: 0.48, d: 0.32 },
  card: { w: 0.085, h: 0.12, n: 15 },
  table: { r: 0.22 }, hat: { crown: 0.17, r: 0.085, brim: 0.14 },
  coin: { r: 0.02 },
} as const;

type Rec = { path: readonly (readonly number[])[] };
const cm = (color: string, rough = 0.6, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
const Y = new THREE.Vector3(0, 1, 0);
/** A record's points at a time (linear between its samples; before the first sample: the first). */
function rowAt(path: readonly (readonly number[])[], t: number, from = 0): THREE.Vector3[] {
  const n = path.length;
  let a = path[from], c = path[from], u = 0;
  if (t >= path[n - 1][0]) a = c = path[n - 1];
  else if (t > path[from][0]) {
    let lo = from, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m][0] <= t) lo = m; else hi = m; }
    a = path[lo]; c = path[hi]; u = (t - a[0]) / Math.max(1e-6, c[0] - a[0]);
  }
  const out: THREE.Vector3[] = [];
  for (let q = 1; q + 2 < a.length; q += 3) out.push(new THREE.Vector3(a[q] + (c[q] - a[q]) * u, a[q + 1] + (c[q + 1] - a[q + 1]) * u, a[q + 2] + (c[q + 2] - a[q + 2]) * u));
  return out;
}
/** A scalar carried as a point (perform.ts enc). */
const dec = (c: THREE.Vector3, nrm: THREE.Vector3, p: THREE.Vector3) => p.clone().sub(c).dot(nrm);
/** A rod (unit length along +Y, centred) between two points. */
function rod(o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  const d = b.clone().sub(a), L = Math.max(1e-4, d.length());
  o.position.copy(a).lerp(b, 0.5);
  o.scale.set(1, L, 1);
  o.quaternion.setFromUnitVectors(Y, d.normalize());
}
/** A frame's quaternion from its +Z (normal) and a hint for its +Y. */
function quatZY(z: THREE.Vector3, yHint: THREE.Vector3): THREE.Quaternion {
  const zz = z.clone().normalize();
  const yy = yHint.clone().addScaledVector(zz, -yHint.dot(zz)).normalize();
  const xx = new THREE.Vector3().crossVectors(yy, zz).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xx, yy, zz));
}
const mesh = (geo: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], name?: string) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; o.receiveShadow = true; if (name) o.name = name; o.frustumCulled = false; return o; };

export function performObject(h: { object: string; mlb?: Rec }, g: THREE.Group): void {
  const P = h.mlb?.path ?? [];
  if (h.object === 'whiteboard') return boardObject(g, P);
  if (h.object === 'marker') {
    g.add(mesh(new THREE.CylinderGeometry(PERFORM_PROPS.marker.r, PERFORM_PROPS.marker.r, 1, 12), cm(PERFORM_PROPS.marker.body, 0.4), 'mk_body'));
    g.add(mesh(new THREE.CylinderGeometry(PERFORM_PROPS.marker.r * 0.45, PERFORM_PROPS.marker.r * 0.85, 1, 10), cm('#2b2b2b', 0.5), 'mk_tip'));
    g.add(mesh(new THREE.CylinderGeometry(PERFORM_PROPS.marker.r * 1.12, PERFORM_PROPS.marker.r * 1.12, 1, 12), cm(PERFORM_PROPS.marker.cap, 0.45), 'mk_cap'));
    return;
  }
  if (h.object === 'baton') {
    const B = PERFORM_PROPS.baton;
    g.add(mesh(new THREE.CylinderGeometry(B.r1, B.r0, 1, 8), cm('#f4f1e8', 0.35), 'bt_shaft'));
    g.add(mesh(new THREE.CylinderGeometry(0.0075, 0.0055, 1, 12), cm('#a8784a', 0.7), 'bt_handle'));
    return;
  }
  if (h.object === 'wand') {
    g.add(mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 1, 10), cm('#141414', 0.3), 'wd_shaft'));
    g.add(mesh(new THREE.CylinderGeometry(0.0062, 0.0062, 1, 10), cm('#f5f5f5', 0.3), 'wd_tip0'));
    g.add(mesh(new THREE.CylinderGeometry(0.0062, 0.0062, 1, 10), cm('#f5f5f5', 0.3), 'wd_tip1'));
    return;
  }
  if (h.object === 'musicstand' && P.length) return standObject(g, P);
  if (h.object === 'magictable' && P.length) return tableObject(g, P);
  if (h.object === 'cards') {
    const C = PERFORM_PROPS.card;
    // (+Z the back: red with a white border; -Z the face: white with a pip)
    for (let i = 0; i < C.n; i++) {
      const c = new THREE.Group(); c.name = `card_${i}`;
      const back = mesh(new THREE.PlaneGeometry(C.w, C.h), cm('#b3242c', 0.55)); back.position.z = 0.0002; c.add(back);
      const face = mesh(new THREE.PlaneGeometry(C.w, C.h), cm('#fbfaf6', 0.5)); face.rotation.y = Math.PI; face.position.z = -0.0002; c.add(face);
      const pip = new THREE.Mesh(new THREE.CircleGeometry(0.012, 4), cm(i % 2 ? '#c21f2b' : '#1b1b1b', 0.5));
      pip.rotation.y = Math.PI; pip.position.z = -0.0006; c.add(pip);
      g.add(c);
    }
    return;
  }
  if (h.object === 'rabbit') {
    const fur = cm('#f7f5f1', 0.9), pink = cm('#f2b8c0', 0.8), eye = cm('#1a1a1a', 0.3);
    const r = new THREE.Group(); r.name = 'rb';
    for (const sx of [-1, 1]) {
      const ear = mesh(new THREE.SphereGeometry(1, 10, 8), fur); ear.scale.set(0.011, 0.03, 0.007); ear.position.set(sx * 0.012, -0.028, 0); ear.rotation.z = sx * 0.12; r.add(ear);
      const inner = mesh(new THREE.SphereGeometry(1, 8, 6), pink); inner.scale.set(0.006, 0.022, 0.003); inner.position.set(sx * 0.012, -0.03, 0.005); r.add(inner);
      const e = mesh(new THREE.SphereGeometry(0.0045, 8, 6), eye); e.position.set(sx * 0.014, -0.068, 0.027); r.add(e);
    }
    const head = mesh(new THREE.SphereGeometry(0.031, 14, 10), fur); head.position.set(0, -0.072, 0.006); r.add(head);
    const nose = mesh(new THREE.SphereGeometry(0.005, 8, 6), pink); nose.position.set(0, -0.078, 0.036); r.add(nose);
    const body = mesh(new THREE.SphereGeometry(1, 16, 12), fur); body.scale.set(0.038, 0.048, 0.036); body.position.set(0, -0.11, -0.004); r.add(body);
    for (const sx of [-1, 1]) { const ft = mesh(new THREE.SphereGeometry(1, 8, 6), fur); ft.scale.set(0.011, 0.008, 0.018); ft.position.set(sx * 0.018, -0.148, 0.012); r.add(ft); }
    g.add(r);
    return;
  }
  if (h.object === 'coin') {
    g.add(mesh(new THREE.CylinderGeometry(PERFORM_PROPS.coin.r, PERFORM_PROPS.coin.r, 0.0022, 20), cm('#e2b64a', 0.25, 0.85), 'coin'));
  }
}

export function performPose(o: THREE.Group, h: { object: string }, M: Rec, tMs: number, dx: number, dz: number): void {
  const P = M.path;
  o.position.set(dx, 0, dz); o.rotation.set(0, 0, 0); o.visible = true;
  if (!P.length) { o.visible = false; return; }
  if (h.object === 'whiteboard') { boardPose(o, P, tMs); return; }
  if (h.object === 'musicstand' || h.object === 'magictable') return;
  if (h.object === 'rabbit' && tMs < P[0][0]) { o.visible = false; return; }
  const X = rowAt(P, tMs);
  const get = (nm: string) => o.getObjectByName(nm);
  if (h.object === 'marker' && X.length >= 4) {
    const [back, tip, ca, cb] = X;
    const ax = tip.clone().sub(back).normalize();
    rod(get('mk_body')!, back, tip.clone().addScaledVector(ax, -0.012));
    rod(get('mk_tip')!, tip, tip.clone().addScaledVector(ax, -0.012));
    rod(get('mk_cap')!, ca, cb);
    return;
  }
  if ((h.object === 'baton' || h.object === 'wand') && X.length >= 2) {
    const [b, tip] = X;
    const ax = tip.clone().sub(b).normalize();
    if (h.object === 'baton') {
      rod(get('bt_shaft')!, b, tip);
      rod(get('bt_handle')!, b.clone().addScaledVector(ax, -0.012), b.clone().addScaledVector(ax, PERFORM_PROPS.baton.handle));
    } else {
      rod(get('wd_shaft')!, b, tip);
      rod(get('wd_tip0')!, b, b.clone().addScaledVector(ax, 0.035));
      rod(get('wd_tip1')!, tip.clone().addScaledVector(ax, -0.035), tip);
    }
    return;
  }
  if (h.object === 'rabbit' && X.length >= 3) {
    const [top, dn, fc] = X;
    const r = get('rb')!;
    r.position.copy(top);
    r.quaternion.copy(quatZY(fc.clone().sub(top), top.clone().sub(dn)));
    return;
  }
  if (h.object === 'coin' && X.length >= 4) {
    const [c, pn, , sp] = X;
    const nrm = pn.clone().sub(c).normalize();
    const s = Math.round(dec(c, nrm, sp));
    const coin = get('coin')!;
    coin.visible = s !== 2;
    coin.position.copy(c);
    coin.quaternion.setFromUnitVectors(Y, nrm);
    return;
  }
  if (h.object === 'cards' && X.length >= 8) cardsPose(o, X);
}

// ---------- the whiteboard ----------
/** The board's frame from its record's first row: the panel's centre on the pen's plane, its normal (toward the writer), its writing direction. */
function boardFrame(P: readonly (readonly number[])[]): { c: THREE.Vector3; n: THREE.Vector3; u: THREE.Vector3 } {
  const r = P[0];
  const c = new THREE.Vector3(r[1], r[2], r[3]);
  return { c, n: new THREE.Vector3(r[4], r[5], r[6]).sub(c).normalize(), u: new THREE.Vector3(r[7], r[8], r[9]).sub(c).normalize() };
}
function boardObject(g: THREE.Group, P: readonly (readonly number[])[]): void {
  if (!P.length) return;
  const B = PERFORM_PROPS.board;
  const { c, n, u } = boardFrame(P);
  const b = new THREE.Group(); b.name = 'wb_board';
  // the board's local frame: x along the writing (u), y up, z its normal (toward the writer); the panel's face B.face behind the pen's plane
  b.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, new THREE.Vector3().crossVectors(n, u).normalize(), n));
  b.position.copy(c);
  const panel = mesh(new THREE.BoxGeometry(B.w, B.h, B.t), cm('#fbfbf8', 0.25, 0.02));
  panel.position.z = -B.face - B.t / 2; b.add(panel);
  const alu = cm('#b9bec4', 0.35, 0.7);
  for (const [w, hh, x, y] of [[B.w + 0.04, 0.02, 0, B.h / 2 + 0.01], [B.w + 0.04, 0.02, 0, -B.h / 2 - 0.01], [0.02, B.h, B.w / 2 + 0.01, 0], [0.02, B.h, -B.w / 2 - 0.01, 0]] as const) {
    const e = mesh(new THREE.BoxGeometry(w, hh, B.t + 0.008), alu); e.position.set(x, y, -B.face - B.t / 2 + 0.002); b.add(e);
  }
  // the tray under the panel, a spare marker and an eraser on it
  const tray = mesh(new THREE.BoxGeometry(B.w * 0.6, 0.012, 0.06), alu); tray.position.set(0, -B.h / 2 - 0.03, 0.02 - B.face); b.add(tray);
  const spare = mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.12, 10), cm('#c8312b', 0.45)); spare.rotation.z = Math.PI / 2; spare.position.set(-0.2, -B.h / 2 - 0.015, 0.025 - B.face); b.add(spare);
  const eraser = mesh(new THREE.BoxGeometry(0.11, 0.025, 0.045), cm('#2f3b57', 0.8)); eraser.position.set(0.15, -B.h / 2 - 0.012, 0.025 - B.face); b.add(eraser);
  // the stand: two legs from the panel's bottom corners to the floor, a foot bar on wheels each
  const floorY = -c.y;
  const legM = cm('#8e949b', 0.4, 0.6);
  for (const sx of [-1, 1]) {
    const x = sx * (B.w / 2 - 0.08);
    const leg = mesh(new THREE.CylinderGeometry(0.014, 0.014, 1, 10), legM);
    rod(leg, new THREE.Vector3(x, B.h / 2, -B.face - B.t - 0.02), new THREE.Vector3(x, floorY + 0.06, -B.face - B.t - 0.02)); b.add(leg);
    const ft = mesh(new THREE.BoxGeometry(0.04, 0.03, 0.62), legM); ft.position.set(x, floorY + 0.06, -B.face - B.t - 0.02); b.add(ft);
    for (const sz of [-1, 1]) { const w = mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.02, 12), cm('#222', 0.6)); w.rotation.z = Math.PI / 2; w.position.set(x, floorY + 0.025, -B.face - B.t - 0.02 + sz * 0.28); b.add(w); }
  }
  g.add(b);
  // the ink: a ribbon per stroke segment (world), drawn up to the time
  const rows = P.slice(1);
  const pos: number[] = [], times: number[] = [];
  const side = new THREE.Vector3();
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], z = rows[i];
    if (z[0] - a[0] > 25) continue;
    const pa = new THREE.Vector3(a[1], a[2], a[3]).addScaledVector(n, -B.ink + 0.0005), pz = new THREE.Vector3(z[1], z[2], z[3]).addScaledVector(n, -B.ink + 0.0005);
    const d = pz.clone().sub(pa);
    if (d.lengthSq() < 1e-10) continue;
    side.crossVectors(n, d).normalize().multiplyScalar(B.inkW / 2);
    // (extended a little along the stroke so the joints close)
    const ext = d.clone().normalize().multiplyScalar(B.inkW * 0.3);
    const a0 = pa.clone().sub(ext), z0 = pz.clone().add(ext);
    const q = [a0.clone().add(side), a0.clone().sub(side), z0.clone().add(side), z0.clone().sub(side)];
    for (const k of [0, 1, 2, 2, 1, 3]) pos.push(q[k].x, q[k].y, q[k].z);
    times.push(z[0]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  const ink = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: B.ink2, side: THREE.DoubleSide }));
  ink.name = 'wb_ink'; ink.frustumCulled = false;
  ink.userData.times = times;
  geo.setDrawRange(0, 0);
  g.add(ink);
}
function boardPose(o: THREE.Group, _P: readonly (readonly number[])[], tMs: number): void {
  const ink = o.getObjectByName('wb_ink') as THREE.Mesh | undefined;
  if (!ink) return;
  const times = ink.userData.times as number[];
  let lo = 0, hi = times.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (times[m] <= tMs) lo = m + 1; else hi = m; }
  ink.geometry.setDrawRange(0, lo * 6);
}

// ---------- the music stand ----------
function standObject(g: THREE.Group, P: readonly (readonly number[])[]): void {
  const r = P[0];
  const foot = new THREE.Vector3(r[1], r[2], r[3]), top = new THREE.Vector3(r[4], r[5], r[6]), nrm = new THREE.Vector3(r[7], r[8], r[9]).sub(top).normalize();
  const S = PERFORM_PROPS.stand;
  const black = cm('#1e1f22', 0.45, 0.4);
  const pole = mesh(new THREE.CylinderGeometry(0.009, 0.011, 1, 10), black);
  rod(pole, foot.clone().setY(0.05), top.clone().setY(top.y - 0.06)); g.add(pole);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.4;
    const leg = mesh(new THREE.CylinderGeometry(0.006, 0.006, 1, 8), black);
    rod(leg, foot.clone().setY(0.16), foot.clone().add(new THREE.Vector3(0.22 * Math.cos(a), 0.008, 0.22 * Math.sin(a)))); g.add(leg);
  }
  const desk = new THREE.Group();
  desk.quaternion.copy(quatZY(nrm, Y));
  desk.position.copy(top);
  const board = mesh(new THREE.BoxGeometry(S.w, S.d, 0.008), black); desk.add(board);
  const lip = mesh(new THREE.BoxGeometry(S.w, 0.012, 0.03), black); lip.position.set(0, -S.d / 2, 0.015); desk.add(lip);
  // the score: two pages open, staves drawn as thin dark lines
  for (const sx of [-1, 1]) {
    const pg = mesh(new THREE.BoxGeometry(S.w / 2 - 0.02, S.d - 0.03, 0.002), cm('#f6f1e2', 0.8)); pg.position.set(sx * (S.w / 4), 0.005, 0.006); desk.add(pg);
    for (let l = 0; l < 6; l++) { const st = new THREE.Mesh(new THREE.BoxGeometry(S.w / 2 - 0.05, 0.0025, 0.001), cm('#555', 0.8)); st.position.set(sx * (S.w / 4), 0.1 - l * 0.042, 0.0075); desk.add(st); }
  }
  g.add(desk);
}

// ---------- the side table and the top hat ----------
function tableObject(g: THREE.Group, P: readonly (readonly number[])[]): void {
  const r = P[0];
  const top = new THREE.Vector3(r[1], r[2], r[3]), hat = new THREE.Vector3(r[10], r[11], r[12]);
  const T = PERFORM_PROPS.table, H = PERFORM_PROPS.hat;
  const wood = cm('#3a2418', 0.5), cloth = cm('#7d1424', 0.85), gold = cm('#d9b04a', 0.3, 0.8);
  const tp = mesh(new THREE.CylinderGeometry(T.r, T.r, 0.025, 28), wood); tp.position.copy(top).add(new THREE.Vector3(0, -0.0125, 0)); g.add(tp);
  const skirt = mesh(new THREE.CylinderGeometry(T.r + 0.006, T.r + 0.02, 0.13, 28, 1, true), cloth); (skirt.material as THREE.Material).side = THREE.DoubleSide; skirt.position.copy(top).add(new THREE.Vector3(0, -0.075, 0)); g.add(skirt);
  const trim = mesh(new THREE.TorusGeometry(T.r + 0.02, 0.004, 6, 32), gold); trim.rotation.x = Math.PI / 2; trim.position.copy(top).add(new THREE.Vector3(0, -0.14, 0)); g.add(trim);
  const col = mesh(new THREE.CylinderGeometry(0.03, 0.04, 1, 12), wood); rod(col, top.clone().setY(0.04), top.clone().setY(top.y - 0.14)); g.add(col);
  const base = mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.04, 24), wood); base.position.copy(top).setY(0.02); g.add(base);
  // the top hat upside down: its crown on the table, the opening up with the brim round it, a red band
  const felt = cm('#151515', 0.75);
  const crown = mesh(new THREE.CylinderGeometry(H.r, H.r * 0.94, H.crown, 24, 1, true), felt); (crown.material as THREE.Material).side = THREE.DoubleSide; crown.position.copy(hat).add(new THREE.Vector3(0, H.crown / 2, 0)); g.add(crown);
  const floor = mesh(new THREE.CircleGeometry(H.r * 0.94, 24), felt); floor.rotation.x = -Math.PI / 2; floor.position.copy(hat).add(new THREE.Vector3(0, 0.004, 0)); g.add(floor);
  const brim = mesh(new THREE.RingGeometry(H.r, H.brim, 32), felt); (brim.material as THREE.Material).side = THREE.DoubleSide; brim.rotation.x = -Math.PI / 2; brim.position.copy(hat).add(new THREE.Vector3(0, H.crown, 0)); g.add(brim);
  const band = mesh(new THREE.CylinderGeometry(H.r + 0.002, H.r + 0.002, 0.025, 24, 1, true), cm('#a3172a', 0.6)); band.position.copy(hat).add(new THREE.Vector3(0, H.crown - 0.025, 0)); g.add(band);
}

// ---------- the cards ----------
function cardsPose(o: THREE.Group, X: THREE.Vector3[]): void {
  const C = PERFORM_PROPS.card;
  const [c, pn, pa, ps, pp, cc, cf, cl] = X;
  const n = pn.clone().sub(c).normalize();
  const a = ortho(pa.clone().sub(c), n);
  const x = new THREE.Vector3().crossVectors(a, n).normalize();
  const spread = dec(c, n, ps), pick = Math.round(dec(c, n, pp));
  const mid = Math.floor(C.n / 2);
  const pv = c.clone().addScaledVector(a, -C.h * 0.4);
  for (let i = 0; i < C.n; i++) {
    const card = o.getObjectByName(`card_${i}`);
    if (!card) continue;
    card.visible = true;
    const inHand = (pick === 1 && i === mid) || (pick === 3 && i === C.n - 1);
    if (inHand) {
      // in the right fingertips: its face toward cf, its long axis along the fingers
      card.position.copy(cc);
      card.quaternion.copy(quatZY(cc.clone().sub(cf), cl.clone().sub(cc)));
      continue;
    }
    const ang = spread * (i / (C.n - 1) - 0.5);
    const d = a.clone().multiplyScalar(Math.cos(ang)).addScaledVector(x, Math.sin(ang));
    card.position.copy(pv).addScaledVector(d, C.h * 0.4).addScaledVector(n, 0.0008 * i);
    card.quaternion.copy(quatZY(n, d));
  }
}
const ortho = (v: THREE.Vector3, nrm: THREE.Vector3) => v.clone().addScaledVector(nrm, -v.dot(nrm)).normalize();
