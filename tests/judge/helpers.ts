import { readFileSync } from 'node:fs';
import type { FetchLike } from '../../src/judge/http.js';

export const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
export const fixtureJson = (name: string) => JSON.parse(fixture(name).toString('utf8'));

export interface Captured { url: string; headers: Record<string, string>; body: any }

/** Mock fetch: `respond` returns [status, json] for each call; captures requests. */
export function mockFetch(respond: (url: string, body: any, i: number) => [number, unknown]): FetchLike & { calls: Captured[] } {
  const calls: Captured[] = [];
  const f = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const [status, json] = respond(url, body, calls.length - 1);
    return { ok: status >= 200 && status < 300, status, text: async () => (typeof json === 'string' ? json : JSON.stringify(json)) };
  }) as unknown as FetchLike & { calls: Captured[] };
  f.calls = calls;
  return f;
}

/** Wraps a JSON object as an OpenAI Responses API payload. */
export function responsesPayload(obj: unknown, usage = { input_tokens: 1000, output_tokens: 100 }) {
  return { model: 'gpt-5.5-2026-04-23', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(obj) }] }], usage };
}
