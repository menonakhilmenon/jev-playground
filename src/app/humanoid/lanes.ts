// Multi-lane view of a layered timeline (docs/timeline.md): one lane per body part, one block per action at its
// compiled time (rise -> sustain -> release), a playhead, and click-to-target (the feedback box then edits that action).
import type { HRunResponse } from './api';
import { timelineWindows, type TimelineTrackInfo } from '../../humanoid/timeline/compile';
import { TRACKS, TRACK_LABEL, visibleActions, type TrackName } from '../../humanoid/timeline/types';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export class Lanes {
  /** An action block was clicked (null = cleared). */
  onPick: (actionId: string | null) => void = () => {};
  onSeek: (tMs: number) => void = () => {};
  private duration = 1;
  private selected: string | null = null;
  private head?: HTMLElement;

  constructor(private readonly host: HTMLElement) {
    host.addEventListener('click', (e) => {
      const blk = (e.target as HTMLElement).closest<HTMLElement>('.ln-act');
      if (blk?.dataset.id) {
        this.select(this.selected === blk.dataset.id ? null : blk.dataset.id);
        this.onPick(this.selected);
        return;
      }
      const row = (e.target as HTMLElement).closest<HTMLElement>('.ln-track');
      if (row) {
        const r = row.getBoundingClientRect();
        this.onSeek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * this.duration);
      }
    });
  }

  get selection(): string | null { return this.selected; }

  select(id: string | null): void {
    this.selected = id;
    this.host.querySelectorAll<HTMLElement>('.ln-act').forEach((n) => n.classList.toggle('sel', n.dataset.id === id));
  }

  setRun(run: HRunResponse): void {
    const d = run.decision;
    const tl = d.plan.script?.timeline;
    if (!d.timeline || !tl) { this.host.hidden = true; this.host.innerHTML = ''; this.selected = null; return; }
    let info: TimelineTrackInfo;
    try { info = timelineWindows(d); } catch { this.host.hidden = true; return; }
    this.host.hidden = false;
    this.duration = Math.max(1, run.clip.durationMs);
    const pc = (t: number) => `${((Math.max(0, t) / this.duration) * 100).toFixed(3)}%`;
    const vis = visibleActions(d.timeline.actions);
    const row = (t: TrackName) => {
      const acts = d.timeline!.actions.filter((a) => a.track === t);
      const blocks = acts.map((a) => {
        const w = info.actions[a.id];
        const s = tl.actions.find((x) => x.id === a.id);
        if (!w) return '';
        const rise = ((w.arrive - w.t0) / Math.max(1, w.endT - w.t0)) * 100;
        const tip = `${a.id} · ${s?.action ?? a.pose}\npose ${a.pose}${a.root && a.root !== 'stay' ? ` · ${a.root}${a.steps ? ` ${a.steps}` : ''}${a.turnDeg ? ` ${a.turnDeg}°` : ''}` : ''} · size ${a.size} · ${a.easing} · ${a.tempo}${a.cycles ? ` · x${a.cycles}` : ''}${a.hold ? ' · holds' : ''}\n${(w.t0 / 1000).toFixed(2)}-${(w.endT / 1000).toFixed(2)} s · confidence ${a.confidence.toFixed(2)}\nclick to aim feedback at this action`;
        return `<div class="ln-act${vis.has(a.id) ? '' : ' quiet'}${this.selected === a.id ? ' sel' : ''}" data-id="${a.id}" data-beat="${a.beat}" style="left:${pc(w.t0)};width:${pc(Math.max(80, w.endT - w.t0))};--rise:${rise.toFixed(1)}%" title="${esc(tip)}"><b>${esc(a.pose.replace(/_/g, ' '))}</b><span>${esc(s?.action ?? '')}</span></div>`;
      }).join('');
      return `<div class="ln-row"><span class="ln-label">${esc(TRACK_LABEL[t])}</span><div class="ln-track" data-track="${t}">${blocks}</div></div>`;
    };
    const overlaps = d.timeline.overlaps.filter((o) => o.shiftMs).map((o) => `${o.a}/${o.b}: ${o.order === 'free' ? `${o.lead === 'together' ? 'together' : `${o.lead === 'a' ? o.a : o.b} leads`}` : `${o.order === 'a_first' ? o.a : o.b} finishes first`} (${o.shiftMs > 0 ? '+' : ''}${o.shiftMs} ms)`);
    this.host.innerHTML = `<div class="ln-head"><span>Layered timeline · ${d.timeline.actions.length} actions on ${new Set(d.timeline.actions.map((a) => a.track)).size} tracks</span>${overlaps.length ? `<small title="${esc(overlaps.join('\n'))}">${overlaps.length} overlap fix${overlaps.length > 1 ? 'es' : ''}</small>` : ''}<small class="ln-hint">click an action to aim feedback at it</small></div>` +
      TRACKS.map(row).join('') + '<div class="ln-headline"></div>';
    this.head = this.host.querySelector<HTMLElement>('.ln-headline') ?? undefined;
    if (this.selected && !d.timeline.actions.some((a) => a.id === this.selected)) this.selected = null;
  }

  setTime(t: number): void {
    if (!this.head || this.host.hidden) return;
    // lanes span the same width as the main timeline track (labels float over the lane start)
    const w = this.host.clientWidth - 28;
    this.head.style.left = `${14 + Math.max(0, Math.min(1, t / this.duration)) * w}px`;
  }
}
