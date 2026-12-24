// Mounts (docs/mount.md): "drive a car" (and "drive", "steer a car", "go for a drive"), "ride a horse" (and "horseback
// riding", "gallop on a horse", "ride a pony") and "swing a lasso like a cowboy" (and "swing a lasso", "lasso a cow",
// "twirl a lasso") are staged for the whole clip on ride.ts's frame loop (rideFrames: door.ts's standing body model
// solved per frame), riding on board.ts's run: compile.ts asks boardRunOf ?? rideRunOf ?? mountRunOf and boardSegment
// calls mountRoutine. The props are drawn by mountprops.ts through props.ts's board seat (clip.seats[].board, kinds
// car / horse / lasso).
//
// Why (audit 1225 batch 2, out/audit-1225; out/mount/before seeds 8301-8306): nothing carried the body. The router
// stitched poses: "drive a car" stood with both arms straight out ahead and a small twist (no seat, no wheel, no
// pedal), "ride a horse" was a stand or a narrow half squat with the hands forward (no horse, no straddle, no
// rising trot, 0.05 m of travel), and "swing a lasso" raised the right arm overhead with the other hand on the hip:
// the decision model picks a static pose (raise_overhead or a custom "circle the raised arm" pose), and the overhead
// circle of cycles.ts (overheadCircleArm, the Gangnam lasso) is only reached through a beat's alternate.circle, which
// only a move card (anchor/stage.ts) or a structural edit sets, so the wrist circled 0.03-0.21 times.
//
// What it does:
//   - car (an open right-hand-drive roadster, the driver seated, the trunk reclined with the seat back): both hands on
//     the wheel at 10 and 2; a glance at the rear-view mirror, a shoulder check, the right foot presses the gas and the
//     car pulls out (the wheel turned with both hands), a bend taken push-pull (the hands never cross: one pulls the
//     rim down on its side while the other slides up its own side, then the other pushes up), held, unwound the same
//     way; a glance at the door mirror; the right foot moves over to the brake and the car stops. The car's path is
//     integrated from its speed and the steering (yaw rate = v tan(wheel / ratio) / wheelbase).
//   - horse (a bay horse with saddle, stirrups, bridle and reins): astride, the feet in the stirrups (the legs solved
//     with the knees out round the barrel), the reins in both fists; a halt, a walk (4-beat), a trot with a rising
//     (posting) trot (the pelvis rises out of the saddle and sits once a stride), a canter (3-beat, the seat rocking with
//     the horse), back down to a walk with a pat on the neck, a halt. The horse's legs are posed per frame by
//     mountprops.ts horseLegs (each hoof planted through its stance); the rider's pelvis follows the saddle's bob.
//   - lasso (standing): the loop held low at the side and the coils in the other fist, the arm up into cycles.ts's
//     overhead circle (circleTarget, the hand path of the Gangnam lasso's overheadCircleArm, here solved per frame by
//     anatomy/reach.ts reachArm with the swivel carried over, so the raise, the circle and the throw are one
//     continuous hand path), several loops at ~1.2 rev/s counterclockwise from above with the wrist leading, the throw
//     forward at the roping dummy (the loop flies out spinning and drops over the horns), the pull back (the loop draws
//     tight), held.
// No mocap; ordinary values (a horse's walk ~1.6 m/s, trot ~3.4 m/s at ~1.4 strides a second, canter ~5.4 m/s; town
// driving ~8-9 m/s; a roper's swing ~1-1.5 loops a second). Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_HEEL, OFFSETS, eulerToQuat, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf, type Goal as HandGoal } from './ball.js';
import type { LegPlant } from './fall.js';
import { CIRCLE_POLE, circleTarget } from './cycles.js';
import { reachArm } from './anatomy/reach.js';
import { bikeDir, bikeLocal } from './props.js';
import { MOUNT_CAR, MOUNT_HORSE, MOUNT_LASSO, MOUNT_ROW, carPad, carRim, carWheelFrame, horseBody, type HorseState } from './mountprops.js';
import { Lin, REST_AD, RidePath, Track, ad, ballOf, fistGoal, fistOf, flatPlant, rideFrames, rng, type Ctx, type HandSpec, type RF, type RProg, type RideRoutine } from './ride.js';
import type { BoardEvents, BoardInput, BoardRun, BoardSpec } from './board.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks): env HUMANOID_CAR=0, HUMANOID_HORSE=0, HUMANOID_LASSO=0. */
export const MOUNT_STAGING = { car: ENV.HUMANOID_CAR !== '0', horse: ENV.HUMANOID_HORSE !== '0', lasso: ENV.HUMANOID_LASSO !== '0' };

export type MountSport = 'car' | 'horse' | 'lasso';
export const MOUNT_SPORTS: readonly string[] = ['car', 'horse', 'lasso'];
export const isMount = (sport: string): sport is MountSport => MOUNT_SPORTS.includes(sport);

