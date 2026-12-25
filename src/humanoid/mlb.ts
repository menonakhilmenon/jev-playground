// The macarena, tying the shoes and looking through binoculars (docs/mlb.md): "do the macarena", "tie your shoes" /
// "tie your shoelaces" and "look through binoculars" / "use binoculars" / "bird watching" are staged for the whole
// clip, solved per frame; so is the waltz ("waltz with a partner", "dance a waltz", "ballroom dance": waltzProg,
// docs/waltz.md), and the party dances (docs/party.md): a hula hoop ("hula hoop", "spin a hula hoop": hulaProg, the
// hoop a held prop), the floss ("do the floss dance", "floss": flossProg, the arms driven by their directions) and
// salsa ("dance salsa", "salsa dancing", "do a salsa step": salsaProg, the basic and two cross-body leads).
//
// Why (audit 1223g, out/mlb/before seeds 6201-6206): the macarena card's poses gave the arm sequence but the hands
// floated off the body (the shoulders, the head, the hips) and there was no hip swirl and no jump with a quarter turn;
// "tie your shoes" knelt or crouched with the hands at the foot (floorreach.ts) but the hands only circled, nothing read
// as lacing (no loops, no cross, no pull); "look through binoculars" brought both hands to the eyes with the head
// forward, no binoculars and no scan.
//
// The standing acts are solved per frame on door.ts's standing body model (solveDoorFrame: the feet planted or in the
// air, the pelvis and trunk tracks), the head aimed (handlook.aimHead), then the hands through table.ts's goal solve on
// goals read off the posed body (a shoulder, the back of the head, a hip, a buttock; a binocular barrel):
//   - macarena (~103 BPM, one 16-count cycle; two when asked twice, or with HUMANOID_MACARENA_SHORT=0): each count one arm to its place, the right first: out in front palm
//     down, the palm turned up, the hand onto the opposite shoulder, behind the head, onto the opposite front hip, onto
//     its own buttock; a knee bounce on every count; counts 13-15 the hips circle 3 times (the pelvis 5 cm round the
//     feet's centre) with the hands on the backside; count 16 a jump with a quarter turn to the left (90 deg, a 0.3 s
//     flight); every hand path a C1 spline through via points round the body;
//   - binoculars: a pair hanging on the chest, taken in both hands and raised to the eyes (the eyepieces 2 cm off the
//     eyes, the hands on the barrels, the elbows out), a focus-wheel twitch of the lead hand's fingers, a slow scan
//     (the gaze swept 35-40 deg left and right, the trunk turning with it, a small tilt), a pause on a spot with another
//     focus twitch, lowered to the chest, a point at the spot.
// Tying the shoes is solved on floorreach.ts's kneel (solveLowPose with a half-kneel: the back foot stepped back onto
// its tucked toes, that knee on the floor, the trunk bent over the front foot) and played through its planted moves
// (plantedMove: down, up); at the shoe both hands are solved per frame on the lace choreography: the ends picked up,
// pulled taut, crossed, tucked and pulled tight sideways (the first knot), a loop made in each hand (bunny ears), the
// loops crossed, tucked and pulled apart (the bow), the double knot, a tug. The laces are a prop (props.ts: two
// strands of 12 points per sample, from the top eyelets to the hands / the bow).
// No mocap; ordinary timings. Pure; browser-safe.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, groundOffset, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir, LegPlant } from './fall.js';
import { addHead, footSpot, solveDoorFrame, type DFrame } from './door.js';
import { bestGrip, solveGoal, type Goal } from './table.js';
import { PALM_PT, TIPS_PT, handInHead, handPoint, scalp, type HandPt } from './groom.js';
import { aimHead, eyeOf } from './handlook.js';
import { feetOf, plantedMove, solveLowPose, type Feet, type FloorBeat, type LowPose } from './floorreach.js';
import { slerpEuler } from './motionlib/adapt.js';
// (perform.ts: the whiteboard, the conductor, the magic trick, docs/perform.md; it imports this module's machinery, used only inside functions)
import { conductProg, magicProg, performHits, performSpec, whiteboardProg, type MagicTrick, type PerformKind, type PerformObject } from './perform.js';
// (selfcare.ts: putting on makeup, shivering, blowing a kiss, docs/selfcare.md; likewise only used inside functions)
import { kissProg, makeupProg, selfcareHits, selfcareSpec, shiverProg, type MakeupTool, type SelfcareKind, type SelfcareObject } from './selfcare.js';
// (viral.ts: the thriller dance, the Carlton, the sprinkler, docs/viral.md; likewise only used inside functions)
import { carltonProg, sprinklerProg, thrillerProg, viralHits, viralSpec, type ViralKind } from './viral.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the macarena card / the beats' picks; env HUMANOID_MACARENA=0). */
export const MACARENA_STAGING = { on: env?.HUMANOID_MACARENA !== '0' };
/** false = the old behaviour (floorreach.ts's shoe reach; env HUMANOID_SHOES=0). */
export const SHOES_STAGING = { on: env?.HUMANOID_SHOES !== '0' };
/** false = the old behaviour (the beats' picks; env HUMANOID_BINOCULARS=0). */
export const BINOCULARS_STAGING = { on: env?.HUMANOID_BINOCULARS !== '0' };
/** false = the old macarena length (two 16-count cycles, ~22 s; env HUMANOID_MACARENA_SHORT=0): on, one cycle unless the prompt asks for it twice. */
export const MACARENA_SHORT = { on: env?.HUMANOID_MACARENA_SHORT !== '0' };
/** false = the old behaviour (the beats' picks; env HUMANOID_WALTZ=0). */
export const WALTZ_STAGING = { on: env?.HUMANOID_WALTZ !== '0' };
/** false = the old behaviour (the beats' picks; env HUMANOID_CAMERA=0). */
export const CAMERA_STAGING = { on: env?.HUMANOID_CAMERA !== '0' };
/** false = the old behaviour (the beats' picks; env HUMANOID_BABY=0). */
export const BABY_STAGING = { on: env?.HUMANOID_BABY !== '0' };
/** false = the old behaviour (the beats' picks; env HUMANOID_HULA=0). */
export const HULA_STAGING = { on: env?.HUMANOID_HULA !== '0' };
/** false = the old behaviour (the floss card / the beats' picks; env HUMANOID_FLOSS=0). */
export const FLOSS_STAGING = { on: env?.HUMANOID_FLOSS !== '0' };
/** false = the old behaviour (the beats' picks; env HUMANOID_SALSA=0). */
export const SALSA_STAGING = { on: env?.HUMANOID_SALSA !== '0' };

export type MlbKind = 'macarena' | 'shoes' | 'binoculars' | 'waltz' | 'camera' | 'baby' | 'hula' | 'floss' | 'salsa' | PerformKind | SelfcareKind | ViralKind;
export interface MlbSpec {
  kind: MlbKind;
  /** macarena: the arm that goes first (the right unless named); shoes: the shoe tied (the front foot, the left unless named); binoculars: the hand that works the focus wheel and points (the right unless named); waltz: the leader's part (always 'l': the left foot first, the left hand raised). */
  side: 'l' | 'r';
  /** macarena (MACARENA_SHORT on): the 16-count cycles danced (1; 2 when the prompt asks for it twice). */
  cycles?: number;
  /** magic (perform.ts): the trick the words name (a card trick unless a rabbit / a hat or a coin is named). */
  trick?: MagicTrick;
  /** makeup (selfcare.ts): the applicator the words name; kiss: blow / two (two-handed) / air. */
  tool?: MakeupTool;
  variant?: string;
}

// ---------- words ----------
const MAC_W = /\bmacarena\b/;
/** Not the dance: the song played / heard / sung. */
const NOT_MAC = /\b(?:listen\w*|hear\w*|heard|sing\w*|sang|hum\w*|play\w*|whistl\w*)\s+(?:to\s+)?(?:the\s+)?(?:song\s+)?macarena\b|\bmacarena\s+(?:song|lyrics|playing|plays|on the radio)\b/;
const SHOE_W = new RegExp([
  // "tie your shoes", "tie your shoelaces", "tying the laces of the left shoe", "lace up your boots"
  `\\b(?:tie|ties|tied|tying|lace|laces|laced|lacing|do|does|doing|did)\\s+(?:up\\s+)?(?:the\\s+|a\\s+|your\\s+|his\\s+|her\\s+|their\\s+|my\\s+|one\\s+|both\\s+|own\\s+)*(?:(?:left|right|running|tennis|work|hiking|untied|loose)\\s+)?(?:shoe|shoes|shoelaces?|shoe\\s+laces?|laces|boots?|sneakers?|trainers?)\\b(?!\\s+(?:store|shop|size|box|rack))`,
  `\\bties?\\s+(?:a|the|your|his|her|their|my)\\s+(?:shoe|boot)\\s?laces?\\b`,
  `\\b(?:shoe|boot)\\s?-?lace\\s+tying\\b`,
].join('|'));
/** Not tying a shoe: a wedding, being busy, someone's position, a shoe-in, a shoe store. */
const NOT_SHOE = /\btie\s+the\s+knot\b|\btied\s+up\b|\bin\s+(?:your|his|her|their|my|someone'?s)\s+shoes\b|\bshoe-?in\b|\bfill\s+(?:your|his|her|their|my)\s+shoes\b|\bwait\w*\s+for\s+the\s+other\s+shoe\b|\bshoe\s+(?:store|shop)\b|\bbuy\w*\s+(?:new\s+)?shoes\b/;
const BINO_W = /\bbinoculars?\b(?!\s+(?:vision|rivalry|disparity|cues?|depth|fusion|summation))|\bfield[- ]glasses\b|\bopera[- ]glasses\b|\bbird[- ]?watch\w*|\bbirding\b/;
const NOT_BINO = /\bbinocular\s+(?:vision|rivalry|disparity|cues?|depth|fusion|summation)\b/;
/** Asked for more than once ("do the macarena twice", "two times"). */
const TWICE_W = /\btwice\b|\b(?:two|2)\s+(?:times|cycles|rounds)\b|\bagain\b/;
// the waltz: "waltz", "waltz with a partner", "dance a waltz", "do the waltz", "a viennese waltz", "ballroom dance"
const WALTZ_W = /\bwaltz(?:es|ing)?\b|\bballroom\s+danc\w*|\bdanc\w*\s+(?:in\s+)?(?:the\s+|a\s+)?ballroom\b/;
/** Not the dance: breezing in / through something, the song, the music. */
const NOT_WALTZ = new RegExp([
  `\\bwaltz\\w*\\s+(?:in|into|out|off|through|past|on|onto|over|away|right|straight|back|by|across|up|down|home|off|along|to\\s+(?:the\\s+)?(?:victory|win|first|top|office|front)|(?:the|an?|his|her|their|my|your)\\s+(?:exam|test|interview|game|match|race|meeting|class|room|office|house|party))\\b`,
  `\\bwaltzing\\s+matilda\\b|\\bmatilda\\b`,
  `\\b(?:listen\\w*|hear\\w*|heard|play\\w*|sing\\w*|sang|hum\\w*|whistl\\w*|compos\\w*|wrote|writ\\w*|conduct\\w*)\\s+(?:to\\s+)?(?:a\\s+|the\\s+|some\\s+)?(?:\\w+\\s+)?waltz(?:es)?\\b`,
  `\\bwaltz(?:es)?\\s+(?:music|song|tune|record|album|piece|score)\\b`,
].join('|'));
// a camera: "take a photo with a camera", "take a picture", "photograph something", "snap a photo", "use a camera"
const CAMERA_W = new RegExp([
  `\\b(?:take|takes|taking|took|snap|snaps|snapping|snapped|shoot|shoots|shooting|shot|grab|grabs|grabbing|get|gets|getting)\\s+(?:a\\s+|an\\s+|some\\s+|the\\s+|another\\s+|a\\s+few\\s+|few\\s+|two\\s+|three\\s+|several\\s+)?(?:\\w+\\s+)?(?:photo|photos|picture|pictures|pic|pics|photograph|photographs|snapshot|snapshots)\\b`,
  `\\bphotograph(?:s|ing|ed)?\\b`,
  `\\b(?:with|through|using|use|uses|hold\\w*|rais\\w*|lift\\w*)\\s+(?:a|the|his|her|their|your|my|an?\\s+old)\\s+(?:\\w+\\s+)?(?:camera|dslr|slr)\\b`,
  `\\bphotographer\\b`,
].join('|'));
/** Not a camera at the eye: a phone / a selfie (phone.ts), shy / on / into the camera, posing, a photo looked at, a drawn picture, a shot of something else. */
const NOT_CAMERA = /\bphones?\b|\bselfies?\b|\bsmartphone|\bcamera[- ]shy\b|\bphotographic\b|\b(?:on|to|into|at|for|toward|towards)\s+(?:the\s+|a\s+)?camera\b|\bpos(?:e|es|ing|ed)\b|\bsmil\w*\s+for\b|\bin\s+(?:the|a)\s+(?:photo|picture)\b|\b(?:look|looks|looking|stare\w*|gaz\w*)\s+(?:at|through)\s+(?:a\s+|the\s+|an?\s+old\s+|old\s+|some\s+)?(?:photos?|pictures?|photographs?|album)\b|\b(?:paint|draw|sketch|frame|hang|print)\w*\s+(?:a\s+|the\s+)?(?:picture|photo)\b|\bget\s+the\s+picture\b|\bbig\s+picture\b|\bsecurity\s+camera\b|\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bdanc\w*|\bdriv\w*/;
// a baby in the arms: "rock a baby in your arms", "hold a baby", "cradle a baby", "rock a baby to sleep"
const BABY_W = new RegExp([
  `\\b(?:rock|rocks|rocking|rocked|hold|holds|holding|held|cradl\\w*|sooth\\w*|lull\\w*|comfort\\w*|calm\\w*|bounc\\w*|sway\\w*|cuddl\\w*|snuggl\\w*)\\s+(?:a\\s+|the\\s+|an\\s+|his\\s+|her\\s+|their\\s+|your\\s+|my\\s+|our\\s+|this\\s+|that\\s+)?(?:(?:little|tiny|newborn|new-born|sleeping|sleepy|crying|fussy|swaddled|small|baby|infant)\\s+)*(?:baby|babies|infant|infants|newborn|newborns)\\b`,
  `\\b(?:baby|infant|newborn)\\s+in\\s+(?:your|his|her|their|my|the)\\s+arms\\b`,
].join('|'));
/** Not a baby in the arms: the idioms, a babysitter, someone called baby, moving prompts (carry.ts / the gait). */
const NOT_BABY = /\bbaby[- ]?steps?\b|\b(?:like|as)\s+a\s+baby\b|\bbaby[- ]?sit\w*|\b(?:hold|holds|holding|rock|rocks|rocking)\s+(?:me|you|him|her|them|us|on)\b|\bbaby\s+(?:shower|bump|teeth|tooth|food|bottle|monitor|carrier|stroller|pram|carriage|doll)\b|\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bdanc\w*|\bcarr(?:y|ies|ying|ied)\b|\bsit(?:s|ting)?\b|\bseated\b|\blie\s+down\b|\blying\b/;
// the party dances (docs/party.md): a hula hoop, the floss, salsa
const HULA_W = /\bhula[- ]?hoop(?:s|ing|er)?\b|\bhooping\b|\b(?:spin|spins|spinning|twirl\w*|swing|swings|swinging|keep\w*)\s+(?:a\s+|the\s+)?hoop\s+(?:around|round|on)\s+(?:your|his|her|their|my|the)\s+(?:waist|hips)\b/;
/** Not hooping at the waist: a hoop on an arm / the neck / a leg, buying or making one, hoops jumped through, a basketball hoop. */
const NOT_HULA = /\bhoop\w*\s+(?:on|around|round)\s+(?:your|his|her|their|my|one|the|an?)\s+(?:arms?|neck|legs?|knees?|wrists?|ankles?|hands?)\b|\b(?:buy\w*|bought|sell\w*|sold|mak\w*|made|build\w*|built|decorat\w*|hang\w*|throw\w*|threw|roll\w*|jump\w*\s+(?:through|thru))\s+(?:a\s+|the\s+|some\s+)?(?:hula[- ]?)?hoops?\b|\bhula[- ]?hoops?\s+(?:store|shop|sale|for sale)\b|\bbasketball\b/;
// the floss: "do the floss dance", "floss", "the floss", "flossing like the backpack kid", "the floss emote"
const FLOSS_W = new RegExp([
  `\\b(?:do|does|doing|did|dance|dances|dancing|danced|try|trying)\\s+(?:the\\s+|a\\s+)?floss(?:ing)?\\b`,
  `\\bfloss(?:ing)?\\s+(?:dance|dancing|emote|move|like)\\b`,
  `\\bthe\\s+floss\\b`,
  `^\\s*(?:a\\s+)?floss(?:ing)?\\s*[.!]?\\s*$`,
  `\\bfloss\\w*\\b.*\\b(?:danc\\w*|fortnite|backpack\\s+kid|emote)\\b`,
  `\\b(?:danc\\w*|fortnite|backpack\\s+kid|emote)\\b.*\\bfloss\\w*\\b`,
].join('|'));
/** Not the dance: cleaning teeth (groom.ts), dental floss, candy floss, floss as thread. */
const NOT_FLOSS = /\bteeth\b|\btooth\b|\bdental\b|\bgums?\b|\bmouth\b|\bfloss\w*\s+(?:your|his|her|their|my|between|in|after|before)\b|\bfloss\s+(?:picks?|sticks?|threads?|holders?|silk|string)\b|\b(?:candy|cotton|embroidery|dental)\s+floss\b|\bfloss\s+(?:and|then)\s+brush\b|\bbrush\w*\b/;
// salsa: "dance salsa", "salsa dancing", "do a salsa step", "salsa dance", "dance the salsa", "salsa"
const SALSA_W = new RegExp([
  `\\bsalsa\\s+(?:danc\\w*|steps?|basic|moves?|turns?|routine|spin|footwork|shines?|class|lesson)\\b`,
  `\\bdanc\\w*\\s+(?:the\\s+|a\\s+|some\\s+)?salsa\\b`,
  `\\b(?:do|does|doing|did)\\s+(?:the\\s+|a\\s+|some\\s+)?salsa\\b`,
  `^\\s*(?:a\\s+)?salsa\\s*[.!]?\\s*$`,
  `\\bsalsa\\b.*\\bdanc\\w*`,
  `\\bdanc\\w*.*\\bsalsa\\b`,
].join('|'));
/** Not the dance: the dip / the sauce (made, eaten, poured, a recipe, a jar), the music. */
const NOT_SALSA = /\b(?:recipes?|mak\w*|made|cook\w*|eat\w*|ate|chips?|dips?|dipping|jars?|bowls?|sauce|tomato\w*|verde|roja|mango|spicy|tacos?|nachos?|pour\w*|chop\w*|stir\w*|tortillas?|salsa\s+(?:music|songs?|tunes?|records?|albums?|band)|listen\w*|hear\w*|play\w*\s+salsa)\b/;
const LEFT_W = /\bleft\s+(?:arm|hand|shoe|foot|boot|sneaker)\b|\bwith\s+(?:the|your|his|her|their|my)\s+left\b/;
const RIGHT_W = /\bright\s+(?:arm|hand|shoe|foot|boot|sneaker)\b|\bwith\s+(?:the|your|his|her|their|my)\s+right\b/;

/** The staged act a prompt names, or undefined. */
export function mlbOf(text: string): MlbSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim()) return undefined;
  const hits: [MlbKind, number][] = [];
  if (MACARENA_STAGING.on && !NOT_MAC.test(s)) { const i = s.search(MAC_W); if (i >= 0) hits.push(['macarena', i]); }
  if (SHOES_STAGING.on && !NOT_SHOE.test(s)) { const i = s.search(SHOE_W); if (i >= 0) hits.push(['shoes', i]); }
  if (BINOCULARS_STAGING.on && !NOT_BINO.test(s)) { const i = s.search(BINO_W); if (i >= 0) hits.push(['binoculars', i]); }
  if (WALTZ_STAGING.on && !NOT_WALTZ.test(s)) { const i = s.search(WALTZ_W); if (i >= 0) hits.push(['waltz', i]); }
  if (CAMERA_STAGING.on && !NOT_CAMERA.test(s)) { const i = s.search(CAMERA_W); if (i >= 0) hits.push(['camera', i]); }
  if (BABY_STAGING.on && !NOT_BABY.test(s)) { const i = s.search(BABY_W); if (i >= 0) hits.push(['baby', i]); }
  if (HULA_STAGING.on && !NOT_HULA.test(s)) { const i = s.search(HULA_W); if (i >= 0) hits.push(['hula', i]); }
  if (FLOSS_STAGING.on && !NOT_FLOSS.test(s)) { const i = s.search(FLOSS_W); if (i >= 0) hits.push(['floss', i]); }
  if (SALSA_STAGING.on && !NOT_SALSA.test(s)) { const i = s.search(SALSA_W); if (i >= 0) hits.push(['salsa', i]); }
  // (a whiteboard, a conductor, a magic trick: perform.ts, each its own switch)
  hits.push(...performHits(s));
  // (makeup, a shiver, a blown kiss: selfcare.ts, each its own switch)
  hits.push(...selfcareHits(s));
  // (the thriller dance, the Carlton, the sprinkler: viral.ts, each its own switch)
  hits.push(...viralHits(s));
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const kind = hits[0][0];
  if (kind === 'whiteboard' || kind === 'conduct' || kind === 'magic') return performSpec(kind, s);
  if (kind === 'makeup' || kind === 'shiver' || kind === 'kiss') return selfcareSpec(kind, s);
  if (kind === 'thriller' || kind === 'carlton' || kind === 'sprinkler') return viralSpec(kind, s);
  // (the waltz and salsa: the leader's part, the left foot first; the hoop spins to the left, the floss starts to the right)
  if (kind === 'waltz' || kind === 'salsa' || kind === 'hula' || kind === 'floss') return { kind, side: 'l' };
  // (the camera's grip hand is the right, the baby's head in the left elbow: both fixed by the objects' make)
  if (kind === 'camera' || kind === 'baby') return { kind, side: 'r' };
  const L = LEFT_W.test(s), Rt = RIGHT_W.test(s);
  const side: 'l' | 'r' = kind === 'shoes' ? (Rt && !L ? 'r' : 'l') : L && !Rt ? 'l' : 'r';
  if (kind === 'macarena' && MACARENA_SHORT.on) return { kind, side, cycles: TWICE_W.test(s) ? 2 : 1 };
  return { kind, side };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface MlbBeat { beatIndex: number; budgetMs?: number }
