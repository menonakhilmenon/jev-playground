// Stick and ball sports (docs/sport.md): "take a hockey slapshot" (and "hockey slapshot", "shoot a hockey puck", "play
// ice hockey"), "spike a volleyball" (and "volleyball spike", "play volleyball") and "bowl a cricket ball" (and "bowl in
// cricket", "bowl a bouncer"), staged for the whole clip by swing.ts's routine (swingRunOf / swingRoutine): this file
// holds their words and their programs (the feet's steps, the body's path and height, the pelvis's and the chest's
// turns, the arms, the stick / ball / puck, the scenery).
//
// Why (audit 1224 batch 5, out/audit-1224/notes.md; out/sport2/before seeds 7501-7506): the router had nothing to act
// these out. The slapshot was a deep lunge with the hands apart (no stick, no wind-up, no puck). The spike was a crouch
// then a jump_tuck with raise_overhead: no approach, no arm whip, no ball, and on 2 of 6 runs the jump's upper-body blend
// (compile.ts planJump: a per-joint slerp from swing_back to raise_overhead takes the short way round, 60 deg past the
// shoulder's internal rotation) failed Tier 1's anatomically_impossible (fixed in anatomy/feasible.ts blendPath). The
// cricket delivery was a stride into a lunge with the arm up: no run-up, no arm over the top, no ball.
//
// Here:
//   - slapshot (skates on a rink, a stick, a puck, a goal 10 m off): the stance side-on, the knees bent, the blade
//     behind the puck; the wind-up (the stick raised back above the shoulder, the weight on the back skate, the
//     shoulders turned ~75 deg); the downswing hips first, the blade onto the ice at the puck, the weight
//     onto the front skate; the puck off toward the goal at ~32 m/s; a low follow-through toward the target.
//   - spike (a court and a net 2.24 m to the tape, a set ball): a 3-step approach (left-right-left for a right-hander,
//     the last two quick), both arms swinging back on the penultimate step and up through the take-off, a two-foot
//     jump (~0.6 m), the hitting arm drawn back like a bow (the elbow high, the hand behind the head) while the other
//     arm points up at the ball, the whip to contact at full reach in front of the hitting shoulder, the ball driven
//     down over the net, a two-foot landing on bent knees.
//   - cricket (a pitch with stumps at both ends): a run-up of 7-9 accelerating strides (to ~4.8 m/s), the bound off the
//     left foot, the back foot landing side-on along the crease, the front arm high then pulling down, the front foot
//     braced, the bowling arm straight (elbow ~6 deg) circling over the top through the vertical, the release at the top
//     (the ball bouncing on the pitch to the far stumps; a bouncer pitched short to head height), the follow-through
//     across the body and running on.
// Off switches: HUMANOID_SLAPSHOT=0, HUMANOID_SPIKE=0, HUMANOID_CRICKET=0. Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { FkResult } from './skeleton.js';
import { DEG } from './skeleton.js';
import { FootLine, Track, hangKey, imp, mj, mx, newProg, pathOf, type DirPose, type Prog, type SwingSpec } from './swing.js';
import { handPoint, PALM_PT } from './groom.js';
import { bounceTo, flight } from './ball.js';
import { SPORT_PROPS, SWING_HAND, stickBladeLocal, swingPlacement } from './props.js';
import { composeQuat } from './anatomy/swing.js';
import { twistRange } from './anatomy/limits.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks; env HUMANOID_SLAPSHOT=0 / HUMANOID_SPIKE=0 / HUMANOID_CRICKET=0). */
export const SPORT_STAGING = { slapshot: ENV.HUMANOID_SLAPSHOT !== '0', spike: ENV.HUMANOID_SPIKE !== '0', cricket: ENV.HUMANOID_CRICKET !== '0' };
export type SportKind = 'slapshot' | 'spike' | 'cricket';

// ---------- words ----------
const SLAP_W = /\bslap ?shots?\b|\b(?:shoot|shoots|shooting|shot|hit|hits|hitting|fire|fires|firing|slap|slaps|slapping|take|takes|taking|took)\s+(?:a\s+|the\s+)?(?:hockey\s+)?pucks?\b|\b(?:play|plays|playing|played)\s+(?:some\s+)?(?:ice\s+)?hockey\b|\bice hockey\b|\bhockey (?:shot|slap|player)s?\b|\b(?:wrist|snap) ?shot with (?:a |the )?(?:hockey )?stick\b/;
const NOT_SLAP = /\bhooky\b|\bhockey (?:moms?|mums?|dads?|parents?|fans?|jerseys?|cards?|stick (?:graph|curve|chart|growth|shape))\b|\b(?:field|air|table|street|roller|floor|ball|foosball) hockey\b|\b(?:watch|watches|watching|watched) (?:\w+ )?hockey\b|\bhockey (?:on|game on) (?:tv|television)\b/;
const SPIKE_W = /\bspik(?:e|es|ed|ing)\s+(?:a\s+|the\s+)?(?:volley ?ball|ball)\b|\bvolley ?ball\s+spikes?\b|\b(?:play|plays|playing|played)\s+(?:some\s+)?(?:beach\s+)?volley ?ball\b|\bvolley ?ball\s+(?:attack|hit|smash|kill)s?\b|\b(?:spike|smash|attack)\s+(?:it|the ball)\s+over the net\b/;
const NOT_SPIKE = /\bspikes? in\b|\bspiked\s+(?:drinks?|punch|hair|collar|heels?|shoes?)\b|\bspik(?:e|es|ed|ing)\s+(?:the |a |his |her |their |my )?(?:drink|punch|football|foot ball)\b|\b(?:watch|watches|watching|watched)\s+(?:\w+\s+)?volley ?ball\b|\bvolley ?ball\s+(?:on|game on)\s+(?:tv|television)\b|\bvolley of\b/;
const CRICKET_W = /\bbowl(?:s|ed|ing)?\s+(?:a\s+|an\s+|the\s+)?(?:cricket\s+ball|bouncer|yorker|googly|leg[- ]?spinner|off[- ]?spinner|delivery|maiden|over)\b|\bbowl(?:s|ed|ing)?\s+(?:\w+\s+)?in\s+cricket\b|\bcricket\s+(?:bowl\w*|deliver\w*)\b|\b(?:fast|pace|seam|swing|spin)\s+bowl(?:ing|er)\b|\bbowl(?:s|ed|ing)?\s+(?:like|as)\s+a\s+(?:cricket\s+|fast\s+|pace\s+|spin\s+)?bowler\b|\bbowl(?:s|ed|ing)?\s+(?:a\s+)?cricket\b/;
const NOT_CRICKET = /\bcrickets?\s+(?:chirp\w*|sound\w*|nois\w*|song\w*|sing\w*)\b|\bchirp\w*\s+(?:of\s+)?(?:the\s+)?crickets?\b|\b(?:it's|it is|that's|that is)\s+not\s+cricket\b|\bbowl(?:s|ed)?\s+(?:me|him|her|them|us|you|everyone|everybody)\s+over\b|\bbowls?\s+of\b|\b(?:watch|watches|watching|watched)\s+(?:\w+\s+)?cricket\b|\bcricket\s+(?:on|match on)\s+(?:tv|television)\b/;

