// Throw metrics (docs/throw.md) for saved UI-path runs ({ decision, clip } JSON), recorded clips, or motion-library
// takes (--mocap <clipId>...: the 30 fps tracks in data/motionlib, aggregate stats only). Frames at 60 fps (30 for
// tracks). A throw = a peak of one wrist's speed above 2.5 m/s (at least 900 ms from a higher one); the throw's
// direction = the wrist's horizontal travel from the cocked frame to the peak. Per throw:
//   hand:   throwing hand; vPk: peak wrist speed (m/s)
//   back:   wind-up depth: the wrist's most-behind point (m behind the throwing shoulder, along the throw direction) in
//           the 900 ms before the peak; up: its height over the shoulder there (m); elb: elbow height over the shoulder
//   upPre / elbPre: the wrist's highest point over the shoulder in the 250 ms before the peak (the cocked arm before
//           the whip; overhand > 0) and the elbow's height over the shoulder there
//   leadMs: from that cocked frame to the peak; whipMs: from where the wrist last moved under 30% of the peak speed
//           to the peak (the forward whip)
//   fwd:    wrist ahead of the shoulder at the peak (m); fol: follow-through, the wrist's lowest height under the
//           shoulder in the 700 ms after the peak (m); cross: how far it crosses the body's midline (m, + = across)
//   shift:  pelvis travel along the throw direction from the cocked frame to 400 ms after the peak (m)
//   twist:  chest yaw swing from the cocked frame to 300 ms after the peak (deg, + = toward the throw)
//   foot:   which foot is ahead (along the throw) at the peak
//   holdMs: the longest stretch in the 1.5 s before the peak with the throwing wrist still (< 0.4 m/s) and raised over
//           the shoulder (a held cock); bend: the throwing elbow's bend at the cocked frame (deg, 90 = an L)
//   glove:  the angle between the glove arm (shoulder -> wrist, on the floor) and the throw direction at the cocked
//           frame (deg; 0 = aimed at the target, 90 = out to the side); gBend: the glove elbow's bend there (deg)
//   recMs:  from the peak until the figure stands balanced (feet < 45 cm apart, pelvis within 4 cm of its standing
//           height) for 300 ms or to the end of the clip (-1 = never); offMs: time from 1 s after the peak to the clip's
//           end spent not standing balanced (a lunge held after the throw)
//   npx tsx scripts/throw-metrics.ts <run.json>... [--recompile <outDir>] [--mocap <clipId>...] [--json out.json]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, RootTransform, SequenceDecision } from '../src/humanoid/types.js';
import type { JointPose } from '../src/humanoid/skeleton.js';

export interface ThrowMetrics { hand: 'l' | 'r'; tMs: number; vPk: number; back: number; up: number; elb: number; upPre: number; elbPre: number; leadMs: number; whipMs: number; fwd: number; fol: number; cross: number; shift: number; twist: number; foot: string; holdMs: number; bend: number; glove: number; gBend: number; recMs: number; offMs: number }

interface F { t: number; j: JointPose; root: RootTransform }

const V_MIN = 2.5;

