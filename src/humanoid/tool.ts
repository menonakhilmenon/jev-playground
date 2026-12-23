// Two-handed tool work (docs/tool.md): "sweep the floor", "mop the floor", "rake the leaves", "dig with a shovel",
// "paint a wall with a roller", "row a boat".
//
// Why: the pose library has no grip on a shaft and no stroke cycle. The router staged "sweep the floor" as a bow with
// the arms held forward (lean_forward + reach_forward, hand_on_hip), "dig with a shovel" as a bend with the arms
// hanging and a static squat, "paint a wall with a roller" as one arm held overhead, "row a boat" standing with the
// arms reaching / crossing (reach_forward / swing_back, lean_back). Nothing was held and nothing cycled.
//
// The run of the decision's working beats is staged here, solved per frame and played raw (a real-motion window, like
// instrument.ts / clap.ts). The tool is a line through both hands' grips (props.ts TOOL / shaftPlacement: the
// renderer draws the shaft through the two palms, the head a fixed distance below the top hand's grip); the solve puts
// the head where the work is (on the floor, in the ground, on the wall) and both palms on the shaft
// (floorreach.solveArm per frame: the palm's roll about the shaft and the elbow swivel carried from the previous
// frame, the elbows kept down, a jump of the elbow or the wrist costed, within the joints' ranges). The trunk leans
// further in when a hand falls short; the pelvis keeps the centre of mass over the loaded feet (the weight comes off a
// foot before it steps):
//   - broom: the top (left) hand at the chest, the lower (right) hand at the hip ~35 cm down the handle, the head on
//     the floor sweeping right to left in front (~1 Hz: a stroke in contact, a lifted return), the trunk bent ~30 deg
//     and turning with the stroke, the weight shifting, a small step forward every few strokes;
//   - mop: the same grip, wide side-to-side passes in a figure of eight, always on the floor, stepping back;
//   - rake: reaching the rake out (lifted), setting it down ~1.25 m ahead and pulling it back to ~0.85 m, the trunk
//     bending into the reach, lanes left / centre / right, stepping back every few strokes;
//   - shovel: the blade set in front of the right foot, the right foot up onto the blade's step and stomping it in, the
//     handle levered back, a squat with the lower hand slid down the shaft, the lift with the legs, a turn to the right
//     and the toss (the blade turned over, the load onto a pile), back to the spot (~3 s a cycle);
//   - roller: a hand roller on a wall ~0.6 m in front, strokes up and down a column (up onto the toes at the top, the
//     knees and the trunk bending at the bottom), a 30 cm side-step to the next column every four strokes; the painted
//     strips appear on the wall;
//   - oars: seated on the thwart of a rowboat (the clip starts in the boat), the feet on the stretcher, an oar in each
//     hand through its oarlock: the catch (leaning forward, the arms out), the drive (the back swings, the hands pull
//     to the lower ribs, the blades in the water), the finish (the hands press down, the blades out) and the recovery
//     (the hands away first, then the body rocks forward), ~25 strokes / min.
// Pure; browser-safe.
import { jointViolations, projectFeasible } from './anatomy/feasible.js';
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, clampEuler, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { lookAt, solveArm, type HandTarget } from './floorreach.js';
import { solveLeg } from './gait.js';
import { slerpEuler } from './motionlib/adapt.js';
import { JOINTS } from './types.js';
import { BOAT, GRIP_R, TOOL, type ShaftTool } from './props.js';

/** false = the old behaviour (the beat's picks; env HUMANOID_TOOL=0). */
export const TOOL_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TOOL !== '0' };

export type ToolKind = ShaftTool | 'oars';
export interface ToolSpec { kind: ToolKind }

// ---------- words ----------
/** Look-alike phrases: not tool work. */
const NOT_TOOL: RegExp[] = [
  /\b(?:sweep\w*|swept) (?:\w+ )?off (?:\w+ )?feet\b/,
  /\b(?:sweep\w*|swept) (?:\w+ ){0,3}with (?:his |her |their |your |my |a |the )?(?:eyes|gaze|glance|look|flashlight|torch|arms?|hands?|searchlight|binoculars)\b/,
  /\bsweeping (?:gaze|look|glance|gesture|bow|statement|changes?|view|vista|motion|generali[sz]ations?|reforms?|victory|curve|arc)\b/,
  /\b(?:sweep\w*|swept) (?:his |her |their |your |my |the |an? )?(?:arms?|hands?|hair|gaze|eyes|hat|cape|cloak|skirt|bangs|fringe|room with)\b/,
  /\bswept (?:away|up in|aside|back)\b/,
  /\b(?:sweep\w*|swept) (?:\w+ )?under the (?:rug|carpet)\b/,
  /\bdig\w* (?:in|into|through) (?:the |his |her |their |your |my |some |a |an )?(?:details?|data|numbers|research|records?|files?|archives?|history|past|pockets?|bag|purse|backpack|drawer|box|food|meal|plate|dinner|lunch|breakfast|it|this|that|code|problem|issue|topic|subject|story|case|memory|memories)\b/,
  /\bdig\w* in\b(?! (?:the |a |his |her |their |your |my )?(?:garden|ground|dirt|soil|sand|yard|earth|snow|mud|beach|field))/,
  /\bdig\w* (?:his|her|their|your|my) (?:heels|nails|fingers|elbows?|toes|claws|spurs)\b/,
  /\bdig\w* deep(?:er|ly)?\b(?! (?:hole|trench|pit|ditch))/,
  /\bdig\w* up (?:dirt on|information|info|the past|evidence|old|secrets|facts)\b/,
  /\b(?:a )?dig(?:s|ging)? at\b/,
  /\bshovel\w* (?:\w+ )?(?:food|cake|pasta|rice|cereal|popcorn|chips|noodles|it|candy|snacks)\b[^.;]{0,20}\b(?:in|into|down)\b/,
  /\brak(?:e|es|ed|ing) (?:it )?in\b/,
  /\brak(?:e|es|ed|ing) (?:his|her|their|your|my) (?:fingers|hands?|nails|eyes|gaze)\b/,
  /\brak(?:e|es|ed|ing) (?:\w+ )?over the coals\b/,
  /\braking (?:glance|light|look|gaze)\b/,
  /\bmop\w* (?:his |her |their |your |my |the )?(?:brow|forehead|face|sweat|tears|neck)\b/,
  /\bmops? of\b/,
  /\bmop\w* (?:up )?the floor with (?:him|her|them|his|her|their|the (?:competition|opponents?|other|rival|enemy)|an? (?:opponent|rival|enemy))\b/,
  /\bmop\w* up the competition\b/,
  /\browing (?:an? |the )?(?:argument|fight|quarrel|dispute)\b|\brow(?:s|ed|ing)? (?:with|over) (?:his|her|their|your|my|the|a|an)\b|\bhav\w* a row\b|\browing machine\b|\bergs?\b|\bergometer\b/,
];
const BROOM_W = /\bbroom(?:s|ing)?\b(?!stick)/;
const NOT_BROOM = /\b(?:rid\w*|fl(?:y|ies|ying|ew)) (?:on |upon |astride )?(?:a |the |his |her |their |your |my )?broom/;
const SWEEP_V = /\b(?:sweep(?:s|ing)?|swept)\b/;
const SWEEP_OBJ = /\b(?:sweep(?:s|ing)?|swept)\b(?: (?:up|out|off|away|clean|around))?(?: (?:the|a|his|her|their|your|my|some|all the|this|that|up the))? ?(?:floors?|ground|kitchen|porch|room|dust|dirt|leaves|deck|sidewalk|path|patio|garage|steps|stairs|yard|halls?|hallway|house|carpet|crumbs|sand|snow|debris|mess|glass|shop|barn|stable|street|courtyard|driveway|corners?|tiles?)\b/;
const ALONE = (v: string) => new RegExp(`\\b${v}\\b\\s*(?:$|[.,;!]|\\band\\b|\\bthen\\b|\\bslowly\\b|\\bquickly\\b|\\bhard\\b|\\bwith (?:a|the|his|her|their|your|my)\\b|\\bback and forth\\b|\\bside to side\\b|\\baround\\b|\\bup\\b)`);
const MOP_V = /\bmop(?:s|ping|ped)?\b/;
const MOP_OBJ = /\b(?:a|the|his|her|their|your|my|wet|string|old) mops?\b|\bmop(?:s|ping|ped)? (?:up )?(?:the |a |his |her |their |your |my |this |that )?(?:floors?|kitchen|bathroom|deck|hallway|hall|tiles?|spill|mess|puddle|water|room|ground|lobby)\b/;
const RAKE_V = /\brak(?:e|es|ing|ed)\b/;
const RAKE_OBJ = /\brak(?:e|es|ing|ed)\b[^.;]{0,25}\b(?:leaves|lawn|yard|garden|grass|soil|gravel|hay|beds?|sand|dirt|ground|pile)\b|\b(?:a|the|his|her|their|your|my|garden|leaf) rakes?\b/;
const SHOVEL_W = /\bshovel(?:s|ing|led|ling|ed)?\b|\bspades?\b/;
const DIG_V = /\b(?:dig(?:s|ging)?|dug)\b/;
const DIG_OBJ = /\b(?:dig(?:s|ging)?|dug)\b[^.;]{0,25}\b(?:holes?|trench\w*|ditch\w*|graves?|pits?|ground|dirt|soil|garden|earth|sand|snow|beds?|wells?|foundations?|tunnels?|yard|lawn|treasure|gold|potatoes|worms|mud|field|plot|clay)\b/;
const ROLLER_W = /\b(?:paint )?rollers?\b/;
const PAINT_V = /\bpaint(?:s|ing|ed)?\b/;
const PAINT_WALL = /\bpaint(?:s|ing|ed)?\b (?:the |a |his |her |their |your |my |this |that |some )?(?:\w+ )?(?:walls?|ceilings?|room|fence|house|garage|bedroom|kitchen|hallway|doors?)\b/;
const NOT_ROLLER = /\b(?:brush|paintbrush|spray\w*|fingers?|canvas|easel|picture|portrait|nails?|face|toenails|mural|watercolou?rs?)\b/;
const ROW_V = /\brow(?:s|ing|ed)?\b/;
const ROW_OBJ = /\brow(?:s|ing|ed)?\b[^.;]{0,25}\b(?:boats?|rowboats?|dinghy|dinghies|skiffs?|oars?|lake|river|pond|bay|sea|ashore|shore|downstream|upstream|harbou?r)\b|\browboats?\b|\b(?:the|a|his|her|their|your|my|two|pair of) oars\b|\brow,? row,? row\b/;
/** Not with oars (a canoe / kayak paddle is a different stroke): left alone. */
const NOT_ROW = /\b(?:canoe|kayak|paddl\w*|gondola|raft)\b/;

