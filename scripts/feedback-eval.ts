// Feedback + revise loop evaluation (docs/feedback.md). Everything paid is cached in out/feedback/.
//
//   npx tsx scripts/feedback-eval.ts record [--fresh] [--only id,id]
//       Base runs (the server pipeline in-process: ScriptWriter fast -> router, fixed seed) for the eval prompts, then
//       every single-round case and the 3-round chains through HumanoidService.revise (route -> fast path / script
//       reviser -> re-stage), sequentially so latencies are honest -> out/feedback/record.json
//   npx tsx scripts/feedback-eval.ts judge [--yes]
//       Routing accuracy (vs labels; keyword baseline alongside), latency per route, preservation (untouched beats
//       with identical decisions), realism (tree model) before/after, Tier 1 hard fails, and the VLM pairwise
//       "which better satisfies this feedback, given the original prompt?" on untitled contact sheets, both orders
//       -> out/feedback/report.md|json, before/after pairs in out/feedback/pairs/
//   npx tsx scripts/feedback-eval.ts ui [--url http://localhost:8898/humanoid.html]
//       Screenshots of the UI flow (Playwright, installed Chrome) -> out/feedback/ui-*.png. Needs a running server.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileClip, sampleTrace } from '../src/humanoid/index.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { keywordRoute, type FeedbackAspect, type FeedbackRoute, type RevisionInfo } from '../src/humanoid/direct/revise.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const OUT = 'out/feedback';
mkdirSync(`${OUT}/sheets`, { recursive: true });
mkdirSync(`${OUT}/pairs`, { recursive: true });
const REC = `${OUT}/record.json`;