/** The cricket delivery a prompt names (fencebowl.ts leaves these to it), or undefined. */
export function cricketOf(text: string): boolean {
  const s = (text ?? '').toLowerCase();
  return SPORT_STAGING.cricket && CRICKET_W.test(s) && !NOT_CRICKET.test(s);
}

/** The stick / ball sport a prompt names (swing.ts swingOf asks first), or undefined (look-alikes: "play hooky", "hockey mom", "spike in prices", "spiked drink", "cricket chirping", "it's not cricket", "bowl of soup"). */
export function sportOf(text: string, side: 'l' | 'r'): SwingSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (SPORT_STAGING.slapshot && SLAP_W.test(s) && !NOT_SLAP.test(s)) return { kind: 'slapshot', side };
  if (SPORT_STAGING.spike && SPIKE_W.test(s) && !NOT_SPIKE.test(s)) return { kind: 'spike', side, ball: true };
  if (cricketOf(s)) return { kind: 'cricket', side, ball: true, ...(/\bbouncers?\b|\bshort[- ]pitched\b|\bbumpers?\b/.test(s) ? { bouncer: true } : {}) };
  return undefined;
}

// ---------- numbers ----------
/** Timing (ms), lengths (m), speeds (m/s). */
export const SPORT = {
  slap: { setup: 1100, waggle: [500, 800] as const, back: 850, pause: 70, pelvis: [-40, 330] as const, chest: [10, 400] as const, hands: [30, 420] as const, hold: [800, 1100] as const, relax: 900, puck: { v: 32, rise: 3, r: 0.038, y: 0.0125 }, goal: 10, sole: 0.07 },
  spike: { ready: 520, steps: [[0, 330], [330, 660], [580, 790]] as const, push: 170, v0: [2.95, 3.15] as const, setMs: 1300, out: 21, tgt: 11, net: 0.9, whip: 400, drift: 0.25 },
  cricket: { strides: [7, 9] as const, v: [4.5, 5.0] as const, bound: 340, delivery: 230, release: 75, sweep: 360, ball: 27, bouncerBall: 31, e: 0.55 },
  /** The fast windows' limits: a running foot swings at ~2x the body's speed (5 m/s: ~10-11 m/s), a bowling hand releases at 15-25 m/s (Worthington 2013), a spiker's hand at 13-20 m/s (Coleman 1993). */
  limits: { run: { speed: 20, bone: 2400 }, spike: { speed: 22, bone: 2400 } },
} as const;

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const G = 9.81;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
/** The minimum-jerk profile's inverse: the fraction of the time at which it has covered `share` of the path. */
const mjInv = (share: number) => { let lo = 0, hi = 1; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (mj(m) < share) lo = m; else hi = m; } return (lo + hi) / 2; };
/** The hand's chord between two arm keys (m, the shoulder fixed: upper arm 0.29, forearm and hand 0.33): an even sweep shares its path by these. */
function handChord(side: 'l' | 'r', a: DirKey, b: DirKey): number {
  const h = (k: DirKey) => k.u.clone().normalize().multiplyScalar(0.29).addScaledVector(k.f ? k.f.clone().normalize() : straightFore(side, k.u.clone().normalize(), k.flex ?? 6, k.tw ?? 0.45), 0.33);
  return Math.max(0.01, h(a).distanceTo(h(b)));
}
/** When an even (hand-path-weighted) minimum-jerk sweep from `from` through `keys` must start so it passes keys[i] at t. */
function sweepStart(side: 'l' | 'r', from: DirKey, keys: DirKey[], i: number, t: number, dur: number): number {
  const w = keys.map((k, j) => handChord(side, j ? keys[j - 1] : from, k));
  const share = w.slice(0, i + 1).reduce((a, b) => a + b, 0) / w.reduce((a, b) => a + b, 0);
  return t - mjInv(share) * dur;
}

/** A C1 scalar curve through [tMs, value, slope (per second)] keys (cubic Hermite; held past its ends). */
export function hermite(keys: readonly (readonly [number, number, number])[]): (t: number) => number {
  const k = [...keys].sort((a, b) => a[0] - b[0]);
  return (t: number) => {
    if (t <= k[0][0]) return k[0][1];
    for (let i = 1; i < k.length; i++) {
      if (t > k[i][0]) continue;
      const [t0, v0, s0] = k[i - 1], [t1, v1, s1] = k[i];
      const h = (t1 - t0) / 1000, u = (t - t0) / (t1 - t0);
      const u2 = u * u, u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * h * s0 + (-2 * u3 + 3 * u2) * v1 + (u3 - u2) * h * s1;
    }
    return k[k.length - 1][1];
  };
}

// ---------- arms by their bones ----------
/** A key of a bone-driven arm: chest frame (x left, y up, z ahead) or the world; a bent arm (f the forearm) or a straight one (flex, its twist at tw of the feasible range). */
export interface DirKey { u: Vector3; f?: Vector3; flex?: number; tw?: number; world?: boolean; label?: string }
/** The forearm of a straight arm: bent `flex` deg toward the side its feasible twist puts the elbow's flex (composeQuat's +Z), chest frame. */
function straightFore(side: 'l' | 'r', u: Vector3, flex: number, tw: number): Vector3 {
  const m = (v: Vector3) => (side === 'r' ? V(-v.x, v.y, v.z) : v.clone());
  const ul = m(u).normalize();
  const elev = Math.acos(Math.max(-1, Math.min(1, -ul.y))) / DEG;
  const [lo, hi] = twistRange('shoulder', elev);
  const q = composeQuat('shoulder', ul, lerp(lo + 8, hi - 8, tw));
  const b = m(V(0, 0, 1).applyQuaternion(q));
  return u.clone().normalize().multiplyScalar(Math.cos(flex * DEG)).addScaledVector(b.normalize(), Math.sin(flex * DEG)).normalize();
}
/**
 * An arm's line of bone keys: held, then swept through keys over [t0, t0 + dur] (minimum-jerk or smoothstep in the
 * path's parameter; `ws` the times each key is passed, so a contact / release key is passed at speed). Between keys the
 * upper arm's and the forearm's directions follow a C1 Hermite through the keys (chest frame at t: a world key is taken
 * into the chest's frame of the moment), then normalised.
 */