export function throwMetricsOf(frames: F[]): ThrowMetrics[] {
  const n = frames.length;
  if (n < 3) return [];
  const dt = (frames[1].t - frames[0].t) / 1000;
  const fkS = frames.map((f) => fkFull(f.j, f.root));
  const yawOf = (k: number) => {
    // chest forward (its local +z) projected on the floor
    const fwd = new Vector3(0, 0, 1).applyQuaternion(fkS[k].rot.chest);
    return Math.atan2(fwd.x, fwd.z) * 180 / Math.PI;
  };
  const out: ThrowMetrics[] = [];
  for (const s of ['l', 'r'] as const) {
    const w = `${s}_wrist` as const, sh = `${s}_shoulder` as const, el = `${s}_elbow` as const;
    const v = fkS.map((f, k) => (k > 0 && k < n - 1 ? fkS[k + 1].pos[w].clone().sub(fkS[k - 1].pos[w]).divideScalar(2 * dt) : new Vector3()));
    const sp = v.map((x) => x.length());
    const peaks: number[] = [];
    for (let k = 1; k < n - 1; k++) if (sp[k] >= V_MIN && sp[k] >= sp[k - 1] && sp[k] >= sp[k + 1]) peaks.push(k);
    // keep peaks with no higher one within 900 ms
    const win = Math.round(0.9 / dt);
    const keep = peaks.filter((k) => !peaks.some((o) => o !== k && Math.abs(o - k) <= win && (sp[o] > sp[k] || (sp[o] === sp[k] && o < k))));
    for (const k of keep) {
      const dir = new Vector3(v[k].x, 0, v[k].z);
      if (dir.length() < 0.5) continue; // a vertical flick, not a throw
      dir.normalize();
      const side = new Vector3(dir.z, 0, -dir.x); // the character's right when facing dir... sign fixed below
      const along = (q: Vector3, k2: number) => q.clone().sub(fkS[k2].pos[sh]).dot(dir);
      let kc = k;
      for (let i = Math.max(0, k - win); i <= k; i++) if (along(fkS[i].pos[w], i) < along(fkS[kc].pos[w], kc)) kc = i;
      // the throw's direction: the wrist's travel from the cocked frame to the peak (the velocity at the peak already
      // turns across the body), then the cocked frame again along it
      const disp = fkS[k].pos[w].clone().sub(fkS[kc].pos[w]).setY(0);
      if (disp.length() > 0.2) {
        dir.copy(disp.normalize());
        side.set(dir.z, 0, -dir.x);
        kc = k;
        for (let i = Math.max(0, k - win); i <= k; i++) if (along(fkS[i].pos[w], i) < along(fkS[kc].pos[w], kc)) kc = i;
      }
      const kf = Math.min(n - 1, k + Math.round(0.7 / dt));
      // the cocked arm just before the whip: the wrist's highest point over the shoulder in the 250 ms before the peak
      let kp = k;
      for (let i = Math.max(0, k - Math.round(0.25 / dt)); i <= k; i++) if (fkS[i].pos[w].y - fkS[i].pos[sh].y > fkS[kp].pos[w].y - fkS[kp].pos[sh].y) kp = i;
      let low = Infinity, cross = -Infinity;
      // + across = toward the other shoulder's side of the body
      // (the glove side: the other hip's side of the pelvis at the release)
      const sideSign = Math.sign(fkS[k].pos[s === 'l' ? 'r_hip' : 'l_hip'].clone().sub(fkS[k].pos[`${s}_hip`]).dot(side)) || 1;
      for (let i = k; i <= kf; i++) {
        low = Math.min(low, fkS[i].pos[w].y - fkS[i].pos[sh].y);
        const mid = fkS[i].pos.hips;
        cross = Math.max(cross, fkS[i].pos[w].clone().sub(mid).dot(side) * sideSign);
      }
      // the whip: from where the wrist last went under 30% of the peak speed to the peak
      let kw = k;
      while (kw > 0 && sp[kw - 1] >= 0.3 * sp[k]) kw--;
      const ks = Math.min(n - 1, k + Math.round(0.4 / dt)), kt = Math.min(n - 1, k + Math.round(0.3 / dt));
      let tw = yawOf(kt) - yawOf(kc);
      tw = ((tw + 540) % 360) - 180;
      const throwYaw = Math.atan2(dir.x, dir.z) * 180 / Math.PI;
      const towards = Math.sign(((throwYaw - yawOf(kc) + 540) % 360) - 180) || 1;
      const fl = fkS[k].pos.l_ankle.dot(dir), fr = fkS[k].pos.r_ankle.dot(dir);
      // held cock
      let holdN = 0, run = 0;
      for (let i = Math.max(1, k - Math.round(1.5 / dt)); i <= k; i++) {
        run = sp[i] < 0.4 && fkS[i].pos[w].y > fkS[i].pos[sh].y ? run + 1 : 0;
        holdN = Math.max(holdN, run);
      }
      const angle = (a: Vector3, b: Vector3) => Math.round(a.angleTo(b) * 180 / Math.PI);
      const o = s === 'l' ? 'r' : 'l';
      const bend = angle(fkS[kc].pos[el].clone().sub(fkS[kc].pos[sh]), fkS[kc].pos[w].clone().sub(fkS[kc].pos[el]));
      const gArm = fkS[kc].pos[`${o}_wrist`].clone().sub(fkS[kc].pos[`${o}_shoulder`]).setY(0);
      const glove = gArm.length() > 0.05 ? angle(gArm, dir) : 180;
      const gBend = angle(fkS[kc].pos[`${o}_elbow`].clone().sub(fkS[kc].pos[`${o}_shoulder`]), fkS[kc].pos[`${o}_wrist`].clone().sub(fkS[kc].pos[`${o}_elbow`]));
      // recovery: the standing pelvis height = the highest in the clip
      const hip0 = Math.max(...fkS.map((x) => x.pos.hips.y));
      const ok = (i: number) => fkS[i].pos.l_ankle.clone().sub(fkS[i].pos.r_ankle).setY(0).length() < 0.45 && fkS[i].pos.hips.y > hip0 - 0.04;
      let rec = -1;
      const need = Math.round(0.3 / dt);
      for (let i = k; i < n; i++) {
        let j = i;
        while (j < n && ok(j) && j - i < need) j++;
        if (j - i >= need || (j === n && j > i)) { rec = Math.round((i - k) * dt * 1000); break; }
      }
      let offN = 0;
      for (let i = k + Math.round(1 / dt); i < n; i++) if (!ok(i)) offN++;
      out.push({
        hand: s, tMs: Math.round(frames[k].t), vPk: +sp[k].toFixed(2),
        back: +(-along(fkS[kc].pos[w], kc)).toFixed(2), up: +(fkS[kc].pos[w].y - fkS[kc].pos[sh].y).toFixed(2), elb: +(fkS[kc].pos[el].y - fkS[kc].pos[sh].y).toFixed(2),
        upPre: +(fkS[kp].pos[w].y - fkS[kp].pos[sh].y).toFixed(2), elbPre: +(fkS[kp].pos[el].y - fkS[kp].pos[sh].y).toFixed(2),
        leadMs: Math.round((k - kc) * dt * 1000), whipMs: Math.round((k - kw) * dt * 1000), fwd: +along(fkS[k].pos[w], k).toFixed(2), fol: +(-low).toFixed(2), cross: +cross.toFixed(2),
        shift: +fkS[ks].pos.hips.clone().sub(fkS[kc].pos.hips).dot(dir).toFixed(2), twist: Math.round(tw * towards),
        foot: Math.abs(fl - fr) < 0.05 ? 'even' : fl > fr ? 'l' : 'r',
        holdMs: Math.round(holdN * dt * 1000), bend, glove, gBend, recMs: rec, offMs: Math.round(offN * dt * 1000),
      });
    }
  }
  return out.sort((a, b) => b.vPk - a.vPk);
}

