// Hand-look metrics (docs/handlook.md): watch checks, phones, books, looking at the hands.
//   npx tsx scripts/handlook-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// The kind (watch / phone / book / hands) and hand come from handlook.ts handLookOf(prompt). 10 ms samples.
// The look point: the watch face (the back of the watch wrist), the phone hand's palm, the midpoint of the palms.
// A frame "looks" when the gaze (head forward turned by the eyes) is within 12 deg of the look point and the hand is
// up in front (>= 12 cm in front of the chest, above the hips by 20 cm). Over the looking frames (medians):
//   hand    look point height (cm)       dist   eyes to the look point (cm)
//   fore    watch forearm elevation from horizontal (deg, + = wrist higher)   elb  elbow flexion (deg)
//   face    watch face (back of the wrist) to the eyes (deg; 0 = facing them)
//   pitch   head forward below the horizontal (deg)    gerr  gaze error to the look point (deg; all looking frames)
//   bestErr the smallest gaze error in the clip (deg)
//   looks   looking intervals >= 200 ms (gaps < 150 ms merged)    hold  median look duration (ms)
//   offs    looks off: head yaw >= 20 deg from the chest's forward for >= 250 ms
//   taps    forefoot taps (toe up >= 1.2 cm with the heel down)   sigh  max shoulder lift (cm)
//   frac    fraction of the clip looking
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { Vector3, Euler as TEuler, Quaternion } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull, FOOT_HEEL, FOOT_TOE, DEG } from '../src/humanoid/skeleton.js';
import { handLookOf, handLookRunOf, lookPointOf, eyeOf, dorsumOf, type HandLookSpec } from '../src/humanoid/handlook.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface HandLookMetrics { kind: string; hand: number; dist: number; fore: number; elb: number; face: number; pitch: number; gerr: number; bestErr: number; looks: number; hold: number; offs: number; taps: number; sigh: number; frac: number }

const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const ang = (a: Vector3, b: Vector3) => Math.acos(Math.max(-1, Math.min(1, a.clone().normalize().dot(b.clone().normalize())))) / DEG;

function intervals(flags: boolean[], dt: number, minMs: number, gapMs: number): [number, number][] {
  const out: [number, number][] = [];
  let s = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (i < flags.length && flags[i]) { if (s < 0) s = i; continue; }
    if (s >= 0) { out.push([s, i]); s = -1; }
  }
  const merged: [number, number][] = [];
  for (const iv of out) {
    const l = merged[merged.length - 1];
    if (l && (iv[0] - l[1]) * dt < gapMs) l[1] = iv[1];
    else merged.push([...iv] as [number, number]);
  }
  return merged.filter(([a, b]) => (b - a) * dt >= minMs);
}

