// Outdoor metrics (docs/outdoor.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts): opening an
// umbrella in the rain, flying a kite, building a snowman, texting while walking.
//   npx tsx scripts/outdoor-metrics.ts <run.json>... [--recompile <outDir>] [--prompt "walk with an umbrella"] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>; --prompt: with --recompile, the decision's prompt swapped first (the variants on the same decisions).
// The kind comes from outdoor.ts outdoorOf(prompt). Sampled pose, 20 ms; the props are the clip's held 'stroll' record
// (outdoorprops.ts OutdoorRec). A clip without one (the before runs) is measured on the body alone ('-' where a number
// needs the prop).
//   prop:    the clip draws the prop (yes / no); travel: the hips' path length (m); wristY: the higher wrist's height
//            (m, median over the clip; p90 for the kite); fails: every failing judge check (tier1: the hard ones)
//   umbrella: open: the canopy's largest opening (0..1); tilt: the shaft from vertical while open (deg, median);
//            fistY: the fist's height while open (m, median); clear: the canopy's underside above the head top (cm, min
//            while open); up: the head's largest pitch up (deg); rain: streaks drawn
//   kite:    kiteY: the kite's height (m, median); line: the hand-to-kite span over the line's planned length
//            (median); look: the head's forward axis off the line to the kite (deg, median); back: the steps back (m);
//            tugs: the tugs
//   snowman: rolled: the distance the ball rolled (m) and r: its final radius (cm); palm: the palms' distance to the
//            ball's surface while rolling (cm, median); hipsMin: the lowest hips height (m: the squat); stack: the
//            middle and the head end on the base (yes / no); sticks / carrot: their inner ends inside the balls (yes / no)
//   textwalk: speed: the hips' median while walking (m/s); phoneY: the phone's height (m, median); palm: (one-handed: the nearer) palms'
//            distance to the phone's sides (cm, median); bow: the head's pitch down (deg, median); taps: the thumbs' taps
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { OUTDOOR_PROPS, type OutdoorRec } from '../src/humanoid/outdoorprops.js';
import { strollRowAt } from '../src/humanoid/props.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { OUTDOOR, outdoorOf, type OutdoorEvents } from '../src/humanoid/outdoor.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface OutdoorMetrics { kind: string; durS: number; prop: string; travel: number; wristY: number; open: number; tilt: number; fistY: number; clear: number; up: number; rain: string; kiteY: number; line: number; look: number; back: number; tugs: number; rolled: number; r: number; palm: number; hipsMin: number; stack: string; sticks: string; carrot: string; speed: number; phoneY: number; bow: number; taps: number; tier1: string; fails: string }

const DT = 20;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const DEG = 180 / Math.PI;
const P3 = (r: readonly number[], i: number) => new Vector3(r[1 + 3 * i], r[2 + 3 * i], r[3 + 3 * i]);
/** The head's pitch (deg, + up) from its forward axis. */
const headPitch = (f: FkResult) => { const d = new Vector3(0, 0, 1).applyQuaternion(f.rot.head); return Math.asin(Math.max(-1, Math.min(1, d.y))) * DEG; };

