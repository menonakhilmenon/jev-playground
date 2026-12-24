// Board-sport metrics (docs/board.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/board-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The sport comes from board.ts boardOf(prompt). Sampled pose, 20 ms. The board is the clip's board seat
// (clip.seats[].board: its paths and props.ts BOARD_PROPS); "riding" is the clip after the rider is on it (a
// skateboard: 600 ms after the last push; skis / a surfboard / a snowboard: from 1 s), outside the ollie's flight; a
// clip without a board (the before runs) is measured over the whole clip:
//   board:   the clip draws a board (yes / no)
//   feet / feetMax: the soles' distance to the deck while riding (cm, median / max over the feet: the gap to the deck's
//            top plus how far the ankle is outside its footprint); '-' with no board
//   travel:  the board's path length (m; no board: the root's)
//   pushes:  ground pushes: a foot planted on the floor (off any deck, still for >= 100 ms) while the root moves >= 0.5 m/s
//   stance:  the hip line's angle to the board's long axis while riding (deg, median: ~0-25 = side-on; ~90 = facing
//            along it, the skier); '-' with no board. front: the front foot's angle to the deck (deg, median; skate /
//            surf / snowboard)
//   knee:    the knees' flexion (deg, median over both legs while riding; 0 = straight)
//   lean:    the body's tilt (the feet's midpoint -> the neck, from vertical) across the board's heading in the turns
//            (deg, max |tilt|; no board: across the root's heading for a ski prompt, along it for the others, the whole
//            clip); sway: its side-to-side swings (sign changes beyond +-4 deg)
//   plants:  ski pole plants: a held pole's tip onto the snow (< 3 cm, from above 6 cm)
//   tier1:   the judge's hard checks (pass, else the failing names); fails: every failing check's name
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { BOARD_PROPS, HANDTOOL_HAND, boardPoseAt, handToolPoint, worldToBoard, type SeatLike } from '../src/humanoid/props.js';
import { boardOf } from '../src/humanoid/board.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface BoardMetrics { sport: string; durS: number; board: string; feet: number; feetMax: number; travel: number; pushes: number; stance: number; front: number; knee: number; lean: number; sway: number; plants: number; tier1: string; fails: string }

const DT = 20;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const DEG = 180 / Math.PI;
/** The angle (deg, 0-90) between two horizontal directions as lines. */
const lineAngle = (ax: number, az: number, bx: number, bz: number) => { const c = Math.abs(ax * bx + az * bz) / (Math.hypot(ax, az) * Math.hypot(bx, bz) || 1); return Math.acos(Math.min(1, c)) * DEG; };

