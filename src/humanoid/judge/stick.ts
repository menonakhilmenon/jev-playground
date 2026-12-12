// No-browser contact sheet: orthographic 3/4 stick figures rendered to PNG with sharp (SVG -> PNG).
// Used for judge fixtures/probes and as the Tier 2/3 fallback when the Playwright capturer is unavailable.
import sharp from 'sharp';
import type { JointName, JointSample, JointTrace, Vec3 } from '../types.js';
import { type BeatRange, beatAt, BONES } from './beats.js';

export interface StickSheetOptions {
  cols?: number;
  rows?: number;
  /** One label per tile; default `t=…ms · beat i` (beat only when `beats` is given). */
  labels?: string[];
  /** Beat ranges (beatRanges(clip, decision)) — used to pick one tile per beat and to label tiles. */
  beats?: BeatRange[];
  /** Explicit tile times (ms); default pickSheetTimes(). */
  times?: number[];
  tilePx?: number;
  /** Camera azimuth (deg, 0 = straight in front of a character at yaw 0) and elevation (deg). */
  azimuthDeg?: number;
  elevationDeg?: number;
  title?: string;
}

/** Text to put in judge prompts when the sheet came from renderStickSheet. */
export const STICK_SHEET_NOTE =
  'Each tile is a simple stick figure seen from the front-right at a 3/4 angle, slightly from above, standing on a gray floor grid (grid lines 0.5 m apart). The character\'s LEFT arm and leg are BLUE, the RIGHT arm and leg are RED, torso and head are dark gray. A black dot marks the hips. Short lines from the ankles are the feet (soles rest on the floor when standing). Body parts below the floor plane are drawn faint and dashed.';

/**
 * Picks n tile times: one per beat at its settled moment (85% into the beat), the rest evenly spaced, sorted.
 * Always includes t=0 when there is room.
 */
export function pickSheetTimes(durationMs: number, beats: BeatRange[] = [], n = 9): number[] {
  const picks = new Set<number>();
  for (const b of beats.slice(0, n)) picks.add(Math.round(b.t0 + (b.t1 - b.t0) * 0.85));
  if (picks.size < n) picks.add(0);
  const even = Array.from({ length: n }, (_, i) => Math.round((durationMs * i) / Math.max(1, n - 1)));
  // Fill with evenly spaced times farthest from existing picks.
  while (picks.size < n) {
    let best = even[0];
    let bestGap = -1;
    for (const t of even) {
      const gap = Math.min(...[...picks].map((p) => Math.abs(p - t)));
      if (gap > bestGap) [best, bestGap] = [t, gap];
    }
    if (bestGap <= 0) break;
    picks.add(best);
  }
  return [...picks].sort((a, b) => a - b).slice(0, n);
}

