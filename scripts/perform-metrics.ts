// Whiteboard, conducting and magic-trick metrics (docs/perform.md) for saved UI-path runs ({ decision, clip } JSON,
// structural-runs.ts).
//   npx tsx scripts/perform-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms. The props come from the clip.held records (a before run has none: NaN); what can be
// read off the body alone is measured on the posed body, so the before runs read the same way.
//   whiteboard: strokes   the ink's strokes (the board record's ink rows, a gap of 60 ms or more between); inkCm the
//                         ink's length; penOnMm the posed marker tip's distance from the board's face while inking
//                         (95th percentile, mm: the tip is on the board); liftMm the median of the tip's furthest
//                         distance from the face in each gap between strokes (mm: the pen lifts between words);
//               sideCm    the pelvis's travel along the board over the sidestep; turnDeg the heading's turn from the
//                         start to the writing; endDeg the heading at the end against the start (0 = facing the audience
//                         again); glances the looks back at the audience; capOff / capOn the cap's closed end off the
//                         marker's tip (3 cm or more) at the first stroke / back over it (1.5 cm or less) at the end
//   conduct:    ictus     the beats staged (clip.mlb counts); bpm the tempo staged; dips the posed baton tip's low
//                         points (a local minimum of its height in the heading frame, 2 cm or more under the highs
//                         either side) over mf-cresc; dipBpm 60000 / the median gap between them; patternCm the tip's
//                         side-to-side range over mf (cm); patternPct the bars whose beat 2 is in toward the body's left
//                         of beat 1, beat 3 out to its right of beat 1 and beat 4 above beat 3 (the 4/4 down-left-right-
//                         up); hushPct the hush's frames with the left palm facing down (its normal 0.6 or more down);
//                         crescCm the left wrist's rise over the crescendo; cutoff the cut-off staged (1 / 0)
//   magic:      trick     card / rabbit / coin; phases the trick's phases staged;
//               card:     spreadDeg the fan's widest spread; shownCm the picked card's height over the head when shown
//                         (the in-hand card's centre, max); revealCm the same for the reveal
//               rabbit:   taps the wand's taps on the brim; rabbitCm the rabbit's highest point over the hat's crown
//               coin:     vanishPct the open-hand phase with the coin hidden (palmed); earCm the posed right fingertips'
//                         distance from the head's side at the middle of the reach behind the ear; produceCm the coin's
//                         height over the head when produced (max)
//   tier1: the judge's hard checks (pass, else the failing names); smooth / balance / grounded / sliding / timing:
//   those checks
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handFrame, handPoint } from '../src/humanoid/groom.js';
import { BATON, MARKER_TIP } from '../src/humanoid/perform.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface PerformMetrics {
  kind: string; durS: number;
  strokes: number; inkCm: number; penOnMm: number; liftMm: number; sideCm: number; turnDeg: number; endDeg: number; glances: number; capOff: number; capOn: number;
  ictus: number; bpm: number; dips: number; dipBpm: number; patternCm: number; patternPct: number; hushPct: number; crescCm: number; cutoff: number;
  trick: string; phases: string; spreadDeg: number; shownCm: number; revealCm: number; taps: number; rabbitCm: number; vanishPct: number; earCm: number; produceCm: number;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const heading = (f: FkResult) => { const v = V(0, 0, 1).applyQuaternion(f.rot.hips); return Math.atan2(v.x, v.z); };