export function boardMetrics(clip: HumanoidClip, decision?: SequenceDecision): BoardMetrics | undefined {
  const prompt = decision?.prompt ?? (clip as { prompt?: string }).prompt ?? '';
  const spec = boardOf(prompt);
  if (!spec) return undefined;
  const seat = ((clip as { seats?: SeatLike[] }).seats ?? []).find((s) => s.board);
  const win = (clip as { board?: { t0: number; air: [number, number][]; pushes?: [number, number][]; turns?: { t0: number; t1: number }[] }[] }).board?.[0];
  const P = seat?.board ? BOARD_PROPS[seat.board.kind] : undefined;
  const paths = seat?.board?.paths ?? [];
  const inW = (ws: readonly (readonly [number, number])[] | undefined, t: number) => !!ws?.some(([a, b]) => t >= a && t <= b);
  const rideFrom = seat ? (spec.sport === 'skate' ? (win?.pushes?.length ? win.pushes[win.pushes.length - 1][1] + 600 : 3000) : 1000) : 0;
  const frames: { t: number; f: FkResult; root: { x: number; y: number; z: number; yaw: number } }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); frames.push({ t, f: fkFull(s.joints, s.root), root: s.root }); }
  const riding = (t: number) => t >= rideFrom && !inW(win?.air, t);
  /** The deck under / nearest a point at t: its pose and the distance outside its footprint. */
  const deck = (t: number, x: number, z: number) => {
    let best: { p: ReturnType<typeof boardPoseAt>; out: number } | undefined;
    for (const path of paths) {
      const p = boardPoseAt(path, t);
      const l = worldToBoard(p, x, z);
      const out = Math.hypot(Math.max(0, Math.abs(l.lx) - P!.w / 2 - 0.02), Math.max(0, Math.abs(l.lz) - P!.len / 2));
      if (!best || out < best.out) best = { p, out };
    }
    return best;
  };
  // feet on the deck
  const gaps: number[] = [];
  if (P) for (const fr of frames) {
    if (!riding(fr.t)) continue;
    for (const s of ['l', 'r'] as const) {
      const a = fr.f.pos[`${s}_ankle`];
      const d = deck(fr.t, a.x, a.z)!;
      gaps.push(Math.hypot(a.y - 0.08 - (P.top + d.p.y), d.out));
    }
  }
  // travel
  let travel = 0;
  if (paths.length) { for (let i = 1; i < paths[0].length; i++) travel += Math.hypot(paths[0][i][1] - paths[0][i - 1][1], paths[0][i][2] - paths[0][i - 1][2]); }
  else for (let i = 1; i < frames.length; i++) travel += Math.hypot(frames[i].root.x - frames[i - 1].root.x, frames[i].root.z - frames[i - 1].root.z);
  // pushes: a foot on the floor (off the deck), still, while the root moves on
  let pushes = 0;
  for (const s of ['l', 'r'] as const) {
    let run = 0;
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i].f.pos[`${s}_ankle`], b = frames[i - 1].f.pos[`${s}_ankle`];
      const onFloor = a.y < 0.11 && (!P || deck(frames[i].t, a.x, a.z)!.out > 0.03 || a.y - 0.08 < P.top - 0.03);
      const still = Math.hypot(a.x - b.x, a.z - b.z) / (DT / 1000) < 0.3;
      const moving = Math.hypot(frames[i].root.x - frames[i - 1].root.x, frames[i].root.z - frames[i - 1].root.z) / (DT / 1000) >= 0.5;
      if (onFloor && still && moving) run += DT; else { if (run >= 100) pushes++; run = 0; }
    }
    if (run >= 100) pushes++;
  }
  // stance, front foot, knees
  const stance: number[] = [], front: number[] = [], knees: number[] = [];
  const frontSide: 'l' | 'r' = spec.goofy ? 'r' : 'l';
  for (const fr of frames) {
    if (!riding(fr.t)) continue;
    const kneeOf = (s: 'l' | 'r') => { const h = fr.f.pos[`${s}_hip`], k = fr.f.pos[`${s}_knee`], a = fr.f.pos[`${s}_ankle`]; return 180 - h.clone().sub(k).angleTo(a.clone().sub(k)) * DEG; };
    knees.push(kneeOf('l'), kneeOf('r'));
    if (!paths.length) continue;
    const mid = fr.f.pos.hips;
    const p = deck(fr.t, mid.x, mid.z)!.p;
    const ax = Math.sin(p.yaw / DEG), az = Math.cos(p.yaw / DEG);
    const hl = fr.f.pos.l_hip.clone().sub(fr.f.pos.r_hip);
    stance.push(lineAngle(hl.x, hl.z, ax, az));
    if (spec.sport !== 'ski') { const fd = new Vector3(0, 0, 1).applyQuaternion(fr.f.rot[`${frontSide}_ankle`]); front.push(lineAngle(fd.x, fd.z, ax, az)); }
  }
  // lean in the turns, sway
  const tilts: number[] = [];
  let lean = 0;
  for (const fr of frames) {
    const fm = fr.f.pos.l_ankle.clone().add(fr.f.pos.r_ankle).multiplyScalar(0.5);
    const up = fr.f.pos.neck.clone().sub(fm);
    let hx: number, hz: number;
    if (paths.length) { const p = deck(fr.t, fr.f.pos.hips.x, fr.f.pos.hips.z)!.p; hx = Math.sin(p.yaw / DEG); hz = Math.cos(p.yaw / DEG); }
    else { const y = fr.root.yaw / DEG; hx = Math.sin(y); hz = Math.cos(y); if (spec.sport !== 'ski') [hx, hz] = [hz, -hx]; }
    // across the heading: (hz, -hx)
    const across = up.x * hz - up.z * hx;
    const tilt = Math.atan2(across, up.y) * DEG;
    tilts.push(tilt);
    const inTurn = win?.turns?.length ? win.turns.some((w) => fr.t >= w.t0 && fr.t <= w.t1) : !seat;
    if (inTurn) lean = Math.max(lean, Math.abs(tilt));
  }
  const base = med(tilts);
  let sway = 0, sgn = 0;
  for (const x of tilts) { const d = x - base; const s = d > 4 ? 1 : d < -4 ? -1 : 0; if (s && s !== sgn) { if (sgn) sway++; sgn = s; } }
  // pole plants
  let plants = 0;
  const poles = ((clip as { held?: { object: string; side: 'l' | 'r' }[] }).held ?? []).filter((h) => h.object === 'pole');
  for (const h of poles) {
    // (a tip resting on the snow at the start is not a plant)
    let up = handToolPoint(frames[0].f, h.side, HANDTOOL_HAND.pole.tip).y > 0.06;
    for (const fr of frames) {
      const tip = handToolPoint(fr.f, h.side, HANDTOOL_HAND.pole.tip);
      if (up && tip.y < 0.03) { plants++; up = false; } else if (!up && tip.y > 0.06) up = true;
    }
  }
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = res.filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => r.name);
  const fails = res.filter((r) => !r.pass).map((r) => r.name);
  return { sport: spec.sport, durS: r1(clip.durationMs / 1000), board: seat ? 'yes' : 'no', feet: r1(med(gaps) * 100), feetMax: r1(gaps.length ? Math.max(...gaps) * 100 : NaN), travel: r1(travel), pushes, stance: r1(med(stance)), front: r1(med(front)), knee: r1(med(knees)), lean: r1(lean), sway, plants, tier1: hard.length ? hard.join(',') : 'pass', fails: fails.length ? fails.join(',') : '-' };
}

const isMain = process.argv[1]?.endsWith('board-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, BoardMetrics | undefined> = {};
  const cols: (keyof BoardMetrics)[] = ['sport', 'durS', 'board', 'feet', 'feetMax', 'travel', 'pushes', 'stance', 'front', 'knee', 'lean', 'sway', 'plants', 'tier1', 'fails'];
  console.log(['run'.padEnd(28), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = boardMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.slice(0, 28).padEnd(28), ...(m ? cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(7); }) : ['(not a board prompt)'])].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
