// Motion Arbiter HTTP server (node:http). Contract: src/app/api.ts.
//   GET  /api/scenes        -> Scene[]
//   POST /api/run           -> RunRecord & { tau? }   (judge streamed later over SSE)
//   GET  /api/stream        -> SSE: `judge` {planId, judge}, `metrics` MetricsSnapshot
//   POST /api/fastforward   -> 202, offline simulation streamed as `metrics` with fastForward progress
//   GET  /api/compare       -> { rows: CompareRow[] }
//   GET  /api/health        -> status
// Humanoid demo (contract: src/app/humanoid/api.ts; see ./humanoid.ts):
//   GET  /api/humanoid/presets          -> { prompts }
//   POST /api/humanoid/run              -> HumanoidRun & { tau? }   (judge streamed later as SSE `hjudge`, then `hmetrics`)
//   POST /api/humanoid/revise           -> HumanoidRun & { revision }  (feedback -> new version, docs/feedback.md)
//   POST /api/humanoid/accept           -> { updated }  (user keeps a revised version: learner signal)
//   GET  /api/humanoid/session/<id>     -> { sessionId, versions }
//   GET  /api/humanoid/compare          -> { rows }  (live runs, falling back to out/humanoid-bench.json)
//   GET  /api/humanoid/metrics          -> HMetrics
//   GET  /api/humanoid/sheet/<clipId>.png -> the contact sheet the judge saw
//   POST /api/humanoid/selfcorrect      -> HumanoidRun & { revision }  (verify -> correct on a version, docs/selfcorrect.md)
//   GET  /api/humanoid/scframe/<name>.png -> a frame the self-correct verifier looked at
//   POST /api/humanoid/critic           -> HumanoidRun & { revision, actorCritic }  (actor-critic loop on a version, docs/critic.md)
//   POST /api/humanoid/rate             -> { ok, ratingId, n }  (human rating of a run / version, docs/ratings.md; ./ratings.ts)
//   GET  /api/humanoid/ratings/summary  -> counts + judge agreement with the ratings
//   POST /api/humanoid/ratings/import-feedback -> { imported, skipped }  (the page's feedback history as bootstrap evidence)
//   POST /api/humanoid/video            -> HumanoidRun & { video }  (MediaPipe landmarks from the page -> A+L / Bhd+L clip; ./video.ts)
//   GET  /api/humanoid/mp/<file>        -> MediaPipe wasm + pose model, served locally for the page's tracker
// Static: / redirects to /humanoid.html (main demo); /humanoid serves it too; the UI-motion dashboard is /index.html.
// Anything else serves the built pages from dist/app (after `npx vite build`).
// Usage: npm run server   (PORT env, default 8787)
import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { ArbiterService, HttpError, REPO_ROOT, type ServiceOptions } from './service.js';
import { readJson, sendError, sendJson, serveStatic, SseHub } from './http.js';
import { HumanoidService, type HumanoidServiceOptions } from './humanoid.js';
import { RatingsService, type RatingsServiceOptions } from './ratings.js';
import { serveMediaPipe, videoRun } from './video.js';
import { VIDEO_BODY_MAX_BYTES } from '../humanoid/videoguide/wire.js';

export interface StartOptions extends ServiceOptions {
  port?: number;
  staticDir?: string;
  humanoid?: HumanoidServiceOptions;
  ratings?: RatingsServiceOptions;
}