// ---------- words ----------
/** Prompts about the car rather than driving it, a passenger, golf (a drive off the tee), mimes: left alone. */
const NOT_CAR_CTX = /\b(?:golf\w*|fairway|tee(?:s|d)? off|putt(?:s|ed|ing)?|wash\w*|clean\w*|polish\w*|wax(?:es|ed|ing)? the car|fix\w*|repair\w*|push(?:es|ed|ing)?|pull(?:s|ed|ing)? (?:a|the) car|tow\w*|crash\w*|buy\w*|sell\w*|toy|remote[- ]control\w*|lego|draw\w*|paint\w*|danc\w*|pretend\w*|mim(?:e|es|ed|ing)|imagin\w*|dream\w*|watch\w*|passengers?|ride(?:s)? (?:in|along)|hitchhik\w*|hail(?:s|ed|ing)? a (?:cab|taxi)|get(?:s|ting)? (?:out of|out) (?:the|a) car)\b/;
/** Look-alikes (removed before matching): a hard bargain, driving a nail / stake / point home, a hard / flash drive, driving someone crazy, a sex / charity drive, golf and ball drives, driving sales, a drive-thru / drive-in, other vehicles (a bus, truck, boat, tractor, go-kart, cattle), test-driving software, a screwdriver, a drive shaft, four-wheel drive. */
const NOT_CAR: RegExp[] = [
  /\bdriv(?:e|es|ing|en|ove) (?:a |the )?(?:hard |tough )?bargains?\b/,
  /\bdriv(?:e|es|ing|en|ove) (?:in |home )?(?:a |the |some )?(?:nails?|screws?|stakes?|wedges?|piles?|posts?|spikes?|tent pegs?|pegs?|rivets?)\b(?: (?:in|into|home))?|\bdriv\w* (?:the |a |my |your |his |her |their )?(?:\w+ )?points? home\b|\bdrive home (?:the|a|my|your|his|her|their) (?:point|message|lesson|idea)s?\b/,
  /\b(?:hard|flash|usb|thumb|disk|disc|external|solid[- ]state|ssd|network|cd|dvd|google|shared|optical|tape|zip)[- ]drives?\b/,
  /\bdriv(?:e|es|ing|en|ove) (?:me|you|him|her|them|us|everyone|everybody|people|the neighbou?rs|my \w+|your \w+) (?:crazy|nuts|mad|insane|bonkers|wild|bananas|batty|up the wall|round the bend|around the bend|to (?:drink|distraction|despair|tears))\b/,
  /\b(?:sex|work|team|competitive|inner|death|charity|food|toy|blood|fund(?:raising)?|recruitment|membership|donation|book|clothing|coat)[- ]?drives?\b/,
  /\b(?:tee shot|driving range)\b|\bdriv\w* (?:the |a |that |this )?balls?\b|\bline drives?\b|\bdriv\w* (?:to |toward |towards )?(?:the )?(?:hoop|basket|lane|rim|net)\b/,
  /\bdriv(?:e|es|ing|en|ove) (?:up )?(?:sales|growth|traffic|revenue|change|innovation|engagement|demand|results|the economy|business|progress|prices|adoption|conversions?|profits?)\b/,
  /\bdriv(?:e|es|ing|en|ove) (?:away|off|out) (?:the |a |all )?(?:birds?|flies|crows?|pests?|enem(?:y|ies)|evil|spirits?|demons?|competition|customers?|invaders?|intruders?)\b/,
  /\bdrive-?(?:thru|through|ins?|by)\b|\bdrive (?:shafts?|trains?|belts?|wheels?)\b|\b(?:four|all|front|rear|2|4)[- ]wheel[- ]drive\b|\bscrewdrivers?\b|\bpile ?drivers?\b/,
  /\bdriv(?:e|es|ing|en|ove) (?:a |an |the |my |your |his |her |their )?(?:big |old |school |delivery |fire |garbage |city )?(?:boat|ship|tractor|forklift|train|bus|truck|lorry|van|motorcycle|motorbike|scooter|golf cart|go-?karts?|karts?|bumper cars?|tank|plane|herd|cattle|cows?|sheep|horses?|carriage|wagon|cart|nail)\b/,
  /\btest[- ]?driv(?:e|es|ing|en|ove) (?:the |a |an |our |my |your |this |that )?(?:new )?(?:software|app|apps|feature|features|product|products|code|tool|tools|version|site|website|api|idea|plan|system|platform|service|ui)\b/,
];
const CAR_W = /\b(?:test[- ]?)?(?:drive|drives|driving|drove|driven)\b|\b(?:go|goes|went|going|take|takes|took) (?:for |on )?(?:a |the )?(?:drive|road trip|joyride|car ride|spin in (?:the|a|my|your|his|her|their) car)\b|\b(?:steer|steers|steering|steered|turn|turns|turning|turned) (?:the |a )?(?:car|steering wheel|wheel of (?:a|the) car)\b|\bbehind the wheel\b|\bcar ride\b|\broad trip\b/;

/** Not riding the horse: the Gangnam style horse-riding dance / squat, a karate horse stance, grooming, leading, betting, drawing, mimes. */
const NOT_HORSE_CTX = /\b(?:danc\w*|gangnam|style|squat\w*|stance|karate|kung ?fu|martial|draw\w*|paint\w*|sculpt\w*|feed\w*|brush\w*|groom\w*|wash\w*|shoe(?:s|ing)? (?:a|the) horse|lead(?:s|ing)? (?:a|the) (?:horse|pony)|pet(?:s|ting)? (?:a|the) (?:horse|pony)|bet\w*|gambl\w*|pretend\w*|mim(?:e|es|ed|ing)|imagin\w*|dream\w*|watch\w*|fall(?:s|ing|en)? off|fell off|thrown off|buck(?:s|ed|ing)?)\b/;
/** Look-alikes (removed before matching): horsing around, rocking / hobby / carousel / pommel / Trojan / dark / sea horses, hold your horses, horsepower, a high horse, horseshoes; bulls, camels, donkeys, unicorns. */
const NOT_HORSE: RegExp[] = [
  /\bhors(?:e|es|ing|ed) around\b|\b(?:rocking|hobby|carousel|merry-go-round|pommel|saw|clothes|trojan|dark|charley|charlie|sea|iron|war|work|dead|high|one-trick|wooden|toy|stick|cart|dray|rocking-)[- ]?horses?\b|\bhold (?:your|yer|ur|the) horses\b|\bhorse ?(?:power|play|shoes?|radish|fly|flies|sense|trade|trading|hair|whisper\w*|race bet\w*)\b|\bstraight from the horse'?s mouth\b|\b(?:bull|bulls|bronco|broncos|bronc|camel|camels|donkey|donkeys|mule|mules|unicorn|unicorns|zebra|zebras|elephant|elephants|ostrich)\b/,
];
const HORSE_W = /\b(?:ride|rides|riding|rode|ridden|mount(?:s|ed|ing)?|gallop(?:s|ed|ing)?|trot(?:s|ted|ting)?|canter(?:s|ed|ing)?|get(?:s|ting)? on|got on|sit(?:s|ting)? on|astride|on)\b(?:\s+\w+){0,3}?\s+(?:horses?|pony|ponies|stallion|mare|steed|mustang|thoroughbred|horseback|colt|filly)\b|\bhorseback(?: riding)?\b|\bhorse[- ]?riding\b|\bequestrian\b|\bpony rides?\b/;

/** Not the rope: the dances whose cards use the lasso motion (YMCA, Gangnam), the selection tool, the regression, the TV show, drawings, mimes. */
const NOT_LASSO_CTX = /\b(?:danc\w*|gangnam|ymca|macarena|style|photoshop|select\w*|tool|regression|ted lasso|draw\w*|paint\w*|pretend\w*|mim(?:e|es|ed|ing))\b/;
const LASSO_W = /\blass?o(?:s|es|ed|ing)?\b|\blariats?\b|\brop(?:e|es|ed|ing) (?:a |the |that )?(?:cow|cows|calf|calves|steer|bull|cattle|horse|dummy|stray|heifer)\b|\b(?:calf|steer|team|tie-down) roping\b|\b(?:twirl|spin|swing|throw|toss)(?:s|ed|ing)? (?:a |the |his |her |my |your |their )?(?:rope|lariat)(?: loop)?\b(?=.*\b(?:cowboy|cowgirl|rodeo|loop|cattle|cow|calf|ranch)\b)/;