export class DirLine {
  private moves: { t0: number; t1: number; keys: DirKey[]; prof: 'mj' | 'ss'; ws?: number[] }[] = [];
  private t = 0;
  constructor(public side: 'l' | 'r', private first: DirKey, private before?: (t: number, g: FkResult) => DirPose) {}
  get end(): number { return this.t; }
  /** ws: the times (ms) each key is passed, or 'angle': the path shared by the upper arm's turn between the keys (an even sweep: no speed jump at a key). */
  move(t0: number, dur: number, keys: DirKey[], prof: 'mj' | 'ss' = 'mj', ws?: number[] | 'angle'): this {
    const a = Math.max(t0, this.t);
    let w: number[] | undefined;
    if (ws === 'angle') {
      const prev = this.moves.length ? this.moves[this.moves.length - 1].keys.slice(-1)[0] : this.first;
      w = keys.map((k, i) => handChord(this.side, i ? keys[i - 1] : prev, k));
    } else if (ws && ws.length === keys.length) {
      const f = (x: number) => (prof === 'mj' ? mj(x) : ss(x));
      const sh = ws.map((x) => f((x - a) / dur));
      w = sh.map((x, i) => Math.max(1e-3, x - (i ? sh[i - 1] : 0)));
    }
    this.moves.push({ t0: a, t1: a + dur, keys, prof, ...(w ? { ws: w } : {}) });
    this.t = a + dur;
    return this;
  }
  /** The time the line passes `key` (ms), or NaN. */
  passTime(key: DirKey): number {
    for (const m of this.moves) {
      const i = m.keys.indexOf(key);
      if (i < 0) continue;
      const ws = m.ws ?? m.keys.map(() => 1);
      const tot = ws.reduce((x, y) => x + y, 0);
      const share = ws.slice(0, i + 1).reduce((x, y) => x + y, 0) / tot;
      let lo = 0, hi = 1;
      for (let it = 0; it < 40; it++) { const mid = (lo + hi) / 2; if ((m.prof === 'mj' ? mj(mid) : ss(mid)) < share) lo = mid; else hi = mid; }
      return m.t0 + (m.t1 - m.t0) * (lo + hi) / 2;
    }
    return NaN;
  }
  private uf(k: DirKey, g: FkResult): { u: Vector3; f: Vector3 } {
    const qi = g.rot.chest.clone().invert();
    const loc = (v: Vector3) => (k.world ? v.clone().applyQuaternion(qi) : v.clone()).normalize();
    const u = loc(k.u);
    return { u, f: k.f ? loc(k.f) : straightFore(this.side, u, k.flex ?? 6, k.tw ?? 0.45) };
  }
  /** The pose at t (chest frame), given the armless body's FK at t (for the world keys). */
  at(t: number, g: FkResult): DirPose {
    if (this.before && (!this.moves.length || t < this.moves[0].t0)) {
      const b = this.before(t, g);
      if (!this.moves.length || t < this.moves[0].t0) return b;
    }
    let prev: DirKey = this.first;
    for (let mi = 0; mi < this.moves.length; mi++) {
      const m = this.moves[mi];
      if (t < m.t0) break;
      if (t > m.t1) { prev = m.keys[m.keys.length - 1]; continue; }
      const pts = [prev, ...m.keys].map((k) => this.uf(k, g));
      // (a move that starts from the arm's running swing: its first point is that pose at the move's start)
      if (mi === 0 && this.before) { const b = this.before(m.t0, g); pts[0] = { u: b.u.clone(), f: b.f!.clone() }; }
      const ws = m.ws ?? m.keys.map(() => 1);
      const tot = ws.reduce((x, y) => x + y, 0);
      const x = (t - m.t0) / Math.max(1, m.t1 - m.t0);
      let v = (m.prof === 'mj' ? mj(x) : ss(x)) * tot;
      let i = 0;
      while (i < ws.length - 1 && v > ws[i]) { v -= ws[i]; i++; }
      const u = clamp01(v / ws[i]);
      const n = pts.length;
      // a C1 Hermite in the path's parameter: tangents from the neighbours (none at the move's ends)
      const tan = (j: number, c: 'u' | 'f'): Vector3 => {
        if (j <= 0 || j >= n - 1) return V(0, 0, 0);
        const a = pts[j + 1][c].clone().sub(pts[j][c]).divideScalar(ws[j]);
        const b = pts[j][c].clone().sub(pts[j - 1][c]).divideScalar(ws[j - 1]);
        return a.add(b).multiplyScalar(0.5);
      };
      const herm = (c: 'u' | 'f') => {
        const h = ws[i], u2 = u * u, u3 = u2 * u;
        return pts[i][c].clone().multiplyScalar(2 * u3 - 3 * u2 + 1).addScaledVector(tan(i, c), (u3 - 2 * u2 + u) * h).addScaledVector(pts[i + 1][c], -2 * u3 + 3 * u2).addScaledVector(tan(i + 1, c), (u3 - u2) * h).normalize();
      };
      return { u: herm('u'), f: herm('f') };
    }
    const e = this.uf(prev, g);
    return { u: e.u, f: e.f };
  }
}

/** The ball's centre on the palm (its normal out of the palm), as the serve's toss hand (swing.ts). */
function palmBall(g: FkResult, s: 'l' | 'r', r: number): Vector3 {
  const o = handPoint(g, s, [0, 0, 0]);
  const n = handPoint(g, s, [1, 0, 0]).sub(o).normalize();
  return handPoint(g, s, PALM_PT).addScaledVector(n, r + 0.004);
}

/** The stick's blade (world) from the top hand's FK: the heel, the blade's direction (toward the toe) and its middle (props.ts SWING_HAND.stick, stickBladeLocal). */
export function bladeOf(g: FkResult, top: 'l' | 'r'): { heel: Vector3; dir: Vector3; mid: Vector3; grip: Vector3; d: Vector3 } {
  // (the stick as props.ts draws it: swingPlacement's frame in the top hand, the shaft on its +Y, the blade off the heel)
  const H = SWING_HAND.stick;
  const P = swingPlacement({ object: 'stick', kind: 'swing', side: top, t0: 0, t1: -1 }, 0, g);
  const d = new Vector3(0, 1, 0).applyQuaternion(P.quat);
  const dir = new Vector3(...stickBladeLocal(top)).applyQuaternion(P.quat);
  const heel = P.pos.clone().addScaledVector(d, H.head);
  return { heel, dir, mid: heel.clone().addScaledVector(dir, H.blade.mid), grip: P.pos.clone(), d };
}

/** The sport's program (swing.ts swingRoutine). */
export function sportProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  return spec.kind === 'slapshot' ? slapProg(spec, R, restF) : spec.kind === 'spike' ? spikeProg(spec, R, restF) : cricketProg(spec, R, restF);
}

