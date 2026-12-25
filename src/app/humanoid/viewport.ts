// Three.js stage: fixed camera views (no orbit) that follow the character's root (root motion on), a large
// world-fixed floor grid (travel reads against it), the key light + shadow following the character, soft blob shadow.
import * as THREE from 'three';
import type { BodyPart } from '../../humanoid/types';
import { createMannequin, type Mannequin, type SampledPose } from './engine-adapter';
import { followStep } from './root-motion';
import { STAGE, frameDistance, groundUnder } from '../../humanoid/stage';
import { fk } from '../../humanoid/skeleton';
import { hasTerrain, heldLayer, seatLayer, type HeldLike, type SeatLike } from '../../humanoid/props';

export type ViewName = 'three_quarter' | 'front' | 'side';
/** View directions (camera from the target; scaled by the framing distance, same look as src/app/render.ts). */
const VIEWS: Record<ViewName, { dir: [number, number, number] }> = {
  three_quarter: { dir: [0.574, 0.12, 0.819] },
  front: { dir: [0, 0.1, 1] },
  side: { dir: [1, 0.05, 0.04] },
};

export class Viewport {
  readonly mannequin: Mannequin;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
  private camFrom = new THREE.Vector3();
  private camTo = new THREE.Vector3();
  private tgtFrom = new THREE.Vector3();
  private tgtTo = new THREE.Vector3();
  private camT = 1;
  private target = new THREE.Vector3();
  /** View offsets (camera position and look target relative to the followed point). */
  private viewPos = new THREE.Vector3();
  private viewTgt = new THREE.Vector3();
  /** Followed floor point (smoothed root x/z) and the latest root. */
  private focus = { x: 0, z: 0 };
  private rootXZ = { x: 0, z: 0 };
  /** On a staircase / ladder (stairs.ts): the clip's climb props, the ground under the feet and the followed height. */
  private climb: readonly SeatLike[] | undefined;
  private groundY = 0;
  private focusY = 0;
  private followOn = true;
  private key!: THREE.DirectionalLight;
  private keyOffset = new THREE.Vector3(2.5, 5, 3.5);

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(this.renderer.domElement);

    // the shared slate stage (src/humanoid/stage.ts): the wooden figure reads at >= 3:1 against it
    const bg = new THREE.Color(STAGE.backdrop);
    this.scene.background = bg;
    this.scene.fog = new THREE.Fog(bg, STAGE.fog[0], STAGE.fog[1]);

    this.scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x1a1c24, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(2.5, 5, 3.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -2.5; key.shadow.camera.right = 2.5; key.shadow.camera.top = 2.5; key.shadow.camera.bottom = -2.5;
    key.shadow.radius = 6;
    key.shadow.bias = -0.0005;
    this.scene.add(key);
    this.scene.add(key.target);
    this.key = key;
    const rim = new THREE.DirectionalLight(0x9887ef, 1.4);
    rim.position.set(-3, 3, -3);
    this.scene.add(rim);

    // world-fixed floor + grid, large enough for long walks (the camera follows the character across it)
    const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 96), new THREE.MeshStandardMaterial({ color: STAGE.floor, roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
    const grid = new THREE.GridHelper(80, 160, STAGE.gridMajor, STAGE.gridMinor);
    grid.position.y = 0.002;
    this.scene.add(grid);
    // start mark at the world origin: travel reads against it when the camera follows the character
    const mark = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.3, 48), new THREE.MeshBasicMaterial({ color: 0x5b8def, transparent: true, opacity: 0.55, depthWrite: false }));
    mark.rotation.x = -Math.PI / 2; mark.position.y = 0.004;
    this.scene.add(mark);
    // soft contact blob under the figure (reads well even where shadows are weak)
    const blob = new THREE.Mesh(new THREE.CircleGeometry(0.45, 40), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.003;
    this.scene.add(blob);

    this.mannequin = createMannequin();
    this.scene.add(this.mannequin.object);
    // seat props of a staged sit (chair.ts, props.ts)
    this.seats = seatLayer(this.scene);
    // held props of a staged carry (carry.ts, props.ts)
    this.held = heldLayer(this.scene);
    this.blob = blob;

    this.setView('three_quarter', true);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }
  private blob: THREE.Mesh;
  private seats: ReturnType<typeof seatLayer>;
  private held: ReturnType<typeof heldLayer>;
  /** The clip's held props (a staged carry), placed from `poseAt` (fkFull of the sampled clip); undefined = none. */
  setHeld(held: readonly HeldLike[] | undefined, poseAt?: Parameters<ReturnType<typeof heldLayer>['set']>[1]): void { this.held.set(held, poseAt); }

  /** The clip's seats (a staged sit); undefined = none. */
  setSeats(seats: readonly SeatLike[] | undefined): void { this.seats.set(seats); this.climb = hasTerrain(seats) ? seats : undefined; this.groundY = 0; }
  /** Seats at clip time `tMs`; dx / dz = the shown root minus the clip's (root motion off shows the clip in place). */
  seatsAt(tMs: number, dx = 0, dz = 0): void { this.seats.update(tMs, dx, dz); this.held.update(tMs, dx, dz); }

