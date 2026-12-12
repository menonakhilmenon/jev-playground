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
export * from './director.js';
export * from './options.js';
export * from './questions.js';
export * from './decisions.js';
export * from './rules.js';
export * from './llm.js';
export * from './router.js';
export * from './planner.js';
export * from './responses.js';
export * from './gold.js';
export * from './canonical-poses.js';
