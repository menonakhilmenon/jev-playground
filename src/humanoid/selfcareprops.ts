// The self-care props (selfcare.ts, docs/selfcare.md), drawn by props.ts's held layer (clip.held kind 'mlb', their
// records per sample [tMs, points x, y, z ..., world]): the vanity table with the applicator's holder (a lipstick's
// cap, a mascara tube, a brush cup) and, for a brush, the powder pot; the hand mirror; the lipstick, the mascara wand
// and the makeup brush (each from its back to its tip).
import * as THREE from 'three';

export const SELFCARE_OBJECTS = new Set(['vanity', 'handmirror', 'lipstick', 'mascara', 'makeupbrush']);
/** Mirrored from selfcare.ts (MAKEUP): the table, the mirror, the applicators' radii and the holders. */
export const SELFCARE_PROPS = {
  table: { w: 0.56, d: 0.32, t: 0.025 },
  mirror: { r: 0.058, handle: 0.085 },
  pot: { r: 0.032, h: 0.018 },
  lipstick: { r: 0.0085, bullet: 0.016 },
  mascara: { r: 0.0075, cap: 0.034, brush: 0.024 },
  brush: { r: 0.0055, bristle: 0.03 },
} as const;

type Rec = { path: readonly (readonly number[])[] };
const cm = (color: string, rough = 0.6, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
const Y = new THREE.Vector3(0, 1, 0);
const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, name?: string) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; o.receiveShadow = true; if (name) o.name = name; o.frustumCulled = false; return o; };
/** A record's points at a time (linear between its samples; before the first sample: the first). */
function rowAt(path: readonly (readonly number[])[], t: number): THREE.Vector3[] {
  const n = path.length;
  let a = path[0], c = path[0], u = 0;
  if (t >= path[n - 1][0]) a = c = path[n - 1];
  else if (t > path[0][0]) {
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m][0] <= t) lo = m; else hi = m; }
    a = path[lo]; c = path[hi]; u = (t - a[0]) / Math.max(1e-6, c[0] - a[0]);
  }
  const out: THREE.Vector3[] = [];
  for (let q = 1; q + 2 < a.length; q += 3) out.push(new THREE.Vector3(a[q] + (c[q] - a[q]) * u, a[q + 1] + (c[q + 1] - a[q + 1]) * u, a[q + 2] + (c[q + 2] - a[q + 2]) * u));
  return out;
}
/** A rod (unit length along +Y, centred) between two points. */
function rod(o: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  const d = b.clone().sub(a), L = Math.max(1e-4, d.length());
  o.position.copy(a).lerp(b, 0.5);
  o.scale.set(1, L, 1);
  o.quaternion.setFromUnitVectors(Y, d.normalize());
}

export function selfcareObject(h: { object: string; mlb?: Rec }, g: THREE.Group): void {
  const P = h.mlb?.path ?? [];
  if (h.object === 'vanity' && P.length) return vanityObject(g, P);
  if (h.object === 'handmirror') {
    const S = SELFCARE_PROPS.mirror;
    const m = new THREE.Group(); m.name = 'mr';
    // (the disc in its +Z-facing plane: the glass on +Z, a pink back and rim; the handle down -Y)
    const back = mesh(new THREE.CylinderGeometry(S.r + 0.004, S.r + 0.004, 0.009, 32), cm('#e3a6b8', 0.45)); back.rotation.x = Math.PI / 2; m.add(back);
    const glass = mesh(new THREE.CircleGeometry(S.r - 0.002, 32), cm('#cfe3ec', 0.08, 0.9)); glass.position.z = 0.0047; m.add(glass);
    const handle = mesh(new THREE.CylinderGeometry(0.0085, 0.011, S.handle, 12), cm('#e3a6b8', 0.45)); handle.position.y = -S.r - S.handle / 2 + 0.004; m.add(handle);
    g.add(m);
    return;
  }
  if (h.object === 'lipstick') {
    const L = SELFCARE_PROPS.lipstick;
    g.add(mesh(new THREE.CylinderGeometry(L.r, L.r, 1, 16), cm('#d4ad4f', 0.25, 0.85), 'ls_body'));
    g.add(mesh(new THREE.CylinderGeometry(L.r * 0.62, L.r * 0.72, 1, 14), cm('#b3122e', 0.35), 'ls_bullet'));
    return;
  }
  if (h.object === 'mascara') {
    const M = SELFCARE_PROPS.mascara;
    g.add(mesh(new THREE.CylinderGeometry(M.r, M.r, 1, 14), cm('#1b1b1d', 0.3, 0.3), 'ms_cap'));
    g.add(mesh(new THREE.CylinderGeometry(0.0016, 0.0016, 1, 6), cm('#9a9aa0', 0.3, 0.6), 'ms_rod'));
    g.add(mesh(new THREE.CylinderGeometry(0.0042, 0.0032, 1, 10), cm('#0d0d0f', 0.9), 'ms_brush'));
    return;
  }
  if (h.object === 'makeupbrush') {
    const B = SELFCARE_PROPS.brush;
    g.add(mesh(new THREE.CylinderGeometry(B.r * 0.8, B.r, 1, 12), cm('#2a1c17', 0.4), 'br_handle'));
    g.add(mesh(new THREE.CylinderGeometry(B.r * 1.1, B.r * 0.9, 1, 12), cm('#c9c9cf', 0.25, 0.85), 'br_ferrule'));
    g.add(mesh(new THREE.CylinderGeometry(B.r * 0.4, B.r * 1.6, 1, 12), cm('#e8b9a6', 0.95), 'br_bristles'));
  }
}