// ---------------- the eval set ----------------
export const PROMPTS: Record<string, string> = {
  wave_bow: 'Wave hello, then take a bow',
  sit_wave: 'Sit down, then stand up and wave',
  walk: 'Walks forward',
  surprise: 'Look surprised, jump up, then pump your fist',
  sad: 'Sighs sadly and slumps',
  point: 'Points forward with the right hand',
};
/** path = the route a careful human would take; aspects = acceptable fb__aspect answers (first = primary). */
interface Case { id: string; prompt: keyof typeof PROMPTS; feedback: string; path: 'fast' | 'llm'; aspects: FeedbackAspect[] }
export const CASES: Case[] = [
  { id: 'wb_bigger_slower', prompt: 'wave_bow', feedback: 'make the wave bigger and slower', path: 'fast', aspects: ['amplitude', 'timing'] },
  { id: 'wb_door_first', prompt: 'wave_bow', feedback: 'she should look at the door first', path: 'llm', aspects: ['gaze', 'structure'] },
  { id: 'wb_hold_bow', prompt: 'wave_bow', feedback: 'hold the bow longer', path: 'fast', aspects: ['timing'] },
  { id: 'wb_other_hand', prompt: 'wave_bow', feedback: 'use the other hand for the wave', path: 'fast', aspects: ['body_part'] },
  { id: 'wb_walk_away', prompt: 'wave_bow', feedback: 'end by walking away', path: 'llm', aspects: ['structure', 'root_motion'] },
  { id: 'sw_faster', prompt: 'sit_wave', feedback: 'faster', path: 'fast', aspects: ['timing'] },
  { id: 'sw_calmer', prompt: 'sit_wave', feedback: 'make the whole thing calmer', path: 'fast', aspects: ['emotion', 'timing'] },
  { id: 'sw_nod', prompt: 'sit_wave', feedback: 'add a satisfied nod after standing up', path: 'llm', aspects: ['structure'] },
  { id: 'sw_skip_wave', prompt: 'sit_wave', feedback: 'skip the wave', path: 'llm', aspects: ['structure'] },
  { id: 'wk_more_steps', prompt: 'walk', feedback: 'take more steps', path: 'fast', aspects: ['root_motion'] },
  { id: 'wk_slower', prompt: 'walk', feedback: 'walk more slowly', path: 'fast', aspects: ['timing', 'root_motion'] },
  { id: 'wk_turn_back', prompt: 'walk', feedback: 'turn around and walk back at the end', path: 'llm', aspects: ['structure', 'root_motion'] },
  { id: 'wk_wave_first', prompt: 'walk', feedback: 'give a little wave to the viewer before walking', path: 'llm', aspects: ['structure'] },
  { id: 'su_energetic', prompt: 'surprise', feedback: 'more energetic', path: 'fast', aspects: ['emotion'] },
  { id: 'su_smaller_jump', prompt: 'surprise', feedback: 'the jump should be smaller', path: 'fast', aspects: ['amplitude'] },
  { id: 'su_left_fist', prompt: 'surprise', feedback: 'pump the fist with the left hand instead', path: 'fast', aspects: ['body_part'] },
  { id: 'sa_annoyed', prompt: 'sad', feedback: 'less sad, more annoyed', path: 'llm', aspects: ['emotion'] },
  { id: 'sa_look_viewer', prompt: 'sad', feedback: 'look up at the viewer at the end', path: 'llm', aspects: ['gaze', 'structure'] },
  { id: 'sa_subtler', prompt: 'sad', feedback: 'make it subtler', path: 'fast', aspects: ['amplitude', 'emotion'] },
  { id: 'pt_slow_hold', prompt: 'point', feedback: 'point more slowly and hold it longer', path: 'fast', aspects: ['timing'] },
  { id: 'pt_floor', prompt: 'point', feedback: 'point at something on the floor instead', path: 'llm', aspects: ['other', 'body_part', 'gaze', 'structure'] },
  { id: 'pt_rest', prompt: 'point', feedback: 'return to rest at the end', path: 'fast', aspects: ['structure', 'body_part'] },
];
/** 3 rounds of feedback on 3 prompts, each round on the previous round's version. */
export const CHAINS: { id: string; prompt: keyof typeof PROMPTS; rounds: Omit<Case, 'id' | 'prompt'>[] }[] = [
  { id: 'chain_wave_bow', prompt: 'wave_bow', rounds: [
    { feedback: 'slower', path: 'fast', aspects: ['timing'] },
    { feedback: 'add a happy little reaction at the end', path: 'llm', aspects: ['structure'] },
    { feedback: 'use the other hand for the wave', path: 'fast', aspects: ['body_part'] },
  ] },
  { id: 'chain_walk', prompt: 'walk', rounds: [
    { feedback: 'take more steps', path: 'fast', aspects: ['root_motion'] },
    { feedback: 'she should look back over her shoulder at the end', path: 'llm', aspects: ['gaze', 'structure'] },
    { feedback: 'calmer', path: 'fast', aspects: ['emotion'] },
  ] },
  { id: 'chain_surprise', prompt: 'surprise', rounds: [
    { feedback: 'bigger', path: 'fast', aspects: ['amplitude'] },
    { feedback: 'less surprised, more scared', path: 'llm', aspects: ['emotion'] },
    { feedback: 'hold the final pose longer', path: 'fast', aspects: ['timing'] },
  ] },
];

// ---------------- record ----------------
type Run = { prompt: string; decision: SequenceDecision; clip: HumanoidClip; ts: number; revision?: RevisionInfo };
interface Item { id: string; chain?: string; round?: number; prompt: string; feedback: string; label: { path: 'fast' | 'llm'; aspects: FeedbackAspect[] }; baseKey: string; base: Run; out?: Run; error?: string; keyword: Pick<FeedbackRoute, 'path' | 'aspect' | 'knobs'> }
interface Record_ { bases: Record<string, Run>; items: Item[] }
const SEED = 4242;