// ---------- the hockey slapshot ----------
function slapProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const S = SPORT.slap;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd: 'l' | 'r' = d === 'l' ? 'r' : 'l';
  const waggle = lerp(S.waggle[0], S.waggle[1], R());
  const B0 = S.setup + waggle;
  const top = B0 + S.back, D0 = top + S.pause;
  const iceT = D0 + 236, contactT = D0 + 262;
  const finishT = D0 + S.hands[1];
  const hold = lerp(S.hold[0], S.hold[1], R());
  const total = finishT + hold + S.relax + 300;
  const P = newProg(restF, total);
  P.object = 'stick';
  P.butt = nd;
  P.yaw0 = k * 12;
  P.sole = S.sole;
  P.skates = true;
  // the stance: side-on to the goal (+X for a right shot), the skates ~0.72 m apart, the front one turned toward it
  P.feet[nd].step(80, 460, k * 0.34, 0.02, k * 16, 0.05);
  P.feet[d].step(360, 760, -k * 0.34, -0.02, -k * 4, 0.05);
  // the weight onto the front skate through the shot; the back skate's heel up, its blade turned, the toe on the ice
  // (the back leg drives and extends: its skate kicks up off the ice and comes back down in toward the front one, turned)
  P.feet[d].step(contactT - 30, contactT + 230, -k * 0.27, 0.0, k * 6, 0.05);
  P.feet[d].heel.to(contactT - 40, finishT, 12, 'mj');
  {
    const r0 = finishT + hold + 60, r1 = r0 + 420;
    P.feet[d].step(r0, r1, -k * 0.2, 0.02, k * 10, 0.04);
    P.feet[d].heel.to(r0, r1, 0);
    P.feet[d].pivot.to(r0, r1, 0);
  }
  const pv = P.pelvis, tr = P.trunk;
  pv.pitch.to(150, S.setup, 30).to(contactT, finishT + 100, 20, 'mj').to(finishT + hold, finishT + hold + S.relax, 6);
  pv.drop.to(150, S.setup, 0.14).to(B0, top, 0.12).to(D0, contactT, 0.16, 'mj').to(finishT, finishT + 200, 0.12).to(finishT + hold, finishT + hold + S.relax, 0.06);
  pv.dz.to(150, S.setup, -0.05);
  // the weight: over the back skate at the top, onto the front one through the shot
  pv.dx.to(B0, top, -k * 0.06).to(D0, D0 + 280, k * 0.07, 'mj').to(finishT - 80, finishT + 120, k * 0.08).to(finishT + hold, finishT + hold + S.relax, 0);
  pv.yaw.to(B0, top + 40, -k * 16).to(D0 + S.pelvis[0], D0 + S.pelvis[1], k * 46, 'mj').to(finishT + hold, finishT + hold + S.relax, k * 20);
  tr.yaw.to(B0 + 40, top, -k * 72).to(D0 + S.chest[0], D0 + S.chest[1], k * 70, 'mj').to(finishT + hold, finishT + hold + S.relax, k * 25);
  tr.pitch.to(150, S.setup, 18).to(B0, top, 8).to(D0, contactT, 24, 'mj').to(finishT + hold, finishT + hold + S.relax, 4);
  tr.roll.to(150, S.setup, k * 10).to(B0, top, -k * 6).to(D0, contactT, k * 14, 'mj').to(contactT + 60, finishT + 150, k * 4).to(finishT + hold, finishT + hold + S.relax, 0);
  // the puck on the ice ahead of the stance, off the front foot; the goal 10 m toward the target
  const puck0 = V(k * 0.12, S.puck.y, 0.98);
  let puckAt: ((t: number) => Vector3) | undefined;
  P.look = (t) => (t < contactT + 90 || !puckAt ? puck0.clone() : puckAt(t));
  P.lookW.to(0, S.setup, 0.92).to(contactT + 100, contactT + 400, 0.8);
  const Lh = SWING_HAND.stick.head + SWING_HAND.stick.blade.mid * Math.cos((SWING_HAND.stick.blade.lie * Math.PI) / 180);
  const aim = (p: Vector3, tgt: Vector3) => tgt.clone().sub(p).normalize();
  // the top (butt) hand's keys: the grip and the shaft's direction (top -> heel)
  const addrP = M(V(0.0, 0.74, 0.22));
  /** The shaft from a top-hand grip at p heading (hx, hz) on the ground, tipped down so the heel is on the ice (+ lift m). */
  const onIce = (p: Vector3, hx: number, hz: number, lift = 0) => {
    const sn = Math.min(0.95, Math.max(0.1, (p.y - lift - 0.01) / SWING_HAND.stick.head));
    const h = M(V(hx, 0, hz)).normalize().multiplyScalar(Math.sqrt(1 - sn * sn));
    return h.add(V(0, -sn, 0)).normalize();
  };
  const addr = imp('stance', addrP, onIce(addrP, -0.1, 1), M(V(-1, 0, 0)), 40, 'address');
  addr.cone = 8;
  const addrB = imp('stance', addrP.clone().add(M(V(-0.04, 0.02, 0))), onIce(addrP, -0.3, 1, 0.03), M(V(-1, 0, 0)), 40, 'waggle');
  addrB.cone = 8;
  const take = imp('stance', M(V(-0.28, 1.0, 0.3)), M(V(-0.92, 0.2, 0.32)), M(V(-0.15, 0.1, -1)), 60, 'takeaway');
  const topK = imp('stance', M(V(-0.3, 1.22, 0.2)), M(V(-0.55, 0.78, -0.3)), M(V(-0.5, -0.4, -0.75)), 80, 'top');
  topK.cone = 30;
  const down = imp('stance', M(V(-0.2, 0.98, 0.36)), M(V(-0.8, 0.5, 0.3)), M(V(-0.25, 0.15, -1)), 60, 'downswing');
  const iceP = M(V(-0.1, 0.79, 0.28));
  const iceK = imp('stance', iceP, onIce(iceP, -0.2, 1), M(V(-1, 0, 0)), 30, 'ice');
  iceK.cone = 8;
  iceK.through = true;
  const hitP = M(V(0.1, 0.8, 0.28));
  const hit = imp('stance', hitP, onIce(hitP, -0.05, 1, 0.02), M(V(-1, 0, 0)), 30, 'contact');
  hit.through = true;
  hit.cone = 8;
  const fol = imp('stance', M(V(0.38, 0.84, 0.36)), M(V(0.84, -0.48, 0.22)), M(V(0.2, -0.2, -1)), 60, 'follow-through');
  const fin = imp('stance', M(V(0.46, 0.88, 0.32)), M(V(0.88, -0.42, 0.18)), M(V(0.25, -0.2, -1)), 60, 'finish');
  const relax = imp('stance', M(V(0.12, 0.9, 0.3)), aim(M(V(0.12, 0.9, 0.3)), M(V(0.45, 0.02, 1.0))), M(V(-1, 0, 0)), 60, 'relax');
  relax.cone = 40;
  void Lh;
  const L0 = P.lines[nd];
  L0.start(hangKey(nd, 0.1)).hold(150).move(150, S.setup - 150, [addr], 'ss');
  L0.move(S.setup + 40, waggle * 0.45, [addrB], 'ss').move(S.setup + 40 + waggle * 0.5, waggle * 0.45, [addr], 'ss');
  L0.move(B0, S.back, [take, topK], 'ss', [0.45, 0.55]);
  L0.move(D0 + S.hands[0], S.hands[1] - S.hands[0], [down, iceK, hit, fol, fin], 'mj', [D0 + 170, iceT, contactT, D0 + 340, finishT]);
  L0.move(finishT + hold, S.relax, [relax], 'ss');
  P.lines[d].start(hangKey(d, 0.1)).hold(150).move(150, S.setup - 320, [hangKey(d, 0.2)], 'ss');
  // (the bottom hand a little up the shaft at the address, sliding down it for the shot, back up as it relaxes)
  const g0 = SWING_HAND.stick.gap - 0.12;
  P.grips.push({ t0: S.setup - 220, t1: total + 1000, gap: g0, fade: 300, slide: [[B0 + 60, top - 60, SWING_HAND.stick.gap], [finishT + hold, finishT + hold + S.relax, g0]] });
  P.strokes.push({ kind: 'slapshot', t: contactT, t0: D0, t1: finishT });
  P.fast.push([D0 - 20, finishT + 60]);
  P.scenery = [{ kind: 'hockey_goal', x: k * S.goal, z: 1.0, yaw: k * 90 }];
  P.extras = (fkAt) => {
    const r = S.puck.r;
    // the puck where the blade's middle meets the ice at contact; off toward the goal's middle, into its net
    const Bc = bladeOf(fkAt(contactT), nd);
    const C = V(Bc.mid.x, S.puck.y, Bc.mid.z);
    const goal = V(k * (S.goal + 0.6), 0.45, 1.0);
    const dir = goal.clone().sub(C).normalize();
    const v = dir.multiplyScalar(S.puck.v);
    const tNet = (goal.clone().sub(C).length() / S.puck.v) * 1000;
    const at = (t: number) => {
      if (t <= contactT) return C.clone();
      const tt = Math.min(t - contactT, tNet) / 1000;
      const p = C.clone().addScaledVector(v, tt);
      // (in the net it drops to the ice)
      if (t - contactT > tNet) p.y = Math.max(S.puck.y, p.y - 2 * ((t - contactT - tNet) / 1000));
      return p;
    };
    puckAt = at;
    return [{ object: 'ball', kind: 'ball', side: nd, t0: 0, t1: -1, ball: { type: 'puck', r, path: pathOf(0, total + 1500, at, [contactT]) } }];
  };
  return P;
}