/** The tool work a prompt names, or undefined. */
export function toolOf(text: string): ToolSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  let s = s0;
  for (const re of NOT_TOOL) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const hits: { kind: ToolKind; at: number }[] = [];
  const add = (kind: ToolKind, re: RegExp) => { const m = re.exec(s); if (m) hits.push({ kind, at: m.index }); };
  if (!NOT_BROOM.test(s) && (BROOM_W.test(s) || SWEEP_OBJ.test(s) || ALONE('(?:sweep(?:s|ing)?|swept)').test(s))) add('broom', BROOM_W.test(s) && !SWEEP_V.test(s) ? BROOM_W : SWEEP_V);
  if (MOP_OBJ.test(s) || ALONE('mop(?:s|ping|ped)?').test(s)) add('mop', MOP_V);
  if (RAKE_OBJ.test(s) || ALONE('rak(?:e|es|ing|ed)').test(s)) add('rake', RAKE_V);
  if (SHOVEL_W.test(s) || DIG_OBJ.test(s)) add('shovel', SHOVEL_W.test(s) ? SHOVEL_W : DIG_V);
  if (PAINT_V.test(s) && (ROLLER_W.test(s) || (PAINT_WALL.test(s) && !NOT_ROLLER.test(s)))) add('roller', PAINT_V);
  if (!NOT_ROW.test(s) && (ROW_OBJ.test(s) || ALONE('row(?:s|ing)?').test(s) && /\b(?:boat|oar|lake|river|water|rowing)\w*/.test(s))) add('oars', ROW_V.test(s) ? ROW_V : /\boars?\b/);
  if (!hits.length) return undefined;
  hits.sort((a, b) => a.at - b.at);
  return { kind: hits[0].kind };
}

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string }[] } }
export type ToolRole = 'work' | 'drop';
export interface ToolBeat { beatIndex: number; role: ToolRole; budgetMs?: number }
export interface ToolRun { spec: ToolSpec; beats: ToolBeat[]; /** Rowing: seated in the boat from the clip's start. */ seated: boolean }

const OTHER_W = /\bjump\w*|\bleap\w*|\bhop(?:s|ping|ped)?\b|\bwalk(?:s|ing|ed)?\b(?! (?:back|backward|backwards))|\bstrut\w*|\brun(?:s|ning)?\b|\bjog\w*|\bdanc\w*|\bspin\w*|\btwirl\w*|\bkneel\w*|\bon (?:his|her|their|your|my|one|both) knees?\b|\btakes? a bow\b|\bbows?\b(?: (?:to|deeply|low))|\bwav(?:e|es|ing)\b|\bclap\w*|\bmarch\w*|\blies? down\b|\bfalls?\b|\bturns? around\b|\bpoint\w* (?:at|to)\b|\bsalut\w*|\bkick\w*|\bwip(?:e|es|ing) (?:his |her |their |your |my |the )?(?:brow|forehead|face|sweat)\b|\bstretch\w*|\bshrug\w*|\bcheer\w*|\bcelebrat\w*|\bfist pump\w*/;
const DROP_W = /\b(?:lean(?:s|ing)? on|rests? (?:on|it)|resting on|puts? (?:\w+ )?down|putting (?:\w+ )?down|sets? (?:\w+ )?down|drops?|lowers?|stops?|pauses?|admir\w*|surveys?|inspects?|steps? back to (?:look|admire)|looks? (?:at|over) (?:the |his |her |their |your |my )?(?:work|wall|floor|pile|hole|result|yard|lawn))\b/;
const WORK_W = /\bsweep\w*|\bswept\b|\bmop\w*|\brak(?:e|es|ing)\b|\bdig\w*|\bdug\b|\bshovel\w*|\bscoop\w*|\btoss\w*|\bpaint\w*|\broll\w*|\brow(?:s|ing)?\b|\bstroke\w*|\bpull\w*|\bpush\w*|\bstomp\w*/;
const STANDING_NOT = /^(?:squat|kneel_left|kneel_right|sit|jump_tuck|kick_right|march)$/;
const RISE_W = /\bstands? (?:back |straight )?up\b|\bgets? (?:out|up)\b|\bclimbs? out\b|\bsteps? out\b|\bjumps? (?:out|overboard)\b/;
const wordsOf = (d: { plan: PlanLike }, b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();

/**
 * The working run of a decision: from the first beat on the spot that does not do something else (walk, jump, kick,
 * kneel, wave, wipe the brow, ...) through the following beats, and a beat that puts the tool down / leans on it /
 * stops after them; a beat that does something else ends it. Rowing: the run must open the clip (it starts seated in
 * the boat) and takes every beat to the end unless one stands up / gets out.
 */
export function toolRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): ToolRun | undefined {
  if (!TOOL_STAGING.on || !d.plan) return undefined;
  const spec = toolOf(d.prompt);
  if (!spec) return undefined;
  const seated = spec.kind === 'oars';
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  // (on foot, a beat's small step is part of the work: the staging steps with the strokes itself)
  const still = (b: BeatLike) => (b.root ?? 'stay') === 'stay' || (spec.kind !== 'oars' && /^(?:back|walk_back|step_(?:forward|back|left|right))$/.test(b.root ?? ''));
  const onFeet = (b: BeatLike) => still(b) && (seated || !STANDING_NOT.test(b.poses?.legs ?? 'stand'));
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const out: ToolBeat[] = [];
  for (let k = 0; k < beats.length; k++) {
    const b = beats[k];
    const w = wordsOf(d, b);
    const other = OTHER_W.test(w) || (!seated && /\bsits?\b|\bsitting\b/.test(w)) || (seated && RISE_W.test(w));
    if (!out.length) {
      if (seated && k > 0) return undefined;
      if (onFeet(b) && !other) out.push({ beatIndex: b.beatIndex, role: 'work', budgetMs: budget(b) });
      else if (seated) return undefined;
      continue;
    }
    if (seated) { if (other) break; out.push({ beatIndex: b.beatIndex, role: 'work', budgetMs: budget(b) }); continue; }
    const drop = DROP_W.test(w) && !WORK_W.test(w.replace(DROP_W, ' '));
    if (!onFeet(b) || (other && !drop)) break;
    if (drop) { out.push({ beatIndex: b.beatIndex, role: 'drop', budgetMs: budget(b) }); break; }
    out.push({ beatIndex: b.beatIndex, role: 'work', budgetMs: budget(b) });
  }
  if (!out.some((b) => b.role === 'work')) return undefined;
  return { spec, beats: out, seated };
}

