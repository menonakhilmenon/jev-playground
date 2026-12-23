// Greeting metrics (docs/greet.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts), and the
// throw's Tier-1 result.
//   npx tsx scripts/greet-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// The partner: clip.greet when staged; otherwise (a before clip) the same implied partner the staging uses, 0.95 m
// ahead of where the character stands at the start (its face at 1.6 m), the hug's torso 0.52 m ahead (greet.ts).
// Per clip (20 ms samples of the played clip, sampleClip):
//   kind:    the greeting (from the prompt: greetOf), or 'throw'
//   hand:    the greeting hand's palm-centre height (m) at the contact: shake: median over the clasp (staged: contact ->
//            release; before: the frames with the hand >= 85% of its furthest reach ahead of the chest); high five /
//            fist bump: the highest / the knuckles at the furthest reach
//   reach:   that hand's distance ahead of the chest (cm)
//   palm:    shake: the palm normal's tilt from horizontal (deg; 0 = a vertical palm, thumb up); high five: the palm
//            normal from the forward direction (deg; 0 = facing the partner); fist bump: the fingers (knuckles) from
//            forward (deg)
//   pumps:   shake: the hand's vertical pumps over the clasp window (local maxima of the palm height with >= 1.5 cm
//            prominence each side) and their rate (/s); their mean peak-to-peak (cm)
//   gaze:    the gaze (head forward turned by the eyes) to the partner's face (deg, median) while greeting (staged: the
//            gaze windows; before: the whole clip but the first 300 ms)
//   hug:     both hands behind the partner's torso centre (s, held); the arm points (elbow, mid-forearm, wrist) in units of
//            the torso ellipse (rho: 1 = on its surface; median / min while held; < 1 = through the partner); the
//            arm-encircle radius (cm, the mean distance of those points from the torso axis while held)
//   tier1:   the judge's hard checks (pass, else the failing names); throw: the same
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Euler, Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { PALM_PT, handPoint, handFrame } from '../src/humanoid/groom.js';
import { HUG_TORSO, PARTNER, greetOf, type ClipGreet } from '../src/humanoid/greet.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface GreetMetrics { kind: string; durS: number; hand: number; reach: number; palm: number; pumps: string; gaze: number; hug: string; tier1: string }

const DT = 20;
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const DEG = Math.PI / 180;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => Math.round(x * 100) / 100;

interface Fr { t: number; f: FkResult; eyes?: [number, number] }
/** The gaze direction (world): the head's forward turned by the eyes (rig.ts: eye groups rotated [pitch, yaw]). */
function gazeDir(fr: Fr): { o: Vector3; d: Vector3 } {
  const q = fr.f.rot.head;
  const o = V(0, 0.115, 0.087).applyQuaternion(q).add(fr.f.pos.head);
  const e = fr.eyes ?? [0, 0];
  const d = V(0, 0, 1).applyEuler(new Euler(e[1] * DEG, e[0] * DEG, 0, 'XYZ')).applyQuaternion(q);
  return { o, d };
}
const ang = (a: Vector3, b: Vector3) => Math.acos(Math.max(-1, Math.min(1, a.clone().normalize().dot(b.clone().normalize())))) / DEG;