/** The mount a prompt names, or undefined (a switched-off one is undefined too). */
export function mountOf(text: string): BoardSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim()) return undefined;
  const strip = (res: RegExp[]) => { let s = s0; for (const re of res) s = s.replace(new RegExp(re.source, 'g'), ' '); return s; };
  const hits: [MountSport, number][] = [];
  const at = (s: string, re: RegExp) => { const m = s.match(re); return m ? m.index ?? 0 : -1; };
  if (!NOT_LASSO_CTX.test(s0)) { const i = at(s0, LASSO_W); if (i >= 0) hits.push(['lasso', i]); }
  if (!NOT_HORSE_CTX.test(s0)) { const i = at(strip(NOT_HORSE), HORSE_W); if (i >= 0) hits.push(['horse', i]); }
  if (!NOT_CAR_CTX.test(s0)) { const i = at(strip(NOT_CAR), CAR_W); if (i >= 0) hits.push(['car', i]); }
  if (!hits.length) return undefined;
  // (a lasso swung on horseback is the lasso; otherwise the first named)
  hits.sort((a, b) => (a[0] === 'lasso' ? -1 : b[0] === 'lasso' ? 1 : a[1] - b[1]));
  const sport = hits[0][0];
  if (!MOUNT_STAGING[sport]) return undefined;
  return { sport, goofy: false } as BoardSpec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
/** The run: every beat of the clip (the prompt names the mount; it is the whole clip), a BoardRun with a mount's sport (compile.ts boardSegment). */
export function mountRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): BoardRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const spec = mountOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

// ---------- numbers ----------
/**
 * Car (ms, m/s, deg): the glances (the rear-view mirror, the shoulder check), the gas, the pull-out's wheel turn, the
 * bend (the wheel's turn, seeded; its strokes, the hold), the door mirror, the brake (the foot's move over, the
 * press, the decel), the hold; the cruising speed; the pads' tilt released / pressed. Horse: the gaits' windows, the
 * posting rise (m), the pat. Lasso: the hold, the raise, the loops' rate (rev/s) and count, the throw, the flight, the
 * pull.
 */
