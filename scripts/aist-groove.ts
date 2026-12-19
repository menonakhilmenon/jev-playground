// Measured dance groove from AIST++ (docs/groove.md): beat-locked pelvis bounce, lateral weight shift, knee flexion
// and ankle rise, per genre, from the 3D keypoints of dancers d01-d15 (the template set). Dancers d16-d30 are measured
// the same way and stored as the held-out reference (they dance the other five genres: AIST++ gives each genre its
// own three dancers). Only phase-binned aggregate curves and scalar percentiles are written; no frames or sequences.
//
// AIST++ annotations: CC BY 4.0 (Google LLC). Li, Yang, Ross, Kanazawa, "AI Choreographer: Music Conditioned 3D Dance
// Generation with AIST++", ICCV 2021. AIST Dance Video Database: Tsuchida, Fukayama, Hamasaki, Goto, ISMIR 2019.
// The keypoints are read with the non-executing pickle walker (src/humanoid/critic/pklarrays.ts).
//
//   npx tsx scripts/aist-groove.ts [--aist out/mocap-raw/aistpp/x/keypoints3d] [--out data/dance/aist-groove.json]
//        [--ts src/humanoid/anatomy/groove-data.ts]
//
// Tempo: the music id m<GG><k> encodes the BPM: k = 0..5 -> 80..130 BPM (step 10) for every genre but house
// (mHO: 110..135, step 5). Beat phase = t * BPM / 60 counted from the first frame (the music and the keypoints start
// together); the script reports how tightly the bounce locks to that grid across sequences (circular R), which checks
// both the tempo table and the t = 0 alignment.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readPickleArrays } from '../src/humanoid/critic/pklarrays.js';
import { BINS, binMean, dropTemplate, harmonic, measureGroove, pct, quantile, round, shiftTemplate, type GrooveFrame, type GrooveMeasure, type V3 } from '../src/humanoid/critic/groovefeat.js';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const dir = opt('--aist') ?? 'out/mocap-raw/aistpp/x/keypoints3d';
const outPath = opt('--out') ?? 'data/dance/aist-groove.json';
const FPS = 60;
const GENRES: Record<string, string> = { BR: 'break', PO: 'pop', LO: 'lock', MH: 'middle hip-hop', LH: 'LA hip-hop', HO: 'house', WA: 'waack', KR: 'krump', JS: 'street jazz', JB: 'ballet jazz' };

export function bpmOf(music: string): number {
  const g = music.slice(1, 3), k = Number(music.slice(3));
  return g === 'HO' ? 110 + 5 * k : 80 + 10 * k;
}

interface SeqMeasure extends GrooveMeasure { genre: string; dancer: number; basic: boolean; bpm: number }

/** AIST++ keypoints3d (COCO-17, cm) at 60 fps; the first and last second dropped; phase from frame 0 of the file. */
function measure(data: Float64Array, n: number, bpm: number): GrooveMeasure | null {
  const P = (f: number, k: number): V3 => [data[(f * 17 + k) * 3] / 100, data[(f * 17 + k) * 3 + 1] / 100, data[(f * 17 + k) * 3 + 2] / 100];
  const f0 = FPS, f1 = n - FPS;
  if (f1 - f0 < 4 * FPS) return null;
  const frames: GrooveFrame[] = [];
  for (let f = f0; f < f1; f++) frames.push({ lhip: P(f, 11), rhip: P(f, 12), lk: P(f, 13), rk: P(f, 14), la: P(f, 15), ra: P(f, 16) });
  const cpf = bpm / 60 / FPS;
  return measureGroove(frames, FPS, (i) => (f0 + i) * cpf, cpf);
}

