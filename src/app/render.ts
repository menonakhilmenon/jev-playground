// Deterministic humanoid render page. Renders only on demand (no wall-clock animation) so captures are exact.
//   window.__render.loadClip(clip); await window.__render.renderAt(tMs); window.__render.snapshot() -> PNG data URL
//   ?clip=<url>&play=1  loop-plays a clip in real time for eyeballing (?view=side|front|front34, ?w=&h= size)

import * as THREE from 'three';
import { applyPose, buildMannequin } from '../humanoid/rig.js';
import { sampleClip, beatAt } from '../humanoid/sample.js';
import { restJoints } from '../humanoid/skeleton.js';
import type { HumanoidClip } from '../humanoid/types.js';
import { CAR_VIEW, FOLLOW_SPREAD_M, STAGE, clipBounds, followFocus, craftViewYaw, frameDistance, mountViewYaw, rootSpreadOf } from '../humanoid/stage.js';
import { hasTerrain, heldLayer, nailHeadAt, prepFocusAt, seatLayer, type HeldLike, type SeatLike } from '../humanoid/props.js';
import { fkFull } from '../humanoid/skeleton.js';

export type View = 'front34' | 'side' | 'front' | 'top';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('c') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;
const play = params.get('play') === '1';

let width = Number(params.get('w')) || (play ? window.innerWidth : 420);
let height = Number(params.get('h')) || (play ? window.innerHeight : 504);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Number(params.get('dpr')) || 1);
renderer.setSize(width, height, true);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
// mid-slate stage (shared with the dashboard, src/humanoid/stage.ts): the wooden figure reads at >= 3:1 against it
const BACKDROP = new THREE.Color(STAGE.backdrop);
scene.background = BACKDROP;
scene.fog = new THREE.Fog(BACKDROP, STAGE.fog[0], STAGE.fog[1]);

// floor: matte plane + subtle grid
const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: STAGE.floor, roughness: 0.95 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(20, 40, STAGE.gridMajor, STAGE.gridMinor);
(grid.material as THREE.Material).transparent = true;
(grid.material as THREE.Material).opacity = 0.55;
grid.position.y = 0.001;
scene.add(grid);

// contact shadow: soft radial blob under the character (follows the root), plus real shadows from the key light
const blobTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(40,30,20,0.45)');
  grad.addColorStop(1, 'rgba(40,30,20,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
})();
const blob = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
blob.rotation.x = -Math.PI / 2;
blob.position.y = 0.002;
scene.add(blob);

// 3-point lighting
scene.add(new THREE.HemisphereLight('#fffaf2', '#a89c8a', 1.1));
const key = new THREE.DirectionalLight('#fff1dc', 2.6);
key.position.set(-2.5, 4.5, 3.2);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -2.5; key.shadow.camera.right = 2.5;
key.shadow.camera.top = 2.5; key.shadow.camera.bottom = -2.5;
key.shadow.camera.near = 0.5; key.shadow.camera.far = 12;
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.02;
key.shadow.radius = 4;
scene.add(key, key.target);
const fill = new THREE.DirectionalLight('#dfe8ff', 0.9);
fill.position.set(3.5, 2.0, 2.5);
scene.add(fill);
const rim = new THREE.DirectionalLight('#ffffff', 1.6);
rim.position.set(1.0, 3.5, -4.0);
scene.add(rim);

const rig = buildMannequin();
scene.add(rig.root);
// seat props of a staged sit (chair.ts, props.ts)
const seats = seatLayer(scene);
// held props of a staged carry (carry.ts, props.ts)
const held = heldLayer(scene);
applyPose(rig, restJoints(), { x: 0, y: 0, z: 0, yaw: 0 });

const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 50);
let view: View = (params.get('view') as View) || 'front34';
let clip: HumanoidClip | null = null;
const focus = { x: 0, z: 0, y: 0.95, dist: 4.4 };
/** The framed height's centre above the ground (a staircase's follow adds the ground under the feet to it). */
let focusY0 = 0.95;
/** The top view looks down at this height (a swim: the body in the water; else the floor). */
let topLookY = 0;
/** The views' turn with a car's heading (deg; 0 for every other clip). */
let viewYaw = 0;
/** A car clip (stage.ts CAR_VIEW): the front-3/4 view looks down into the cabin, over the door and past the windscreen's frame. */
let carView = false;
/**
 * Follow camera: 'auto' (default) follows the character when the clip travels more than FOLLOW_SPREAD_M, so a walk
 * stays large in every frame (the floor grid shows the travel); true always follows; false frames the whole path.
 * ?follow=0|1 overrides it on the page.
 */