export function selfcarePose(o: THREE.Group, h: { object: string }, M: Rec, tMs: number, dx: number, dz: number): void {
  const P = M.path;
  o.position.set(dx, 0, dz); o.rotation.set(0, 0, 0); o.visible = true;
  if (!P.length) { o.visible = false; return; }
  if (h.object === 'vanity') return;
  const X = rowAt(P, tMs);
  const get = (nm: string) => o.getObjectByName(nm);
  if (h.object === 'handmirror' && X.length >= 3) {
    const [c, pn, pu] = X;
    const n = pn.clone().sub(c).normalize();
    const u = pu.clone().sub(c); u.addScaledVector(n, -u.dot(n)).normalize();
    const x = new THREE.Vector3().crossVectors(u, n).normalize();
    const m = get('mr')!;
    m.position.copy(c);
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, u, n));
    return;
  }
  if (X.length < 2) return;
  const [b, tip] = X;
  const ax = tip.clone().sub(b).normalize();
  if (h.object === 'lipstick') {
    const bl = SELFCARE_PROPS.lipstick.bullet;
    rod(get('ls_body')!, b, tip.clone().addScaledVector(ax, -bl));
    rod(get('ls_bullet')!, tip.clone().addScaledVector(ax, -bl - 0.002), tip);
    return;
  }
  if (h.object === 'mascara') {
    const S = SELFCARE_PROPS.mascara;
    rod(get('ms_cap')!, b, b.clone().addScaledVector(ax, S.cap));
    rod(get('ms_rod')!, b.clone().addScaledVector(ax, S.cap), tip.clone().addScaledVector(ax, -S.brush));
    rod(get('ms_brush')!, tip.clone().addScaledVector(ax, -S.brush), tip);
    return;
  }
  if (h.object === 'makeupbrush') {
    const B = SELFCARE_PROPS.brush;
    const f0 = tip.clone().addScaledVector(ax, -B.bristle), f1 = f0.clone().addScaledVector(ax, -0.022);
    rod(get('br_handle')!, b, f1);
    rod(get('br_ferrule')!, f1, f0);
    rod(get('br_bristles')!, f0, tip);
  }
}

// ---------- the vanity table ----------
function vanityObject(g: THREE.Group, P: readonly (readonly number[])[]): void {
  const r = P[0];
  const top = new THREE.Vector3(r[1], r[2], r[3]), fwd = new THREE.Vector3(r[7], r[8], r[9]).sub(top).setY(0).normalize();
  const holder = new THREE.Vector3(r[10], r[11], r[12]), pot = new THREE.Vector3(r[13], r[14], r[15]);
  const brush = r[16] > 0.5, holderH = r[17], tool = Math.round(r[18]);
  const T = SELFCARE_PROPS.table;
  const wood = cm('#f2ece3', 0.55), legM = cm('#c8a47a', 0.5);
  const tbl = new THREE.Group();
  tbl.position.copy(top);
  tbl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), fwd);
  const tp = mesh(new THREE.BoxGeometry(T.w, T.t, T.d), wood); tp.position.y = -T.t / 2; tbl.add(tp);
  const apron = mesh(new THREE.BoxGeometry(T.w - 0.04, 0.07, T.d - 0.04), wood); apron.position.y = -T.t - 0.035; tbl.add(apron);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = mesh(new THREE.CylinderGeometry(0.014, 0.01, top.y - T.t, 10), legM);
    leg.position.set(sx * (T.w / 2 - 0.035), -(top.y - T.t) / 2 - T.t, sz * (T.d / 2 - 0.035)); tbl.add(leg);
  }
  g.add(tbl);
  // the holder: a lipstick's gold cap / a black mascara tube / the brush's pale sleeve, standing on the top
  const hr = tool === 1 ? 0.0095 : tool === 2 ? 0.0085 : 0.011;
  const hm = tool === 1 ? cm('#d4ad4f', 0.25, 0.85) : tool === 2 ? cm('#1b1b1d', 0.3, 0.3) : cm('#efe7e9', 0.35);
  if (holderH > 0) { const hd = mesh(new THREE.CylinderGeometry(hr, hr, holderH, 18), hm); hd.position.copy(holder).add(new THREE.Vector3(0, holderH / 2, 0)); g.add(hd); }
  if (brush) {
    const S = SELFCARE_PROPS.pot;
    const pt = mesh(new THREE.CylinderGeometry(S.r, S.r, S.h, 24), cm('#2b2b2e', 0.35, 0.4)); pt.position.copy(pot).add(new THREE.Vector3(0, S.h / 2, 0)); g.add(pt);
    const pw = mesh(new THREE.CircleGeometry(S.r * 0.82, 24), cm('#e9a39a', 0.95)); pw.rotation.x = -Math.PI / 2; pw.position.copy(pot).add(new THREE.Vector3(0, S.h + 0.0008, 0)); g.add(pw);
  }
}