export interface MlbRun { spec: MlbSpec; beats: MlbBeat[] }

/** The run: every beat of the clip (the prompt names the act; it is the whole clip). */
export function mlbRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): MlbRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const spec = mlbOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function mlbParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg, BPM).
 *   macarena: 102-104 BPM, 1 cycle of 16 counts (cycles: the old 2, kept when asked twice or MACARENA_SHORT off); an arm move 0.55 of a count, landing on the count; the bounce 1.2 cm
 *     per count over 2.5 cm of soft knees; the swirl 3 circles of 5 cm radius (10 cm across) over counts 13-15.4; the
 *     jump's crouch 6 cm, a 300 ms flight 7 cm up, a 90 deg turn to the left, the landing absorbed 6 cm; the arm out
 *     0.6 m from the shoulder (the palm; nearly straight);
 *   shoes: down 1.6 s, the tie 5.6-6.2 s, up 1.6 s; the laces 0.30 m each;
 *   binoculars: the scan 35-40 deg each way (the trunk taking 0.45 of it), a 4-7 deg tilt; sweeps 1.8-2.0 / 2.4-2.7 s, pauses
 *     0.6-0.8 s; the eyepieces 2 cm off the eyes.
 */
export const MACARENA = { bpm: [102, 104] as const, cycles: 2, move: 0.55, bounce: 0.012, soft: 0.025, swirl: { r: 0.05, n: 3 }, crouch: 0.06, flight: 300, height: 0.07, turn: 90, absorb: 0.06, reach: 0.6 };
export const SHOES = { down: 1600, up: 1600, lace: 0.3, speed: [0.95, 1.05] as const };
export const BINOCULARS = { scan: [35, 40] as const, trunk: 0.45, tilt: [4, 7] as const, sweep: [1800, 2400] as const, pause: [600, 800] as const, eyeGap: 0.02 };
/** The binoculars (props.ts draws them from the record's frame): the barrels' half spacing, radius, length; the bridge at the eyepiece end. */
export const BINO_GEO = { half: 0.034, r: 0.021, len: 0.12 } as const;

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const r4 = (x: number) => Math.round(x * 10000) / 10000;
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };
type Side = 'l' | 'r';
const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));

/** A smoothstep track: values at times. */
export class Track {
  pts: [number, number][];
  constructor(v0: number) { this.pts = [[0, v0]]; }
  get last(): number { return this.pts[this.pts.length - 1][1]; }
  to(t0: number, t1: number, v: number): this {
    const lt = this.pts[this.pts.length - 1][0];
    const a = Math.max(t0, lt);
    if (a > lt) this.pts.push([a, this.last]);
    this.pts.push([Math.max(a + 1, t1), v]);
    return this;
  }
  at(t: number): number {
    const p = this.pts;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [ta, va] = p[i - 1], [tb, vb] = p[i]; return va + (vb - va) * ss((t - ta) / (tb - ta)); }
    return p[p.length - 1][1];
  }
}