async function record() {
  const prev: Record_ = existsSync(REC) && !has('--fresh') ? JSON.parse(readFileSync(REC, 'utf8')) : { bases: {}, items: [] };
  const only = val('--only')?.split(',');
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const dir = mkdtempSync(join(tmpdir(), 'fb-eval-'));
  const svc = new HumanoidService({ statePath: join(dir, 'state.json'), offlineJudge: true, capturer: null, log: (m) => { if (/revise|planner|repair/.test(m)) console.log(`  [svc] ${m}`); } });
  const bases = { ...prev.bases };
  for (const [key, prompt] of Object.entries(PROMPTS)) {
    if (bases[key]) continue;
    console.log(`base ${key}: "${prompt}"`);
    bases[key] = await svc.run({ prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: SEED }) as Run;
  }
  const items: Item[] = prev.items.filter((x) => !only || !only.includes(x.chain ?? x.id));
  const done = new Set(items.map((x) => x.id));
  const revise = async (it: Omit<Item, 'out' | 'keyword'>, sessionId: string): Promise<Item> => {
    const keyword = keywordRoute(it.feedback, it.base.decision);
    const t0 = performance.now();
    try {
      const { revision: _r, ...base } = it.base;
      const out = await svc.revise({ sessionId, baseVersionId: `v_${it.base.clip.id}`, base, feedback: it.feedback }) as Run;
      const r = out.revision!.route;
      console.log(`  ${it.id}: ${r.path} via ${r.via} (${r.aspect}) ${Math.round(r.latencyMs.total)} ms [label ${it.label.path}] ${out.revision!.changes.beats.map((b) => b.status[0]).join('')} (${Math.round(performance.now() - t0)} ms)`);
      return { ...it, out, keyword: { path: keyword.path, aspect: keyword.aspect, knobs: keyword.knobs } };
    } catch (e) {
      console.log(`  ${it.id}: ERROR ${(e as Error).message}`);
      return { ...it, error: (e as Error).message, keyword: { path: keyword.path, aspect: keyword.aspect, knobs: keyword.knobs } };
    }
  };
  for (const c of CASES) {
    if (done.has(c.id) || (only && !only.includes(c.id))) continue;
    items.push(await revise({ id: c.id, prompt: PROMPTS[c.prompt], feedback: c.feedback, label: { path: c.path, aspects: c.aspects }, baseKey: c.prompt, base: bases[c.prompt] }, `s_${c.id}`));
    save(bases, items);
  }
  for (const ch of CHAINS) {
    if (done.has(`${ch.id}_r1`) || (only && !only.includes(ch.id))) continue;
    let base = bases[ch.prompt];
    for (const [k, r] of ch.rounds.entries()) {
      const it = await revise({ id: `${ch.id}_r${k + 1}`, chain: ch.id, round: k + 1, prompt: PROMPTS[ch.prompt], feedback: r.feedback, label: { path: r.path, aspects: r.aspects }, baseKey: k ? `${ch.id}_r${k}` : ch.prompt, base }, `s_${ch.id}`);
      items.push(it);
      save(bases, items);
      if (!it.out) break;
      base = it.out;
    }
  }
  save(bases, items);
  await svc.drain();
  console.log(`[feedback] wrote ${REC}: ${items.length} revisions`);
}
function save(bases: Record<string, Run>, items: Item[]) {
  writeFileSync(REC, JSON.stringify({ bases, items }, null, 0));
}

// ---------------- judge ----------------
const CACHE_PATH = `${OUT}/cache.json`;
const cache: Record<string, any> = existsSync(CACHE_PATH) ? JSON.parse(readFileSync(CACHE_PATH, 'utf8')) : {};
const saveCache = () => writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 1));
const hash = (...v: unknown[]) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20);
let spent = 0;

let capP: Promise<import('../src/humanoid/capture.js').Capturer> | undefined;
async function sheet(clip: HumanoidClip): Promise<Buffer> {
  const p = `${OUT}/sheets/${clip.id}.png`;
  if (existsSync(p)) return readFileSync(p);
  capP ??= import('../src/humanoid/capture.js').then((m) => m.createCapturer());
  const png = await (await capP).contactSheet(clip, { title: false });
  writeFileSync(p, png);
  return png;
}

const PREF_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    satisfies: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which animation better satisfies the feedback, given the original prompt?' },
    natural: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more natural and physically plausible?' },
    reason: { type: 'string' },
  },
  required: ['satisfies', 'natural', 'reason'],
};