export function handLookMetrics(decision: SequenceDecision, clip: HumanoidClip, spec0?: HandLookSpec): HandLookMetrics | undefined {
  const spec = spec0 ?? handLookRunOf(decision)?.spec ?? handLookOf(decision.prompt, decision.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right'));
  if (!spec) return undefined;
  const dt = 10;
  const n = Math.floor(clip.durationMs / dt);
  const rows: { look: boolean; err: number; hand: number; dist: number; fore: number; elb: number; face: number; pitch: number; yawOff: number; toe: [number, number]; heel: [number, number]; sh: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const s = sampleClip(clip, i * dt);
    const f = fkFull(s.joints, s.root);
    const eye = eyeOf(f);
    const p = lookPointOf(spec, f);
    const e = s.eyes ?? [0, 0];
    const gq = new Quaternion().setFromEuler(new TEuler(e[1] * DEG, e[0] * DEG, 0, 'XYZ'));
    const gaze = new Vector3(0, 0, 1).applyQuaternion(gq).applyQuaternion(f.rot.head);
    const want = p.clone().sub(eye);
    const err = ang(gaze, want);
    const chestF = new Vector3(0, 0, 1).applyQuaternion(f.rot.chest);
    const front = p.clone().sub(f.pos.chest).dot(chestF.clone().setY(0).normalize());
    const look = err < 12 && front > 0.12 && p.y > f.pos.hips.y + 0.2;
    const sd = spec.side;
    const el = f.pos[`${sd}_elbow`], wr = f.pos[`${sd}_wrist`], sh = f.pos[`${sd}_shoulder`];
    const fa = wr.clone().sub(el);
    const fore = Math.atan2(fa.y, Math.hypot(fa.x, fa.z)) / DEG;
    const elb = 180 - ang(sh.clone().sub(el), wr.clone().sub(el));
    const face = ang(dorsumOf(f, sd), eye.clone().sub(wr));
    const hf = new Vector3(0, 0, 1).applyQuaternion(f.rot.head);
    const pitch = Math.atan2(-hf.y, Math.hypot(hf.x, hf.z)) / DEG;
    const hy = Math.atan2(hf.x, hf.z), cy = Math.atan2(chestF.x, chestF.z);
    let yawOff = (hy - cy) / DEG; if (yawOff > 180) yawOff -= 360; if (yawOff < -180) yawOff += 360;
    const pt = (j: 'l_ankle' | 'r_ankle', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[j]).add(f.pos[j]).y;
    rows.push({ look, err, hand: p.y * 100, dist: want.length() * 100, fore, elb, face, pitch, yawOff, toe: [pt('l_ankle', FOOT_TOE), pt('r_ankle', FOOT_TOE)], heel: [pt('l_ankle', FOOT_HEEL), pt('r_ankle', FOOT_HEEL)], sh: Math.max(...(s.shoulders ?? [0, 0])) * 100 });
  }
  const looks = intervals(rows.map((r) => r.look), dt, 200, 150);
  const lk = rows.filter((r) => r.look);
  // the before runs never look: report the pose at the best frame (smallest gaze error)
  const best = rows.reduce((a, r) => (r.err < a.err ? r : a), rows[0]);
  const src = lk.length ? lk : [best];
  const offs = intervals(rows.map((r) => Math.abs(r.yawOff) >= 20), dt, 250, 100).length;
  let taps = 0;
  for (const s of [0, 1] as const) {
    const floorT = Math.min(...rows.map((r) => r.toe[s])), floorH = Math.min(...rows.map((r) => r.heel[s]));
    let up = false;
    for (const r of rows) {
      const tu = r.toe[s] - floorT, hd = r.heel[s] - floorH < 0.012;
      if (!up && tu >= 0.012 && hd) { up = true; taps++; } else if (up && tu < 0.005) up = false;
    }
  }
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return {
    kind: spec.kind, hand: r1(med(src.map((r) => r.hand))), dist: r1(med(src.map((r) => r.dist))),
    fore: spec.kind === 'watch' ? r1(med(src.map((r) => r.fore))) : NaN, elb: r1(med(src.map((r) => r.elb))),
    face: spec.kind === 'watch' ? r1(med(src.map((r) => r.face))) : NaN, pitch: r1(med(src.map((r) => r.pitch))),
    gerr: r1(med(src.map((r) => r.err))), bestErr: r1(best.err), looks: looks.length,
    hold: Math.round(med(looks.map(([a, b]) => (b - a) * dt)) || 0), offs, taps, sigh: r1(Math.max(...rows.map((r) => r.sh))), frac: Math.round((lk.length / rows.length) * 100) / 100,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const cols = ['kind', 'hand', 'dist', 'fore', 'elb', 'face', 'pitch', 'gerr', 'bestErr', 'looks', 'hold', 'offs', 'taps', 'sigh', 'frac'] as const;
  const rows: Record<string, HandLookMetrics | undefined> = {};
  console.log('file'.padEnd(44) + cols.map((c) => c.padStart(8)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = handLookMetrics(run.decision, clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    console.log(name.slice(0, 43).padEnd(44) + (m ? cols.map((c) => String(typeof m[c] === 'number' && Number.isNaN(m[c]) ? '-' : m[c]).padStart(8)).join('') : '  (not a hand-look prompt)'));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
