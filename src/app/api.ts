// Dashboard <-> server contract (server on :8787, proxied at /api by vite).
// Mock mode (?mock=1, or server unreachable) fabricates data in-browser via ./mock.ts.
import type { DecisionSource, EventKind, JudgeResult, RunRecord, Scene } from '../types';
import { createMockBackend } from './mock';

export type RunMode = 'decisions' | 'rules' | 'llm';

export interface RunRequest {
  sceneId: string;
  eventKind?: EventKind;      // omitted -> server picks one
  targetIds?: string[];       // omitted -> server picks sensible targets
  mode: RunMode;
  system2: boolean;           // false = "Kill System 2": no escalation, no Tier 3 judge
  reducedMotion?: boolean;    // optional extension: sets MotionEvent.reducedMotion
}

/** POST /api/run response. `tau` is optional: the confidence threshold used by the router for this run. */
export type RunResponse = RunRecord & { tau?: number };

export interface LatencyStat { p50: number; p95: number }

export interface MetricsSnapshot {
  rollingReward: number;          // 0..1
  escalationRate: number;         // 0..1
  overrideRate: number;           // 0..1
  agreementRate: number;          // 0..1
  cumulativeCostUsd: number;
  latency: Partial<Record<DecisionSource, LatencyStat>> & Record<string, LatencyStat>;
  series: { reward: number[]; agreement: number[]; tau: number[] };
  fastForward?: { done: number; total: number; running: boolean }; // optional progress
}

export interface CompareRow { mode: RunMode; p50LatencyMs: number; costPer1kUsd: number; meanReward: number }
export interface CompareResponse { rows: CompareRow[] }

export interface JudgeMessage { planId: string; judge: JudgeResult }

export interface StreamHandlers {
  onJudge(msg: JudgeMessage): void;
  onMetrics(m: MetricsSnapshot): void;
  onStatus?(connected: boolean): void;
}

export interface Backend {
  readonly mock: boolean;
  getScenes(): Promise<Scene[]>;
  run(req: RunRequest): Promise<RunResponse>;
  stream(h: StreamHandlers): () => void;
  fastForward(steps: number): Promise<void>;
  getCompare(): Promise<CompareResponse>;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${await res.text().catch(() => '')}`);
  return (await res.json()) as T;
}

function post(url: string, body: unknown): Promise<Response> {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

export function createHttpBackend(base = ''): Backend {
  return {
    mock: false,
    getScenes: () => fetch(`${base}/api/scenes`).then((r) => json<Scene[]>(r)),
    run: (req) => post(`${base}/api/run`, req).then((r) => json<RunResponse>(r)),
    fastForward: (steps) => post(`${base}/api/fastforward`, { steps }).then(async (r) => { await json<unknown>(r).catch(() => undefined); }),
    getCompare: () => fetch(`${base}/api/compare`).then((r) => json<CompareResponse>(r)),
    stream(h) {
      const es = new EventSource(`${base}/api/stream`);
      es.addEventListener('judge', (e) => h.onJudge(JSON.parse((e as MessageEvent).data) as JudgeMessage));
      es.addEventListener('metrics', (e) => h.onMetrics(JSON.parse((e as MessageEvent).data) as MetricsSnapshot));
      es.onopen = () => h.onStatus?.(true);
      es.onerror = () => h.onStatus?.(false);
      return () => es.close();
    },
  };
}

/** Pick real server unless ?mock=1 or /api/scenes fails within 1.5 s. */
export async function connectBackend(): Promise<{ backend: Backend; scenes: Scene[] }> {
  const params = new URLSearchParams(location.search);
  if (params.get('mock') !== '1') {
    const http = createHttpBackend();
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 1500);
      const res = await fetch('/api/scenes', { signal: ctl.signal });
      clearTimeout(timer);
      const scenes = await json<Scene[]>(res);
      if (Array.isArray(scenes) && scenes.length) return { backend: http, scenes };
    } catch {
      /* fall through to mock */
    }
  }
  const mock = createMockBackend();
  return { backend: mock, scenes: await mock.getScenes() };
}
