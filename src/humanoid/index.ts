// System 0 humanoid engine (browser-safe). Node-only capture lives in ./capture.ts.
export * from './skeleton.js';
export * from './poses.js';
export * from './compile.js';
export * from './sample.js';
export * from './idle.js';
export * from './rig.js';
export { DEMO_DECISIONS } from './demo.js';
export * from './personality/profile.js';
export * from './personality/features.js';
export { stylePose, waveForSize, PERSONALITY_LAYERS } from './personality/apply.js';
export { applyStyleEvents, type StyleEvent, type StyleSpec } from './personality/events.js';
