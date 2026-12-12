// Motion Arbiter HTTP server (node:http). Contract: src/app/api.ts.
//   GET  /api/scenes        -> Scene[]
//   POST /api/run           -> RunRecord & { tau? }   (judge streamed later over SSE)
//   GET  /api/stream        -> SSE: `judge` {planId, judge}, `metrics` MetricsSnapshot
//   POST /api/fastforward   -> 202, offline simulation streamed as `metrics` with fastForward progress
//   GET  /api/compare       -> { rows: CompareRow[] }
//   GET  /api/health        -> status
// Anything else serves the built dashboard from dist/app (after `npx vite build`).
// Usage: npm run server   (PORT env, default 8787)
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { ArbiterService, HttpError, REPO_ROOT, type ServiceOptions } from './service.js';
import { readJson, sendError, sendJson, serveStatic, SseHub } from './http.js';

export interface StartOptions extends ServiceOptions {
  port?: number;
  staticDir?: string;
}

export function createArbiterServer(opts: StartOptions = {}): { server: Server; service: ArbiterService; hub: SseHub } {
  const service = new ArbiterService(opts);
  const hub = new SseHub();
  service.onBroadcast((ev, data) => hub.send(ev, data));
  const staticDir = opts.staticDir ?? `${REPO_ROOT}dist/app`;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    try {
      if (path.startsWith('/api/')) {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, cors());
          return res.end();
        }
        for (const [k, v] of Object.entries(cors())) res.setHeader(k, v);
        if (req.method === 'GET' && path === '/api/scenes') return sendJson(res, 200, service.scenes);
        if (req.method === 'GET' && path === '/api/stream') return hub.add(req, res, [['metrics', service.metrics()]]);
        if (req.method === 'GET' && path === '/api/compare') return sendJson(res, 200, service.compare());
        if (req.method === 'GET' && path === '/api/metrics') return sendJson(res, 200, service.metrics());
        if (req.method === 'GET' && path === '/api/health') {
          return sendJson(res, 200, { ok: true, apiKey: !!process.env.OPENAI_API_KEY, sseClients: hub.size, banditContexts: service.learners.bandit.contexts().length, taus: service.learners.tau.taus() });
        }
        if (req.method === 'POST' && path === '/api/run') return sendJson(res, 200, await service.run(await readJson(req)));
        if (req.method === 'POST' && path === '/api/fastforward') {
          const body = await readJson(req);
          return sendJson(res, 202, service.fastForward(body?.steps ?? 200));
        }
        return sendError(res, 404, `no route ${req.method} ${path}`);
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (serveStatic(staticDir, path, res)) return;
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('Motion Arbiter API is running. Build the dashboard with `npx vite build` (served from dist/app), or run `npm run dev` and open http://localhost:5173.\n');
      }
      sendError(res, 405, 'method not allowed');
    } catch (e) {
      const status = e instanceof HttpError ? e.status : ((e as { status?: number }).status ?? 500);
      if (status >= 500 && status !== 503) console.error('[server]', e);
      if (!res.headersSent) sendError(res, status, (e as Error).message);
      else res.end();
    }
  });
  return { server, service, hub };
}

function cors(): Record<string, string> {
  return { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
}

async function main() {
  if (process.env.OPENAI_API_KEY === undefined && existsSync(`${REPO_ROOT}.env`)) {
    try {
      process.loadEnvFile(`${REPO_ROOT}.env`);
    } catch {
      /* ignore */
    }
  }
  const port = Number(process.env.PORT ?? 8787);
  const { server, service, hub } = createArbiterServer();
  server.listen(port, () => {
    console.log(`[server] Motion Arbiter on http://localhost:${port}`);
    console.log(`[server] dashboard: ${existsSync(`${REPO_ROOT}dist/app/index.html`) ? `http://localhost:${port}/ (dist/app)` : 'not built; run `npx vite build` or `npm run dev`'}`);
    if (!process.env.OPENAI_API_KEY) console.log('[server] OPENAI_API_KEY not set: only mode "rules" works; judge runs Tier 1 only.');
  });
  const shutdown = () => {
    console.log('[server] shutting down');
    service.saveNow();
    hub.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) void main();