/** A move card anchors the plan: its own staging keeps it. */
export function toolBlockedByCard(plan: unknown): boolean {
  const a = (plan as { anchor?: { card?: { keyPoses?: unknown } } } | undefined)?.anchor;
  return !!a && typeof a === 'object' && !!a.card && Array.isArray(a.card.keyPoses);
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function toolParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/** The hands come onto the tool (ms) and off it; the blend from the previous pose. */
export const TOOL_MS = { raise: 700, lower: 650, blendIn: 260 } as const;
/** Working time (ms) of a run: the beats' budgets x1.3 within [min, max]. */
const WORK_SPAN: Record<ToolKind, [number, number]> = { broom: [6500, 9000], mop: [6500, 9000], rake: [6500, 9000], shovel: [8400, 10500], roller: [8800, 10500], oars: [8000, 10500] };
/**
 * Cycle numbers. Stroke ms: one sweep / mop / rake / shovel cycle (the stroke + its return), a roller stroke (up or
 * down), a rowing stroke (the catch to the next catch: 60000 / spm). Trunk pitch (deg forward, the hips' share + the
 * spine / chest). Broom / mop / rake heads in the feet's frame (m: x left, z ahead).
 */
export const SWEEP = { ms: [900, 1060] as const, contact: 0.58, from: [-0.42, 0.84] as const, to: [0.1, 0.9] as const, lift: 0.04, pitch: 28, yaw: 9, shift: 0.035, stepEvery: 3, step: 0.16 };
export const MOP = { ms: [1250, 1450] as const, half: 0.3, z: 0.78, eight: 0.07, pitch: 27, yaw: 14, shift: 0.04, stepEvery: 2, step: 0.2 };
export const RAKE = { ms: [1300, 1500] as const, near: 0.86, far: 1.26, lift: 0.07, lanes: [0.1, -0.04, -0.18] as const, pitch: [18, 40] as const, stepEvery: 3, step: 0.22 };
export const DIG = { ms: [2800, 3300] as const, spot: [-0.05, 0.56] as const, depth: 0.15, tilt: 12, lever: 22, squat: 0.22, toss: -42, pile: [-0.72, 0.62] as const };
export const PAINT = { ms: [900, 1050] as const, wall: 0.6, lo: 0.55, hi: 1.95, col: 0.3, perCol: 4, stepMs: 1420, toes: [8, 16] as const, bend: 36 };
export const ROW = { spm: [23, 27] as const, drive: 0.38, catch: 32, finish: -30, lean: [30, -20] as const, up: 0.2, down: 0.07 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const cosE = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * x));
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const FRAME_MS = 1000 / 30;
const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const armOf = (s: 'l' | 'r') => ARMS.filter((a) => a.startsWith(s));
const footQ = (yaw: number, pitch: number) => new Quaternion().setFromAxisAngle(V(0, 1, 0), yaw * DEG).multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), pitch * DEG));
const other = (s: 'l' | 'r') => (s === 'l' ? 'r' : 'l');
/** The palm point (face.ts PALM). */
export function palmOf(g: FkResult, s: 'l' | 'r'): Vector3 { return V(0, -0.06, 0.005).applyQuaternion(g.rot[`${s}_wrist`]).add(g.pos[`${s}_wrist`]); }
/** The palm's normal (the way it faces). */
export function palmNormalOf(g: FkResult, s: 'l' | 'r'): Vector3 { return V(s === 'l' ? -1 : 1, 0, 0).applyQuaternion(g.rot[`${s}_wrist`]).normalize(); }
/** The top hand of each tool (the other hand is lower on the shaft). */
export const TOP_HAND: Record<ShaftTool, 'l' | 'r'> = { broom: 'l', mop: 'l', rake: 'l', shovel: 'l', roller: 'r' };

/** A foot: the ankle's floor point (x, z), its yaw (deg), heel lift (deg, + = up on the toes) and swing lift (m). */
interface Foot { x: number; z: number; yaw: number; heel: number; lift: number; /** On a raised surface (the shovel's step): the sole's height. */ y?: number; /** The weight on it (0..1): off before a step lifts it, back on after it lands. */ load?: number }
const COM_W: Partial<Record<JointName, number>> = { hips: 0.14, spine: 0.1, chest: 0.16, neck: 0.03, head: 0.08, l_shoulder: 0.03, l_elbow: 0.025, l_wrist: 0.015, r_shoulder: 0.03, r_elbow: 0.025, r_wrist: 0.015, l_hip: 0.1, l_knee: 0.05, l_ankle: 0.015, r_hip: 0.1, r_knee: 0.05, r_ankle: 0.015 };
/** The centre of mass (judge/beats.ts COM_WEIGHTS) of a pose on a root. */
function comOf(j: JointPose, root: { x: number; y: number; z: number; yaw: number }): Vector3 {
  const g = fkFull(j, root);
  const c = V(0, 0, 0);
  let w = 0;
  for (const [n, k] of Object.entries(COM_W) as [JointName, number][]) { c.addScaledVector(g.pos[n], k); w += k; }
  return c.multiplyScalar(1 / w);
}
/** Where the centre of mass should be: over the feet by their load, a little ahead of the ankles (the soles' middle). */
function supportOf(feet: Record<'l' | 'r', Foot>): { x: number; z: number } {
  const wl = Math.max(0.15, feet.l.load ?? 1), wr = Math.max(0.15, feet.r.load ?? 1);
  return { x: (feet.l.x * wl + feet.r.x * wr) / (wl + wr), z: (feet.l.z * wl + feet.r.z * wr) / (wl + wr) + 0.04 };
}
/** A frame of the work: the feet, the pelvis (over the feet's midpoint + dx / dz), the trunk, the tool, the gaze. */
interface Plan {
  feet: Record<'l' | 'r', Foot>;
  pelvis: { dx: number; dz: number; drop: number; pitch: number; yaw: number; roll: number };
  trunk: { pitch: number; yaw: number; roll: number };
  /** The tool's head point (the floor contact / the blade's tip / the roller's centre), its shaft direction (up the shaft), its across axis, the lower grip. */
  tool?: { head: Vector3; z: Vector3; across?: Vector3; low: number };
  /** Rowing: the oar handles (each hand's grip on the handle's axis). */
  oars?: Record<'l' | 'r', Vector3>;
  look: Vector3;
}
interface Step { s: 'l' | 'r'; t0: number; t1: number; dx: number; dz: number }

