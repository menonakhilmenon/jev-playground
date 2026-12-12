// Shared contracts for Motion Arbiter. Every module codes against these.
// System 0 = deterministic code, System 1 = OpenAI Decisions API, System 2 = LLM/VLM.

// ---------- Scenes & events (test data) ----------
export type Tone = 'playful' | 'professional' | 'calm' | 'energetic';
export type ElementRole = 'button' | 'card' | 'text' | 'heading' | 'icon' | 'image' | 'badge' | 'toast' | 'input';
export type EventKind = 'enter' | 'click' | 'hover' | 'success' | 'error' | 'notify' | 'exit';

export interface Box { x: number; y: number; w: number; h: number }

export interface ElementSpec {
  id: string;
  role: ElementRole;
  box: Box;               // resting layout position, px, top-left origin
  label?: string;
  important?: boolean;    // primary focal element
  color?: string;         // fill color for renderers
}

export interface Scene {
  id: string;
  width: number;
  height: number;
  tone: Tone;
  density: number;        // 0..1, how busy the screen is
  elements: ElementSpec[];
}

export interface MotionEvent {
  id: string;
  sceneId: string;
  kind: EventKind;
  targetIds: string[];    // elements this event is about
  reducedMotion?: boolean;
  note?: string;          // free-text intent, e.g. "user just paid"
}

// ---------- Recipes & plans (System 0 engine) ----------
export type Intensity = 'subtle' | 'moderate' | 'bold';
export const INTENSITIES: Intensity[] = ['subtle', 'moderate', 'bold'];
export type Stagger = 'none' | 'sequential' | 'center_out';
export const STAGGERS: Stagger[] = ['none', 'sequential', 'center_out'];

export type RecipeCategory = 'entrance' | 'emphasis' | 'feedback' | 'exit' | 'idle' | 'none';

export interface RecipeMeta {
  name: string;           // snake_case, unique, used as Decisions choice value
  category: RecipeCategory;
  description: string;    // short, shown to the decision model
}

/** Transform/opacity relative to the element's resting box. */
export interface Keyframe {
  offset: number;         // 0..1
  opacity?: number;
  translateX?: number;    // px
  translateY?: number;    // px
  scale?: number;
  rotate?: number;        // deg
  easing?: string;        // CSS easing applied from this keyframe to the next
}

export interface ElementTrack {
  elementId: string;
  delayMs: number;
  durationMs: number;
  keyframes: Keyframe[];
}

export interface AnimationPlan {
  id: string;
  eventId: string;
  sceneId: string;
  tracks: ElementTrack[];
  totalMs: number;
}

// ---------- Decisions (System 1) ----------
export type DecisionSource = 'decisions_api' | 'llm_escalation' | 'rules' | 'bandit_override';

export interface OptionProb { value: string; probability: number }

export interface Decision {
  eventId: string;
  recipeByElement: Record<string, string>;      // elementId -> recipe name
  intensity: Intensity;
  stagger: Stagger;
  tooBusy: number;                               // probability motion would distract
  confidence: number;                            // min confidence across choice answers, 0..1
  probabilities: Record<string, OptionProb[]>;   // question name -> distribution
  source: DecisionSource;
  latencyMs: number;
  inputTokens?: number;
  costUsd?: number;
  escalated?: boolean;
  raw?: unknown;
}

export interface DecisionProvider {
  name: string;
  decide(scene: Scene, event: MotionEvent, catalog: RecipeMeta[]): Promise<Decision>;
}

// ---------- Traces & judging ----------
export interface ElementSample { x: number; y: number; w: number; h: number; opacity: number; scale: number; rotate: number }
export interface TraceSample { t: number; elements: Record<string, ElementSample> }
export interface Trace { planId: string; samples: TraceSample[] }

export interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
  elementId?: string;
  tRange?: [number, number];
}

export interface Tier2Result { name: string; probability: number; latencyMs: number }

export interface Tier3Result {
  scores: Record<string, number>;   // rubric item -> 1..5
  critique: string;                  // must name element id + time range + property
  model: string;
  latencyMs: number;
  costUsd?: number;
}

export interface JudgeResult {
  planId: string;
  tier1: CheckResult[];
  tier2?: Tier2Result[];
  tier3?: Tier3Result;
  reward: number;                    // 0..1 combined
}

// ---------- Run log (dashboard + learner) ----------
export interface RunRecord {
  scene: Scene;
  event: MotionEvent;
  decision: Decision;
  plan: AnimationPlan;
  judge?: JudgeResult;
  ts: number;
}