let followMode: boolean | 'auto' = params.get('follow') === '0' ? false : params.get('follow') === '1' ? true : 'auto';
let following = false;
/** Close-up: the camera frames the head (and a hand at the face), or 'feet' the feet (foot taps, docs/legcycle.md), or 'hand' the work in the hand (a workbench's nail, else the right hand: docs/handtool.md), instead of the whole figure (setCloseup). */
let closeup: boolean | 'feet' | 'hand' = false;

/** Frame the clip: its sampled bounding height (raised arms included) fills ~78% of the frame (stage.ts FILL). */
function frameClip(c: HumanoidClip | null) {
  const b = clipBounds(c);
  following = !!c && (followMode === true || (followMode === 'auto' && rootSpreadOf(b) > FOLLOW_SPREAD_M));
  focus.x = (b.minX + b.maxX) / 2;
  focus.z = (b.minZ + b.maxZ) / 2;
  // (a swim frames the body in the water: bottom..top, as wide as the body is long)
  // (a car: the driver's chest, stage.ts CAR_VIEW)
  focus.y = b.focusY ?? (b.top + (b.bottom ?? 0)) / 2;
  focusY0 = focus.y;
  viewYaw = 0;
  carView = !!c && mountViewYaw(c, 0) !== undefined;
  topLookY = b.bottom !== undefined ? focus.y : 0;
  camera.aspect = width / height;
  // following: frame the figure (plus a little room for the stride), not the whole path
  focus.dist = frameDistance(b.top - (b.bottom ?? 0), camera.fov, camera.aspect, following ? 0.5 : rootSpreadOf(b), b.width);
}