export function clipThrows(clip: HumanoidClip, fps = 60): ThrowMetrics[] {
  const nn = Math.floor((clip.durationMs / 1000) * fps) + 1;
  const frames: F[] = Array.from({ length: nn }, (_, i) => {
    const t = Math.min(clip.durationMs, (i * 1000) / fps);
    const s = sampleClip(clip, t);
    return { t, j: s.joints, root: s.root };
  });
  return throwMetricsOf(frames);
}

if (process.argv[1]?.endsWith('throw-metrics.ts')) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const cols: (keyof ThrowMetrics)[] = ['hand', 'tMs', 'vPk', 'back', 'up', 'elb', 'upPre', 'elbPre', 'leadMs', 'whipMs', 'fwd', 'fol', 'cross', 'shift', 'twist', 'foot', 'holdMs', 'bend', 'glove', 'gBend', 'recMs', 'offMs'];
  const head = () => console.log('file'.padEnd(46) + cols.map((c) => String(c).padStart(7)).join(''));
  const row = (name: string, k: ThrowMetrics) => console.log(name.padEnd(46) + cols.map((c) => String(k[c]).padStart(7)).join(''));
  const rows: Record<string, ThrowMetrics[]> = {};
  head();
  if (args.includes('--mocap')) {
    const { loadMotionLibrary } = await import('../src/humanoid/motionlib/library.js');
    const { decodeFrame } = await import('../src/humanoid/motionlib/track.js');
    const lib = loadMotionLibrary()!;
    const tracks = (lib as unknown as { tracks: Record<string, { fps: number; frames: number[][] }> }).tracks;
    for (const id of args.slice(args.indexOf('--mocap') + 1).filter((a) => !a.startsWith('--'))) {
      const tr = tracks[id];
      if (!tr) { console.log(id, '(no track)'); continue; }
      const fr: F[] = tr.frames.map((a, i) => { const d = decodeFrame(a); return { t: (i * 1000) / tr.fps, j: d.joints as JointPose, root: d.root }; });
      const ts = throwMetricsOf(fr);
      rows[id] = ts;
      for (const k of ts) row(id, k);
    }
  }
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision?: SequenceDecision; clip?: HumanoidClip } & HumanoidClip;
    let clip: HumanoidClip = run.clip ?? { ...run, recorded: true };
    if (compile && run.decision) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    // the fastest throw of the clip (the release); others are listed under it
    let ts = clipThrows(clip);
    // a run: the throws inside its release beats first (a celebration's fist pump after the throw is not the throw)
    if (run.decision) {
      const { throwBeatsOf } = await import('../src/humanoid/throw.js');
      const rel = [...throwBeatsOf(run.decision)].filter(([, t]) => t.role === 'release').map(([b]) => b);
      const keys = clip.keys as { tMs: number; beatIndex: number }[];
      const inRel = (t: number) => rel.some((b) => { const k = keys.filter((x) => x.beatIndex === b); return k.length > 0 && t >= k[0].tMs - 100 && t <= k[k.length - 1].tMs + 100; });
      ts = [...ts.filter((x) => inRel(x.tMs)), ...ts.filter((x) => !inRel(x.tMs))];
    }
    rows[name] = ts;
    if (!ts.length) console.log(name.padEnd(46) + '  (no throw: wrist < 2.5 m/s)');
    else row(name, ts[0]);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
