// Phone call / selfie metrics (docs/phone.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/phone-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind (call / selfie) and the phone hand come from phone.ts phoneOf(prompt). Sampled pose, 10 ms.
// The "phone point" is the phone's speaker (call) / screen centre (selfie) when the clip holds a phone (clip.held
// object 'phone', kind 'call' / 'selfie'), else the phone hand's palm centre (the before runs have no phone):
//   ear:    call: the phone point to the ear point on the head ellipsoid's surface (cm, median while within 6 cm)
//   atEar:  call: share of the clip the phone point is within 3 cm of the ear (and the hand is not inside the head)
//   pen:    the deepest point of the phone hand's box + forearm, and of the phone's corners, inside the head (cm; <= 0 = clear)
//   elev:   selfie: the phone arm's elevation (shoulder to wrist above the horizontal, deg), median of the held top
//           (the frames within 10 deg of its maximum); hi = seconds with it above 30 deg
//   gaze:   the gaze (head + eyes) to the phone (screen / palm) angle (deg): median over the frames the phone is up in
//           front (selfie: the arm above 30 deg; call: the screen glances), and the clip's smallest
//   gest:   call: free-hand gesture beats (reversals of the free wrist's height in the chest frame >= 3 cm, while the
//           phone is at the ear, or over the whole clip without a phone)
//   tier1:  the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Euler as TEuler, Quaternion, Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { DEG, fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, handInHead, PALM_PT } from '../src/humanoid/groom.js';
import { eyeOf } from '../src/humanoid/handlook.js';
import { headDepth } from '../src/humanoid/face.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { PHONE_HAND, phoneScreenOf } from '../src/humanoid/props.js';
import { earOf, phoneOf } from '../src/humanoid/phone.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface PhoneMetrics { kind: string; durS: number; phone: string; ear: number; atEar: number; pen: number; elev: number; hi: number; gaze: number; gazeMin: number; gest: number; tier1: string }

const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const ang = (a: Vector3, b: Vector3) => Math.acos(Math.max(-1, Math.min(1, a.clone().normalize().dot(b.clone().normalize())))) / DEG;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);

/** Reversals of a signal with hysteresis h (the count of swings). */
function reversals(xs: number[], h: number): number {
  let n = 0, dir = 0, hi = xs[0] ?? 0, lo = xs[0] ?? 0;
  for (const x of xs) {
    if (dir >= 0) { if (x > hi) hi = x; if (hi - x >= h) { if (dir > 0) n++; dir = -1; lo = x; } }
    if (dir <= 0) { if (x < lo) lo = x; if (x - lo >= h) { if (dir < 0) n++; dir = 1; hi = x; } }
  }
  return n;
}