// ---------- frames of the posed body ----------
export interface Fr { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
export const frameOf = (g: FkResult, j: 'chest' | 'hips' | 'head'): Fr => ({ o: g.pos[j].clone(), r: V(1, 0, 0).applyQuaternion(g.rot[j]), u: V(0, 1, 0).applyQuaternion(g.rot[j]), f: V(0, 0, 1).applyQuaternion(g.rot[j]) });
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
export function fnGoal(s: Side, pt: Vector3, e: HandPt, f: Vector3, n: Vector3, sw = 20): Goal {
  const F = f.clone().normalize();
  return { side: s, pt, e, fingers: F, palm: ortho(n, F), sw };
}
/** The hand as it is (the arm at rest from the body solve). */
export function asIs(g: FkResult, s: Side): Goal {
  const q = g.rot[`${s}_wrist`];
  const palm = V(-k_(s), 0, 0).applyQuaternion(q), fingers = V(0, -1, 0).applyQuaternion(q);
  const pt = g.pos[`${s}_wrist`].clone().addScaledVector(fingers, PALM_PT[1]).add(V(0, 0, PALM_PT[2]).applyQuaternion(q));
  return { side: s, pt, e: PALM_PT, fingers, palm, sw: 20 };
}

/**
 * A hand's keyed path: goals (functions of the posed body) at times; the effector point runs a cubic Hermite through
 * the keys' points (Catmull-Rom tangents, zero at a stop key: an arrival / a hold), the fingers / palm / swivel blend
 * by smoothstep between neighbouring keys. A key's goal is evaluated on THIS frame's body (it follows the body).
 */
export type GF = (g: FkResult, t: number) => Goal;
export class HandKeys {
  k: { t: number; fn: GF; stop: boolean; name: string }[] = [];
  add(t: number, name: string, fn: GF, stop = true): this {
    this.k.push({ t, fn, stop, name });
    this.k.sort((a, b) => a.t - b.t);
    return this;
  }
  /** The goal at t; moving = between two different keys' goals; name = the key held (or arrived at). */
  at(t: number, g: FkResult): { goal: Goal; moving: boolean; name: string } {
    const k = this.k, n = k.length;
    if (t <= k[0].t) return { goal: k[0].fn(g, t), moving: false, name: k[0].name };
    if (t >= k[n - 1].t) return { goal: k[n - 1].fn(g, t), moving: false, name: k[n - 1].name };
    let i = 0;
    while (i < n - 2 && t >= k[i + 1].t) i++;
    const a = k[i], b = k[i + 1];
    const A = a.fn(g, t), B = b.fn(g, t);
    if (a.fn === b.fn) return { goal: A, moving: false, name: a.name };
    const h = b.t - a.t, u = (t - a.t) / h;
    const tan = (j: number): Vector3 => {
      const x = k[j];
      if (x.stop || j === 0 || j === n - 1) return V(0, 0, 0);
      const p0 = k[j - 1].fn(g, t).pt, p1 = k[j + 1].fn(g, t).pt;
      return p1.clone().sub(p0).multiplyScalar(1 / (k[j + 1].t - k[j - 1].t));
    };
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    const pt = A.pt.clone().multiplyScalar(h00).addScaledVector(tan(i), h10 * h).addScaledVector(B.pt, h01).addScaledVector(tan(i + 1), h11 * h);
    const wd = ss(u);
    const fingers = A.fingers.clone().lerp(B.fingers, wd).normalize();
    const palm = ortho(A.palm.clone().lerp(B.palm, wd), fingers);
    return { goal: { side: A.side, pt, e: [lerp(A.e[0], B.e[0], wd), lerp(A.e[1], B.e[1], wd), lerp(A.e[2], B.e[2], wd)], fingers, palm, sw: lerp(A.sw, B.sw, wd) }, moving: true, name: `${a.name}>${b.name}` };
  }
}

/** A direction's keyed path (the floss's arms): a cubic Hermite through the keys (Catmull-Rom tangents, zero at a stop key), normalized. */
class VecKeys {
  k: { t: number; v: Vector3; stop: boolean }[] = [];
  add(t: number, v: Vector3, stop = true): this { this.k.push({ t, v: v.clone().normalize(), stop }); this.k.sort((a, b) => a.t - b.t); return this; }
  at(t: number): Vector3 {
    const k = this.k, n = k.length;
    if (t <= k[0].t) return k[0].v.clone();
    if (t >= k[n - 1].t) return k[n - 1].v.clone();
    let i = 0;
    while (i < n - 2 && t >= k[i + 1].t) i++;
    const a = k[i], b = k[i + 1], h = b.t - a.t, u = (t - a.t) / h;
    const tan = (j: number): Vector3 => (k[j].stop || j === 0 || j === n - 1 ? V(0, 0, 0) : k[j + 1].v.clone().sub(k[j - 1].v).multiplyScalar(1 / (k[j + 1].t - k[j - 1].t)));
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    return a.v.clone().multiplyScalar(h00).addScaledVector(tan(i), h10 * h).addScaledVector(b.v, h01).addScaledVector(tan(i + 1), h11 * h).normalize();
  }
}

// ---------- the routine ----------
export interface MlbKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold'; /** The shoulders' lift (m; selfcare.ts's shiver: Prog.shoulders). */ shoulders?: [number, number] }
export interface MlbHeldRec { object: 'point' | 'laces' | 'binoculars' | 'camera' | 'baby' | 'hoop' | PerformObject | SelfcareObject; kind: 'point' | 'mlb'; side: Side; t0: number; t1: number; /** laces / binoculars: per sample [tMs, points x, y, z ...] (the run's frame; props.ts MlbPropLike). */ path?: number[][] }
export interface MlbEvents {
  /** macarena: the counts (ms), the arm moves [side, place, t0, t1], the swirls [t0, t1], the jumps' flights, the headings (deg) after each jump. */
  counts: number[]; moves: [Side, string, number, number][]; swirls: [number, number][]; air: [number, number][]; turns: number[];
  /** shoes / binoculars: the named phases (ms). */
  phases: Record<string, [number, number]>;
  /** binoculars: the focus twitches, the scan's gaze yaw extremes (deg, + left); shoes: the pulls (hands apart). */
  focus: [number, number][]; scan: number[]; pulls: [number, number][];
  /** Windows the body moves over its feet (steps, a kneel, a jump): the judge's moving support. */
  dyn: [number, number][];
  /** waltz: the bars' downbeats (ms), the steps [foot, figure, t0 (off the floor), t1 (landed)]. */
  bars?: number[]; steps?: [Side, string, number, number][];
  /** camera: the shutter presses (ms), the zoom twists [t0, t1]; baby: the rock's sway extremes (ms), the pats (the hand back on the swaddle, ms). */
  shots?: number[]; zooms?: [number, number][]; rocks?: number[]; pats?: number[];
  /** hula: the hoop's rate (rev / s) and its revolutions. */
  hoop?: { hz: number; revs: number };
  /** magic (perform.ts): the trick staged. */
  trick?: MagicTrick;
  /** makeup / kiss (selfcare.ts): the applicator / the kiss's variant. */
  variant?: string;
}
export interface MlbRoutine {
  keys: MlbKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  held: MlbHeldRec[];
  events: MlbEvents;
  bpm?: number;
  /** The clip opens on the staging (the baby already in the arms): the opening rest keys are replaced. */
  startsHeld?: boolean;
  /** Per key: the worst holding hand's effector miss (m; NaN = no hand holding); a hand's depth in the head (m). */
  err: number[]; pen: number[];
}
export interface MlbInput { run: MlbRun; from: JointPose; rest: JointPose; seed?: number }

export interface FStep { s: Side; t0: number; t1: number; to: { x: number; z: number; yaw: number }; arc: number }
/** The program a standing kind gives the frame loop. */
export interface Prog {
  total: number;
  /** The pelvis shift in the heading frame (m: x + left, z + forward), its drop under standing (m), the trunk (deg). */
  shx: (t: number) => number; shz: (t: number) => number; dip: (t: number) => number; lean: (t: number) => number; roll: (t: number) => number; twist: (t: number) => number; yaw: (t: number) => number;
  /** Head offsets (deg), the look's weight, the look point (heading frame from the pelvis; y absolute). */
  hp: (t: number) => number; hy: (t: number) => number; hr: (t: number) => number; lw: (t: number) => number; look: (t: number) => Vector3;
  steps: FStep[]; flights: { a: number; b: number; h: number }[]; fpitch: Record<Side, Track>;
  hands: Record<Side, HandKeys>;
  /** Arms driven by their directions instead of a hand goal (the floss's straight arms; door.ts's ArmDir, the chest's frame): no hand solve for that side. */
  arms?: (s: Side, t: number) => ArmDir;
  /** Called per frame on the posed body (before the hands): the props' state. */
  prop?: (t: number, g: FkResult) => void;
  /** perform.ts: the look point in the run's frame (world, not the heading frame) when given; called per frame after the hands on the final pose (the held props' records); the tempo. */
  lookW?: (t: number) => Vector3 | undefined;
  post?: (t: number, g: FkResult) => void;
  bpm?: number;
  /** selfcare.ts: the arm-flip easing's reach (the wrist's largest jump between two frames still eased, m; the half window, frames). */
  flips?: { move?: number; half?: number };
  /** selfcare.ts: the shoulders' lift per frame (m, [left, right]; the key's shrug channel). */
  shoulders?: (t: number) => [number, number];
  first: Side;
  ev: MlbEvents;
}
export interface Ctx2 { C: ReturnType<typeof ctxOf>; R: () => number; rr: (a: readonly [number, number]) => number; g0: FkResult; root0: Root; rest: JointPose }

export function mlbRoutine(inp: MlbInput): MlbRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 9151);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  if (spec.kind === 'shoes') return shoesRoutine(inp, R, rr);
  const C = ctxOf(rest);
  const root0: Root = { x: 0, y: C.hyStand, z: 0, yaw: 0 };
  const g0 = fkFull(rest, root0);
  const X: Ctx2 = { C, R, rr, g0, root0, rest };
  const held: MlbHeldRec[] = [];
  const prog = spec.kind === 'macarena' ? macarenaProg(X, spec) : spec.kind === 'waltz' ? waltzProg(X) : spec.kind === 'camera' ? cameraProg(X, held) : spec.kind === 'baby' ? babyProg(X, held)
    : spec.kind === 'hula' ? hulaProg(X, held) : spec.kind === 'floss' ? flossProg(X) : spec.kind === 'salsa' ? salsaProg(X)
    : spec.kind === 'whiteboard' ? whiteboardProg(X, held) : spec.kind === 'conduct' ? conductProg(X, held) : spec.kind === 'magic' ? magicProg(X, spec, held)
    : spec.kind === 'makeup' ? makeupProg(X, spec, held) : spec.kind === 'shiver' ? shiverProg(X, spec) : spec.kind === 'kiss' ? kissProg(X, spec)
    : spec.kind === 'thriller' ? thrillerProg(X) : spec.kind === 'carlton' ? carltonProg(X) : spec.kind === 'sprinkler' ? sprinklerProg(X, spec) : binocularsProg(X, spec, held);
  // (the baby is in the arms, the hoop round the waist in the hands from the start)
  const startsHeld = spec.kind === 'baby' || spec.kind === 'hula';
  const total = Math.round(prog.total);
  const beatMs = beatWindows(run, total);
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };

  // the feet: their spots (steps: smoothstep, an arc), the pitch tracks and the flights on top
  const init = { l: { x: C.foot.l.x, z: C.foot.l.z, yaw: 0 }, r: { x: C.foot.r.x, z: C.foot.r.z, yaw: 0 } };
  const by = { l: prog.steps.filter((x) => x.s === 'l').sort((a, b) => a.t0 - b.t0), r: prog.steps.filter((x) => x.s === 'r').sort((a, b) => a.t0 - b.t0) };
  const airAt = (tt: number) => { let h = 0; for (const f of prog.flights) if (tt > f.a && tt < f.b) { const u = (tt - f.a) / (f.b - f.a); h = Math.max(h, 4 * f.h * u * (1 - u)); } return h; };
  const footAt = (sd: Side, tt: number): { spot: { x: number; z: number; yaw: number }; plant: LegPlant } => {
    let c = init[sd];
    let arc = 0;
    for (const st of by[sd]) {
      if (tt >= st.t1) { c = st.to; continue; }
      if (tt > st.t0) {
        const u = (tt - st.t0) / (st.t1 - st.t0), w = ss(u);
        c = { x: lerp(c.x, st.to.x, w), z: lerp(c.z, st.to.z, w), yaw: lerp(c.yaw, st.to.yaw, w) };
        arc = st.arc * Math.sin(Math.PI * clamp01(u)) ** 0.8;
      }
      break;
    }
    return { spot: c, plant: { kind: 'plant', x: c.x, z: c.z, pitch: prog.fpitch[sd].at(tt) + (arc > 0 ? 6 * arc / 0.05 : 0), yaw: c.yaw, lift: arc + airAt(tt) } };
  };
  const keys: MlbKey[] = [];
  const errs: number[] = [], pens: number[] = [];
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<Side, Euler>> = {};
  const toLocal = (root: Root, p: Vector3) => yawV(-root.yaw, V(p.x - root.x, 0, p.z - root.z)).setY(p.y - root.y);
  const tgtW = V(0, 1.4, 2.6);
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const yaw = prog.yaw(tt);
    const fl = footAt('l', tt), fr = footAt('r', tt);
    // the pelvis over the feet's centre (the rest stance's offsets turned with each foot), shifted
    const cl = yawV(fl.spot.yaw, V(C.foot.l.x, 0, C.foot.l.z)), cr = yawV(fr.spot.yaw, V(C.foot.r.x, 0, C.foot.r.z));
    const cx = (fl.spot.x - cl.x + fr.spot.x - cr.x) / 2, cz = (fl.spot.z - cl.z + fr.spot.z - cr.z) / 2;
    const sh = yawV(yaw, V(prog.shx(tt), 0, prog.shz(tt)));
    const F: DFrame = { px: cx + sh.x, pz: cz + sh.z, hy: C.hyStand - prog.dip(tt) + airAt(tt), yaw, lean: prog.lean(tt), roll: prog.roll(tt), twist: prog.twist(tt), legs: { l: fl.plant, r: fr.plant }, arms: { l: prog.arms?.('l', tt) ?? REST, r: prog.arms?.('r', tt) ?? REST } };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    const lW = prog.lookW?.(tt);
    if (lW) tgtW.copy(lW);
    else {
      const lp = prog.look(tt);
      const lpw = yawV(yaw, V(lp.x, 0, lp.z));
      tgtW.set(F.px + lpw.x, lp.y, F.pz + lpw.z);
    }
    const lwt = prog.lw(tt);
    if (lwt > 0.001) {
      const a = aimHead(j, toLocal(root, tgtW));
      j.neck = slerpEuler(j.neck, a.neck, lwt);
      j.head = slerpEuler(j.head, a.head, lwt);
    }
    addHead(j, { pitch: prog.hp(tt), yaw: prog.hy(tt), roll: prog.hr(tt) });
    let g: FkResult = fkFull(j, root);
    prog.prop?.(tt, g);
    let e = NaN;
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm) });
    const first = prog.first, second = other(first);
    for (const sd of [first, second] as const) {
      if (prog.arms) continue;
      if (sd === second) g = fkFull(j, root);
      const h = prog.hands[sd].at(tt, g);
      const goal = loc(h.goal);
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (!h.moving && h.name !== 'rest') e = Math.max(Number.isNaN(e) ? 0 : e, r4(r.err));
    }
    let out = j;
    if (tt < 300 && !startsHeld) {
      out = { ...j } as JointPose;
      const w = ss(tt / 300);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    const shl = prog.shoulders?.(tt);
    keys.push({ tMs: Math.round(tt), joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold', ...(shl && (shl[0] > 0.0005 || shl[1] > 0.0005) ? { shoulders: [r4(shl[0]), r4(shl[1])] as [number, number] } : {}) });
    errs.push(e);
    const gq = fkFull(out, root);
    pens.push(r4(Math.max(handInHead(gq, 'l'), handInHead(gq, 'r'))));
    prog.post?.(tt, gq);
  }
  easeFlips(keys, undefined, prog.flips);
  return { keys, durationMs: total, beatMs, held, events: prog.ev, err: errs, pen: pens, ...(startsHeld ? { startsHeld } : {}), ...(prog.bpm !== undefined ? { bpm: prog.bpm } : spec.kind === 'macarena' ? { bpm: macBpm } : spec.kind === 'waltz' ? { bpm: waltzBpm } : spec.kind === 'floss' ? { bpm: flossBpm } : spec.kind === 'salsa' ? { bpm: salsaBpm } : {}) };
}
let macBpm = 103;
let waltzBpm = 87;
let flossBpm = 116;
let salsaBpm = 182;

function beatWindows(run: MlbRun, total: number): Map<number, [number, number]> {
  const beatMs = new Map<number, [number, number]>();
  const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
  let acc = 0;
  for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  return beatMs;
}

/** An arm whose solution flips between two frames (a bone turning round while the hand barely moves) is eased across the flip (react.ts). */
function easeFlips(keys: MlbKey[], skip?: (t: number) => boolean, opts: { move?: number; half?: number } = {}): void {
  const move = opts.move ?? 0.07, half = opts.half ?? 4;
  for (const sd of ['l', 'r'] as const) {
    const pos = keys.map((key) => { const gg = fkFull(key.joints, key.root); return { s: gg.pos[`${sd}_shoulder`].clone(), e: gg.pos[`${sd}_elbow`].clone(), w: gg.pos[`${sd}_wrist`].clone() }; });
    for (let i = 1; i < keys.length; i++) {
      if (skip?.(keys[i].tMs)) continue;
      const a0 = pos[i - 1], a1 = pos[i];
      const up = a1.e.clone().sub(a1.s).angleTo(a0.e.clone().sub(a0.s)) / DEG, fo = a1.w.clone().sub(a1.e).angleTo(a0.w.clone().sub(a0.e)) / DEG;
      if (Math.max(up, fo) < 26 || a1.w.distanceTo(a0.w) > move) continue;
      const a = Math.max(0, i - half), z = Math.min(keys.length - 1, i + half - 1);
      const ka = keys[a], kz = keys[z];
      for (let q = a + 1; q < z; q++) {
        const u = ss((keys[q].tMs - ka.tMs) / Math.max(1, kz.tMs - ka.tMs));
        const jj = { ...keys[q].joints } as JointPose;
        for (const nm of ARM_J[sd]) jj[nm] = slerpE(ka.joints[nm], kz.joints[nm], u);
        keys[q] = { ...keys[q], joints: jj };
      }
      i = z;
    }
  }
}

/** The elbow swivel the grip search picks for a goal on the rest body (a fixed swivel per place: no flips mid-dance). */
export function swOf(X: Ctx2, fn: GF, sws?: number[]): number {
  return bestGrip(X.rest, { x: 0, y: X.root0.y, z: 0, yaw: 0 }, fn(X.g0, 0), sws).sw;
}

// ---------- the macarena ----------
function macarenaProg(X: Ctx2, spec: MlbSpec): Prog {
  const { C, rr } = X;
  const P = MACARENA;
  const bpm = Math.round(rr(P.bpm) * 10) / 10;
  macBpm = bpm;
  const B = 60000 / bpm;
  const a = spec.side, b = other(a);
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const steps: FStep[] = [];
  const flights: { a: number; b: number; h: number }[] = [];
  const fpitch = { l: new Track(0), r: new Track(0) };

  // ---- the places (goals on the posed body) ----
  const restG = (s: Side): GF => (g) => asIs(g, s);
  /** In front, the arm straight at shoulder height; the palm turned from down (0) through the thumb up (0.5) to up (1). */
  const outG = (s: Side, up: number, sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const S = g.pos[`${s}_shoulder`];
    const fwd = dir(Cf, -k * 0.06, -0.04, 1);
    const pt = S.clone().addScaledVector(fwd, P.reach);
    const n = Cf.u.clone().multiplyScalar(-Math.cos(Math.PI * up)).addScaledVector(Cf.r, -k * Math.sin(Math.PI * up));
    return fnGoal(s, pt, PALM_PT, fwd, n, sw);
  };
  /** The palm on the front / top of the opposite shoulder, the fingers over it toward the back; the second hand over the first's forearm. */
  const shoulderG = (s: Side, second: boolean, sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest'), o = other(s), ko = k_(o);
    const S = g.pos[`${o}_shoulder`];
    const pt = S.clone().addScaledVector(Cf.f, 0.065 + (second ? 0.03 : 0)).addScaledVector(Cf.u, 0.045 + (second ? 0.012 : 0)).addScaledVector(Cf.r, -ko * 0.035);
    return fnGoal(s, pt, PALM_PT, dir(Cf, ko * 0.55, 0.35, -0.75), dir(Cf, 0, -0.55, -0.85), sw);
  };
  /** The palm on the back of the head on its own side, the fingers up toward the crown. */
  const headG = (s: Side, sw: number): GF => (g) => {
    const k = k_(s);
    const q = g.rot.head, o = g.pos.head;
    const sc = scalp(-60, k * 38, 0.012);
    const pt = sc.p.clone().applyQuaternion(q).add(o);
    const n = sc.n.clone().applyQuaternion(q).negate();
    const Hf = frameOf(g, 'head');
    return fnGoal(s, pt, PALM_PT, dir(Hf, -k * 0.45, 0.85, 0.2), n, sw);
  };
  /** The palm on the opposite front hip (the front pocket), the fingers down and in; the second hand over the first. */
  const hipG = (s: Side, second: boolean, sw: number): GF => (g) => {
    const H = frameOf(g, 'hips'), o = other(s), ko = k_(o);
    const pt = at(H, ko * 0.1, -0.02 + (second ? 0.012 : 0), 0.125 + (second ? 0.03 : 0));
    return fnGoal(s, pt, PALM_PT, dir(H, ko * 0.35, -0.9, 0.1), dir(H, -ko * 0.25, 0, -1), sw);
  };
  /** The palm on its own buttock, the fingers down. */
  const buttG = (s: Side, sw: number): GF => (g) => {
    const H = frameOf(g, 'hips'), k = k_(s);
    const pt = at(H, k * 0.085, -0.07, -0.13);
    return fnGoal(s, pt, PALM_PT, dir(H, -k * 0.15, -1, -0.1), dir(H, k * 0.15, 0, 1), sw);
  };
  /** Ready by the waist (the elbows bent, the hands a little forward): through the jump. */
  const readyG = (s: Side, sw: number): GF => (g) => {
    const H = frameOf(g, 'hips'), k = k_(s);
    return fnGoal(s, at(H, k * 0.25, 0.14, 0.16), PALM_PT, dir(H, -k * 0.2, -0.3, 1), dir(H, -k, 0, 0), sw);
  };
  /** Via points round the body (no fixed orientation of their own: the neighbours' blend). */
  const viaG = (s: Side, F: 'chest' | 'hips', x: number, y: number, z: number, like: GF, like2: GF, u: number): GF => (g, t) => {
    const Fr = frameOf(g, F), k = k_(s);
    const A = like(g, t), Bg = like2(g, t);
    const fingers = A.fingers.clone().lerp(Bg.fingers, u).normalize();
    return { side: s, pt: at(Fr, k * x, y, z), e: PALM_PT, fingers, palm: ortho(A.palm.clone().lerp(Bg.palm, u), fingers), sw: lerp(A.sw, Bg.sw, u) };
  };
  // the swivels (searched once on the rest body)
  const SW = {} as Record<Side, { out: number; up: number; sh: number; head: number; hip: number; butt: number; ready: number }>;
  for (const s of [a, b] as const) {
    const sec = s === b;
    SW[s] = {
      out: swOf(X, outG(s, 0, 20)), up: swOf(X, outG(s, 1, 20)), sh: swOf(X, shoulderG(s, sec, 20)), head: swOf(X, headG(s, 20), [-20, 0, 20, 40, 60, 80, 100, 120]),
      hip: swOf(X, hipG(s, sec, 20)), butt: swOf(X, buttG(s, 20), [-40, -20, 0, 20, 40, 60, 80]), ready: swOf(X, readyG(s, 20)),
    };
  }
  const G = {} as Record<Side, Record<'rest' | 'out' | 'mid' | 'up' | 'sh' | 'head' | 'hip' | 'butt' | 'ready', GF>>;
  for (const s of [a, b] as const) {
    const sec = s === b, w = SW[s];
    G[s] = { rest: restG(s), out: outG(s, 0, w.out), mid: outG(s, 0.5, lerp(w.out, w.up, 0.5)), up: outG(s, 1, w.up), sh: shoulderG(s, sec, w.sh), head: headG(s, w.head), hip: hipG(s, sec, w.hip), butt: buttG(s, w.butt), ready: readyG(s, w.ready) };
  }

  // ---- the timeline ----
  const T0 = 1.5 * B;
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', G[s].rest).add(T0 - 0.6 * B, 'rest', G[s].rest);
  const mv = P.move * B;
  let yaw = 0;
  const yawK: [number, number, number, number][] = [];
  const swirlW: [number, number][] = [];
  const dipK: [number, number][] = [[0, 0], [T0 - B, P.soft]];
  let cEnd = T0;
  const cycles = spec.cycles ?? P.cycles;
  for (let c = 0; c < cycles; c++) {
    const c0 = T0 + c * 16 * B;
    const cnt = (i: number) => c0 + i * B;
    for (let i = 0; i < 16; i++) ev.counts.push(Math.round(cnt(i)));
    const place = (i: number, s: Side, name: string, fn: GF, vias: GF[] = [], dur = mv) => {
      const t1 = cnt(i), t0 = t1 - dur;
      const H = hands[s];
      // (the hand leaves its last place at t0: that place is held until then)
      const last = H.k[H.k.length - 1];
      if (last.t < t0 - 1) H.add(t0, last.name, last.fn);
      vias.forEach((v, q) => H.add(t0 + ((q + 1) / (vias.length + 1)) * dur, `${name}_via${q}`, v, false));
      H.add(t1, name, fn);
      ev.moves.push([s, name, Math.round(t0), Math.round(t1)]);
    };
    // 1-2 out palm down, 3-4 palms up (through thumbs up), 5-6 the opposite shoulders, 7-8 behind the head, 9-10 the
    // opposite front hips, 11-12 the own buttocks
    for (const s of [a, b] as const) {
      const off = s === a ? 0 : 1;
      place(0 + off, s, 'out', G[s].out);
      place(2 + off, s, 'up', G[s].up, [G[s].mid]);
      place(4 + off, s, 'shoulder', G[s].sh);
      place(6 + off, s, 'head', G[s].head, [viaG(s, 'chest', 0.2, 0.33, 0.16, G[s].sh, G[s].head, 0.6)], 0.78 * B);
      place(8 + off, s, 'hip', G[s].hip, [viaG(s, 'chest', 0.22, 0.22, 0.24, G[s].head, G[s].hip, 0.35), viaG(s, 'chest', 0.05, -0.12, 0.3, G[s].head, G[s].hip, 0.75)], 0.78 * B);
      place(10 + off, s, 'butt', G[s].butt, [viaG(s, 'hips', 0.17, 0.05, 0.22, G[s].hip, G[s].butt, 0.4), viaG(s, 'hips', 0.27, 0.0, -0.02, G[s].hip, G[s].butt, 0.75)], 0.72 * B);
    }
    // the knee bounce on the arm counts (down on the count)
    for (let i = 0; i < 12; i++) { dipK.push([cnt(i) - 0.5 * B, P.soft]); dipK.push([cnt(i), P.soft + P.bounce]); }
    // 13-15: the hips circle (the hands stay on the backside)
    const s0 = cnt(11) + 0.35 * B, s1 = cnt(14) + 0.5 * B;
    swirlW.push([s0, s1]);
    ev.swirls.push([Math.round(s0), Math.round(s1)]);
    dipK.push([cnt(11) + 0.2 * B, P.soft + 0.01]);
    dipK.push([s1, P.soft + 0.015]);
    // 16: the jump with a quarter turn to the left; the hands off the backside to ready, then out on the next 1
    const tA = cnt(15) - 0.12 * B, tL = tA + P.flight;
    dipK.push([tA - 0.35 * B, P.soft + P.crouch]);
    dipK.push([tA, -0.02]);
    dipK.push([tL, 0.005]);
    dipK.push([tL + 90, P.soft + P.absorb]);
    dipK.push([tL + 0.75 * B, P.soft]);
    flights.push({ a: tA, b: tL, h: P.height });
    ev.air.push([Math.round(tA), Math.round(tL)]);
    ev.dyn.push([Math.round(tA - 0.5 * B), Math.round(tL + 0.8 * B)]);
    const y1 = yaw + P.turn * (a === 'r' ? 1 : -1) * 1;
    yawK.push([tA, tL, yaw, y1]);
    for (const sd of ['l', 'r'] as const) {
      steps.push({ s: sd, t0: tA, t1: tL, to: footSpot(C, sd, { x: 0, z: 0, yaw: y1 }), arc: 0 });
      fpitch[sd].to(tA - 70, tA, 14).to(tL - 60, tL, 5).to(tL, tL + 90, 0);
    }
    yaw = y1;
    ev.turns.push(y1);
    for (const s of [a, b] as const) {
      const H = hands[s];
      const last = H.k[H.k.length - 1];
      H.add(tA - 0.15 * B, last.name, last.fn);
      H.add(tA + 0.5 * P.flight, 'ready_via', viaG(s, 'hips', 0.27, 0.05, 0.02, G[s].butt, G[s].ready, 0.5), false);
      H.add(tL + 0.1 * B, 'ready', G[s].ready);
    }
    cEnd = cnt(16);
  }
  // the end: the hands down to the sides, the knees straight
  const tE = cEnd + 0.2 * B;
  for (const s of ['l', 'r'] as const) { const H = hands[s]; const last = H.k[H.k.length - 1]; H.add(tE, last.name, last.fn); H.add(tE + 1.1 * B, 'rest', G[s].rest); }
  dipK.push([tE + 1.3 * B, 0]);
  const total = tE + 1.7 * B;
  ev.phases.cycles = [Math.round(T0 - mv), Math.round(cEnd)];
  dipK.sort((p, q) => p[0] - q[0]);
  const dipAt = (t: number) => { let v = dipK[0][1]; for (let i = 1; i < dipK.length; i++) { const [ta, va] = dipK[i - 1], [tb, vb] = dipK[i]; if (t <= ta) break; v = t >= tb ? vb : va + (vb - va) * ss((t - ta) / Math.max(1, tb - ta)); } return v; };
  const yawAt = (t: number) => { let v = 0; for (const [ta, tb, y0, y1] of yawK) { if (t <= ta) break; v = t >= tb ? y1 : lerp(y0, y1, ss((t - ta) / (tb - ta))); } return v; };
  // the swirl: the pelvis round the feet's centre (3 circles; eased in and out over a tenth of the window), the pelvis
  // tipping with it
  const swirl = (t: number): { x: number; z: number; env: number; th: number } => {
    for (const [s0, s1] of swirlW) {
      if (t <= s0 || t >= s1) continue;
      const u = (t - s0) / (s1 - s0);
      const th = 2 * Math.PI * P.swirl.n * u;
      const env = ss(u / 0.1) * (1 - ss((u - 0.9) / 0.1));
      return { x: env * P.swirl.r * Math.sin(th), z: -env * P.swirl.r * Math.cos(th), env, th };
    }
    return { x: 0, z: 0, env: 0, th: 0 };
  };
  // a small hip sway with the arm counts (toward the first arm's side on its counts)
  const sway = (t: number) => {
    for (let c = 0; c < cycles; c++) {
      const c0 = T0 + c * 16 * B, s0 = swirlW[c][0];
      if (t <= c0 - B || t >= s0) continue;
      const env = ss((t - c0 + B) / B) * (1 - ss((t - s0 + B) / B));
      return -k_(a) * 0.012 * Math.cos((Math.PI * (t - c0)) / B) * env;
    }
    return 0;
  };
  return {
    total,
    shx: (t) => swirl(t).x + sway(t), shz: (t) => swirl(t).z, dip: dipAt,
    lean: (t) => { const w = swirl(t); return 2 + 4 * w.env * -Math.cos(w.th); }, roll: (t) => { const w = swirl(t); return 5 * w.env * Math.sin(w.th) + 250 * sway(t); }, twist: () => 0, yaw: yawAt,
    hp: () => 0, hy: () => 0, hr: () => 0, lw: () => 0.5, look: () => V(0, 1.5, 3),
    steps, flights, fpitch, hands, first: a, ev,
  };
}

// ---------- the waltz ----------
/**
 * The leader's waltz (an implied partner): 84-90 BPM in 3/4.
 *   frame: the left hand raised at about eye height, out to the side and a little forward (holding the partner's right
 *     hand, the palm forward, the fingers up), the right hand in front of the chest on the partner's left shoulder blade
 *     (the palm toward the chest, the fingers across), both elbows up and out; the goals ride on the chest, so the top
 *     line moves with the trunk (steady), the head turned a little left and up (over the partner's right shoulder);
 *   bars 1-2: the box (L forward, R side, L close; R back, L side, R close: stride / side apart);
 *   bars 3-4: rotating natural turns travelling along the line of dance (L back turning right, R side, L close; R
 *     forward turning right, L side, R close: 45 deg a step, 135 a bar);
 *   bar 5: the underarm turn (the left hand raised over the head and circled once, the right hand off the back and
 *     open to the side; three steps in place turning the last 90 deg: 360 over the clip), the right foot closed;
 *   a bow (the right hand to the waist, the left hand out to the side, the trunk 30 deg over), the hands down.
 * Every step lands on its count (the foot off the floor the half count before); rise and fall each bar: down on 1
 * (low: the knees flexed), rising through 2 to 3 onto the balls of the feet (high: above standing, the heels come up),
 * lowering at the end of 3; the pelvis follows the weight foot (0.3 of the way), the trunk sways each bar.
 */
export const WALTZ = { bpm: [85, 90] as const, stride: 0.3, side: 0.28, step: 45, low: 0.034, high: -0.016, sway: 4, lod: [0.28, 0.15, 0.03] as const, head: 16, weight: 0.3, bow: 30 };

/** An elbow swivel for a goal on the rest body: the one that lifts the elbow highest and out, within a small miss, clear of the trunk. */
export function swUp(X: Ctx2, fn: GF, s: Side, sws = [-40, -20, 0, 20, 40, 60, 80, 100, 120, 140]): number {
  const root = { x: 0, y: X.root0.y, z: 0, yaw: 0 };
  let best = { sw: 20, v: Infinity };
  for (const sw of sws) {
    const goal = { ...fn(X.g0, 0), sw };
    const r = solveGoal(X.rest, root, goal);
    const g = fkFull({ ...X.rest, ...r.arm } as JointPose, root);
    const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`];
    const out = (e.x - sh.x) * k_(s);
    const v = r.err * 80 + Math.max(0, r.clash + 0.005) * 60 - Math.min(e.y - sh.y, 0.02) * 6 - Math.min(out, 0.14) * 3;
    if (v < best.v) best = { sw, v };
  }
  return best.sw;
}

function waltzProg(X: Ctx2): Prog {
  const { C, rr } = X;
  const P = WALTZ;
  const bpm = Math.round(rr(P.bpm) * 10) / 10;
  waltzBpm = bpm;
  const b = 60000 / bpm, bar = 3 * b;
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [], bars: [], steps: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const steps: FStep[] = [];
  const g0 = X.g0;
  const eyeUp = eyeOf(g0).y - g0.pos.l_shoulder.y;

  // ---- the places (goals on the posed body) ----
  const restG = (s: Side): GF => (g) => asIs(g, s);
  /** The left hand in the frame: up at eye height, out and a little forward; up = raised over the head (the underarm turn), circling with t. */
  const leftG = (sw: number, up = 0, circle?: [number, number]): GF => (g, t) => {
    const Cf = frameOf(g, 'chest');
    const S = g.pos.l_shoulder;
    let cx = 0, cz = 0;
    if (circle && t > circle[0] && t < circle[1]) { const u = (t - circle[0]) / (circle[1] - circle[0]); const env = Math.sin(Math.PI * u); cx = 0.07 * env * Math.sin(2 * Math.PI * u); cz = 0.07 * env * (1 - Math.cos(2 * Math.PI * u)) * 0.5; }
    const pt = S.clone().addScaledVector(Cf.r, lerp(0.27, 0.1, up) + cx).addScaledVector(Cf.u, eyeUp - 0.02 + 0.24 * up).addScaledVector(Cf.f, lerp(0.2, 0.17, up) + cz);
    return fnGoal('l', pt, PALM_PT, dir(Cf, lerp(0.12, -0.1, up), 1, lerp(0.12, 0.25, up)), dir(Cf, lerp(-0.35, -0.2, up), lerp(0, 0.4, up), 1), sw);
  };
  /** The right hand on the partner's left shoulder blade: in front of the chest, the palm toward it, the fingers across to the left. */
  const rightG = (sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest');
    return fnGoal('r', at(Cf, 0.0, 0.03, 0.35), PALM_PT, dir(Cf, 1, -0.3, 0.05), dir(Cf, 0.05, 0, -1), sw);
  };
  /** The right hand open to the side (the partner let go into the underarm turn). */
  const openG = (sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest');
    const S = g.pos.r_shoulder;
    return fnGoal('r', S.clone().addScaledVector(Cf.r, -0.46).addScaledVector(Cf.u, -0.2).addScaledVector(Cf.f, 0.2), PALM_PT, dir(Cf, -1, -0.2, 0.25), dir(Cf, 0, 0.3, 1), sw);
  };
  /** The bow: the right hand at the waist (the palm in), the left hand out low to the side (open, presenting). */
  const waistG = (sw: number): GF => (g) => {
    const H = frameOf(g, 'hips');
    return fnGoal('r', at(H, 0.03, 0.2, 0.16), PALM_PT, dir(H, 1, -0.15, 0), dir(H, 0, 0, -1), sw);
  };
  const presentG = (sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest');
    const S = g.pos.l_shoulder;
    return fnGoal('l', S.clone().addScaledVector(Cf.r, 0.42).addScaledVector(Cf.u, -0.36).addScaledVector(Cf.f, 0.22), PALM_PT, dir(Cf, 0.8, -0.4, 0.4), dir(Cf, -0.1, 0.6, 1), sw);
  };
  const SW = { l: swUp(X, leftG(20), 'l'), r: swUp(X, rightG(20), 'r'), up: swUp(X, leftG(20, 1), 'l'), open: swOf(X, openG(20)), waist: swOf(X, waistG(20)), present: swOf(X, presentG(20)) };
  const G = { l: leftG(SW.l), r: rightG(SW.r), up: leftG(SW.up, 1), open: openG(SW.open), waist: waistG(SW.waist), present: presentG(SW.present) };

  // ---- the steps ----
  const T0 = 950;
  const beatT = (k: number) => T0 + k * b;
  const cur: Record<Side, { x: number; z: number; yaw: number }> = { l: { x: C.foot.l.x, z: C.foot.l.z, yaw: 0 }, r: { x: C.foot.r.x, z: C.foot.r.z, yaw: 0 } };
  const wt = new Track(0.5);
  let k = 0;
  const stepTo = (s: Side, c: { x: number; z: number }, yaw: number, name: string, arc = 0.035) => {
    const t1 = beatT(k), t0 = t1 - 0.5 * b;
    const to = footSpot(C, s, { x: c.x, z: c.z, yaw });
    steps.push({ s, t0, t1, to, arc });
    cur[s] = to;
    ev.steps!.push([s, name, Math.round(t0), Math.round(t1)]);
    wt.to(t1 - 0.3 * b, t1 + 0.15 * b, s === 'r' ? 1 : 0);
    k++;
  };
  const d = P.stride, w = P.side;
  // bars 1-2: the box
  stepTo('l', { x: 0, z: d }, 0, 'forward', 0.03);
  stepTo('r', { x: -w, z: d }, 0, 'side');
  stepTo('l', { x: -w, z: d }, 0, 'close', 0.025);
  stepTo('r', { x: -w, z: 0 }, 0, 'back', 0.03);
  stepTo('l', { x: 0, z: 0 }, 0, 'side');
  stepTo('r', { x: 0, z: 0 }, 0, 'close', 0.025);
  // bars 3-4: natural turns along the line of dance (behind the dancer at the start)
  const lod = { x: 0, z: -1 };
  const c = { x: 0, z: 0 };
  let yaw = 0;
  const turnBar = (s: Side, names: [string, string, string]) => {
    const order: Side[] = [s, other(s), s];
    for (let q = 0; q < 3; q++) {
      c.x += lod.x * P.lod[q]; c.z += lod.z * P.lod[q];
      yaw -= P.step;
      stepTo(order[q], c, yaw, names[q], q === 2 ? 0.025 : 0.035);
    }
    ev.turns.push(yaw);
  };
  turnBar('l', ['back_turn', 'side', 'close']);
  turnBar('r', ['forward_turn', 'side', 'close']);
  // bar 5: the underarm turn, three steps in place turning the last 90 deg
  const kU = k;
  for (const [q, s] of (['l', 'r', 'l'] as Side[]).entries()) { yaw -= 30; stepTo(s, c, yaw, 'in_place', 0.025); void q; }
  ev.turns.push(yaw);
  // the right foot closes for the bow
  const kB = k;
  stepTo('r', c, yaw, 'close', 0.02);
  const nBars = 5;
  for (let q = 0; q < nBars * 3; q++) ev.counts.push(Math.round(beatT(q)));
  for (let q = 0; q < nBars; q++) ev.bars!.push(Math.round(beatT(3 * q)));
  ev.dyn.push([Math.round(steps[0].t0 - 120), Math.round(steps[steps.length - 1].t1 + 0.4 * b)]);
  ev.phases.hold = [300, Math.round(T0 - 0.4 * b)];
  ev.phases.box = [Math.round(beatT(0) - 0.5 * b), Math.round(beatT(6))];
  ev.phases.turn = [Math.round(beatT(6) - 0.5 * b), Math.round(beatT(12))];
  ev.phases.underarm = [Math.round(beatT(kU) - 0.5 * b), Math.round(beatT(15))];

  // the feet's spots (as the frame loop moves them) for the weight shift and the heading
  const by = { l: steps.filter((x) => x.s === 'l'), r: steps.filter((x) => x.s === 'r') };
  const spotAt = (sd: Side, t: number) => {
    let q = { x: C.foot[sd].x, z: C.foot[sd].z, yaw: 0 };
    for (const st of by[sd]) {
      if (t >= st.t1) { q = st.to; continue; }
      if (t > st.t0) { const u = ss((t - st.t0) / (st.t1 - st.t0)); q = { x: lerp(q.x, st.to.x, u), z: lerp(q.z, st.to.z, u), yaw: lerp(q.yaw, st.to.yaw, u) }; }
      break;
    }
    return q;
  };
  const yawAt = (t: number) => (spotAt('l', t).yaw + spotAt('r', t).yaw) / 2;
  const shiftAt = (t: number) => {
    const L = spotAt('l', t), Rr = spotAt('r', t);
    const u = P.weight * (wt.at(t) - 0.5);
    return yawV(-yawAt(t), V((Rr.x - L.x) * u, 0, (Rr.z - L.z) * u));
  };

  // ---- rise and fall, sway ----
  const dipK: [number, number][] = [[0, 0], [T0 - 1.2 * b, 0.008], [T0 - 0.3 * b, P.low * 0.8]];
  for (let q = 0; q < nBars; q++) {
    const t1 = beatT(3 * q);
    dipK.push([t1 + 0.1 * b, P.low], [t1 + b, 0.004], [t1 + 2 * b, P.high], [t1 + 2.55 * b, P.high * 0.8]);
  }
  const tBow = beatT(kB);
  dipK.push([tBow, 0.01]);
  const swayAt = (t: number) => {
    for (let q = 0; q < 4; q++) {
      const t1 = beatT(3 * q) - 0.3 * b;
      if (t > t1 && t < t1 + bar) return (q % 2 ? -1 : 1) * P.sway * Math.sin((Math.PI * (t - t1)) / bar);
    }
    return 0;
  };

  // ---- the hands ----
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s));
  hands.l.add(T0 - 0.4 * b, 'frame', G.l);
  hands.r.add(T0 - 0.4 * b, 'frame', G.r);
  // the underarm turn: the left hand up over the head and circled, the right hand off the back
  const u0 = beatT(kU) - 0.9 * b, u1 = beatT(kU) - 0.1 * b, u2 = beatT(kU + 2) + 0.4 * b, u3 = beatT(kU + 3) - 0.1 * b;
  const upC = leftG(SW.up, 1, [u1, u2]);
  hands.l.add(u0, 'frame', G.l).add(u1, 'up', upC).add(u2, 'up', upC);
  hands.r.add(u0, 'frame', G.r).add(u1 + 0.2 * b, 'open', G.open).add(u2, 'open', G.open);
  // the bow
  const b0 = tBow - 0.2 * b, b1 = b0 + 420, b2 = b1 + 350, b3 = b2 + 450;
  hands.l.add(u3, 'present', G.present).add(b3, 'present', G.present).add(b3 + 560, 'rest', restG('l'));
  hands.r.add(u3, 'waist', G.waist).add(b3, 'waist', G.waist).add(b3 + 560, 'rest', restG('r'));
  ev.phases.bow = [Math.round(b0), Math.round(b3)];
  dipK.push([b3 + 450, 0]);
  dipK.sort((p, q) => p[0] - q[0]);
  const dipAt = (t: number) => { let v = dipK[0][1]; for (let i = 1; i < dipK.length; i++) { const [ta, va] = dipK[i - 1], [tb, vb] = dipK[i]; if (t <= ta) break; v = t >= tb ? vb : va + (vb - va) * ss((t - ta) / Math.max(1, tb - ta)); } return v; };
  const bowT = new Track(0).to(b0, b1, P.bow).to(b2, b3, 0);
  // the frame's posture: the top line a little back, the head left and up (over the partner's right shoulder)
  const frameW = new Track(0).to(300, T0 - 0.4 * b, 1).to(u0, u1, 0.35).to(u2, u3, 0);
  const total = b3 + 700;
  return {
    total,
    shx: (t) => shiftAt(t).x, shz: (t) => shiftAt(t).z, dip: dipAt,
    lean: (t) => -1.5 * frameW.at(t) + bowT.at(t), roll: swayAt, twist: () => 0, yaw: yawAt,
    hp: (t) => 5 * frameW.at(t) - 0.9 * bowT.at(t), hy: (t) => P.head * frameW.at(t), hr: (t) => 0.5 * swayAt(t), lw: () => 0, look: () => V(0, 1.5, 3),
    steps, flights: [], fpitch, hands, first: 'l', ev,
  };
}

// ---------- the party dances: a hula hoop, the floss, salsa (docs/party.md) ----------
/**
 * The hula hoop (rev / s, m, deg, ms): the hoop spins 1.8-2.2 rev a second round the waist (R 0.5 m, the tube 1.3 cm);
 * the waist an ellipse 15 cm across to the side, 12 cm front-back, 11 cm over the pelvis; held, the hoop's centre 12.5 cm
 * behind the waist's, the hands on it 37 deg either side of the front; the pelvis circles 3 cm round the feet, 40 deg
 * ahead of the contact; the hoop tilts 5 deg (the far side down); the wind-up turns it 35 deg to the right; spin-up 550 ms,
 * spin-down 400 ms; the knees soft 2.5 cm; the hoop's own turn 0.7 of its orbit.
 */
export const HULA = { hz: [1.8, 2.2] as const, waist: { a: 0.15, b: 0.12, up: 0.11 }, held: 0.125, grip: 37, circle: 0.03, lead: 40, tilt: 5, wind: 35, spinUp: 550, spinDown: 400, soft: 0.025, roll: 0.7, spinMs: 6800 };
/** The hoop's radius and tube (props.ts MLB_PROPS.hoop mirrors it). */
export const HOOP_GEO = { R: 0.5, tube: 0.013 } as const;
/** The waist's radius toward a heading-frame direction (rad, 0 = forward, + to the left). */
const waistR = (phi: number) => { const { a, b } = HULA.waist; return (a * b) / Math.hypot(b * Math.sin(phi), a * Math.cos(phi)); };
const dirY = (phi: number) => V(Math.sin(phi), 0, Math.cos(phi));

function hulaProg(X: Ctx2, held: MlbHeldRec[]): Prog {
  const { rr } = X;
  const P = HULA, G0 = HOOP_GEO;
  const hz = Math.round(rr(P.hz) * 100) / 100;
  const Om = 2 * Math.PI * hz / 1000;
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  // ---- the hoop's turn: held, wound up to the right, thrown to the left, spun up, steady, spun down into the hands ----
  const tW0 = 350, tW1 = 900, t1 = 1050, t2 = t1 + P.spinUp;
  const phi1 = -P.wind * DEG;
  const nRev = Math.round((phi1 + Om * (P.spinMs - P.spinUp / 2 - P.spinDown / 2)) / (2 * Math.PI));
  const t3 = t2 + (2 * Math.PI * nRev - phi1 - Om * (P.spinUp + P.spinDown) / 2) / Om;
  const t4 = t3 + P.spinDown;
  const phiAt = (t: number): number => {
    if (t <= tW0) return 0;
    if (t <= tW1) return phi1 * ss((t - tW0) / (tW1 - tW0));
    if (t <= t1) return phi1;
    if (t <= t2) return phi1 + (Om * (t - t1) ** 2) / (2 * (t2 - t1));
    const p2 = phi1 + (Om * (t2 - t1)) / 2;
    if (t <= t3) return p2 + Om * (t - t2);
    const p3 = p2 + Om * (t3 - t2);
    if (t <= t4) { const u = t - t3; return p3 + Om * u - (Om * u * u) / (2 * (t4 - t3)); }
    return 2 * Math.PI * nRev;
  };
  // the hoop on the waist (0 = held off it, 1 = riding on it); the pelvis circle's envelope
  const onW = new Track(0).to(t1, t1 + 260, 1).to(t3 + 0.5 * P.spinDown, t4, 0);
  const env = new Track(0).to(t1 + 100, t2, 1).to(t3 - 100, t4, 0);
  const hoop = { c: V(0, 1, 0), f: V(0, 0, 1), u: V(0, 1, 0), phi: 0 };
  const path: number[][] = [];
  const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
  /** The hoop's state on the posed body: its centre opposite the contact (the waist's edge toward phi), tilted with its far side down, its own turn. */
  const hoopAt = (t: number, g: FkResult) => {
    const H = frameOf(g, 'hips');
    const W = H.o.clone().addScaledVector(H.u, P.waist.up);
    const phi = phiAt(t);
    const d = dirY(phi);
    const w = onW.at(t);
    const off = lerp(-P.held, waistR(phi) + G0.tube - G0.R, w);
    const c = W.clone().addScaledVector(d, off);
    // (held: level; riding: tilted toward the far side)
    const ti = P.tilt * DEG * w;
    const u = V(0, Math.cos(ti), 0).addScaledVector(d, -Math.sin(ti)).normalize();
    const f = ortho(dirY(phi * P.roll), u);
    hoop.c.copy(c); hoop.u.copy(u); hoop.f.copy(f); hoop.phi = phi;
    return hoop;
  };
  const prop = (t: number, g: FkResult) => {
    const h = hoopAt(t, g);
    if (!path.length || t - path[path.length - 1][0] >= FRAME_MS - 1 || t >= total) {
      const a = h.c, b = h.c.clone().add(h.f), c = h.c.clone().add(h.u);
      path.push([Math.round(t), r5(a.x), r5(a.y), r5(a.z), r5(b.x), r5(b.y), r5(b.z), r5(c.x), r5(c.y), r5(c.z)]);
    }
  };
  held.push({ object: 'hoop', kind: 'mlb', side: 'l', t0: 0, t1: -1, path });

  // ---- the hands ----
  /** On the hoop, either side of the front (the hoop as this frame's prop() left it): the palm over the tube, the fingers round it. */
  const gripG = (s: Side, sw: number): GF => () => {
    const k = k_(s);
    const beta = hoop.phi + k * P.grip * DEG;
    const rad = ortho(dirY(beta), hoop.u);
    const pt = hoop.c.clone().addScaledVector(rad, HOOP_GEO.R).addScaledVector(hoop.u, 0.025);
    const fingers = rad.clone().multiplyScalar(0.55).addScaledVector(hoop.u, -0.8).normalize();
    return fnGoal(s, pt, PALM_PT, fingers, rad.clone().multiplyScalar(-0.2).addScaledVector(hoop.u, -1), sw);
  };
  /** Out to the side at shoulder height (a little forward, the elbow soft, the palm down). */
  const outG = (s: Side, sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const S = g.pos[`${s}_shoulder`];
    const dv = dir(Cf, k, 0.08, 0.22);
    return fnGoal(s, S.clone().addScaledVector(dv, 0.57), PALM_PT, dv, dir(Cf, 0, -1, 0.05), sw);
  };
  /** Up over the head (a wide V, the palms in). */
  const upG = (s: Side, sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const S = g.pos[`${s}_shoulder`];
    const dv = dir(Cf, k * 0.42, 1, 0.12);
    return fnGoal(s, S.clone().addScaledVector(dv, 0.57), PALM_PT, dv, dir(Cf, -k, 0.1, 0), sw);
  };
  /** Ready over the hoop at the front (to catch it). */
  const readyG = (s: Side, sw: number): GF => (g) => {
    const H = frameOf(g, 'hips'), k = k_(s);
    return fnGoal(s, at(H, k * 0.29, P.waist.up + 0.13, 0.27), PALM_PT, dir(H, k * 0.4, -0.5, 0.6), dir(H, 0, -1, 0.15), sw);
  };
  hoopAt(0, X.g0);
  const SW = { l: { out: swOf(X, outG('l', 20)), up: swOf(X, upG('l', 20)), ready: swOf(X, readyG('l', 20)), grip: swOf(X, gripG('l', 20)) }, r: { out: swOf(X, outG('r', 20)), up: swOf(X, upG('r', 20)), ready: swOf(X, readyG('r', 20)), grip: swOf(X, gripG('r', 20)) } };
  const tOut = t1 + 420, tUp0 = 3700, tUp1 = 4350, tDn0 = Math.min(t3 - 900, 6200), tDn1 = tDn0 + 600;
  for (const s of ['l', 'r'] as const) {
    const out = outG(s, SW[s].out), up = upG(s, SW[s].up), ready = readyG(s, SW[s].ready), grip = gripG(s, SW[s].grip);
    hands[s].add(0, 'hoop', grip).add(t1 + 110, 'hoop', grip).add(tOut, 'out', out).add(tUp0, 'out', out).add(tUp1, 'up', up).add(tDn0, 'up', up).add(tDn1, 'out', out)
      .add(t3 - 120, 'out', out).add(t3 + 200, 'ready', ready).add(t4 + 60, 'hoop', grip);
  }
  ev.phases.hold = [0, Math.round(tW0)];
  ev.phases.windup = [Math.round(tW0), Math.round(t1)];
  ev.phases.spin = [Math.round(t1), Math.round(t4)];
  ev.phases.steady = [Math.round(t2), Math.round(t3)];
  ev.phases.armsUp = [Math.round(tUp1), Math.round(tDn0)];
  ev.phases.catch = [Math.round(t3), Math.round(t4 + 60)];
  ev.hoop = { hz, revs: nRev };
  const total = t4 + 500;
  // the trunk winds with the hoop and lets go; the pelvis circles 40 deg ahead of the contact
  const twistT = new Track(0).to(tW0, tW1, -14).to(t1, t1 + 300, 0);
  const pel = (t: number) => dirY(phiAt(t) + P.lead * DEG).multiplyScalar(P.circle * env.at(t));
  const dip = new Track(0.005).to(tW0, tW1, P.soft).to(t4 + 100, total - 100, 0.008);
  return {
    total,
    shx: (t) => pel(t).x, shz: (t) => pel(t).z, dip: (t) => dip.at(t),
    lean: (t) => 1 + 2.5 * env.at(t) * Math.cos(phiAt(t) + P.lead * DEG), roll: (t) => -2.5 * env.at(t) * Math.sin(phiAt(t) + P.lead * DEG), twist: (t) => twistT.at(t), yaw: () => 0,
    hp: () => 0, hy: () => 0, hr: () => 0, lw: () => 0, look: () => V(0, 1.5, 3),
    steps: [], flights: [], fpitch, hands, prop, first: 'l', ev,
  };
}

/**
 * The floss (BPM, deg, m): 112-120 BPM, 16 counts (one swing a count). The arms straight (the elbow soft, 12 deg), driven
 * by their directions from the shoulder in the chest's frame (x out to the arm's own side, y up, z forward; the hand's
 * place over the shoulder, m): crossed in front of the other hip (cross), out behind its own hip (back), out in front
 * of it (front, passing), in front of the middle (mid, passing). On a count the arms are out to one side: that side's
 * arm behind its hip, the other crossed in front; between, the near arm comes round its hip to the front and across
 * while the far arm uncrosses and goes round its own hip to the back (so the arm in front alternates). The hips go the
 * other way (6 cm), the pelvis rolled 6 deg (that hip up), the chest turned 12 deg with the arms; the knees soft 2 cm,
 * a 1 cm bounce on every count.
 */
export const FLOSS = { bpm: [112, 120] as const, counts: 16, cross: [-0.42, -0.4, 0.3] as const, back: [0.2, -0.5, -0.3] as const, front: [0.2, -0.5, 0.18] as const, mid: [-0.15, -0.45, 0.35] as const, bend: [0, 0.04, 0.2] as const, hip: 0.08, roll: 7, twist: 14, soft: 0.02, bounce: 0.01 };

function flossProg(X: Ctx2): Prog {
  const { rr } = X;
  const P = FLOSS;
  const bpm = Math.round(rr(P.bpm) * 10) / 10;
  flossBpm = bpm;
  const B = 60000 / bpm;
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const v3 = (p: readonly number[]) => V(p[0], p[1], p[2]).normalize();
  const D = { cross: v3(P.cross), back: v3(P.back), front: v3(P.front), mid: v3(P.mid), rest: v3(REST.upper) };
  const up: Record<Side, VecKeys> = { l: new VecKeys(), r: new VecKeys() };
  // ---- the counts: even counts the arms out to the right (the left arm crossed in front, the right behind its hip), odd counts to the left ----
  const T0 = 1000;
  const cnt = (i: number) => T0 + i * B;
  const sideAt = (i: number): Side => (i % 2 === 0 ? 'r' : 'l');
  for (const s of ['l', 'r'] as const) up[s].add(0, D.rest).add(250, D.rest);
  // the lead-in: the left arm across the front (by the middle), the right back behind its hip
  up.l.add(T0 - 0.45 * B, D.mid, false);
  for (let i = 0; i < P.counts; i++) {
    const t = cnt(i), sd = sideAt(i), near = sd, far = other(sd);
    const stop = i === 0 || i === P.counts - 1;
    ev.counts.push(Math.round(t));
    up[near].add(t, D.back, stop);
    up[far].add(t, D.cross, stop);
    ev.moves.push([far, 'cross', Math.round(t - B), Math.round(t)]);
    if (i === P.counts - 1) break;
    up[near].add(t + 0.4 * B, D.front, false).add(t + 0.7 * B, D.mid, false);
    up[far].add(t + 0.3 * B, D.mid, false).add(t + 0.62 * B, D.front, false);
  }
  const cEnd = cnt(P.counts - 1);
  const lastFar = other(sideAt(P.counts - 1));
  up[lastFar].add(cEnd + 0.45 * B, D.mid, false);
  for (const s of ['l', 'r'] as const) up[s].add(cEnd + 1.3 * B, D.rest);
  const total = cEnd + 1.3 * B + 200;
  ev.phases.floss = [Math.round(T0), Math.round(cEnd)];
  const bendV = V(P.bend[0], P.bend[1], P.bend[2]);
  const restW = new Track(1).to(250, T0 - 0.3 * B, 0).to(cEnd + 0.3 * B, cEnd + 1.3 * B, 1);
  const arms = (s: Side, t: number): ArmDir => {
    const u = up[s].at(t);
    // (the elbow soft, the forearm a little forward of the upper arm; at rest the rest pose's own bend)
    const w = restW.at(t);
    const f = u.clone().add(bendV).normalize().lerp(v3(REST.fore), w).normalize();
    return { kind: 'dir', upper: [r4(u.x), r4(u.y), r4(u.z)], fore: [r4(f.x), r4(f.y), r4(f.z)] };
  };
  const env = new Track(0).to(T0 - 0.8 * B, T0, 1).to(cEnd, cEnd + B, 0);
  /** +1 = the arms out to the right (even counts), -1 = to the left; a cosine between the counts. */
  const armsAt = (t: number) => Math.cos((Math.PI * (t - T0)) / B);
  return {
    total,
    shx: (t) => P.hip * env.at(t) * armsAt(t), shz: () => 0,
    dip: (t) => env.at(t) * (P.soft + P.bounce * armsAt(t) ** 2),
    lean: () => 1, roll: (t) => P.roll * env.at(t) * armsAt(t), twist: (t) => -P.twist * env.at(t) * armsAt(t), yaw: () => 0,
    hp: () => 0, hy: () => 0, hr: () => 0, lw: () => 0, look: () => V(0, 1.5, 3),
    steps: [], flights: [], fpitch, hands, arms, first: 'l', ev,
  };
}

/**
 * Salsa (the leader's part, on 1; BPM, m, deg): 176-188 BPM, 8 counts a basic: 1 the left foot forward (the break),
 * 2 the right replaced, 3 the left back beside it, 4 a pause; 5 the right back, 6 the left replaced, 7 the right
 * beside it, 8 a pause. A basic, then two cross-body leads (1-2 forward and replace, 3 the left side turning 90 deg to
 * the left, 5-7 turning another 90 back into the slot: 180 each, 45 deg a step; the left hand raised over the head on
 * 4-6, leading the partner across), a finish on the next 1 (the right hand up, the left out). The breaks 20 cm, the
 * steps' lift 2.5 cm (1.2 cm a replace); the pelvis 0.42 of the way to the weight foot, the hip of the weight leg up
 * (6 deg roll) and back (7 deg turn, the chest held square); the knees soft 2.5 cm with a 0.8 cm settle on every step.
 */
export const SALSA = { bpm: [176, 188] as const, brk: 0.2, side: 0.12, step: 45, soft: 0.025, settle: 0.008, weight: 0.42, roll: 6, hip: 7, lift: 0.025, replace: 0.012 };

function salsaProg(X: Ctx2): Prog {
  const { C, rr } = X;
  const P = SALSA;
  const bpm = Math.round(rr(P.bpm) * 10) / 10;
  salsaBpm = bpm;
  const b = 60000 / bpm;
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [], bars: [], steps: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const steps: FStep[] = [];
  const T0 = 1100;
  const cnt = (i: number) => T0 + i * b;
  const cur: Record<Side, { x: number; z: number; yaw: number }> = { l: { x: C.foot.l.x, z: C.foot.l.z, yaw: 0 }, r: { x: C.foot.r.x, z: C.foot.r.z, yaw: 0 } };
  const wt = new Track(0.5);
  const dipK: [number, number][] = [[0, 0], [T0 - 2 * b, P.soft]];
  const stepAt = (i: number, s: Side, to: { x: number; z: number; yaw: number }, name: string, arc: number) => {
    const t1 = cnt(i), t0 = t1 - 0.5 * b;
    steps.push({ s, t0, t1, to, arc });
    cur[s] = to;
    ev.steps!.push([s, name, Math.round(t0), Math.round(t1)]);
    wt.to(t1 - 0.35 * b, t1 + 0.1 * b, s === 'r' ? 1 : 0);
    dipK.push([t1 - 0.3 * b, P.soft], [t1 + 0.15 * b, P.soft + P.settle]);
  };
  const c = { x: 0, z: 0 };
  let yaw = 0;
  const fw = (y: number) => yawV(y, V(0, 0, 1)), lf = (y: number) => yawV(y, V(1, 0, 0));
  const spot = (s: Side, x: number, z: number, y: number) => footSpot(C, s, { x, z, yaw: y });
  /** The basic: forward break on 1-3, back break on 5-7. */
  const basic = (k0: number) => {
    const f = fw(yaw);
    stepAt(k0, 'l', spot('l', c.x + f.x * P.brk, c.z + f.z * P.brk, yaw), 'forward', P.lift);
    stepAt(k0 + 1, 'r', { ...cur.r }, 'replace', P.replace);
    stepAt(k0 + 2, 'l', spot('l', c.x, c.z, yaw), 'close', P.lift);
    stepAt(k0 + 4, 'r', spot('r', c.x - f.x * P.brk, c.z - f.z * P.brk, yaw), 'back', P.lift);
    stepAt(k0 + 5, 'l', { ...cur.l }, 'replace', P.replace);
    stepAt(k0 + 6, 'r', spot('r', c.x, c.z, yaw), 'close', P.lift);
  };
  /** The cross-body lead: forward break and replace (turning 45), the left side out of the slot (90), the right back in (135), the left (180), the right beside it. */
  const cbl = (k0: number) => {
    const y0 = yaw, f = fw(y0);
    stepAt(k0, 'l', spot('l', c.x + f.x * P.brk, c.z + f.z * P.brk, y0), 'forward', P.lift);
    stepAt(k0 + 1, 'r', spot('r', c.x, c.z, y0 + P.step), 'replace_turn', P.replace + 0.008);
    const L = lf(y0);
    c.x += L.x * P.side; c.z += L.z * P.side;
    stepAt(k0 + 2, 'l', spot('l', c.x, c.z, y0 + 2 * P.step), 'side_turn', P.lift);
    stepAt(k0 + 4, 'r', spot('r', c.x, c.z, y0 + 3 * P.step), 'back_turn', P.lift);
    stepAt(k0 + 5, 'l', spot('l', c.x, c.z, y0 + 4 * P.step), 'turn', P.lift);
    stepAt(k0 + 6, 'r', spot('r', c.x, c.z, y0 + 4 * P.step), 'close', P.lift);
    yaw = y0 + 4 * P.step;
    ev.turns.push(yaw);
  };
  const figures: ('basic' | 'cbl')[] = ['basic', 'cbl', 'cbl'];
  figures.forEach((fg, q) => { ev.bars!.push(Math.round(cnt(8 * q))); if (fg === 'basic') basic(8 * q); else cbl(8 * q); });
  const nC = 8 * figures.length;
  for (let i = 0; i <= nC; i++) ev.counts.push(Math.round(cnt(i)));
  ev.dyn.push([Math.round(steps[0].t0 - 120), Math.round(steps[steps.length - 1].t1 + 0.4 * b)]);
  ev.phases.basic = [Math.round(cnt(0) - 0.5 * b), Math.round(cnt(7))];
  ev.phases.cbl = [Math.round(cnt(8) - 0.5 * b), Math.round(cnt(nC - 1))];
  const tF = cnt(nC);
  ev.phases.finish = [Math.round(tF - 0.6 * b), Math.round(tF + 0.5 * b)];

  // the feet's spots as the frame loop moves them (the weight shift, the heading)
  const by = { l: steps.filter((x) => x.s === 'l'), r: steps.filter((x) => x.s === 'r') };
  const spotAt = (sd: Side, t: number) => {
    let q = { x: C.foot[sd].x, z: C.foot[sd].z, yaw: 0 };
    for (const st of by[sd]) {
      if (t >= st.t1) { q = st.to; continue; }
      if (t > st.t0) { const u = ss((t - st.t0) / (st.t1 - st.t0)); q = { x: lerp(q.x, st.to.x, u), z: lerp(q.z, st.to.z, u), yaw: lerp(q.yaw, st.to.yaw, u) }; }
      break;
    }
    return q;
  };
  const yawAt = (t: number) => (spotAt('l', t).yaw + spotAt('r', t).yaw) / 2;
  const shiftAt = (t: number) => {
    const Lf = spotAt('l', t), Rf = spotAt('r', t);
    const u = P.weight * (wt.at(t) - 0.5) * 2 * env.at(t);
    // (toward the weight foot from the feet's middle: u = +-1 is all the way... scaled to P.weight)
    return yawV(-yawAt(t), V((Rf.x - Lf.x) * u * 0.5, 0, (Rf.z - Lf.z) * u * 0.5));
  };
  const env = new Track(0).to(T0 - 2 * b, T0 - b, 1).to(tF, tF + 2 * b, 0.3);
  /** The Cuban hip: +1 = the weight on the right foot. */
  const hipAt = (t: number) => (wt.at(t) - 0.5) * 2 * env.at(t);

  // ---- the arms ----
  const restG = (s: Side): GF => (g) => asIs(g, s);
  /** Open position: the hands low in front (the partner's hands), the elbows bent, the palms down. */
  const openG = (s: Side, sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    const S = g.pos[`${s}_shoulder`];
    return fnGoal(s, S.clone().addScaledVector(Cf.r, -k * 0.02).addScaledVector(Cf.u, -0.33).addScaledVector(Cf.f, 0.3), PALM_PT, dir(Cf, -k * 0.15, -0.1, 1), dir(Cf, k * 0.1, -1, 0), sw);
  };
  /** The left hand up over the head, a little forward (leading the partner across / under). */
  const liftG = (sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest');
    const S = g.pos.l_shoulder;
    return fnGoal('l', S.clone().addScaledVector(Cf.r, -0.08).addScaledVector(Cf.u, 0.33).addScaledVector(Cf.f, 0.2), PALM_PT, dir(Cf, -0.15, 1, 0.3), dir(Cf, 0.2, 0.2, 1), sw);
  };
  /** The right hand on the partner's back (in front of the chest, the palm toward it). */
  const backG = (sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest');
    return fnGoal('r', at(Cf, 0.02, -0.02, 0.33), PALM_PT, dir(Cf, 1, -0.2, 0.05), dir(Cf, 0.05, 0, -1), sw);
  };
  /** The finish: the right hand up (styling, the palm forward), the left out low to the side. */
  const upG = (sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest');
    const S = g.pos.r_shoulder;
    const dv = dir(Cf, -0.3, 1, 0.15);
    return fnGoal('r', S.clone().addScaledVector(dv, 0.56), PALM_PT, dv, dir(Cf, 0, 0.1, 1), sw);
  };
  const sideG = (sw: number): GF => (g) => {
    const Cf = frameOf(g, 'chest');
    const S = g.pos.l_shoulder;
    const dv = dir(Cf, 0.8, -0.55, 0.3);
    return fnGoal('l', S.clone().addScaledVector(dv, 0.55), PALM_PT, dv, dir(Cf, 0, -0.4, 1), sw);
  };
  const SW = { l: swOf(X, openG('l', 20)), r: swOf(X, openG('r', 20)), lift: swUp(X, liftG(20), 'l'), back: swUp(X, backG(20), 'r'), up: swOf(X, upG(20)), side: swOf(X, sideG(20)) };
  const G = { l: openG('l', SW.l), r: openG('r', SW.r), lift: liftG(SW.lift), back: backG(SW.back), up: upG(SW.up), side: sideG(SW.side) };
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s)).add(T0 - b, 'open', G[s]);
  figures.forEach((fg, q) => {
    if (fg !== 'cbl') return;
    const k0 = 8 * q;
    // the right hand to the partner's back on 1-2, off again on 5; the left hand up on 3-4, over on 5-6, down on 7
    hands.r.add(cnt(k0) - 0.6 * b, 'open', G.r).add(cnt(k0 + 1), 'back', G.back).add(cnt(k0 + 4) - 0.3 * b, 'back', G.back).add(cnt(k0 + 6), 'open', G.r);
    hands.l.add(cnt(k0 + 1), 'open', G.l).add(cnt(k0 + 3), 'lift', G.lift).add(cnt(k0 + 5), 'lift', G.lift).add(cnt(k0 + 7), 'open', G.l);
  });
  hands.r.add(tF - 0.9 * b, 'open', G.r).add(tF, 'up', G.up).add(tF + 2 * b, 'up', G.up);
  hands.l.add(tF - 0.9 * b, 'open', G.l).add(tF, 'side', G.side).add(tF + 2 * b, 'side', G.side);
  dipK.push([tF + 0.3 * b, P.soft * 0.5], [tF + 2 * b, 0.006]);
  dipK.sort((p, q) => p[0] - q[0]);
  const dipAt = (t: number) => { let v = dipK[0][1]; for (let i = 1; i < dipK.length; i++) { const [ta, va] = dipK[i - 1], [tb, vb] = dipK[i]; if (t <= ta) break; v = t >= tb ? vb : va + (vb - va) * ss((t - ta) / Math.max(1, tb - ta)); } return v; };
  const total = tF + 2 * b + 200;
  return {
    total,
    shx: (t) => shiftAt(t).x, shz: (t) => shiftAt(t).z, dip: dipAt,
    lean: () => 2, roll: (t) => -P.roll * hipAt(t), twist: (t) => P.hip * hipAt(t), yaw: (t) => yawAt(t) - P.hip * hipAt(t),
    hp: () => 2, hy: () => 0, hr: () => 0, lw: () => 0, look: () => V(0, 1.5, 3),
    steps, flights: [], fpitch, hands, first: 'l', ev,
  };
}

// ---------- binoculars ----------
function binocularsProg(X: Ctx2, spec: MlbSpec, held: MlbHeldRec[]): Prog {
  const { rr } = X;
  const P = BINOCULARS;
  const a = spec.side, b = other(a);
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  /** The gaze (deg: yaw + left, pitch + up) and the binoculars' raise (0 hanging on the chest, 1 at the eyes). */
  const gy = new Track(0), gp = new Track(3), up = new Track(0), lw = new Track(0.5), twist = new Track(0), yawT = new Track(0);
  const focusW: [number, number][] = [];
  const kL = k_(a) > 0 ? 1 : -1;
  const scanL = rr(P.scan), scanR = rr(P.scan), tilt = rr(P.tilt);
  const sw1 = rr([P.sweep[0], P.sweep[0] + 200]), sw2 = rr([P.sweep[1], P.sweep[1] + 300]);
  // ---- the binoculars' frame this frame (set by prop()) ----
  const B = { o: V(0, 1.5, 0.3), f: V(0, 0, 1), u: V(0, 1, 0), r: V(1, 0, 0) };
  const bFrame = (g: FkResult, w: number) => {
    // at the eyes: the eyepieces eyeGap in front of the eyes along the head's forward, the barrels level with the eyes
    const Hf = frameOf(g, 'head');
    const eye = eyeOf(g);
    const oE = eye.clone().addScaledVector(Hf.f, 0.035 + P.eyeGap + BINO_GEO.len / 2).addScaledVector(Hf.u, -0.004);
    // hanging on the chest (on the strap): the barrels down, the eyepieces up, the tops facing out
    const Cf = frameOf(g, 'chest');
    const oC = at(Cf, 0, 0.0, 0.16);
    const fC = dir(Cf, 0, -1, 0.25), uC = dir(Cf, 0, 0.25, 1);
    const ww = ss(w);
    const o = oC.lerp(oE, ww);
    const qa = new Quaternion().setFromRotationMatrix(basis(uC, fC));
    const qb = new Quaternion().setFromRotationMatrix(basis(Hf.u, Hf.f));
    const q = qa.slerp(qb, ww);
    B.o.copy(o); B.f.set(0, 0, 1).applyQuaternion(q); B.u.set(0, 1, 0).applyQuaternion(q); B.r.set(1, 0, 0).applyQuaternion(q);
  };
  /** A hand on its barrel: the palm on its top-outer side, the fingers along it; the lead hand's twitch toward the focus wheel. */
  const barrelG = (s: Side, sw: number, twitch?: (t: number) => number): GF => (_g, t) => {
    const k = k_(s);
    const c = B.o.clone().addScaledVector(B.r, k * BINO_GEO.half);
    const tw = twitch ? twitch(t) : 0;
    const pt = c.clone().addScaledVector(B.r, k * (BINO_GEO.r * 0.62 + 0.012 - 0.014 * tw)).addScaledVector(B.u, BINO_GEO.r * 0.62 + 0.01).addScaledVector(B.f, -0.012 + 0.012 * tw);
    const n = B.r.clone().multiplyScalar(-k * 0.62).addScaledVector(B.u, -0.78);
    const fingers = B.f.clone().addScaledVector(B.r, -k * (0.12 + 0.25 * tw)).addScaledVector(B.u, -0.08);
    return fnGoal(s, pt, PALM_PT, fingers, n, sw);
  };
  const restG = (s: Side): GF => (g) => asIs(g, s);
  // the swivels: the elbows out and up (searched on the binoculars at the eyes, then lifted 25 deg)
  const g0 = X.g0;
  bFrame(g0, 1);
  const swE = { l: swOf(X, barrelG('l', 20)), r: swOf(X, barrelG('r', 20)) };
  bFrame(g0, 0);
  const swC = { l: swOf(X, barrelG('l', 20)), r: swOf(X, barrelG('r', 20)) };
  const swAt = (s: Side): GF => (g, t) => { const w = ss(up.at(t)); const G0 = barrelG(s, lerp(swC[s], swE[s] + 25, w), s === a ? twitchAt : undefined)(g, t); return G0; };
  const twitchAt = (t: number) => { let v = 0; for (const [t0, t1] of focusW) if (t > t0 && t < t1) { const u = (t - t0) / (t1 - t0); v = Math.max(v, Math.sin(Math.PI * 2 * u) ** 2); } return v; };
  // the point: the lead arm straight at the spot, the index out
  let spotW = V(0, 2, 6);
  const pointG = (s: Side): GF => (g) => {
    const S = g.pos[`${s}_shoulder`];
    const d = spotW.clone().sub(S).normalize();
    return fnGoal(s, S.clone().addScaledVector(d, 0.652), TIPS_PT, d, V(0, -1, 0).addScaledVector(V(-k_(s), 0, 0), 0.3), 10);
  };

  // ---- the timeline ----
  let t = 0;
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(300, 'rest', restG(s));
  // the hands to the hanging binoculars, raised to the eyes
  const g1 = 300, g2 = 850;
  for (const s of ['l', 'r'] as const) hands[s].add(g2, 'barrel', swAt(s));
  lw.to(g1, g2, 0.7);
  gp.to(0, 400, 2);
  up.to(g2 + 50, g2 + 850, 1);
  lw.to(g2 + 300, g2 + 850, 1);
  t = g2 + 850;
  ev.phases.raise = [g1, Math.round(t)];
  // settle, a focus twitch
  const f0 = t + 150;
  focusW.push([f0, f0 + 480]);
  t = f0 + 560;
  // the scan: left, a pause and a twitch, right, a pause with a tilt, back to a spot, a pause and a twitch
  const sc0 = t;
  gy.to(t, t + sw1, kL * scanL); gp.to(t, t + sw1, 3 + tilt * 0.5);
  twist.to(t, t + sw1, kL * scanL * P.trunk * 0.6); yawT.to(t, t + sw1, kL * scanL * P.trunk * 0.4);
  t += sw1;
  ev.scan.push(kL * scanL);
  const p1 = rr(P.pause);
  focusW.push([t + 150, t + 150 + 480]);
  t += p1;
  gy.to(t, t + sw2, -kL * scanR); gp.to(t, t + sw2, 3 - tilt * 0.4);
  twist.to(t, t + sw2, -kL * scanR * P.trunk * 0.6); yawT.to(t, t + sw2, -kL * scanR * P.trunk * 0.4);
  t += sw2;
  ev.scan.push(-kL * scanR);
  const p2 = rr(P.pause);
  gp.to(t + 100, t + p2 * 0.5, 3 + tilt); gp.to(t + p2 * 0.5, t + p2, 3 + tilt * 0.6);
  t += p2;
  const spotY = kL * rr([18, 26]);
  gy.to(t, t + 1300, spotY); gp.to(t, t + 1300, 3 + tilt * 0.8);
  twist.to(t, t + 1300, spotY * P.trunk * 0.6); yawT.to(t, t + 1300, spotY * P.trunk * 0.4);
  t += 1300;
  ev.phases.scan = [Math.round(sc0), Math.round(t)];
  const sp0 = t;
  focusW.push([t + 150, t + 150 + 480]);
  t += 900;
  ev.phases.spot = [Math.round(sp0), Math.round(t)];
  // lowered to the chest; the hands off (the lead hand points at the spot)
  const l0 = t;
  up.to(l0, l0 + 800, 0);
  lw.to(l0 + 300, l0 + 800, 0.85);
  t = l0 + 850;
  ev.phases.lower = [Math.round(l0), Math.round(t)];
  for (const s of ['l', 'r'] as const) hands[s].add(t, 'barrel', swAt(s));
  hands[b].add(t + 500, 'rest', restG(b));
  hands[a].add(t + 550, 'point', pointG(a));
  const pt0 = t + 550, pt1 = pt0 + 900;
  hands[a].add(pt1, 'point', pointG(a));
  hands[a].add(pt1 + 650, 'rest', restG(a));
  held.push({ object: 'point', kind: 'point', side: a, t0: Math.round(pt0 - 200), t1: Math.round(pt1 + 250) });
  ev.phases.point = [Math.round(pt0), Math.round(pt1)];
  ev.focus = focusW.map(([x, y]) => [Math.round(x), Math.round(y)]);
  const total = pt1 + 600;
  // the binoculars' record: the frame per frame (centre, centre + forward, centre + up; the run's frame)
  const path: number[][] = [];
  const prop = (tt: number, g: FkResult) => {
    bFrame(g, up.at(tt));
    const o = B.o, f2 = B.o.clone().add(B.f), u2 = B.o.clone().add(B.u);
    const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
    if (!path.length || tt - path[path.length - 1][0] >= FRAME_MS - 1 || tt >= total) path.push([Math.round(tt), r5(o.x), r5(o.y), r5(o.z), r5(f2.x), r5(f2.y), r5(f2.z), r5(u2.x), r5(u2.y), r5(u2.z)]);
  };
  held.push({ object: 'binoculars', kind: 'mlb', side: a, t0: 0, t1: -1, path });
  const lookAt = (tt: number) => {
    const y = gy.at(tt) * DEG, p = gp.at(tt) * DEG;
    return V(8 * Math.sin(y), 1.55 + 8 * Math.tan(p), 8 * Math.cos(y));
  };
  return {
    total,
    shx: () => 0, shz: () => 0, dip: () => 0.012, lean: () => 0, roll: () => 0, twist: (tt) => twist.at(tt), yaw: (tt) => yawT.at(tt),
    hp: () => 0, hy: () => 0, hr: () => 0, lw: (tt) => lw.at(tt),
    look: (tt) => { const v = lookAt(tt); if (tt > pt0 - 600) spotW = v.clone(); return v; },
    steps: [], flights: [], fpitch, hands, first: a, ev, prop,
  };
}
/** A rotation from its y and z axes (z re-orthogonalised off y; x = y x z). */
function basis(y: Vector3, z: Vector3): Matrix4 {
  const Y = y.clone().normalize(), Z = ortho(z, Y), Xv = new Vector3().crossVectors(Y, Z).normalize();
  return new Matrix4().makeBasis(Xv, Y, Z);
}

// ---------- a camera ----------
/**
 * The camera's make (camera frame, m: +X its left as held, +Y up, +Z the lens's way; the origin the body's centre):
 * the body (w, h, d), the lens on the mount (radius, length, its axis' height), the grip block on the right end, the
 * shutter on the grip's top, the viewfinder's eyecup at the back over the lens axis, the back screen; mirrored in
 * props.ts MLB_PROPS.cam.
 */
export const CAM_GEO = { w: 0.135, h: 0.095, d: 0.075, lensR: 0.034, lensL: 0.085, lensY: -0.006, grip: { x: -0.0515, w: 0.033, z: 0.055, d: 0.035 }, shutter: [-0.05, 0.05, 0.058] as const, eyecup: [0.0, 0.036, -0.046] as const } as const;
/**
 * Timing and geometry (ms, m, deg): the viewfinder on the right eye (the eyecup 1.4 cm off the face); the lens zoomed
 * 20-30 deg by the left hand; the shutter's finger dip 4 mm over 160 ms with the body still 300 ms either side; 3 shots
 * (a second after a 22-30 deg turn on the spot, two frames in a burst; a third from a crouch 16-20 cm down, aimed up);
 * the back screen 32 cm in front of the chest; the strap's length.
 */
export const CAMERA = { eyeX: -0.032, face: 0.115, zoom: [20, 30] as const, zoomMs: 520, dip: 0.004, press: 160, still: 300, turn: [22, 30] as const, crouch: [0.16, 0.2] as const, review: [1100, 1400] as const, strap: 0.44 };

function cameraProg(X: Ctx2, held: MlbHeldRec[]): Prog {
  const { R, rr, C } = X;
  const P = CAMERA, G = CAM_GEO;
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [], shots: [], zooms: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  /** The gaze (deg: yaw + left, pitch + up), the camera's raise (0 hanging, 1 at the eye), its review (1 at the chest, the back screen to the eyes). */
  const gy = new Track(0), gp = new Track(0), up = new Track(0), rv = new Track(0), lw = new Track(0.5);
  const hp = new Track(0), hr = new Track(0), lean = new Track(0), dip = new Track(0.012), twist = new Track(0), yawT = new Track(0);
  /** The zoom ring's turn (deg, the left hand rolling round the lens with it) and the shutter finger's dip (0-1). */
  const zoom = new Track(0), press = new Track(0);
  const steps: FStep[] = [];
  // ---- the camera's frame this frame (set by prop()) ----
  const B = { o: V(0, 1.3, 0.2), f: V(0, 0, 1), u: V(0, 1, 0), r: V(1, 0, 0) };
  const qOf = (u: Vector3, f: Vector3) => new Quaternion().setFromRotationMatrix(basis(u, f));
  const cFrame = (g: FkResult, w: number, wr: number) => {
    const Hf = frameOf(g, 'head'), Cf = frameOf(g, 'chest');
    // at the eye: the eyecup on the right eye, the camera square to the head (its tilt the head's)
    const ec = V(...G.eyecup);
    const oE = at(Hf, P.eyeX - ec.x, 0.1 - ec.y, P.face - ec.z);
    const qE = qOf(Hf.u, Hf.f);
    // hanging on the strap: the back on the chest, the lens forward and down
    const oC = at(Cf, 0, -0.13, 0.17);
    const qC = qOf(dir(Cf, 0, 1, 0.42), dir(Cf, 0, -0.42, 1));
    // the review: in front of the lower chest, the back screen toward the eyes
    const oR = at(Cf, 0.01, -0.06, 0.3);
    const toEye = oR.clone().sub(eyeOf(g)).normalize();
    const qR = qOf(ortho(Cf.u.clone().addScaledVector(Cf.f, 0.35), toEye), toEye);
    const wv = ss(wr), wu = ss(w);
    // (out in front of the chest on the way up / down: the elbows come round the trunk, not through it)
    const o = oC.lerp(oR, wv).lerp(oE, wu).addScaledVector(Cf.f, 0.1 * Math.sin(Math.PI * wu) * (1 - wv * 0.5));
    const q = qC.slerp(qR, wv).slerp(qE, wu);
    B.o.copy(o); B.f.set(0, 0, 1).applyQuaternion(q); B.u.set(0, 1, 0).applyQuaternion(q); B.r.set(1, 0, 0).applyQuaternion(q);
  };
  const cam = (x: number, y: number, z: number) => B.o.clone().addScaledVector(B.r, x).addScaledVector(B.u, y).addScaledVector(B.f, z);
  const cdir = (x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(B.r, x).addScaledVector(B.u, y).addScaledVector(B.f, z).normalize();
  /** The right hand round the grip: the palm on its outer side, the fingers forward round its front, the index on the shutter (it dips with a press). */
  const gripG = (sw: number): GF => (_g, t) => {
    const d = press.at(t);
    const pt = cam(-G.w / 2 - 0.011, -0.012 - P.dip * d, 0.022);
    return fnGoal('r', pt, PALM_PT, cdir(0.22, 0.55, 0.8), cdir(1, 0.05, -0.1), sw);
  };
  /** The left hand under the lens, palm up, the fingers forward and across it; rolled round the lens axis by the zoom. */
  const lensG = (sw: number): GF => (_g, t) => {
    const a = zoom.at(t) * DEG;
    const ax = B.f.clone();
    const q = new Quaternion().setFromAxisAngle(ax, a);
    const c = cam(0, G.lensY, G.d / 2 + G.lensL * 0.55);
    const down = B.u.clone().negate().applyQuaternion(q);
    const pt = c.clone().addScaledVector(down, G.lensR + 0.012);
    const fingers = cdir(-0.5, 0.15, 0.85).applyQuaternion(q);
    return fnGoal('l', pt, PALM_PT, fingers, down.clone().negate(), sw);
  };
  const restG = (s: Side): GF => (g) => asIs(g, s);
  // the swivels (searched on the camera at the eye, then at the chest): the elbows tucked down and in
  const g0 = X.g0;
  const tuck = (s: Side, fn: GF, want = -0.03): number => {
    let best = { sw: 20, v: Infinity };
    for (const sw of [-160, -140, -120, -100, -80, -60, -40, -20, 0, 20, 40, 60, 80, 100]) {
      const goal = fn(g0, 0);
      const r = solveGoal(X.rest, { x: 0, y: X.root0.y, z: 0, yaw: 0 }, { ...goal, sw });
      const g = fkFull({ ...X.rest, ...r.arm } as JointPose, { x: 0, y: X.root0.y, z: 0, yaw: 0 });
      const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`];
      const out = (e.x - sh.x) * k_(s);
      // (the elbows down in front of the chest, a little in from the shoulders: tucked; clear of the trunk's capsule)
      const top = g.pos.chest.clone().lerp(g.pos.neck, 0.4), ab = top.clone().sub(g.pos.hips);
      const u = Math.max(0, Math.min(1, e.clone().sub(g.pos.hips).dot(ab) / ab.lengthSq()));
      const inT = Math.max(0, 0.175 - e.distanceTo(g.pos.hips.clone().addScaledVector(ab, u)));
      const v = r.err * 80 + Math.max(0, r.clash + 0.005) * 60 + inT * 60 + Math.abs(out - want) * 6 + Math.max(0, e.y - (sh.y - 0.13)) * 10 + Math.max(0, handInHead(g, s) + 0.004) * 150 + Math.abs(sw - 20) / 600;
      if (v < best.v) best = { sw, v };
    }
    return best.sw;
  };
  cFrame(g0, 1, 0);
  const swE = { r: tuck('r', gripG(20)), l: tuck('l', lensG(20)) };
  cFrame(g0, 0, 1);
  const swR = { r: tuck('r', gripG(20), 0.05), l: tuck('l', lensG(20), 0.05) };
  cFrame(g0, 0, 0);
  const swC = { r: tuck('r', gripG(20), 0.07), l: tuck('l', lensG(20), 0.07) };
  const handG = (s: Side): GF => (g, t) => {
    const wu = ss(up.at(t)), wv = ss(rv.at(t));
    const sw = lerp(lerp(swC[s], swR[s], wv), swE[s], wu);
    return (s === 'r' ? gripG(sw) : lensG(sw))(g, t);
  };

  // ---- the timeline ----
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s));
  // the hands to the hanging camera (a look down at it), raised to the eye
  const g1 = 250, g2 = 850;
  hands.r.add(g2, 'cam', handG('r'));
  hands.l.add(g2 + 80, 'cam', handG('l'));
  lw.to(0, 300, 0.4);
  hp.to(g1, g2, 22);
  let t = g2 + 120;
  up.to(t, t + 800, 1); hp.to(t, t + 700, 3); lw.to(t + 300, t + 800, 1);
  hr.to(t + 200, t + 800, 5);
  t += 800;
  ev.phases.raise = [g1, Math.round(t)];
  const shotAt = (t0: number, n = 1): number => {
    // the press: the index dips onto the shutter; the body still around it (no aim drift)
    for (let q = 0; q < n; q++) {
      const a = t0 + q * 260;
      press.to(a, a + P.press * 0.45, 1).to(a + P.press * 0.45, a + P.press, 0);
      ev.shots!.push(Math.round(a + P.press * 0.45));
    }
    return t0 + (n - 1) * 260 + P.press + P.still;
  };
  const zoomTo = (t0: number, deg: number) => { zoom.to(t0, t0 + P.zoomMs, deg); ev.zooms!.push([Math.round(t0), Math.round(t0 + P.zoomMs)]); return t0 + P.zoomMs; };
  // shot 1: framing (a small aim drift), the zoom twist, settle, the press
  const kL = R() < 0.5 ? 1 : -1;
  const aim1 = { y: kL * rr([4, 9]), p: rr([-2, 2]) };
  gy.to(t, t + 700, aim1.y); gp.to(t, t + 700, aim1.p);
  t = zoomTo(t + 250, rr(P.zoom));
  gy.to(t, t + 400, aim1.y + kL * 1.5); gp.to(t, t + 400, aim1.p - 0.8);
  t += 400 + P.still;
  ev.phases.shot1 = [Math.round(t - 1600), 0];
  t = shotAt(t);
  ev.phases.shot1[1] = Math.round(t);
  // shot 2: the camera at the eye, a turn on the spot (two steps), a re-frame, the zoom back a little, a burst of two
  const turn = -kL * rr(P.turn);
  const lead: Side = turn > 0 ? 'l' : 'r', trail = other(lead);
  const st0 = t + 100, sd = 470;
  steps.push({ s: lead, t0: st0, t1: st0 + sd, to: footSpot(C, lead, { x: 0, z: 0, yaw: turn }), arc: 0.03 });
  steps.push({ s: trail, t0: st0 + sd - 90, t1: st0 + 2 * sd - 90, to: footSpot(C, trail, { x: 0, z: 0, yaw: turn }), arc: 0.03 });
  yawT.to(st0, st0 + 2 * sd - 90, turn);
  ev.dyn.push([Math.round(st0), Math.round(st0 + 2 * sd - 90)]);
  const aim2 = { y: -kL * rr([2, 6]), p: rr([1, 4]) };
  gy.to(st0, st0 + 2 * sd, aim2.y); gp.to(st0, st0 + 2 * sd, aim2.p);
  t = st0 + 2 * sd;
  t = zoomTo(t + 150, zoom.last - rr([10, 16]));
  t += 250 + P.still;
  const sh2 = t;
  t = shotAt(t, 2);
  ev.phases.shot2 = [Math.round(st0), Math.round(t)];
  // shot 3 (most seeds): back round, a crouch for a low angle (the knees bent, the trunk forward a little, aimed up)
  const low = R() < 0.75;
  if (low) {
    const c0 = t + 100;
    steps.push({ s: trail, t0: c0, t1: c0 + sd, to: footSpot(C, trail, { x: 0, z: 0, yaw: 0 }), arc: 0.03 });
    steps.push({ s: lead, t0: c0 + sd - 90, t1: c0 + 2 * sd - 90, to: footSpot(C, lead, { x: 0, z: 0, yaw: 0 }), arc: 0.03 });
    yawT.to(c0, c0 + 2 * sd - 90, 0);
    ev.dyn.push([Math.round(c0), Math.round(c0 + 2 * sd - 90)]);
    const d0 = c0 + 2 * sd - 50, dd = 800;
    const depth = rr(P.crouch);
    dip.to(d0, d0 + dd, depth); lean.to(d0, d0 + dd, 9);
    gy.to(c0, d0 + dd, kL * rr([0, 4])); gp.to(d0, d0 + dd, rr([9, 13]));
    ev.dyn.push([Math.round(d0), Math.round(d0 + dd)]);
    t = d0 + dd + 300 + P.still;
    t = shotAt(t);
    ev.phases.shot3 = [Math.round(c0), Math.round(t)];
    dip.to(t, t + 760, 0.012); lean.to(t, t + 760, 0); gp.to(t, t + 760, 0);
    ev.dyn.push([Math.round(t), Math.round(t + 760)]);
    t += 760;
  } else {
    const c0 = t + 100;
    steps.push({ s: trail, t0: c0, t1: c0 + sd, to: footSpot(C, trail, { x: 0, z: 0, yaw: 0 }), arc: 0.03 });
    steps.push({ s: lead, t0: c0 + sd - 90, t1: c0 + 2 * sd - 90, to: footSpot(C, lead, { x: 0, z: 0, yaw: 0 }), arc: 0.03 });
    yawT.to(c0, c0 + 2 * sd - 90, 0);
    ev.dyn.push([Math.round(c0), Math.round(c0 + 2 * sd - 90)]);
    gy.to(c0, c0 + 2 * sd, 0); gp.to(c0, c0 + 2 * sd, 0);
    t = c0 + 2 * sd;
  }
  void sh2;
  // the review: down to the chest, the back screen to the eyes, the head down to it
  const r0 = t;
  up.to(r0, r0 + 700, 0); rv.to(r0, r0 + 700, 1);
  hr.to(r0, r0 + 600, 0); hp.to(r0, r0 + 700, 24); lw.to(r0, r0 + 400, 0.45); gy.to(r0, r0 + 600, 0); gp.to(r0, r0 + 600, 0);
  zoom.to(r0, r0 + 700, 0);
  const rvMs = rr(P.review);
  t = r0 + 700 + rvMs;
  // a thumb press on the screen's buttons halfway (the grip hand's small dip)
  press.to(r0 + 700 + rvMs * 0.45, r0 + 700 + rvMs * 0.45 + 120, 0.6).to(r0 + 700 + rvMs * 0.45 + 120, r0 + 700 + rvMs * 0.45 + 260, 0);
  ev.phases.review = [Math.round(r0 + 700), Math.round(t)];
  // lowered onto the strap; the hands off
  const l0 = t;
  rv.to(l0, l0 + 650, 0);
  hp.to(l0 + 300, l0 + 900, 3); lw.to(l0 + 300, l0 + 900, 0.6);
  t = l0 + 650;
  hands.r.add(t, 'cam', handG('r'));
  hands.l.add(t - 80, 'cam', handG('l'));
  hands.l.add(t + 420, 'rest', restG('l'));
  hands.r.add(t + 520, 'rest', restG('r'));
  ev.phases.lower = [Math.round(l0), Math.round(t + 520)];
  const total = t + 700;
  // the camera's record: the frame per frame (centre, + forward, + up), the zoom mark, the strap's two neck points
  const path: number[][] = [];
  const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
  const prop = (tt: number, g: FkResult) => {
    cFrame(g, up.at(tt), rv.at(tt));
    const a = zoom.at(tt) * DEG;
    const mark = B.u.clone().applyQuaternion(new Quaternion().setFromAxisAngle(B.f, a));
    const Cf = frameOf(g, 'chest');
    const nl = g.pos.neck.clone().addScaledVector(Cf.r, 0.055).addScaledVector(Cf.f, -0.03), nr = g.pos.neck.clone().addScaledVector(Cf.r, -0.055).addScaledVector(Cf.f, -0.03);
    const pts = [B.o, B.o.clone().add(B.f), B.o.clone().add(B.u), B.o.clone().add(mark), nl, nr];
    if (!path.length || tt - path[path.length - 1][0] >= FRAME_MS - 1 || tt >= total) path.push([Math.round(tt), ...pts.flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)])]);
  };
  held.push({ object: 'camera', kind: 'mlb', side: 'r', t0: 0, t1: -1, path });
  const lookAt = (tt: number) => {
    const y = gy.at(tt) * DEG, p = gp.at(tt) * DEG;
    return V(8 * Math.sin(y), 1.55 + 8 * Math.tan(p), 8 * Math.cos(y));
  };
  return {
    total,
    shx: () => 0, shz: () => 0, dip: (tt) => dip.at(tt), lean: (tt) => lean.at(tt), roll: () => 0, twist: (tt) => twist.at(tt), yaw: (tt) => yawT.at(tt),
    hp: (tt) => hp.at(tt), hy: () => 0, hr: (tt) => hr.at(tt), lw: (tt) => lw.at(tt), look: lookAt,
    steps, flights: [], fpitch, hands, first: 'r', ev, prop,
  };
}

