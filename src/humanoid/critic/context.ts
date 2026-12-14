// What the critics look at (docs/critic.md): the moments of a clip that matter (per count of a dance run, with the
// card key pose expected there; the key moments of acting beats), rendered front + side, and image strips built from
// them for the vision critic. Node (sharp) for the strips; the moment logic is pure.
import type { HumanoidClip, SequenceDecision } from '../types.js';
import type { CompiledClip, DanceGrid } from '../compile.js';
import { keyMoments } from '../direct/selfcorrect.js';
import { planAnchor } from '../anchor/types.js';

export interface Moment {
  t: number;
  beat: number;
  /** Dance: count from the run's first downbeat. */
  count?: number;
  /** Card key pose expected at this moment (anchored runs). */
  key?: string;
  label: string;
}

export type RenderView = 'front34' | 'side' | 'front';
export type FrameFn = (clip: HumanoidClip, times: number[], view: RenderView, size?: { width: number; height: number }) => Promise<Buffer[]>;

/** The dance grid of a compiled clip (first run). */
export const gridOf = (clip: HumanoidClip): DanceGrid | undefined => (clip as CompiledClip).dance?.[0];

/**
 * Moments to judge. Dance run: per phase, counts 0..3 of the phase (one A -> B -> A cycle and the next landing), with
 * the expected card key (A on multiples of the cycle length, B half way). Acting: selfcorrect keyMoments per beat.
 */
export function clipMoments(decision: SequenceDecision, clip: HumanoidClip, maxPerPhase = 4): Moment[] {
  const grid = gridOf(clip);
  const anchor = planAnchor(decision.plan);
  const out: Moment[] = [];
  if (grid) {
    const cc = anchor?.card.dance?.cycleCounts ?? 2;
    grid.phaseStarts.forEach((ps, i) => {
      const beat = grid.phaseBeats?.[i] ?? grid.beats[i] ?? grid.beats[0];
      // a phase no beat stages (a card interlude such as the YMCA clap) names its own key
      const own = grid.phaseKeys?.[i];
      const ba0 = anchor?.beats[beat];
      const ba = own && ba0 && own !== ba0.key ? { key: own, cycle: null } : ba0;
      const next = grid.phaseStarts[i + 1] ?? grid.counts;
      for (let k = 0; k < Math.min(maxPerPhase, next - ps); k++) {
        const count = ps + k + (k === 0 ? 0.15 : 0); // the downbeat itself is still arriving: a hair after
        const m = k % cc;
        const key = ba ? (m === 0 ? ba.key ?? undefined : m === cc / 2 ? ba.cycle ?? ba.key ?? undefined : undefined) : undefined;
        const t = Math.round(grid.t0Ms + count * grid.countMs);
        if (t > clip.durationMs) continue;
        out.push({ t, beat, count: ps + k, ...(key ? { key } : {}), label: `count ${ps + k + 1}${key ? ` · ${key}` : ''}` });
      }
    });
    // acting beats outside the run
    const inRun = new Set(grid.beats);
    const others = decision.beats.filter((b) => !inRun.has(b.beatIndex));
    if (others.length) {
      const km = keyMoments(clip, others);
      for (const b of others) for (const t of km.get(b.beatIndex) ?? []) out.push({ t, beat: b.beatIndex, label: `beat ${b.beatIndex + 1}` });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  const km = keyMoments(clip, decision.beats);
  for (const b of decision.beats) {
    const ba = anchor?.beats[b.beatIndex];
    (km.get(b.beatIndex) ?? []).forEach((t, i) => out.push({ t, beat: b.beatIndex, ...(ba?.key ? { key: i === 0 ? ba.key : ba.cycle ?? ba.key } : {}), label: `beat ${b.beatIndex + 1}${i ? ' (B)' : ''}${ba?.key ? ` · ${i === 0 ? ba.key : ba.cycle ?? ba.key}` : ''}` }));
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Evenly spaced times over a window. */
export function evenTimes(t0: number, t1: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => Math.round(t0 + ((t1 - t0) * i) / Math.max(1, n - 1)));
}

/** A labelled strip of tiles (cols per row), white background. */
export async function labelledStrip(tiles: Buffer[], labels: string[], opts: { cols?: number; tile?: [number, number]; title?: string } = {}): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const [tw, th] = opts.tile ?? [180, 216];
  const cols = opts.cols ?? Math.min(8, tiles.length);
  const rows = Math.ceil(tiles.length / cols);
  const head = opts.title ? 24 : 0, gap = 4, lab = 18;
  const W = cols * (tw + gap) + gap, H = head + rows * (th + lab + gap) + gap;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const comps: Array<{ input: Buffer; left: number; top: number }> = [];
  const resized = await Promise.all(tiles.map((b) => sharp(b).resize(tw, th, { fit: 'contain', background: '#ffffff' }).png().toBuffer()));
  resized.forEach((buf, i) => {
    const left = gap + (i % cols) * (tw + gap), top = head + gap + Math.floor(i / cols) * (th + lab + gap);
    comps.push({ input: buf, left, top });
    comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${tw}" height="${lab}"><text x="3" y="13" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#111827">${esc(labels[i] ?? '')}</text></svg>`), left, top: top + th });
  });
  if (opts.title) comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${head}"><text x="6" y="17" font-family="Helvetica, Arial, sans-serif" font-size="14" fill="#111827">${esc(opts.title)}</text></svg>`), left: 0, top: 0 });
  return sharp({ create: { width: W, height: H, channels: 3, background: '#ffffff' } }).composite(comps).png().toBuffer();
}

/** Side-by-side before / after tile (for the dashboard's tried edits). */
export async function beforeAfter(before: Buffer, after: Buffer, size: [number, number] = [200, 240]): Promise<Buffer> {
  return labelledStrip([before, after], ['before', 'after'], { cols: 2, tile: size });
}
