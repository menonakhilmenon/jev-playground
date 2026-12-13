// Temporal evidence for the motion-aware VLM judge (docs/judges.md). A single 3x3 contact sheet shows key poses; it
// cannot show HOW the body moves between them (ease, overlap, weight shift, holds, foot contact). The "evidence board"
// adds what a sheet lacks:
//   1. a dense frame strip at fixed intervals (rendered mannequin, or stick figures without a browser),
//   2. a side-view strip,
//   3. motion trails: trajectories of the head, wrists, ankles and hips in a front and a side projection, with a dot
//      every 100 ms (dot spacing = speed: bunched dots = slow / easing, even spacing = constant speed, a gap = a pop),
//      over faint ghost figures,
//   4. speed curves of the same joints over time (holds = flat at 0, ease = bell shapes, keyframed = synchronised
//      trapezoids, jitter = noise).
// Panels 3-4 are pure SVG from a JointTrace (no browser). Nothing on the board says whether a clip is generated or
// real (no beat labels, no clip ids, no prompt).
import sharp from 'sharp';
import type { HumanoidClip, JointName, JointSample, JointTrace, Vec3 } from '../types.js';
import { BONES } from '../judge/beats.js';
import { renderStickSheet } from '../judge/stick.js';

export const TRAIL_JOINTS: Array<{ j: JointName; color: string; label: string }> = [
  { j: 'head', color: '#111827', label: 'head' },
  { j: 'l_wrist', color: '#2563eb', label: 'left wrist' },
  { j: 'r_wrist', color: '#dc2626', label: 'right wrist' },
  { j: 'l_ankle', color: '#0891b2', label: 'left ankle' },
  { j: 'r_ankle', color: '#ea580c', label: 'right ankle' },
  { j: 'hips', color: '#7c3aed', label: 'hips' },
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f1 = (x: number) => x.toFixed(1);

/** Evenly spaced times over [0, duration] (inclusive ends). */
export function stripTimes(durationMs: number, n: number): number[] {
  if (n <= 1) return [0];
  return Array.from({ length: n }, (_, i) => Math.round((durationMs * i) / (n - 1)));
}

function nearest(samples: JointSample[], t: number): JointSample {
  let lo = 0, hi = samples.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (samples[m].t < t) lo = m; else hi = m; }
  return Math.abs(samples[lo].t - t) <= Math.abs(samples[hi].t - t) ? samples[lo] : samples[hi];
}