export function createArbiterServer(opts: StartOptions = {}): { server: Server; service: ArbiterService; humanoid: HumanoidService; hub: SseHub } {
  const service = new ArbiterService(opts);
  const humanoid = new HumanoidService({ hasApiKey: opts.hasApiKey, offlineJudge: opts.offlineJudge, log: opts.log, ...opts.humanoid });
  const hub = new SseHub();
  service.onBroadcast((ev, data) => hub.send(ev, data));
  const ratings = new RatingsService({ log: opts.log ?? ((m) => console.log(`[server] ${m}`)), ...opts.ratings });
  humanoid.onBroadcast((ev, data) => { hub.send(ev, data); ratings.observe(ev, data); });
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
        if (req.method === 'GET' && path === '/api/stream') return hub.add(req, res, [['metrics', service.metrics()], ['hmetrics', humanoid.metrics()]]);
        if (req.method === 'GET' && path === '/api/humanoid/presets') return sendJson(res, 200, { prompts: humanoid.presets() });
        if (req.method === 'POST' && path === '/api/humanoid/run') return sendJson(res, 200, await humanoid.run(await readJson(req)));
        if (req.method === 'POST' && path === '/api/humanoid/revise') return sendJson(res, 200, await humanoid.revise(await readJson(req)));
        if (req.method === 'POST' && path === '/api/humanoid/accept') return sendJson(res, 200, humanoid.accept(await readJson(req)));
        if (req.method === 'POST' && path === '/api/humanoid/rate') return sendJson(res, 200, ratings.rate(await readJson(req, 4_000_000)));
        if (req.method === 'GET' && path === '/api/humanoid/ratings/summary') return sendJson(res, 200, ratings.summary());
        if (req.method === 'POST' && path === '/api/humanoid/ratings/import-feedback') return sendJson(res, 200, ratings.importFeedback(await readJson(req, 16_000_000)));
        if (req.method === 'POST' && path === '/api/humanoid/video') {
          if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return sendError(res, 415, 'expected application/json (landmarks, not the video file)');
          return sendJson(res, 200, await videoRun(await readJson(req, VIDEO_BODY_MAX_BYTES), { hasKey: () => (opts.hasApiKey ? opts.hasApiKey() : !!process.env.OPENAI_API_KEY), log: opts.log ?? ((m) => console.log(`[server] ${m}`)) }));
        }
        const mpFile = req.method === 'GET' ? /^\/api\/humanoid\/mp\/([\w.-]+)$/.exec(path) : null;
        if (mpFile) {
          if (await serveMediaPipe(mpFile[1], res)) return;
          return sendError(res, 404, `no MediaPipe asset ${mpFile[1]}`);
        }
        if (req.method === 'POST' && path === '/api/humanoid/selfcorrect') return sendJson(res, 200, await humanoid.selfCorrectVersion(await readJson(req)));
        if (req.method === 'POST' && path === '/api/humanoid/critic') return sendJson(res, 200, await humanoid.criticVersion(await readJson(req)));
        const scFrame = req.method === 'GET' ? /^\/api\/humanoid\/scframe\/([\w-]+)\.png$/.exec(path) : null;
        if (scFrame) {
          const file = humanoid.scFramePath(scFrame[1]);
          if (!file) return sendError(res, 404, `no frame ${scFrame[1]}`);
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=86400' });
          return void createReadStream(file).pipe(res);
        }
        const fbSession = req.method === 'GET' ? /^\/api\/humanoid\/session\/([\w-]+)$/.exec(path) : null;
        if (fbSession) return sendJson(res, 200, humanoid.session(fbSession[1]));
        if (req.method === 'GET' && path === '/api/humanoid/compare') return sendJson(res, 200, humanoid.compare());
        if (req.method === 'GET' && path === '/api/humanoid/metrics') return sendJson(res, 200, humanoid.metrics());
        const sheet = req.method === 'GET' ? /^\/api\/humanoid\/sheet\/([\w-]+)\.png$/.exec(path) : null;
        if (sheet) {
          const file = humanoid.sheetPath(sheet[1]);
          if (!file) return sendError(res, 404, `no sheet for ${sheet[1]}`);
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
          return void createReadStream(file).pipe(res);
        }
        if (req.method === 'GET' && path === '/api/compare') return sendJson(res, 200, service.compare());
        if (req.method === 'GET' && path === '/api/metrics') return sendJson(res, 200, service.metrics());
        if (req.method === 'GET' && path === '/api/health') {
          return sendJson(res, 200, {
            ok: true, apiKey: !!process.env.OPENAI_API_KEY, sseClients: hub.size, banditContexts: service.learners.bandit.contexts().length, taus: service.learners.tau.taus(),
            humanoid: { banditContexts: humanoid.learners.bandit.contexts().length, taus: humanoid.learners.tau.taus(), runs: humanoid.metricsTracker.runs.length },
          });
        }
        if (req.method === 'POST' && path === '/api/run') return sendJson(res, 200, await service.run(await readJson(req)));
        if (req.method === 'POST' && path === '/api/fastforward') {
          const body = await readJson(req);
          return sendJson(res, 202, service.fastForward(body?.steps ?? 200));
        }
        return sendError(res, 404, `no route ${req.method} ${path}`);
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const hasHumanoid = existsSync(`${staticDir}/humanoid.html`);
        if (path === '/' && hasHumanoid) {
          res.writeHead(302, { location: `/humanoid.html${url.search}` });
          return res.end();
        }
        if (serveStatic(staticDir, path === '/humanoid' && hasHumanoid ? '/humanoid.html' : path, res)) return;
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
  return { server, service, humanoid, hub };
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
  const { server, service, humanoid, hub } = createArbiterServer();
  server.listen(port, () => {
    console.log(`[server] Motion Arbiter on http://localhost:${port}`);
    const built = existsSync(`${REPO_ROOT}dist/app/humanoid.html`);
    console.log(`[server] humanoid demo: ${built ? `http://localhost:${port}/humanoid.html` : 'not built; run `npx vite build` or `npm run dev`'}`);
    if (built) console.log(`[server] UI-motion dashboard: http://localhost:${port}/index.html`);
    if (!process.env.OPENAI_API_KEY) console.log('[server] OPENAI_API_KEY not set: only mode "rules" works; judge runs Tier 1 only.');
  });
  const shutdown = () => {
    console.log('[server] shutting down');
    service.saveNow();
    humanoid.saveNow();
    hub.close();
    void humanoid.close().finally(() => server.close(() => process.exit(0)));
    setTimeout(() => process.exit(0), 4000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) void main();
