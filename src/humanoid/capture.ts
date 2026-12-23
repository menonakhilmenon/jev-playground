// Node-only: renders clips in headless Chrome (Playwright, channel 'chrome') via src/app/render.html
// and builds PNG contact sheets with sharp. Keep one capturer alive for interactive use.
//
//   const cap = await createCapturer();            // starts its own Vite dev server on a free port
//   const png = await cap.contactSheet(clip);      // 3x3 sheet
//   await cap.close();

import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { HumanoidClip } from './types.js';
import { beatAt } from './sample.js';

export type RenderView = 'front34' | 'side' | 'front' | 'top';

export interface CapturerOptions {
  /** Base URL of a running server that serves src/app (e.g. http://localhost:5173). Default: start a private Vite server. */
  baseUrl?: string;
  headless?: boolean;
}

/** follow: camera follows a travelling character ('auto', default: when the root travels > 0.6 m; stage.ts FOLLOW_SPREAD_M). */
export interface SheetOptions { cols?: number; rows?: number; view?: RenderView; tileWidth?: number; tileHeight?: number; title?: boolean; follow?: boolean | 'auto' }

export interface Capturer {
  contactSheet(clip: HumanoidClip, opts?: SheetOptions): Promise<Buffer>;
  frames(clip: HumanoidClip, times: number[], opts?: { view?: RenderView; width?: number; height?: number; follow?: boolean | 'auto'; closeup?: boolean | 'feet' | 'hand' }): Promise<Buffer[]>;
  /** Times used by contactSheet for n tiles. */
  sheetTimes(clip: HumanoidClip, n: number): number[];
  url: string;
  close(): Promise<void>;
}

interface RenderApi {
  loadClip(c: HumanoidClip): unknown;
  setView(v: RenderView): void;
  setSize(w: number, h: number): void;
  setFollow?(m: boolean | 'auto'): boolean;
  setCloseup?(on: boolean | 'feet' | 'hand'): void;
  frame(t: number): Promise<string>;
}

const APP_ROOT = fileURLToPath(new URL('../app', import.meta.url));