const wrapD = (a: number) => { let d = a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
const deg = (r: number) => (r * 180) / Math.PI;

const WB = /\b(?:white|black|chalk|dry[- ]erase|marker)\s*board|\bboard\b/;
const COND = /\bconduct|\borchestra|\bsymphony|\bmaestro|\bbaton/;
const MAGIC = /\bmagic|\btrick\b|\brabbit|\bcoin\b|\bmagician|\bconjur|\babracadabra/;
export const PERFORM_KIND = (p: string): string => (COND.test(p) ? 'conduct' : WB.test(p) ? 'whiteboard' : MAGIC.test(p) ? 'magic' : '');

interface Held { object: string; mlb?: { path: number[][] } }
const rowsOf = (clip: HumanoidClip, o: string) => (clip as { held?: Held[] }).held?.find((h) => h.object === o)?.mlb?.path;
const pt = (row: number[], k: number) => V(row[1 + 3 * k], row[2 + 3 * k], row[3 + 3 * k]);
const rowAt = (rows: number[][], t: number) => { let q = 0; while (q + 1 < rows.length && rows[q + 1][0] <= t) q++; return rows[q]; };
const decAt = (row: number[], c: number, nk: number, k: number) => { const cc = pt(row, c), n = pt(row, nk).sub(cc).normalize(); return pt(row, k).sub(cc).dot(n); };

export function performMetrics(clip: HumanoidClip, decision: SequenceDecision): PerformMetrics | undefined {
  const kind = PERFORM_KIND(decision.prompt.toLowerCase());
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass);
  const ck = (n: string) => { const r = res.find((x) => x.name === n); return !r ? '-' : r.pass ? 'pass' : 'fail'; };
  const soft = ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].map((n) => res.find((x) => x.name === n)).filter((r) => r && !r.pass);
  const out: PerformMetrics = {
    kind, durS: Math.round(clip.durationMs / 100) / 10,
    strokes: NaN, inkCm: NaN, penOnMm: NaN, liftMm: NaN, sideCm: NaN, turnDeg: NaN, endDeg: NaN, glances: NaN, capOff: NaN, capOn: NaN,
    ictus: NaN, bpm: NaN, dips: NaN, dipBpm: NaN, patternCm: NaN, patternPct: NaN, hushPct: NaN, crescCm: NaN, cutoff: NaN,
    trick: '', phases: '', spreadDeg: NaN, shownCm: NaN, revealCm: NaN, taps: NaN, rabbitCm: NaN, vanishPct: NaN, earCm: NaN, produceCm: NaN,
    tier1: fails.length ? fails.map((r) => r.name).join('+') : 'pass', smooth: ck('smoothness'), balance: ck('balance'), grounded: ck('feet_grounded'), sliding: ck('foot_sliding'), timing: ck('timing'),
    failDetail: [...fails, ...soft].map((r) => `${r!.name}: ${r!.detail.slice(0, 160)}`).join(' | '),
  };
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); }
  const at = (t: number) => fr[Math.max(0, Math.min(n, Math.round(t / DT)))];
  const hd = fr.map(heading);
  const f = (clip as { mlb?: { kind: string; counts?: number[]; bpm?: number; bars?: number[]; phases?: Record<string, [number, number]>; focus?: [number, number][]; pats?: number[]; trick?: string }[] }).mlb?.find((m) => m.kind === kind);
  const ph = f?.phases ?? {};
  if (f) out.phases = Object.keys(ph).join('/');
  /** A point in the heading frame round the chest (x left, y up, z forward). */
  const loc = (i: number, p: Vector3) => { const h = hd[i], d = p.clone().sub(fr[i].pos.chest); return V(d.x * Math.cos(h) - d.z * Math.sin(h), d.y, d.x * Math.sin(h) + d.z * Math.cos(h)); };

  if (kind === 'whiteboard') {
    out.turnDeg = Math.round(deg(Math.max(...hd.map((h) => Math.abs(wrapD(h - hd[0]))))));
    out.endDeg = Math.round(deg(wrapD(hd[n] - hd[0])));
    out.glances = f?.focus?.length ?? 0;
    const board = rowsOf(clip, 'whiteboard');
    if (!board) return out;
    const c = pt(board[0], 0), nn = pt(board[0], 1).sub(c).normalize(), uu = pt(board[0], 2).sub(c).normalize();
    const ink = board.slice(1);
    const segs: number[][][] = [];
    for (const r of ink) { const last = segs[segs.length - 1]; if (last && r[0] - last[last.length - 1][0] < 60) last.push(r); else segs.push([r]); }
    out.strokes = segs.length;
    let L = 0;
    for (const s of segs) for (let q = 1; q < s.length; q++) L += pt(s[q], 0).distanceTo(pt(s[q - 1], 0));
    out.inkCm = r1(L * 100);
    const dist = (t: number) => { const g = at(t); return handPoint(g, 'r', MARKER_TIP).sub(c).dot(nn); };
    out.penOnMm = r1(pct(ink.map((r) => Math.abs(dist(r[0]))), 0.95) * 1000);
    const lifts: number[] = [];
    for (let q = 1; q < segs.length; q++) {
      const a = segs[q - 1][segs[q - 1].length - 1][0], b = segs[q][0][0];
      if (b - a > 1500) continue;
      let m = 0;
      for (let t = a; t <= b; t += DT) m = Math.max(m, Math.abs(dist(t)));
      lifts.push(m);
    }
    out.liftMm = r1(med(lifts) * 1000);
    if (ph.side) out.sideCm = r1(at(ph.side[1] + 300).pos.hips.clone().sub(at(ph.side[0]).pos.hips).dot(uu) * 100);
    const mk = rowsOf(clip, 'marker');
    if (mk && segs.length) {
      const capD = (t: number) => { const r = rowAt(mk, t); return pt(r, 3).distanceTo(pt(r, 1)); };
      out.capOff = capD(segs[0][0][0]) >= 0.03 ? 1 : 0;
      out.capOn = capD(clip.durationMs) <= 0.015 ? 1 : 0;
    }
    return out;
  }

  if (kind === 'conduct') {
    out.ictus = f?.counts?.length ?? 0;
    out.bpm = f?.bpm ?? NaN;
    out.cutoff = ph.cutoff ? 1 : 0;
    const tip = (g: FkResult) => { const F = handFrame(g, 'r'); const ax = V(0, 0, 0).addScaledVector(F.palm, BATON.axis[0]).addScaledVector(F.fingers, BATON.axis[1]).addScaledVector(F.thumb, BATON.axis[2]).normalize(); return handPoint(g, 'r', BATON.butt).addScaledVector(ax, BATON.len); };
    const a0 = ph.mf?.[0] ?? 0, a1 = ph.cresc?.[1] ?? clip.durationMs;
    const ia = Math.ceil(a0 / DT), ib = Math.min(n, Math.floor(a1 / DT));
    const tl: Vector3[] = [];
    for (let i = 0; i <= n; i++) tl.push(loc(i, tip(fr[i])));
    const dips: number[] = [];
    const W = Math.round(120 / DT);
    for (let i = ia + W; i <= ib - W; i++) {
      let lo = true;
      for (let q = i - W; q <= i + W; q++) if (tl[q].y < tl[i].y) { lo = false; break; }
      if (!lo) continue;
      const hiL = Math.max(...tl.slice(Math.max(0, i - 3 * W), i).map((p) => p.y)), hiR = Math.max(...tl.slice(i + 1, i + 3 * W + 1).map((p) => p.y));
      if (hiL - tl[i].y >= 0.02 && hiR - tl[i].y >= 0.02 && (!dips.length || i - dips[dips.length - 1] > W)) dips.push(i);
    }
    out.dips = dips.length;
    out.dipBpm = dips.length >= 2 ? r1(60000 / (med(dips.slice(1).map((x, q) => x - dips[q])) * DT)) : NaN;
    if (ph.mf) { const xs = tl.slice(Math.ceil(ph.mf[0] / DT), Math.floor(ph.mf[1] / DT) + 1).map((p) => p.x); out.patternCm = r1((Math.max(...xs) - Math.min(...xs)) * 100); }
    const cts = f?.counts ?? [];
    let good = 0, bars = 0;
    for (let q = 0; q + 3 < cts.length; q += 4) {
      bars++;
      const p = [0, 1, 2, 3].map((k) => tl[Math.min(n, Math.round(cts[q + k] / DT))]);
      if (p[1].x > p[0].x && p[2].x < p[0].x && p[3].y > p[2].y) good++;
    }
    out.patternPct = bars ? Math.round((100 * good) / bars) : NaN;
    if (ph.hush) {
      let dn = 0, all = 0;
      for (let i = Math.ceil(ph.hush[0] / DT); i <= Math.floor(ph.hush[1] / DT); i++) { all++; if (handFrame(fr[i], 'l').palm.y <= -0.6) dn++; }
      out.hushPct = Math.round((100 * dn) / Math.max(1, all));
    }
    if (ph.cresc) out.crescCm = r1((at(ph.cresc[1]).pos.l_wrist.y - at(ph.cresc[0]).pos.l_wrist.y) * 100);
    return out;
  }

  // magic
  out.trick = f?.trick ?? '';
  const head = (t: number) => at(t).pos.head.y;
  const cards = rowsOf(clip, 'cards');
  if (cards) {
    out.spreadDeg = Math.round(deg(Math.max(...cards.map((r) => decAt(r, 0, 1, 3)))));
    const hi = (state: number) => { let m = -Infinity; for (const r of cards) if (Math.round(decAt(r, 0, 1, 4)) === state) m = Math.max(m, pt(r, 5).y - head(r[0])); return Number.isFinite(m) ? r1(m * 100) : NaN; };
    out.shownCm = hi(1);
    out.revealCm = hi(3);
  }
  const rab = rowsOf(clip, 'rabbit'), tab = rowsOf(clip, 'magictable');
  if (rab && tab) {
    out.taps = f?.pats?.length ?? 0;
    const crown = pt(tab[0], 3).y + 0.17;
    out.rabbitCm = r1(Math.max(...rab.map((r) => pt(r, 0).y)) * 100 - crown * 100);
  }
  const coin = rowsOf(clip, 'coin');
  if (coin) {
    const st = (r: number[]) => Math.round(decAt(r, 0, 1, 3));
    if (ph.open) { const rs = coin.filter((r) => r[0] >= ph.open[0] + 200 && r[0] <= ph.open[1] - 200); out.vanishPct = rs.length ? Math.round((100 * rs.filter((r) => st(r) === 2).length) / rs.length) : NaN; }
    if (ph.ear) { const g = at((ph.ear[0] + ph.ear[1]) / 2); const tipR = handPoint(g, 'r', [0, 0.11, 0.005]); const ear = g.pos.head.clone().add(V(-0.08, 0, 0).applyQuaternion(g.rot.head)); out.earCm = r1(tipR.distanceTo(ear) * 100); }
    if (ph.produce) { let m = -Infinity; for (const r of coin) if (r[0] >= ph.produce[0] && r[0] <= ph.produce[1]) m = Math.max(m, pt(r, 0).y - head(r[0])); out.produceCm = Number.isFinite(m) ? r1(m * 100) : NaN; }
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('perform-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (PerformMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = performMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a whiteboard / conduct / magic prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { failDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), failDetail ? `\n   ${failDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