// ---------- the volleyball spike ----------
function spikeProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const S = SPORT.spike;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd: 'l' | 'r' = d === 'l' ? 'r' : 'l';
  const t0 = S.ready + Math.round(R() * 120);
  const v0 = lerp(S.v0[0], S.v0[1], R());
  const sp = 0.94 + 0.12 * R();
  // the approach: the non-hitting foot first (left for a right-hander), the long penultimate step, the quick close
  const st = S.steps.map(([a, b]) => [t0 + a, t0 + b] as [number, number]);
  const plant = st[2][1];
  const tk = plant + S.push;
  const tAir = (2 * v0) / G * 1000;
  const tl = tk + tAir;
  const apex = tk + tAir / 2;
  const contactT = apex - 25;
  const total = tl + 1300;
  const P = newProg(restF, total);
  P.yaw0 = 0;
  const F = P.feet;
  const z1 = 0.56 * sp, z2 = 1.6 * sp, z3 = 1.78 * sp;
  F[nd].step(st[0][0], st[0][1], k * 0.13, z1, k * 4, 0.08, true);
  F[d].step(st[1][0], st[1][1], -k * 0.14, z2, -k * 18, 0.12, true);
  F[nd].step(st[2][0], st[2][1], k * 0.2, z3, -k * 12, 0.08, true);
  // the flight: both feet leave together and land together, a little ahead
  const vf = S.drift;
  const zl = z3 + 0.1 + vf * (tAir / 1000);
  F[nd].step(tk, tl, k * 0.17, zl + 0.04, -k * 4, 0.06, true);
  F[d].step(tk, tl, -k * 0.16, zl - 0.06, -k * 10, 0.06, true);
  // (after the landing: a small step to settle)
  F[d].step(tl + 450, tl + 800, -k * 0.13, zl + 0.08, -k * 4, 0.04);
  for (const s of ['l', 'r'] as const) {
    // the push off the balls of the feet, pointed toes in the air, the toes first at the landing then the heels down
    F[s].heel.to(st[2][1] - (s === nd ? 0 : 60), tk, 38, 'mj').to(tk + 80, tl - 100, 22).to(tl - 60, tl, 16).to(tl + 30, tl + 130, 0);
  }
  F[d].heel.to(st[1][0] - 60, st[1][0] + 20, 24).to(st[1][1] - 90, st[1][1] - 20, 0);
  F[nd].heel.to(st[0][0] - 50, st[0][0] + 20, 18).to(st[0][1] - 80, st[0][1] - 20, 0).to(st[2][0] - 60, st[2][0] + 10, 26).to(st[2][1] - 80, st[2][1] - 20, 0);
  // the body's path: accelerating to ~3.6 m/s on the penultimate step, braking on the plant, ~0.75 m/s through the air
  const zTk = z3 + 0.1;
  const zAt = hermite([[0, 0, 0], [t0, 0, 0], [st[0][1], z1 * 0.55, 1.9 * sp], [st[1][1], z2 - 0.2, 3.6 * sp], [plant, z3 - 0.16, 1.6], [tk, zTk, vf], [tl, zl, vf], [tl + 260, zl + 0.1, 0], [total, zl + 0.12, 0]]);
  const xAt = hermite([[0, 0, 0], [st[1][1], -k * 0.02, 0], [tk, k * 0.01, 0], [total, 0, 0]]);
  P.rootXZ = (t) => ({ x: xAt(t), z: zAt(t) });
  // the height: lower through the approach, the deep plant, the push to the take-off at v0, the flight, the landing on bent knees
  const yk = 0.05, low = -(v0 * (S.push / 1000)) / 2 + yk;
  const yIn = hermite([[0, 0, 0], [t0, -0.01, 0], [st[0][1], -0.05, 0], [st[1][1], -0.1, -0.3], [plant, low, 0], [tk, yk, v0]]);
  const yOut = hermite([[tl, yk, -v0], [tl + 210, -0.24, 0], [tl + 760, -0.05, 0], [total, -0.02, 0]]);
  const fly = (t: number) => (t <= tk ? yIn(t) : t < tl ? yk + v0 * ((t - tk) / 1000) - 0.5 * G * ((t - tk) / 1000) ** 2 : yOut(t));
  P.fly = fly;
  P.feetFly = (t) => (t > tk && t < tl ? Math.max(0, fly(t) - yk) : 0);
  P.air.push([Math.round(tk), Math.round(tl)]);
  const pv = P.pelvis, tr = P.trunk;
  // the trunk: leaning into the approach, upright then arched as the arm draws back, the jack-knife through the hit
  pv.pitch.to(t0, st[1][1], 14).to(plant, tk, 8).to(tk + 60, contactT - 120, -6).to(contactT - 120, contactT + 110, 16, 'mj').to(tl, tl + 250, 18).to(tl + 450, total - 100, 4);
  tr.pitch.to(t0, st[1][1], 18).to(plant, tk, 10).to(tk + 60, contactT - 120, -16).to(contactT - 120, contactT + 110, 26, 'mj').to(tl, tl + 250, 20).to(tl + 450, total - 100, 2);
  // the hitting side turned back as it loads (the body opens to the right for a right-hander), then through the hit
  pv.yaw.to(st[1][0], plant, -k * 14).to(tk, contactT - 120, -k * 20).to(contactT - 120, contactT + 110, k * 16, 'mj').to(tl + 200, total - 200, 0);
  tr.yaw.to(st[1][0], plant, -k * 18).to(tk, contactT - 120, -k * 38).to(contactT - 120, contactT + 110, k * 26, 'mj').to(tl + 200, total - 200, 0);
  tr.roll.to(tk, contactT - 120, -k * 10).to(contactT - 120, contactT + 110, k * 8, 'mj').to(tl + 200, total - 200, 0);
  // the arms (chest frame; a right-hander's, mirrored for a left-hander)
  const hang = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.08 : -0.08, -1, 0.06)), f: M(V(s === nd ? 0.06 : -0.06, -0.9, 0.42)) });
  const swingF = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.12 : -0.12, -0.85, 0.5)), f: M(V(s === nd ? 0.1 : -0.1, -0.6, 0.8)) });
  const back = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.34 : -0.34, -0.48, -0.81)), f: M(V(s === nd ? 0.3 : -0.3, -0.62, -0.72)) });
  const low2 = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.1 : -0.1, -0.99, 0.05)), f: M(V(s === nd ? 0.1 : -0.1, -0.9, 0.42)) });
  const fwdUp = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.14 : -0.14, 0.2, 0.97)), f: M(V(s === nd ? 0.1 : -0.1, 0.45, 0.89)) });
  const up = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.2 : -0.2, 0.93, 0.3)), f: M(V(s === nd ? 0.16 : -0.16, 0.97, 0.18)) });
  const bow: DirKey = { u: M(V(-0.75, 0.45, -0.48)), f: M(V(0.5, 0.45, -0.74)), label: 'bow' };
  const point: DirKey = { u: M(V(0.25, 0.9, 0.36)), f: M(V(0.2, 0.92, 0.34)), label: 'point' };
  const hitK: DirKey = { u: M(V(-0.18, 0.92, 0.35)), f: M(V(-0.12, 0.86, 0.5)), label: 'contact' };
  const fol1: DirKey = { u: M(V(0, -0.45, 0.89)), f: M(V(0.1, -0.55, 0.83)), label: 'follow' };
  const fol2: DirKey = { u: M(V(0.18, -0.82, 0.55)), f: M(V(0.42, -0.72, 0.55)), label: 'across' };
  const tuck: DirKey = { u: M(V(0.12, -0.72, 0.68)), f: M(V(-0.5, -0.15, 0.85)), label: 'tuck' };
  const land = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.25 : -0.25, -0.7, 0.66)), f: M(V(s === nd ? 0.2 : -0.2, -0.35, 0.92)) });
  const A: Record<'l' | 'r', DirLine> = { l: new DirLine('l', hang('l')), r: new DirLine('r', hang('r')) };
  for (const s of ['l', 'r'] as const) {
    A[s].move(st[0][0], st[0][1] - st[0][0], [swingF(s)], 'ss');
    // the double-arm swing: back on the penultimate step, down and up through the take-off
    A[s].move(st[1][0], st[2][0] + 60 - st[1][0], [back(s)], 'ss');
  }
  // in the air: the hitting arm swings on up and draws back like a bow, the other arm up to point at the ball; the
  // whip (contact at its middle, its fastest), the follow-through down across the body
  const whip = [hitK, fol1, fol2];
  const tW = sweepStart(d, bow, whip, 0, contactT, S.whip);
  A[nd].move(st[2][0] + 70, tk + 70 - (st[2][0] + 70), [low2(nd), fwdUp(nd), up(nd)], 'mj', [plant - 40, tk - 20, tk + 70]);
  A[d].move(st[2][0] + 70, tW - 20 - (st[2][0] + 70), [low2(d), fwdUp(d), bow], 'mj', 'angle');
  A[d].move(tW, S.whip, whip, 'mj', 'angle');
  A[d].move(tl + 250, 650, [hang(d)], 'ss');
  A[nd].move(tk + 80, contactT - 60 - (tk + 80), [point], 'ss');
  A[nd].move(contactT - 70, 230, [tuck], 'ss');
  A[nd].move(tl - 120, 300, [land(nd)], 'ss').move(tl + 350, 650, [hang(nd)], 'ss');
  P.dirArms = { l: (t, g) => A.l.at(t, g), r: (t, g) => A.r.at(t, g) };
  P.strokes.push({ kind: 'spike', t: contactT, t0: Math.round(tW), t1: Math.round(tW + S.whip) });
  P.fast.push([st[0][0] - 40, tl + 320]);
  P.limits = SPORT.limits.spike;
  const zc = zAt(contactT);
  P.scenery = [{ kind: 'volleyball_net', x: 0, z: zc + S.net, yaw: 0 }];
  let ballAt: ((t: number) => Vector3) | undefined;
  P.look = (t) => (ballAt ? ballAt(Math.min(t, contactT + 120)) : V(0, 2.6, zc + 1));
  P.lookW.to(0, 500, 0.95);
  P.extras = (fkAt) => {
    const r = 0.105;
    // the contact: the ball just ahead of the palm along the hand's motion (in front of the hitting shoulder)
    const g = fkAt(contactT);
    const hp = (t: number) => handPoint(fkAt(t), d, PALM_PT);
    const vh = hp(contactT + 6).sub(hp(contactT - 6)).normalize();
    const C = handPoint(g, d, PALM_PT).addScaledVector(vh, r + 0.01);
    // the set: from the setter (to the hitter's right, at the net) high to the contact point
    const Sp = V(-k * 2.6, 2.25, zc + S.net - 0.4);
    const T = S.setMs / 1000;
    const vs = C.clone().sub(Sp).divideScalar(T).add(V(0, 0.5 * G * T, 0));
    const tS = contactT - S.setMs;
    // the spike: driven down over the net into the far court
    const tgt = V(-k * 0.6, r, zc + S.tgt);
    const vo = tgt.clone().sub(C).normalize().multiplyScalar(S.out);
    // (before it: the pass from the back court up to the setter, already in the air as the clip starts)
    const P0 = V(-k * 1.2, 0.9, zc - 4.5), T0 = 1.4;
    const v0p = Sp.clone().sub(P0).divideScalar(T0).add(V(0, 0.5 * G * T0, 0));
    const at = (t: number): Vector3 => {
      if (t < tS) { const u = Math.max(0, T0 - (tS - t) / 1000); return P0.clone().addScaledVector(v0p, u).add(V(0, -0.5 * G * u * u, 0)); }
      if (t <= contactT) { const u = Math.max(0, t - tS) / 1000; return Sp.clone().addScaledVector(vs, u).add(V(0, -0.5 * G * u * u, 0)); }
      return flight(C, vo, (t - contactT) / 1000, r, 0.6).p;
    };
    ballAt = at;
    return [{ object: 'ball', kind: 'ball', side: d, t0: 0, t1: -1, ball: { type: 'volleyball', r, path: pathOf(0, total + 1200, at, [tS, contactT]) } }];
  };
  return P;
}