function circ(ph: number[]) {
  let c = 0, s = 0;
  for (const p of ph) { c += Math.cos(2 * Math.PI * p); s += Math.sin(2 * Math.PI * p); }
  return { mean: (((Math.atan2(s, c) / (2 * Math.PI)) % 1) + 1) % 1, R: Math.hypot(c, s) / Math.max(1, ph.length) };
}
function circW(ph: number[], w: number[]) {
  let c = 0, s = 0, W = 0;
  ph.forEach((p, i) => { c += w[i] * Math.cos(2 * Math.PI * p); s += w[i] * Math.sin(2 * Math.PI * p); W += w[i]; });
  return { mean: (((Math.atan2(s, c) / (2 * Math.PI)) % 1) + 1) % 1, R: Math.hypot(c, s) / Math.max(1e-9, W) };
}
/** Rotate a periodic curve so bin k comes first. */
const rot = (c: number[], k: number) => { const n = c.length, j = ((k % n) + n) % n; return [...c.slice(j), ...c.slice(0, j)]; };
const argmin = (c: number[]) => c.reduce((j, v, i) => (v < c[j] ? i : j), 0);
/** A sequence grooves on the grid when its bounce locks to the tempo (lock_ratio >= LOCKED). */
const LOCKED = 2;
function curveStats(cs: number[][]) {
  const nb = cs[0].length;
  const at = (q: number) => Array.from({ length: nb }, (_, b) => quantile(cs.map((c) => c[b]), q));
  const mean = Array.from({ length: nb }, (_, b) => cs.reduce((a, c) => a + (Number.isFinite(c[b]) ? c[b] : 0), 0) / cs.length);
  return { mean, p25: at(0.25), p50: at(0.5), p75: at(0.75) };
}
function group(ms: SeqMeasure[]) {
  if (!ms.length) return undefined;
  const v = curveStats(ms.map((m) => m.vCurve));
  // the template shape. Within a genre the basic moves bounce at different phases (down and up grooves), so the plain
  // mean flattens; instead each grooving sequence's curve is normalised (0 at its top, 1 at its bottom, drop > 0 =
  // lower), rotated so its bottom is bin 0, the median taken per bin, and the result placed at the genre's bottom
  // phase (circular mean over the grooving sequences, weighted by their beat-locked amplitude).
  const lk = ms.filter((m) => m.lockRatio >= LOCKED);
  const lks = lk.length >= 3 ? lk : ms;
  const bottomW = circW(lks.map((m) => m.bottom), lks.map((m) => m.v1amp));
  const aligned = lks.map((m) => {
    const top = Math.max(...m.vCurve), bot = Math.min(...m.vCurve);
    return rot(m.vCurve.map((x) => (top - x) / Math.max(1e-6, top - bot)), argmin(m.vCurve));
  });
  const shapeAtBottom = Array.from({ length: BINS }, (_, b) => quantile(aligned.map((c) => c[b]), 0.5));
  const sMin = Math.min(...shapeAtBottom), sMax = Math.max(...shapeAtBottom);
  const dropAligned = shapeAtBottom.map((x) => (x - sMin) / Math.max(1e-6, sMax - sMin));
  const bottomBin = Math.round(bottomW.mean * BINS - 0.5);
  const dropShape = rot(dropAligned, -bottomBin);
  const lat = curveStats(ms.map((m) => m.latCurve));
  const lamp = Math.max(...lat.mean.map(Math.abs)) || 1;
  const shiftShape = lat.mean.map((x) => x / lamp);
  const tmpl = dropTemplate(dropShape);
  const sh = shiftTemplate(shiftShape);
  return {
    template: {
      drop: tmpl,
      shift: sh,
      dip_m: quantile(lks.map((m) => m.depth), 0.5),
      dip_over_leg: quantile(lks.map((m) => m.depth / m.legLen), 0.5),
      shift_m: quantile(lks.map((m) => m.shift), 0.5),
      shift_over_leg: quantile(lks.map((m) => m.shift / m.legLen), 0.5),
      knee_deg: quantile(lks.map((m) => m.knee), 0.5),
      ankle_rise_m: quantile(lks.map((m) => m.ankleRise), 0.5),
    },
    sequences: ms.length,
    dancers: [...new Set(ms.map((m) => m.dancer))].sort((a, b) => a - b),
    bpm: pct(ms.map((m) => m.bpm)),
    scalars: {
      dip_depth_m: pct(ms.map((m) => m.depth)),
      dip_depth_raw_m: pct(ms.map((m) => m.depthRaw)),
      dip_depth_over_leg: pct(ms.map((m) => m.depthRaw / m.legLen)),
      shift_m: pct(ms.map((m) => m.shift)),
      shift_raw_m: pct(ms.map((m) => m.shiftRaw)),
      knee_range_deg: pct(ms.map((m) => m.knee)),
      knee_range_raw_deg: pct(ms.map((m) => m.kneeRange)),
      knee_level_deg: pct(ms.map((m) => m.kneeLevel)),
      ankle_rise_m: pct(ms.map((m) => m.ankleRise)),
      lock_ratio: pct(ms.map((m) => m.lockRatio)),
      leg_len_m: pct(ms.map((m) => m.legLen)),
    },
    locked_share: lk.length / ms.length,
    bottom_phase: { ...circ(ms.map((m) => m.bottom)), median: quantile(ms.map((m) => ((m.bottom + 0.5) % 1) - 0.5), 0.5) },
    bottom_phase_grooving: bottomW,
    grooving: {
      sequences: lks.length,
      dip_depth_m: pct(lks.map((m) => m.depth)),
      shift_m: pct(lks.map((m) => m.shift)),
      knee_range_deg: pct(lks.map((m) => m.knee)),
      ankle_rise_m: pct(lks.map((m) => m.ankleRise)),
    },
    curves: {
      pelvis_y_m: v,
      drop_shape: dropShape,
      drop_shape_from_bottom: dropAligned,
      lateral_2count_m: lat,
      shift_shape_2count: shiftShape,
      knee_flex_deg: curveStats(ms.map((m) => m.kneeCurve)),
      ankle_rise_m: curveStats(ms.map((m) => m.ankleCurve)),
    },
  };
}