export async function createCapturer(opts: CapturerOptions = {}): Promise<Capturer> {
  const { chromium } = await import('playwright');
  let vite: { close(): Promise<void> } | null = null;
  let base = opts.baseUrl?.replace(/\/$/, '');
  if (!base) {
    const { createServer } = await import('vite');
    const server = await createServer({
      root: APP_ROOT,
      configFile: false,
      logLevel: 'error',
      cacheDir: fileURLToPath(new URL('../../node_modules/.vite-humanoid-render', import.meta.url)),
      server: { port: 0, host: '127.0.0.1', strictPort: false, hmr: false },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await server.listen();
    const addr = server.httpServer!.address() as AddressInfo;
    base = `http://127.0.0.1:${addr.port}`;
    vite = server;
  }

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: opts.headless ?? true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const url = `${base}/render.html`;
  await page.goto(url, { waitUntil: 'load' });
  try {
    await page.waitForFunction(() => (window as unknown as { __render?: { ready?: boolean } }).__render?.ready === true, null, { timeout: 30000 });
  } catch (e) {
    await browser.close();
    await vite?.close();
    throw new Error(`render page did not become ready at ${url}: ${errors.join('; ') || e}`);
  }

  let loadedId: string | null = null;
  let size = '';
  let curView: RenderView | null = null;
  let curFollow: boolean | 'auto' = 'auto';
  let curCloseup: boolean | 'feet' | 'hand' = false;

  async function prepare(clip: HumanoidClip, view: RenderView, w: number, h: number, follow: boolean | 'auto' = 'auto', closeup: boolean | 'feet' | 'hand' = false) {
    if (curCloseup !== closeup) {
      await page.evaluate((c) => { (window as unknown as { __render: RenderApi }).__render.setCloseup?.(c); }, closeup);
      curCloseup = closeup;
      loadedId = null;
    }
    if (curFollow !== follow) {
      await page.evaluate((f) => { (window as unknown as { __render: RenderApi }).__render.setFollow?.(f); }, follow);
      curFollow = follow;
      loadedId = null; // re-frame on the next load
    }
    if (size !== `${w}x${h}`) {
      await page.evaluate(([w, h]) => (window as unknown as { __render: RenderApi }).__render.setSize(w, h), [w, h] as const);
      size = `${w}x${h}`;
    }
    if (curView !== view) {
      await page.evaluate((v) => (window as unknown as { __render: RenderApi }).__render.setView(v), view);
      curView = view;
    }
    if (loadedId !== clip.id) {
      await page.evaluate((c) => { (window as unknown as { __render: RenderApi }).__render.loadClip(c); }, JSON.parse(JSON.stringify(clip)) as HumanoidClip);
      loadedId = clip.id;
    }
  }

  async function renderMany(times: number[]): Promise<Buffer[]> {
    const urls = await page.evaluate(async (ts) => {
      const out: string[] = [];
      for (const t of ts) out.push(await (window as unknown as { __render: RenderApi }).__render.frame(t));
      return out;
    }, times);
    return urls.map((u) => Buffer.from(u.slice(u.indexOf(',') + 1), 'base64'));
  }

  function sheetTimes(clip: HumanoidClip, n: number): number[] {
    if (n <= 1) return [0];
    return Array.from({ length: n }, (_, i) => Math.round((clip.durationMs * i) / (n - 1)));
  }

  return {
    url,
    sheetTimes,
    async frames(clip, times, o = {}) {
      await prepare(clip, o.view ?? 'front34', o.width ?? 420, o.height ?? 504, o.follow ?? 'auto', o.closeup ?? false);
      return renderMany(times);
    },
    async contactSheet(clip, o = {}) {
      const cols = o.cols ?? 3;
      const rows = o.rows ?? 3;
      const tw = o.tileWidth ?? 420;
      const th = o.tileHeight ?? Math.round(tw * 1.2);
      await prepare(clip, o.view ?? 'front34', tw, th, o.follow ?? 'auto');
      const times = sheetTimes(clip, cols * rows);
      const tiles = await renderMany(times);
      const sharp = (await import('sharp')).default;
      const gap = 6;
      const header = o.title === false ? 0 : 34;
      const W = cols * tw + (cols + 1) * gap;
      const H = header + rows * th + (rows + 1) * gap;
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const composites: { input: Buffer; left: number; top: number }[] = [];
      tiles.forEach((buf, i) => {
        const left = gap + (i % cols) * (tw + gap);
        const top = header + gap + Math.floor(i / cols) * (th + gap);
        composites.push({ input: buf, left, top });
        const label = `t=${times[i]}ms · beat ${beatAt(clip, times[i])}`;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${tw}" height="28"><rect x="6" y="4" rx="5" width="${label.length * 7.4 + 14}" height="21" fill="rgba(255,255,255,0.82)"/><text x="13" y="19" font-family="Helvetica, Arial, sans-serif" font-size="13" fill="#3d342b">${esc(label)}</text></svg>`;
        composites.push({ input: Buffer.from(svg), left, top });
      });
      if (header) {
        const title = `${clip.prompt}  ·  ${clip.id}  ·  ${clip.durationMs} ms`;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${header}"><text x="${gap + 4}" y="23" font-family="Helvetica, Arial, sans-serif" font-size="16" font-weight="600" fill="#2b241e">${esc(title)}</text></svg>`;
        composites.push({ input: Buffer.from(svg), left: 0, top: 0 });
      }
      return sharp({ create: { width: W, height: H, channels: 3, background: '#f4f1ec' } }).composite(composites).png().toBuffer();
    },
    async close() {
      await browser.close().catch(() => {});
      await vite?.close().catch(() => {});
    },
  };
}