function nearest(samples: JointSample[], t: number): JointSample {
  let best = samples[0];
  for (const s of samples) if (Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  return best;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function renderStickSheet(trace: JointTrace, opts: StickSheetOptions = {}): Promise<Buffer> {
  const cols = opts.cols ?? 3;
  const rows = opts.rows ?? 3;
  const n = cols * rows;
  const tile = opts.tilePx ?? 256;
  const labelH = 22;
  const S = trace.samples;
  if (!S.length) throw new Error('renderStickSheet: trace has no samples');
  const duration = S[S.length - 1].t;
  const times = (opts.times ?? pickSheetTimes(duration, opts.beats, n)).slice(0, n);
  const frames = times.map((t) => nearest(S, t));

  const az = ((opts.azimuthDeg ?? -35) * Math.PI) / 180;
  const el = ((opts.elevationDeg ?? 15) * Math.PI) / 180;
  // Camera in front of the character (at +Z), rotated by az about Y, tilted down by el.
  const proj = (p: Vec3): [number, number, number] => {
    const x = p[0] * Math.cos(az) - p[2] * Math.sin(az);
    const z = p[0] * Math.sin(az) + p[2] * Math.cos(az); // toward camera
    const sx = x; // camera looks along -Z, so the character's left (+X) appears on screen right
    const sy = p[1] * Math.cos(el) - z * Math.sin(el);
    return [sx, sy, z];
  };

  // Floor grid around the mean root.
  const cx = S.reduce((a, s) => a + s.root.x, 0) / S.length;
  const cz = S.reduce((a, s) => a + s.root.z, 0) / S.length;
  const grid: Array<[Vec3, Vec3]> = [];
  for (let k = -2; k <= 2; k++) {
    grid.push([[cx + k * 0.5, 0, cz - 1], [cx + k * 0.5, 0, cz + 1]]);
    grid.push([[cx - 1, 0, cz + k * 0.5], [cx + 1, 0, cz + k * 0.5]]);
  }

  // Uniform scale fitting every frame and the grid.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const fit = (p: Vec3) => {
    const [x, y] = proj(p);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  };
  for (const f of frames) for (const p of Object.values(f.world)) fit(p);
  for (const [a, b] of grid) { fit(a); fit(b); }
  maxY += 0.12; // head circle
  const pad = 10;
  const avail = tile - labelH - 2 * pad;
  const k = Math.min(avail / (maxX - minX || 1), avail / (maxY - minY || 1));
  const offX = pad + (avail - (maxX - minX) * k) / 2;
  const offY = labelH + pad + (avail - (maxY - minY) * k) / 2;
  const toPx = (p: Vec3): [number, number, number] => {
    const [x, y, z] = proj(p);
    return [offX + (x - minX) * k, offY + (maxY - y) * k, z];
  };

  const color = (j: JointName) => (j.startsWith('l_') ? '#2563eb' : j.startsWith('r_') ? '#dc2626' : '#374151');
  const parts: string[] = [];
  const titleH = opts.title ? 26 : 0;
  frames.forEach((f, i) => {
    const ox = (i % cols) * tile;
    const oy = titleH + Math.floor(i / cols) * tile;
    const g: string[] = [];
    g.push(`<rect x="0" y="0" width="${tile}" height="${tile}" fill="#ffffff" stroke="#d1d5db"/>`);
    for (const [a, b] of grid) {
      const [x1, y1] = toPx(a);
      const [x2, y2] = toPx(b);
      g.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#e5e7eb" stroke-width="1"/>`);
    }
    // Shadow: floor projection of the ankles and hips.
    const shadow = (['l_ankle', 'r_ankle', 'hips'] as JointName[]).map((j) => toPx([f.world[j][0], 0, f.world[j][2]]));
    g.push(`<polyline points="${shadow.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}" fill="none" stroke="#d1d5db" stroke-width="5" stroke-linecap="round"/>`);
    // Bones (plus feet: ankle -> toe on the sole) far -> near. Anything below the floor is drawn faint and dashed,
    // as if seen through a translucent floor, so sinking/penetration is visible.
    const fwd = [Math.sin((f.root.yaw * Math.PI) / 180), 0, Math.cos((f.root.yaw * Math.PI) / 180)];
    const segs: Array<{ a: Vec3; b: Vec3; j: JointName; w: number }> = BONES.map(([a, b]) => ({ a: f.world[a], b: f.world[b], j: b, w: b.startsWith('l_') || b.startsWith('r_') ? 4 : 6 }));
    for (const j of ['l_ankle', 'r_ankle'] as JointName[]) {
      const p = f.world[j];
      segs.push({ a: p, b: [p[0] + fwd[0] * 0.15, p[1] - 0.07, p[2] + fwd[2] * 0.15], j, w: 4 });
    }
    const pieces: Array<{ a: Vec3; b: Vec3; j: JointName; w: number; under: boolean }> = [];
    for (const sg of segs) {
      const [ya, yb] = [sg.a[1], sg.b[1]];
      if ((ya >= 0) === (yb >= 0)) pieces.push({ ...sg, under: ya < 0 });
      else {
        const u = ya / (ya - yb);
        const m: Vec3 = [sg.a[0] + (sg.b[0] - sg.a[0]) * u, 0, sg.a[2] + (sg.b[2] - sg.a[2]) * u];
        pieces.push({ ...sg, b: m, under: ya < 0 }, { ...sg, a: m, under: yb < 0 });
      }
    }
    const drawn = pieces.map((pc) => ({ pc, pa: toPx(pc.a), pb: toPx(pc.b) })).sort((u, v) => (u.pa[2] + u.pb[2]) - (v.pa[2] + v.pb[2]));
    for (const { pc, pa, pb } of drawn) {
      const style = pc.under ? ' stroke-opacity="0.35" stroke-dasharray="4 3"' : '';
      g.push(`<line x1="${pa[0].toFixed(1)}" y1="${pa[1].toFixed(1)}" x2="${pb[0].toFixed(1)}" y2="${pb[1].toFixed(1)}" stroke="${color(pc.j)}" stroke-width="${pc.w}" stroke-linecap="round"${style}/>`);
    }
    // Head: circle centered above the head joint along neck->head.
    const h = f.world.head;
    const nk = f.world.neck;
    const d = Math.hypot(h[0] - nk[0], h[1] - nk[1], h[2] - nk[2]) || 1;
    const hc = toPx([h[0] + ((h[0] - nk[0]) / d) * 0.09, h[1] + ((h[1] - nk[1]) / d) * 0.09, h[2] + ((h[2] - nk[2]) / d) * 0.09]);
    g.push(`<circle cx="${hc[0].toFixed(1)}" cy="${hc[1].toFixed(1)}" r="${(0.1 * k).toFixed(1)}" fill="#f3f4f6" stroke="#374151" stroke-width="3"/>`);
    const hp = toPx(f.world.hips);
    g.push(`<circle cx="${hp[0].toFixed(1)}" cy="${hp[1].toFixed(1)}" r="4" fill="#111827"/>`);
    for (const j of ['l_wrist', 'r_wrist'] as JointName[]) {
      const p = toPx(f.world[j]);
      g.push(`<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="4" fill="${color(j)}"/>`);
    }
    const beat = opts.beats ? beatAt(opts.beats, f.t) : undefined;
    const label = opts.labels?.[i] ?? `t=${Math.round(f.t)}ms${beat !== undefined && beat >= 0 ? ` · beat ${beat}` : ''}`;
    g.push(`<rect x="1" y="1" width="${tile - 2}" height="${labelH}" fill="#f9fafb"/>`);
    g.push(`<text x="8" y="16" font-family="Helvetica, Arial, sans-serif" font-size="14" fill="#111827">${esc(label)}</text>`);
    parts.push(`<g transform="translate(${ox},${oy})">${g.join('')}</g>`);
  });
  const W = cols * tile;
  const H = titleH + rows * tile;
  const title = opts.title ? `<text x="8" y="18" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#111827">${esc(opts.title)}</text>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${title}${parts.join('')}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
