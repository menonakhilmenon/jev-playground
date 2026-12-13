// Actor-critic generation (docs/critic.md).
export * from './types.js';
export { ActorCritic, criticsAccept, ensembleOf, MIN_GAIN, DROP_MAX, type ActorCriticDeps, type ActorCriticOptions } from './loop.js';
export { applyProposal, applyDecisionOps, applyClipOps, compileWithEdits, describeOp, clampOp, validateClip, bake, EDIT_LIMITS, decisionClipOps } from './edits.js';
export { motionCritic, loadDanceStats, poseParamDistance, type MotionCriticResult, type MotionCritique } from './motion.js';
export { decisionCritic, buildPredicates, rankEdits, compareBeforeAfter, partOfText } from './decision.js';
export { visionCritic } from './vision.js';
export { llmDirector, ruleProposals, editType, fromFlat, EDIT_SPACE_DOC } from './director.js';
export { heldOutAstra, heldOutVideoAbs, videoAbsScore, stickBoard, renderedBoard } from './heldout.js';
export { CriticStore, applyRefinement, refinementFrom, promptClass, type CardRefinement } from './learn.js';
export { clipMoments, gridOf, labelledStrip, type Moment, type FrameFn } from './context.js';
export { danceFeatures, clipSkel, robustZ, DANCE_FEATURES, FEATURE_INFO, type DanceFeatures, type DanceStats } from './dancefeat.js';