// ---------- a baby in the arms ----------
/**
 * The swaddled baby's make (baby frame, m: +Z along it from the head to the feet, +Y its front (the face's way), +X
 * across): the head (its centre on the axis, radius), the swaddle (an ellipsoid's centre on the axis and its radii
 * across / front-back / along); mirrored in props.ts MLB_PROPS.baby.
 */
export const BABY_GEO = { head: { z: -0.215, r: 0.064 }, body: { z: 0.07, rx: 0.088, ry: 0.078, rz: 0.2 } } as const;
/**
 * The cradle (chest frame, m: x + left, y up, z forward): the baby's head centre in the crook of the left elbow, its
 * axis toward the right hand's side, a little forward and down, its face turned up to the holder; the rock (Hz, the
 * pelvis's weight shift m, the trunk's twist and roll deg, the knee bounce m twice a cycle); the pats; the gaze down.
 */
export const BABY = { head: [0.16, -0.01, 0.125] as const, elbow: [0.165, -0.09, 0.085] as const, axis: [-1, -0.03, 0.34] as const, face: 0.55, hz: [0.62, 0.72] as const, slow: [0.48, 0.54] as const, shift: 0.032, twist: 7, roll: 2.5, bounce: 0.009, swing: 5, pats: 4, patHz: 2.1, patLift: 0.035 } as const;

