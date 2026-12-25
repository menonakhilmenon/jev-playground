// Emotional reactions (docs/react.md): a startle ("get scared and jump back", "get startled", "jump in fright",
// "flinch"), a tantrum ("throw a tantrum", "have a meltdown", "stomp your feet in anger") and a laugh ("point and
// laugh", "laugh hysterically", "laugh out loud", "burst out laughing") are staged for the whole clip, solved per frame.
// So are panic ("panic and run around in circles", "freak out"), crying ("cry and wipe away tears", "sob", "burst into
// tears") and a sneeze ("sneeze", "sneeze into your elbow", "a big sneeze"): docs/emote.md, EMOTE, planRun.
//
// Why (audit 1223g, out/react/before seeds 5801-5806): the beats' picks could not act these out. "get scared and jump
// back" got lean_back with cross_chest / hand_to_mouth / cover_face arms and a step or a jump_tuck: the arms crossed
// or out in a T, no flinch, no hop back. "throw a tantrum" got raise_overhead / fist_pump arms on march legs: a cheer,
// then a slump; no pounding, no stamping, no head shake. "point and laugh" held point_forward with a lean: the laugh
// was a pose, nothing bounced. "laugh hysterically" got a crouch with a forward lean (doubled over, held still).
//
// The body is solved per frame on door.ts's standing model (solveDoorFrame: fall.solveBody, the feet planted, lifted
// or stepping), the head aimed first (handlook.aimHead, offsets on top), then the hands through table.ts's grip solve
// (solveGoal / bestGrip on per-hold goals in the chest / hips / head frames of the posed body). The shoulders' lift is
// the render-only elevation channel (PoseKey.shoulders):
//   - startle: a stimulus ahead; a 120 ms flinch (the shoulders up, the head pulled back, the knees giving, both hands
//     snapping up in front of the chest / face, palms out), then a hop back (a crouch, a 0.24 s flight, a landing
//     absorbed) and, on half the seeds, a quick step pair back after it (0.36-0.75 m in all); a wide-eyed hold (the chin up,
//     the eyes on the stimulus), one hand to the chest; recovery breaths (the shoulders and the chest rise and fall);
//     a nervous look round (left, right, back), the hand down;
//   - tantrum: a wind-up (the shoulders up, fists, head down); alternating fist pounds downward in time with alternating
//     foot stamps (6-7 of each, ~2.4 Hz), the head shaking; arms flailing overhead (1.1-1.3 s) with the stamps going on; a last
//     double slam; then a turn away to the right (105-125 deg, four shuffle steps) with the arms crossed and two huffs (the chest heaving);
//   - laugh: for "point and laugh" the point at the target first (the arm straight to it, the index out); the laugh's
//     bouts: the head tips back, then the body doubles forward (deeper when hysterical) with a hand on the belly and
//     the other slapping the thigh (or still half-pointing); 4-6 Hz bounces of the trunk and the shoulders that decay
//     bout by bout; a tear wiped from the eye; an exhale.
// No mocap; ordinary timings. Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir, LegPlant } from './fall.js';
import { addHead, footSpot, solveDoorFrame, type DFrame } from './door.js';
import { HandLine, Track, bestGrip, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, TIPS_PT, faceAt, handInHead, scalp, type HandPt } from './groom.js';
import { aimHead } from './handlook.js';
import { slerpEuler } from './motionlib/adapt.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_REACT=0). */
export const REACT_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_REACT !== '0' };
const env_ = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** The emotions of docs/emote.md, each with its own switch (false = the beats' picks): env HUMANOID_PANIC=0 / HUMANOID_CRY=0 / HUMANOID_SNEEZE=0. */
export const PANIC_STAGING = { on: env_?.HUMANOID_PANIC !== '0' };
export const CRY_STAGING = { on: env_?.HUMANOID_CRY !== '0' };
export const SNEEZE_STAGING = { on: env_?.HUMANOID_SNEEZE !== '0' };

export type ReactKind = 'startle' | 'tantrum' | 'laugh' | 'panic' | 'cry' | 'sneeze';
export interface ReactSpec {
  kind: ReactKind;
  /** The leading hand: the point / the slap / the hand to the chest / the first pound (the right unless named). */
  side: 'l' | 'r';
  /** A laugh that points at its target first ("point and laugh", "laugh and point at him"). */
  point?: boolean;
  /** A big laugh (hysterically, uncontrollably, burst out, crack up, belly laugh): doubled deeper, more bounce. A big sneeze: a longer wind-up, a deeper snap. */
  big?: boolean;
  /** cry: "burst into tears" (the slump and the first sob sudden); sob: "sob" / "sobbing" / "bawl" (heavier heaves). */
  sudden?: boolean; sob?: boolean;
  /** sneeze: "into your elbow" (the elbow's crook at the nose, not the hand). */
  elbow?: boolean;
}

// ---------- words ----------
const FEAR = '(?:scared|frightened|spooked|startled|terrified|afraid|alarmed)';
const STARTLE_W = new RegExp([
  `\\b(?:get|gets|getting|got|gotten|become|becomes|becoming|became)\\s+(?:\\w+\\s+)?${FEAR}\\b`,
  `\\bstartl(?:e|es|ed|ing)\\b`,
  `\\bflinch(?:es|ed|ing)?\\b`,
  `\\bjump(?:s|ed|ing)?\\s+(?:back\\s+|up\\s+)?(?:in|with|from)\\s+(?:fright|fear|terror|shock|surprise|alarm)\\b`,
  `\\bjump(?:s|ed|ing)?\\s+out\\s+of\\s+(?:your|his|her|their|my|one's)\\s+skin\\b`,
  `\\b${FEAR}\\b[^.;]{0,30}\\bjump(?:s|ed|ing)?\\s+back\\b`,
  `\\bjump(?:s|ed|ing)?\\s+back\\b[^.;]{0,30}\\b(?:${FEAR}|in fright|in fear|in shock)`,
  `\\bget(?:s|ting)?\\s+a\\s+(?:fright|scare|shock)\\b`,
].join('|'));
/** Not a reaction: a fear with no action, time travel, a car battery. */
const NOT_STARTLE = /\bscared of (?!\w+ (?:and|then) (?:jump|flinch|startl))\w+|\bafraid of\b|\bjump(?:s|ed|ing)?\s+back\s+(?:in|through)\s+time\b|\bjump[- ]?start\w*/;
const TANTRUM_W = /\btantrums?\b|\b(?:throw|throws|throwing|threw|thrown|have|has|having|had)\s+(?:a|an)\s+(?:\w+\s+)?(?:fit|hissy fit|meltdown|wobbly|strop)\b|\bmeltdown\b|\b(?:stomp|stamp)(?:s|ed|ing)?\s+(?:(?:your|his|her|their|my|the|both)\s+)?(?:feet|foot)\s+(?:in\s+(?:anger|rage|fury|frustration)|angrily|furiously)\b|\b(?:stomp|stamp)(?:s|ed|ing)?\s+(?:around\s+)?(?:angrily|furiously|in\s+(?:anger|rage|fury|frustration))\b(?!\s+(?:off|away|out))/;
const NOT_TANTRUM = /\b(?:nuclear|reactor|market|stock|financial|economic|system|server)\s+meltdown\b|\bmeltdown\s+(?:of|in)\s+the\s+(?:market|economy|reactor)\b|\b(?:stomp|stamp)\w*\s+(?:off|away|out|across)\b/;
const LAUGH_W = /\blaugh(?:s|ed|ing)?\b|\blaughter\b|\bburst(?:s|ing)?\s+(?:out\s+)?(?:laughing|into\s+laughter)\b|\bcrack(?:s|ed|ing)?\s+up\b|\bin\s+stitches\b|\bguffaw\w*|\bchortl\w*|\bbelly[- ]laugh\w*|\blol\b/;
const NOT_LAUGH = /\blaughing\s?stock\b|\bno\s+laughing\s+matter\b|\blaugh\s+track\b|\blaughable\b/;
const BIG_W = /\bhysteric\w*|\buncontrollabl\w*|\bburst\w*|\bcrack\w* up\b|\bbelly[- ]laugh\w*|\bin stitches\b|\b(?:so|really|very) hard\b|\btill (?:you|they|he|she) cry\b|\buntil (?:you|they|he|she) cry\b|\bdoubl\w* over\b|\broll\w* (?:on the floor|around)\b|\bguffaw\w*|\bmaniacal\w*|\bout of control\b/;
const POINT_W = /\bpoint(?:s|ed|ing)?\b/;
/** Moving / seated / lying prompts and other activities: left to the router. */
const NOT_STAGE = /\bwalk\w*|\brun(?:s|ning)?\b|\bran\b|\bjog\w*|\bdanc\w*|\bsit(?:s|ting)?\b|\bseated\b|\blie down\b|\blying\b|\bdriv\w*|\bcycl\w*|\bbik\w*|\bswim\w*|\bphone\b|\bfalls?\b|\bfell\b|\bcrawl\w*|\bhide\w*|\bhid\b|\bscream\w* and run\b/;
const LEFT_W = /\bleft hand(?:ed)?\b|\bleft-handed\b|\bwith (?:the |your |his |her |their |my )?left\b/;

// the emotions of docs/emote.md: a panic (it runs: its own exclusions, not NOT_STAGE's run words), a cry, a sneeze
// panic: "panic and run around in circles", "panic", "run around in a panic", "freak out", "panicking", "in a blind panic"
const PANIC_W = /\bpanic(?:s|ked|king|ky)?\b|\bfreak(?:s|ed|ing)?\s+out\b|\bfreak-?out\b|\b(?:run|runs|running|ran)\s+around\s+(?:in\s+circles\s+)?like\s+a\s+headless\s+chicken\b/;
/**
 * Not a panic: things named after it (a panic room / button / attack / disorder, panic buying / selling, a moral
 * panic, Panic! at the Disco), "don't panic" / "no need to panic" (decided: telling someone to stay calm), a panic
 * attack (decided: a medical episode, not running in circles; "panic attack symptoms" likewise), freaking out over
 * something sat down (the router's).
 */
const NOT_PANIC = /\bpanic\s+(?:room|button|attacks?|disorder|buy\w*|sell\w*|mode|stations?|bar|alarm|hardware)\b|\b(?:moral|market|bank|financial|stock|media)\s+panic\b|\bpanic!?\s+at\s+the\s+disco\b|\b(?:don'?t|do\s+not|never|no\s+need\s+to|no\s+reason\s+to|stop\s+to|without)\s+(?:\w+\s+)?panic\w*|\bfreak\s+out\s+(?:about|over)\s+(?:a|an|the|your|his|her|their|my)\s+(?:email|text|message|test|exam|grade|bill)s?\b/;
/** A panic that would not run: the router's (seated, lying, driving, swimming, on the phone, a fall, a crawl, hiding, dancing). */
const NOT_PANIC_STAGE = /\bwalk\w*|\bsit(?:s|ting)?\b|\bseated\b|\blie down\b|\blying\b|\bdriv\w*|\bcycl\w*|\bbik\w*|\bswim\w*|\bphone\b|\bfalls?\b|\bfell\b|\bcrawl\w*|\bhide\w*|\bhid\b|\bdanc\w*|\brun\s+(?:away|off|out|for)\b|\bsprint\w*|\bjog\w*/;
// cry: "cry and wipe away tears", "cry", "sob", "burst into tears", "weep", "crying", "in tears", "wipe away your tears", "shed a tear", "bawl"
const CRY_W = /\bcr(?:y|ies|ied|ying)\b|\bsob(?:s|bed|bing)?\b|\bweep(?:s|ing)?\b|\bwept\b|\bbawl(?:s|ed|ing)?\b|\bblubber\w*|\bburst(?:s|ing)?\s+(?:out\s+)?into\s+tears\b|\bbreak(?:s|ing)?\s+(?:down\s+)?(?:in|into)\s+tears\b|\bbroke\s+(?:down\s+)?(?:in|into)\s+tears\b|\bin\s+tears\b|\btearful\w*|\bteary\b|\b(?:wipe|wipes|wiping|wiped|dry|dries|drying|dried)\s+(?:away\s+)?(?:your\s+|his\s+|her\s+|their\s+|my\s+|the\s+)?(?:tears|eyes)\b|\bshed(?:s|ding)?\s+(?:a\s+)?tears?\b/;
/**
 * Not a cry: a cry for help, a battle / war cry, a crying shame, a far cry, cry wolf, cry out / cry foul, for crying
 * out loud, the hue and cry, crying over spilt milk, crying with laughter / cry laughing (the laugh's: decided), a sob
 * story, a crybaby, "dry your eyes" when it says no tears or cry (kept: it reads as a cry), tears of joy are kept.
 */
const NOT_CRY = /\bcry\s+for\s+help\b|\b(?:battle|war|rallying|rally|baby'?s|bird'?s|eagle'?s|hawk'?s|seagull'?s|wolf'?s)\s+cry\b|\bcrying\s+shame\b|\bfar\s+cry\b|\bcr(?:y|ies|ied|ying)\s+(?:wolf|foul|out|uncle|havoc)\b|\bfor\s+crying\s+out\s+loud\b|\bhue\s+and\s+cry\b|\bcr(?:y|ies|ied|ying)\s+over\s+spil\w*\s+milk\b|\bcr(?:y|ies|ied|ying)\s+(?:with|from)\s+laughter\b|\bcry(?:ing)?[- ]laugh\w*|\bsob\s+stor(?:y|ies)\b|\bcrybab\w*/;
const SOB_W = /\bsob(?:s|bed|bing)?\b|\bbawl\w*|\bblubber\w*|\buncontrollabl\w*|\bhysteric\w*|\bhard\b|\bhysterically\b/;
const SUDDEN_W = /\bburst(?:s|ing)?\s+(?:out\s+)?into\s+tears\b|\bbr(?:eak|eaks|eaking|oke)\s+(?:down\s+)?(?:in|into)\s+tears\b|\bbr(?:eak|eaks|eaking|oke)\s+down\b|\bsudden\w*/;
// sneeze: "sneeze", "sneeze into your elbow", "a big sneeze", "achoo"
const SNEEZE_W = /\bsneez(?:e|es|ed|ing)\b|\ba+h?-?\s?choo+\b|\bachoo+\b/;
/** Not a sneeze: a sneeze guard, "nothing to sneeze at" / "not to be sneezed at", sneezeweed / sneezewort (plants). */
const NOT_SNEEZE = /\bsneeze\s+guards?\b|\b(?:nothing|not\s+(?:something\s+)?to\s+be|not\s+anything)\s+to\s+(?:be\s+)?sneez\w*\s+at\b|\bnothing\s+to\s+sneeze\s+at\b|\bnot\s+to\s+be\s+sneezed\s+at\b|\bsneeze(?:weed|wort)\b/;
const ELBOW_W = /\b(?:into|in|on)\s+(?:your\s+|his\s+|her\s+|their\s+|my\s+|the\s+|one'?s\s+)?(?:own\s+)?(?:left\s+|right\s+)?(?:elbow|arm|sleeve)s?\b|\bvampire\b|\bdab\s+sneeze\b/;
const BIGSNEEZE_W = /\bbig\b|\bhuge\b|\bmassive\b|\bviolent\w*|\bloud\w*|\bexplosive\w*|\benormous\b|\bgiant\b|\bmighty\b|\bpowerful\b/;

/** The reaction a prompt names, or undefined. */
export function reactOf(text: string, hand?: string): ReactSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim()) return undefined;
  const hits: [ReactKind, number][] = [];
  // (the panic runs, so NOT_STAGE's run words do not stop it: its own exclusions do)
  if (PANIC_STAGING.on && !NOT_PANIC.test(s) && !NOT_PANIC_STAGE.test(s)) { const i = s.search(PANIC_W); if (i >= 0) hits.push(['panic', i]); }
  if (NOT_STAGE.test(s) && !hits.length) return undefined;
  if (NOT_STAGE.test(s)) return { kind: 'panic', side: LEFT_W.test(s) || hand === 'left' ? 'l' : 'r' };
  if (!NOT_STARTLE.test(s)) { const i = s.search(STARTLE_W); if (i >= 0) hits.push(['startle', i]); }
  if (!NOT_TANTRUM.test(s)) { const i = s.search(TANTRUM_W); if (i >= 0) hits.push(['tantrum', i]); }
  { const s2 = s.replace(NOT_LAUGH, ' '); const i = s2.search(LAUGH_W); if (i >= 0) hits.push(['laugh', i]); }
  if (CRY_STAGING.on) { const s2 = s.replace(NOT_CRY, ' '); const i = s2.search(CRY_W); if (i >= 0) hits.push(['cry', i]); }
  if (SNEEZE_STAGING.on && !NOT_SNEEZE.test(s)) { const i = s.search(SNEEZE_W); if (i >= 0) hits.push(['sneeze', i]); }
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const kind = hits[0][0];
  const side: 'l' | 'r' = LEFT_W.test(s) || hand === 'left' ? 'l' : 'r';
  const spec: ReactSpec = { kind, side };
  if (kind === 'laugh') {
    if (POINT_W.test(s)) spec.point = true;
    if (BIG_W.test(s)) spec.big = true;
  }
  if (kind === 'cry') {
    if (SUDDEN_W.test(s)) spec.sudden = true;
    if (SOB_W.test(s)) spec.sob = true;
  }
  if (kind === 'sneeze') {
    if (ELBOW_W.test(s)) spec.elbow = true;
    if (/\bleft\s+(?:elbow|arm|sleeve)\b/.test(s)) spec.side = 'l';
    if (BIGSNEEZE_W.test(s)) spec.big = true;
  }
  return spec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface ReactBeat { beatIndex: number; budgetMs?: number }
export interface ReactRun { spec: ReactSpec; beats: ReactBeat[] }

/** The reaction run: every beat of the clip (the prompt names the reaction; it is the whole clip). */
export function reactRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): ReactRun | undefined {
  if (!REACT_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const hand = d.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right');
  const spec = reactOf(d.prompt, /\bleft\b/.test((d.prompt ?? '').toLowerCase()) ? hand : undefined);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function reactParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg, Hz).
 *   startle: the stimulus at 0.4-0.55 s; the flinch 120 ms (shoulders +4.5 cm, head pulled back 10 deg, the trunk back
 *     6 deg, the knees giving 4 cm); the hop's crouch, a 240 ms flight 7 cm up, 0.36-0.48 m back, the landing absorbed
 *     8 cm; a step pair back of 0.2-0.26 m on half the seeds; the hold 0.9-1.2 s; 3 breaths of 1.0-1.2 s; three looks;
 *   tantrum: beats of 400-440 ms (fist strike and foot strike together, the sides alternating), 6-8 of them, the stamp's
 *     foot 15 cm up, a head shake at 2.7 Hz (+-20 deg); the flail 1.3-1.5 s at 3.2 Hz; the turn 140-160 deg in four
 *     280 ms steps; two huffs;
 *   laugh: bounces at 4.3-5.5 Hz, the trunk +-3.5 deg, the shoulders 0-1.8 cm, the envelope 1 -> 0.6 (head back),
 *     0.9 -> 0.45 (doubled), 0.45 -> 0.1 (rising), 0.15 -> 0 (the tear); doubled over 28 deg / 3.5 cm knee dip (big: 40
 *     deg / 8 cm); the head back 18 deg; 3 thigh slaps (2 when not big) ~440 ms apart.
 */
export const REACT = {
  blendIn: 300,
  startle: { stim: [400, 550] as const, flinch: 120, shoulder: 0.045, headBack: 10, lean: -6, give: 0.04, crouch: 0.05, flight: 240, height: 0.07, back: [0.36, 0.48] as const, absorb: 0.08, step: [0.2, 0.26] as const, stepMs: 300, hold: [900, 1200] as const, breaths: 3, breathMs: [850, 1050] as const, look: 45 },
  tantrum: { windup: 520, beat: [400, 440] as const, beats: [6, 7] as const, stamp: 0.15, shake: 20, shakeHz: 2.7, flail: [1100, 1300] as const, flailHz: 2.4, turn: [105, 125] as const, stepMs: 280, huffs: 2 },
  laugh: { hz: [4.3, 5.5] as const, lean: 3.5, shoulder: 0.018, dip: 0.008, back: 18, doubled: { lean: 28, dip: 0.035, bigLean: 40, bigDip: 0.08 }, slapEvery: 440 },
};

/**
 * The emotions of docs/emote.md (ms, m, deg, Hz, m/s).
 *   panic: the alarm 720 ms (the shoulders up 4.5 cm, the hands up by the shoulders, then clutching the head); three
 *     runs on circles of 1.6-2.1 m radius at 2.4-2.8 m/s (1.7-2.0 / 1.3-1.5 / 0.9-1.1 s at speed, 750 ms to get up to
 *     it), each pair joined by a reversal (the run slows to 1.5 m/s and turns the other way, curvature 1.9 /m, 150-190
 *     deg); a stop over 0.9 s; bent over with the hands on the knees (the trunk 48 deg, the pelvis 14 cm down and 10 cm
 *     back, the head up 12 deg) panting at 2.2 Hz (the shoulders 1.4 cm) for 1.4 s and more. The gait (planRun): the
 *     cadence 1.9 + 0.45 v steps/s (+0.2 |k v| in a turn), the contact 1.12 -> 0.62 of a step (no flight at a walk,
 *     ~0.1 s flights running), at most 0.42 m of ground per stance and the foot within 0.3 m of the pelvis, the feet
 *     10 -> 5.5 cm off the path's line (narrower in a turn), the heel kicked up 0.1 + 0.075 v, the pelvis 3 -> 9 cm
 *     lower with 3 cm more over each stance, the body banked into the turn. The hands flail by the head at 2.8 Hz on
 *     the first two runs and clutch it on the reversals and the last; wild looks every 380-560 ms, 25-45 deg.
 *   cry: slumped 14 deg, the head bowed 24 deg; sobs at 1.05-1.35 Hz (the shoulders heaving 2.4 cm, 3.4 when sobbing;
 *     a hitched in-breath, the chest shuddering forward 1.6 deg on the out-breath); the heels of the hands to the eyes
 *     (by way of the chest), then the heel of each hand wipes under the eye twice (outward 4 cm, 380 ms a stroke, the
 *     elbow's swivel picked to keep the hand and the forearm off the face), sniffs, a shaky breath (three hitches), a
 *     hand to the chest, the hands back to the eyes, a wobble.
 *   sneeze: a tickle (the head twitches, the side of the index rubs under the nose); the wind-up: 2 hitched in-breaths
 *     (3 big), each 360-420 ms with a 140-190 ms stall, the head back 9 -> 21 deg (26 big), the chest up, the
 *     shoulders up 1.6 cm a hitch; the hang 170 ms; the snap 150 ms (the head forward to +24 deg, 30 big; the trunk to
 *     +16 deg, 24 big; the knees 4 cm, 6 big) into the hand cupped over the nose and mouth, or the elbow's crook (the
 *     head tilted 18 deg onto it); the recoil; a sniff (2 big), a head shake (3 Hz, 12 deg), a rub under the nose.
 */
export const EMOTE = {
  panic: { alarm: 720, shoulder: 0.045, speed: [2.4, 2.8] as const, radius: [1.6, 2.1] as const, run: [[1700, 2000], [1300, 1500], [900, 1100]] as const, accel: 750, turnV: 1.5, turnK: 1.9, turnDeg: [150, 190] as const, decel: 900,
    cadence: [1.9, 0.45] as const, contact: [1.12, 0.62] as const, stance: 0.42, reach: 0.3, width: [0.1, 0.055] as const, kick: [0.1, 0.075] as const, dip: [0.03, 0.06] as const, comp: 0.03, lookMs: [380, 560] as const, look: [25, 45] as const,
    knees: { lean: 48, dip: 0.14, back: 0.1, head: 12 }, pant: { hz: 2.2, ms: 1400, sh: 0.014 }, flailHz: 2.8 },
  cry: { lean: 14, bow: 24, dip: 0.02, hz: [1.05, 1.35] as const, sh: 0.024, sobSh: 0.034, shudder: 1.6, wipe: 0.04, stroke: 380 },
  sneeze: { hitch: [360, 420] as const, stall: [140, 190] as const, back: [9, 21] as const, bigBack: 26, chest: 2.4, sh: 0.016, hang: 170, snap: 150, head: 24, bigHead: 30, elbowTilt: 18, lean: 16, bigLean: 24, dip: 0.04, bigDip: 0.06, shakeHz: 3, shake: 12 },
};

/** A running plan (panic): the pelvis path, the footfalls and the flights (ms from the routine's start). */
interface RunPlan {
  at: (t: number) => { px: number; pz: number; yaw: number; drop: number; legs: { l: LegPlant; r: LegPlant }; v: number; kappa: number };
  air: [number, number][];
  touch: { s: 'l' | 'r'; t: number }[];
  /** The heading's turning sense changes (the reversals: the time the turn rate crosses zero, ms). */
  stop: number;
}
type TrackLike = { at: (t: number) => number };
/**
 * The run: the speed v(t) and the path's curvature k(t) (1/m, + to the left) integrated on a 1 ms table into the
 * pelvis path and the heading; the step phase from the cadence (steps/s for v) gives the footfalls, alternating from
 * `lead`; each foot lands on the path where the pelvis will be at its mid-stance, beside the line, and pushes off at
 * the stance's end (heel up about the toe); the swing is a smoothstep between the spots with the heel kicked up. The
 * last two footfalls (after `tStop`) put the feet a hip-width apart round where the path stops.
 */
function planRun(C: { foot: { l: { x: number; z: number }; r: { x: number; z: number } } }, lead: 'l' | 'r', vT: TrackLike, kT: TrackLike, t0: number, tStop: number, tEnd: number): RunPlan {
  const P = EMOTE.panic;
  const N = Math.ceil(tEnd) + 2;
  const X = new Float64Array(N), Z = new Float64Array(N), H = new Float64Array(N), Ph = new Float64Array(N);
  // (quicker steps in a tight turn: + 0.2 steps/s per rad/s of turning)
  const cad = (v: number, k = 0) => P.cadence[0] + P.cadence[1] * Math.min(v, 3) + 0.2 * Math.abs(k * v);
  let x = 0, z = 0, h = 0, ph = 0;
  for (let i = 0; i < N; i++) {
    X[i] = x; Z[i] = z; H[i] = h; Ph[i] = ph;
    const v = vT.at(i), k = kT.at(i), dt = 0.001;
    h += k * v * dt; x += v * Math.sin(h) * dt; z += v * Math.cos(h) * dt;
    if (i >= t0 && i < tStop) ph += cad(v, k) * dt;
  }
  const tab = (A: Float64Array, t: number) => { const c = Math.max(0, Math.min(N - 1.001, t)); const i = Math.floor(c), u = c - i; return A[i] + (A[i + 1] - A[i]) * u; };
  const runW = (v: number) => clamp01((v - 0.6) / 1.2);
  const lat = (s: 'l' | 'r', yawDeg: number, cx: number, cz: number, w: number) => { const o = yawV(yawDeg, V(k_(s) * w, 0, C.foot[s].z)); return { x: cx + o.x, z: cz + o.z, yaw: yawDeg }; };
  interface St { T: number; L: number; spot: { x: number; z: number; yaw: number }; v: number; final?: boolean }
  const st: Record<'l' | 'r', St[]> = { l: [], r: [] };
  const fl = other(lead);
  // the footfalls
  const touch: { s: 'l' | 'r'; t: number }[] = [];
  let kk = 1;
  for (let i = Math.ceil(t0); i < tStop && i < N - 1; i++) {
    if (Ph[i] < kk && Ph[i + 1] >= kk) {
      const T = i + (kk - Ph[i]) / Math.max(1e-9, Ph[i + 1] - Ph[i]);
      const v = vT.at(T), kq = kT.at(T);
      // (the stance no longer than the leg spans: at most 0.42 m of the pelvis's travel)
      const per = 1000 / cad(v, kq), c = Math.min(per * lerp(P.contact[0], P.contact[1], clamp01((v - 0.8) / 1.7)), (1000 * P.stance) / Math.max(0.3, v));
      const sd = kk % 2 === 1 ? lead : fl;
      const mid = T + c / 2;
      // (the feet nearer the line in a tight turn: the hips do not spread that far)
      const w = lerp(P.width[0], P.width[1], clamp01(v / 2)) / (1 + 0.6 * Math.abs(kq));
      const sp = lat(sd, tab(H, mid) / DEG, tab(X, mid), tab(Z, mid), w);
      // (within reach of the hip at the landing and at the push-off: a tight turn's mid-stance can be far round the curve)
      for (const tq of [T, T + c]) {
        const cx = tab(X, tq), cz = tab(Z, tq), dx = sp.x - cx, dz = sp.z - cz, dd = Math.hypot(dx, dz);
        if (dd > P.reach) { sp.x = cx + (dx * P.reach) / dd; sp.z = cz + (dz * P.reach) / dd; }
      }
      st[sd].push({ T, L: T + c, spot: sp, v });
      touch.push({ s: sd, t: T });
      kk++;
    }
  }
  // the closing: the last footfall and one more by the other foot, a hip-width apart round the path's end
  const ex = tab(X, tEnd), ez = tab(Z, tEnd), eh = tab(H, tEnd) / DEG;
  const last = touch[touch.length - 1];
  if (last) {
    const a = last.s, b = other(a);
    const sa = st[a][st[a].length - 1];
    sa.spot = lat(a, eh, ex, ez, 0.11); sa.final = true; sa.L = Infinity;
    const pb = st[b][st[b].length - 1];
    const Tb = Math.max(last.t + 280, (pb ? pb.L : last.t) + 240);
    st[b].push({ T: Tb, L: Infinity, spot: lat(b, eh, ex, ez, 0.11), v: 0, final: true });
    touch.push({ s: b, t: Tb });
  }
  // the standing start: both feet at their rest spots; the lead foot lifts at t0, the other after the first footfall
  const rest = (s: 'l' | 'r') => ({ x: C.foot[s].x, z: C.foot[s].z, yaw: 0 });
  const first = st[lead][0];
  st[lead].unshift({ T: -1e9, L: t0, spot: rest(lead), v: 0 });
  const f1 = first ? first.T + Math.max(40, (first.L - first.T) - 1000 / cad(first.v)) : t0 + 300;
  st[fl].unshift({ T: -1e9, L: f1, spot: rest(fl), v: 0 });
  // the flights: one foot pushed off before the other lands
  const air: [number, number][] = [];
  const all = [...st.l.map((x) => ({ ...x, s: 'l' as const })), ...st.r.map((x) => ({ ...x, s: 'r' as const }))].sort((a, b) => a.T - b.T);
  for (let i = 0; i + 1 < all.length; i++) {
    const a = all[i], b = all[i + 1];
    if (a.s === b.s) continue;
    // (both off: a's foot lifted at a.L and b's lands at b.T; the previous stance of b's foot ended before a.L)
    if (a.L < b.T - 20) air.push([Math.round(a.L), Math.round(b.T)]);
  }
  const footAt = (s: 'l' | 'r', t: number): { plant: LegPlant; comp: number } => {
    const L = st[s];
    for (let i = 0; i < L.length; i++) {
      const c = L[i];
      if (t <= c.L) {
        if (t >= c.T) {
          // in stance: the heel strike's toes-up, flat, the heel rising about the toe to the push-off
          const Ts = c.T > -1e8 ? c.T : c.L - 600;
          const u = Number.isFinite(c.L) ? clamp01((t - Ts) / Math.max(1, c.L - Ts)) : 0;
          const land = c.T > -1e8 ? clamp01((t - c.T) / 120) : 1;
          const push = Number.isFinite(c.L) && c.T > -1e8 ? lerp(18, 30, runW(c.v)) : Number.isFinite(c.L) ? 14 : 0;
          const pitch = -4 * (1 - ss(land)) + push * ss((u - 0.5) / 0.5);
          const comp = Number.isFinite(c.L) && c.T > -1e8 ? Math.sin(Math.PI * u) * runW(c.v) : 0;
          return { plant: { kind: 'plant', x: c.spot.x, z: c.spot.z, pitch, yaw: c.spot.yaw, lift: 0 }, comp };
        }
        // in the swing from the previous stance to this one
        const a = L[i - 1];
        const u = clamp01((t - a.L) / Math.max(1, c.T - a.L)), w = ss(u);
        const v = vT.at(t);
        const kick = P.kick[0] + P.kick[1] * Math.min(v, 2.8);
        const p0 = a.T > -1e8 ? lerp(18, 30, runW(a.v)) : 14;
        const sp = { x: lerp(a.spot.x, c.spot.x, w), z: lerp(a.spot.z, c.spot.z, w), yaw: lerp(a.spot.yaw, c.spot.yaw, w) };
        const pitch = lerp(p0, -4, ss(u)) + 10 * bump(u, 0.1, 0.75);
        return { plant: { kind: 'plant', x: sp.x, z: sp.z, pitch, yaw: sp.yaw, lift: kick * Math.sin(Math.PI * u) ** 0.9 }, comp: 0 };
      }
    }
    const c = L[L.length - 1];
    return { plant: { kind: 'plant', x: c.spot.x, z: c.spot.z, pitch: 0, yaw: c.spot.yaw, lift: 0 }, comp: 0 };
  };
  const at = (t: number) => {
    const v = vT.at(t), kap = kT.at(t);
    const a = footAt('l', t), b = footAt('r', t);
    const drop = P.dip[0] * ss(t / 400) + P.dip[1] * Math.min(v, 2.5) / 2.5 + P.comp * Math.max(a.comp, b.comp);
    return { px: tab(X, t), pz: tab(Z, t), yaw: tab(H, t) / DEG, drop, legs: { l: a.plant, r: b.plant }, v, kappa: kap };
  };
  return { at, air, touch, stop: tStop };
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
/** The heel of the hand (hand terms: palm side, along the fingers, thumb side). */
const HEEL_PT: HandPt = [0, 0.012, 0.005];
/** The thumb side of the index finger (its first segment): what rubs under the nose. */
const RADIAL_PT: HandPt = [0.005, 0.075, 0.035];
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };

// ---------- frames of the posed body ----------
interface Fr { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
const frameOf = (g: FkResult, j: 'chest' | 'hips' | 'head'): Fr => ({ o: g.pos[j].clone(), r: V(1, 0, 0).applyQuaternion(g.rot[j]), u: V(0, 1, 0).applyQuaternion(g.rot[j]), f: V(0, 0, 1).applyQuaternion(g.rot[j]) });
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
function fnGoal(s: 'l' | 'r', pt: Vector3, e: HandPt, f: Vector3, n: Vector3, sw = 20): Goal {
  const F = f.clone().normalize();
  return { side: s, pt, e, fingers: F, palm: ortho(n, F), sw };
}
/** The hand as it is (the arm at rest from the body solve). */
function asIs(g: FkResult, s: 'l' | 'r'): Goal {
  const q = g.rot[`${s}_wrist`];
  const palm = V(-k_(s), 0, 0).applyQuaternion(q), fingers = V(0, -1, 0).applyQuaternion(q);
  const pt = g.pos[`${s}_wrist`].clone().addScaledVector(fingers, PALM_PT[1]).add(V(0, 0, PALM_PT[2]).applyQuaternion(q));
  return { side: s, pt, e: PALM_PT, fingers, palm, sw: 20 };
}

// ---------- the routine ----------
export interface ReactKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold'; shoulders?: [number, number] }
export interface ReactHeldRec { object: 'point'; kind: 'point'; side: 'l' | 'r'; t0: number; t1: number }
export interface ReactEvents {
  /** startle: the stimulus, the flinch [t0, t1], the hop's flight, the extra steps, the hand on the chest, the breaths, the looks. */
  stim?: number; flinch?: [number, number]; air: [number, number][]; steps: [number, number][]; chest?: [number, number]; breaths: number[]; looks: number[];
  /** tantrum: the fist strikes and the foot strikes (ms), the head-shake windows, the flail, the turn, the huffs. */
  pounds: number[]; stamps: number[]; shakes: [number, number][]; flail?: [number, number]; turn?: [number, number]; huffs: number[];
  /** laugh: the point(s), the bouts (bounce windows), the bounce frequency, the slaps, the tear wipe. */
  point: [number, number][]; bouts: [number, number][]; hz?: number; slaps: number[]; tear?: [number, number];
  /** panic (docs/emote.md): the run (from the first step to the stop), its reversals, the fast span (the judge's), the hands on the knees; the looks, the flights (air) and the pants (breaths) above. */
  run?: [number, number]; reversals?: [number, number][]; fast?: [number, number][]; knees?: [number, number];
  /** cry: the sob peaks, the hands at the eyes, the wipes, the sniffs; sneeze: the hitched in-breaths, the snap, the hand / the elbow at the nose, the rubs under the nose (the sniffs and the head shake above). */
  sobs: number[]; eyes: [number, number][]; wipes: [number, number][]; sniffs: number[];
  hitches: number[]; snap?: [number, number]; cover?: [number, number]; rubs: [number, number][];
}
export interface ReactRoutine {
  keys: ReactKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  held: ReactHeldRec[];
  events: ReactEvents;
  /** Per key: the leading hand's effector miss (m) where it holds its target (NaN = moving); its depth in the head (m). */
  err: number[]; pen: number[];
}
export interface ReactInput { run: ReactRun; from: JointPose; rest: JointPose; seed?: number }

/** An additive layer: offsets at t. */
interface Add { lean?: number; dip?: number; hp?: number; hy?: number; hr?: number; twist?: number; roll?: number; sh?: number }
interface FStep { s: 'l' | 'r'; t0: number; t1: number; to: { x: number; z: number; yaw: number }; arc: number }

export function reactRoutine(inp: ReactInput): ReactRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 4243);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const s = spec.side, k = k_(s), fs = other(s), kf = -k;
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  // body tracks: trunk lean (+ forward), roll, twist, the pelvis drop (m), its shift in the heading frame (m: x + left, z + forward)
  const lean = new Track(0), roll = new Track(0), twist = new Track(0), dip = new Track(0), shx = new Track(0), shz = new Track(0);
  // head offsets (deg: pitch + down, yaw + left, roll), the look's weight; the shoulders' lift (m) per side
  const hp = new Track(0), hy = new Track(0), hr = new Track(0), lw = new Track(0);
  const shL = new Track(0), shR = new Track(0);
  const shBoth = (t0: number, t1: number, v: number) => { shL.to(t0, t1, v); shR.to(t0, t1, v); };
  const adds: ((t: number) => Add)[] = [];
  const yawK: [number, number][] = [[0, 0]];
  const steps: FStep[] = [];
  const lift = { l: new Track(0), r: new Track(0) }, fpitch = { l: new Track(0), r: new Track(0) };
  const flights: { a: number; b: number; h: number }[] = [];
  /** The look point (in the body's heading frame, from the start's pelvis; y absolute). */
  let look = V(0, 1.45, 2.6);
  const held: ReactHeldRec[] = [];
  const ev: ReactEvents = { air: [], steps: [], breaths: [], looks: [], pounds: [], stamps: [], shakes: [], huffs: [], point: [], bouts: [], slaps: [], sobs: [], eyes: [], wipes: [], sniffs: [], hitches: [], rubs: [] };
  const Ls = lines[s], Lf = lines[fs];
  const restG = (sd: 'l' | 'r'): GoalFn => (_t, g) => asIs(g, sd);
  const cur: Record<'l' | 'r', { name: string; fn: GoalFn }> = { l: { name: 'rest', fn: restG('l') }, r: { name: 'rest', fn: restG('r') } };
  const holdTo = (sd: 'l' | 'r', t1: number) => { const L = lines[sd]; if (t1 > L.t) L.hold(cur[sd].name, t1 - L.t, cur[sd].fn); };
  /** The hand from where it is to a new hold at t0 (dur ms), then held (holdMs). */
  const go = (sd: 'l' | 'r', t0: number, name: string, dur: number, fn: GoalFn, holdMs = 0) => { holdTo(sd, t0); lines[sd].move(name, dur, fn, holdMs); cur[sd] = { name, fn }; };
  Ls.hold('rest', 1, restG(s));
  Lf.hold('rest', 1, restG(fs));
  /** The target point (world) this frame (set in the frame loop from `look`). */
  const tgtW = V(0, 1.4, 2.6);
  let t = 0;

  // ---- shared goals ----
  /** Both hands snapped up in front of the chest / face, palms out (the startle's guard). */
  const guardG = (sd: 'l' | 'r', hi: number): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.14, -0.04 + 0.2 * hi, 0.32), PALM_PT, dir(Cf, kk * 0.18, 1, 0.12), dir(Cf, kk * 0.12, 0.1, 1), 30);
  };
  /** The palm flat on the sternum (fingers toward the other shoulder). */
  const chestG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.03, 0.12, 0.13), PALM_PT, dir(Cf, -kk * 0.55, 0.85, 0.05), dir(Cf, 0, 0, -1), 20);
  };
  /** The palm on the belly (fingers across it). */
  const bellyG = (sd: 'l' | 'r', low = false): GoalFn => (_t, g) => {
    const H = frameOf(g, 'hips'), kk = k_(sd);
    return fnGoal(sd, at(H, kk * (low ? 0.07 : 0.035), low ? 0.07 : 0.17, low ? 0.15 : 0.14), PALM_PT, dir(H, -kk, low ? -0.1 : 0.15, 0.1), dir(H, 0, 0.05, -1), 20);
  };
  /** A fist low by the hip, the elbow bent (the tantrum's resting fists). */
  const fistLowG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.2, -0.34, 0.2), PALM_PT, dir(Cf, -kk * 0.1, -0.1, 1), dir(Cf, -kk, 0, 0), 25);
  };
  /** A hand slightly lowered from the guard (in front of the belly). */
  const halfG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.16, -0.2, 0.24), PALM_PT, dir(Cf, kk * 0.1, 0.55, 0.8), dir(Cf, -kk * 0.4, 0.3, 0.85), 25);
  };
  /** Arms crossed: the hand tucked against the other upper arm, the forearms stacked in front of the lower chest. */
  const crossedG = (sd: 'l' | 'r', top: boolean): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, -kk * 0.15, top ? 0.0 : -0.06, top ? 0.17 : 0.13), PALM_PT, dir(Cf, -kk, 0.05, -0.25), dir(Cf, 0, -0.2, -1), 40);
  };
  /** The point: the arm straight at the target, the index out (TIPS on the line), the palm down. */
  const pointG = (sd: 'l' | 'r', half: number): GoalFn => (_t, g) => {
    const sh = g.pos[`${sd}_shoulder`];
    const d = tgtW.clone().sub(sh).normalize();
    // the half point: the arm dropped and bent, the finger still on the target
    const dn = ortho(V(0, -1, 0), d);
    const dArm = d.clone().multiplyScalar(Math.cos(35 * DEG * half)).addScaledVector(dn, Math.sin(35 * DEG * half)).normalize();
    const pt = sh.clone().addScaledVector(dArm, lerp(0.648, 0.5, half));
    return fnGoal(sd, pt, TIPS_PT, d.clone().lerp(dArm, 0.25 * half).normalize(), V(0, -1, 0).addScaledVector(V(-k_(sd), 0, 0), 0.4 * half), 10);
  };

  // ---- the emotions' goals (docs/emote.md) ----
  let runPlan: RunPlan | undefined;
  /** The body at a time (set with the frame loop; the sneeze's elbow is fitted on the snap's body). */
  const bodyRef: { at?: (tt: number) => { j: JointPose; root: Root; A: Add } } = {};
  const snapT = { t: 0 };
  /** A point on the face (head frame x, y; `off` out along the normal) and the normal, in the world. */
  const onFace = (g: FkResult, x: number, y: number, off: number) => { const q = g.rot.head, o = g.pos.head; const f = faceAt(x, y, off); return { p: f.p.clone().applyQuaternion(q).add(o), n: f.n.clone().applyQuaternion(q).normalize() }; };
  const headDir = (g: FkResult, x: number, y: number, z: number) => V(x, y, z).applyQuaternion(g.rot.head).normalize();
  /** The palms on the sides of the head, the fingers up and back over the scalp (clutching the head). */
  const clutchG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const kk = k_(sd), q = g.rot.head, o = g.pos.head;
    const f = scalp(38, kk * 72, 0.014);
    const p = f.p.clone().applyQuaternion(q).add(o), nn = f.n.clone().applyQuaternion(q).normalize();
    return fnGoal(sd, p, PALM_PT, ortho(headDir(g, -kk * 0.1, 1, -0.35), nn), nn.clone().negate(), 30);
  };
  /** The palm on the front of the thigh just above the knee (as far down as the arm reaches), the fingers in and down. */
  const kneeG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const kk = k_(sd);
    const hip = g.pos[`${sd}_hip`], knee = g.pos[`${sd}_knee`];
    const H = frameOf(g, 'hips');
    const along = knee.clone().sub(hip).normalize();
    const front = ortho(H.f, along);
    const shp = g.pos[`${sd}_shoulder`];
    const on = (u: number) => hip.clone().lerp(knee, u).addScaledVector(front, 0.065).addScaledVector(H.r, kk * 0.01);
    let uu = 0.88;
    while (uu > 0.3 && on(uu).distanceTo(shp) > 0.6) uu -= 0.04;
    return fnGoal(sd, on(uu), PALM_PT, along.clone().addScaledVector(H.f, 0.3).addScaledVector(H.r, -kk * 0.3), front.clone().negate(), 20);
  };
  /** The heel of the hand pressed to the eye, the fingers up over the brow (crying into the hands). */
  const eyesG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const kk = k_(sd);
    const f = onFace(g, kk * 0.042, 0.09, 0.016);
    return fnGoal(sd, f.p, HEEL_PT, ortho(headDir(g, kk * 0.25, 1, 0), f.n), f.n.clone().negate(), 20);
  };
  /** The heel of the hand under the eye (the fingers up and out over the temple), `wv` 0 -> 1 drawn outward along the cheekbone, `off` lifted off. */
  const wipeG = (sd: 'l' | 'r', wv: Track, off: Track): GoalFn => (tt, g) => {
    const kk = k_(sd), w = wv.at(tt);
    const f = onFace(g, kk * (0.028 + EMOTE.cry.wipe * w), 0.079 - 0.004 * w, 0.013 + off.at(tt));
    return fnGoal(sd, f.p, HEEL_PT, ortho(headDir(g, kk * 0.3, 1, 0), f.n), f.n.clone().negate(), 20);
  };
  /** The side of the index finger under the nose (the palm toward the face, the thumb up), `rb` rubbing it across. */
  const rubG = (sd: 'l' | 'r', rb: Track): GoalFn => (tt, g) => {
    const kk = k_(sd), w = rb.at(tt);
    const f = onFace(g, kk * (0.012 - 0.03 * w), 0.061, 0.014);
    return fnGoal(sd, f.p, RADIAL_PT, ortho(headDir(g, -kk, 0.1, 0), f.n), f.n.clone().negate(), 20);
  };
  /** The hand in front of the chest, the palm in (on the way to the face and back from it). */
  const midG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.1, 0.02, 0.3), PALM_PT, dir(Cf, -kk * 0.3, 1, 0.2), dir(Cf, -kk * 0.5, 0, -1), 30);
  };
  /** The hand up by the shoulder, the palm in (on the way up to the head). */
  const raiseG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.22, 0.26, 0.2), PALM_PT, dir(Cf, 0, 1, 0.2), dir(Cf, -kk, 0, 0), 30);
  };
  /** The hand up in front of the chin (the sneeze coming). */
  const readyG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.06, 0.2, 0.3), PALM_PT, dir(Cf, -kk * 0.4, 1, 0.1), dir(Cf, 0, 0, -1), 20);
  };
  /** The arm up and bent, the hand by the other shoulder (the elbow coming up to the face). */
  const elbowReadyG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, -kk * 0.1, 0.24, 0.24), PALM_PT, dir(Cf, -kk, 0.4, -0.2), dir(Cf, 0, -0.5, -1), 20);
  };
  /** The palm cupped over the nose and the mouth. */
  const coverG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const kk = k_(sd);
    const f = onFace(g, -kk * 0.004, 0.06, 0.032);
    return fnGoal(sd, f.p, PALM_PT, ortho(headDir(g, -kk * 0.55, 0.85, 0), f.n), f.n.clone().negate(), 20);
  };
  /**
   * The elbow's crook at the nose: the hand's place (head frame), its directions and the elbow's swivel searched on
   * the snap's body so the elbow sits 4.5 cm in front of the nose and the mouth (the face in the crook), the hand and
   * the forearm clear of the head.
   */
  let elbowFit: { p: Vector3; f: Vector3; n: Vector3; sw: number; miss: number } | undefined;
  const fitElbow = (sd: 'l' | 'r') => {
    const { j, root } = bodyRef.at!(snapT.t);
    const g = fkFull(j, root);
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm) });
    const q = g.rot.head, o = g.pos.head, kk = k_(sd);
    const tgt = onFace(g, kk * 0.008, 0.058, 0.045).p;
    let best: { c: number; p: Vector3; f: Vector3; n: Vector3; sw: number; miss: number } | undefined;
    for (const [fH, nH] of [[V(-kk, 0.35, -0.3).normalize(), V(0, -0.5, -1).normalize()], [V(-kk, 0.6, 0).normalize(), V(0, 0, -1)], [V(-kk * 0.6, 1, -0.2).normalize(), V(kk * 0.3, 0, -1).normalize()]] as const) for (const x of [0.02, 0.08, 0.14, 0.2]) for (const y of [-0.06, 0, 0.06, 0.12]) for (const z of [-0.02, 0.05, 0.12, 0.19]) for (const sw of [-140, -100, -60, -20, 20, 60, 100, 140]) {
      const pH = V(-kk * x, y, z);
      const goal = fnGoal(sd, pH.clone().applyQuaternion(q).add(o), PALM_PT, fH.clone().applyQuaternion(q), nH.clone().applyQuaternion(q), sw);
      const r = solveGoal(j, rootL, loc(goal));
      const gg = fkFull({ ...j, ...r.arm } as JointPose, root);
      const miss = gg.pos[`${sd}_elbow`].distanceTo(tgt);
      const c = miss + 3 * Math.max(0, handInHead(gg, sd)) + 2 * r.err;
      if (!best || c < best.c) best = { c, p: pH, f: fH, n: nH, sw, miss };
    }
    return best!;
  };
  const elbowG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    if (!elbowFit) elbowFit = fitElbow(sd);
    const q = g.rot.head, o = g.pos.head;
    return fnGoal(sd, elbowFit.p.clone().applyQuaternion(q).add(o), PALM_PT, elbowFit.f.clone().applyQuaternion(q), elbowFit.n.clone().applyQuaternion(q), elbowFit.sw);
  };

  if (spec.kind === 'startle') {
    const P = REACT.startle;
    lw.to(0, 200, 0.7);
    const tS = rr(P.stim);
    ev.stim = Math.round(tS);
    const tF = tS + P.flinch;
    ev.flinch = [Math.round(tS), Math.round(tF)];
    // the flinch: the shoulders up, the head pulled back (chin in, back), the trunk back, the knees give
    shBoth(tS, tF, P.shoulder);
    hp.to(tS, tF, -P.headBack); lean.to(tS, tF, P.lean); dip.to(tS, tF, P.give);
    lw.to(tS, tF, 1);
    // (the snap to chest height in the flinch, then on up toward the face)
    go('l', tS, 'guard0', P.flinch + 50, guardG('l', k > 0 ? 0.2 : 0));
    go('r', tS, 'guard0', P.flinch + 50, guardG('r', k < 0 ? 0.2 : 0));
    go('l', tS + P.flinch + 50, 'guard', 230, guardG('l', k > 0 ? 1 : 0.7));
    go('r', tS + P.flinch + 50, 'guard', 230, guardG('r', k < 0 ? 1 : 0.7));
    // the hop back: the crouch deepens, the push (the pelvis up), the flight, the landing absorbed
    const tA = tF + 130, tL = tA + P.flight;
    const back = rr(P.back);
    dip.to(tF, tF + 100, P.crouch).to(tF + 100, tA, -0.01);
    lean.to(tF, tA - 40, 2).to(tA, tL, -7);
    flights.push({ a: tA, b: tL, h: P.height });
    ev.air.push([Math.round(tA), Math.round(tL)]);
    for (const sd of ['l', 'r'] as const) {
      steps.push({ s: sd, t0: tA, t1: tL, to: footSpot(C, sd, { x: 0, z: -back, yaw: 0 }), arc: 0 });
      fpitch[sd].to(tA - 70, tA, 14).to(tL - 60, tL, 6).to(tL, tL + 90, 0);
    }
    dip.to(tL, tL + 90, P.absorb).to(tL + 90, tL + 480, 0.025);
    lean.to(tL, tL + 110, 4).to(tL + 110, tL + 500, -3);
    hp.to(tL, tL + 110, 2).to(tL + 110, tL + 450, -7);
    let tE = tL + 480;
    if (R() < 0.5) {
      // a quick step pair back (the lead foot, then the other)
      const st = rr(P.step);
      const a = R() < 0.5 ? s : fs;
      const t1 = tL + 300;
      steps.push({ s: a, t0: t1, t1: t1 + P.stepMs, to: footSpot(C, a, { x: 0, z: -back - st, yaw: 0 }), arc: 0.05 });
      steps.push({ s: other(a), t0: t1 + P.stepMs - 60, t1: t1 + 2 * P.stepMs - 60, to: footSpot(C, other(a), { x: 0, z: -back - st, yaw: 0 }), arc: 0.05 });
      ev.steps.push([Math.round(t1), Math.round(t1 + 2 * P.stepMs - 60)]);
      tE = t1 + 2 * P.stepMs;
    }
    // the wide-eyed hold: the chin up, the eyes on it, one hand to the chest, the other lowered a little
    const hold = rr(P.hold);
    go(s, tE - 200, 'chest', 560, chestG(s));
    go(fs, tE, 'half', 450, halfG(fs));
    shBoth(tE, tE + 300, 0.03);
    const tB = tE + hold;
    ev.chest = [Math.round(tE + 230), 0];
    // recovery breaths: the chest and the shoulders rise and fall, the head eases down
    let b = tB;
    for (let q = 0; q < P.breaths; q++) {
      const d = rr(P.breathMs);
      const amp = 1 - 0.22 * q;
      shBoth(b, b + d * 0.45, 0.012 + 0.03 * amp); shBoth(b + d * 0.45, b + d, 0.006);
      lean.to(b, b + d * 0.45, -2 - 4 * amp).to(b + d * 0.45, b + d, 1.5);
      hp.to(b, b + d * 0.45, -6 * amp).to(b + d * 0.45, b + d, 3);
      dip.to(b, b + d, 0.012);
      ev.breaths.push(Math.round(b + d * 0.45));
      if (q === 1) go(fs, b + 200, 'rest', 520, restG(fs));
      b += d;
    }
    // the nervous look round: left, right, back to the front (quick turns, short holds)
    lw.to(b - 200, b + 100, 0);
    const first = R() < 0.5 ? 1 : -1;
    const looks = [first * P.look, -first * (P.look - 5), first * 12];
    let u = b;
    for (const y of looks) {
      hy.to(u, u + 260, y); twist.to(u, u + 320, y * 0.22);
      hp.to(u, u + 260, 2);
      ev.looks.push(Math.round(u + 260));
      u += 260 + 420 + R() * 120;
    }
    hy.to(u, u + 380, 0); twist.to(u, u + 380, 0);
    go(s, u - 300, 'rest', 550, restG(s));
    ev.chest[1] = Math.round(u - 300);
    shBoth(u - 300, u + 200, 0);
    lean.to(u - 300, u + 200, 0); hp.to(u - 300, u + 300, 0); dip.to(u - 300, u + 300, 0.005);
    t = u + 600;
  } else if (spec.kind === 'tantrum') {
    const P = REACT.tantrum;
    // the wind-up: fists, the shoulders up, the head down, the trunk forward
    lw.to(0, 200, 0);
    const tw = 200;
    go('l', tw, 'fist', P.windup, fistLowG('l'));
    go('r', tw, 'fist', P.windup, fistLowG('r'));
    shBoth(tw, tw + P.windup, 0.04);
    lean.to(tw, tw + P.windup, 12); hp.to(tw, tw + P.windup, 14); dip.to(tw, tw + P.windup, 0.03);
    // the pounds and the stamps: each beat one fist drives down and the same side's foot strikes
    const per = rr(P.beat);
    const nB = Math.round(rr(P.beats));
    const tp = tw + P.windup + 80;
    const strikes: { sd: 'l' | 'r'; T: number }[] = [];
    for (let q = 0; q < nB; q++) strikes.push({ sd: q % 2 === 0 ? s : fs, T: tp + (q + 1.4) * per });
    const poundAt = (sd: 'l' | 'r', tt: number, list: { sd: 'l' | 'r'; T: number }[], pr: number) => {
      let v = 0;
      for (const x of list) {
        if (x.sd !== sd) continue;
        const a = x.T - 1.3 * pr, m = x.T - 0.46 * pr;
        if (tt > a && tt <= m) v = Math.max(v, ss((tt - a) / (m - a)));
        else if (tt > m && tt <= x.T) { const u = (tt - m) / (x.T - m); v = Math.max(v, 1 - (u < 0.3 ? 0.5 * u * u / 0.3 : u - 0.15) / 0.85); }
        else if (tt > x.T && tt < x.T + 0.3 * pr) v = Math.max(v, -0.12 * Math.sin((Math.PI * (tt - x.T)) / (0.3 * pr)));
      }
      return v;
    };
    // a fist goal between the low fist and the raised fist (`w` 1 = up by the ear, < 0 = the rebound below the strike)
    const poundG = (sd: 'l' | 'r', w: (tt: number) => number): GoalFn => (tt, g) => {
      const Cf = frameOf(g, 'chest'), kk = k_(sd);
      const u = w(tt);
      const lo = at(Cf, kk * 0.2, -0.34, 0.26), hi = at(Cf, kk * 0.23, 0.34, 0.36);
      const pt = lo.clone().lerp(hi, u);
      // (the swivel with it: the elbow down by the side low, up and forward with the fist raised)
      return fnGoal(sd, pt, PALM_PT, dir(Cf, -kk * 0.1, lerp(-0.25, 0.8, u), lerp(1, 0.6, u)), dir(Cf, -kk, 0, 0), lerp(50, -60, clamp01(u)));
    };
    for (const sd of ['l', 'r'] as const) {
      holdTo(sd, tp);
      const fn = poundG(sd, (tt) => poundAt(sd, tt, strikes, per));
      lines[sd].move('!pound', 120, fn);
      cur[sd] = { name: '!pound', fn };
    }
    const stampAt = (sd: 'l' | 'r', T: number, pr: number, h: number) => {
      lift[sd].to(T - 0.95 * pr, T - 0.42 * pr, h).to(T - 0.42 * pr, T - 0.3 * pr, h * 1.02);
      // the drive down (accelerating: a short smoothstep's first half, then the contact)
      lift[sd].to(T - 0.3 * pr, T - 0.08 * pr, h * 0.45).to(T - 0.08 * pr, T, 0);
      shx.to(T - 0.95 * pr, T - 0.5 * pr, -k_(sd) * 0.035).to(T + 20, T + 0.4 * pr, 0);
      ev.stamps.push(Math.round(T));
    };
    for (const x of strikes) { stampAt(x.sd, x.T, per, P.stamp); ev.pounds.push(Math.round(x.T)); }
    // the impacts: the knees give, the trunk and the head jolt forward
    const impacts: number[] = strikes.map((x) => x.T);
    adds.push((tt) => {
      let d = 0;
      for (const T of impacts) if (tt > T && tt < T + 260) d = Math.max(d, tt < T + 50 ? Math.sin((Math.PI / 2) * ((tt - T) / 50)) : 1 - ss((tt - T - 50) / 210));
      return { dip: 0.03 * d, lean: 5 * d, hp: 6 * d };
    });
    const tEndP = tp + (nB + 0.55) * per;
    // the head shakes over the pounds and the flail
    const flail = rr(P.flail);
    const tf0 = tEndP, tf1 = tf0 + flail;
    const shake0 = tp - 100, shake1 = tf1;
    ev.shakes.push([Math.round(shake0), Math.round(shake1)]);
    adds.push((tt) => {
      if (tt <= shake0 || tt >= shake1) return {};
      const env = ss((tt - shake0) / 250) * ss((shake1 - tt) / 250);
      const big = tt > tf0 ? 1.25 : 1;
      return { hy: P.shake * big * env * Math.sin(2 * Math.PI * P.shakeHz * (tt - shake0) / 1000), roll: 3 * env * Math.sin(2 * Math.PI * P.shakeHz * 0.5 * (tt - shake0) / 1000) };
    });
    // the flail: both arms thrash overhead out of phase, the stamps go on, the face up
    ev.flail = [Math.round(tf0), Math.round(tf1)];
    const ph = R() * Math.PI;
    const flailG = (sd: 'l' | 'r'): GoalFn => (tt, g) => {
      const Cf = frameOf(g, 'chest'), kk = k_(sd);
      const w = 2 * Math.PI * P.flailHz * (tt - tf0) / 1000 + (sd === 'l' ? 0 : Math.PI) + ph;
      // (the thrash grows in over 0.35 s and dies out over the last 0.3 s)
      const a = ss((tt - tf0 + 60) / 350) * ss((tf1 - tt) / 300);
      const pt = at(Cf, kk * (0.3 + 0.07 * a * Math.sin(w * 0.5 + 1)), 0.42 + 0.11 * a * Math.sin(w), 0.16 + 0.09 * a * Math.cos(w));
      return fnGoal(sd, pt, PALM_PT, dir(Cf, kk * 0.3, 1, 0.2 * Math.cos(w)), dir(Cf, -kk * 0.4, 0, 1), -20);
    };
    go('l', tf0 - 160, '!flail', 340, flailG('l'));
    go('r', tf0 - 160, '!flail', 340, flailG('r'));
    lean.to(tf0 - 100, tf0 + 250, 0); hp.to(tf0 - 100, tf0 + 250, -12);
    shBoth(tf0, tf0 + 200, 0.05);
    const fl: { sd: 'l' | 'r'; T: number }[] = [];
    const pf = per * 0.9;
    for (let q = 0, T = tf0 + 0.85 * pf; T < tf1 - 0.1 * pf; q++, T += pf) fl.push({ sd: q % 2 === 0 ? fs : s, T });
    for (const x of fl) { stampAt(x.sd, x.T, pf, P.stamp * 0.85); impacts.push(x.T); }
    // the last double slam: both fists come down together with a stamp
    const tS = tf1 + 0.3 * per;
    const slam = [{ sd: 'l' as const, T: tS + 0.7 * per }, { sd: 'r' as const, T: tS + 0.7 * per }];
    for (const sd of ['l', 'r'] as const) {
      holdTo(sd, tf1 - 120);
      const fn = poundG(sd, (tt) => poundAt(sd, tt, slam, per) * 1.05);
      lines[sd].move('!slam', 280, fn);
      cur[sd] = { name: '!slam', fn };
      ev.pounds.push(Math.round(tS + 0.7 * per));
    }
    lean.to(tf1, tf1 + 200, 8); hp.to(tf1, tf1 + 200, 10);
    stampAt(s, tS + 0.7 * per, per, P.stamp);
    impacts.push(tS + 0.7 * per);
    const tT = tS + 0.7 * per + 380;
    // the turn away with the arms crossed and the huffs
    // (to the character's right: the sheets' and the viewer's three-quarter camera sees the crossed arms in profile)
    const turn = -rr(P.turn);
    go(s, tT, 'crossed', 480, crossedG(s, true));
    go(fs, tT + 40, 'crossed', 480, crossedG(fs, false));
    shBoth(tT, tT + 400, 0.02);
    lean.to(tT, tT + 500, -3); hp.to(tT, tT + 500, -10);
    hy.to(tT + 300, tT + 1000, Math.sign(turn) * 18);
    const lead: 'l' | 'r' = turn > 0 ? 'l' : 'r';
    const ts0 = tT + 150;
    for (let q = 0; q < 4; q++) {
      const yaw = (turn * (q + 1)) / 4;
      const sd = q % 2 === 0 ? lead : other(lead);
      const a = ts0 + q * (P.stepMs - 40);
      steps.push({ s: sd, t0: a, t1: a + P.stepMs, to: footSpot(C, sd, { x: 0, z: 0, yaw }), arc: 0.04 });
    }
    const te = ts0 + 3 * (P.stepMs - 40) + P.stepMs;
    yawK.push([ts0, 0], [te, turn]);
    ev.turn = [Math.round(ts0), Math.round(te)];
    ev.steps.push([Math.round(ts0), Math.round(te)]);
    let hT = te + 250;
    for (let q = 0; q < P.huffs; q++) {
      // the huff: a big breath in (the chest heaves up, the shoulders rise), a sharp breath out (they drop)
      shBoth(hT, hT + 420, 0.055); lean.to(hT, hT + 420, -6); hp.to(hT, hT + 420, -14);
      shBoth(hT + 420, hT + 620, 0.012); lean.to(hT + 420, hT + 620, 3); hp.to(hT + 420, hT + 620, -4);
      ev.huffs.push(Math.round(hT + 420));
      hT += 900 + R() * 120;
    }
    // a last small head shake, then still (the arms stay crossed)
    const sh0 = hT - 250, sh1 = sh0 + 650;
    adds.push((tt) => (tt > sh0 && tt < sh1 ? { hy: 9 * bump(tt, sh0, sh1) * Math.sin(2 * Math.PI * 2.2 * (tt - sh0) / 1000) } : {}));
    ev.shakes.push([Math.round(sh0), Math.round(sh1)]);
    dip.to(tT, tT + 500, 0.01);
    t = sh1 + 300;
  } else if (spec.kind === 'laugh') {
    // ---- laugh ----
    const P = REACT.laugh;
    const hz = rr(P.hz);
    ev.hz = Math.round(hz * 100) / 100;
    const big = !!spec.big;
    const D = P.doubled;
    const dLean = big ? D.bigLean : D.lean, dDip = big ? D.bigDip : D.dip;
    // the bounces: a sum of windows, each with its envelope (from a0 to a1 over [w0, w1])
    const env: { w0: number; w1: number; a0: number; a1: number }[] = [];
    const bounceEnv = (tt: number) => {
      let e = 0;
      for (const w of env) if (tt > w.w0 && tt < w.w1) e = Math.max(e, lerp(w.a0, w.a1, (tt - w.w0) / (w.w1 - w.w0)) * ss((tt - w.w0) / 120) * ss((w.w1 - tt) / 120));
      return e;
    };
    const kB = big ? 1.25 : 1;
    adds.push((tt) => {
      const e = bounceEnv(tt) * kB;
      if (e <= 0) return {};
      const b = Math.sin(2 * Math.PI * hz * tt / 1000);
      return { lean: P.lean * e * b, sh: P.shoulder * e * (0.5 + 0.5 * b), dip: P.dip * e * (0.5 + 0.5 * b), hp: 3 * e * b };
    });
    let u = 200;
    if (spec.point) {
      // the target ahead to the pointing side; the eyes on it, then the point (straight at it), held
      look = V(k * 0.9, 1.25, 2.5);
      lw.to(u, u + 350, 1);
      go(s, u + 150, 'point', 420, pointG(s, 0));
      const pt0 = u + 150 + 420;
      held.push({ object: 'point', kind: 'point', side: s, t0: Math.round(u + 300), t1: 0 });
      const hold = 800 + R() * 300;
      // a first snicker while pointing
      env.push({ w0: pt0 + hold * 0.35, w1: pt0 + hold + 100, a0: 0.25, a1: 0.45 });
      ev.point.push([Math.round(pt0), Math.round(pt0 + hold)]);
      lean.to(u + 150, pt0, 3);
      u = pt0 + hold;
    } else {
      lw.to(0, 200, 0.6);
    }
    // bout 1: the burst, the head tips back (the shoulders up, the trunk back)
    const b1 = big ? 1350 : 1150;
    const tb1 = u;
    lean.to(tb1, tb1 + 260, -8); hp.to(tb1, tb1 + 260, -P.back); shBoth(tb1, tb1 + 200, 0.012); dip.to(tb1, tb1 + 300, 0.01);
    lw.to(tb1, tb1 + 260, spec.point ? 0.35 : 0);
    if (spec.point) {
      // the pointing arm drops to a half point (still at the target), the free hand to the belly
      go(s, tb1 + 100, 'half', 380, pointG(s, 1));
      go(fs, tb1, 'belly', 420, bellyG(fs));
    } else {
      go(fs, tb1, 'belly', 380, bellyG(fs));
      go(s, tb1 + 80, 'belly2', 420, bellyG(s, true));
    }
    env.push({ w0: tb1 + 60, w1: tb1 + b1, a0: 1, a1: 0.65 });
    ev.bouts.push([Math.round(tb1 + 60), Math.round(tb1 + b1)]);
    // bout 2: doubled over, the knees bending, a hand on the belly; the other slaps the thigh (or still half-points)
    const tb2 = tb1 + b1;
    const b2 = big ? 2300 : 1800;
    lean.to(tb2 - 100, tb2 + 380, dLean); dip.to(tb2 - 100, tb2 + 380, dDip); hp.to(tb2 - 100, tb2 + 380, 12); shBoth(tb2, tb2 + 300, 0.006);
    hr.to(tb2, tb2 + 400, k * 6);
    env.push({ w0: tb2 + 40, w1: tb2 + b2, a0: 0.95, a1: 0.45 });
    ev.bouts.push([Math.round(tb2 + 40), Math.round(tb2 + b2)]);
    if (!spec.point) {
      // the slaps: the palm on the front of the thigh above the knee, lifted off and slapped down
      const nS = big ? 3 : 2;
      const slapT: number[] = [];
      const s0 = tb2 + 520;
      for (let q = 0; q < nS; q++) slapT.push(s0 + q * P.slapEvery);
      const liftT = new Track(0.1);
      for (const T of slapT) { liftT.to(T - P.slapEvery * 0.62, T - P.slapEvery * 0.2, 0.14).to(T - P.slapEvery * 0.2, T, 0); ev.slaps.push(Math.round(T)); }
      liftT.to(slapT[slapT.length - 1] + 150, slapT[slapT.length - 1] + 400, 0.02);
      const thighG: GoalFn = (tt, g) => {
        const hip = g.pos[`${s}_hip`], knee = g.pos[`${s}_knee`];
        const H = frameOf(g, 'hips');
        const along = knee.clone().sub(hip).normalize();
        const front = ortho(H.f, along);
        // (as far down the thigh as the arm reaches: the palm ~0.55 m from the shoulder, at most 70% of the way to the knee)
        const shp = g.pos[`${s}_shoulder`];
        const on = (u: number) => hip.clone().lerp(knee, u).addScaledVector(front, 0.07).addScaledVector(H.r, k * 0.03);
        let uu = 0.7;
        while (uu > 0.15 && on(uu).distanceTo(shp) > 0.55) uu -= 0.05;
        const pt = on(uu).addScaledVector(front, liftT.at(tt));
        return fnGoal(s, pt, PALM_PT, along.clone().addScaledVector(H.f, 0.5).addScaledVector(H.r, -k * 0.35), front.clone().negate().addScaledVector(H.r, -k * 0.3), 20);
      };
      go(s, tb2, 'thigh', 380, thighG);
    }
    // bout 3: rising, the head a little back, the bounces dying; the point jabs out again
    const tb3 = tb2 + b2;
    const b3 = 1200;
    lean.to(tb3, tb3 + 500, 4); dip.to(tb3, tb3 + 500, 0.012); hp.to(tb3, tb3 + 500, -8); hr.to(tb3, tb3 + 500, 0);
    env.push({ w0: tb3, w1: tb3 + b3, a0: 0.45, a1: 0.1 });
    ev.bouts.push([Math.round(tb3), Math.round(tb3 + b3)]);
    if (spec.point) {
      go(s, tb3 + 100, 'point', 330, pointG(s, 0), 450);
      lw.to(tb3, tb3 + 250, 0.8);
      ev.point.push([Math.round(tb3 + 430), Math.round(tb3 + 880)]);
      go(s, tb3 + 880, 'rest', 520, restG(s));
      held[0].t1 = Math.round(tb3 + 1100);
    } else go(s, tb3 + 100, 'rest', 520, restG(s));
    // the tear: the free hand's fingertips wipe under the eye (outward), then down; the head tilts into it
    const tt0 = tb3 + b3 - 250;
    const wipe = new Track(0);
    const tearG = (sd: 'l' | 'r'): GoalFn => (tt, g) => {
      const kk = k_(sd), q = g.rot.head, o = g.pos.head;
      const w = wipe.at(tt);
      const f = faceAt(kk * (0.03 + 0.025 * w), 0.088 - 0.006 * w, 0.014);
      const p = f.p.clone().applyQuaternion(q).add(o), n = f.n.clone().applyQuaternion(q);
      const up = V(0, 1, 0).applyQuaternion(q);
      return fnGoal(sd, p, TIPS_PT, ortho(V(-kk, 0, 0).applyQuaternion(q).addScaledVector(up, 0.45), n), n.clone().negate(), 30);
    };
    // (by way of a point in front of the chest: the forearm turns up / down there, not folded against the limit)
    const midG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
      const Cf = frameOf(g, 'chest'), kk = k_(sd);
      return fnGoal(sd, at(Cf, kk * 0.1, 0.02, 0.3), PALM_PT, dir(Cf, -kk * 0.3, 1, 0.2), dir(Cf, -kk * 0.5, 0, -1), 30);
    };
    go(fs, tt0 - 200, 'mid', 260, midG(fs));
    go(fs, tt0 + 60, 'tear', 300, tearG(fs));
    wipe.to(tt0 + 520, tt0 + 900, 1).to(tt0 + 1000, tt0 + 1200, 0.3).to(tt0 + 1200, tt0 + 1450, 1);
    ev.tear = [Math.round(tt0 + 480), Math.round(tt0 + 1450)];
    env.push({ w0: tt0, w1: tt0 + 1100, a0: 0.15, a1: 0 });
    hr.to(tt0, tt0 + 400, kf * 7); hp.to(tt0, tt0 + 400, 6); lean.to(tt0, tt0 + 400, 2);
    go(fs, tt0 + 1500, 'mid', 280, midG(fs));
    go(fs, tt0 + 1780, 'rest', 450, restG(fs));
    // the exhale: the shoulders drop, a small head shake, upright
    const te = tt0 + 1650;
    shBoth(te, te + 400, 0); hr.to(te, te + 400, 0); hp.to(te, te + 500, 0); lean.to(te, te + 500, 0); dip.to(te, te + 500, 0.004);
    adds.push((tt) => (tt > te && tt < te + 900 ? { hy: 7 * bump(tt, te, te + 900) * Math.sin(2 * Math.PI * 1.7 * (tt - te) / 1000) } : {}));
    t = te + 750;
  } else if (spec.kind === 'panic') {
    // ---- panic (docs/emote.md) ----
    const P = EMOTE.panic;
    const turn0 = R() < 0.5 ? 1 : -1;
    const vRun = rr(P.speed);
    const radius = [rr(P.radius), rr(P.radius), rr(P.radius)];
    const runs = P.run.map((x) => rr(x));
    const turnDeg = [rr(P.turnDeg), rr(P.turnDeg)];
    const vT = new Track(0), kT = new Track(turn0 / radius[0]);
    lw.to(0, 200, 0);
    // the alarm: the shoulders up, the head jerks back, both hands to the head
    const tA = 180;
    shBoth(tA, tA + 160, P.shoulder);
    hp.to(tA, tA + 160, -10); lean.to(tA, tA + 160, -4);
    go('l', tA, 'raise', 270, raiseG('l'));
    go('r', tA + 40, 'raise', 270, raiseG('r'));
    go('l', tA + 270, '^clutch', 300, clutchG('l'));
    go('r', tA + 310, '^clutch', 300, clutchG('r'));
    const tRun0 = tA + P.alarm;
    hp.to(tRun0 - 200, tRun0 + 300, 4); lean.to(tRun0 - 200, tRun0 + 400, 7);
    shBoth(tRun0, tRun0 + 400, P.shoulder * 0.7);
    // three runs on circles joined by two reversals (slow, a hairpin the other way, the circle the other way)
    vT.to(tRun0, tRun0 + P.accel, vRun);
    const starts = [tRun0];
    const rev: [number, number][] = [];
    let u = tRun0 + runs[0];
    let sense = turn0;
    for (let q = 0; q < 2; q++) {
      vT.to(u - 200, u + 250, P.turnV);
      kT.to(u - 150, u + 200, -sense * P.turnK);
      const hold = Math.max(150, (turnDeg[q] * DEG) / (P.turnK * P.turnV) * 1000 - 350);
      const ue = u + 200 + hold;
      kT.to(ue, ue + 250, -sense / radius[q + 1]);
      vT.to(ue - 50, ue + 550, vRun);
      rev.push([Math.round(u - 200), Math.round(ue + 250)]);
      sense = -sense;
      starts.push(ue + 250);
      u = ue + 250 + runs[q + 1];
    }
    // the stop
    vT.to(u, u + P.decel, 0);
    const tEnd = u + P.decel, tStop = tEnd - 120;
    // arms: the hands on the head, flailing up by the head on the runs, back on the head through the reversals
    const flailG = (sd: 'l' | 'r', t0: number): GoalFn => (tt, g) => {
      const Cf = frameOf(g, 'chest'), kk = k_(sd);
      const w = 2 * Math.PI * P.flailHz * (tt - t0) / 1000 + (sd === 'l' ? 0 : Math.PI * 0.8);
      const a = ss((tt - t0) / 300);
      const pt = at(Cf, kk * (0.27 + 0.05 * a * Math.sin(w * 0.5 + 1)), 0.44 + 0.1 * a * Math.sin(w), 0.13 + 0.08 * a * Math.cos(w));
      return fnGoal(sd, pt, PALM_PT, dir(Cf, kk * 0.25, 1, 0.25 * Math.cos(w)), dir(Cf, -kk * 0.3, 0, 1), -20);
    };
    for (let q = 0; q < 2; q++) {
      const a = starts[q] + 220;
      go('l', a, '!flail', 320, flailG('l', a + 320));
      go('r', a + 30, '!flail', 320, flailG('r', a + 350));
      go('l', rev[q][0] - 100, '^clutch', 300, clutchG('l'));
      go('r', rev[q][0] - 60, '^clutch', 300, clutchG('r'));
    }
    // (the last run with the hands on the head)
    // wild looks: the head snaps one way and the other
    {
      let tl = tA + 260, sg = R() < 0.5 ? 1 : -1;
      while (tl < tEnd - 300) {
        const y = sg * rr(P.look);
        hy.to(tl, tl + 140, y); hr.to(tl, tl + 160, -sg * 5);
        ev.looks.push(Math.round(tl + 140));
        sg = -sg;
        tl += rr(P.lookMs);
      }
      hy.to(tl, tl + 300, 0); hr.to(tl, tl + 300, 0);
    }
    runPlan = planRun(C, s, vT, kT, tRun0, tStop, tEnd);
    ev.air.push(...runPlan.air);
    // (the moving support from the weight shift before the first step to the closing step's landing)
    ev.run = [Math.round(tRun0 - 250), Math.round(Math.max(tEnd, (runPlan.touch[runPlan.touch.length - 1]?.t ?? 0) + 150))];
    ev.reversals = rev;
    ev.fast = [[Math.round(tRun0), Math.round(tEnd)]];
    // bent over, the hands on the knees, panting
    const K = P.knees;
    const tK = tEnd - 250;
    lean.to(tK, tK + 520, K.lean); dip.to(tK, tK + 520, K.dip); shz.to(tK, tK + 520, -K.back); hp.to(tK, tK + 520, K.head);
    shBoth(tK, tK + 400, 0.012);
    go('l', tK - 420, 'raise', 260, raiseG('l'));
    go('r', tK - 390, 'raise', 260, raiseG('r'));
    go('l', tK - 160, 'low', 300, halfG('l'));
    go('r', tK - 130, 'low', 300, halfG('r'));
    go('l', tK + 140, 'knee', 360, kneeG('l'));
    go('r', tK + 170, 'knee', 360, kneeG('r'));
    const p0 = tK + 500, p1 = p0 + P.pant.ms;
    adds.push((tt) => {
      if (tt <= p0 || tt >= p1) return {};
      const e = ss((tt - p0) / 250) * ss((p1 - tt) / 300);
      const b = Math.sin(2 * Math.PI * P.pant.hz * (tt - p0) / 1000);
      return { sh: P.pant.sh * e * (0.5 + 0.5 * b), lean: -1.6 * e * b, dip: 0.004 * e * (0.5 - 0.5 * b), hp: -2 * e * b };
    });
    ev.knees = [Math.round(tK + 480), Math.round(p1 + 300)];
    ev.breaths.push(...Array.from({ length: Math.floor(P.pant.ms * P.pant.hz / 1000) }, (_, q) => Math.round(p0 + (q + 0.25) * 1000 / P.pant.hz)));
    // a last look up and round
    const tq = p1 - 700;
    hy.to(tq, tq + 180, -turn0 * 28).to(tq + 420, tq + 650, 0);
    hp.to(tq, tq + 180, K.head - 14).to(tq + 420, tq + 650, K.head);
    t = p1 + 300;
  } else if (spec.kind === 'cry') {
    // ---- cry (docs/emote.md) ----
    const P = EMOTE.cry;
    const sud = !!spec.sudden, heavy = !!spec.sob;
    const hz = rr(P.hz);
    ev.hz = Math.round(hz * 100) / 100;
    lw.to(0, 200, 0);
    const t1 = sud ? 160 : 260, d1 = sud ? 420 : 900;
    if (sud) { shBoth(t1, t1 + 140, 0.03); hp.to(t1, t1 + 140, -6); shBoth(t1 + 140, t1 + 420, 0); }
    // the slump: the trunk forward, the head bowed, the knees soft; the heels of both hands to the eyes
    const ts = t1 + (sud ? 140 : 0);
    lean.to(ts, t1 + d1, P.lean); hp.to(ts, t1 + d1, P.bow); dip.to(ts, t1 + d1, P.dip);
    // (up by way of a point in front of the chest: straight from the side the forearm would turn over)
    go(s, t1 + (sud ? 40 : 200), 'mid', sud ? 230 : 380, midG(s));
    go(s, t1 + (sud ? 270 : 580), '^eyes', sud ? 260 : 380, eyesG(s));
    go(fs, t1 + (sud ? 90 : 340), 'mid', sud ? 240 : 380, midG(fs));
    go(fs, t1 + (sud ? 330 : 720), '^eyes', sud ? 270 : 380, eyesG(fs));
    ev.eyes.push([Math.round(t1 + (sud ? 420 : 900)), 0]);
    // the sobs: windows, each with its envelope
    const env: { w0: number; w1: number; a0: number; a1: number }[] = [];
    const sobAt = (tt: number) => { let e = 0; for (const w of env) if (tt > w.w0 && tt < w.w1) e = Math.max(e, lerp(w.a0, w.a1, (tt - w.w0) / (w.w1 - w.w0)) * ss((tt - w.w0) / 200) * ss((w.w1 - tt) / 200)); return e; };
    const tS0 = t1 + (sud ? 260 : 600);
    const amp = heavy ? P.sobSh : P.sh;
    adds.push((tt) => {
      const e = sobAt(tt);
      if (e <= 0) return {};
      const ph = hz * (tt - tS0) / 1000, u = ph - Math.floor(ph);
      // the in-breath hitched (a gasp in steps), the out-breath shuddering forward
      const g = u < 0.32 ? ss(u / 0.32) + 0.1 * Math.sin((2 * Math.PI * u) / 0.1067) : u < 0.87 ? 1 - ss((u - 0.32) / 0.55) : 0;
      const conv = bump(u, 0.3, 0.75);
      return { sh: amp * e * g, lean: e * (P.shudder * conv - 0.8 * g), hp: e * (2.5 * conv - 1.5 * g), dip: 0.006 * e * conv };
    });
    const sobs = (w0: number, w1: number) => { for (let q = Math.ceil((w0 - tS0) * hz / 1000); ; q++) { const T = tS0 + (q + 0.32) * 1000 / hz; if (T > w1 - 150) break; if (T > w0 + 150) ev.sobs.push(Math.round(T)); } };
    const sobE = tS0 + 2400;
    env.push({ w0: tS0, w1: sobE, a0: sud ? 1.3 : 0.85, a1: 1 });
    sobs(tS0, sobE);
    // the sniffs (a quick in-breath through the nose: the head and the shoulders up, a slow release)
    const sniffAt = (T: number) => { ev.sniffs.push(Math.round(T + 120)); adds.push((tt) => { if (tt <= T || tt >= T + 420) return {}; const b = tt < T + 120 ? ss((tt - T) / 120) : 1 - ss((tt - T - 120) / 300); return { hp: -6 * b, sh: 0.012 * b, lean: -1.2 * b }; }); };
    // the wipes: the knuckles under each eye, outward, twice (lifted off on the way back), the head tilting into it
    const wipeOn = (sd: 'l' | 'r', tw: number): number => {
      const wv = new Track(0), off = new Track(0);
      const kk = k_(sd);
      go(sd, tw, '^wipe', 380, wipeG(sd, wv, off));
      let x = tw + 420;
      hr.to(tw, tw + 400, -kk * 5);
      for (let q = 0; q < 2; q++) {
        wv.to(x, x + P.stroke, 1);
        off.to(x + P.stroke, x + P.stroke + 110, 0.018);
        wv.to(x + P.stroke + 20, x + P.stroke + 260, 0.1);
        off.to(x + P.stroke + 150, x + P.stroke + 260, 0);
        ev.wipes.push([Math.round(x), Math.round(x + P.stroke)]);
        x += P.stroke + 260;
      }
      hr.to(x - 200, x + 200, 0);
      return x;
    };
    const tW1 = sobE - 400;
    env.push({ w0: tW1 - 100, w1: tW1 + 2800, a0: 0.6, a1: 0.45 });
    sobs(tW1 - 100, tW1 + 2800);
    const e1 = wipeOn(s, tW1);
    go(s, e1 + 40, 'mid', 320, midG(s));
    go(s, e1 + 360, 'rest', 480, restG(s));
    sniffAt(e1 + 120);
    const tW2 = e1 - 140;
    ev.eyes[0][1] = Math.round(tW2);
    const e2 = wipeOn(fs, tW2);
    go(fs, e2 + 40, 'mid', 320, midG(fs));
    go(fs, e2 + 360, 'rest', 480, restG(fs));
    sniffAt(e2 + 140);
    // the shaky breath: three hitches in, a long breath out (the trunk lifting, then sinking deeper); a wobble
    const tB = e2 + 560;
    shBoth(tB, tB + 220, 0.012); shBoth(tB + 300, tB + 520, 0.022); shBoth(tB + 600, tB + 820, 0.032); shBoth(tB + 950, tB + 1700, 0);
    lean.to(tB, tB + 820, P.lean - 5).to(tB + 950, tB + 1700, P.lean + 4);
    hp.to(tB, tB + 820, P.bow - 12).to(tB + 950, tB + 1700, P.bow + 4);
    ev.breaths.push(Math.round(tB + 820));
    go(s, tB, 'chest', 520, chestG(s));
    const wb0 = tB - 400;
    // the last sobs into the lead hand back at the eyes
    const tL = tB + 1500;
    go(s, tL - 250, 'mid', 300, midG(s));
    go(s, tL + 50, '^eyes', 420, eyesG(s));
    ev.eyes.push([Math.round(tL + 470), 0]);
    env.push({ w0: tL + 200, w1: tL + 1500, a0: 0.85, a1: 0.35 });
    sobs(tL + 200, tL + 1500);
    const tEnd = tL + 1650;
    ev.eyes[1][1] = Math.round(tEnd);
    adds.push((tt) => (tt > wb0 && tt < tEnd ? { roll: 2.4 * bump(tt, wb0, tEnd) * Math.sin(2 * Math.PI * 0.55 * (tt - wb0) / 1000), hr: 2.5 * bump(tt, wb0, tEnd) * Math.sin(2 * Math.PI * 0.55 * (tt - wb0) / 1000 + 0.6) } : {}));
    t = tEnd + 150;
  } else if (spec.kind === 'sneeze') {
    // ---- sneeze (docs/emote.md) ----
    const P = EMOTE.sneeze;
    const big = !!spec.big, elb = !!spec.elbow;
    lw.to(0, 200, 0);
    // the tickle: the head twitches, the lead hand's knuckle rubs under the nose
    const tk = 300;
    adds.push((tt) => (tt > tk && tt < tk + 420 ? { hy: 4 * bump(tt, tk, tk + 420) * Math.sin(2 * Math.PI * 5 * (tt - tk) / 1000), hp: -3 * bump(tt, tk, tk + 420) } : {}));
    const rub = new Track(0);
    go(s, tk, 'ready', 330, readyG(s));
    go(s, tk + 330, '^rub', 250, rubG(s, rub));
    const r0 = tk + 620;
    rub.to(r0, r0 + 150, 1).to(r0 + 150, r0 + 300, 0).to(r0 + 300, r0 + 450, 1).to(r0 + 450, r0 + 600, 0.3);
    ev.rubs.push([Math.round(r0), Math.round(r0 + 600)]);
    // the wind-up: hitched in-breaths (the head back, the chest up, the shoulders up), each a stall after it
    let u = r0 + 650;
    go(s, u - 50, elb ? 'eready' : 'ready', 420, elb ? elbowReadyG(s) : readyG(s));
    const n = big ? 3 : 2;
    const back1 = big ? P.bigBack : P.back[1];
    for (let q = 0; q < n; q++) {
      const d = rr(P.hitch);
      const b = lerp(P.back[0], back1, q / Math.max(1, n - 1));
      hp.to(u, u + d, -b); lean.to(u, u + d, -P.chest * (q + 1)); shBoth(u, u + d, P.sh * (q + 1)); dip.to(u, u + d, -0.004 * (q + 1));
      ev.hitches.push(Math.round(u + d));
      u += d + (q < n - 1 ? rr(P.stall) : 0);
    }
    // the hang at the top, then the snap: the head and the trunk forward, the knees giving, into the hand / the elbow
    u += P.hang;
    const sn = P.snap;
    hp.to(u, u + sn, big ? P.bigHead : P.head); lean.to(u, u + sn, big ? P.bigLean : P.lean); dip.to(u, u + sn, big ? P.bigDip : P.dip); shBoth(u, u + 90, 0.004);
    // (into the elbow: the face square to the front and tilted down onto the lead arm's crook)
    if (elb) { hy.to(u - 120, u + sn, 0); hr.to(u - 120, u + sn, k * P.elbowTilt); }
    ev.snap = [Math.round(u), Math.round(u + sn)];
    snapT.t = u + sn;
    if (elb) go(s, u - 330, '!elbow', 390, elbowG(s));
    else go(s, u - 230, '^cover', 280, coverG(s));
    const tR = u + sn;
    ev.cover = [Math.round(u + (elb ? 60 : 50)), Math.round(tR + 430)];
    // the recoil (back up a little, the shoulders' after-shudder)
    lean.to(tR + 30, tR + 450, 5); hp.to(tR + 30, tR + 450, 8); dip.to(tR + 30, tR + 500, 0.012); shBoth(tR + 30, tR + 260, 0.014); shBoth(tR + 260, tR + 700, 0.003);
    if (elb) hr.to(tR + 200, tR + 600, 0);
    // (out of the elbow the way it went in, the elbow's swivel unwound before the hand comes down)
    if (elb) { go(s, tR + 430, 'eready', 380, elbowReadyG(s)); go(s, tR + 810, 'half', 380, halfG(s)); }
    else go(s, tR + 430, 'ready', 400, readyG(s));
    // a sniff, a head shake, a rub under the nose, upright
    const sniff = (T: number) => { ev.sniffs.push(Math.round(T + 120)); adds.push((tt) => { if (tt <= T || tt >= T + 420) return {}; const b = tt < T + 120 ? ss((tt - T) / 120) : 1 - ss((tt - T - 120) / 300); return { hp: -5 * b, sh: 0.01 * b, lean: -1 * b }; }); };
    sniff(tR + 750);
    if (big) sniff(tR + 1150);
    const s0 = tR + (big ? 1550 : 1200), s1 = s0 + 650;
    adds.push((tt) => (tt > s0 && tt < s1 ? { hy: P.shake * bump(tt, s0, s1) * Math.sin(2 * Math.PI * P.shakeHz * (tt - s0) / 1000), hr: 3 * bump(tt, s0, s1) * Math.sin(2 * Math.PI * P.shakeHz * 0.5 * (tt - s0) / 1000) } : {}));
    ev.shakes.push([Math.round(s0), Math.round(s1)]);
    const rub2 = new Track(0);
    const r1 = s1 + 50;
    go(s, r1 - 640, 'ready', 300, readyG(s));
    go(s, r1 - 340, '^rub', 300, rubG(s, rub2));
    rub2.to(r1, r1 + 160, 1).to(r1 + 160, r1 + 320, 0.2);
    ev.rubs.push([Math.round(r1), Math.round(r1 + 320)]);
    go(s, r1 + 380, 'half', 320, halfG(s));
    go(s, r1 + 700, 'rest', 480, restG(s));
    lean.to(r1, r1 + 700, 0); hp.to(r1, r1 + 700, 2); dip.to(r1, r1 + 700, 0.004); shBoth(r1, r1 + 500, 0);
    t = r1 + 1250;
  }

  // ---------- frames ----------
  const total = Math.round(Math.max(t, 1500));
  for (const sd of ['l', 'r'] as const) holdTo(sd, total + 50);
  const keys: ReactKey[] = [];
  const errs: number[] = [], pens: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  yawK.sort((a, b) => a[0] - b[0]);
  const yawAt = (tt: number) => { let v = yawK[0][1]; for (let i = 1; i < yawK.length; i++) { const [ta, va] = yawK[i - 1], [tb, vb] = yawK[i]; if (tt <= ta) break; v = tt >= tb ? vb : va + (vb - va) * ss((tt - ta) / Math.max(1, tb - ta)); } return v; };
  // the feet: their spots (steps: smoothstep, an arc), the lift / pitch tracks and the flights on top
  const init = { l: { x: C.foot.l.x, z: C.foot.l.z, yaw: 0 }, r: { x: C.foot.r.x, z: C.foot.r.z, yaw: 0 } };
  const by = { l: steps.filter((x) => x.s === 'l').sort((a, b) => a.t0 - b.t0), r: steps.filter((x) => x.s === 'r').sort((a, b) => a.t0 - b.t0) };
  const airAt = (tt: number) => { let h = 0; for (const f of flights) if (tt > f.a && tt < f.b) { const u = (tt - f.a) / (f.b - f.a); h = Math.max(h, 4 * f.h * u * (1 - u)); } return h; };
  const footAt = (sd: 'l' | 'r', tt: number): { spot: { x: number; z: number; yaw: number }; plant: LegPlant } => {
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
    return { spot: c, plant: { kind: 'plant', x: c.x, z: c.z, pitch: fpitch[sd].at(tt) + (arc > 0 ? 6 * arc / 0.05 : 0), yaw: c.yaw, lift: lift[sd].at(tt) + arc + airAt(tt) } };
  };
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const toLocal = (root: Root, p: Vector3) => yawV(-root.yaw, V(p.x - root.x, 0, p.z - root.z)).setY(p.y - root.y);
  /** The body at tt (the arms at rest; the head aimed and offset) and the additive layer. */
  const bodyAt = (tt: number): { j: JointPose; root: Root; A: Add } => {
    const A: Add = {};
    for (const f of adds) { const a = f(tt); for (const key of Object.keys(a) as (keyof Add)[]) A[key] = (A[key] ?? 0) + (a[key] ?? 0); }
    let F: DFrame, yaw: number;
    if (runPlan) {
      // the panic's run: the pelvis on its path, the feet on their footfalls; the lean into the turn and forward with the speed
      const rp = runPlan.at(tt);
      yaw = rp.yaw;
      const sh = yawV(yaw, V(shx.at(tt), 0, shz.at(tt)));
      const bank = Math.max(-14, Math.min(14, (Math.atan((rp.v * rp.v * rp.kappa) / 9.81) / DEG) * 0.6));
      F = { px: rp.px + sh.x, pz: rp.pz + sh.z, hy: C.hyStand - rp.drop - dip.at(tt) - (A.dip ?? 0), yaw, lean: lean.at(tt) + (A.lean ?? 0) + 5 * Math.min(rp.v, 2.5) / 2.5, roll: roll.at(tt) + (A.roll ?? 0) - bank, twist: twist.at(tt) + (A.twist ?? 0), legs: rp.legs, arms: { l: REST, r: REST } };
    } else {
      yaw = yawAt(tt);
      const fl = footAt('l', tt), fr = footAt('r', tt);
      // the pelvis over the feet's centre (the rest stance's offsets turned with each foot), shifted
      const cl = yawV(fl.spot.yaw, V(C.foot.l.x, 0, C.foot.l.z)), cr = yawV(fr.spot.yaw, V(C.foot.r.x, 0, C.foot.r.z));
      const cx = (fl.spot.x - cl.x + fr.spot.x - cr.x) / 2, cz = (fl.spot.z - cl.z + fr.spot.z - cr.z) / 2;
      const sh = yawV(yaw, V(shx.at(tt), 0, shz.at(tt)));
      F = { px: cx + sh.x, pz: cz + sh.z, hy: C.hyStand - dip.at(tt) - (A.dip ?? 0) + airAt(tt), yaw, lean: lean.at(tt) + (A.lean ?? 0), roll: roll.at(tt) + (A.roll ?? 0), twist: twist.at(tt) + (A.twist ?? 0), legs: { l: fl.plant, r: fr.plant }, arms: { l: REST, r: REST } };
    }
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    const lp = yawV(yaw, V(look.x, 0, look.z));
    tgtW.set(F.px + lp.x, look.y, F.pz + lp.z);
    const lwt = lw.at(tt);
    if (lwt > 0.001) {
      const a = aimHead(j, toLocal(root, tgtW));
      j.neck = slerpEuler(j.neck, a.neck, lwt);
      j.head = slerpEuler(j.head, a.head, lwt);
    }
    addHead(j, { pitch: hp.at(tt) + (A.hp ?? 0), yaw: hy.at(tt) + (A.hy ?? 0), roll: hr.at(tt) + (A.hr ?? 0) });
    return { j, root, A };
  };
  bodyRef.at = bodyAt;
  /** A hand on the face ('^' holds, docs/emote.md): the elbow's swivel that keeps the hand and the forearm out of the head (bestGrip's own cost does not see the head). */
  const faceGrip = (j: JointPose, rootL: Root, goal: Goal): Grip => {
    let best = { sw: goal.sw, v: Infinity };
    for (let sw = -140; sw <= 120; sw += 20) {
      const r = solveGoal(j, rootL, { ...goal, sw });
      const gg = fkFull({ ...j, ...r.arm } as JointPose, rootL);
      const e = gg.pos[`${goal.side}_elbow`], sh = gg.pos[`${goal.side}_shoulder`];
      const v = r.err * 80 + Math.max(0, handInHead(gg, goal.side) + 0.004) * 120 + Math.max(0, e.y - sh.y) * 2 + Math.abs(sw - 20) / 400;
      if (v < best.v) best = { sw, v };
    }
    return { roll: 0, sw: best.sw, tilt: 0, az: 0 };
  };
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const { j, root, A } = bodyAt(tt);
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of [s, fs] as const) {
      if (sd === fs) g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        // (a '!' hold sets its own swivel per frame: no searched grip)
        if (name.startsWith('!')) return goal;
        const key = `${sd}:${name.includes('@') ? name.split('@')[1] : name}`;
        let c = grips.get(key);
        if (!c) { c = name.startsWith('^') ? faceGrip(j, rootL, loc(goal)) : bestGrip(j, rootL, loc(goal)); grips.set(key, c); }
        return gripped(goal, c);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal), moving = at0.moving;
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (sd === s && !moving) e = Math.round(r.err * 10000) / 10000;
    }
    let out = j;
    if (tt < REACT.blendIn) {
      out = { ...j } as JointPose;
      const w = ss(tt / REACT.blendIn);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    const sl = Math.max(0, shL.at(tt) + (A.sh ?? 0)), sr = Math.max(0, shR.at(tt) + (A.sh ?? 0));
    keys.push({ tMs: Math.round(tt), joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold', ...(sl > 0.0005 || sr > 0.0005 ? { shoulders: [Math.round(sl * 1e4) / 1e4, Math.round(sr * 1e4) / 1e4] as [number, number] } : {}) });
    errs.push(e);
    pens.push(Math.round(Math.max(handInHead(fkFull(out, root), 'l'), handInHead(fkFull(out, root), 'r')) * 10000) / 10000);
  }
  // an arm whose solution flips between two frames (a bone turning round while the hand barely moves: the shoulder near
  // its gimbal, the elbow at its limit) is eased across the flip: its joints slerped over the frames around it
  for (const sd of ['l', 'r'] as const) {
    const pos = keys.map((key) => { const g = fkFull(key.joints, key.root); return { s: g.pos[`${sd}_shoulder`].clone(), e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() }; });
    for (let i = 1; i < keys.length; i++) {
      const a0 = pos[i - 1], a1 = pos[i];
      const up = a1.e.clone().sub(a1.s).angleTo(a0.e.clone().sub(a0.s)) / DEG, fo = a1.w.clone().sub(a1.e).angleTo(a0.w.clone().sub(a0.e)) / DEG;
      if (Math.max(up, fo) < 26 || a1.w.distanceTo(a0.w) > 0.07) continue;
      const a = Math.max(0, i - 4), z = Math.min(keys.length - 1, i + 3);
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
  return { keys, durationMs: total, beatMs, held, events: ev, err: errs, pen: pens };
}

/** A staged reaction of the clip (clip.react, compile.ts; absolute ms): its window, kind, leading hand and events; dyn: it hops / stamps / steps (the judge's moving support), air: the hop's flight. */
export interface ClipReact {
  kind: ReactKind; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  point?: boolean; big?: boolean;
  stim?: number; flinch?: [number, number]; steps?: [number, number][]; chest?: [number, number]; breaths?: number[]; looks?: number[];
  pounds?: number[]; stamps?: number[]; shakes?: [number, number][]; flail?: [number, number]; turn?: [number, number]; huffs?: number[];
  points?: [number, number][]; bouts?: [number, number][]; hz?: number; slaps?: number[]; tear?: [number, number];
  /** docs/emote.md. panic: the run and its reversals; dynSpan: the only span that is a moving support (the run: the
   *  stance on the knees after it is judged for balance); fast: the run's span, where the swing feet move as fast as a
   *  run's (the judge's staged-swing limits); knees: the hands on the knees. A cry or a sneeze stands (dyn false). */
  sudden?: boolean; sob?: boolean; elbow?: boolean;
  run?: [number, number]; reversals?: [number, number][]; dynSpan?: [number, number]; fast?: [number, number][]; knees?: [number, number];
  sobs?: number[]; eyes?: [number, number][]; wipes?: [number, number][]; sniffs?: number[];
  hitches?: number[]; snap?: [number, number]; cover?: [number, number]; rubs?: [number, number][];
}