  private view: ViewName = 'three_quarter';
  /** Figure height to frame (the clip's sampled bounding height, raised arms included). */
  private frameTop = 1.72;
  /** The framed band's bottom and width (a swim: the body in the water, stage.ts clipBounds). */
  private frameBottom = 0;
  private frameWidth: number | undefined;

  /** Frame a figure `top` metres tall to ~78% of the view height (stage.ts FILL), like the render page; a swim frames bottom..top, `width` wide. */
  setFrame(top: number, bottom = 0, width?: number): void {
    if (Math.abs(top - this.frameTop) < 0.01 && Math.abs(bottom - this.frameBottom) < 0.01 && width === this.frameWidth) return;
    this.frameTop = top;
    this.frameBottom = bottom;
    this.frameWidth = width;
    this.setView(this.view);
  }

  setView(v: ViewName, instant = false): void {
    this.view = v;
    const d = new THREE.Vector3(...VIEWS[v].dir).normalize();
    const dist = frameDistance(this.frameTop - this.frameBottom, this.camera.fov, this.camera.aspect || 1, 0, this.frameWidth);
    const target = new THREE.Vector3(0, (this.frameTop + this.frameBottom) / 2, 0);
    // camFrom/tgtFrom/camTo/tgtTo are view offsets relative to the followed point
    this.camFrom.copy(this.viewPos); this.tgtFrom.copy(this.viewTgt);
    this.camTo.copy(target).addScaledVector(d, dist); this.tgtTo.copy(target);
    this.camT = instant ? 1 : 0;
    if (instant) { this.viewPos.copy(this.camTo); this.viewTgt.copy(this.tgtTo); this.placeCamera(); }
  }

  /** Camera follow (root motion on). Off: the camera frames the origin (the page shows the clip in place). */
  setFollow(on: boolean): void {
    this.followOn = on;
    this.snapFollow();
  }

  /** Jump the followed point to the current root (loop restart, seek, new clip): no whip across the room. */
  snapFollow(): void {
    this.focus = this.followOn ? { ...this.rootXZ } : { x: 0, z: 0 };
    this.focusY = this.followOn ? this.groundY : 0;
    this.placeCamera();
  }

  /** Short fade from black (loop restart that would otherwise jump). */
  fadeIn(ms = 260): void {
    const el = this.renderer.domElement;
    el.style.transition = 'none';
    el.style.opacity = '0.15';
    requestAnimationFrame(() => {
      el.style.transition = `opacity ${ms}ms ease-out`;
      el.style.opacity = '1';
    });
  }

  pose(p: SampledPose): void {
    this.mannequin.apply(p);
    this.blob.position.set(p.root.x, 0.003, p.root.z);
    const jump = Math.hypot(p.root.x - this.rootXZ.x, p.root.z - this.rootXZ.z) > 0.5;
    this.rootXZ = { x: p.root.x, z: p.root.z };
    if (this.climb) this.groundY = groundUnder(this.climb, fk(p.joints, p.root));
    // a discontinuity (replay, seek, loop restart, new clip) snaps the camera instead of whipping it across the room
    if (jump) this.snapFollow();
  }

  /** The views' turn with a car's heading (deg, stage.ts mountViewYaw; 0 for every other clip). */
  private viewYaw = 0;
  setViewYaw(deg: number): void { this.viewYaw = deg; }

  private placeCamera(): void {
    const f = new THREE.Vector3(this.focus.x, this.focusY, this.focus.z);
    const ax = new THREE.Vector3(0, 1, 0), yr = (this.viewYaw * Math.PI) / 180;
    this.target.copy(this.viewTgt).applyAxisAngle(ax, yr).add(f);
    this.camera.position.copy(this.viewPos).applyAxisAngle(ax, yr).add(f);
    this.camera.lookAt(this.target);
    // key light and its shadow frustum travel with the character
    this.key.position.copy(this.keyOffset).add(f);
    this.key.target.position.copy(f);
  }

  highlight(part: BodyPart | null): void { this.mannequin.highlight(part); }

  render(dtMs: number): void {
    if (this.camT < 1) {
      this.camT = Math.min(1, this.camT + dtMs / 450);
      const e = 1 - Math.pow(1 - this.camT, 3);
      this.viewPos.lerpVectors(this.camFrom, this.camTo, e);
      this.viewTgt.lerpVectors(this.tgtFrom, this.tgtTo, e);
    }
    // follow: lerp the framing toward the root (ground plane only, so the walk's bob does not shake the camera)
    this.focus = followStep(this.focus, this.followOn ? this.rootXZ : { x: 0, z: 0 }, dtMs);
    // (up a staircase the camera rises with the ground under the feet)
    const ty = this.followOn && this.climb ? this.groundY : 0;
    this.focusY += (ty - this.focusY) * (1 - Math.exp(-Math.max(0, dtMs) / 350));
    this.placeCamera();
    this.renderer.render(this.scene, this.camera);
  }

  private resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.setView(this.view, true);
  }
}