export function greetMetrics(clip: HumanoidClip, decision: SequenceDecision): GreetMetrics {
  const spec = greetOf(decision.prompt);
  const kind = spec?.kind ?? (/\bthrow\b/.test(decision.prompt) ? 'throw' : '-');
  const G = (clip as { greet?: ClipGreet[] }).greet?.[0];
  const frames: Fr[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) {
    const sm = sampleClip(clip, t);
    frames.push({ t, f: fkFull(sm.joints, sm.root), eyes: sm.eyes });
  }
  const r0 = sampleClip(clip, 0).root;
  const yaw = (r0.yaw ?? 0) * DEG;
  const ahead = (d: number, y: number) => V(r0.x + d * Math.sin(yaw), y, r0.z + d * Math.cos(yaw));
  const face = G ? V(...G.face) : ahead(PARTNER.dist, PARTNER.eye);
  const s: 'l' | 'r' = spec?.side ?? 'r';
  const fwdOf = (fr: Fr) => { const v = V(0, 0, 1).applyQuaternion(fr.f.rot.hips); v.y = 0; return v.normalize(); };
  const aheadOfChest = (fr: Fr, p: Vector3) => p.clone().sub(fr.f.pos.chest).dot(fwdOf(fr));
  let hand = NaN, reach = NaN, palm = NaN, pumps = '-', hug = '-';
  // the contact window
  let win: Fr[] = [];
  if (kind === 'shake' || kind === 'high_five' || kind === 'fist_bump') {
    const reachOf = (fr: Fr) => aheadOfChest(fr, handPoint(fr.f, s, PALM_PT));
    if (G) win = frames.filter((fr) => fr.t >= G.events.contact && fr.t <= G.events.release);
    else {
      const mx = Math.max(...frames.map(reachOf));
      win = frames.filter((fr) => reachOf(fr) >= 0.85 * mx);
    }
    if (kind !== 'shake' && win.length) {
      // the moment of contact: the furthest reach in the window
      const best = win.reduce((a, b) => (reachOf(b) > reachOf(a) ? b : a));
      win = G ? [frames.reduce((a, b) => (Math.abs(b.t - G.events.contact) < Math.abs(a.t - G.events.contact) ? b : a))] : [best];
    }
    if (win.length) {
      hand = med(win.map((fr) => handPoint(fr.f, s, PALM_PT).y));
      reach = med(win.map(reachOf)) * 100;
      palm = med(win.map((fr) => {
        const H = handFrame(fr.f, s);
        if (kind === 'shake') return Math.abs(Math.asin(Math.max(-1, Math.min(1, H.palm.y)))) / DEG;
        if (kind === 'high_five') return ang(H.palm, fwdOf(fr));
        return ang(H.fingers, fwdOf(fr));
      }));
    }
    if (kind === 'shake' && win.length > 3) {
      const t0 = win[0].t, t1 = win[win.length - 1].t + 120;
      const ys = frames.filter((fr) => fr.t >= t0 - 100 && fr.t <= t1).map((fr) => ({ t: fr.t, y: handPoint(fr.f, s, PALM_PT).y }));
      const peaks: { t: number; y: number }[] = [];
      for (let i = 1; i < ys.length - 1; i++) {
        if (!(ys[i].y >= ys[i - 1].y && ys[i].y > ys[i + 1].y)) continue;
        // prominence: the lowest point to the previous / next higher peak (or the window's ends) on each side
        let lo1 = ys[i].y, lo2 = ys[i].y;
        for (let j = i - 1; j >= 0 && ys[j].y <= ys[i].y; j--) lo1 = Math.min(lo1, ys[j].y);
        for (let j = i + 1; j < ys.length && ys[j].y <= ys[i].y; j++) lo2 = Math.min(lo2, ys[j].y);
        if (ys[i].y - lo1 >= 0.015 && ys[i].y - lo2 >= 0.015) peaks.push(ys[i]);
      }
      const span = peaks.length > 1 ? (peaks[peaks.length - 1].t - peaks[0].t) / 1000 : NaN;
      const p2p: number[] = [];
      for (const p of peaks) {
        const near = ys.filter((q) => Math.abs(q.t - p.t) < 260);
        p2p.push(p.y - Math.min(...near.map((q) => q.y)));
      }
      pumps = `${peaks.length} ${Number.isFinite(span) ? r1((peaks.length - 1) / span) : '-'}/s ${r1(med(p2p) * 100)}cm`;
    }
  }
  if (kind === 'hug') {
    const T = G?.torso ?? (() => { const c = ahead(0.52, 0); return { x: c.x, z: c.z, a: HUG_TORSO.a, b: HUG_TORSO.b, y0: 0.95, y1: 1.45, yaw: r0.yaw ?? 0 }; })();
    const ty = (T.yaw ?? 0) * DEG;
    const local = (p: Vector3) => { const dx = p.x - T.x, dz = p.z - T.z; return { x: dx * Math.cos(ty) - dz * Math.sin(ty), z: dx * Math.sin(ty) + dz * Math.cos(ty) }; };
    const rho = (p: Vector3) => { const l = local(p); return Math.hypot(l.x / T.a, l.z / T.b); };
    const held = frames.filter((fr) => {
      const zl = (sd: 'l' | 'r') => local(handPoint(fr.f, sd, PALM_PT)).z;
      return zl('l') > 0 && zl('r') > 0 && (!G || (fr.t >= G.events.contact && fr.t <= G.events.release));
    });
    const rh: number[] = [], rad: number[] = [];
    for (const fr of held) for (const sd of ['l', 'r'] as const) {
      const e = fr.f.pos[`${sd}_elbow`], w = fr.f.pos[`${sd}_wrist`];
      for (const p of [e, e.clone().lerp(w, 0.5), w]) { rh.push(rho(p)); const l = local(p); rad.push(Math.hypot(l.x, l.z)); }
    }
    hug = `${r1(held.length * DT / 1000)}s rho ${rh.length ? r2(med(rh)) : '-'}/${rh.length ? r2(Math.min(...rh)) : '-'} r ${rad.length ? Math.round(rad.reduce((a, b) => a + b, 0) / rad.length * 100) : '-'}cm`;
  }
  // gaze to the partner's face
  const gz: number[] = [];
  if (kind !== 'throw') {
    const wins = (clip as { gaze?: { t0: number; t1: number; pt?: number[] }[] }).gaze?.filter((w) => w.pt);
    for (const fr of frames) {
      const inWin = G && wins?.length ? wins.some((w) => fr.t >= w.t0 + 150 && fr.t <= w.t1 - 150) : fr.t >= 300;
      if (!inWin) continue;
      const g = gazeDir(fr);
      gz.push(ang(g.d, face.clone().sub(g.o)));
    }
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((x) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name) && !x.pass).map((x) => x.name);
  return { kind, durS: r2(clip.durationMs / 1000), hand: r2(hand), reach: Math.round(reach), palm: Math.round(palm), pumps, gaze: r1(med(gz)), hug, tier1: fails.length ? fails.join('+') : 'pass' };
}

const isMain = process.argv[1]?.endsWith('greet-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, GreetMetrics> = {};
  const cols: (keyof GreetMetrics)[] = ['kind', 'durS', 'hand', 'reach', 'palm', 'pumps', 'gaze', 'hug', 'tier1'];
  const w = (c: string) => (c === 'pumps' ? 16 : c === 'hug' ? 26 : c === 'tier1' ? 18 : 9);
  console.log(['run'.padEnd(38), ...cols.map((c) => String(c).padStart(w(c)))].join(' '));
  let pass = 0, n = 0;
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const decision = run.decision;
    let clip = run.clip;
    if (compile) { clip = compile(decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = greetMetrics(clip, decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    n++; if (m.tier1 === 'pass') pass++;
    console.log([name.padEnd(38), ...cols.map((c) => String(m[c]).padStart(w(c)))].join(' '));
  }
  console.log(`tier1 pass ${pass}/${n}`);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
