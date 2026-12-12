// Records real motion capture (left) next to the pipeline's generated clip for the same prompt (right).
// Usage: node scripts/record-mocap-compare.mjs <vite-base-url> <out-dir> <pairs.json>
//   pairs.json: [{ id, prompt, real, gen, note? }]  or  [{ id, prompt, panes: [{ label, color, path, sub? }], note? }]
// The vite dev server (root src/app) must be running at <vite-base-url>; clips load via /@fs/.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5183';
const outDir = process.argv[3] ?? 'out/video-mocap';
const pairs = JSON.parse(readFileSync(process.argv[4] ?? 'out/compare/pairs.json', 'utf8'));
mkdirSync(outDir, { recursive: true });

const W = 1920, H = 1080;
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome', args: ['--enable-unsafe-swiftshader'] });
const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: outDir, size: { width: W, height: H } } });
const page = await context.newPage();
const wait = (ms) => page.waitForTimeout(ms);
const clipDuration = (p) => { const j = JSON.parse(readFileSync(p, 'utf8')); return (j.clip ?? j).durationMs; };
const src = (p) => `${base}/render.html?clip=${encodeURIComponent('/@fs' + p)}&play=1&view=front34`;

const panesHtml = (panes) => panes.map((p) => `<div class="pane"><div class="lbl"><span style="color:${p.color}">${p.label}</span><small>${p.sub ?? ''}</small></div><iframe src="${src(p.path)}"></iframe></div>`).join('');
const shellN = (title, sub, panes, caption) => `<!doctype html><html><head><style>
  body{margin:0;background:#0d1017;color:#e8ecf3;font-family:system-ui,sans-serif;height:100vh;display:flex;flex-direction:column}
  header{padding:22px 36px 10px} h1{margin:0;font-size:38px} h2{margin:6px 0 0;font-size:22px;color:#9aa3b5;font-weight:500}
  main{flex:1;display:grid;grid-template-columns:repeat(${panes.length},1fr);gap:20px;padding:10px 36px 20px}
  .pane{display:flex;flex-direction:column;border-radius:14px;overflow:hidden;border:1px solid #2a3142;background:#151a24}
  .lbl{padding:12px 18px;font-size:24px;font-weight:700;display:flex;justify-content:space-between;gap:12px}
  .lbl small{font-weight:500;color:#9aa3b5;font-size:18px;text-align:right}
  iframe{flex:1;border:0;width:100%;background:#e9e5df}
  .cap{margin:0 36px 22px;padding:14px 22px;border-radius:12px;background:#1b2130;font-size:22px;line-height:1.4;min-height:34px}
</style></head><body><header><h1>${title}</h1><h2>${sub}</h2></header><main>${panesHtml(panes)}</main><div class="cap">${caption}</div></body></html>`;
const shell = (title, sub, left, right, caption) => `<!doctype html><html><head><style>
  body{margin:0;background:#0d1017;color:#e8ecf3;font-family:system-ui,sans-serif;height:100vh;display:flex;flex-direction:column}
  header{padding:22px 36px 10px} h1{margin:0;font-size:38px} h2{margin:6px 0 0;font-size:22px;color:#9aa3b5;font-weight:500}
  main{flex:1;display:grid;grid-template-columns:repeat(var(--n),1fr);gap:20px;padding:10px 36px 20px}
  .pane{display:flex;flex-direction:column;border-radius:14px;overflow:hidden;border:1px solid #2a3142;background:#151a24}
  .lbl{padding:12px 18px;font-size:24px;font-weight:700;display:flex;justify-content:space-between}
  .lbl small{font-weight:500;color:#9aa3b5;font-size:18px} .real{color:#7ee0a0} .gen{color:#8fb4ff}
  iframe{flex:1;border:0;width:100%;background:#e9e5df}
  .cap{margin:0 36px 22px;padding:14px 22px;border-radius:12px;background:#1b2130;font-size:24px;line-height:1.35;min-height:34px}
</style></head><body>
  <header><h1>${title}</h1><h2>${sub}</h2></header>
  <main>
    <div class="pane"><div class="lbl"><span class="real">Real motion capture</span><small>${left}</small></div><iframe src="${'%LEFT%'}"></iframe></div>
    <div class="pane"><div class="lbl"><span class="gen">Generated · Decisions API → keyframes</span><small>${right}</small></div><iframe src="${'%RIGHT%'}"></iframe></div>
  </main>
  <div class="cap">${caption}</div>
</body></html>`;

async function slide(html, ms) {
  await page.setContent(html, { waitUntil: 'load' });
  await wait(ms);
}

// Title card
await slide(`<!doctype html><body style="margin:0;background:#0d1017;color:#e8ecf3;font-family:system-ui;display:flex;flex-direction:column;justify-content:center;align-items:center;height:100vh;text-align:center">
  <div style="font-size:54px;font-weight:800">${process.env.TITLE ?? 'Real motion capture vs. generated'}</div>
  <div style="font-size:28px;color:#9aa3b5;margin-top:18px;max-width:1400px;line-height:1.4">Real clips (Bandai Namco Research Motion Dataset, CC BY-NC 4.0; CMU Graphics Lab Motion Capture Database) retargeted onto our 17-joint mannequin,<br>next to what our pipeline generates from the same text prompt.</div></body>`, 5500);

for (const p of pairs) {
  if (p.panes) {
    const longest = Math.max(...p.panes.map((x) => clipDuration(x.path)));
    await slide(shellN(`“${p.prompt}”`, p.id, p.panes, p.note ?? ''), Math.min(longest + 2500, 11000));
    continue;
  }
  const realMs = clipDuration(p.real), genMs = clipDuration(p.gen);
  const html = shell(`“${p.prompt}”`, p.id, `${(realMs / 1000).toFixed(1)} s`, `${(genMs / 1000).toFixed(1)} s`, p.note ?? '')
    .replace('%LEFT%', src(p.real)).replace('%RIGHT%', src(p.gen));
  // Show long enough for the longer clip to play at least once (capped).
  await slide(html, Math.min(Math.max(realMs, genMs) + 2500, 11000));
}

await slide(`<!doctype html><body style="margin:0;background:#0d1017;color:#e8ecf3;font-family:system-ui;display:flex;flex-direction:column;justify-content:center;align-items:center;height:100vh;text-align:center">
  <div style="font-size:44px;font-weight:800">${process.env.OUTRO_TITLE ?? `${pairs.length} prompts · real vs generated`}</div>
  <div style="font-size:26px;color:#9aa3b5;margin-top:18px;max-width:1400px;line-height:1.45">${process.env.OUTRO ?? "The real clips calibrate the judge's physics checks and test whether the LLM judge can tell real from generated motion."}</div></body>`, 4500);

const video = page.video();
await context.close();
await browser.close();
const dest = join(outDir, 'demo.webm');
renameSync(await video.path(), dest);
console.log(dest);
