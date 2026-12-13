// Humanoid demo page <-> server contract (server on :8787, proxied at /api by vite).
// Mock mode (?mock=1, or server unreachable) fabricates data in-browser via ./mock.ts.
import type { HumanoidJudgeResult, HumanoidRun } from '../../humanoid/types';

export type RunMode = 'decisions' | 'rules' | 'llm';
/** Beat planner: 'script' = LLM director's script (default), 'phrases' = short beat phrases (the pre-script path). */
export type PlannerKind = 'script' | 'phrases';
/** Script writer mode (planner 'script'): 'fast' (default, one writer call) or 'quality' (slower; docs/script-iterations.md). */
export type ScriptModeKind = 'fast' | 'quality';

/**
 * POST /api/humanoid/run body. system2=false is "Kill System 2": rules planner, no escalation, no Tier 3.
 * planner (decisions/llm modes with System 2): default 'script'; the script comes back in decision.plan.script.
 */
export interface HRunRequest {
  prompt: string; mode: RunMode; system2: boolean; planner?: PlannerKind;
  /** Script writer mode (planner 'script'); default 'fast'. */
  scriptMode?: ScriptModeKind;
  /** Optional character for the personality pass (script planner), e.g. "a shy kid"; the writer casts it. */
  personality?: string;
  /** Optional per-run seed for the liveliness pass (reproduce a run); default: a fresh one per run. */
  seed?: number;
  /** Visual self-correct pass after generation (docs/selfcorrect.md): true or {rounds, allowReference}. */
  selfCorrect?: boolean | { rounds?: number; allowScript?: boolean; allowReference?: boolean };
  /** Real-motion retrieval (docs/motionlib.md): beats may play segments of real mocap recordings. Default off. */
  realMotion?: boolean;
  /** Layered per-part timeline script (docs/timeline.md): each body part gets its own overlapping actions. Default off. */
  timeline?: boolean;
}

/** POST /api/humanoid/run response (judge is undefined; it arrives later on SSE `hjudge`). */
export type HRunResponse = HumanoidRun & {
  tau?: number; selfCorrect?: import('../../humanoid/direct/selfcorrect').SelfCorrectReport;
  /** Present when beats play real-motion segments: the same decision compiled from poses only (the UI toggle). */
  clipPoses?: import('../../humanoid/types').HumanoidClip;
};

export interface PerBeatScore { beat: number; score: number; issue?: string }
export type HJudge = HumanoidJudgeResult & { perBeat?: PerBeatScore[]; critique?: string };

/** SSE GET /api/stream, named event `hjudge`. */
export interface HJudgeMessage { clipId: string; judge: HJudge }

export interface LatencyStat { p50: number; p95: number }

/** SSE GET /api/stream, named event `hmetrics`. */
export interface HMetrics {
  rollingReward: number;
  escalationRate: number;
  agreementRate: number;
  cumulativeCostUsd: number;
  latency: Record<string, LatencyStat>;
  series: { reward: number[]; escalation: number[] };
}

export interface HCompareRow { mode: RunMode | string; p50LatencyMs: number; costPer1kUsd: number; meanReward: number; goldAgreement?: number }
/** GET /api/humanoid/compare */
export interface HCompareResponse { rows: HCompareRow[] }

export interface HStreamHandlers {
  onJudge(msg: HJudgeMessage): void;
  onMetrics(m: HMetrics): void;
  onStatus?(connected: boolean): void;
}

export interface HBackend {
  readonly mock: boolean;
  getPresets(): Promise<string[]>;
  run(req: HRunRequest): Promise<HRunResponse>;
  stream(h: HStreamHandlers): () => void;
  getCompare(): Promise<HCompareResponse>;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${await res.text().catch(() => '')}`);
  return (await res.json()) as T;
}

export function createHttpBackend(base = ''): HBackend {
  return {
    mock: false,
    getPresets: () => fetch(`${base}/api/humanoid/presets`).then((r) => json<{ prompts: string[] }>(r)).then((r) => r.prompts),
    run: (req) => fetch(`${base}/api/humanoid/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) })
      .then((r) => json<HRunResponse>(r)),
    getCompare: () => fetch(`${base}/api/humanoid/compare`).then((r) => json<HCompareResponse>(r)),
    stream(h) {
      const es = new EventSource(`${base}/api/stream`);
      es.addEventListener('hjudge', (e) => h.onJudge(JSON.parse((e as MessageEvent).data) as HJudgeMessage));
      es.addEventListener('hmetrics', (e) => h.onMetrics(JSON.parse((e as MessageEvent).data) as HMetrics));
      es.onopen = () => h.onStatus?.(true);
      es.onerror = () => h.onStatus?.(false);
      return () => es.close();
    },
  };
}

/** Real server unless ?mock=1 or /api/humanoid/presets fails within 1.5 s. */
export async function connectBackend(): Promise<{ backend: HBackend; presets: string[] }> {
  if (new URLSearchParams(location.search).get('mock') !== '1') {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 1500);
      const res = await fetch('/api/humanoid/presets', { signal: ctl.signal });
      clearTimeout(timer);
      const { prompts } = await json<{ prompts: string[] }>(res);
      if (Array.isArray(prompts)) return { backend: createHttpBackend(), presets: prompts };
    } catch { /* fall through to mock */ }
  }
  const { createMockBackend } = await import('./mock');
  const mock = createMockBackend();
  return { backend: mock, presets: await mock.getPresets() };
}