async function vlmPref(prompt: string, feedback: string, first: Buffer, second: Buffer): Promise<Record<string, string>> {
  const { callVision } = await import('../src/judge/tier3.js');
  const { estimateCost } = await import('../src/judge/pricing.js');
  const text = [
    `Original prompt: "${prompt}". A director watched an animation of this prompt (a plain wooden mannequin) and gave this feedback: "${feedback}".`,
    'Image 1 and image 2 are two candidate animations (3x3 contact sheets, time runs left to right, top to bottom). One of them may be the version the feedback was about, the other a revision.',
    'satisfies: which animation better satisfies this feedback, given the original prompt (it should still perform the prompt)? natural: which looks more natural and physically plausible? Answer "tie" only when genuinely equivalent.',
  ].join('\n');
  for (let i = 0; ; i++) {
    try {
      const v = await callVision({ system: 'You are a senior character animator reviewing revisions against a director\'s notes.', text, images: [first, second], schemaName: 'feedback_pref', schema: PREF_SCHEMA }, {});
      spent += estimateCost(v.model, v.inputTokens, v.outputTokens);
      return v.json as Record<string, string>;
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
}

async function pool<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (next < xs.length) { const i = next++; out[i] = await fn(xs[i], i); } }));
  return out;
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const ms = (x: number) => (Number.isFinite(x) ? (x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(2)} s`) : '–');

async function judge() {
  const rec: Record_ = JSON.parse(readFileSync(REC, 'utf8'));
  const items = rec.items.filter((x) => x.out);
  const errors = rec.items.filter((x) => !x.out);
  // re-compile with the current engine (the recorded clip ids identify the decisions)
  const clipOf = (r: Run) => compileClip(r.decision);
  // VLM pairwise (paid, cached)
  const todo = items.filter((it) => !cache[hash('fb-pref-v1', it.base.clip.id, it.out!.clip.id, it.feedback)]);
  console.log(`[feedback] VLM pairwise: ${todo.length} uncached of ${items.length} (2 calls each, ~$${(todo.length * 0.06).toFixed(2)})`);
  if (todo.length && !has('--yes')) console.log('  dry run: add --yes to spend');
  else if (todo.length) {
    for (const it of todo) { await sheet(clipOf(it.base)); await sheet(clipOf(it.out!)); }
    await pool(todo, 4, async (it) => {
      const a = await sheet(clipOf(it.base)), b = await sheet(clipOf(it.out!));
      const [ab, ba] = await Promise.all([vlmPref(it.prompt, it.feedback, a, b), vlmPref(it.prompt, it.feedback, b, a)]);
      cache[hash('fb-pref-v1', it.base.clip.id, it.out!.clip.id, it.feedback)] = { ab, ba };
      saveCache();
    });
  }
  // per item metrics
  const rows = items.map((it) => {
    const rv = it.out!.revision!;
    const r = rv.route;
    // the fast path escalates to the reviser when its knobs had nothing left to change (e.g. already at max): the
    // routing decision itself was 'fast'
    const escalated = r.path === 'llm' && r.reasons.some((x) => /nothing to change/.test(x));
    const routed = escalated ? 'fast' : r.path;
    const pathOk = routed === it.label.path;
    const aspectOk = it.label.aspects.includes(r.aspect);
    const kwPathOk = it.keyword.path === it.label.path;
    const kwAspectOk = it.label.aspects.includes(it.keyword.aspect);
    const before = clipOf(it.base), after = clipOf(it.out!);
    const realB = judgeRealism(before).score, realA = judgeRealism(after).score;
    const hard = runHumanoidChecks(after, sampleTrace(after, recommendedSampleCount(after)), it.out!.decision).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
    const pref = cache[hash('fb-pref-v1', it.base.clip.id, it.out!.clip.id, it.feedback)] as { ab: Record<string, string>; ba: Record<string, string> } | undefined;
    const verdict = (q: string) => {
      if (!pref) return undefined;
      const o1 = pref.ab[q] === '2' ? 'rev' : pref.ab[q] === '1' ? 'base' : 'tie'; // order 1: base first
      const o2 = pref.ba[q] === '1' ? 'rev' : pref.ba[q] === '2' ? 'base' : 'tie';
      return o1 === o2 ? o1 : 'tie';
    };
    return {
      id: it.id, chain: it.chain, round: it.round, feedback: it.feedback, label: it.label.path, path: r.path, routed, escalated, finalOk: r.path === it.label.path, via: r.via, aspect: r.aspect, pathOk, aspectOk, kwPath: it.keyword.path, kwPathOk, kwAspectOk,
      routeMs: r.latencyMs.route, restageMs: r.latencyMs.restage, totalMs: r.latencyMs.total, costUsd: r.costUsd,
      untouched: rv.changes.untouched.length, identical: rv.changes.identicalUntouched, statuses: rv.changes.beats.map((b) => b.status[0]).join(''),
      realBefore: realB, realAfter: realA, hard, satisfies: verdict('satisfies'), natural: verdict('natural'), reason: pref?.ab.reason,
      explanation: rv.explanation, applied: rv.applied,
    };
  });
  // before/after pairs for inspection
  const sharp = (await import('sharp')).default;
  for (const it of items) {
    const p = `${OUT}/pairs/${it.id}.png`;
    if (existsSync(p)) continue;
    const sa = `${OUT}/sheets/${clipOf(it.base).id}.png`, sb = `${OUT}/sheets/${clipOf(it.out!).id}.png`;
    if (!existsSync(sa) || !existsSync(sb)) continue;
    const ma = await sharp(sa).metadata(), mb = await sharp(sb).metadata();
    const W = ma.width! + mb.width! + 12, H = Math.max(ma.height!, mb.height!) + 40;
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const title = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="40"><text x="8" y="26" font-family="Helvetica" font-size="18" fill="#222">${esc(`${it.id}: "${it.prompt}" + "${it.feedback}"  (left: before, right: after · ${it.out!.revision!.route.path})`)}</text></svg>`);
    await sharp({ create: { width: W, height: H, channels: 3, background: '#f4f1ec' } }).composite([{ input: title, left: 0, top: 0 }, { input: sa, left: 0, top: 40 }, { input: sb, left: ma.width! + 12, top: 40 }]).png().toFile(p);
  }
  // tables
  const by = (path: string) => rows.filter((r) => r.path === path);
  const routeAcc = rows.filter((r) => r.pathOk).length / rows.length;
  const aspectAcc = rows.filter((r) => r.aspectOk).length / rows.length;
  const kwAcc = rows.filter((r) => r.kwPathOk).length / rows.length;
  const kwAspect = rows.filter((r) => r.kwAspectOk).length / rows.length;
  const conf = (lab: string, got: string) => rows.filter((r) => r.label === lab && r.routed === got).length;
  const judged = rows.filter((r) => r.satisfies);
  const tally = (q: 'satisfies' | 'natural', rs = judged) => ({ rev: rs.filter((r) => r[q] === 'rev').length, base: rs.filter((r) => r[q] === 'base').length, tie: rs.filter((r) => r[q] === 'tie').length });
  const untouchedTot = rows.reduce((a, r) => a + r.untouched, 0), identicalTot = rows.reduce((a, r) => a + r.identical, 0);
  const lat = (rs: typeof rows) => `| ${rs.length} | ${ms(pct(rs.map((r) => r.routeMs), 50))} | ${ms(pct(rs.map((r) => r.restageMs), 50))} | ${ms(pct(rs.map((r) => r.totalMs), 50))} | ${ms(pct(rs.map((r) => r.totalMs), 95))} | $${(mean(rs.map((r) => r.costUsd)) || 0).toFixed(4)} |`;
  const s = tally('satisfies'), n = tally('natural');
  const md = [
    `# Feedback loop eval (${rows.length} revisions: ${CASES.length} single-round + ${CHAINS.length}x3 chained; ${errors.length} errors)`, '',
    '## Routing (Decisions API routing questions vs labels; keyword router as a baseline)', '',
    '| | Decisions routing | keyword baseline |', '|---|---|---|',
    `| path accuracy (fast vs LLM) | **${f2(routeAcc)}** (${rows.filter((r) => r.pathOk).length}/${rows.length}) | ${f2(kwAcc)} |`,
    `| aspect accuracy (fb__aspect in the accepted set) | **${f2(aspectAcc)}** | ${f2(kwAspect)} |`,
    `| label fast -> routed fast / LLM | ${conf('fast', 'fast')} / ${conf('fast', 'llm')} | |`,
    `| label LLM -> routed LLM / fast | ${conf('llm', 'llm')} / ${conf('llm', 'fast')} | |`,
    `| fast routes escalated to the reviser (knobs had nothing left to change) | ${rows.filter((r) => r.escalated).map((r) => r.id).join(', ') || 'none'} | |`,
    `| final path = label | ${rows.filter((r) => r.finalOk).length}/${rows.length} | |`, '',
    '## Does the revision address the feedback? (VLM pairwise on contact sheets, both orders; inconsistent = tie)', '',
    '| question | revision wins | before wins | tie | revision win rate (excl. ties) |', '|---|---|---|---|---|',
    `| satisfies the feedback | ${s.rev} | ${s.base} | ${s.tie} | ${f2(s.rev / Math.max(1, s.rev + s.base))} |`,
    `| more natural | ${n.rev} | ${n.base} | ${n.tie} | ${f2(n.rev / Math.max(1, n.rev + n.base))} |`,
    ...(['fast', 'llm'] as const).map((p) => { const t = tally('satisfies', judged.filter((r) => r.path === p)); return `| satisfies, ${p} path only | ${t.rev} | ${t.base} | ${t.tie} | ${f2(t.rev / Math.max(1, t.rev + t.base))} |`; }), '',
    '## Preservation and quality', '',
    `- untouched beats with identical decisions: **${identicalTot}/${untouchedTot}** (${f2(identicalTot / Math.max(1, untouchedTot))}); fast path ${by('fast').reduce((a, r) => a + r.identical, 0)}/${by('fast').reduce((a, r) => a + r.untouched, 0)}, LLM path ${by('llm').reduce((a, r) => a + r.identical, 0)}/${by('llm').reduce((a, r) => a + r.untouched, 0)}`,
    `- realism (tree model, 0-1): before ${f2(mean(rows.map((r) => r.realBefore)))} -> after ${f2(mean(rows.map((r) => r.realAfter)))} (mean delta ${f2(mean(rows.map((r) => r.realAfter - r.realBefore)))}; fast ${f2(mean(by('fast').map((r) => r.realAfter - r.realBefore)))}, LLM ${f2(mean(by('llm').map((r) => r.realAfter - r.realBefore)))})`,
    `- Tier 1 hard fails on revised clips: **${rows.filter((r) => r.hard.length).length}/${rows.length}**${rows.some((r) => r.hard.length) ? ` (${rows.filter((r) => r.hard.length).map((r) => `${r.id}: ${r.hard.join(',')}`).join('; ')})` : ''}`, '',
    '## Latency per route (end to end on the server, sequential)', '',
    '| path | n | route p50 | re-ask / revise+re-stage p50 | total p50 | total p95 | mean cost |', '|---|---|---|---|---|---|---|',
    `| fast (all) ${lat(by('fast'))}`,
    `| fast via chip ${lat(by('fast').filter((r) => r.via === 'chip'))}`,
    `| fast via routing ${lat(by('fast').filter((r) => r.via !== 'chip'))}`,
    `| LLM ${lat(by('llm'))}`, '',
    '## Per revision', '',
    '| id | feedback | label | routed | aspect | beats (k/e/n) | identical untouched | realism before -> after | satisfies | natural | total |', '|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.id} | ${r.feedback} | ${r.label} | ${r.pathOk ? '' : '**'}${r.routed}${r.pathOk ? '' : '**'}${r.escalated ? ' → llm' : ''} (${r.via}) | ${r.aspectOk ? '' : '*'}${r.aspect}${r.aspectOk ? '' : '*'} | ${r.statuses} | ${r.identical}/${r.untouched} | ${f2(r.realBefore)} -> ${f2(r.realAfter)} | ${r.satisfies ?? '–'} | ${r.natural ?? '–'} | ${ms(r.totalMs)} |`),
    ...(errors.length ? ['', '## Errors', '', ...errors.map((e) => `- ${e.id}: ${e.error}`)] : []),
  ].join('\n');
  writeFileSync(`${OUT}/report.md`, md + '\n');
  writeFileSync(`${OUT}/report.json`, JSON.stringify({ rows, routeAcc, aspectAcc, kwAcc, satisfies: s, natural: n, identicalTot, untouchedTot }, null, 1));
  console.log(md);
  console.log(`[feedback] judge spent $${spent.toFixed(3)}`);
  if (capP) await (await capP).close();
}

