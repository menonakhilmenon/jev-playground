// Beat effort (docs/gen-bench.md "Action timing"): how strong and sudden a beat's action is, graded 0..1, from what the
// generic path already knows: the script beat's words (action, intent, the body directions, the secondary note), its
// accent, the Decisions tempo and the character's energy. No new vocabulary reaches the decision model; this only reads.
//
//   e >= EFFORT_STRIKE with a striking verb (strike, punch, chop, swat, stomp, ...) or sudden words: role 'strike'. The
//   beat before a strike whose words load it (raise, chamber, cock, draw back, wind up) is its 'load'; the beat after it
//   whose words recover from it (recover, return, reset, lower, settle) is its 'recover'. Everything else is 'plain'.
import type { BeatDecision, SequenceDecision } from './types.js';

export type EffortRole = 'strike' | 'load' | 'recover' | 'plain';
export interface BeatEffort { e: number; role: EffortRole; limb: 'arm' | 'leg'; verb?: string; combat?: boolean }

/** Striking verbs and their weight (stems; matched at a word start). */
const STRIKE_VERBS: [RegExp, number, 'arm' | 'leg'][] = [
  [/\b(strike|strikes|striking|punch|punches|punching|punched|jab|jabs|jabbing|uppercut|uppercuts|chop|chops|chopping|karate|smash|smashes|smashing|slam|slams|slamming|bash|bashes|pound|pounds|pounding|hammer|hammers|hammering|thump|thumps|smack|smacks|slap|slaps|slapping|swat|swats|swatting|stab|stabs|stabbing|knock|knocks|hit|hits|hitting|whack|whacks|bang|bangs|banging|spike|spikes)\b/i, 0.45, 'arm'],
  [/\b(stomp|stomps|stomping|kick|kicks|kicking)\b/i, 0.45, 'leg'],
  [/\b(thrust|thrusts|thrusting|shove|shoves|whip|whips|snap|snaps|flick|flicks|fling|flings|hurl|hurls|clap|claps)\b/i, 0.3, 'arm'],
];
/** Not a strike: "strikes a pose", "ready to strike". */
const NOT_STRIKE = /\bstrikes? (a|an|the|his|her|their)\b[^,.;]*\b(pose|stance|flex|silhouette|position)\b|\b(ready|about|preparing|poised|prepares?) to (strike|punch|hit|kick|swat)\b/i;
/** Fighting strikes: real ones are thrown from a wide, staggered stance (docs/gen-bench.md "Action timing"). */
const COMBAT = /\b(strike|strikes|striking|punch|punches|punching|jab|jabs|uppercut|uppercuts|chop|chops|karate|hit|hits|kick|kicks|box|boxes|boxing|spar|spars|fight|fights)\b/i;
const SUDDEN = /\b(sharp|abrupt|quick|fast|explosive|forceful|powerful|hard|crisp|decisive|fierce|violent|sudden|burst|snap|strong|vigorous|drives?|driving|fiercely|firmly)\w*/gi;
const LIGHT = /\b(gentl|soft|slow|smooth|gradual|lazi|lazy|calm|drift|float|sway|glid|eas(e|es|ing)\b|relax|settl|linger|tender|delicat|careful|shy|timid|sleep|tired|dream|grace|flow|languid|lightly|loose|limp)\w*/gi;
const LOAD = /\b(rais\w*|chamber\w*|draws? back|pulls? back|cocks?|cocking|winds? up|winding up|loads?|loading|coils?|coiling|rears? back|lifts?|ready)\b/i;
const RECOVER = /\b(recover\w*|return\w*|reset\w*|retract\w*|lower\w*|relax\w*|settl\w*|back to|back into|rest|withdraw\w*|resum\w*)\b/i;

export const EFFORT_STRIKE = 0.6;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const countOf = (re: RegExp, s: string) => (s.match(re) ?? []).length;

/** One beat's effort score and the verb that set it (before the neighbour roles). */
export function beatEffortScore(d: SequenceDecision, beat: BeatDecision): { e: number; verb?: string; limb: 'arm' | 'leg'; combat: boolean; sudden: number; strikeVerb: boolean; recoverWords: boolean; loadWords: boolean } {
  const sb = d.plan?.script?.beats[beat.beatIndex];
  const phrase = d.plan?.beats.find((x) => x.index === beat.beatIndex)?.phrase ?? '';
  const action = sb?.action ?? phrase;
  const detail = sb ? `${sb.intent} ${sb.secondary} ${sb.body?.left_arm ?? ''} ${sb.body?.right_arm ?? ''} ${sb.body?.legs ?? ''}` : '';
  let e = 0.3, verb: string | undefined, limb: 'arm' | 'leg' = 'arm', strikeVerb = false;
  for (const [re, w, l] of STRIKE_VERBS) {
    const m = NOT_STRIKE.test(action) ? null : action.match(re);
    if (m) { e += w; verb = m[1].toLowerCase(); limb = l; strikeVerb = w >= 0.45 || /thrust|shove|whip|flick|fling|hurl/.test(verb); break; }
  }
  const combat = COMBAT.test(action) || COMBAT.test(d.prompt ?? '');
  const sudden = Math.min(2, countOf(SUDDEN, action) + 0.5 * countOf(SUDDEN, detail));
  const light = Math.min(2, countOf(LIGHT, action) + 0.5 * countOf(LIGHT, detail));
  e += 0.12 * sudden - 0.15 * light;
  if (sb?.accent === 'snappy') e += 0.12; else if (sb?.accent === 'soft') e -= 0.05;
  if (beat.tempo === 'snappy') e += 0.06; else if (beat.tempo === 'slow') e -= 0.15;
  const en = d.plan?.script?.character?.energy;
  if (typeof en === 'number' && Number.isFinite(en)) e += 0.2 * (en - 0.5);
  return { e: clamp01(e), verb, limb, combat, sudden, strikeVerb, recoverWords: RECOVER.test(action), loadWords: LOAD.test(action) };
}

/** Effort and role of every beat of a decision, by beatIndex (neighbours in beatIndex order). */
export function beatEfforts(d: SequenceDecision): Map<number, BeatEffort> {
  const bs = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const sc = bs.map((b) => beatEffortScore(d, b));
  const strike = sc.map((s) => s.e >= EFFORT_STRIKE && !s.recoverWords && (s.strikeVerb || (s.sudden >= 1 && s.verb !== undefined)));
  return new Map(sc.map((s, i): [number, BeatEffort] => [bs[i].beatIndex, ((): BeatEffort => {
    if (strike[i]) return { e: s.e, role: 'strike', limb: s.limb, ...(s.verb ? { verb: s.verb } : {}), ...(s.combat ? { combat: true } : {}) };
    if (i + 1 < sc.length && strike[i + 1] && s.loadWords && !s.recoverWords) return { e: Math.min(s.e, 0.55), role: 'load', limb: sc[i + 1].limb };
    if (i > 0 && strike[i - 1] && s.recoverWords) return { e: Math.min(s.e, 0.4), role: 'recover', limb: sc[i - 1].limb };
    return { e: s.e, role: 'plain', limb: s.limb };
  })()]));
}
