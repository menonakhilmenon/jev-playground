// Humanoid "director": prompt -> BeatPlan (planner) -> SequenceDecision (Decisions API / LLM / rules, via router).
//
// Design notes
// - One Decisions API request per sequence (mode 'single'): 9 choice questions per beat named b{i}__{slot}
//   (slot = head|spine|left_arm|right_arm|legs|root|tempo|easing|hold), i = 0-based Beat.index. 6 beats = 54 questions.
// - Tempo is a CHOICE question over snappy|normal|slow, not a score: the answer is the label directly, its confidence is
//   comparable with the other choice slots (beat confidence = min over all 9), and the order is fixed like the rest.
// - Option order is canonical and independent of library order: per part the resting pose first, then alphabetical;
//   root/tempo/easing/hold follow the constant order in ../types.ts.
// - Missing or invalid answers fall back to the rules baseline for that slot with confidence 0, so the router escalates.
// - Body-part mask (mask.ts): per beat also 5 predicates b{i}__moves_{part} + a b{i}__hand choice (none|right|left|both),
//   so 15 questions per beat (6 beats = 90). System 0 consistency rules turn them into BeatDecision.active/hand; the
//   engine holds inactive parts at their previous pose. Mask answers never count toward confidence/escalation.
//   LLM and rules directors fill the same fields. HumanoidDecisionsOptions.mask = false restores the 9-question set.
// - Planner 'script' (script.ts, script-decide.ts): an LLM ScriptWriter writes an animator's acting script (per beat:
//   action, intent, seconds, a direction per body part or "hold", lead part, hand, anticipation/accent, returnToRest).
//   BeatPlan.script carries it; the Decisions request then puts each part's direction into that part's pose question,
//   adds b{i}__lead / b{i}__cycles choices and b{i}__stageable / b{i}__matches_prompt validation predicates
//   (13 questions per beat, 78 for 6), derives the mask from "hold" directions, and ScriptDirector repairs failing
//   beats with one writer call + one re-decide. System 0 uses the script's seconds (clamped), returnToRest and lead.
// - Personality pass (personality-decide.ts, ../personality/, docs/personality.md): on the script path the writer casts
//   a character (character.archetype + adjectives; the user's personality text if given) and the SAME Decisions request
//   adds 9 knob choices p__{energy,exaggeration,tempo,posture,symmetry,arcs,settle,gesture_size,mannerism} (fixed option
//   order) + a b{i}__flourish choice per beat. SequenceDecision.personality keeps every knob's full distribution;
//   System 0 applies probability-weighted values (posture offsets, amplitude, wave height, arcs, overshoot, timing,
//   asymmetric lag, idle energy, flourish/mannerism events). No profile (phrase path, old decisions) = identical output.
export * from './director.js';
export * from './options.js';
export * from './questions.js';
export * from './mask.js';
export * from './decisions.js';
export * from './rules.js';
export * from './llm.js';
export * from './router.js';
export * from './planner.js';
export * from './script.js';
export * from './script-decide.js';
export * from './responses.js';
export * from './gold.js';
export * from './canonical-poses.js';
export * from './personality-decide.js';