if (!existsSync(dir)) { console.error(`no AIST++ keypoints at ${dir} (see scripts/critic-dance-stats.ts for the download)`); process.exit(1); }
const files = readdirSync(dir).filter((f) => f.endsWith('.pkl')).sort();
const all: SeqMeasure[] = [];
let skipped = 0;
for (const f of files) {
  const parts = f.replace(/\.pkl$/, '').split('_');
  const genre = parts[0].slice(1), dancer = Number(parts[3].slice(1)), music = parts[4], basic = parts[1] === 'sBM';
  try {
    const arrs = readPickleArrays(readFileSync(join(dir, f)));
    const a = arrs.find((x) => x.key === 'keypoints3d_optim') ?? arrs.find((x) => x.key === 'keypoints3d');
    if (!a || a.shape[1] !== 17) { skipped++; continue; }
    const bpm = bpmOf(music);
    const m = measure(a.data, a.shape[0], bpm);
    if (!m) { skipped++; continue; }
    all.push({ genre, dancer, basic, bpm, ...m });
  } catch { skipped++; }
}
const train = all.filter((m) => m.dancer <= 15), held = all.filter((m) => m.dancer >= 16);
console.log(`sequences: ${all.length} (${skipped} skipped); template d01-d15: ${train.length}; held-out d16-d30: ${held.length}`);