function babyProg(X: Ctx2, held: MlbHeldRec[]): Prog {
  const { R, rr } = X;
  const P = BABY, G = BABY_GEO;
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [], rocks: [], pats: [] };
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  // ---- the rock's phase: the frequency eases from the rock to the slower rock to sleep, the amplitude dies away at the end ----
  const hz0 = rr(P.hz), hz1 = rr(P.slow);
  const patT0 = rr([4300, 4900]);
  const slowT0 = rr([7600, 8200]), stillT0 = rr([11000, 11600]);
  const total = stillT0 + 1400;
  const hzAt = (t: number) => (t < slowT0 ? hz0 : t < slowT0 + 1500 ? lerp(hz0, hz1, ss((t - slowT0) / 1500)) : hz1);
  const ampAt = (t: number) => ss(t / 900) * (1 - 0.82 * ss((t - stillT0 + 600) / 1700)) * (t > slowT0 ? lerp(1, 0.8, ss((t - slowT0) / 1500)) : 1);
  const PH: number[] = [0];
  for (let i = 1; i <= Math.ceil(total / 10) + 2; i++) PH.push(PH[i - 1] + 2 * Math.PI * hzAt(i * 10) * 0.01);
  const phase0 = R() < 0.5 ? 0 : Math.PI;
  const phAt = (t: number) => { const u = Math.max(0, t) / 10, i = Math.floor(u); return phase0 + lerp(PH[Math.min(i, PH.length - 1)], PH[Math.min(i + 1, PH.length - 1)], u - i); };
  const sw = (t: number) => Math.sin(phAt(t)) * ampAt(t);
  // the peaks of the sway (one per side per cycle)
  for (let t = 20; t < total; t += 10) { const a = Math.cos(phAt(t - 10)), b = Math.cos(phAt(t)); if (a * b <= 0 && ampAt(t) > 0.3) ev.rocks!.push(Math.round(t)); }
  // ---- the baby's frame this frame (set by prop()): the cradle on the chest, swung a little with the rock ----
  const B = { o: V(0, 1.2, 0.2), f: V(0, 0, 1), u: V(0, 1, 0), r: V(1, 0, 0) };
  const nuzzle = new Track(0);
  const bFrame = (g: FkResult, t: number) => {
    const Cf = frameOf(g, 'chest');
    const hd = at(Cf, P.head[0], P.head[1] - 0.012 * nuzzle.at(t), P.head[2]);
    const ax = dir(Cf, P.axis[0], P.axis[1], P.axis[2]);
    // (the swing: the cradle turns about the chest's vertical with the rock, the head end rising a little)
    const s = sw(t);
    const q = new Quaternion().setFromAxisAngle(Cf.u, P.swing * DEG * s).multiply(new Quaternion().setFromAxisAngle(Cf.f, -2.5 * DEG * s));
    const axR = ax.clone().applyQuaternion(q);
    // the face up and toward the holder
    const fc = ortho(Cf.u.clone().addScaledVector(Cf.f, -P.face), axR);
    B.f.copy(axR); B.u.copy(fc); B.r.crossVectors(fc, axR).normalize();
    B.o.copy(hd).addScaledVector(axR, -G.head.z);
  };
  const bb = (x: number, y: number, z: number) => B.o.clone().addScaledVector(B.r, x).addScaledVector(B.u, y).addScaledVector(B.f, z);
  const bd = (x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(B.r, x).addScaledVector(B.u, y).addScaledVector(B.f, z).normalize();
  /** The left forearm under the baby's back (the head in the elbow's crook), the palm up under its bottom's near side. */
  const leftG = (sw0: number): GF => () => fnGoal('l', bb(0.01, -G.body.ry - 0.014, 0.075), PALM_PT, bd(0.05, -0.1, 1), bd(0, 1, 0), sw0);
  /** The right hand under the bottom, palm up, the fingers across it toward the left; a pat lifts it and brings it down. */
  const pat = new Track(0);
  const rightG = (sw0: number): GF => (_g, t) => {
    const lift = pat.at(t);
    // (a pat: the hand off the swaddle's side and back onto it)
    const pt = bb(-0.02, -G.body.ry - 0.013 + lift * 0.9, 0.19 + lift * 0.25).addScaledVector(B.r, -lift * 0.35);
    const n = bd(0, 1, -0.1).lerp(bd(-0.6, 0.2, 0), ss(Math.min(1, lift / P.patLift)) * 0.5).normalize();
    return fnGoal('r', pt, PALM_PT, bd(0.75, 0.05, -0.45), n, sw0);
  };
  // the swivels: the left elbow at the baby's head, the right tucked under (searched on the rest body)
  const g0 = X.g0;
  bFrame(g0, 0);
  const crook = (s: Side, fn: GF, want: Vector3): number => {
    let best = { sw: 20, v: Infinity };
    for (let sw0 = -100; sw0 <= 120; sw0 += 10) {
      const goal = fn(g0, 0);
      const r = solveGoal(X.rest, { x: 0, y: X.root0.y, z: 0, yaw: 0 }, { ...goal, sw: sw0 });
      const g = fkFull({ ...X.rest, ...r.arm } as JointPose, { x: 0, y: X.root0.y, z: 0, yaw: 0 });
      const v = r.err * 80 + Math.max(0, r.clash + 0.005) * 60 + g.pos[`${s}_elbow`].distanceTo(want) * 6 + Math.abs(sw0 - 20) / 900;
      if (v < best.v) best = { sw: sw0, v };
    }
    return best.sw;
  };
  const headW = at(frameOf(g0, 'chest'), P.elbow[0], P.elbow[1], P.elbow[2]);
  const swL = crook('l', leftG(20), headW);
  const swRr = crook('r', rightG(20), at(frameOf(g0, 'chest'), -0.2, -0.11, 0.08));
  // ---- the timeline: held from the start; the rock, a few pats, the slower rock to sleep, still ----
  hands.l.add(0, 'cradle', leftG(swL));
  hands.r.add(0, 'cradle', rightG(swRr));
  const nPat = P.pats + (R() < 0.5 ? 1 : 0);
  for (let q = 0; q < nPat; q++) {
    const a = patT0 + (q * 1000) / P.patHz;
    pat.to(a, a + 170, P.patLift).to(a + 170, a + 330, 0);
    ev.pats!.push(Math.round(a + 330));
  }
  ev.phases.rock = [0, Math.round(slowT0)];
  ev.phases.pat = [Math.round(patT0), Math.round(patT0 + (nPat * 1000) / P.patHz)];
  ev.phases.sleep = [Math.round(slowT0), Math.round(stillT0)];
  ev.phases.still = [Math.round(stillT0), Math.round(total)];
  // the head down on the baby's face; closer (a nuzzle) in the slow rock, a small tilt now and then
  const hp = new Track(-4), hr = new Track(0), lean = new Track(4);
  hp.to(slowT0, slowT0 + 900, 4); lean.to(slowT0, slowT0 + 900, 7); nuzzle.to(slowT0, slowT0 + 900, 1);
  hr.to(1500, 2300, rr([4, 7])).to(4200, 5000, -rr([3, 6])).to(9500, 10300, rr([3, 5])).to(stillT0, stillT0 + 800, 0);
  hp.to(stillT0 + 200, stillT0 + 1000, 3); lean.to(stillT0 + 200, stillT0 + 1000, 5);
  const faceAt = (): Vector3 => {
    // the baby's face from the rest body (the heading frame from the pelvis)
    bFrame(g0, 0);
    const f = bb(0, G.head.r * 0.9, G.head.z);
    // (g0's root is not the standing pelvis height: the face's height taken from the pelvis)
    return V(f.x - g0.pos.hips.x, f.y - g0.pos.hips.y + X.C.hyStand - 0.014, f.z - g0.pos.hips.z);
  };
  const face = faceAt();
  const path: number[][] = [];
  const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
  const prop = (tt: number, g: FkResult) => {
    bFrame(g, tt);
    if (!path.length || tt - path[path.length - 1][0] >= FRAME_MS - 1 || tt >= total) path.push([Math.round(tt), ...[B.o, B.o.clone().add(B.f), B.o.clone().add(B.u)].flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)])]);
  };
  held.push({ object: 'baby', kind: 'mlb', side: 'l', t0: 0, t1: -1, path });
  return {
    total,
    shx: (tt) => P.shift * sw(tt), shz: () => 0,
    dip: (tt) => 0.014 + P.bounce * ampAt(tt) * (0.5 + 0.5 * Math.cos(2 * phAt(tt))),
    lean: (tt) => lean.at(tt), roll: (tt) => -P.roll * sw(tt), twist: (tt) => P.twist * sw(tt), yaw: () => 0,
    hp: (tt) => hp.at(tt), hy: () => 0, hr: (tt) => hr.at(tt), lw: () => 0.7, look: (tt) => face.clone().add(V(P.shift * sw(tt), 0, 0)),
    steps: [], flights: [], fpitch, hands, first: 'l', ev, prop,
  };
}