export function outdoorMetrics(clip: HumanoidClip, decision: SequenceDecision): OutdoorMetrics | undefined {
  const sp = outdoorOf(decision.prompt);
  if (!sp) return undefined;
  const held = ((clip as { held?: { kind: string; stroll?: OutdoorRec }[] }).held ?? []).find((h) => h.kind === 'stroll' && h.stroll && h.stroll.kind === sp.kind);
  const S = held?.stroll;
  const ev = ((clip as { handtool?: { outdoor?: OutdoorEvents }[] }).handtool ?? []).find((h) => h.outdoor)?.outdoor;
  const out: OutdoorMetrics = { kind: sp.kind, durS: r1(clip.durationMs / 1000), prop: S ? 'yes' : 'no', travel: NaN, wristY: NaN, open: NaN, tilt: NaN, fistY: NaN, clear: NaN, up: NaN, rain: '-', kiteY: NaN, line: NaN, look: NaN, back: NaN, tugs: NaN, rolled: NaN, r: NaN, palm: NaN, hipsMin: NaN, stack: '-', sticks: '-', carrot: '-', speed: NaN, phoneY: NaN, bow: NaN, taps: NaN, tier1: '', fails: '' };
  const fr: { t: number; f: FkResult }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); fr.push({ t, f: fkFull(s.joints, s.root) }); }
  let travel = 0;
  const speeds: number[] = [], wy: number[] = [];
  let hipsMin = Infinity, up = -Infinity;
  for (let i = 0; i < fr.length; i++) {
    const f = fr[i].f;
    wy.push(Math.max(f.pos.l_wrist.y, f.pos.r_wrist.y));
    hipsMin = Math.min(hipsMin, f.pos.hips.y);
    up = Math.max(up, headPitch(f));
    if (i) { const a = fr[i - 1].f.pos.hips, b = f.pos.hips; const d = Math.hypot(b.x - a.x, b.z - a.z); travel += d; if (d / (DT / 1000) >= 0.3) speeds.push(d / (DT / 1000)); }
  }
  out.travel = r1(travel); out.wristY = r2(sp.kind === 'kite' ? pct(wy, 0.9) : med(wy)); out.hipsMin = r2(hipsMin);
  if (S) {
    const row = (t: number) => strollRowAt(S.path, t);
    const nS = 1 + 3 * S.np;
    if (sp.kind === 'umbrella') {
      let open = 0; const tilts: number[] = [], fy: number[] = []; let clear = Infinity;
      const U = OUTDOOR_PROPS.umbrella;
      for (const { t, f } of fr) {
        const r = row(t); const o = r[nS];
        open = Math.max(open, o);
        if (o < 0.95) continue;
        const g = P3(r, 0), top = P3(r, 1), ax = top.clone().sub(g).normalize();
        tilts.push(Math.acos(ax.y) * DEG); fy.push(g.y);
        // (the canopy's underside over the head: the dome's height at the head's distance from the axis)
        const headTop = f.pos.head.clone().add(new Vector3(0, 0.215, 0));
        const v = headTop.clone().sub(top), along = v.dot(ax), rho = v.clone().addScaledVector(ax, -along).length();
        const phi = (U.open * Math.PI) / 180, R = U.rib * Math.sin(phi);
        if (rho < R) clear = Math.min(clear, (-along - rho / Math.tan(phi)) * 100);
      }
      out.open = r2(open); out.tilt = r1(med(tilts)); out.fistY = r2(med(fy)); out.clear = r1(clear); out.up = r1(up); out.rain = (row(0)[nS + 2] ?? 0) > 0.5 ? 'yes' : 'no';
    } else if (sp.kind === 'kite') {
      const ky: number[] = [], spans: number[] = [], looks: number[] = [];
      for (const { t, f } of fr) {
        const r = row(t), kt = P3(r, 3), pin = P3(r, 2);
        ky.push(kt.y); spans.push(pin.distanceTo(kt) / OUTDOOR.kite.L);
        const d = new Vector3(0, 0, 1).applyQuaternion(f.rot.head), to = kt.clone().sub(f.pos.head).normalize();
        looks.push(Math.acos(Math.max(-1, Math.min(1, d.dot(to)))) * DEG);
      }
      out.kiteY = r2(med(ky)); out.line = r2(med(spans)); out.look = r1(med(looks));
      out.back = r2(-(ev?.walks ?? []).reduce((a, w) => a + Math.min(0, w[2]), 0)); out.tugs = ev?.tugs?.length ?? NaN;
    } else if (sp.kind === 'snowman') {
      const palms: number[] = [];
      const [a0, a1] = ev?.roll ?? [0, 0];
      for (const { t, f } of fr) {
        if (t < a0 + 300 || t > a1 - 200) continue;
        const r = row(t), c = P3(r, 0), rb = r[nS];
        for (const s of ['l', 'r'] as const) palms.push((handPoint(f, s, PALM_PT).distanceTo(c) - rb) * 100);
      }
      const last = row(clip.durationMs);
      const bc = P3(last, 0), mc = P3(last, 2), hc = P3(last, 3), rb = last[nS], rm = last[nS + 1], rh = last[nS + 2];
      out.rolled = r2(ev?.roll?.[2] ?? NaN); out.r = r1(rb * 100); out.palm = r1(med(palms));
      out.stack = Math.hypot(mc.x - bc.x, mc.z - bc.z) < 0.01 && Math.abs(mc.y - (bc.y + rb + rm - 0.03)) < 0.015 && Math.hypot(hc.x - mc.x, hc.z - mc.z) < 0.01 && Math.abs(hc.y - (mc.y + rm + rh - 0.02)) < 0.015 ? 'yes' : 'no';
      const inM = [P3(last, 4), P3(last, 6)].every((p) => p.distanceTo(mc) < rm - 0.01);
      out.sticks = inM ? 'yes' : 'no';
      out.carrot = P3(last, 8).distanceTo(hc) < rh ? 'yes' : 'no';
    } else {
      const py: number[] = [], palms: number[] = [], bows: number[] = [];
      const one = /\b(?:one|single)[- ]hand(?:ed)?\b|\b(?:with|in) one hand\b/.test(String(decision.prompt).toLowerCase());
      for (const { t, f } of fr) {
        const r = row(t), o = P3(r, 0);
        py.push(o.y);
        if (t > 900) { const d = (['l', 'r'] as const).map((s) => handPoint(f, s, PALM_PT).distanceTo(o) * 100); if (one) palms.push(Math.min(...d)); else palms.push(...d); bows.push(-headPitch(f)); }
      }
      out.phoneY = r2(med(py)); out.palm = r1(med(palms)); out.bow = r1(med(bows)); out.taps = ev?.taps?.length ?? NaN;
    }
  }
  out.speed = r2(med(speeds));
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = res.filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => r.name);
  const fails = res.filter((r) => !r.pass).map((r) => r.name);
  out.tier1 = hard.length ? hard.join(',') : 'pass';
  out.fails = fails.length ? fails.join(',') : '-';
  return out;
}

