// Records a scripted walkthrough of the humanoid demo page to video.
// Usage: node scripts/record-humanoid.mjs <url> <out-dir>
//   e.g. node scripts/record-humanoid.mjs "http://localhost:8787/humanoid.html" out/video-humanoid
// Uses the installed Chrome (PW_CHANNEL to override).
import { chromium } from 'playwright';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://localhost:8787/humanoid.html';
const outDir = process.argv[3] ?? 'out/video-humanoid';
mkdirSync(outDir, { recursive: true });

const W = 1920, H = 1080;
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome', args: ['--enable-unsafe-swiftshader'] });
const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: outDir, size: { width: W, height: H } } });
const page = await context.newPage();
const wait = (ms) => page.waitForTimeout(ms);

async function caption(text, ms = 2600) {
  await page.evaluate((t) => {
    let el = document.getElementById('__cap');
    if (!el) {
      el = document.createElement('div');
      el.id = '__cap';
      Object.assign(el.style, {
        position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)', zIndex: 99999,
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
  await page.evaluate(([sel, on]) => {
    const el = document.querySelector(sel);
    if (el && el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); }
  }, [sel, on]);
}

/** Types a prompt, generates, waits for the clip and then the async judge. */
async function run(prompt, { judgeTimeout = 45000 } = {}) {
  await page.fill('#prompt', '');
  await page.type('#prompt', prompt, { delay: 25 });
  await page.click('#generate');
  await page.waitForFunction(() => !document.querySelector('#busy:not([hidden])') || document.querySelector('#busy')?.hidden, null, { timeout: 30000 }).catch(() => {});
  await wait(1500);
  await page.waitForFunction(() => !document.querySelector('#judge .judging'), null, { timeout: judgeTimeout }).catch(() => {});
}

await page.goto(url, { waitUntil: 'networkidle' });
await wait(1500);
await caption('Motion Arbiter — text prompt → humanoid keyframe animation, directed by a decision model, judged by an LLM.', 4000);
await caption('System 0 = code (keyframes, physics) · System 1 = OpenAI Decisions API · System 2 = LLM planner + judge', 4000);

await caption('An LLM writes a director\'s script; ONE Decisions API call stages it — a pose per body part, which parts move, lead, timing.', 1500);
await run('A tired person waves hello, then slowly sits down');
await caption('The beat table shows each pick with its probability distribution and confidence; held parts are dimmed.', 4000);
for (const h of await page.$$('#s1 .bt-head[data-tip]')) {
  await h.hover();
  await caption('Hover a beat: the director\'s script — intent, per-part directions, timing — and System 1\'s checks (stageable, on-prompt).', 3500);
}
await page.mouse.move(10, 10);
await caption('Code compiles picks into joint keyframes: anticipation, overshoot, cycles, grounded feet.', 4000);
await caption('Judge: physics checks in code, per-beat "does this frame show X?" checks, then an LLM rubric + critique.', 5000);

await caption('Low-confidence beats escalate: System 2 re-decides only those beats.', 1500);
await run('Jumps for joy with a fist pump, then takes a deep bow');
await wait(2500);

await page.click('#views [data-view="side"]').catch(() => {});
await caption('Side view of the same clip.', 3000);
await page.click('#views [data-view="three_quarter"]').catch(() => {});

const failed = await page.$('#judge .chip.fail');
if (failed) {
  await caption('Click a failed check: the timeline jumps to that moment and the limb is highlighted.', 800);
  await failed.click();
  await wait(3500);
}

await caption('Kill System 2: rules planner, no escalation, no LLM judge — the fast path still animates.', 1000);
await setToggle('#kill2', true);
await run('Looks around nervously, then crouches down');
await wait(1500);
await setToggle('#kill2', false);

await caption('Baselines for comparison: rules-only and LLM-only.', 1000);
await page.click('#mode [data-mode="llm"]');
await run('Salutes, then marches in place');
await wait(1500);
await page.click('#mode [data-mode="decisions"]');

await page.locator('#compare').scrollIntoViewIfNeeded().catch(() => {});
await caption('Decisions API stages a beat in ~0.3–0.4 s; the full script path is ~3 s and ~$0.006 per prompt — judge scores update the learner.', 5500);
await caption('Fast decisions, slow judgment — and the system gets better while you watch.', 3500);
await caption('', 300);

const video = page.video();
await context.close();
await browser.close();
const dest = join(outDir, 'demo.webm');
renameSync(await video.path(), dest);
console.log(dest);
