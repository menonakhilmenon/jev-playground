// Three.js stage: fixed cameras (no orbit), floor grid + soft shadow, the mannequin from the engine adapter.
import * as THREE from 'three';
import type { BodyPart } from '../../humanoid/types';
import { createMannequin, type Mannequin, type SampledPose } from './engine-adapter';

export type ViewName = 'three_quarter' | 'front' | 'side';
const VIEWS: Record<ViewName, { pos: [number, number, number]; target: [number, number, number] }> = {
  three_quarter: { pos: [2.5, 1.75, 3.6], target: [0, 0.88, 0] },
  front: { pos: [0, 1.3, 4.6], target: [0, 0.9, 0] },
  side: { pos: [4.6, 1.3, 0.2], target: [0, 0.9, 0.1] },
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

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(this.renderer.domElement);

    const bg = new THREE.Color(0x13161c);
    this.scene.background = bg;
    this.scene.fog = new THREE.Fog(bg, 7, 16);

    this.scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x1a1c24, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(2.5, 5, 3.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -2.5; key.shadow.camera.right = 2.5; key.shadow.camera.top = 2.5; key.shadow.camera.bottom = -2.5;
    key.shadow.radius = 6;
    key.shadow.bias = -0.0005;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x9887ef, 1.4);
    rim.position.set(-3, 3, -3);
    this.scene.add(rim);

    const floor = new THREE.Mesh(new THREE.CircleGeometry(9, 64), new THREE.MeshStandardMaterial({ color: 0x1b1f28, roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
    const grid = new THREE.GridHelper(12, 24, 0x3a4150, 0x262b36);
    grid.position.y = 0.002;
    this.scene.add(grid);
    // soft contact blob under the figure (reads well even where shadows are weak)
    const blob = new THREE.Mesh(new THREE.CircleGeometry(0.45, 40), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.003;
    this.scene.add(blob);

    this.mannequin = createMannequin();
    this.scene.add(this.mannequin.object);
    this.blob = blob;

    this.setView('three_quarter', true);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }
  private blob: THREE.Mesh;

  setView(v: ViewName, instant = false): void {
    const { pos, target } = VIEWS[v];
    this.camFrom.copy(this.camera.position); this.tgtFrom.copy(this.target);
    this.camTo.set(...pos); this.tgtTo.set(...target);
    this.camT = instant ? 1 : 0;
    if (instant) { this.camera.position.copy(this.camTo); this.target.copy(this.tgtTo); this.camera.lookAt(this.target); }
  }

  pose(p: SampledPose): void {
    this.mannequin.apply(p);
    this.blob.position.set(p.root.x, 0.003, p.root.z);
  }

  highlight(part: BodyPart | null): void { this.mannequin.highlight(part); }

  render(dtMs: number): void {
    if (this.camT < 1) {
      this.camT = Math.min(1, this.camT + dtMs / 450);
      const e = 1 - Math.pow(1 - this.camT, 3);
      this.camera.position.lerpVectors(this.camFrom, this.camTo, e);
      this.target.lerpVectors(this.tgtFrom, this.tgtTo, e);
      this.camera.lookAt(this.target);
    }
    this.renderer.render(this.scene, this.camera);
  }

  private resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