// ---------- tying the shoes ----------
/** A lace strand: N points from its top eyelet (the run's frame). */
const LACE_N = 12;
function resample(poly: Vector3[], n = LACE_N): Vector3[] {
  const d: number[] = [0];
  for (let i = 1; i < poly.length; i++) d.push(d[i - 1] + poly[i].distanceTo(poly[i - 1]));
  const L = d[d.length - 1];
  const out: Vector3[] = [];
  for (let q = 0; q < n; q++) {
    const s = (L * q) / (n - 1);
    let i = 1;
    while (i < d.length - 1 && d[i] < s) i++;
    const u = (s - d[i - 1]) / Math.max(1e-9, d[i] - d[i - 1]);
    out.push(poly[i - 1].clone().lerp(poly[i], clamp01(u)));
  }
  return out;
}
/** A sagging lace from a to b of length L (a quadratic curve dropped by the slack). */
function sag(a: Vector3, b: Vector3, L: number, m = 6): Vector3[] {
  const d = a.distanceTo(b);
  const drop = Math.sqrt(Math.max(0, L * L - d * d)) * 0.45;
  const c = a.clone().lerp(b, 0.5).add(V(0, -drop, 0));
  const out: Vector3[] = [];
  for (let q = 0; q <= m; q++) { const u = q / m; out.push(a.clone().multiplyScalar((1 - u) ** 2).addScaledVector(c, 2 * u * (1 - u)).addScaledVector(b, u * u)); }
  return out;
}