// ---------------- UI screenshots ----------------
async function ui() {
  const url = val('--url') ?? 'http://localhost:8898/humanoid.html';
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1680, height: 1050 } })).newPage();
  const shot = async (name: string) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/ui-${name}.png` }); console.log(`  ${OUT}/ui-${name}.png`); };
  const settle = async () => page.waitForFunction(() => (document.querySelector('#busy') as HTMLElement).hidden, null, { timeout: 120_000 });
  await page.goto(`${url}?prompt=${encodeURIComponent('Wave hello, then take a bow')}`);
  await page.evaluate(() => localStorage.removeItem('motion-arbiter.feedback.v1'));
  await page.goto(`${url}?prompt=${encodeURIComponent('Wave hello, then take a bow')}`);
  await page.waitForSelector('#feedback:not([hidden])', { timeout: 120_000 });
  await settle();
  await page.waitForTimeout(4000); // judge
  await shot('1-after-run');
  // target beat 1 by clicking its header, then type feedback
  await page.click('#s1 .bt-head[data-beat="0"]');
  await page.fill('#fb-text', 'make the wave bigger and slower');
  await shot('2-feedback-targeted');
  await page.click('.fb-go');
  await page.waitForFunction(() => document.querySelectorAll('.fb-ver').length >= 2, null, { timeout: 120_000 });
  await settle();
  await shot('3-v2-fast-path');
  await page.fill('#fb-text', 'she should look at the door first');
  await page.click('.fb-go');
  await page.waitForFunction(() => document.querySelectorAll('.fb-ver').length >= 3, null, { timeout: 180_000 });
  await settle();
  await page.waitForTimeout(5000);
  await shot('4-v3-llm-path');
  // A/B compare with the parent at the same moment
  await page.click('[data-fb="ab"]');
  await shot('5-ab-showing-v2');
  await page.click('[data-fb="ab"]');
  await page.click('[data-fb="sheets"]').catch(() => {});
  await page.waitForTimeout(3000);
  await shot('6-sheets');
  // revert to v1 and branch with a chip
  await page.click('.fb-ver >> nth=0');
  await settle();
  await page.click('.fb-chip[data-chip="other hand"]');
  await page.waitForFunction(() => document.querySelectorAll('.fb-ver').length >= 4, null, { timeout: 120_000 });
  await settle();
  await shot('7-branch-from-v1-chip');
  // reload keeps the history
  await page.goto(url);
  await page.waitForSelector('#feedback:not([hidden])', { timeout: 60_000 });
  await shot('8-after-reload');
  // edit the prompt, carry the feedback over
  await page.click('.fb-reprompt summary');
  await page.fill('#fb-prompt', 'Wave goodbye, then walk away');
  await page.click('[data-fb="reprompt"]');
  await page.waitForFunction(() => document.querySelectorAll('.fb-ver').length >= 5, null, { timeout: 180_000 });
  await settle();
  await page.waitForTimeout(3000);
  await shot('9-reprompt-carry');
  await browser.close();
}

async function main() {
  if (cmd === 'record') await record();
  else if (cmd === 'judge') await judge();
  else if (cmd === 'ui') await ui();
  else throw new Error('usage: feedback-eval.ts record|judge|ui ...');
}
void main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
