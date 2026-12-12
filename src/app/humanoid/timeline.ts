// Scrubbable timeline: beat segments labelled with phrases, keyframe ticks coloured by kind, focus range, playhead.
import type { HumanoidClip } from '../../humanoid/types';
import type { BeatSpan } from './engine-adapter';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export class Timeline {
  onSeek: (tMs: number) => void = () => {};
  private duration = 1;
  private track: HTMLElement;
  private head: HTMLElement;
  private range: HTMLElement;
  private timeEl: HTMLElement;
  private beatsEl: HTMLElement;
  private ticksEl: HTMLElement;
  private dragging = false;

  constructor(host: HTMLElement) {
    host.innerHTML = `
      <div class="tl-track" tabindex="0" role="slider" aria-label="Timeline">
        <div class="tl-beats"></div>
        <div class="tl-ticks"></div>
        <div class="tl-range"></div>
        <div class="tl-head"><span class="tl-time">0.00 s</span></div>
      </div>
      <div class="tl-legend">
        <span><i class="k-pose"></i>pose</span><span><i class="k-anticipation"></i>anticipation</span>
        <span><i class="k-overshoot"></i>overshoot</span><span><i class="k-hold"></i>hold</span><span><i class="k-rest"></i>rest</span>
        <span class="tl-dur"></span>
      </div>`;
    this.track = host.querySelector('.tl-track')!;
    this.head = host.querySelector('.tl-head')!;
    this.range = host.querySelector('.tl-range')!;
    this.timeEl = host.querySelector('.tl-time')!;
    this.beatsEl = host.querySelector('.tl-beats')!;
    this.ticksEl = host.querySelector('.tl-ticks')!;
    const seekAt = (e: PointerEvent) => {
      const r = this.track.getBoundingClientRect();
      this.onSeek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * this.duration);
    };
    this.track.addEventListener('pointerdown', (e) => { this.dragging = true; this.track.setPointerCapture(e.pointerId); seekAt(e); });
    this.track.addEventListener('pointermove', (e) => { if (this.dragging) seekAt(e); });
    this.track.addEventListener('pointerup', () => { this.dragging = false; });
    this.track.addEventListener('keydown', (e) => {
      const cur = parseFloat(this.head.dataset.t ?? '0');
      if (e.key === 'ArrowRight') this.onSeek(Math.min(this.duration, cur + 100));
      if (e.key === 'ArrowLeft') this.onSeek(Math.max(0, cur - 100));
    });
  }

  get scrubbing(): boolean { return this.dragging; }

  setClip(clip: HumanoidClip, spans: BeatSpan[], phrases: string[]): void {
    this.duration = Math.max(1, clip.durationMs);
    const pc = (t: number) => `${((t / this.duration) * 100).toFixed(3)}%`;
    this.beatsEl.innerHTML = spans.map((s) => `
      <div class="tl-beat" data-beat="${s.beatIndex}" style="left:${pc(s.startMs)};width:${pc(s.endMs - s.startMs)}" title="${esc(phrases[s.beatIndex] ?? '')}">
        <b>${s.beatIndex + 1}</b><span>${esc(phrases[s.beatIndex] ?? `beat ${s.beatIndex + 1}`)}</span>
      </div>`).join('');
    this.ticksEl.innerHTML = clip.keys.map((k) => `<i class="tick k-${k.kind}" style="left:${pc(k.tMs)}" title="${k.kind} · ${k.tMs} ms · ${esc(k.easing)}"></i>`).join('');
    this.track.closest('.timeline')!.querySelector('.tl-dur')!.textContent = `${(clip.durationMs / 1000).toFixed(2)} s · ${clip.keys.length} keys`;
    this.track.setAttribute('aria-valuemax', String(this.duration));
    this.showRange(null);
  }

  setTime(t: number, activeBeat: number): void {
    const f = Math.max(0, Math.min(1, t / this.duration));
    this.head.style.left = `${(f * 100).toFixed(3)}%`;
    this.head.dataset.t = String(t);
    this.timeEl.textContent = `${(t / 1000).toFixed(2)} s`;
    this.track.setAttribute('aria-valuenow', String(Math.round(t)));
    for (const b of this.beatsEl.children) b.classList.toggle('active', (b as HTMLElement).dataset.beat === String(activeBeat));
  }

  showRange(r: [number, number] | null): void {
    if (!r) { this.range.style.display = 'none'; return; }
    this.range.style.display = 'block';
    this.range.style.left = `${(r[0] / this.duration) * 100}%`;
    this.range.style.width = `${(Math.max(40, r[1] - r[0]) / this.duration) * 100}%`;
  }
}