export function phoneMetrics(clip: HumanoidClip, decision: SequenceDecision): PhoneMetrics | undefined {
  const spec = phoneOf(decision.prompt, decision.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right'));
  if (!spec) return undefined;
  const held = ((clip as { held?: { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number }[] }).held ?? []).find((h) => h.object === 'phone' && (h.kind === 'call' || h.kind === 'selfie'));
  const s = held?.side ?? spec.side, fs = s === 'l' ? 'r' : 'l';
  const kind = spec.kind;
  const n = Math.floor(clip.durationMs / DT);
  const shown = (t: number) => !!held && t >= held.t0 && (held.t1 < 0 || t <= held.t1);
  const rows: { ear: number; pen: number; elev: number; gaze: number; up: boolean; fy: number; t: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i * DT;
    const sm = sampleClip(clip, t);
    const f: FkResult = fkFull(sm.joints, sm.root);
    const ph = shown(t);
    // the phone point: the speaker / the screen, else the palm
    let pt: Vector3, corners: Vector3[] = [];
    if (ph) {
      const sc = phoneScreenOf(f, s, held!.kind as 'call' | 'selfie');
      const across = new Vector3().crossVectors(sc.up, sc.n);
      pt = kind === 'call' ? sc.p.clone().addScaledVector(sc.up, PHONE_HAND.spk) : sc.p.clone();
      for (const a of [-1, 1]) for (const b of [-1, 1]) corners.push(sc.p.clone().addScaledVector(across, a * PHONE_HAND.half[0]).addScaledVector(sc.up, b * PHONE_HAND.half[1]));
    } else pt = handPoint(f, s, PALM_PT);
    const E = earOf(s);
    const earW = E.p.clone().applyQuaternion(f.rot.head).add(f.pos.head);
    let pen = handInHead(f, s);
    for (const c of corners) pen = Math.max(pen, headDepth(f, c));
    const sh = f.pos[`${s}_shoulder`], wr = f.pos[`${s}_wrist`];
    const a = wr.clone().sub(sh);
    const elev = Math.atan2(a.y, Math.hypot(a.x, a.z)) / DEG;
    const e = sm.eyes ?? [0, 0];
    const gq = new Quaternion().setFromEuler(new TEuler(e[1] * DEG, e[0] * DEG, 0, 'XYZ'));
    const gaze = new Vector3(0, 0, 1).applyQuaternion(gq).applyQuaternion(f.rot.head);
    const target = ph ? phoneScreenOf(f, s, held!.kind as 'call' | 'selfie').p : handPoint(f, s, PALM_PT);
    const g = ang(gaze, target.clone().sub(eyeOf(f)));
    const chF = new Vector3(0, 0, 1).applyQuaternion(f.rot.chest).setY(0).normalize();
    const up = target.clone().sub(f.pos.chest).dot(chF) > 0.15 && target.y > f.pos.hips.y + 0.25;
    const fy = f.pos[`${fs}_wrist`].clone().sub(f.pos.chest).applyQuaternion(f.rot.chest.clone().invert()).y;
    rows.push({ ear: pt.distanceTo(earW), pen, elev, gaze: g, up, fy, t });
  }
  const near = rows.filter((r) => r.ear < 0.06);
  const atEar = rows.filter((r) => r.ear < 0.03 && r.pen <= 0.002).length / rows.length;
  const pen = Math.max(...rows.map((r) => r.pen));
  const maxEl = Math.max(...rows.map((r) => r.elev));
  const top = rows.filter((r) => r.elev >= maxEl - 10);
  const hi = (rows.filter((r) => r.elev > 30).length * DT) / 1000;
  const lookRows = kind === 'selfie' ? rows.filter((r) => r.elev > 30 && r.up) : rows.filter((r) => r.up && r.ear > 0.1);
  const gw = (clip as { phone?: { ear?: [number, number] }[] }).phone?.[0]?.ear;
  const gestRows = kind === 'call' ? (gw ? rows.filter((r) => r.t >= gw[0] && r.t <= gw[1]) : rows) : [];
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  return {
    kind, durS: Math.round(clip.durationMs / 100) / 10, phone: held ? 'yes' : 'no',
    ear: kind === 'call' ? r1(med(near.map((r) => r.ear)) * 100) : NaN, atEar: kind === 'call' ? Math.round(atEar * 100) / 100 : NaN,
    pen: r1(pen * 100), elev: kind === 'selfie' ? r1(med(top.map((r) => r.elev))) : NaN, hi: kind === 'selfie' ? r1(hi) : NaN,
    gaze: r1(med(lookRows.map((r) => r.gaze))), gazeMin: r1(Math.min(...rows.map((r) => r.gaze))),
    gest: kind === 'call' ? reversals(gestRows.map((r) => r.fy), 0.03) : NaN,
    tier1: fails.length ? fails.join('+') : 'pass',
  };
}

const isMain = process.argv[1]?.endsWith('phone-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, PhoneMetrics | undefined> = {};
  const cols: (keyof PhoneMetrics)[] = ['kind', 'durS', 'phone', 'ear', 'atEar', 'pen', 'elev', 'hi', 'gaze', 'gazeMin', 'gest', 'tier1'];
  console.log(['run'.padEnd(30), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = phoneMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.slice(0, 30).padEnd(30), ...(m ? cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(7); }) : ['(not a phone prompt)'])].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
