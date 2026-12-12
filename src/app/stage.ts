// Stage: renders a Scene as DOM boxes and plays an AnimationPlan through the Web Animations API.
import type { AnimationPlan, ElementRole, ElementSpec, EventKind, Keyframe as PlanKeyframe, Scene } from '../types';

export const ROLE_EVENT: Record<ElementRole, EventKind> = {
  button: 'click', card: 'hover', image: 'hover', icon: 'hover',
  input: 'error', toast: 'notify', badge: 'notify', heading: 'enter', text: 'enter',
};

type Comp = 'opacity' | 'translateX' | 'translateY' | 'scale' | 'rotate';
const REST: Record<Comp, number> = { opacity: 1, translateX: 0, translateY: 0, scale: 1, rotate: 0 };
const COMPS = Object.keys(REST) as Comp[];

/** Fill a component missing at some keyframe by linear interpolation between neighbours that define it (resting value past the ends). */
function resolve(kfs: PlanKeyframe[], i: number, c: Comp): number {
  const v = kfs[i]![c];
  if (v !== undefined) return v;
  let p = i - 1; while (p >= 0 && kfs[p]![c] === undefined) p--;
  let n = i + 1; while (n < kfs.length && kfs[n]![c] === undefined) n++;
  const pv = p >= 0 ? kfs[p]![c]! : REST[c], po = p >= 0 ? kfs[p]!.offset : 0;
  const nv = n < kfs.length ? kfs[n]![c]! : REST[c], no = n < kfs.length ? kfs[n]!.offset : 1;
  if (p < 0 && n >= kfs.length) return REST[c];
  if (no === po) return pv;
  return pv + (nv - pv) * ((kfs[i]!.offset - po) / (no - po));
}

export function toWaapi(keyframes: PlanKeyframe[]): Keyframe[] {
  const kfs = [...keyframes].sort((a, b) => a.offset - b.offset);
  const used = COMPS.filter((c) => kfs.some((k) => k[c] !== undefined));
  return kfs.map((k, i) => {
    const v = Object.fromEntries(COMPS.map((c) => [c, resolve(kfs, i, c)])) as Record<Comp, number>;
    const out: Keyframe = {
      offset: Math.max(0, Math.min(1, k.offset)),
      transform: `translate(${v.translateX}px, ${v.translateY}px) scale(${v.scale}) rotate(${v.rotate}deg)`,
    };
    if (used.includes('opacity')) out.opacity = v.opacity;
    if (k.easing) out.easing = k.easing;
    return out;
  });
}

export class Stage {
  private host: HTMLElement;
  private world: HTMLDivElement;
  private nodes = new Map<string, HTMLDivElement>();
  private scene?: Scene;
  private lastPlan?: AnimationPlan;
  private ro: ResizeObserver;
  onElementClick?: (spec: ElementSpec) => void;

  constructor(host: HTMLElement) {
    this.host = host;
    this.world = document.createElement('div');
    this.world.className = 'world';
    host.appendChild(this.world);
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(host);
  }

  setScene(scene: Scene): void {
    this.scene = scene;
    this.lastPlan = undefined;
    this.world.replaceChildren();
    this.nodes.clear();
    this.world.style.width = `${scene.width}px`;
    this.world.style.height = `${scene.height}px`;
    this.world.dataset.tone = scene.tone;
    for (const spec of scene.elements) {
      const n = document.createElement('div');
      n.dataset.id = spec.id;
      n.className = `el role-${spec.role}${spec.important ? ' important' : ''}`;
      Object.assign(n.style, { left: `${spec.box.x}px`, top: `${spec.box.y}px`, width: `${spec.box.w}px`, height: `${spec.box.h}px` });
      // Text roles use their color as ink, not as a fill, so headlines stay readable.
      if (spec.color) {
        if (spec.role === 'heading' || spec.role === 'text') n.style.color = spec.color;
        else n.style.background = spec.color;
      }
      n.title = `#${spec.id} (${spec.role}) — click to fire "${ROLE_EVENT[spec.role]}"`;
      const label = document.createElement('span');
      label.className = 'el-label';
      label.textContent = spec.label ?? spec.id;
      const tag = document.createElement('span');
      tag.className = 'el-id';
      tag.textContent = `#${spec.id}`;
      n.append(label, tag);
      n.addEventListener('click', () => this.onElementClick?.(spec));
      this.world.appendChild(n);
      this.nodes.set(spec.id, n);
    }
    this.fit();
  }

  private fit(): void {
    if (!this.scene) return;
    const pad = 16;
    const w = this.host.clientWidth - pad * 2, h = this.host.clientHeight - pad * 2;
    const s = Math.max(0.1, Math.min(w / this.scene.width, h / this.scene.height));
    const ox = (this.host.clientWidth - this.scene.width * s) / 2;
    const oy = (this.host.clientHeight - this.scene.height * s) / 2;
    this.world.style.transform = `translate(${ox}px, ${oy}px) scale(${s})`;
  }

  private cancelAll(): void {
    for (const n of this.nodes.values()) for (const a of n.getAnimations()) a.cancel();
  }

  highlight(ids: string[]): void {
    for (const [id, n] of this.nodes) n.classList.toggle('targeted', ids.includes(id));
  }

  /** Plays the plan; resolves when all tracks finish. */
  play(plan: AnimationPlan): Promise<void> {
    this.lastPlan = plan;
    this.cancelAll();
    const anims: Animation[] = [];
    for (const t of plan.tracks) {
      const n = this.nodes.get(t.elementId);
      if (!n || !t.keyframes.length) continue;
      try {
        anims.push(n.animate(toWaapi(t.keyframes), { delay: t.delayMs, duration: Math.max(1, t.durationMs), fill: 'both', easing: 'linear' }));
      } catch (err) {
        console.warn('bad track', t, err);
      }
    }
    return Promise.all(anims.map((a) => a.finished.catch(() => undefined))).then(() => undefined);
  }

  replay(): void {
    if (this.lastPlan) void this.play(this.lastPlan);
  }

  get hasPlan(): boolean { return !!this.lastPlan; }
}
