// March / prayer metrics (docs/marchpray.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/marchpray-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>.
// Per clip (10 ms samples of the played clip, sampleClip), by the prompt's kind:
//   march (march.ts):
//     staged   the clip's march window (clip.march: kind, paces) or '-'
//     armAmp   the arms' swing: the upper arm's sagittal angle in the chest frame (deg, + forward), p95 - p5, the worse arm
//     armFwd   the front arm's reach: the p95 angle (deg; 90 = the hand at shoulder height), the worse arm
//     phase    the arms against the legs: Pearson r of (right arm - left arm) and (left thigh - right thigh); +1 =
//              each arm swings forward with the opposite leg ('-' when the arms do not swing: amplitude < 10 deg)
//     travel   the pelvis's travel along the start heading (m)
//     pitchSd  the trunk's pitch (hips -> neck from vertical, deg): its standard deviation over the clip
//     knee     the knee lift: the thigh's flexion from vertical (deg) at each foot's swing peaks, median of the peaks
//     paces    foot lifts of the ankle > 10 cm (a pace each; a heel coming up off the toe is less)
//     feet     the feet at the end: the ankles' distance (cm; together at attention ~14)
//   pray (pray.ts):
//     staged   the clip's prayer window (clip.pray: stand / kneel) or '-'
//     palms    the palm centres' distance (cm), median over the hold (the clip's last 45%)
//     sternum  the palms' midpoint to the sternum (cm; chest frame (0, 0.1, 0.105): mid-sternum), median over the hold
//     fingers  the fingers' angle from vertical (deg), median over the hold, the worse hand
//     head     the head's pitch down from level (deg), median over the hold
//     kneel    both knees on the floor (the knee joint within 3 cm of its 5.5 cm surface) over the hold (%), and the
//              shins down (both ankles under 12 cm) (%)
//   tier1    the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface MarchMetrics { kind: 'march'; durS: number; staged: string; armAmp: number; armFwd: number; phase: number | string; travel: number; pitchSd: number; knee: number; paces: number; feet: number; tier1: string }
export interface PrayMetrics { kind: 'pray'; durS: number; staged: string; palms: number; sternum: number; fingers: number; head: number; kneel: string; tier1: string }

const DT = 10;
const DEG = Math.PI / 180;
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const sd = (a: number[]) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };
const pearson = (a: number[], b: number[]) => {
  const n = a.length, ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return sab / Math.sqrt(saa * sbb || 1);
};

export const isPrayPrompt = (p: string) => /\bpray\w*|\bprayer/i.test(p);

function frames(clip: HumanoidClip): { t: number; f: FkResult }[] {
  const out: { t: number; f: FkResult }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const x = sampleClip(clip, t); out.push({ t, f: fkFull(x.joints, x.root) }); }
  return out;
}
function tier1(clip: HumanoidClip, decision: SequenceDecision): string {
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((x) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name) && !x.pass).map((x) => x.name);
  return fails.length ? fails.join('+') : 'pass';
}
/** A world vector in a joint's frame. */
const inFrame = (f: FkResult, j: 'chest' | 'hips', v: Vector3) => v.clone().applyQuaternion(f.rot[j].clone().invert());

export function marchMetrics(clip: HumanoidClip, decision: SequenceDecision): MarchMetrics {
  const fr = frames(clip);
  const cm = ((clip as { march?: { kind: string; paces: number; inPlace?: boolean }[] }).march ?? [])[0];
  const arm = (f: FkResult, s: 'l' | 'r') => { const u = inFrame(f, 'chest', f.pos[`${s}_elbow`].clone().sub(f.pos[`${s}_shoulder`])); return Math.atan2(u.z, -u.y) / DEG; };
  const thigh = (f: FkResult, s: 'l' | 'r') => { const u = inFrame(f, 'hips', f.pos[`${s}_knee`].clone().sub(f.pos[`${s}_hip`])); return Math.atan2(u.z, -u.y) / DEG; };
  const aL = fr.map((x) => arm(x.f, 'l')), aR = fr.map((x) => arm(x.f, 'r'));
  const tL = fr.map((x) => thigh(x.f, 'l')), tR = fr.map((x) => thigh(x.f, 'r'));
  const amp = Math.min(pct(aL, 0.95) - pct(aL, 0.05), pct(aR, 0.95) - pct(aR, 0.05));
  const fwd = Math.min(pct(aL, 0.95), pct(aR, 0.95));
  const phase = amp < 10 ? '-' : r2(pearson(aR.map((x, i) => x - aL[i]), tL.map((x, i) => x - tR[i])));
  // travel along the start heading
  const y0 = (sampleClip(clip, 0).root.yaw * Math.PI) / 180;
  const h0 = fr[0].f.pos.hips, h1 = fr[fr.length - 1].f.pos.hips;
  const travel = (h1.x - h0.x) * Math.sin(y0) + (h1.z - h0.z) * Math.cos(y0);
  const pitch = fr.map((x) => { const d = x.f.pos.neck.clone().sub(x.f.pos.hips); return Math.atan2(Math.hypot(d.x, d.z) * Math.sign(d.x * Math.sin(y0) + d.z * Math.cos(y0) || 1), d.y) / DEG; });
  // knee lift at the swing peaks, the paces
  const peaks: number[] = [];
  let paces = 0;
  for (const s of ['l', 'r'] as const) {
    const ay = fr.map((x) => x.f.pos[`${s}_ankle`].y);
    const base = Math.min(...ay);
    let up = false, best = -Infinity;
    for (let i = 0; i < fr.length; i++) {
      const lifted = ay[i] - base > 0.1;
      const th = s === 'l' ? tL[i] : tR[i];
      if (lifted) { up = true; best = Math.max(best, th); } else if (up) { peaks.push(best); paces++; up = false; best = -Infinity; }
    }
    if (up) { peaks.push(best); paces++; }
  }
  const fe = fr[fr.length - 1].f;
  const feet = fe.pos.l_ankle.distanceTo(fe.pos.r_ankle) * 100;
  return { kind: 'march', durS: Math.round(clip.durationMs / 100) / 10, staged: cm ? `${cm.kind}${cm.inPlace ? ' spot' : ''} ${cm.paces}` : '-', armAmp: r1(amp), armFwd: r1(fwd), phase, travel: r2(travel), pitchSd: r1(sd(pitch)), knee: r1(med(peaks)), paces, feet: r1(feet), tier1: tier1(clip, decision) };
}