const genresOf = (ms: SeqMeasure[]) => [...new Set(ms.map((m) => m.genre))].sort();
const block = (ms: SeqMeasure[]) => {
  const out: Record<string, unknown> = { all: group(ms), basic: group(ms.filter((m) => m.basic)) };
  for (const g of genresOf(ms)) {
    out[g] = group(ms.filter((m) => m.genre === g));
    out[`${g}_basic`] = group(ms.filter((m) => m.genre === g && m.basic));
  }
  return out;
};
const result = {
  version: 1,
  builtAt: new Date().toISOString(),
  source: {
    name: 'AIST++ 3D keypoints (keypoints3d_optim, COCO-17, 60 fps)',
    licence: 'CC BY 4.0 (annotations, Google LLC). Only aggregate phase-binned statistics are stored here.',
    attribution: 'Li, Yang, Ross, Kanazawa. AI Choreographer: Music Conditioned 3D Dance Generation with AIST++. ICCV 2021. Tsuchida, Fukayama, Hamasaki, Goto. AIST Dance Video Database. ISMIR 2019.',
  },
  method: {
    binsPerCount: BINS,
    beat: 'phase = t * BPM / 60 from the first frame; BPM from the music id (m<GG>k: 80 + 10k, house 110 + 5k); first and last second dropped',
    pelvis: 'hip midpoint height minus its 2-count centred moving average (m); curve = beat-phase-binned mean per sequence; dip_depth = its range; dip_depth_raw = median per-count range of the detrended height',
    lateral: 'hip midpoint minus the ankle midpoint along the dancer\'s left (right hip -> left hip), minus a 4-count moving average (m); 2-count curve rotated by whole counts so count 1 is the left side; shift = its range',
    knee: 'flexion = 180 - hip-knee-ankle angle, mean of both knees (deg), detrended over 2 counts',
    ankle: 'the higher ankle above its own 5th-percentile height (m): the free foot\'s rise, a heel pop or a step',
    grooving: 'sequences whose bounce locks to the beat (lock_ratio >= 2); drop_shape = their per-sequence curves normalised (0 top, 1 bottom), aligned at the bottom, per-bin median, placed at bottom_phase_grooving (circular mean weighted by the beat-locked amplitude)',
    bottom_phase: 'phase of the bounce curve\'s minimum in counts after the beat (0 = on the beat; circular mean and R over sequences)',
    lock_ratio: 'beat-frequency amplitude at the true tempo / mean at +-7 % detuned tempos (>> 1: the bounce locks to the grid)',
    split: 'templates from dancers d01-d15 (genres JS, BR, JB, PO, LO); held-out reference from d16-d30 (LH, HO, MH, WA, KR)',
  },
  genres: GENRES,
  template: block(train),
  heldout: block(held),
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(round(result)) + '\n');

const show = (name: string, g: ReturnType<typeof group>) => {
  if (!g) return;
  const s = g.scalars;
  console.log(`${name.padEnd(16)} n=${String(g.sequences).padStart(3)} dip ${(s.dip_depth_m.median * 100).toFixed(1)}cm (raw ${(s.dip_depth_raw_m.median * 100).toFixed(1)}) bottom ${g.bottom_phase.mean.toFixed(2)} R=${g.bottom_phase.R.toFixed(2)} shift ${(s.shift_m.median * 100).toFixed(1)}cm (raw ${(s.shift_raw_m.median * 100).toFixed(1)}) knee ${s.knee_range_deg.median.toFixed(1)}deg (raw ${s.knee_range_raw_deg.median.toFixed(1)}, level ${s.knee_level_deg.median.toFixed(0)}) ankle ${(s.ankle_rise_m.median * 100).toFixed(1)}cm lock ${s.lock_ratio.median.toFixed(1)} | grooving ${g.grooving.sequences}: dip ${(g.grooving.dip_depth_m.median * 100).toFixed(1)}cm bottom ${g.bottom_phase_grooving.mean.toFixed(2)} R=${g.bottom_phase_grooving.R.toFixed(2)} shift ${(g.grooving.shift_m.median * 100).toFixed(1)}cm knee ${g.grooving.knee_range_deg.median.toFixed(1)}`);
  console.log('   shape', g.curves.drop_shape.map((x) => x.toFixed(2)).join(' '));
};
for (const [set, ms] of [['template', train], ['heldout', held]] as const) {
  console.log(`--- ${set}`);
  show('all', group(ms));
  show('basic', group(ms.filter((m) => m.basic)));
  for (const g of genresOf(ms)) { show(g, group(ms.filter((m) => m.genre === g))); show(`${g}_basic`, group(ms.filter((m) => m.genre === g && m.basic))); }
}
console.log(`wrote ${outPath}`);

