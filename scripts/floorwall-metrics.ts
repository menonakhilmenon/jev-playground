// Crawl / climbing-wall / windmill metrics (docs/floorwall.md) for saved UI-path runs ({ decision, clip } JSON,
// structural-runs.ts). The same numbers for before (HEAD) and after runs: nothing here reads floorwall.ts's events,
// only the sampled body and the clip's props.
//   npx tsx scripts/floorwall-metrics.ts <run.json>... [--json out.json]
// Per clip (20 ms samples):
//   crawl:     travel  largest horizontal distance of the hips from where they started while they are low (< 0.6 m) (m)
//              lowMs   time with the hips below 0.6 m (ms)
//              contra  of the samples where one hand and one knee move (horizontal speed > 0.15 m/s, the other hand /
//                      knee slower), the share where they are opposite sides (left hand with right knee) (0..1)
//              clear   smallest gap from a beam / bar down to the body under it while low (the highest surface of
//                      hips / spine / chest / neck / head / shoulders within 10 cm of its line) (cm; n/a without one)
//   climbwall: height  largest rise of the hips over their standing height (m)
//              onWall  mean number of hands / feet on a hold (palm / toe within 12 cm of a hold) while the hips are
//                      over 1.3 m
//              holdD   median nearest-hold distance of the hands and feet on holds (cm)
//   windmill:  rots    full turns of the hips' bearing about the chest while the body is down (trunk past 45 deg from
//                      upright, the hips under 0.9 m)
//              spread  largest angle between the two legs (hip -> ankle) while down (deg)
//              support median height of the lowest of the shoulders / chest / spine / wrists while down (cm)
import { readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const DT = 20;
const PALM = new Vector3(0, -0.075, 0.01);
type Seat = { kind: string; x: number; z: number; yaw: number; flw?: { beams?: [number, number, number][]; h?: number; holds?: [number, number, number, number][] } };

export interface FlwMetrics { kind: string; durS: number; travel?: number; lowMs?: number; contra?: number; clear?: number | null; height?: number; onWall?: number; holdD?: number | null; rots?: number; spread?: number; support?: number }

function frames(clip: HumanoidClip) {
  const n = Math.floor(clip.durationMs / DT) + 1;
  return Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const palm = (sd: 'l' | 'r') => PALM.clone().applyQuaternion(f.rot[`${sd}_wrist`]).add(f.pos[`${sd}_wrist`]);
    const toe = (sd: 'l' | 'r') => new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${sd}_ankle`]).add(f.pos[`${sd}_ankle`]);
    return { t: i * DT, P: f.pos, palm: { l: palm('l'), r: palm('r') }, toe: { l: toe('l'), r: toe('r') } };
  });
}
const hd = (a: Vector3, b: Vector3) => Math.hypot(a.x - b.x, a.z - b.z);
const median = (v: number[]) => { if (!v.length) return NaN; const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const r2 = (x: number) => Math.round(x * 100) / 100;

export function flwMetrics(clip: HumanoidClip, kind: 'crawl' | 'climbwall' | 'windmill'): FlwMetrics {
  const F = frames(clip);
  const seats = ((clip as { seats?: Seat[] }).seats ?? []);
  const out: FlwMetrics = { kind, durS: r2(clip.durationMs / 1000) };
  if (kind === 'crawl') {
    const h0 = F[0].P.hips.clone();
    let travel = 0, lowMs = 0, pairs = 0, contra = 0;
    for (let i = 1; i < F.length; i++) {
      const a = F[i - 1], b = F[i];
      if (b.P.hips.y >= 0.6) continue;
      lowMs += DT;
      travel = Math.max(travel, hd(b.P.hips, h0));
      const sp = (j: 'l_wrist' | 'r_wrist' | 'l_knee' | 'r_knee') => hd(b.P[j], a.P[j]) / (DT / 1000);
      const mv = (x: number, y: number) => x > 0.15 && y < x * 0.5;
      const lh = mv(sp('l_wrist'), sp('r_wrist')), rh = mv(sp('r_wrist'), sp('l_wrist')), lk = mv(sp('l_knee'), sp('r_knee')), rk = mv(sp('r_knee'), sp('l_knee'));
      if ((lh || rh) && (lk || rk)) { pairs++; if ((lh && rk) || (rh && lk)) contra++; }
    }
    // the beams / bar: world lines across the path (the props are set out at heading 0)
    const lines: { z: number; h: number }[] = [];
    for (const s of seats) {
      if (s.kind === 'laser_beams') for (const [z, h] of s.flw?.beams ?? []) lines.push({ z: s.z + z, h });
      if (s.kind === 'crawl_bar' && s.flw?.h) lines.push({ z: s.z, h: s.flw.h });
    }
    let clear: number | null = null;
    for (const L of lines) for (const f of F) {
      if (f.P.hips.y >= 0.6) continue;
      const js = ['hips', 'spine', 'chest', 'neck', 'head', 'l_shoulder', 'r_shoulder'] as const;
      const near = js.filter((j) => Math.abs(f.P[j].z - L.z) < 0.1);
      if (!near.length) continue;
      const top = Math.max(...near.map((j) => f.P[j].y + (j === 'head' ? 0.11 : 0.1)));
      const g = (L.h - top) * 100;
      clear = clear === null ? g : Math.min(clear, g);
    }
    Object.assign(out, { travel: r2(travel), lowMs, contra: pairs ? r2(contra / pairs) : 0, clear: clear === null ? null : Math.round(clear) });
  } else if (kind === 'climbwall') {
    const wall = seats.find((s) => s.kind === 'climb_wall');
    const holds: Vector3[] = [];
    if (wall) {
      const c = Math.cos((wall.yaw * Math.PI) / 180), s = Math.sin((wall.yaw * Math.PI) / 180);
      for (const [x, y] of wall.flw?.holds ?? []) holds.push(new Vector3(wall.x + x * c, y, wall.z - x * s));
    }
    const hy0 = F[0].P.hips.y;
    let height = 0, on = 0, nOn = 0;
    const ds: number[] = [];
    for (const f of F) {
      height = Math.max(height, f.P.hips.y - hy0);
      if (f.P.hips.y < 1.3 || !holds.length) continue;
      nOn++;
      for (const p of [f.palm.l, f.palm.r, f.toe.l, f.toe.r]) {
        // (a hold's distance in the wall's plane and off its face)
        const d = Math.min(...holds.map((h) => h.distanceTo(p)));
        if (d < 0.12) { on++; ds.push(d * 100); }
      }
    }
    Object.assign(out, { height: r2(height), onWall: nOn ? r2(on / nOn) : 0, holdD: ds.length ? Math.round(median(ds)) : null });
  } else {
    let prev: number | undefined, acc = 0, spread = 0;
    const sup: number[] = [];
    for (const f of F) {
      const trunk = f.P.neck.clone().sub(f.P.hips).normalize();
      const down = trunk.y < Math.cos((45 * Math.PI) / 180) && f.P.hips.y < 0.9;
      if (!down) { prev = undefined; continue; }
      const v = f.P.hips.clone().sub(f.P.chest);
      const az = Math.atan2(v.x, v.z);
      if (prev !== undefined) { let d = az - prev; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; acc += d; }
      prev = az;
      const ll = f.P.l_ankle.clone().sub(f.P.l_hip).normalize(), rl = f.P.r_ankle.clone().sub(f.P.r_hip).normalize();
      spread = Math.max(spread, (Math.acos(Math.max(-1, Math.min(1, ll.dot(rl)))) * 180) / Math.PI);
      sup.push(Math.min(f.P.l_shoulder.y, f.P.r_shoulder.y, f.P.chest.y, f.P.spine.y, f.P.l_wrist.y, f.P.r_wrist.y) * 100);
    }
    Object.assign(out, { rots: r2(Math.abs(acc) / (2 * Math.PI)), spread: Math.round(spread), support: sup.length ? Math.round(median(sup)) : 0 });
  }
  return out;
}

/** The kind a prompt asks for (by its words: the same families the staging routes). */
export function kindOf(prompt: string): 'crawl' | 'climbwall' | 'windmill' {
  const s = prompt.toLowerCase();
  return /\bcrawl/.test(s) ? 'crawl' : /\bclimb|boulder/.test(s) ? 'climbwall' : 'windmill';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const ji = args.indexOf('--json');
  const jsonOut = ji >= 0 ? args[ji + 1] : undefined;
  const files = args.filter((a, i) => !a.startsWith('--') && (ji < 0 || i !== ji + 1));
  const rows: (FlwMetrics & { file: string })[] = [];
  for (const f of files) {
    const { decision, clip } = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const m = flwMetrics(clip, kindOf((decision as { prompt?: string }).prompt ?? f.replace(/_/g, ' ')));
    rows.push({ file: f.split('/').pop()!, ...m });
    console.log(f.split('/').pop(), JSON.stringify(m));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 2));
}