export function prayMetrics(clip: HumanoidClip, decision: SequenceDecision): PrayMetrics {
  const fr = frames(clip);
  const cp = ((clip as { pray?: { kind: string }[] }).pray ?? [])[0];
  const hold = fr.filter((x) => x.t >= clip.durationMs * 0.55);
  const palms: number[] = [], st: number[] = [], fing: number[] = [], head: number[] = [];
  let knees = 0, shins = 0;
  for (const { f } of hold) {
    const pl = handPoint(f, 'l', PALM_PT), pr = handPoint(f, 'r', PALM_PT);
    palms.push(pl.distanceTo(pr) * 100);
    const s = V(0, 0.1, 0.105).applyQuaternion(f.rot.chest).add(f.pos.chest);
    st.push(pl.clone().add(pr).multiplyScalar(0.5).distanceTo(s) * 100);
    // the fingers: the wrist -> fingertip direction (the hand's -y)
    const fa = (sd0: 'l' | 'r') => { const d = V(0, -1, 0).applyQuaternion(f.rot[`${sd0}_wrist`]); return Math.acos(Math.max(-1, Math.min(1, d.y))) / DEG; };
    fing.push(Math.max(fa('l'), fa('r')));
    const hf = V(0, 0, 1).applyQuaternion(f.rot.head);
    head.push(Math.atan2(-hf.y, Math.hypot(hf.x, hf.z)) / DEG);
    if (f.pos.l_knee.y - 0.055 < 0.03 && f.pos.r_knee.y - 0.055 < 0.03) knees++;
    if (f.pos.l_ankle.y < 0.12 && f.pos.r_ankle.y < 0.12 && f.pos.l_knee.y < 0.12 && f.pos.r_knee.y < 0.12) shins++;
  }
  const pc = (x: number) => Math.round((x / hold.length) * 100);
  return { kind: 'pray', durS: Math.round(clip.durationMs / 100) / 10, staged: cp ? cp.kind : '-', palms: r1(med(palms)), sternum: r1(med(st)), fingers: r1(med(fing)), head: r1(med(head)), kneel: `${pc(knees)}/${pc(shins)}`, tier1: tier1(clip, decision) };
}

const isMain = process.argv[1]?.endsWith('marchpray-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, MarchMetrics | PrayMetrics> = {};
  const mCols = ['durS', 'staged', 'armAmp', 'armFwd', 'phase', 'travel', 'pitchSd', 'knee', 'paces', 'feet', 'tier1'] as const;
  const pCols = ['durS', 'staged', 'palms', 'sternum', 'fingers', 'head', 'kneel', 'tier1'] as const;
  let header = '';
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const pray = isPrayPrompt(run.decision.prompt);
    const m = pray ? prayMetrics(clip, run.decision) : marchMetrics(clip, run.decision);
    const cols = (pray ? pCols : mCols) as readonly string[];
    const h = ['run'.padEnd(36), ...cols.map((c) => c.padStart(c === 'tier1' ? 20 : c === 'staged' ? 14 : 8))].join(' ');
    if (h !== header) { console.log(h); header = h; }
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(36), ...cols.map((c) => String((m as unknown as Record<string, unknown>)[c]).padStart(c === 'tier1' ? 20 : c === 'staged' ? 14 : 8))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
