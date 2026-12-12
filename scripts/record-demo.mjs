// Records a scripted walkthrough of the dashboard to a video file.
// Usage: node scripts/record-demo.mjs <url> <out-dir>
//   e.g. node scripts/record-demo.mjs "http://localhost:5173/?mock=1" out/video
// Needs the `playwright` package resolvable (npm i -D playwright, or NODE_PATH pointing at one).
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://localhost:5173/?mock=1';
const outDir = process.argv[3] ?? 'out/video';
mkdirSync(outDir, { recursive: true });

const W = 1920, H = 1080;
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome' });
const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: outDir, size: { width: W, height: H } } });
const page = await context.newPage();
const wait = (ms) => page.waitForTimeout(ms);

async function caption(text, ms = 2600) {
  await page.evaluate((t) => {
    let el = document.getElementById('__caption');
    if (!el) {
      el = document.createElement('div');
      el.id = '__caption';
      Object.assign(el.style, {
        position: 'fixed', left: '50%', bottom: '28px', transform: 'translateX(-50%)', zIndex: 99999,
        background: 'rgba(10,12,20,.92)', color: '#fff', font: '600 26px/1.35 system-ui, sans-serif',
        padding: '14px 26px', borderRadius: '12px', border: '1px solid rgba(255,255,255,.2)',
        maxWidth: '1500px', textAlign: 'center', boxShadow: '0 8px 30px rgba(0,0,0,.5)', transition: 'opacity .25s',
      });
      document.body.appendChild(el);
    }
    el.textContent = t;
    el.style.opacity = t ? '1' : '0';
  }, text);
  if (ms) await wait(ms);
}

async function setToggle(sel, on) {
  // Toggles are styled switches with hidden inputs; set state and fire the change handler directly.
  await page.evaluate(([sel, on]) => {
    const el = document.querySelector(sel);
    if (el && el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); }
  }, [sel, on]);
}

async function clickStage(role) {
  const ids = await page.$$eval('#stage [data-id]', (els) => els.map((e) => ({ id: e.dataset.id, cls: e.className })));
  const hit = ids.find((x) => x.cls.includes(role)) ?? ids.find((x) => x.id.includes(role));
  if (hit) await page.click(`#stage [data-id="${hit.id}"]`, { force: true });
  return hit?.id;
}

async function waitJudge(timeout = 15000) {
  // The judge lane shows a spinner until the judge result arrives.
  await page.waitForFunction(() => !document.querySelector('#judge .spinner, #judge [data-state="judging"]'), null, { timeout }).catch(() => {});
}

await page.goto(url, { waitUntil: 'networkidle' });
await wait(1200);
await caption('Motion Arbiter — a fast decision model directs UI motion; a slow LLM judges it.', 3500);
await caption('System 0 = code & guardrails · System 1 = OpenAI Decisions API · System 2 = LLM / VLM judge', 3500);

await caption('Page load: the Decisions API picks an entrance recipe for every element in one call.', 1200);
await page.click('.toolbar button[data-kind="enter"]');
await wait(2500); await waitJudge(); await wait(2000);

await caption('Middle lane: the probability distribution behind each choice, its confidence, and latency.', 3500);
await caption('Right lane: code checks, Decisions-API checks on rendered frames, then the LLM rubric and critique.', 4000);

await caption('Click the primary button → feedback recipe.', 1000);
await clickStage('button'); await wait(2500); await waitJudge(); await wait(2500);

await caption('Success event on the important element.', 1000);
await page.click('.toolbar button[data-kind="success"]'); await wait(2500); await waitJudge(); await wait(2500);

await caption('Reduced motion on: same decision, but System 0 guardrails strip transforms.', 1000);
await setToggle('#reduced', true); await clickStage('button'); await wait(2500); await waitJudge(); await wait(2000);
await setToggle('#reduced', false);

await caption('Kill System 2: no LLM escalation, no LLM judge — the fast path still works.', 1000);
await setToggle('#kill2', true); await page.click('.toolbar button[data-kind="notify"]'); await wait(3500); await waitJudge(); await wait(1500);
await setToggle('#kill2', false);

await caption('Baselines: rules-only and LLM-only, for cost and latency comparison.', 1000);
await page.click('#mode button[data-mode="rules"]'); await clickStage('button'); await wait(2500);
await page.click('#mode button[data-mode="llm"]'); await clickStage('button'); await wait(4500); await waitJudge(); await wait(1500);
await page.click('#mode button[data-mode="decisions"]');

await caption('Fast-forward 200 events: judge scores train a bandit and tune the escalation threshold.', 1000);
await page.click('#ff');
await page.locator('#charts').scrollIntoViewIfNeeded().catch(() => {});
await page.waitForFunction(() => !document.querySelector('#ff')?.disabled, null, { timeout: 60000 }).catch(() => {});
await wait(2500);
await caption('Reward rises while LLM escalations and cost fall.', 3500);

const scenes = await page.$$eval('#scene option', (o) => o.map((x) => x.value));
if (scenes[2]) {
  await caption('Same loop on a different screen and brand tone.', 800);
  await page.selectOption('#scene', scenes[2]);
  await wait(800);
  await page.click('.toolbar button[data-kind="enter"]'); await wait(3000); await waitJudge(); await wait(2000);
}
await caption('Fast decisions, slow judgment — and the system gets better while you watch.', 3500);
await caption('', 300);

const video = page.video();
await context.close();
await browser.close();
const src = await video.path();
const dest = join(outDir, 'demo.webm');
renameSync(src, dest);
console.log(dest, readdirSync(outDir));
