// Data-driven joint envelope (docs/anatomy.md): per-joint swing / twist / hinge distributions over real mocap frames
// (the 174 retargeted Bandai + CMU takes in data/motionlib), used to sanity-check the literature ranges in limits.ts and
// to flag poses outside what real people did. Pure; the IO lives in scripts/anatomy-envelope.ts.
import type { Euler, JointName } from '../types.js';
import { decomposeJoint } from './swing.js';

export interface Pct { n: number; min: number; p005: number; p05: number; p50: number; p95: number; p995: number; max: number }
export interface BinPct extends Pct { lo: number; hi: number }
export interface TwistBin { elev: [number, number]; plane: [number, number]; pct: Pct }

export interface Envelope {
  version: 1;
  frames: number;
  takes: number;
  /** Scalar distributions (left/right pooled, right mirrored to the left convention). */
  scalar: Record<string, Pct>;
  /** Max elevation per plane-of-elevation bin (deg), ball joints. */
  elevByPlane: { shoulder: BinPct[]; hip: BinPct[] };
  /** Twist per (elevation, plane) bin, ball joints; only frames whose distal hinge is bent (twist observable). */
  twistBins: { shoulder: TwistBin[]; hip: TwistBin[] };
}

export function pct(xs: number[]): Pct {
  if (!xs.length) return { n: 0, min: NaN, p005: NaN, p05: NaN, p50: NaN, p95: NaN, p995: NaN, max: NaN };
  const s = Float64Array.from(xs).sort();
  const q = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
  const r = (x: number) => Math.round(x * 10) / 10;
  return { n: s.length, min: r(s[0]), p005: r(q(0.005)), p05: r(q(0.05)), p50: r(q(0.5)), p95: r(q(0.95)), p995: r(q(0.995)), max: r(s[s.length - 1]) };
}

/** Bend (deg) of the distal hinge above which the ball joint's twist is observable in the retargeted data. */
export const TWIST_OBSERVABLE_BEND = 25;
export const PLANE_BIN = 30;
export const ELEV_BIN = 30;
const wrap = (x: number) => (x > 180 ? x - 360 : x <= -180 ? x + 360 : x);

/** Build the envelope from per-frame joint Eulers. */
export function buildEnvelope(frames: Record<JointName, Euler>[], takes: number): Envelope {
  const S: Record<string, number[]> = {};
  const push = (k: string, v: number) => (S[k] ??= []).push(v);
  const elev: Record<'shoulder' | 'hip', Map<number, number[]>> = { shoulder: new Map(), hip: new Map() };
  const tw: Record<'shoulder' | 'hip', Map<string, number[]>> = { shoulder: new Map(), hip: new Map() };
  for (const f of frames) {
    for (const s of ['l', 'r'] as const) {
      const m = s === 'r' ? -1 : 1;
      for (const [kind, ball, hinge, hingeSign] of [['shoulder', `${s}_shoulder`, `${s}_elbow`, -1], ['hip', `${s}_hip`, `${s}_knee`, 1]] as const) {
        const st = decomposeJoint(ball as JointName, f[ball as JointName])!;
        const bend = hingeSign * f[hinge as JointName][0];
        push(`${kind}.elev`, st.elev);
        if (st.elev > 20) {
          const pb = Math.floor((st.plane + 180) / PLANE_BIN);
          const arr = elev[kind].get(pb) ?? [];
          arr.push(st.elev);
          elev[kind].set(pb, arr);
        }
        if (bend > TWIST_OBSERVABLE_BEND) {
          push(`${kind}.twist`, st.twist);
          const eb = Math.min(5, Math.floor(st.elev / ELEV_BIN));
          const pb = st.elev < 20 ? -1 : Math.floor((st.plane + 180) / 45);
          const key = `${eb}|${pb}`;
          const arr = tw[kind].get(key) ?? [];
          arr.push(st.twist);
          tw[kind].set(key, arr);
        }
        push(`${kind === 'shoulder' ? 'elbow' : 'knee'}.flex`, bend);
      }
      const w = f[`${s}_wrist` as JointName], a = f[`${s}_ankle` as JointName];
      push('wrist.x', w[0]); push('wrist.y', m * w[1]); push('wrist.z', m * w[2]);
      push('ankle.x', a[0]); push('ankle.y', m * a[1]); push('ankle.z', m * a[2]);
    }
    const sp = f.spine, ch = f.chest, nk = f.neck, hd = f.head;
    push('spine.flex', sp[0] + ch[0]); push('spine.twist', sp[1] + ch[1]); push('spine.side', sp[2] + ch[2]);
    push('spine.x', sp[0]); push('chest.x', ch[0]);
    push('neck.flex', nk[0] + hd[0]); push('neck.twist', nk[1] + hd[1]); push('neck.side', nk[2] + hd[2]);
    push('hips.x', f.hips[0]); push('hips.z', f.hips[2]);
  }
  const scalar = Object.fromEntries(Object.entries(S).map(([k, v]) => [k, pct(v)]));
  const elevByPlane = { shoulder: [] as BinPct[], hip: [] as BinPct[] };
  const twistBins = { shoulder: [] as TwistBin[], hip: [] as TwistBin[] };
  for (const kind of ['shoulder', 'hip'] as const) {
    for (const [pb, v] of [...elev[kind].entries()].sort((a, b) => a[0] - b[0])) elevByPlane[kind].push({ lo: pb * PLANE_BIN - 180, hi: pb * PLANE_BIN - 180 + PLANE_BIN, ...pct(v) });
    for (const [key, v] of tw[kind].entries()) {
      const [eb, pb] = key.split('|').map(Number);
      twistBins[kind].push({ elev: [eb * ELEV_BIN, eb * ELEV_BIN + ELEV_BIN], plane: pb < 0 ? [-180, 180] : [wrap(pb * 45 - 180), wrap(pb * 45 - 135)], pct: pct(v) });
    }
    twistBins[kind].sort((a, b) => a.elev[0] - b.elev[0] || a.plane[0] - b.plane[0]);
  }
  return { version: 1, frames: frames.length, takes, scalar, elevByPlane, twistBins };
}