export const MOUNT = {
  car: {
    mirror: [300, 900] as const, check: [1000, 1800] as const, gas: 1900, pull: [2150, 3600] as const, pullAmp: 28,
    bend: 3950, bendAmp: [110, 135] as const, stroke: 520, slide: 240, hold: [600, 850] as const,
    door: 520, brakeMove: 330, decel: 4.2, endHold: 600, v: [8.2, 9.2] as const, vBend: 6.2,
    gasTilt: [25, 14] as const, brakeTilt: [31, 19] as const,
  },
  horse: { halt: 600, walk: [600, 1200] as const, trot: [2900, 3600] as const, post: 3900, canter: [6100, 6700] as const, down: [8500, 9400] as const, pat: [9600, 10500] as const, halt2: [10400, 11000] as const, end: 11400, rise: 0.085 },
  lasso: { hold: 450, via: [500, 1150] as const, up: 1800, rate: [1.15, 1.3] as const, loops: [6, 7] as const, throwMs: 240, flight: 820, pull: 380, end: 1500 },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r1 = (x: number) => Math.round(x * 10) / 10 + 0;
const r4 = (x: number) => Math.round(x * 10000) / 10000 + 0;
/** A left-convention arm target mirrored to the right arm's side (reach.ts reachArm takes the right arm's own target). */
const mirrorX = (v: Vector3) => V(-v.x, v.y, v.z);
const pick = (R: () => number, a: readonly [number, number]) => lerp(a[0], a[1], R());
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const THIGH = Math.abs(OFFSETS.l_knee[1]), SHIN = Math.abs(OFFSETS.l_ankle[1]);
const HIPJ_Y = 0.135;
const evNone = (): BoardEvents => ({ pushes: [], air: [], turns: [], plants: [], dyn: [] });
/** A pose of a vehicle for bikeLocal / bikeDir (no roll). */
type VP = { x: number; z: number; yaw: number; roll: number };

export function mountRoutine(inp: BoardInput): RideRoutine {
  const sport = inp.run.spec.sport as MountSport;
  const R = rng((inp.seed ?? 0) * 7919 + 9277 + (sport === 'car' ? 41 : sport === 'horse' ? 53 : 67));
  const C = ctxOf(inp.rest);
  const prog = sport === 'car' ? carProg(C, R) : sport === 'horse' ? horseProg(C, R) : lassoProg(C, R);
  return rideFrames(inp, C, prog);
}

/** The paths of a mount's seat in the clip's frame (compile.ts boardSegment): the spot and heading moved by the clip's base, the points moved and the directions turned likewise, the rest kept. */
export function mountWorldPaths(kind: string, paths: readonly (readonly number[])[][], at: (o: { x: number; z: number; yaw: number }) => { x: number; z: number; yaw: number }, sh: (t: number) => number): number[][][] {
  const L = MOUNT_ROW[kind as MountSport] ?? { s: 0, p: 0, d: 0 };
  const o = at({ x: 0, z: 0, yaw: 0 });
  const q = new Quaternion().setFromAxisAngle(V(0, 1, 0), o.yaw * DEG);
  const P = 7 + L.s, D = P + 3 * L.p;
  return paths.map((rows) => rows.map((r) => {
    const w = at({ x: r[1], z: r[2], yaw: r[3] });
    const out = [sh(r[0]), r3(w.x), r3(w.z), r1(w.yaw), ...r.slice(4)];
    for (let i = 0; i < L.p; i++) { const c = at({ x: r[P + 3 * i], z: r[P + 3 * i + 2], yaw: 0 }); out[P + 3 * i] = r3(c.x); out[P + 3 * i + 2] = r3(c.z); }
    for (let i = 0; i < L.d; i++) { const d = V(r[D + 3 * i], r[D + 3 * i + 1], r[D + 3 * i + 2]).applyQuaternion(q); out[D + 3 * i] = r4(d.x); out[D + 3 * i + 1] = r4(d.y); out[D + 3 * i + 2] = r4(d.z); }
    return out;
  }));
}

/** A leg aimed with its knee out: the knee and ankle targets (world) through a two-bone solve from the hip with the knee toward `pole`; as fall.ts's LegAim (offsets from the hips joint in the body's heading frame). */
function kneeOutLeg(hip: Vector3, ankle: Vector3, pole: Vector3, P: Vector3, yaw: number, point: number): LegPlant {
  const d = ankle.clone().sub(hip);
  const len = Math.min(THIGH + SHIN - 2e-3, Math.max(0.15, d.length()));
  const u = d.clone().normalize();
  const along = (THIGH * THIGH - SHIN * SHIN + len * len) / (2 * len);
  const h = Math.sqrt(Math.max(0, THIGH * THIGH - along * along));
  const pp = pole.clone().addScaledVector(u, -pole.dot(u)).normalize();
  const knee = hip.clone().addScaledVector(u, along).addScaledVector(pp, h);
  const ank = hip.clone().addScaledVector(u, len);
  const loc = (p: Vector3) => yawV(-yaw, p.clone().sub(P));
  const k = loc(knee), a = loc(ank);
  // (an aim leg; lift set so door.ts never rolls it onto its toe)
  return { kind: 'aim', knee: [k.x, k.y, k.z], ankle: [a.x, a.y, a.z], point, lift: 1 } as unknown as LegPlant;
}
/** The hips' joints (world) of a frame's pelvis (door.ts's trunk: the pelvis pitched by 0.45 of the lean, turned by 0.2 of the twist, rolled). */
function hipsOf(px: number, hy: number, pz: number, yaw: number, lean: number, roll: number, twist: number): { l: Vector3; r: Vector3 } {
  const qp = eulerToQuat([lean * 0.45, twist * 0.2, roll] as Euler);
  const f = (s: 'l' | 'r') => V(px, hy, pz).add(yawV(yaw, V(...OFFSETS[`${s}_hip`]).applyQuaternion(qp)));
  return { l: f('l'), r: f('r') };
}

// ---------- car ----------
type HandSeg = { t0: number; t1: number; grip: boolean; to?: number };
function carProg(C: Ctx, R: () => number): RProg {
  const P = MOUNT.car, K = MOUNT_CAR;
  const ev = evNone();
  const vC = pick(R, P.v);
  const amp = pick(R, P.bendAmp);
  const hold = pick(R, P.hold);
  // ---- the wheel and the hands (clock angles: 0 = 12 o'clock, + clockwise as the driver sees it) ----
  // strokes: [t0, t1, dθ]; each hand's segments: gripping (turning with the wheel) or sliding to a spot (loose)
  const strokes: [number, number, number][] = [];
  const segs: Record<'l' | 'r', HandSeg[]> = { l: [], r: [] };
  const both = (t0: number, t1: number, d: number) => { strokes.push([t0, t1, d]); segs.l.push({ t0, t1, grip: true }); segs.r.push({ t0, t1, grip: true }); };
  // the pull-out (to the right, both hands on the wheel) and the straightening
  both(P.pull[0], P.pull[0] + 450, P.pullAmp);
  both(P.pull[0] + 550, P.pull[0] + 1050, -P.pullAmp * 1.3);
  both(P.pull[0] + 1100, P.pull[1], P.pullAmp * 0.3);
  // the bend (to the right: clockwise): push-pull, the hands each on their own side (mirrored about 12 o'clock)
  let tb = P.bend;
  const half = amp / 2;
  // the right hand slides up its side first, then pulls down; the left hand slides down, then pushes up
  segs.r.push({ t0: tb, t1: tb + P.slide, grip: false, to: 25 }); tb += P.slide + 30;
  strokes.push([tb, tb + P.stroke, half]); segs.r.push({ t0: tb, t1: tb + P.stroke, grip: true }); segs.l.push({ t0: tb, t1: tb + P.stroke, grip: false, to: -(25 + half) }); tb += P.stroke + 40;
  strokes.push([tb, tb + P.stroke, half]); segs.l.push({ t0: tb, t1: tb + P.stroke, grip: true }); segs.r.push({ t0: tb, t1: tb + P.stroke, grip: false, to: 25 + half }); tb += P.stroke;
  const bendHeld = [tb, tb + hold] as const;
  tb += hold;
  // unwinding (counterclockwise): the left hand pulls down its side while the right slides up, then the right pushes up
  strokes.push([tb, tb + P.stroke, -half]); segs.l.push({ t0: tb, t1: tb + P.stroke, grip: true }); segs.r.push({ t0: tb, t1: tb + P.stroke, grip: false, to: 25 }); tb += P.stroke + 40;
  strokes.push([tb, tb + P.stroke, -half]); segs.r.push({ t0: tb, t1: tb + P.stroke, grip: true }); segs.l.push({ t0: tb, t1: tb + P.stroke, grip: false, to: -25 }); tb += P.stroke + 30;
  // back to 10 and 2
  segs.l.push({ t0: tb, t1: tb + P.slide, grip: false, to: -60 }); tb += P.slide + 20;
  segs.r.push({ t0: tb, t1: tb + P.slide, grip: false, to: 60 }); tb += P.slide;
  const tDoor = tb + 250;
  const tBrake = tDoor + P.door + 100;
  const theta = (t: number) => strokes.reduce((a, [t0, t1, d]) => a + d * ss((t - t0) / (t1 - t0)), 0);
  const handAt = (s: 'l' | 'r', t: number): { phi: number; loose: number; grip: boolean } => {
    let phi = s === 'l' ? -60 : 60, loose = 0, grip = true;
    for (const g of segs[s]) {
      if (t <= g.t0) break;
      const u = clamp01((t - g.t0) / (g.t1 - g.t0));
      if (g.grip) { phi += theta(Math.min(t, g.t1)) - theta(g.t0); grip = true; }
      else { const a = phi; phi = lerp(a, g.to!, ss(u)); if (u < 1) { loose = Math.sin(Math.PI * u); grip = false; } }
    }
    return { phi, loose, grip };
  };
  // ---- the speed and the path (the yaw rate from the steering) ----
  const speed = new Lin().key(0, 0).key(P.gas + 150, 0).key(P.gas + 1200, 3.4).key(P.bend - 300, 6.8).key(P.bend + 500, P.vBend).key(bendHeld[1] + 300, P.vBend).key(tBrake - 200, vC);
  const vBr = vC;
  const tStop = tBrake + P.brakeMove + (vBr / P.decel) * 1000;
  speed.key(tBrake + P.brakeMove, vBr * 0.97).key(tStop, 0).key(tStop + 5000, 0);
  const total = tStop + P.endHold;
  const dtY = 5;
  const yaws: number[] = [];
  { let y = 0; for (let t = 0; t <= total + 500; t += dtY) { yaws.push(y); const v = speed.at(t + dtY / 2), th = theta(t + dtY / 2); y += (-(v * Math.tan((th / K.ratio) * DEG)) / K.base) * (dtY / 1000) / DEG; } }
  const yawAt = (t: number) => { const i = Math.max(0, Math.min(yaws.length - 2, Math.floor(t / dtY))), u = clamp01((t - i * dtY) / dtY); return lerp(yaws[i], yaws[i + 1], u); };
  const path = new RidePath(0, 0, yawAt, (t) => speed.at(t), total);
  const poseAt = (t: number): VP => { const p = path.at(t); return { x: p.x, z: p.z, yaw: p.yaw, roll: 0 }; };
  // ---- the pedals ----
  const gasT = new Track(P.gasTilt[0]).to(P.gas, P.gas + 400, P.gasTilt[1] + 3).to(P.bend - 500, P.bend - 100, P.gasTilt[1] + 6).to(bendHeld[1], bendHeld[1] + 500, P.gasTilt[1]).to(tBrake - 250, tBrake, P.gasTilt[0]);
  const brakeT = new Track(P.brakeTilt[0]).to(tBrake + P.brakeMove, tBrake + P.brakeMove + 350, P.brakeTilt[1]).to(tStop + 150, tStop + 450, P.brakeTilt[1] + 4);
  const rFootOn = (t: number) => ramp(t, tBrake, tBrake + P.brakeMove);
  const hy = K.seat + HIPJ_Y;
  const lean = -K.recline;
  // the look: the road ahead (into the turn), the rear-view mirror, the shoulder check over the right shoulder, the door mirror
  const mirrorW = (t: number) => bump(t, P.mirror[0] - 50, P.mirror[1] + 50) ** 0.5;
  const checkW = (t: number) => bump(t, P.check[0], P.check[1]) ** 0.6;
  const doorW = (t: number) => bump(t, tDoor, tDoor + P.door) ** 0.5;
  const frame = (t: number): RF => {
    const bp = poseAt(t);
    const L = (x: number, y: number, z: number) => bikeLocal(bp, x, y, z);
    const th = theta(t);
    // the feet: the left on its rest, the right's heel on the floor in front of the gas pad (later the brake), the ball on the pad
    const heel = (h: readonly [number, number]) => ({ x: h[0], z: h[1] - FOOT_HEEL[2] });
    const lf = heel(K.rest);
    const lw = L(lf.x, 0, lf.z);
    const lp: LegPlant = { kind: 'plant', x: lw.x, z: lw.z, pitch: -12, yaw: bp.yaw + 9, lift: K.floor };
    const on = rFootOn(t);
    const g = heel(K.gas), b = heel(K.brake);
    const rx = lerp(g.x, b.x, ss(on)), rz = lerp(g.z, b.z, ss(on));
    const rw = L(rx, 0, rz);
    const tilt = lerp(gasT.at(t), brakeT.at(t), ss(on));
    const rp: LegPlant = { kind: 'plant', x: rw.x, z: rw.z, pitch: -tilt - 2 * Math.sin(Math.PI * on), yaw: bp.yaw - 5, lift: K.floor + 0.045 * Math.sin(Math.PI * on) };
    // the hands on the rim
    const F = carWheelFrame();
    const hand = (s: 'l' | 'r'): HandSpec => {
      const h = handAt(s, t);
      const rim = carRim(h.phi, 0.012 + 0.028 * h.loose);
      const pW = L(rim.p.x, rim.p.y, rim.p.z);
      const tanW = bikeDir(bp, rim.tan.x, rim.tan.y, rim.tan.z).multiplyScalar(s === 'l' ? 1 : -1);
      const toC = bikeDir(bp, F.c.x - rim.p.x, F.c.y - rim.p.y, F.c.z - rim.p.z).normalize();
      const away = bikeDir(bp, -F.n.x, -F.n.y, -F.n.z);
      const palm = away.multiplyScalar(0.75).addScaledVector(toC, 0.7).add(V(0, -0.15, 0));
      return { goal: fistGoal(s, pW, tanW, palm, 28 - 0.12 * Math.abs(h.phi)), w: 1, dir: REST_AD };
    };
    const ahead = L(-th * 0.045, 1.25, 16);
    const mirror = L(K.mirror[0], K.mirror[1], K.mirror[2]);
    const check = L(-2.6, 1.3, 0.3);
    const door = L(K.door[0], K.door[1], K.door[2]);
    let look = ahead;
    const mw = mirrorW(t), cw = checkW(t), dw = doorW(t);
    look = look.clone().lerp(mirror, mw).lerp(check, cw).lerp(door, dw);
    return { px: bp.x, pz: bp.z, hy, yaw: bp.yaw, lean: lean + 3 * cw, roll: 0, twist: -16 * cw - th * 0.03, legs: { l: lp, r: rp }, hands: { l: hand('l'), r: hand('r') }, look, lookW: 0.92, pitch: -2 + 6 * mw, headYaw: -6 * cw };
  };
  const rows = (t: number): number[][] => {
    const p = path.at(t);
    const on = rFootOn(t);
    return [[Math.round(t), r3(p.x), r3(p.z), r1(p.yaw), 0, 0, 0, r1(theta(t)), r1(-theta(t) / K.ratio), r1((p.d / K.wheelR) / DEG), r1(on < 0.5 ? gasT.at(t) : P.gasTilt[0]), r1(on > 0.5 ? brakeT.at(t) : P.brakeTilt[0])]];
  };
  // the right ball to its pad's surface
  const gap = (t: number, f: FkResult) => {
    const on = rFootOn(t);
    if (on > 0.02 && on < 0.98) return NaN;
    const bp = poseAt(t);
    const which = on < 0.5 ? 'gas' : 'brake';
    const pad = carPad(which, on < 0.5 ? gasT.at(t) : brakeT.at(t));
    const c = bikeLocal(bp, pad.c.x, pad.c.y, pad.c.z), nrm = bikeDir(bp, 0, Math.cos(pad.tilt * DEG), -Math.sin(pad.tilt * DEG));
    return Math.abs(ballOf(f, 'r').sub(c).dot(nrm));
  };
  const miss = (t: number, f: FkResult) => {
    const bp = poseAt(t);
    const m = (['l', 'r'] as const).filter((s) => handAt(s, t).grip).map((s) => { const rim = carRim(handAt(s, t).phi, 0.012); return fistOf(f, s).distanceTo(bikeLocal(bp, rim.p.x, rim.p.y, rim.p.z)); });
    return m.length ? Math.max(...m) : NaN;
  };
  ev.turns.push({ t0: Math.round(P.bend), t1: Math.round(bendHeld[1] + 1100), dir: -1 });
  return { total, kind: 'car', seatKind: 'car', frame, rows, gap, miss, events: ev };
}

// ---------- horse ----------
function horseProg(C: Ctx, R: () => number): RProg {
  const H = MOUNT_HORSE;
  const ev = evNone();
  void C;
  // (the seed moves the trot's end and the canter's: a longer trot or a longer canter, the clip's length kept within 0.4 s)
  const dTrot = pick(R, [-250, 250]), dCant = pick(R, [-150, 200]);
  const M = MOUNT.horse, sh = (w: readonly [number, number], d: number) => [w[0] + d, w[1] + d] as const;
  const P = { ...M, canter: sh(M.canter, dTrot), down: sh(M.down, dTrot + dCant), pat: sh(M.pat, dTrot + dCant), halt2: sh(M.halt2, dTrot + dCant), end: M.end + dTrot + dCant };
  // the gaits' weights over time (halt -> walk -> trot -> canter -> walk -> halt)
  const ww = new Track(0).to(P.walk[0], P.walk[1], 1).to(P.trot[0], P.trot[1], 0).to(P.down[0], P.down[1], 1).to(P.halt2[0], P.halt2[1], 0);
  const wt = new Track(0).to(P.trot[0], P.trot[1], 1).to(P.canter[0], P.canter[1], 0);
  const wc = new Track(0).to(P.canter[0], P.canter[1], 1).to(P.down[0], P.down[1] - 300, 0);
  const total = P.end;
  const gw = (t: number) => ({ ww: ww.at(t), wt: wt.at(t), wc: wc.at(t) });
  const vAt = (t: number) => { const g = gw(t); return g.ww * H.walk.v + g.wt * H.trot.v + g.wc * H.canter.v; };
  const TAt = (t: number) => { const g = gw(t), s = g.ww + g.wt + g.wc; return s < 1e-3 ? H.walk.T : (g.ww * H.walk.T + g.wt * H.trot.T + g.wc * H.canter.T) / s; };
  // the stride phase: dΦ/dt = 1 / T (strides)
  const dt = 5;
  const phs: number[] = [];
  { let ph = 0; for (let t = 0; t <= total + 500; t += dt) { phs.push(ph); ph += dt / TAt(t + dt / 2); } }
  const phAt = (t: number) => { const i = Math.max(0, Math.min(phs.length - 2, Math.floor(t / dt))), u = clamp01((t - i * dt) / dt); return lerp(phs[i], phs[i + 1], u); };
  const curve = pick(R, [8, 16]) * (R() < 0.5 ? 1 : -1);
  const yawT = new Track(0).to(P.walk[1], P.trot[1] + 500, curve).to(P.canter[0], P.down[1], -curve * 0.5);
  const path = new RidePath(0, 0, (t) => yawT.at(t), vAt, total);
  const stateAt = (t: number): HorseState => { const g = gw(t); return { ...g, ph: phAt(t), v: vAt(t), T: TAt(t) }; };
  const poseAt = (t: number): VP => { const p = path.at(t); return { x: p.x, z: p.z, yaw: p.yaw, roll: 0 }; };
  // the rising trot: one rise and sit a stride while trotting (it starts once the trot is going)
  const postW = new Track(0).to(P.post, P.post + 600, 1).to(P.canter[0] - 200, P.canter[0] + 200, 0);
  const patW = new Track(0).to(P.pat[0], P.pat[0] + 350, 1).to(P.pat[1] - 300, P.pat[1], 0);
  const frame = (t: number): RF => {
    const bp = poseAt(t);
    const L = (x: number, y: number, z: number) => bikeLocal(bp, x, y, z);
    const st = stateAt(t);
    const body = horseBody(st);
    const pw = postW.at(t);
    const rise = pw * P.rise * 0.5 * (1 + Math.cos(2 * Math.PI * (st.ph - 0.46)));
    const pat = patW.at(t);
    const lean = 4 + st.ww * 1 + pw * (8 + 70 * rise) + st.wc * (9 + 3.5 * Math.sin(2 * Math.PI * st.ph + 0.9)) + 18 * pat;
    const seat = L(0, H.seat + body.bob + rise + HIPJ_Y, 0.55 * rise - 0.01);
    const yaw = bp.yaw;
    const roll = body.roll * 0.5;
    const hips = hipsOf(seat.x, seat.y, seat.z, yaw, lean, roll, 0);
    // the feet in the stirrups (the treads hang under the saddle and bob with it), the knees out round the barrel
    const legs = {} as { l: LegPlant; r: LegPlant };
    for (const s of ['l', 'r'] as const) {
      const k = s === 'l' ? 1 : -1;
      const ank = L(k * H.stirrup.x, H.stirrup.y + body.bob + 0.085, H.stirrup.z - 0.08);
      const pole = bikeDir(bp, k * 0.72, -0.05, 0.69);
      // the foot level with the heel a little down: the ankle flexed by the shin's lean back from vertical
      const hip = hips[s];
      const shinLean = Math.atan2(0.0, 1) / DEG;
      legs[s] = kneeOutLeg(hip, ank, pole, V(seat.x, seat.y, seat.z), yaw, -14 - shinLean);
    }
    // the fists on the reins over the withers (following the mouth at a walk / canter), thumbs up; the right hand pats the neck
    const nodZ = (st.ww + st.wc) * 0.0025 * body.nod;
    const fist = (s: 'l' | 'r'): HandSpec => {
      const k = s === 'l' ? 1 : -1;
      const p = L(k * (s === 'r' ? lerp(0.075, 0.035, pat) : 0.075), H.seat + 0.29 + body.bob * 0.6 + rise * 0.25, 0.35 + nodZ);
      const g = fistGoal(s, p, bikeDir(bp, -k * 0.15, 1, 0.3), bikeDir(bp, -k, -0.3, 0.1), -5);
      if (s === 'r' && pat > 0.001) {
        // the pat: the flat palm on the neck's right side, three pats
        const n = Math.max(0, Math.sin((3 * Math.PI * (t - P.pat[0] - 350)) / Math.max(1, P.pat[1] - P.pat[0] - 650)));
        const q = L(-0.1, H.seat + 0.07 + body.bob + 0.05 * n * ss((t - P.pat[0] - 350) / 100), 0.6);
        const pg: HandGoal = { pt: q, palm: bikeDir(bp, 0.45, -1, 0.05).normalize(), fingers: bikeDir(bp, 0.1, -0.25, 1).normalize(), sw: 30 };
        return { goal: pat >= 0.999 ? pg : blendHandGoal(g, pg, pat), w: 1, dir: REST_AD };
      }
      return { goal: g, w: 1, dir: REST_AD };
    };
    const look = L(0, 1.85, 9).lerp(L(-0.15, H.seat, 0.6), 0.75 * pat);
    return { px: seat.x, pz: seat.z, hy: seat.y, yaw, lean, roll, twist: 0, legs, hands: { l: fist('l'), r: fist('r') }, look, lookW: 0.8, pitch: 2 };
  };
  // the rows: the horse's spot and body, its gait; the rein fists (the right rein in the left fist while patting) and the balls of the feet (the stirrups under them)
  const rows = (t: number, f: FkResult): number[][] => {
    const p = path.at(t), st = stateAt(t), b = horseBody(st);
    const fl = fistOf(f, 'l'), fr0 = fistOf(f, 'r');
    const pat = patW.at(t);
    const fr = fr0.clone().lerp(fl.clone().add(bikeDir(poseAt(t), -0.04, 0, 0)), ss(pat * 1.2));
    const bl = ballOf(f, 'l'), br = ballOf(f, 'r');
    return [[Math.round(t), r3(p.x), r3(p.z), r1(p.yaw), r4(b.bob), r1(b.pitch), r1(b.roll), r3(st.ww), r3(st.wt), r3(st.wc), r4(st.ph), r3(st.v), Math.round(st.T), ...[fl, fr, bl, br].flatMap((q) => [r3(q.x), r3(q.y), r3(q.z)])]];
  };
  // the ankles' height over their treads against the planned 8.5 cm
  const gap = (t: number, f: FkResult) => {
    const b = horseBody(stateAt(t));
    return Math.max(...(['l', 'r'] as const).map((s) => Math.abs(f.pos[`${s}_ankle`].y - (H.stirrup.y + b.bob + 0.085))));
  };
  const miss = (t: number, f: FkResult) => {
    if (patW.at(t) > 0.001) return NaN;
    const fr = frame(t);
    return Math.max(...(['l', 'r'] as const).map((s) => fistOf(f, s).distanceTo(fr.hands[s].goal!.pt.clone())));
  };
  ev.turns.push({ t0: P.walk[1], t1: P.trot[1] + 500, dir: curve > 0 ? 1 : -1 });
  return { total, kind: 'horse', seatKind: 'horse', frame, rows, gap, miss, events: ev };
}
function blendHandGoal(a: HandGoal, b: HandGoal, u: number): HandGoal {
  const fingers = a.fingers.clone().lerp(b.fingers, u).normalize();
  const palm = a.palm.clone().lerp(b.palm, u);
  palm.addScaledVector(fingers, -palm.dot(fingers)).normalize();
  return { pt: a.pt.clone().lerp(b.pt, u), palm, fingers, sw: lerp(a.sw, b.sw, u) };
}

// ---------- lasso ----------
function lassoProg(C: Ctx, R: () => number): RProg {
  const P = MOUNT.lasso, Lz = MOUNT_LASSO;
  const ev = evNone();
  const rate = pick(R, P.rate);
  const loops = Math.round(pick(R, P.loops));
  // the loop's phase (cycles.ts overheadCircleArm, run backward: counterclockwise from above for the right arm); the
  // rate ramps up from the raise to its full speed by the second loop
  const tUp = P.up;
  const rateAt = (t: number) => (t < P.via[1] ? 0 : lerp(0.55, rate, ramp(t, P.via[1], tUp + 900)));
  const dt = 5;
  const phs: number[] = [];
  const tMax = 20000;
  { let ph = 0; for (let t = 0; t <= tMax; t += dt) { phs.push(ph); ph += (rateAt(t + dt / 2) * dt) / 1000; } }
  const phAt = (t: number) => { const i = Math.max(0, Math.min(phs.length - 2, Math.floor(t / dt))), u = clamp01((t - i * dt) / dt); return lerp(phs[i], phs[i + 1], u); };
  // the throw starts as the hand comes round behind the head on the right (loop phase 0.35 of cycles.ts's loop) after
  // the planned loops at full speed
  const ph0 = phAt(tUp);
  let tThrow = tUp;
  { const target = Math.floor(ph0 + loops) + 0.35; while (phAt(tThrow) < target && tThrow < tMax - 100) tThrow += 2; }
  const tRel = tThrow + P.throwMs;
  const tLand = tRel + P.flight;
  const tPull = tLand + 120;
  const tTaut = tPull + P.pull;
  const total = tTaut + P.end;
  ev.dyn.push([Math.round(tThrow - 150), Math.round(tTaut + 300)]);
  const SHAPE = { size: 'big' as const, carrier: 'mixed' as const };
  // The right hand's path (left convention: shoulder-relative, chest frame, +x out to its own side, +y up, +z ahead),
  // solved per frame with anatomy/reach.ts as cycles.ts's own circle is (the elbow's swivel kept continuous): low at the
  // side holding the loop, up past the face, onto cycles.ts's overhead circle (circleTarget, run backward:
  // counterclockwise from above), round it, then the throw forward and up at the dummy, the follow-through and the pull
  // back to the hip.
  const LOW = V(0.11, -0.44, 0.17), FACE = V(-0.02, 0.06, 0.33), REL = V(0.0, 0.2, 0.5), FOL = V(0.03, -0.04, 0.5), BACK = V(0.09, -0.4, -0.12);
  const circT = (t: number) => { const ph = -phAt(t); return circleTarget(SHAPE, ((ph % 1) + 1) % 1); };
  const target = (t: number): Vector3 => {
    if (t <= P.via[0]) return LOW.clone();
    if (t < P.via[1]) return LOW.clone().lerp(FACE, ss((t - P.via[0]) / (P.via[1] - P.via[0])));
    if (t < tUp) return FACE.clone().lerp(circT(t), ss((t - P.via[1]) / (tUp - P.via[1])));
    if (t < tThrow) return circT(t);
    const c0 = circT(tThrow);
    if (t < tRel) return c0.lerp(REL, ss((t - tThrow) / (tRel - tThrow)));
    if (t < tLand) return REL.clone().lerp(FOL, ss((t - tRel) / (tLand - tRel)));
    return FOL.clone().lerp(BACK, ss((t - tPull) / (tTaut - tPull)));
  };
  // the wrist leads the loop's travel while circling (cycles.ts's lead, run backward), neutral otherwise
  const wristAt = (t: number): Euler => {
    const w = ramp(t, P.via[1], tUp) * (1 - ramp(t, tThrow, tRel));
    const a = 2 * Math.PI * (((-phAt(t) % 1) + 1) % 1);
    return [(-14 * Math.cos(a) * 0.6) * w + 18 * ramp(t, tThrow, tRel) * (1 - ramp(t, tPull, tTaut)), 0, (-14 * Math.sin(a)) * w];
  };
  const wCirc = (t: number) => ramp(t, P.via[1], tUp) * (1 - ramp(t, tThrow, tRel));
  const pole = V(...CIRCLE_POLE);
  const poleLow = V(1, -0.3, -0.2);
  let prevSw: number | undefined;
  const armAt = (t: number): Partial<Record<JointName, Euler>> => {
    const up = ramp(t, P.via[0], P.via[1] + 200) * (1 - ramp(t, tLand, tTaut));
    const pl = poleLow.clone().lerp(pole, up).normalize();
    const r = reachArm('right_arm', mirrorX(target(t)), { pole: pl, wrist: wristAt(t), ...(prevSw !== undefined ? { prevSwivel: prevSw } : {}) });
    prevSw = r.swivel;
    return r.joints;
  };
  // ---- the stance and the body ----
  const feet = { l: { x: 0.16, z: 0.13, yaw: 8 }, r: { x: -0.15, z: -0.07, yaw: -16 } };
  const throwW = (t: number) => ramp(t, tThrow, tRel + 120) * (1 - 0.6 * ramp(t, tPull, tTaut));
  const pullW = (t: number) => ramp(t, tPull, tTaut);
  const dm = V(0, 0, Lz.dummy.z);
  const horns = dm.clone().add(V(0, Lz.dummy.horns, 0.27));
  const frame = (t: number): RF => {
    const tw = throwW(t), pw = pullW(t);
    const hy = C.hyStand - 0.03 - 0.02 * tw;
    const px = 0.005 - 0.01 * tw, pz = 0.025 + 0.06 * tw - 0.07 * pw;
    const lean = 3 + 9 * tw - 9 * pw;
    const twist = -6 * wCirc(t) + 16 * tw - 6 * pw;
    const legs = { l: flatPlant(feet.l.x, feet.l.z, feet.l.yaw), r: flatPlant(feet.r.x, feet.r.z, feet.r.yaw) };
    // the right fist: low at the side holding the loop; at the throw forward and up at the dummy; at the pull back to the hip
    const low = V(-0.3, hy - 0.1, 0.12);
    const rel = V(-0.12, hy + 0.55, 0.62), fol = V(-0.1, hy + 0.32, 0.6), back = V(-0.24, hy - 0.02, -0.06);
    let rp = low.clone().lerp(rel, ramp(t, tThrow, tRel)).lerp(fol, ramp(t, tRel, tLand)).lerp(back, pw);
    if (t < tThrow) rp = low;
    const rGoal = fistGoal('r', rp, V(0.1, 0.4, 1).lerp(V(0.2, 1, 0.1), 1 - ramp(t, tThrow, tRel) * 0 - 0).normalize(), V(0.3, -0.9, 0.2).lerp(V(0, -1, 0.3), ramp(t, tThrow, tRel)), 25);
    // the left fist: the coils at the belt in front, forward on the rope at the pull
    const lp = V(0.16, hy + 0.02, 0.27).lerp(V(0.08, hy + 0.12, 0.42), pw);
    const lGoal = fistGoal('l', lp, V(-0.2, 0.6, 0.8), V(-0.6, -0.2, -0.3), 25);
    return { px, pz, hy, yaw: 0, lean, roll: 0, twist, legs, hands: { l: { goal: lGoal, w: 1, dir: REST_AD }, r: { goal: rGoal, w: 1, dir: ad([-0.13, -1, -0.02], [-0.1, -1, 0.14]) } }, look: horns.clone().add(V(0, -0.1, 0)).lerp(V(0, 2.4, 0.8), 0.25 * wCirc(t) * (1 - ramp(t, tThrow - 400, tThrow))), lookW: 0.75, pitch: 3 };
  };
  const post = (_t: number, j: JointPose) => {
    const arm = armAt(_t);
    for (const n of ARM_J.r) j[n] = arm[n]!;
  };
  // ---- the loop: its centre, plane and radius; the honda; the rope's slack ----
  const loopR = (t: number) => (t < P.via[1] ? Lz.loop0 : lerp(Lz.loop0, Lz.loop, ramp(t, P.via[1], tUp + 1600)));
  type Loop = { c: Vector3; u: Vector3; v: Vector3; R: number; honda: number; slack: number; state: number };
  let rel: Loop | undefined;
  const swingLoop = (t: number, f: FkResult): Loop => {
    const H = fistOf(f, 'r');
    const head = f.pos.head;
    const R0 = loopR(t);
    // hanging from the fist (the honda at the bottom), or flying round the head (the hand on its edge, the centre opposite, lagging)
    const hang: Loop = { c: H.clone().add(V(0, -R0, 0.02)), u: V(0, 1, 0), v: V(0, 0, 1), R: R0, honda: 180, slack: 0.3, state: 0 };
    const w = ramp(t, P.via[0] + 200, tUp);
    if (w <= 0) return hang;
    let dir = V(H.x - head.x, 0, H.z - head.z);
    if (dir.lengthSq() < 1e-4) dir = V(-1, 0, 0);
    dir.normalize();
    // (the loop trails the hand: counterclockwise from above, so behind it is clockwise of it)
    const lag = -28 * DEG;
    const out = dir.clone().applyAxisAngle(V(0, 1, 0), lag);
    const n = V(0, 1, 0).addScaledVector(out, 0.14).add(V(0, 0, 0.12)).normalize();
    const c = H.clone().addScaledVector(out, -R0 * 0.92).add(V(0, 0.03, 0));
    let u = H.clone().sub(c); u.addScaledVector(n, -u.dot(n)).normalize();
    const v = new Vector3().crossVectors(n, u).normalize();
    const fly: Loop = { c, u, v, R: R0, honda: 180, slack: 0.3, state: 1 };
    if (w >= 1) return fly;
    return { c: hang.c.clone().lerp(fly.c, w), u: hang.u.clone().lerp(fly.u, w).normalize(), v: hang.v.clone().lerp(fly.v, w).normalize(), R: R0, honda: 180, slack: 0.3, state: w > 0.5 ? 1 : 0 };
  };
  const loopAt = (t: number, f: FkResult): Loop => {
    if (t < tRel) { const l = swingLoop(t, f); if (t > tThrow) l.slack = 0.5; rel = l; return l; }
    const r0 = rel ?? swingLoop(tRel, f);
    const land = { c: horns.clone().add(V(0, -0.02, 0)), u: V(0, 0, -1), v: V(-1, 0, 0) };
    if (t < tLand) {
      const s = (t - tRel) / (tLand - tRel);
      const c = r0.c.clone().lerp(land.c, s).add(V(0, 0.7 * 4 * s * (1 - s), 0));
      const u = r0.u.clone().lerp(land.u, ss(s)).normalize();
      let v = r0.v.clone().lerp(land.v, ss(s)); v.addScaledVector(u, -v.dot(u)).normalize();
      return { c, u, v, R: lerp(r0.R, 0.62, Math.min(1, s * 2)) - 0.12 * ss((s - 0.6) / 0.4), honda: 180 + 180 * ss(s), slack: 1, state: 2 };
    }
    // caught: round the horns, drawn tight by the pull
    const pw = pullW(t);
    return { c: land.c.clone().add(V(0, -0.06 * pw, -0.04 * pw)), u: land.u, v: land.v, R: lerp(0.5, 0.17, pw), honda: 360, slack: 1 - pw, state: 3 };
  };
  const rows = (t: number, f: FkResult): number[][] => {
    const L = loopAt(t, f);
    const fr = fistOf(f, 'r'), fl = fistOf(f, 'l');
    return [[Math.round(t), 0, 0, 0, 0, 0, 0, L.state, r3(L.R), r1(L.honda), r3(L.slack), ...[fr, fl, L.c, dm].flatMap((q) => [r3(q.x), r3(q.y), r3(q.z)]), ...[L.u, L.v].flatMap((q) => [r4(q.x), r4(q.y), r4(q.z)])]];
  };
  return { total, kind: 'lasso', seatKind: 'roping', frame, rows, gap: () => NaN, miss: () => NaN, events: ev, post };
}
void Quaternion;