// the compile-time templates (src/humanoid/anatomy/groove-data.ts): derived numbers only, per template genre
const tsOut = opt('--ts') ?? 'src/humanoid/anatomy/groove-data.ts';
const T = result.template as Record<string, ReturnType<typeof group>>;
const keys = ['all', ...genresOf(train)];
const entries = keys.filter((k) => T[k]).map((k) => {
  const g = T[k]!, t = g.template;
  return `  ${k}: ${JSON.stringify(round({ label: k === 'all' ? 'all five template genres' : GENRES[k], sequences: g.grooving.sequences, drop: t.drop, dipOverLeg: t.dip_over_leg, shiftOverLeg: t.shift_over_leg, shiftCenter: t.shift.center, shiftRise: t.shift.rise, shiftDur: t.shift.dur, kneeDeg: t.knee_deg, ankleRise: t.ankle_rise_m }))},`;
});
writeFileSync(tsOut, `// GENERATED by scripts/aist-groove.ts from AIST++ (CC BY 4.0; Li, Yang, Ross, Kanazawa, ICCV 2021; AIST Dance DB,
// Tsuchida et al., ISMIR 2019), dancers d01-d15 only: aggregate groove templates, no frames (docs/groove.md). Do not edit.
//   drop          the pelvis bounce over one count: c0 + sum a[k] cos(2 pi (k+1) x) + b[k] sin(...), x = counts after the
//                 beat; exactly 0 (top) .. 1 (bottom); top / bottom = their phases
//   dipOverLeg    beat-locked bounce depth / leg length (median of the grooving sequences)
//   shiftOverLeg  beat-locked 2-count lateral range / leg length
//   shiftCenter   centre of the weight transfer (counts after the beat it goes to); shiftRise its 10-90 % time (counts);
//                 shiftDur the length of a smoothstep with that 10-90 % time (capped at 1)
//   kneeDeg       beat-locked knee flexion range; ankleRise the free ankle's beat-locked rise (m)
export interface GrooveTemplate {
  label: string; sequences: number;
  drop: { c0: number; a: number[]; b: number[]; top: number; bottom: number };
  dipOverLeg: number; shiftOverLeg: number; shiftCenter: number; shiftRise: number; shiftDur: number; kneeDeg: number; ankleRise: number;
}
export const GROOVES: Record<string, GrooveTemplate> = {
${entries.join('\n')}
};
`);
console.log(`wrote ${tsOut}`);
const H = result.heldout as Record<string, ReturnType<typeof group>>;
for (const k of Object.keys(H)) { const t = H[k]?.template; if (t && !k.endsWith('_basic')) console.log(`held-out ${k}: top ${t.drop.top.toFixed(3)} bottom ${t.drop.bottom.toFixed(3)} shift centre ${t.shift.center.toFixed(3)} rise ${t.shift.rise.toFixed(3)} dip/leg ${t.dip_over_leg.toFixed(4)} shift/leg ${t.shift_over_leg.toFixed(4)}`); }
for (const k of keys) { const t = T[k]?.template; if (t) console.log(`${k}: top ${t.drop.top.toFixed(3)} bottom ${t.drop.bottom.toFixed(3)} shift centre ${t.shift.center.toFixed(3)} rise ${t.shift.rise.toFixed(3)} dur ${t.shift.dur.toFixed(3)} dip/leg ${t.dip_over_leg.toFixed(4)} shift/leg ${t.shift_over_leg.toFixed(4)}`); }