function shoesRoutine(inp: MlbInput, _R: () => number, rr: (a: readonly [number, number]) => number): MlbRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const front = spec.side, back = other(front);
  const ev: MlbEvents = { counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] };
  const held: MlbHeldRec[] = [];
  const feet0 = feetOf(rest);
  const root0 = { x: 0, y: groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 }), z: 0 };
  const fb: FloorBeat = { role: 'reach', kind: 'shoe', hands: ['l', 'r'], carry: false, foot: front, wT: 1, wK: 0.6 };
  const low: LowPose | undefined = solveLowPose(rest, fb, rest, feet0, back);
  const sp = rr(SHOES.speed);
  const keys: MlbKey[] = [];
  const errs: number[] = [], pens: number[] = [];
  const base0 = { x: 0, z: 0, yaw: 0 };
  let total = 0;
  const pushK = (tMs: number, j: JointPose, root: { x: number; y: number; z: number }, e = NaN) => {
    keys.push({ tMs: Math.round(tMs), joints: j, root: { x: root.x, y: root.y, z: root.z, yaw: 0 }, beatIndex: 0, kind: 'hold' });
    errs.push(e);
    const gq = fkFull(j, { ...root, yaw: 0 });
    pens.push(r4(Math.max(handInHead(gq, 'l'), handInHead(gq, 'r'))));
  };
  const lacePath: number[][] = [];
  // the shoe's frame (the front foot's ankle; it never moves)
  const A = feet0[front].pos.clone(), qA = feet0[front].q.clone();
  const fwd = V(0, 0, 1).applyQuaternion(qA).setY(0).normalize(), sideV = V(1, 0, 0).applyQuaternion(qA).setY(0).normalize();
  const upV = V(0, 1, 0);
  const K = A.clone().addScaledVector(fwd, 0.085).setY(A.y + 0.028);
  const eye = (s: Side) => K.clone().addScaledVector(sideV, k_(s) * 0.017).addScaledVector(fwd, -0.012).add(V(0, -0.006, 0));
  const P = (x: number, y: number, z: number) => K.clone().addScaledVector(sideV, x).addScaledVector(upV, y).addScaledVector(fwd, z);
  // the untied laces: over the shoe's side and out on the floor
  const floorLace = (s: Side) => { const k = k_(s); return resample([eye(s), P(k * 0.035, 0.0, 0.0), P(k * 0.06, -A.y + 0.02 - 0.028, 0.02), P(k * 0.13, -A.y + 0.006 - 0.028, 0.05), P(k * 0.2, -A.y + 0.006 - 0.028, 0.08)]); };
  // the bow: a loop out to each side and a tail hanging over the side
  const bowLace = (s: Side, open = 1) => { const k = k_(s); return resample([eye(s), K.clone(), P(k * 0.02, 0.012, 0.006), P(k * (0.03 + 0.025 * open), 0.016, 0.0), P(k * (0.045 + 0.02 * open), 0.004, -0.006), P(k * 0.02, 0.0, -0.002), K.clone().add(V(0, 0.001, 0)), P(k * 0.03, -0.012, 0.012), P(k * 0.045, -0.035, 0.02), P(k * 0.05, -0.06, 0.025)]); };
  const laces = (tMs: number, L: Vector3[], Rr: Vector3[]) => {
    const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
    const row: number[] = [Math.round(tMs)];
    for (const p of [...L, ...Rr]) row.push(r5(p.x), r5(p.y), r5(p.z));
    lacePath.push(row);
  };
  // ---- 0: standing, looking down at the shoe ----
  const T = (ms: number) => ms * sp;
  let t = 0;
  const lookShoe = (j: JointPose, root: { x: number; y: number; z: number }, w: number) => {
    const a = aimHead(j, K.clone().sub(V(root.x, root.y, root.z)).applyAxisAngle(V(0, 1, 0), 0));
    j.neck = slerpEuler(j.neck, a.neck, w);
    j.head = slerpEuler(j.head, a.head, w);
  };
  const standN = Math.round(T(400) / FRAME_MS);
  for (let i = 0; i <= standN; i++) {
    const tt = (i * T(400)) / standN;
    const j = { ...rest } as JointPose;
    const w = ss(tt / 300);
    for (const nm of UPPER) j[nm] = slerpE(inp.from[nm], rest[nm], w);
    lookShoe(j, root0, 0.7 * ss(tt / T(400)));
    pushK(tt, j, root0);
    laces(tt, floorLace('l'), floorLace('r'));
  }
  t = T(400);
  if (!low) {
    // (no kneel fits: stand and look; the laces untied)
    total = t + 600;
    pushK(total, keys[keys.length - 1].joints, root0);
    held.push({ object: 'laces', kind: 'mlb', side: front, t0: 0, t1: -1, path: lacePath });
    return { keys, durationMs: Math.round(total), beatMs: beatWindows(run, total), held, events: ev, err: errs, pen: pens };
  }
  // ---- 1: down onto one knee, the trunk over the front foot, the hands to the laces ----
  const lastJ = () => keys[keys.length - 1].joints;
  const d0 = t;
  const startJ = { ...lastJ() } as JointPose;
  const lowJ = { ...low.joints } as JointPose;
  lookShoe(lowJ, low.root, 1);
  const down = plantedMove({ joints: startJ, root: root0 }, { joints: lowJ, root: low.root }, feet0, base0, T(SHOES.down), { sb: low.stance, toeArc: true, weight: 0.9 });
  for (const f of down) {
    const j = { ...f.joints } as JointPose;
    const root = { x: f.base.x, y: groundOffset(j, { x: f.base.x, y: 0, z: f.base.z, yaw: 0 }), z: f.base.z };
    pushK(d0 + f.t, j, root);
    laces(d0 + f.t, floorLace('l'), floorLace('r'));
  }
  t = d0 + T(SHOES.down);
  ev.phases.down = [Math.round(d0), Math.round(t)];
  ev.dyn.push([Math.round(d0), Math.round(t + 300)]);
  // ---- 2: the tie (the hands on the lace choreography; the body held on the kneel, a small rock with the pulls) ----
  const rootL = { x: low.root.x, y: low.root.y, z: low.root.z, yaw: 0 };
  const gLow = fkFull(lowJ, rootL);
  const tip0 = { l: handPoint(gLow, 'l', TIPS_PT), r: handPoint(gLow, 'r', TIPS_PT) };
  const hk: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  /** A pinch at p (the fingertips; the fingers down and in, the palm turned toward the shoe's middle). */
  const pinch = (s: Side, p: Vector3 | (() => Vector3), turn = 0): GF => () => {
    const k = k_(s);
    const pt = typeof p === 'function' ? p() : p;
    const fingers = V(-k * (0.25 + 0.3 * turn), -1, 0.25 - 0.2 * turn);
    return fnGoal(s, pt.clone(), TIPS_PT, fingers, V(k * 0.9, -0.1 * turn, -0.4), 20);
  };
  const t0 = t;
  const tt0 = (ms: number) => t0 + T(ms);
  type St = 'floor' | 'held' | 'knot' | 'loop' | 'bowheld' | 'bow';
  const state: { t: number; l: St; r: St }[] = [];
  const setS = (ms: number, l: St, r: St) => state.push({ t: tt0(ms), l, r });
  setS(0, 'floor', 'floor');
  for (const s of ['l', 'r'] as const) hk[s].add(tt0(0), 'start', pinch(s, tip0[s]));
  // a. the ends picked up off the floor beside the shoe
  for (const s of ['l', 'r'] as const) { const k = k_(s); hk[s].add(tt0(420), 'end', pinch(s, P(k * 0.15, -A.y + 0.006 - 0.028 + 0.012, 0.055), 0.3)); }
  setS(470, 'held', 'held');
  // b. pulled up taut
  for (const s of ['l', 'r'] as const) { const k = k_(s); hk[s].add(tt0(800), 'taut', pinch(s, P(k * 0.1, 0.11, 0.02))); }
  // c. crossed (the right over the left), d. tucked under and e. pulled tight sideways: the first knot
  hk.r.add(tt0(1200), 'cross', pinch('r', P(0.03, 0.08, 0.025)));
  hk.l.add(tt0(1200), 'cross', pinch('l', P(-0.03, 0.06, -0.005)));
  hk.r.add(tt0(1450), 'tuck', pinch('r', P(0.005, 0.02, 0.0), 0.5));
  hk.l.add(tt0(1450), 'hold', pinch('l', P(-0.035, 0.05, -0.005)));
  setS(1500, 'knot', 'knot');
  const pull = (ms0: number, ms1: number, w: number, y: number, name: string) => {
    for (const s of ['l', 'r'] as const) { const k = k_(s); hk[s].add(tt0(ms1), name, pinch(s, P(k * w, y, 0.015))); }
    ev.pulls.push([Math.round(tt0(ms0)), Math.round(tt0(ms1))]);
  };
  pull(1450, 1800, 0.17, 0.05, 'pull1');
  // f. a loop in each hand (bunny ears): the hand down to the knot, up round a loop
  for (const s of ['l', 'r'] as const) {
    const k = k_(s);
    hk[s].add(tt0(2150), 'base', pinch(s, P(k * 0.035, 0.025, 0.005)));
    hk[s].add(tt0(2400), 'loop_a', pinch(s, P(k * 0.06, 0.06, 0.012)), false);
    hk[s].add(tt0(2650), 'loop_b', pinch(s, P(k * 0.035, 0.085, 0.01)), false);
    hk[s].add(tt0(2900), 'ear', pinch(s, P(k * 0.03, 0.045, 0.008)));
  }
  setS(2200, 'loop', 'loop');
  // g. the loops crossed, h. one tucked under and i. pulled apart: the bow
  const crossLoops = (ms: number, tag: string) => {
    hk.r.add(tt0(ms), `xr${tag}`, pinch('r', P(0.02, 0.05, 0.022)));
    hk.l.add(tt0(ms), `xl${tag}`, pinch('l', P(-0.02, 0.045, -0.004)));
    hk.r.add(tt0(ms + 250), `tk${tag}`, pinch('r', P(0.0, 0.02, 0.004), 0.5));
    hk.l.add(tt0(ms + 250), `hl${tag}`, pinch('l', P(-0.03, 0.04, -0.004)));
  };
  crossLoops(3300, '1');
  pull(3550, 3900, 0.16, 0.06, 'pull2');
  setS(3700, 'bowheld', 'bowheld');
  // j. the double knot: the loops crossed, tucked and pulled again
  for (const s of ['l', 'r'] as const) { const k = k_(s); hk[s].add(tt0(4200), 'in2', pinch(s, P(k * 0.035, 0.04, 0.008))); }
  crossLoops(4550, '2');
  pull(4800, 5150, 0.15, 0.055, 'pull3');
  // k. a tug on the bow and the hands off
  for (const s of ['l', 'r'] as const) { const k = k_(s); hk[s].add(tt0(5450), 'tug', pinch(s, P(k * 0.05, 0.02, 0.01))); }
  setS(5400, 'bow', 'bow');
  const t1 = tt0(5700);
  for (const s of ['l', 'r'] as const) hk[s].add(t1, 'tug', hk[s].k[hk[s].k.length - 1].fn);
  ev.phases.tie = [Math.round(t0), Math.round(t1)];
  ev.phases.knot = [Math.round(tt0(800)), Math.round(tt0(1800))];
  ev.phases.loops = [Math.round(tt0(1800)), Math.round(tt0(2900))];
  ev.phases.bow = [Math.round(tt0(2900)), Math.round(tt0(3900))];
  ev.phases.double = [Math.round(tt0(4200)), Math.round(tt0(5150))];
  const stateAt = (tt: number) => { let c = state[0], p = state[0]; for (const x of state) { if (x.t <= tt) { p = c; c = x; } } return { c, p }; };
  const strand = (s: Side, st: St, tip: Vector3, open: number): Vector3[] => {
    const k = k_(s);
    const E = eye(s);
    switch (st) {
      case 'floor': return floorLace(s);
      case 'held': return resample(sag(E, tip, SHOES.lace, 10));
      case 'knot': return resample([E, K.clone(), ...sag(K.clone().addScaledVector(sideV, k * 0.004), tip, SHOES.lace - 0.03, 9)]);
      case 'loop': {
        const loopTop = tip.clone().add(V(0, 0.05, 0)).addScaledVector(sideV, k * 0.012);
        return resample([E, K.clone(), K.clone().lerp(tip, 0.5), tip.clone(), tip.clone().addScaledVector(sideV, k * 0.014).add(V(0, 0.025, 0)), loopTop, tip.clone().addScaledVector(sideV, -k * 0.006).add(V(0, 0.028, 0)), tip.clone().add(V(0, -0.004, 0)), tip.clone().addScaledVector(sideV, k * 0.01).add(V(0, -0.03, 0.005)), tip.clone().addScaledVector(sideV, k * 0.015).add(V(0, -0.055, 0.01))]);
      }
      case 'bowheld': {
        const o = V(0, 0.006, 0);
        return resample([E, K.clone(), K.clone().lerp(tip, 0.5).add(o), tip.clone(), K.clone().lerp(tip, 0.5).sub(o), K.clone().add(V(0, 0.001, 0)), P(k * 0.03, -0.012, 0.012), P(k * 0.045, -0.035, 0.02), P(k * 0.05, -0.06, 0.025)]);
      }
      default: return bowLace(s, open);
    }
  };
  const BLEND = T(140);
  const prevW: Partial<Record<Side, Euler>> = {};
  const nT = Math.max(2, Math.round((t1 - t0) / FRAME_MS));
  for (let i = 1; i <= nT; i++) {
    const tt = t0 + ((t1 - t0) * i) / nT;
    const j = { ...lowJ } as JointPose;
    // a small rock back with each pull, the head on the hands
    let rock = 0;
    for (const [a0, a1] of ev.pulls) if (tt > a0 && tt < a1 + 200) rock = Math.max(rock, Math.sin(Math.PI * clamp01((tt - a0) / (a1 + 200 - a0))));
    j.chest = [j.chest[0] - 4 * rock, j.chest[1], j.chest[2]];
    let g = fkFull(j, rootL);
    let e = NaN;
    const tips: Record<Side, Vector3> = { l: V(0, 0, 0), r: V(0, 0, 0) };
    for (const s of ['r', 'l'] as const) {
      g = fkFull(j, rootL);
      const h = hk[s].at(tt, g);
      let r = solveGoal(j, rootL, h.goal, prevW[s]);
      if (prevW[s] && r.err > 0.006) { const r2 = solveGoal(j, rootL, h.goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[s]) j[nm] = r.arm[nm] as Euler;
      prevW[s] = r.arm[`${s}_wrist`] as Euler;
      if (!h.moving) e = Math.max(Number.isNaN(e) ? 0 : e, r4(r.err));
    }
    g = fkFull(j, rootL);
    for (const s of ['l', 'r'] as const) tips[s] = handPoint(g, s, TIPS_PT);
    const mid = tips.l.clone().lerp(tips.r, 0.5).lerp(K, 0.4);
    const la = aimHead(j, mid.clone().sub(V(rootL.x, rootL.y, rootL.z)));
    j.neck = slerpEuler(j.neck, la.neck, 0.9);
    j.head = slerpEuler(j.head, la.head, 0.9);
    pushK(tt, j, rootL, e);
    // the laces: the strands' states blended over BLEND ms after each change
    const { c, p } = stateAt(tt);
    const u = c === p ? 1 : ss((tt - c.t) / BLEND);
    const open = 1;
    const Ls = (s: Side) => {
      const st1 = c[s], st0 = p[s];
      const A1 = strand(s, st1, tips[s], open);
      if (u >= 1 || st0 === st1) return A1;
      const A0 = strand(s, st0, tips[s], open);
      return A0.map((q, n) => q.clone().lerp(A1[n], u));
    };
    laces(tt, Ls('l'), Ls('r'));
  }
  t = t1;
  // ---- 3: up (the trunk up over the front foot, the back foot forward to where it stood) ----
  const u0 = t;
  const endJ = { ...keys[keys.length - 1].joints } as JointPose;
  const upF = plantedMove({ joints: endJ, root: rootL }, { joints: rest, root: root0 }, feet0, base0, T(SHOES.up), { sa: low.stance, arms: 0.1, toeArc: true, weight: 0.9 });
  for (const f of upF) {
    const j = { ...f.joints } as JointPose;
    const root = { x: f.base.x, y: groundOffset(j, { x: f.base.x, y: 0, z: f.base.z, yaw: 0 }), z: f.base.z };
    const w = 1 - ss(f.t / T(SHOES.up));
    if (w > 0.01) lookShoe(j, root, 0.8 * w);
    pushK(u0 + f.t, j, root);
    laces(u0 + f.t, bowLace('l'), bowLace('r'));
  }
  t = u0 + T(SHOES.up);
  ev.phases.up = [Math.round(u0), Math.round(t)];
  ev.dyn.push([Math.round(u0 - 300), Math.round(t)]);
  total = t + 500;
  pushK(total, rest, root0);
  laces(total, bowLace('l'), bowLace('r'));
  keys[keys.length - 1].kind = 'pose';
  const beatMs = beatWindows(run, total);
  const beatAt = (tt: number) => { for (const [bI, [a0, z]] of beatMs) if (tt >= a0 && tt < z) return bI; return run.beats[run.beats.length - 1].beatIndex; };
  for (const kk of keys) kk.beatIndex = beatAt(kk.tMs);
  held.push({ object: 'laces', kind: 'mlb', side: front, t0: 0, t1: -1, path: lacePath });
  easeFlips(keys, (tt) => tt < t0 || tt > t1);
  void rr;
  return { keys, durationMs: Math.round(total), beatMs, held, events: ev, err: errs, pen: pens };
}

