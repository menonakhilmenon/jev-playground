// Minimal JSON POST helper for judge API calls (OpenAI / Anthropic). Owned by src/judge.

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export class JudgeApiError extends Error {
  constructor(message: string, readonly status?: number, readonly body?: string) {
    super(message);
    this.name = 'JudgeApiError';
  }
}

export interface PostResult<T> { json: T; latencyMs: number }

export async function postJson<T = unknown>(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  opts: { timeoutMs?: number; fetchImpl?: FetchLike } = {},
): Promise<PostResult<T>> {
  const f: FetchLike = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 60_000);
  const t0 = performance.now();
  try {
    const res = await f(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) throw new JudgeApiError(`HTTP ${res.status} from ${url}: ${text.slice(0, 500)}`, res.status, text);
    try {
      return { json: JSON.parse(text) as T, latencyMs };
    } catch {
      throw new JudgeApiError(`Non-JSON response from ${url}: ${text.slice(0, 200)}`, res.status, text);
    }
  } catch (err) {
    if (err instanceof JudgeApiError) throw err;
    if ((err as Error).name === 'AbortError') throw new JudgeApiError(`Timeout calling ${url}`);
    throw new JudgeApiError(`Network error calling ${url}: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new JudgeApiError(`${name} is not set`);
  return v;
}

export function pngDataUrl(png: Buffer): string {
  return `data:image/png;base64,${png.toString('base64')}`;
}