function placeCamera() {
  if (view === 'top') {
    // straight down, the character's front (+Z) at the bottom of the frame (turns / spins: which way it faces)
    camera.up.set(0, 0, -1);
    camera.position.set(focus.x, 0.9 + topLookY + focus.dist * 0.75, focus.z);
    camera.lookAt(focus.x, topLookY, focus.z);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    return;
  }
  camera.up.set(0, 1, 0);
  // degrees from +Z toward -X (character's right); a car's heading turns the views with it (stage.ts mountViewYaw)
  const az = (view === 'front' ? 0 : view === 'side' ? -90 : -35) + viewYaw;
  const a = (az * Math.PI) / 180;
  const elev = view === 'side' ? 0.05 : carView && view === 'front34' ? CAR_VIEW.elev : 0.12;
  camera.position.set(focus.x + Math.sin(a) * focus.dist, focus.y + elev * focus.dist, focus.z + Math.cos(a) * focus.dist);
  camera.lookAt(focus.x, focus.y, focus.z);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function poseAt(tMs: number) {
  if (!clip) return;
  if (following) { const f = followFocus(clip, tMs); focus.x = f.x; focus.z = f.z; if (f.y !== undefined) focus.y = focusY0 + f.y; }
  viewYaw = mountViewYaw(clip, tMs) ?? craftViewYaw(clip) ?? 0;
  const s = sampleClip(clip, tMs);
  applyPose(rig, s.joints, s.root, s.eyes, s.shoulders);
  seats.update(tMs);
  held.update(tMs);
  if (closeup === 'feet') {
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    rig.joints.l_ankle.getWorldPosition(a);
    rig.joints.r_ankle.getWorldPosition(b);
    focus.x = (a.x + b.x) / 2;
    // (on a staircase the feet are on the treads: frame them there)
    focus.y = hasTerrain((clip as HumanoidClip & { seats?: SeatLike[] }).seats) ? Math.min(a.y, b.y) + 0.04 : 0.12;
    focus.z = (a.z + b.z) / 2;
    focus.dist = 1.1;
  } else if (closeup === 'hand') {
    // the nail on a workbench (handtool.ts), else the right hand
    // (a kitchen counter's board / dough, the saw's cut line: prep.ts)
    const bench = ((clip as HumanoidClip & { seats?: SeatLike[] }).seats ?? []).find((x) => x.kind === 'workbench' && x.nail);
    const prep = ((clip as HumanoidClip & { seats?: SeatLike[] }).seats ?? []).find((x) => x.prep);
    const p = bench ? nailHeadAt(bench, tMs) : prep ? prepFocusAt(prep) : new THREE.Vector3();
    if (!bench && !prep) { rig.joints.r_wrist.updateWorldMatrix(true, false); rig.joints.r_wrist.getWorldPosition(p); }
    focus.x = p.x;
    focus.y = p.y + 0.08;
    focus.z = p.z;
    focus.dist = bench || prep ? 1.0 : 1.3;
  } else if (closeup) {
    const h = new THREE.Vector3();
    rig.joints.head.updateWorldMatrix(true, false);
    rig.joints.head.getWorldPosition(h);
    focus.x = h.x;
    focus.y = h.y + 0.02;
    focus.z = h.z;
    focus.dist = 1.25;
  }
  // contact blob follows the hips, fades when airborne
  const hips = new THREE.Vector3();
  rig.joints.hips.getWorldPosition(hips);
  blob.position.x = hips.x;
  blob.position.z = hips.z;
  const air = Math.max(0, s.root.y);
  // (on a staircase the blob on the floor would sit under the treads: the key light's shadow does it)
  blob.visible = !hasTerrain((clip as HumanoidClip & { seats?: SeatLike[] }).seats);
  (blob.material as THREE.MeshBasicMaterial).opacity = Math.max(0.25, 1 - air * 2);
  blob.scale.setScalar(1 + air);
  key.position.set(hips.x - 2.5, 4.5, hips.z + 3.2);
  key.target.position.set(hips.x, 0, hips.z);
  key.target.updateMatrixWorld();
  if (play) hud.textContent = `t=${Math.round(tMs)}ms · beat ${beatAt(clip, tMs)} · ${clip.prompt}`;
}

function draw() {
  placeCamera();
  renderer.render(scene, camera);
}

function normalizeClip(x: unknown): HumanoidClip {
  const o = x as { clip?: HumanoidClip; keys?: unknown };
  return (o && o.keys ? o : o.clip) as HumanoidClip;
}

const api = {
  ready: true,
  loadClip(c: HumanoidClip | { clip: HumanoidClip }) {
    clip = normalizeClip(c);
    seats.set((clip as HumanoidClip & { seats?: SeatLike[] }).seats);
    const c0 = clip;
    held.set((clip as HumanoidClip & { held?: HeldLike[] }).held, (t) => { const s = sampleClip(c0, t); return fkFull(s.joints, s.root); });
    frameClip(clip);
    poseAt(0);
    draw();
    return { id: clip.id, durationMs: clip.durationMs };
  },
  async renderAt(tMs: number): Promise<void> {
    poseAt(tMs);
    draw();
  },
  setView(v: View) {
    view = v;
    draw();
  },
  /** Close-up on the head (hand-to-face checks) or the feet ('feet'); off re-frames the whole clip. */
  setCloseup(on: boolean | 'feet' | 'hand') {
    closeup = on;
    frameClip(clip);
    if (clip) poseAt(0);
    draw();
  },
  /** Follow camera mode (see followMode); re-frames the loaded clip. */
  setFollow(m: boolean | 'auto') {
    followMode = m;
    frameClip(clip);
    poseAt(0);
    draw();
    return following;
  },
  setSize(w: number, h: number) {
    width = w;
    height = h;
    renderer.setSize(w, h, true);
    frameClip(clip);
    draw();
  },
  snapshot(): string {
    return canvas.toDataURL('image/png');
  },
  /** renderAt + snapshot in one round trip. */
  async frame(tMs: number): Promise<string> {
    poseAt(tMs);
    draw();
    return canvas.toDataURL('image/png');
  },
};
(window as unknown as { __render: typeof api }).__render = api;

frameClip(null);
draw();

const clipUrl = params.get('clip');
if (clipUrl) {
  fetch(clipUrl)
    .then((r) => r.json())
    .then((j) => {
      api.loadClip(j);
      if (play) {
        const start = performance.now();
        const loop = () => {
          if (!clip) return;
          const t = (performance.now() - start) % (clip.durationMs + 600);
          poseAt(Math.min(t, clip.durationMs));
          draw();
          requestAnimationFrame(loop);
        };
        window.addEventListener('resize', () => api.setSize(window.innerWidth, window.innerHeight));
        requestAnimationFrame(loop);
      }
    })
    .catch((e) => { hud.textContent = `failed to load ${clipUrl}: ${e}`; });
}