/** A staged macarena / shoe tying / binocular look of the clip (clip.mlb, compile.ts; absolute ms): its window, kind, side; dyn: windows of moving support (the macarena's jumps, the kneel's down / up); air: the jumps' flights; the named phases and events. */
export interface ClipMlb {
  kind: MlbKind; side: Side; t0: number; t1: number; air: [number, number][]; dyn: [number, number][];
  bpm?: number; counts?: number[]; swirls?: [number, number][]; turns?: number[];
  phases?: Record<string, [number, number]>; focus?: [number, number][]; scan?: number[]; pulls?: [number, number][];
  /** waltz: the bars' downbeats; the steps [foot, figure, t0, t1]. */
  bars?: number[]; steps?: [Side, string, number, number][];
  /** camera: the shutter presses, the zoom twists; baby: the rock's sway extremes, the pats. */
  shots?: number[]; zooms?: [number, number][]; rocks?: number[]; pats?: number[];
  /** hula: the hoop's rate (rev / s) and its revolutions. */
  hoop?: { hz: number; revs: number };
  /** magic (perform.ts): the trick staged (card / rabbit / coin). */
  trick?: MagicTrick;
  /** makeup (selfcare.ts): the applicator (lipstick / mascara / brush); kiss: blow / two / air. */
  variant?: string;
}