// ---------- the cricket delivery ----------
function cricketProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const C = SPORT.cricket;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd: 'l' | 'r' = d === 'l' ? 'r' : 'l';
  const N = C.strides[0] + Math.floor(R() * (C.strides[1] - C.strides[0] + 1));
  const vmax = lerp(C.v[0], C.v[1], R());
  // the run-up's footfalls (mid-stance times and spots): the steps lengthen and quicken to vmax; the last is the
  // non-bowling foot (the bound's take-off: the left foot for a right-arm bowler)
  const tStart = 450;
  const falls: { t: number; z: number; s: 'l' | 'r'; ts: number; v: number }[] = [];
  {
    let t = tStart + 260, z = 0.32;
    for (let i = 0; i < N; i++) {
      const x = N > 1 ? i / (N - 1) : 1;
      const v = lerp(1.9, vmax, Math.pow(x, 0.7));
      const per = lerp(0.36, 0.3, x);
      if (i) { t += per * 1000; z += v * per; }
      falls.push({ t, z, s: (N - 1 - i) % 2 === 0 ? nd : d, ts: lerp(260, 165, x), v });
    }
  }
  const last = falls[N - 1];
  const tb0 = last.t + last.ts / 2;
  const tB = tb0 + C.bound, tF = tB + C.delivery, tR = tF + C.release;
  const vB = vmax * 0.92;
  const zB = last.z + vmax * 0.07 + vB * (C.bound / 1000) + 0.18;
  const zF = zB + 1.18;
  const crease = zF + 0.16;
  const total = tR + 2100;
  const P = newProg(restF, total);
  P.yaw0 = 0;
  P.rootShare = 0.75;
  const F = P.feet;
  // the run-up: each foot swings from its last stance to its next on a half-cosine, the heel peeling off before it
  const lastSpot: Record<'l' | 'r', { t: number }> = { l: { t: 0 }, r: { t: 0 } };
  const lat = (s: 'l' | 'r') => (s === 'l' ? 0.09 : -0.09);
  for (const f of falls) {
    const s = f.s;
    const a = lastSpot[s].t ? lastSpot[s].t : tStart + (s === falls[0].s ? 0 : 60);
    const b = f.t - f.ts / 2;
    F[s].step(a, b, lat(s), f.z, 0, lerp(0.07, 0.2, f.v / vmax), true);
    if (lastSpot[s].t) F[s].heel.to(a - 70, a, 30, 'mj').to(a + 80, b - 60, 12).to(b - 50, b, 0);
    lastSpot[s].t = f.t + f.ts / 2;
  }
  // the bound: off the non-bowling foot; the bowling-side (back) foot lands side-on along the crease, the front foot braced toward the batter
  F[d].step(lastSpot[d].t, tB, -k * 0.04, zB, -k * 80, 0.22, true);
  F[d].heel.to(lastSpot[d].t - 70, lastSpot[d].t, 30, 'mj').to(lastSpot[d].t + 80, tB - 70, 10).to(tB - 50, tB, 0);
  F[nd].step(tb0, tF, k * 0.06, zF, -k * 28, 0.24, true);
  F[nd].heel.to(tb0 - 70, tb0, 34, 'mj').to(tb0 + 80, tF - 70, 8).to(tF - 50, tF, 0);
  // (the back foot's heel up and the foot turning as the hips drive through)
  F[d].heel.to(tB + 60, tR, 34, 'mj');
  F[d].pivot.to(tB + 80, tR + 60, k * 50, 'mj');
  // the follow-through: running on, slowing, veering off the pitch to the off side
  const fo: [number, number, 'l' | 'r', number, number, number][] = [
    [tR + 40, tR + 380, d, k * 0.2, zF + 0.95, k * 20],
    [tR + 330, tR + 700, nd, k * 0.5, zF + 1.65, k * 30],
    [tR + 640, tR + 1060, d, k * 0.72, zF + 2.1, k * 34],
    [tR + 1000, tR + 1400, nd, k * 0.95, zF + 2.3, k * 36],
  ];
  for (const [a, b, s, x, z, yaw] of fo) {
    F[s].step(a, b, x, z, yaw, 0.1, true);
    F[s].heel.to(b - 60, b, 0);
    if (s === d) F[s].pivot.to(a, a + 120, 0);
  }
  F[nd].heel.to(tR + 230, tR + 330, 26, 'mj');
  // the body's path: the run-up's speed, carried through the bound, braked on the front leg, the run-on slowing
  const zKeys: [number, number, number][] = [[0, 0, 0], [tStart, 0, 0]];
  for (const f of falls) zKeys.push([f.t, f.z, f.v]);
  zKeys.push([tb0, last.z + vmax * (last.ts / 2000), vmax], [tB, zB - 0.12, vB], [tF, zF - 0.62, vB * 0.62], [tR, zF - 0.4, 2.8], [tR + 400, zF + 0.55, 2.0], [tR + 1050, zF + 1.6, 1.0], [tR + 1600, zF + 2.0, 0], [total, zF + 2.05, 0]);
  const zAt = hermite(zKeys);
  const xAt = hermite([[0, 0, 0], [tB, 0, 0], [tR, k * 0.06, 0.4], [tR + 1100, k * 0.62, 0.5], [tR + 1600, k * 0.78, 0], [total, k * 0.8, 0]]);
  P.rootXZ = (t) => ({ x: xAt(t), z: zAt(t) });
  // the height: a run's bob (low at mid-stance), the bound's flight, the landing, the long delivery stride, the brace
  const yKeys: [number, number, number][] = [[0, 0, 0], [tStart, -0.01, 0]];
  for (let i = 0; i < N; i++) {
    const f = falls[i];
    yKeys.push([f.t, -0.07 - 0.02 * (f.v / vmax), 0]);
    if (i + 1 < N) yKeys.push([(f.t + falls[i + 1].t) / 2, -0.03, 0]);
  }
  const vUp = (G * C.bound) / 2000;
  const yb0 = -0.03;
  yKeys.push([tb0, yb0, vUp]);
  const yIn = hermite(yKeys);
  const yOut = hermite([[tB, yb0, -vUp], [tB + 120, -0.1, 0], [tF, -0.14, 0], [tR + 60, -0.1, 0], [tR + 260, -0.12, 0], [tR + 700, -0.06, 0], [tR + 1400, -0.03, 0], [total, -0.01, 0]]);
  const fly = (t: number) => (t <= tb0 ? yIn(t) : t < tB ? yb0 + vUp * ((t - tb0) / 1000) - 0.5 * G * ((t - tb0) / 1000) ** 2 : yOut(t));
  P.fly = fly;
  P.feetFly = (t) => (t > tb0 && t < tB ? Math.max(0, fly(t) - yb0) * 0.6 : 0);
  // the turns: square on in the run-up, side-on through the bound (the hips -65, the shoulders -100: the back foot along
  // the crease), the hips then the shoulders driving round to face the batter and past it in the follow-through
  const pv = P.pelvis, tr = P.trunk;
  pv.yaw.to(tb0 - 60, tB - 20, -k * 62).to(tF - 60, tR + 40, k * 4, 'mj').to(tR + 40, tR + 380, k * 32, 'mj').to(tR + 700, total - 200, k * 25);
  tr.yaw.to(tb0 - 40, tB, -k * 100).to(tF - 20, tR + 70, -k * 30, 'mj').to(tR + 70, tR + 360, k * 40, 'mj').to(tR + 700, total - 200, k * 25);
  pv.pitch.to(tStart, falls[Math.min(2, N - 1)].t, 10).to(tB - 100, tB, 2).to(tF, tR + 100, 14, 'mj').to(tR + 100, tR + 400, 22).to(tR + 900, total - 200, 6);
  tr.pitch.to(tStart, falls[Math.min(2, N - 1)].t, 14).to(tb0, tB, -10).to(tB, tR - 20, -4, 'mj').to(tR - 20, tR + 300, 34, 'mj').to(tR + 800, total - 200, 6);
  // the side bend away from the bowling arm at the release (the arm over the top), then back
  tr.roll.to(tB, tF, k * 4).to(tF, tR, -k * 26, 'mj').to(tR + 60, tR + 400, -k * 8).to(tR + 800, total - 200, 0);
  // the arms: the running swing (each arm with the opposite leg), then the delivery's keys
  const amp = (t: number) => lerp(22, 38, clamp01((t - tStart) / Math.max(1, last.t - tStart)));
  const phaseOf = (s: 'l' | 'r', t: number) => {
    // +1 at the opposite foot's footfall (the arm forward), -1 at its own
    let a = 0, b = 0, va = 0, vb = 0;
    let found = false;
    for (let i = 0; i < falls.length; i++) {
      if (falls[i].t >= t) { b = falls[i].t; vb = falls[i].s === s ? -1 : 1; a = i ? falls[i - 1].t : tStart; va = i ? (falls[i - 1].s === s ? -1 : 1) : 0; found = true; break; }
    }
    if (!found) return falls[N - 1].s === s ? -1 : 1;
    return lerp(va, vb, ss((t - a) / Math.max(1, b - a)));
  };
  const runArm = (s: 'l' | 'r') => (t: number): DirPose => {
    const a = phaseOf(s, t) * amp(t) * DEG;
    const x = s === 'l' ? 0.12 : -0.12;
    const u = V(x, -Math.cos(a), Math.sin(a)).normalize();
    const fo2 = V(x * 0.5, Math.sin(a + 0.15) * 0.8 + 0.1, Math.cos(a)).normalize();
    return { u, f: fo2 };
  };
  // the bowling arm (straight through the delivery: flex 6 deg, its twist inside the feasible range)
  const chin: DirKey = { u: M(V(-0.2, -0.62, 0.76)), f: M(V(0.5, 0.62, 0.6)), label: 'gather' };
  const cock: DirKey = { u: M(V(-0.12, -0.72, -0.68)), flex: 8, tw: 0.4, world: true, label: 'cocked' };
  const backUp: DirKey = { u: M(V(-0.12, 0.3, -0.95)), flex: 6, tw: 0.4, world: true, label: 'back' };
  const relK: DirKey = { u: M(V(0.02, 0.99, 0.13)), flex: 6, tw: 0.4, world: true, label: 'release' };
  const fwd: DirKey = { u: M(V(0.25, 0.1, 0.96)), flex: 8, tw: 0.4, world: true, label: 'down' };
  const across: DirKey = { u: M(V(0.5, -0.72, 0.48)), f: M(V(0.6, -0.45, 0.66)), world: true, label: 'across' };
  const relax = (s: 'l' | 'r'): DirKey => ({ u: M(V(s === nd ? 0.1 : -0.1, -0.98, 0.15)), f: M(V(s === nd ? 0.08 : -0.08, -0.85, 0.5)) });
  const Ad = new DirLine(d, chin, runArm(d));
  // (the gather: the hand by the chin early in the bound, then dropping down and back by the back foot's landing; the
  // circle over the top one even minimum-jerk sweep, the release at its fastest, at the top)
  const sweep = [backUp, relK, fwd, across];
  const tS = sweepStart(d, cock, sweep, 1, tR, C.sweep);
  Ad.move(tb0 - 120, 200, [chin], 'ss');
  Ad.move(tb0 + 110, tS - (tb0 + 110), [cock], 'ss');
  Ad.move(tS, C.sweep, sweep, 'mj', 'angle');
  Ad.move(tS + C.sweep + 180, 700, [relax(d)], 'ss');
  // the front arm: high toward the batter in the bound, pulled down and in through the release
  const frontUp: DirKey = { u: M(V(0.45, 0.85, 0.28)), f: M(V(0.5, 0.82, 0.25)), label: 'front up' };
  const frontPull: DirKey = { u: M(V(0.42, -0.62, -0.66)), f: M(V(0.1, -0.3, 0.95)), label: 'pull' };
  const Af = new DirLine(nd, frontUp, runArm(nd));
  Af.move(tb0 - 200, C.bound + 120, [frontUp], 'ss');
  Af.move(tF - 120, 400, [frontPull], 'mj');
  Af.move(tR + 500, 800, [relax(nd)], 'ss');
  P.dirArms = { [d]: (t: number, g: FkResult) => Ad.at(t, g), [nd]: (t: number, g: FkResult) => Af.at(t, g) } as Prog['dirArms'];
  P.strokes.push({ kind: 'bowl', t: tR, t0: tB, t1: Math.round(tS + C.sweep) });
  P.fast.push([tStart, tR + 1450]);
  P.limits = SPORT.limits.run;
  const Pp = SPORT_PROPS.pitch;
  P.scenery = [{ kind: 'cricket_pitch', x: 0, z: crease, yaw: 0 }];
  const stumps = V(0, 0.45, crease + Pp.len - 2 * Pp.crease + Pp.crease);
  let ballAt: ((t: number) => Vector3) | undefined;
  P.look = (t) => (ballAt && t > tR + 60 ? ballAt(Math.min(t, tR + 700)) : V(0, 0.7, stumps.z));
  P.lookW.to(0, 500, 0.9);
  P.extras = (fkAt) => {
    const r = 0.036;
    const A = palmBall(fkAt(tR), d, r);
    // a good length: one bounce ~6 m short of the far stumps, on to them; a bouncer: short, rearing to head height
    const B = spec.bouncer ? V(-k * 0.15, 1.75, stumps.z - 1.2) : stumps.clone().add(V(0, 0, 0.02));
    const T = A.distanceTo(B) / (spec.bouncer ? C.bouncerBall : C.ball);
    const v = bounceTo(A, B, T, r, C.e);
    const at = (t: number): Vector3 => (t <= tR ? palmBall(fkAt(Math.max(0, t)), d, r) : flight(A, v, (t - tR) / 1000, r, C.e).p);
    ballAt = at;
    // (the bounce itself a sample, so the drawn ball touches the pitch)
    const bn = flight(A, v, 2, r, C.e).bounces.slice(0, 2).map((x) => tR + x * 1000);
    return [{ object: 'ball', kind: 'ball', side: d, t0: 0, t1: -1, ball: { type: 'cricket', r, path: pathOf(0, total + 1200, at, [tR, ...bn]) } }];
  };
  void Track; void FootLine; void Quaternion;
  return P;
}