const isMain = process.argv[1]?.endsWith('outdoor-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const jsonOut = opt('--json'), re = opt('--recompile'), prompt = opt('--prompt');
  const files = args.filter((a, i) => a.endsWith('.json') && !['--json', '--recompile', '--prompt'].includes(args[i - 1]));
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, OutdoorMetrics | undefined> = {};
  const per: Record<string, (keyof OutdoorMetrics)[]> = {
    umbrella: ['open', 'tilt', 'fistY', 'clear', 'up', 'rain'], kite: ['kiteY', 'line', 'look', 'back', 'tugs'],
    snowman: ['rolled', 'r', 'palm', 'hipsMin', 'stack', 'sticks', 'carrot'], textwalk: ['speed', 'phoneY', 'palm', 'bow', 'taps'],
  };
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    const decision = prompt ? { ...run.decision, prompt } : run.decision;
    if (compile) { clip = compile(decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, decision, clip })); }
    const m = outdoorMetrics(clip, decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    if (!m) { console.log(`${name}: (not an outdoor prompt)`); continue; }
    const cols: (keyof OutdoorMetrics)[] = ['durS', 'prop', 'travel', 'wristY', ...per[m.kind], 'tier1', 'fails'];
    console.log(`${name.slice(0, 34).padEnd(34)} ${cols.map((c) => { const v = m[c]; return `${c}=${typeof v === 'number' && Number.isNaN(v) ? '-' : v}`; }).join(' ')}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