export interface ToolKey { tMs: number; joints: JointPose; offset: { x: number; z: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface ToolHeld { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number }
/** Props on the floor (the boat, the wall, paint strips, the pile), in the run's frame (x left, z ahead of the start). */
export interface ToolSeat { kind: string; x: number; z: number; yaw: number; h: number; t0: number; t1: number; w?: number; lo?: number }
export interface ToolRoutine {
  keys: ToolKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The hands on the tool (ms from the run's start). */
  workMs: [number, number];
  /** Stroke starts (ms): sweep / mop pass / rake pull / dig cycle / roller stroke / rowing catch. */
  strokesMs: number[];
  held: ToolHeld[];
  seats: ToolSeat[];
  /** The run ends working (the clip's last beat): the window plays to the clip's end. */
  endsUp: boolean;
  /** The head of the tool on its surface (ms from the run's start): the contact phases. */
  contactMs: [number, number][];
  /** Per key: the arm solves' palm errors (m: left, right) onto their grips. */
  gripErr: [number, number][];
}
export interface ToolInput { run: ToolRun; from: JointPose; rest: JointPose; seed?: number; endDown?: boolean }

/** The run's working time (ms). */
export function workSpanMs(run: ToolRun): number {
  const span = WORK_SPAN[run.spec.kind];
  const budget = run.beats.filter((b) => b.role === 'work').reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
  return Math.round(Math.max(span[0], Math.min(span[1], budget * 1.3)));
}

/** The weight comes off a foot this long before its step lifts it, and back on after it lands (ms). */
const SHIFT_MS = 260;
/** Footsteps over time: each foot's spot after the steps before t, the swing inside a step (the foot moves only while it is off the floor), its load. */
function footTrack(init: Record<'l' | 'r', { x: number; z: number; yaw: number }>, steps: Step[]) {
  return (s: 'l' | 'r', t: number): Foot => {
    let x = init[s].x, z = init[s].z, lift = 0, load = 1;
    for (const st of steps) {
      if (st.s !== s) continue;
      load = Math.min(load, Math.max(ss((st.t0 - 100 - t) / SHIFT_MS), ss((t - st.t1) / SHIFT_MS)));
      if (t < st.t0) continue;
      const u = clamp01((t - st.t0) / (st.t1 - st.t0));
      x += st.dx * ss((u - 0.15) / 0.7);
      z += st.dz * ss((u - 0.15) / 0.7);
      if (u > 0 && u < 1) lift = Math.max(lift, 0.05 * Math.sin(Math.PI * u));
    }
    return { x, z, yaw: init[s].yaw, heel: 0, lift, load };
  };
}
/** A step pair: the first foot, then the other once the first has landed and taken the weight. */
const stepPair = (first: 'l' | 'r', t0: number, dx: number, dz: number): Step[] => [
  { s: first, t0, t1: t0 + 420, dx, dz },
  { s: first === 'l' ? 'r' : 'l', t0: t0 + 420 + 2 * SHIFT_MS, t1: t0 + 840 + 2 * SHIFT_MS, dx, dz },
];

export function toolRoutine(inp: ToolInput): ToolRoutine {
  const { run, rest } = inp;
  const kind = run.spec.kind;
  const seated = kind === 'oars';
  const R = rng((inp.seed ?? 0) * 7919 + 307);
  const endDown = !seated && (inp.endDown ?? run.beats.some((b) => b.role === 'drop'));
  const P = workSpanMs(run);
  const a0: number = seated ? 0 : TOOL_MS.raise, a1 = a0 + P;
  const total = Math.round(a1 + (endDown ? TOOL_MS.lower : 0));
  const lowerAt = endDown ? a1 : undefined;
  const fr = fkFull(rest, ZERO);
  const restFeet = { l: { x: fr.pos.l_ankle.x, z: fr.pos.l_ankle.z, yaw: 0 }, r: { x: fr.pos.r_ankle.x, z: fr.pos.r_ankle.z, yaw: 0 } };
  const strokes: number[] = [];
  const contacts: [number, number][] = [];
  const held: ToolHeld[] = [];
  const seats: ToolSeat[] = [];
  const top: 'l' | 'r' = kind === 'oars' ? 'l' : TOP_HAND[kind];
  const T = kind === 'oars' ? undefined : TOOL[kind];

  // ---------- the programs: the plan at work time tau (0..P) ----------
  let program: (tau: number) => Plan;
  if (kind === 'broom' || kind === 'mop' || kind === 'rake') {
    const cfg = kind === 'broom' ? SWEEP : kind === 'mop' ? MOP : RAKE;
    const Tc = lerp(cfg.ms[0], cfg.ms[1], R());
    const n = Math.max(3, Math.round(P / Tc));
    const Tcy = P / n;
    const init = { l: { ...restFeet.l, yaw: 6 }, r: { ...restFeet.r, yaw: -8 } };
    // steps: the broom moves forward over the floor, the mop and the rake back (in the return / the reach)
    const steps: Step[] = [];
    const every = cfg.stepEvery, len = cfg.step * (kind === 'broom' ? 1 : -1);
    for (let c = every - 1; c < n - 1; c += every) {
      const t0 = (c + (kind === 'broom' ? 0.45 : kind === 'rake' ? 0.02 : 0.2)) * Tcy;
      if (t0 + 1400 < P) steps.push(...stepPair(kind === 'broom' ? 'l' : 'r', t0, 0, len));
    }
    const feetAt = footTrack(init, steps);
    for (let c = 0; c < n; c++) strokes.push(a0 + c * Tcy + (kind === 'rake' ? 0.38 * Tcy : 0));
    if (kind === 'mop') for (let c = 0; c < n; c++) strokes.push(a0 + (c + 0.5) * Tcy);
    strokes.sort((x, y) => x - y);
    program = (tau) => {
      const l = feetAt('l', tau), r = feetAt('r', tau);
      const bx = (l.x + r.x) / 2, bz = (l.z + r.z) / 2;
      const c = Math.min(n - 1, Math.floor(tau / Tcy));
      const u = clamp01((tau - c * Tcy) / Tcy);
      let hx: number, hz: number, lift = 0, e: number, plan: Plan;
      if (kind === 'broom') {
        // the stroke in contact (right to left), the lifted return
        if (u < SWEEP.contact) e = 0.6 * cosE(u / SWEEP.contact) + 0.4 * (u / SWEEP.contact);
        else { const v = (u - SWEEP.contact) / (1 - SWEEP.contact); e = 1 - cosE(v); lift = SWEEP.lift * Math.sin(Math.PI * v); }
        hx = lerp(SWEEP.from[0], SWEEP.to[0], e); hz = lerp(SWEEP.from[1], SWEEP.to[1], e) + 0.06 * Math.sin(Math.PI * e);
        const sx = 2 * e - 1;
        plan = {
          feet: { l, r },
          pelvis: { dx: SWEEP.shift * sx, dz: -0.02, drop: 0.05 + 0.008 * Math.sin(2 * Math.PI * u), pitch: 7, yaw: 0.3 * SWEEP.yaw * sx, roll: 1.5 * sx },
          trunk: { pitch: SWEEP.pitch - 7, yaw: 0.7 * SWEEP.yaw * sx, roll: 0 },
          tool: { head: V(bx + hx, lift, bz + hz), z: V(0, 0, 0), low: T!.low },
          look: V(bx + hx * 0.7, 0, bz + hz),
        };
        plan.tool!.z = V(bx + 0.12 + 0.05 * sx, 1.08, bz + 0.38).sub(plan.tool!.head).normalize();
      } else if (kind === 'mop') {
        const x = -MOP.half * Math.cos(2 * Math.PI * u);
        hx = x; hz = MOP.z + MOP.eight * Math.sin(4 * Math.PI * u);
        const sx = x / MOP.half;
        plan = {
          feet: { l, r },
          pelvis: { dx: MOP.shift * sx, dz: -0.02, drop: 0.05, pitch: 6, yaw: 0.3 * MOP.yaw * sx, roll: 1.5 * sx },
          trunk: { pitch: MOP.pitch - 6, yaw: 0.7 * MOP.yaw * sx, roll: 0 },
          tool: { head: V(bx + hx, 0, bz + hz), z: V(0, 0, 0), low: T!.low },
          look: V(bx + hx * 0.7, 0, bz + hz),
        };
        plan.tool!.z = V(bx + 0.1 + 0.08 * sx, 1.08, bz + 0.36).sub(plan.tool!.head).normalize();
      } else {
        // the reach (lifted), the set-down, the pull back to the feet in contact
        const lane = RAKE.lanes[c % RAKE.lanes.length];
        // (the reach is shorter while a foot is off the floor or unloaded: the weight is on one foot)
        const both = Math.min(l.load ?? 1, r.load ?? 1);
        const N = V(lane, 0, RAKE.near), F = V(lane + 0.05, 0, lerp(RAKE.near, RAKE.far, lerp(0.2, 1, both)));
        let rf: number;
        if (u < 0.32) { const v = u / 0.32; rf = cosE(v); lift = RAKE.lift * Math.sin(Math.PI * v); }
        else if (u < 0.38) rf = 1;
        else { const v = (u - 0.38) / 0.62; rf = 1 - (0.5 * v + 0.5 * cosE(v)); }
        // the previous lane's near point to this lane's far point
        const prevLane = RAKE.lanes[(c + RAKE.lanes.length - 1) % RAKE.lanes.length];
        const nx = u < 0.32 ? lerp(c === 0 ? lane : prevLane, lane, cosE(u / 0.32)) : lane;
        hx = lerp(nx, F.x, rf); hz = lerp(N.z, F.z, rf);
        const yaw = (Math.atan2(hx, 0.9) / DEG) * 0.6;
        plan = {
          feet: { l, r },
          pelvis: { dx: 0, dz: lerp(-0.03, 0.03, rf), drop: lerp(0.04, 0.08, rf), pitch: lerp(5, 11, rf), yaw: 0.35 * yaw, roll: 0 },
          trunk: { pitch: lerp(RAKE.pitch[0], RAKE.pitch[1], rf) - lerp(5, 11, rf), yaw: 0.65 * yaw, roll: 0 },
          tool: { head: V(bx + hx, lift, bz + hz), z: V(0, 0, 0), low: T!.low },
          look: V(bx + hx * 0.8, 0, bz + hz),
        };
        plan.tool!.z = V(bx + 0.1 + hx * 0.4, lerp(1.0, 0.96, rf), bz + lerp(0.46, 0.52, rf)).sub(plan.tool!.head).normalize();
      }
      return plan;
    };
    held.push({ object: kind, kind: 'shaft', side: top, t0: Math.round(a0 - 120), t1: lowerAt === undefined ? -1 : Math.round(lowerAt + 120) });
    for (let c = 0; c < n; c++) {
      if (kind === 'broom') contacts.push([a0 + c * Tcy + 40, a0 + (c + SWEEP.contact) * Tcy - 40]);
      else if (kind === 'mop') contacts.push([a0 + c * Tcy, a0 + (c + 1) * Tcy]);
      else contacts.push([a0 + (c + 0.38) * Tcy + 40, a0 + (c + 1) * Tcy - 40]);
    }
  } else if (kind === 'shovel') {
    const Tc = lerp(DIG.ms[0], DIG.ms[1], R());
    const n = Math.max(2, Math.round(P / Tc));
    const Tcy = P / n;
    const init = { l: { ...restFeet.l, yaw: 8 }, r: { ...restFeet.r, yaw: -4 } };
    const bx = (init.l.x + init.r.x) / 2, bz = (init.l.z + init.r.z) / 2;
    const D = V(bx + DIG.spot[0], 0, bz + DIG.spot[1]);
    const K = [0, 0.1, 0.22, 0.38, 0.48, 0.6, 0.74, 0.86, 1];
    const tilt = (deg: number) => V(0, Math.cos(deg * DEG), -Math.sin(deg * DEG));
    const X0 = V(-1, 0, 0);
    const roll = (x: Vector3, z: Vector3, deg: number) => x.clone().applyAxisAngle(z, deg * DEG);
    const buried = D.clone().add(V(0, -DIG.depth, 0)).addScaledVector(tilt(DIG.tilt), 0.03);
    /** A key held by the top hand's grip (the D-handle) and the shaft's direction: the blade's tip below it. */
    const byTop = (top: Vector3, z: Vector3) => { const zz = z.clone().normalize(); return { head: top.clone().addScaledVector(zz, -TOOL.shovel.top), z: zz }; };
    const lift = byTop(V(bx + 0.02, 0.9, bz + 0.26), V(0.17, 0.63, -0.85));
    const toss = byTop(V(bx - 0.08, 0.96, bz + 0.3), V(0.55, 0.5, -0.6));
    // the keys of a cycle: the tip, the shaft, the across axis, the lower grip
    const TK = [
      { head: D, z: tilt(DIG.tilt), x: X0, low: T!.low },
      { head: D, z: tilt(DIG.tilt), x: X0, low: T!.low },
      { head: D, z: tilt(DIG.tilt + 2), x: X0, low: T!.low },
      { head: buried, z: tilt(DIG.tilt + 4), x: X0, low: T!.low + 0.06 },
      { head: buried, z: tilt(DIG.tilt + 8), x: X0, low: T!.low + 0.06 },
      { head: buried.clone().add(V(0, 0.03, -0.02)), z: tilt(DIG.lever), x: X0, low: T!.low + 0.02 },
      { ...lift, x: X0, low: TOOL.shovel.lowLift },
      { ...toss, x: X0, low: TOOL.shovel.lowLift + 0.1 },
      { head: D, z: tilt(DIG.tilt), x: X0, low: T!.low },
    ];
    // (the toss turns the blade over: the across axis rolls about the shaft at the end of the swing)
    const BK = [
      { drop: 0.07, pitch: 26, yaw: -6, dx: 0, dz: 0 },
      { drop: 0.06, pitch: 24, yaw: -6, dx: 0.02, dz: 0 },
      { drop: 0.04, pitch: 22, yaw: -4, dx: 0.05, dz: 0.01 },
      { drop: 0.11, pitch: 30, yaw: -4, dx: 0.0, dz: 0.03 },
      { drop: 0.15, pitch: 32, yaw: -4, dx: -0.01, dz: 0 },
      { drop: DIG.squat, pitch: 34, yaw: -6, dx: 0, dz: -0.07 },
      { drop: 0.14, pitch: 38, yaw: -10, dx: -0.01, dz: -0.03 },
      { drop: 0.08, pitch: 30, yaw: DIG.toss, dx: -0.04, dz: 0 },
      { drop: 0.07, pitch: 26, yaw: -6, dx: 0, dz: 0 },
    ];
    const seg = (u: number) => { let i = 0; while (i < K.length - 2 && u >= K[i + 1]) i++; return { i, v: (u - K[i]) / (K[i + 1] - K[i]) }; };
    for (let c = 0; c < n; c++) strokes.push(a0 + c * Tcy);
    program = (tau) => {
      const c = Math.min(n - 1, Math.floor(tau / Tcy));
      const u = clamp01((tau - c * Tcy) / Tcy);
      const { i, v } = seg(u);
      const e = cosE(v);
      const A = TK[i], B = TK[i + 1];
      const head = A.head.clone().lerp(B.head, e);
      const z = A.z.clone().lerp(B.z, e).normalize();
      let x = A.x.clone().lerp(B.x, e);
      // the dump: the blade turns over (110 deg about the shaft) at the end of the swing, back on the return
      const dump = u < 0.74 ? 0 : u < 0.86 ? ss((u - 0.8) / 0.06) : 1 - ss((u - 0.86) / 0.08);
      x = roll(x.addScaledVector(z, -x.dot(z)).normalize(), z, 110 * dump);
      const b0 = BK[i], b1 = BK[i + 1];
      const drop = lerp(b0.drop, b1.drop, e), pitch = lerp(b0.pitch, b1.pitch, e), yaw = lerp(b0.yaw, b1.yaw, e);
      // the right foot: up onto the blade's step (0.10-0.22), stomping it in (to 0.38), back down to the floor (0.48)
      const l: Foot = { ...init.l, heel: 0, lift: 0 };
      let r: Foot = { ...init.r, heel: 0, lift: 0, load: Math.max(1 - ss((u - 0.03) / 0.07), ss((u - 0.48) / 0.07)) };
      const stepPt = (h: Vector3, zz: Vector3) => h.clone().addScaledVector(zz, TOOL.shovel.blade - 0.02);
      const onStep = (h: Vector3, zz: Vector3): Foot => { const p = stepPt(h, zz); return { x: p.x, z: p.z - 0.07, yaw: init.r.yaw, heel: 0, lift: 0, y: p.y }; };
      if (u >= 0.1 && u < 0.22) {
        const w = cosE((u - 0.1) / 0.12);
        const tgt = onStep(TK[2].head, TK[2].z);
        r = { x: lerp(init.r.x, tgt.x, w), z: lerp(init.r.z, tgt.z, w), yaw: init.r.yaw, heel: 0, lift: 0, y: lerp(0, tgt.y! + 0.03, w) + 0.06 * Math.sin(Math.PI * w), load: 0 };
      } else if (u >= 0.22 && u < 0.38) {
        const s = onStep(head, z);
        // the stomp: onto the step, then pushing it down with the blade
        r = { ...s, y: s.y! + 0.03 * (1 - ss((u - 0.22) / 0.04)), load: 0 };
      } else if (u >= 0.38 && u < 0.48) {
        const w = cosE((u - 0.38) / 0.1);
        const s = onStep(TK[3].head, TK[3].z);
        r = { x: lerp(s.x, init.r.x, w), z: lerp(s.z, init.r.z, w), yaw: init.r.yaw, heel: 0, lift: 0, y: lerp(s.y!, 0, w) + 0.05 * Math.sin(Math.PI * w), load: 0 };
      }
      const onFoot = u >= 0.2 && u < 0.4 ? Math.min(ss((u - 0.2) / 0.06), 1 - ss((u - 0.34) / 0.06)) : 0;
      return {
        feet: { l, r },
        pelvis: { dx: lerp(b0.dx, b1.dx, e) + 0.03 * onFoot, dz: lerp(b0.dz, b1.dz, e), drop, pitch: pitch * 0.35, yaw: yaw * 0.35, roll: 0 },
        trunk: { pitch: pitch * 0.65, yaw: yaw * 0.65, roll: 0 },
        tool: { head, z, across: x, low: lerp(A.low, B.low, e) },
        look: u < 0.74 ? D.clone() : head.clone().add(V(0, -0.3, 0)),
      };
    };
    held.push({ object: 'shovel', kind: 'shaft', side: top, t0: Math.round(a0 - 120), t1: lowerAt === undefined ? -1 : Math.round(lowerAt + 120) });
    for (let c = 0; c < n; c++) {
      held.push({ object: 'dirt', kind: 'dirt', side: top, t0: Math.round(a0 + (c + 0.6) * Tcy), t1: Math.round(a0 + (c + 0.83) * Tcy) });
      contacts.push([a0 + c * Tcy + 20, a0 + (c + 0.5) * Tcy]);
    }
    seats.push({ kind: 'pile', x: bx + DIG.pile[0], z: bz + DIG.pile[1], yaw: 0, h: 0, t0: Math.round(a0 + 0.84 * Tcy), t1: -1 });
  } else if (kind === 'roller') {
    const Ts = lerp(PAINT.ms[0], PAINT.ms[1], R());
    const colMs = PAINT.perCol * Ts + PAINT.stepMs;
    const nCol = Math.max(1, Math.round((P + PAINT.stepMs) / colMs));
    // the strokes fill the working time (the last column may end early: it holds the last stroke's end)
    const strokeTs = (P - (nCol - 1) * PAINT.stepMs) / (nCol * PAINT.perCol);
    const init = { l: { ...restFeet.l, yaw: 6 }, r: { ...restFeet.r, yaw: -6 } };
    const zw = PAINT.wall;
    const steps: Step[] = [];
    const colStart = (k: number) => k * (PAINT.perCol * strokeTs + PAINT.stepMs);
    for (let k = 1; k < nCol; k++) {
      const s0 = colStart(k) - PAINT.stepMs;
      steps.push(...stepPair('r', s0 - 60, -PAINT.col, 0));
    }
    const feetAt = footTrack(init, steps);
    const xc = (k: number) => -PAINT.col * k - 0.02;
    // stroke heights: from mid-height up first, then down / up / down
    const ys = [1.0, PAINT.hi, PAINT.lo, PAINT.hi, PAINT.lo];
    for (let k = 0; k < nCol; k++) for (let s = 0; s < PAINT.perCol; s++) strokes.push(a0 + colStart(k) + s * strokeTs);
    program = (tau) => {
      const l = feetAt('l', tau), r = feetAt('r', tau);
      const bx = (l.x + r.x) / 2;
      const k = Math.min(nCol - 1, Math.floor(tau / (PAINT.perCol * strokeTs + PAINT.stepMs)));
      let local = tau - colStart(k);
      let x = xc(k), y: number, off = 0;
      if (local > PAINT.perCol * strokeTs && k < nCol - 1) {
        // the side-step to the next column: the roller off the wall, across at mid height
        const v = (local - PAINT.perCol * strokeTs) / PAINT.stepMs;
        x = lerp(xc(k), xc(k + 1), cosE(v));
        y = lerp(ys[PAINT.perCol], 1.0, cosE(v));
        off = 0.04 * Math.sin(Math.PI * v);
      } else {
        local = Math.min(local, PAINT.perCol * strokeTs);
        const s = Math.min(PAINT.perCol - 1, Math.floor(local / strokeTs));
        const v = clamp01((local - s * strokeTs) / strokeTs);
        y = lerp(ys[s], ys[s + 1], 0.55 * cosE(v) + 0.45 * v);
      }
      const head = V(x, y, zw - TOOL.roller.r - 0.004 - off);
      const up = ss((y - 1.6) / 0.3), bend = ss((0.98 - y) / 0.42);
      // up on the toes (the right heel higher; the left foot's rise stays within the grounding): the ankle rises about the toe
      const heelL = PAINT.toes[0] * up, heelR = PAINT.toes[1] * up;
      const rise = 0.17 * Math.sin(heelL * DEG) + 0.08 * (1 - Math.cos(heelL * DEG));
      const pitch = lerp(PAINT.bend, -3, clamp01((y - PAINT.lo) / (PAINT.hi - PAINT.lo))) * (1 - 0.3 * up);
      const zDes = V(x - 0.06 + (bx - x) * 0.2, Math.max(0.82, Math.min(1.66, y - 0.36)), lerp(0.26, 0.32, bend) + 0.03 * up);
      return {
        feet: { l: { ...l, heel: heelL }, r: { ...r, heel: heelR } },
        pelvis: { dx: (x - bx) * 0.15, dz: -0.08 * bend + 0.03 * up, drop: 0.15 * bend - rise, pitch: pitch * 0.35, yaw: (Math.atan2(x - bx, 0.6) / DEG) * 0.2, roll: 0 },
        trunk: { pitch: pitch * 0.65, yaw: (Math.atan2(x - bx, 0.6) / DEG) * 0.4, roll: 0 },
        tool: { head, z: zDes.sub(head).normalize(), low: T!.low },
        look: head.clone(),
      };
    };
    held.push({ object: 'roller', kind: 'shaft', side: top, t0: Math.round(a0 - 120), t1: lowerAt === undefined ? -1 : Math.round(lowerAt + 120) });
    const span = Math.abs(xc(nCol - 1) - xc(0));
    seats.push({ kind: 'wall', x: (xc(0) + xc(nCol - 1)) / 2, z: zw, yaw: 0, h: 2.5, t0: 0, t1: -1, w: Math.round((3.0 + span) * 100) / 100 });
    for (let k = 0; k < nCol; k++) {
      const c0 = a0 + colStart(k);
      seats.push({ kind: 'paint', x: xc(k), z: zw, yaw: 0, h: PAINT.hi + 0.11, lo: 0.88, t0: Math.round(c0 + strokeTs), t1: -1, w: TOOL.roller.w });
      seats.push({ kind: 'paint', x: xc(k), z: zw, yaw: 0, h: PAINT.hi + 0.11, lo: PAINT.lo - 0.11, t0: Math.round(c0 + 2 * strokeTs), t1: -1, w: TOOL.roller.w });
      contacts.push([c0 + 30, c0 + PAINT.perCol * strokeTs - 30]);
    }
  } else {
    // ---- rowing: seated on the thwart, the feet on the stretcher, an oar per hand ----
    const spm = lerp(ROW.spm[0], ROW.spm[1], R());
    const Tc0 = 60000 / spm;
    const n = Math.max(3, Math.round((P - 600) / Tc0));
    const Tcy = (P - 600) / n;
    const L = BOAT.inboard;
    const handle = (s: 'l' | 'r', phi: number, dh: number) => {
      const k = s === 'l' ? 1 : -1;
      const eps = Math.asin(Math.max(-0.9, Math.min(0.9, dh / L)));
      return V(k * BOAT.lockX - k * L * Math.cos(phi * DEG) * Math.cos(eps), BOAT.lockY + L * Math.sin(eps), BOAT.lockZ + L * Math.sin(phi * DEG) * Math.cos(eps));
    };
    for (let c = 0; c < n; c++) strokes.push(600 + c * Tcy);
    program = (tau) => {
      // the first 0.6 s: from the rest on the oars (the hands at the finish) forward to the first catch
      let phi: number, dh: number, lean: number;
      if (tau < 600) {
        const v = cosE(tau / 600);
        phi = lerp(0, ROW.catch, v); dh = ROW.down; lean = lerp(0, ROW.lean[0], v);
      } else {
        const c = Math.min(n - 1, Math.floor((tau - 600) / Tcy));
        const u = clamp01((tau - 600 - c * Tcy) / Tcy);
        if (u < ROW.drive) {
          const v = u / ROW.drive;
          // the drive: the blades in (the hands up fast at the catch), the back swings, the arms draw in last
          phi = lerp(ROW.catch, ROW.finish, 0.35 * v + 0.65 * cosE(v));
          dh = lerp(ROW.down, ROW.up, ss(v / 0.14)) - (ROW.up - ROW.down) * ss((v - 0.9) / 0.1);
          lean = lerp(ROW.lean[0], ROW.lean[1], ss((v - 0.05) / 0.8));
        } else {
          const v = (u - ROW.drive) / (1 - ROW.drive);
          // the recovery: the hands away first, then the body rocks forward
          phi = lerp(ROW.finish, ROW.catch, cosE(Math.min(1, v / 0.85)));
          dh = ROW.down;
          lean = lerp(ROW.lean[1], ROW.lean[0], ss((v - 0.18) / 0.62));
        }
      }
      const foot = (s: 'l' | 'r'): Foot => ({ x: (s === 'l' ? 1 : -1) * BOAT.footX, z: BOAT.footZ, yaw: 0, heel: 0, lift: 0 });
      return {
        feet: { l: foot('l'), r: foot('r') },
        pelvis: { dx: 0, dz: 0, drop: 0.95 - 0.135 - BOAT.seat, pitch: lean * 0.45, yaw: 0, roll: 0 },
        trunk: { pitch: lean * 0.55, yaw: 0, roll: 0 },
        oars: { l: handle('l', phi, dh), r: handle('r', phi, dh) },
        look: V(0, 0.9, 3),
      };
    };
    for (const s of ['l', 'r'] as const) held.push({ object: 'oar', kind: 'oar', side: s, t0: 0, t1: -1 });
    seats.push({ kind: 'boat', x: 0, z: 0, yaw: 0, h: BOAT.seat, t0: 0, t1: -1 });
    for (let c = 0; c < n; c++) contacts.push([600 + c * Tcy, 600 + (c + ROW.drive) * Tcy]);
  }

  // ---------- the body at t: the program, stepped into from the rest stance and back out ----------
  const work = (t: number) => program(Math.max(0, Math.min(P, t - a0)));
  /** The stance weight (0..1): the body into the work's posture (and out of it on the lowering). */
  const stAt = (t: number) => (seated ? 1 : Math.min(ss(t / a0), lowerAt !== undefined ? 1 - ss((t - lowerAt) / TOOL_MS.lower) : 1));
  /** The hands on the tool (0..1). */
  const upAt = (t: number) => (seated ? 1 : Math.min(ss((t - 60) / (a0 - 60)), lowerAt !== undefined ? 1 - ss((t - lowerAt) / (TOOL_MS.lower * 0.8)) : 1));
  /** The feet: the program's (the stance is the rest stance: no step into it or out of it); the yaw turned in with the stance. */
  const footAt = (s: 'l' | 'r', t: number, plan: Plan): Foot => {
    const f = plan.feet[s];
    if (seated) return f;
    const w = stAt(t);
    return { ...f, yaw: f.yaw * w, heel: f.heel * w };
  };

  // the grip of each hand (chosen once per run at a reference frame): the palm's turn about the shaft, the index
  // side toward the head (-1) or the top (+1), the elbow swivel
  const grip: Record<'l' | 'r', { th: number; u: number; sw: number }> = { l: { th: 0, u: 1, sw: 0 }, r: { th: 0, u: 1, sw: 0 } };
  const swPrev: Record<'l' | 'r', number> = { l: 0, r: 0 };
  /** The previous frame's elbows (the run's frame): a solve that jumps from them (a wrist-limit branch) costs. */
  const elPrev: Record<'l' | 'r', Vector3 | undefined> = { l: undefined, r: undefined };
  const wrPrev: Record<'l' | 'r', Euler | undefined> = { l: undefined, r: undefined };
  const thPrev: Record<'l' | 'r', number> = { l: 0, r: 0 };
  const nPrev: Partial<Record<'l' | 'r', Vector3>> = {};

  /** The body (no arms) at t; the root (x, y, z) and the plan. */
  const bodyAt = (t: number, more = 0, shift = { x: 0, z: 0 }) => {
    const plan = work(t);
    const st = stAt(t);
    const l = footAt('l', t, plan), r = footAt('r', t, plan);
    const j = { ...rest } as JointPose;
    // (more: the reach's own bend, deg: the trunk leans further in and the knees give when a hand falls short)
    const pv = { ...plan.pelvis, pitch: plan.pelvis.pitch + more * 0.3, drop: plan.pelvis.drop + more * 0.002 }, tr = { ...plan.trunk, pitch: plan.trunk.pitch + more * 0.7 };
    const w = seated ? 1 : st;
    const mx = (l.x + r.x) / 2, mz = (l.z + r.z) / 2;
    // seated: the pelvis over the thwart's centre
    const root = seated ? { x: 0, y: -pv.drop, z: 0, yaw: 0 } : { x: mx + pv.dx * w + shift.x, y: -pv.drop * w, z: mz + pv.dz * w + shift.z, yaw: 0 };
    j.hips = clampEuler('hips', [rest.hips[0] + pv.pitch * w, rest.hips[1] + pv.yaw * w, rest.hips[2] + pv.roll * w]);
    j.spine = clampEuler('spine', [rest.spine[0] + tr.pitch * 0.55 * w, rest.spine[1] + tr.yaw * 0.5 * w, rest.spine[2] + tr.roll * 0.5 * w]);
    j.chest = clampEuler('chest', [rest.chest[0] + tr.pitch * 0.45 * w, rest.chest[1] + tr.yaw * 0.5 * w, rest.chest[2] + tr.roll * 0.5 * w]);
    for (const s of ['l', 'r'] as const) {
      const f = s === 'l' ? l : r;
      // the heel lifts about the toe (the toe stays on its spot); a raised sole (the shovel's step)
      const q0 = footQ(f.yaw, 0);
      const toe0 = V(f.x, 0, f.z).add(V(...FOOT_TOE).applyQuaternion(q0)).setY(0);
      const q = footQ(f.yaw, f.heel);
      const ank = f.heel > 0.01 ? toe0.clone().sub(V(...FOOT_TOE).applyQuaternion(q)) : V(f.x, -FOOT_HEEL[1], f.z);
      ank.y += f.lift + (f.y ?? 0);
      solveLeg(j, root, s, ank, q, seated ? 4 : 0);
    }
    return { j, root, plan, st, feet: { l, r } };
  };

  /** The hand targets: both palms on the shaft (or each on its oar's handle). */
  /** (base: the previous frame's palm normals; gr's th then turns them about the shaft: the palm never jumps round it) */
  const targetsOf = (g: FkResult, plan: Plan, gr: typeof grip, base?: Partial<Record<'l' | 'r', Vector3>>): Record<'l' | 'r', HandTarget> => {
    const out = {} as Record<'l' | 'r', HandTarget>;
    for (const s of ['l', 'r'] as const) {
      let axisPt: Vector3;
      let Z: Vector3;
      if (plan.oars) {
        axisPt = plan.oars[s];
        // the handle's axis: from the handle toward its oarlock
        Z = V((s === 'l' ? 1 : -1) * BOAT.lockX, BOAT.lockY, BOAT.lockZ).sub(axisPt).normalize();
      } else {
        const tl = plan.tool!;
        Z = tl.z.clone();
        axisPt = tl.head.clone().addScaledVector(Z, s === top ? T!.top : tl.low);
      }
      const sh = g.pos[`${s}_shoulder`];
      let n: Vector3;
      if (!plan.oars && kind === 'shovel' && s === top) {
        // the top hand on the D-handle: the palm down the shaft, the knuckles along the blade's width
        n = Z.clone().negate();
        const X = plan.tool!.across!.clone();
        const u = X.clone().multiplyScalar(gr[s].u);
        const fingers = s === 'l' ? u.clone().cross(n) : n.clone().cross(u);
        out[s] = { side: s, point: axisPt.clone().addScaledVector(n, -GRIP_R), at: 'palm', fingers: fingers.normalize(), palm: n };
        continue;
      }
      // the palm faces the shaft from the shoulder's side, turned th about it
      n = base?.[s] ? base[s]!.clone() : axisPt.clone().sub(sh);
      n.addScaledVector(Z, -n.dot(Z));
      if (n.lengthSq() < 1e-6) n = V(0, 0, 1);
      n.normalize().applyAxisAngle(Z, gr[s].th * DEG * (s === 'l' ? 1 : -1));
      const u = Z.clone().multiplyScalar(gr[s].u);
      const fingers = s === 'l' ? u.clone().cross(n) : n.clone().cross(u);
      out[s] = { side: s, point: axisPt.clone().addScaledVector(n, -GRIP_R), at: 'palm', fingers: fingers.normalize(), palm: n };
    }
    return out;
  };

  /** A tool held with the elbows down: an elbow winged out past the shoulder, or above its wrist, costs (not the rower's). */
  const elbowCost = (j: JointPose, root: { x: number; y: number; z: number; yaw: number }, arm: Partial<Record<JointName, Euler>>, s: 'l' | 'r'): number => {
    if (seated) return 0;
    const g = fkFull({ ...j, ...arm } as JointPose, root);
    const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`], wr = g.pos[`${s}_wrist`];
    const out = (e.x - sh.x) * (s === 'l' ? 1 : -1);
    return Math.max(0, out - 0.1) * 60 + Math.max(0, e.y - wr.y) * 60;
  };

  // ---- the grip choice at reference frames (the run's typical poses) ----
  {
    const refs = kind === 'shovel' ? [0.05, 0.3, 0.55, 0.7, 0.82].map((f) => a0 + f * (P / Math.max(2, Math.round(P / lerp(DIG.ms[0], DIG.ms[1], 0.5))))) : [a0 + 200, a0 + P * 0.27, a0 + P * 0.41, a0 + P * 0.6];
    const poses = refs.map((t) => { const b = bodyAt(t); return { ...b, g: fkFull(b.j, b.root) }; });
    for (const s of ['l', 'r'] as const) {
      let best = { th: 0, u: 1, sw: 0, v: Infinity };
      const ths = !seated && kind === 'shovel' && s === top ? [0] : [-80, -50, -25, 0, 25, 50, 80];
      for (const u of [1, -1]) for (const th of ths) for (const sw of [-40, -15, 10, 35, 60]) {
        let v = 0;
        for (const p of poses) {
          const Tg = targetsOf(p.g, p.plan, { ...grip, [s]: { th, u, sw } });
          const r = solveArm(p.j, p.root, Tg[s], [sw]);
          v += r.cost + elbowCost(p.j, p.root, r.arm, s);
        }
        if (v < best.v) best = { th, u, sw, v };
      }
      grip[s] = { th: best.th, u: best.u, sw: best.sw };
      swPrev[s] = best.sw;
      thPrev[s] = best.th;
    }
  }

  let errNow: [number, number] = [0, 0];
  /** The arms onto the tool on a posed body (swivels from the previous frame's, 10 deg either way: the elbow never flips). */
  const arms = (j: JointPose, root: { x: number; y: number; z: number; yaw: number }, plan: Plan, w: number, keep: boolean): [number, number] => {
    const g = fkFull(j, root);
    const err: [number, number] = [0, 0];
    for (const s of ['l', 'r'] as const) {
      // the hand may roll about the shaft (th, 12 deg either way of the previous frame's) and the elbow swivel; a
      // solve that jumps from the previous frame's elbow or wrist (a wrist-limit branch) costs
      let best: { r: ReturnType<typeof solveArm>; sw: number; th: number; n: Vector3; v: number } | undefined;
      const cands: [number, number][] = keep ? [[0, 0], [-10, 0], [10, 0], [-25, 0], [25, 0], [0, -12], [0, 12], [-10, -12], [10, 12]] : [[0, 0]];
      const fixed = !plan.oars && kind === 'shovel' && s === top;
      const nb = nPrev[s];
      // the palm's ideal (from the shoulder's side, the run's grip turn): drifting from it costs a little
      const ideal = targetsOf(g, plan, grip)[s].palm;
      for (const [d, dt] of cands) {
        const sw = Math.max(-70, Math.min(80, swPrev[s] + d));
        const th = fixed ? grip[s].th : nb ? dt : Math.max(-100, Math.min(100, thPrev[s] + dt));
        const Tg = targetsOf(g, plan, { ...grip, [s]: { ...grip[s], th } }, fixed || !nb ? undefined : { [s]: nb });
        const r = solveArm(j, root, Tg[s], [sw]);
        // (a solve past the joints' ranges, anatomy/feasible.ts, costs: the shoulder's twist especially)
        let v = r.cost + Math.abs(d) * 0.02 + (Math.acos(Math.max(-1, Math.min(1, Tg[s].palm.dot(ideal)))) / DEG) * 0.015 + jointViolations(r.arm).reduce((x, y) => x + y.excess, 0) * 0.3 + elbowCost(j, root, r.arm, s);
        const ep = elPrev[s];
        if (ep) v += Math.max(0, fkFull({ ...j, ...r.arm } as JointPose, root).pos[`${s}_elbow`].distanceTo(ep) - 0.025) * 400;
        const wp = wrPrev[s], wr = r.arm[`${s}_wrist`];
        if (wp && wr) v += Math.max(0, Math.hypot(wr[0] - wp[0], wr[1] - wp[1], wr[2] - wp[2]) - 12) * 0.08;
        if (!best || v < best.v) best = { r, sw, th, n: Tg[s].palm.clone(), v };
      }
      err[s === 'l' ? 0 : 1] = best!.r.err;
      if (keep) {
        swPrev[s] = best!.sw;
        thPrev[s] = best!.th;
        if (!fixed) nPrev[s] = best!.n;
        elPrev[s] = fkFull({ ...j, ...best!.r.arm } as JointPose, root).pos[`${s}_elbow`].clone();
        wrPrev[s] = best!.r.arm[`${s}_wrist`] as Euler | undefined;
      }
      const feasArm = projectFeasible(best!.r.arm);
      for (const nn of armOf(s)) {
        // (within the joint's limits: the anatomy check holds the clip to them)
        const solved = clampEuler(nn, (feasArm[nn] ?? j[nn]) as Euler);
        j[nn] = w >= 0.999 ? solved : slerpEuler(rest[nn], solved, w);
      }
    }
    return err;
  };
  let morePrev = 0;
  const pose = (t: number): { j: JointPose; root: { x: number; y: number; z: number; yaw: number } } => {
    const w = upAt(t);
    const head = (b: ReturnType<typeof bodyAt>) => {
      // the head on the work (the eyes do part of it)
      const la = lookAt(b.j, b.root, b.plan.look);
      const hw = (seated ? 0.6 : 0.8) * stAt(t);
      b.j.neck = slerpEuler(b.j.neck, la.neck, hw);
      b.j.head = slerpEuler(b.j.head, la.head, hw);
      return b;
    };
    let b = head(bodyAt(t));
    if (!seated) {
      // two passes: a hand short of its grip leans the trunk further in (continuous in the shortfall); the pelvis
      // moves so the centre of mass stays over the loaded feet (back as the trunk bends, over the stance foot in a step)
      let more = 0;
      const shift = { x: 0, z: 0 };
      for (let it = 0; it < 2; it++) {
        const jj = { ...b.j };
        const e0 = w > 0.001 ? Math.max(...arms(jj, b.root, b.plan, w, false)) : 0;
        more = Math.min(18, more + Math.max(0, e0 - 0.012) * 220 * w);
        // (the extra bend changes at most 1.5 deg a frame: a one-frame shortfall never jerks the trunk)
        if (it === 1) { more = Math.max(morePrev - 1.5, Math.min(morePrev + 1.5, more)); morePrev = more; }
        const c = comOf(jj, b.root);
        const sp = supportOf(b.feet);
        const k = 0.9 * stAt(t);
        shift.x += (sp.x - c.x) * k;
        shift.z += (sp.z - c.z) * k;
        b = head(bodyAt(t, more, shift));
      }
    }
    if (w > 0.001) errNow = arms(b.j, b.root, b.plan, w, true);
    // keys carry the root's x / z as the offset (the height comes from the grounding: the feet are on the floor)
    return { j: b.j, root: b.root };
  };

  // ---- frames (30 fps, plus the stroke starts) ----
  const times = new Set<number>();
  for (let i = 0; i <= Math.ceil(total / FRAME_MS); i++) times.add(Math.min(total, Math.round(i * FRAME_MS)));
  for (const s of strokes) if (s > 0 && s < total) times.add(Math.round(s));
  const ts = [...times].sort((a, b) => a - b).filter((x, i, a) => i === 0 || x > a[i - 1]);
  const beatMs = new Map<number, [number, number]>();
  {
    const wk = run.beats.filter((b) => b.role === 'work');
    const drop = run.beats.find((b) => b.role === 'drop');
    const end = drop && lowerAt !== undefined ? lowerAt : total;
    const sum = wk.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
    let a = 0;
    for (const b of wk) { const z = a + (end * (b.budgetMs ?? 1300)) / sum; beatMs.set(b.beatIndex, [Math.round(a), Math.round(z)]); a = z; }
    if (drop) beatMs.set(drop.beatIndex, [Math.round(end), total]);
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  /** The previous pose's root in the run's frame (its feet's midpoint is the rest stance's). */
  const fromRoot = { x: 0, z: 0 };
  const keys: ToolKey[] = [];
  const gripErr: [number, number][] = [];
  for (const [ki, tt] of ts.entries()) {
    errNow = [0, 0];
    const { j, root } = pose(tt);
    gripErr.push([Math.round(errNow[0] * 1e4) / 1e4, Math.round(errNow[1] * 1e4) / 1e4]);
    let out = j;
    let ox = root.x, oz = root.z;
    if (!seated && tt < TOOL_MS.blendIn) {
      // (the root comes along with the joints: the feet stay where the previous pose had them)
      const u = ss(tt / TOOL_MS.blendIn);
      out = Object.fromEntries(JOINTS.map((n) => [n, slerpEuler(inp.from[n], j[n], u)])) as JointPose;
      ox = lerp(fromRoot.x, root.x, u); oz = lerp(fromRoot.z, root.z, u);
    }
    keys.push({ tMs: tt, joints: out, offset: { x: Math.round(ox * 1e4) / 1e4, z: Math.round(oz * 1e4) / 1e4 }, beatIndex: beatAt(tt), kind: ki === ts.length - 1 ? 'pose' : 'hold' });
  }
  return { keys, durationMs: total, beatMs, workMs: [a0, lowerAt ?? total], strokesMs: strokes.map((s) => Math.round(s)), held, seats, endsUp: lowerAt === undefined, contactMs: contacts.map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number]), gripErr };
}