/** World positions re-expressed so the character's initial facing points at the camera (+Z), centred on the start root. */
function normalizer(samples: JointSample[]) {
  const r0 = samples[0].root;
  const a = (-r0.yaw * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return (p: Vec3): Vec3 => {
    const dx = p[0] - r0.x, dz = p[2] - r0.z;
    return [c * dx + s * dz, p[1], -s * dx + c * dz];
  };
}

export interface TrailOptions { width?: number; height?: number; ghosts?: number; dotMs?: number }

/**
 * Motion trails, front (left panel: looking at the character, its LEFT on the image RIGHT) and side (right panel:
 * the character faces image right), orthographic, same scale. Ghost figures at evenly spaced times, faint to dark.
 */
export async function motionTrailsPng(trace: JointTrace, opts: TrailOptions = {}): Promise<Buffer> {
  return sharp(Buffer.from(motionTrailsSvg(trace, opts))).png().toBuffer();
}

export function motionTrailsSvg(trace: JointTrace, opts: TrailOptions = {}): string {
  const W = opts.width ?? 1200, H = opts.height ?? 440;
  const S = trace.samples;
  if (S.length < 2) throw new Error('motionTrails: need >= 2 samples');
  const norm = normalizer(S);
  const P = S.map((s) => Object.fromEntries((Object.keys(s.world) as JointName[]).map((j) => [j, norm(s.world[j])])) as Record<JointName, Vec3>);
  const head = 26, pad = 18, gap = 24;
  const pw = (W - gap - 2 * pad) / 2, ph = H - head - 2 * pad;
  // bounds over all frames (front: x,y; side: z,y), shared scale
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxY = 0;
  for (const f of P) for (const p of Object.values(f)) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]); maxY = Math.max(maxY, p[1]);
  }
  maxY += 0.15;
  const minY = -0.05;
  const k = Math.min(pw / Math.max(0.6, maxX - minX + 0.3), pw / Math.max(0.6, maxZ - minZ + 0.3), ph / (maxY - minY));
  const cxF = pad + pw / 2, cxS = pad + pw + gap + pw / 2;
  const midX = (minX + maxX) / 2, midZ = (minZ + maxZ) / 2;
  const yPx = (y: number) => head + pad + (maxY - y) * k;
  const front = (p: Vec3): [number, number] => [cxF + (p[0] - midX) * k, yPx(p[1])];
  const side = (p: Vec3): [number, number] => [cxS + (p[2] - midZ) * k, yPx(p[1])];
  const g: string[] = [];
  g.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  g.push(`<text x="${pad}" y="18" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#111827">MOTION TRAILS · front (character's LEFT on image right) | side (character faces right) · dot every ${opts.dotMs ?? 100} ms: close dots = slow, wide = fast · ○ start □ end</text>`);
  for (const [cx] of [[cxF], [cxS]]) {
    g.push(`<line x1="${f1(cx - pw / 2)}" y1="${f1(yPx(0))}" x2="${f1(cx + pw / 2)}" y2="${f1(yPx(0))}" stroke="#9ca3af" stroke-width="2"/>`);
  }
  g.push(`<line x1="${f1(pad + pw + gap / 2)}" y1="${head}" x2="${f1(pad + pw + gap / 2)}" y2="${H - 4}" stroke="#e5e7eb" stroke-width="2"/>`);
  // ghosts
  const nG = opts.ghosts ?? 6;
  const dur = S[S.length - 1].t - S[0].t;
  for (let i = 0; i < nG; i++) {
    const s = nearest(S, S[0].t + (dur * i) / Math.max(1, nG - 1));
    const f = P[S.indexOf(s)];
    const op = (0.12 + 0.28 * (i / Math.max(1, nG - 1))).toFixed(2);
    for (const proj of [front, side]) {
      for (const [a, b] of BONES) {
        const [x1, y1] = proj(f[a]); const [x2, y2] = proj(f[b]);
        g.push(`<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" stroke="#6b7280" stroke-opacity="${op}" stroke-width="3" stroke-linecap="round"/>`);
      }
    }
  }
  // trails
  const dotMs = opts.dotMs ?? 100;
  for (const { j, color } of TRAIL_JOINTS) {
    for (const proj of [front, side]) {
      const pts = P.map((f) => proj(f[j]));
      g.push(`<polyline points="${pts.map(([x, y]) => `${f1(x)},${f1(y)}`).join(' ')}" fill="none" stroke="${color}" stroke-opacity="0.55" stroke-width="1.6"/>`);
      let next = S[0].t;
      S.forEach((s, i) => {
        if (s.t + 1e-6 < next) return;
        next += dotMs;
        const [x, y] = pts[i];
        g.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="2.6" fill="${color}"/>`);
      });
      const [sx, sy] = pts[0]; const [ex, ey] = pts[pts.length - 1];
      g.push(`<circle cx="${f1(sx)}" cy="${f1(sy)}" r="6" fill="none" stroke="${color}" stroke-width="2"/>`);
      g.push(`<rect x="${f1(ex - 5)}" y="${f1(ey - 5)}" width="10" height="10" fill="none" stroke="${color}" stroke-width="2"/>`);
    }
  }
  // legend
  let lx = pad;
  for (const { color, label } of TRAIL_JOINTS) {
    g.push(`<rect x="${lx}" y="${H - 16}" width="12" height="12" fill="${color}"/><text x="${lx + 16}" y="${H - 6}" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#111827">${esc(label)}</text>`);
    lx += 24 + label.length * 7;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${g.join('')}</svg>`;
}

/** Body-frame speed (m/s) per joint (root translation and yaw removed), central differences. */
export function bodySpeeds(trace: JointTrace, joints: JointName[]): Record<string, number[]> {
  const S = trace.samples;
  const bf = (s: JointSample, j: JointName): Vec3 => {
    const w = s.world[j];
    const r = (-s.root.yaw * Math.PI) / 180;
    const c = Math.cos(r), sn = Math.sin(r);
    const dx = w[0] - s.root.x, dz = w[2] - s.root.z;
    return [c * dx + sn * dz, w[1], -sn * dx + c * dz];
  };
  const out: Record<string, number[]> = {};
  for (const j of joints) {
    const pos = S.map((s) => bf(s, j));
    out[j] = S.map((_, i) => {
      const a = Math.max(0, i - 1), b = Math.min(S.length - 1, i + 1);
      const dt = (S[b].t - S[a].t) / 1000;
      return dt > 0 ? Math.hypot(pos[b][0] - pos[a][0], pos[b][1] - pos[a][1], pos[b][2] - pos[a][2]) / dt : 0;
    });
  }
  const root = S.map((_, i) => {
    const a = Math.max(0, i - 1), b = Math.min(S.length - 1, i + 1);
    const dt = (S[b].t - S[a].t) / 1000;
    return dt > 0 ? Math.hypot(S[b].root.x - S[a].root.x, S[b].root.z - S[a].root.z) / dt : 0;
  });
  out.root = root;
  return out;
}

export interface SpeedPlotOptions { width?: number; height?: number }

/** Speed curves (body frame) of head, wrists, ankles, hips, and the root's travel speed (dashed). */
export function speedPlotSvg(trace: JointTrace, opts: SpeedPlotOptions = {}): string {
  const W = opts.width ?? 1200, H = opts.height ?? 300;
  const S = trace.samples;
  const sp = bodySpeeds(trace, TRAIL_JOINTS.map((t) => t.j));
  const head = 26, left = 46, right = 14, bottom = 30;
  const t0 = S[0].t, t1 = S[S.length - 1].t;
  const all = Object.values(sp).flat().sort((a, b) => a - b);
  const vmax = Math.max(0.5, all[Math.floor(all.length * 0.995)] ?? 0.5) * 1.08;
  const x = (t: number) => left + ((t - t0) / Math.max(1, t1 - t0)) * (W - left - right);
  const y = (v: number) => head + (1 - Math.min(v, vmax) / vmax) * (H - head - bottom);
  const g: string[] = [`<rect width="${W}" height="${H}" fill="#ffffff"/>`];
  g.push(`<text x="${left}" y="18" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#111827">SPEED CURVES (m/s, body frame; dashed gray = travel speed of the whole body) · flat at 0 = frozen · bell shapes = eased · flat-topped / simultaneous = mechanical</text>`);
  for (let s = 0; s <= (t1 - t0) / 1000 + 1e-6; s += 0.5) {
    const xx = x(t0 + s * 1000);
    g.push(`<line x1="${f1(xx)}" y1="${head}" x2="${f1(xx)}" y2="${H - bottom}" stroke="${Number.isInteger(s) ? '#d1d5db' : '#f3f4f6'}" stroke-width="1"/>`);
    if (Number.isInteger(s)) g.push(`<text x="${f1(xx - 6)}" y="${H - 10}" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#374151">${s}s</text>`);
  }
  for (let v = 0; v <= vmax; v += vmax > 3 ? 1 : 0.5) {
    g.push(`<line x1="${left}" y1="${f1(y(v))}" x2="${W - right}" y2="${f1(y(v))}" stroke="#f3f4f6" stroke-width="1"/><text x="6" y="${f1(y(v) + 4)}" font-family="Helvetica, Arial, sans-serif" font-size="11" fill="#6b7280">${v.toFixed(1)}</text>`);
  }
  g.push(`<polyline points="${sp.root.map((v, i) => `${f1(x(S[i].t))},${f1(y(v))}`).join(' ')}" fill="none" stroke="#9ca3af" stroke-width="2" stroke-dasharray="6 4"/>`);
  for (const { j, color } of TRAIL_JOINTS) {
    g.push(`<polyline points="${sp[j].map((v, i) => `${f1(x(S[i].t))},${f1(y(v))}`).join(' ')}" fill="none" stroke="${color}" stroke-width="1.8" stroke-opacity="0.85"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${g.join('')}</svg>`;
}

export async function speedPlotPng(trace: JointTrace, opts: SpeedPlotOptions = {}): Promise<Buffer> {
  return sharp(Buffer.from(speedPlotSvg(trace, opts))).png().toBuffer();
}

/** Minimal capturer surface (src/humanoid/capture.ts) so this module stays testable without a browser. */
export interface FrameSource {
  frames(clip: HumanoidClip, times: number[], opts?: { view?: 'front34' | 'side' | 'front'; width?: number; height?: number }): Promise<Buffer[]>;
}

export interface BoardOptions {
  /** Front strip frames (default 12, 2 rows of 6). */
  frontFrames?: number;
  /** Side strip frames (default 6, 1 row). */
  sideFrames?: number;
  width?: number;
  /** Without a capturer the strips are stick figures (renderStickSheet). */
  capturer?: FrameSource;
  /** Clip as rendered (e.g. inPlace for long walks); the trace stays the true motion. */
  renderClip?: HumanoidClip;
}

async function labelledStrip(tiles: Buffer[], times: number[], cols: number, tw: number, th: number, title: string, W: number): Promise<Buffer> {
  const rows = Math.ceil(tiles.length / cols);
  const head = 26, gap = 4;
  const H = head + rows * (th + gap) + gap;
  const comps: Array<{ input: Buffer; left: number; top: number }> = [];
  const x0 = Math.round((W - (cols * tw + (cols - 1) * gap)) / 2);
  tiles.forEach((buf, i) => {
    const left = x0 + (i % cols) * (tw + gap);
    const top = head + gap + Math.floor(i / cols) * (th + gap);
    comps.push({ input: buf, left, top });
    const label = `${(times[i] / 1000).toFixed(2)}s`;
    comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><rect x="2" y="2" rx="4" width="54" height="17" fill="rgba(255,255,255,0.85)"/><text x="7" y="15" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#111827">${label}</text></svg>`), left, top });
  });
  comps.unshift({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${head}"><text x="18" y="18" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#111827">${esc(title)}</text></svg>`), left: 0, top: 0 });
  return sharp({ create: { width: W, height: H, channels: 3, background: '#ffffff' } }).composite(comps).png().toBuffer();
}

async function resizeTiles(bufs: Buffer[], w: number, h: number): Promise<Buffer[]> {
  return Promise.all(bufs.map((b) => sharp(b).resize(w, h, { fit: 'contain', background: '#ffffff' }).png().toBuffer()));
}

/** Stick-figure tiles (no browser): one renderStickSheet per tile, as PNGs. */
async function stickTiles(trace: JointTrace, times: number[], az: number, px: number): Promise<Buffer[]> {
  return Promise.all(times.map((t) => renderStickSheet(trace, { cols: 1, rows: 1, times: [t], tilePx: px, azimuthDeg: az, labels: [''] })));
}

export interface EvidenceBoard {
  png: Buffer;
  frontTimes: number[];
  sideTimes: number[];
  source: 'rendered' | 'stick';
}

/** The full evidence board for one clip (one PNG, ~1200 x 1500). */
export async function evidenceBoard(clip: HumanoidClip, trace: JointTrace, opts: BoardOptions = {}): Promise<EvidenceBoard> {
  const W = opts.width ?? 1200;
  const nF = opts.frontFrames ?? 12, nS = opts.sideFrames ?? 6;
  const frontTimes = stripTimes(clip.durationMs, nF);
  const sideTimes = stripTimes(clip.durationMs, nS);
  const tw = 190, th = 228;
  const cols = Math.ceil(nF / 2);
  let front: Buffer[], side: Buffer[];
  const rc = opts.renderClip ?? clip;
  if (opts.capturer) {
    front = await resizeTiles(await opts.capturer.frames(rc, frontTimes, { view: 'front34', width: 380, height: 456 }), tw, th);
    side = await resizeTiles(await opts.capturer.frames(rc, sideTimes, { view: 'side', width: 380, height: 456 }), tw, th);
  } else {
    front = await resizeTiles(await stickTiles(trace, frontTimes, -35, 256), tw, th);
    side = await resizeTiles(await stickTiles(trace, sideTimes, -90, 256), tw, th);
  }
  const step = (n: number) => Math.round(clip.durationMs / Math.max(1, n - 1));
  const parts = await Promise.all([
    labelledStrip(front, frontTimes, cols, tw, th, `FRAMES, front 3/4 view, one every ${step(nF)} ms (read left to right, top to bottom)`, W),
    labelledStrip(side, sideTimes, nS, tw, th, `FRAMES, side view, one every ${step(nS)} ms`, W),
    motionTrailsPng(trace, { width: W, height: 440 }),
    speedPlotPng(trace, { width: W, height: 300 }),
  ]);
  const metas = await Promise.all(parts.map((p) => sharp(p).metadata()));
  const H = metas.reduce((a, m) => a + (m.height ?? 0) + 6, 0);
  let top = 0;
  const comps = parts.map((input, i) => { const o = { input, left: 0, top }; top += (metas[i].height ?? 0) + 6; return o; });
  const png = await sharp({ create: { width: W, height: H, channels: 3, background: '#e5e7eb' } }).composite(comps).png().toBuffer();
  return { png, frontTimes, sideTimes, source: opts.capturer ? 'rendered' : 'stick' };
}

/** Text describing the board, for judge prompts. */
export const BOARD_NOTE = [
  'Each evidence board shows ONE animation of a plain wooden mannequin (no face, no fingers, no props) in four panels:',
  '(1) FRAMES front 3/4 view at fixed time intervals; (2) FRAMES side view at fixed intervals;',
  '(3) MOTION TRAILS: the paths of the head, wrists, ankles and hips over the whole animation in a front and a side projection, with a dot every 100 ms (dots close together = slow, far apart = fast, evenly spaced along a straight line = constant-speed interpolation, a jump = a pop) over faint ghost figures;',
  '(4) SPEED CURVES of the same joints over time (m/s, root travel removed; flat at zero = frozen; smooth bell-shaped bumps that start and stop at slightly different times = natural; flat-topped, perfectly simultaneous or jagged curves = mechanical / jittery).',
  'Left and right are the character\'s own (left = blue, right = red).',
].join(' ');
