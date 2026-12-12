// Personality pass evaluation (docs/personality.md). Paid steps print an estimate and need --yes; every paid result
// is cached in out/personality/cache.json by a hash of the clip(s) and the question, so re-runs are free.
//
//   npx tsx scripts/personality-eval.ts record-grid [--repeats 2] [--yes]
//       ScriptWriter (with the personality) -> router (ScriptDirector + Decisions API) for ACTIONS x PERSONAS (and no
//       personality), each repeated; -> data/quality/decisions-personality-grid.json
//   npx tsx scripts/personality-eval.ts grid                 out/personality/grid.png (rows personas, cols actions) + per-action sheets
//   npx tsx scripts/personality-eval.ts distinct             style-feature distances (offline) -> out/personality/distinct.json|md
//   npx tsx scripts/personality-eval.ts match [--yes]        VLM matches each clip to its personality (chance 1/N)
//   npx tsx scripts/personality-eval.ts tier3 <name=decisions.json[:strip]>... [--yes]
//       Tier 3 rubric (gpt-5.5) on the eval20 clips of each variant -> out/personality/tier3.json
//   npx tsx scripts/personality-eval.ts pairwise <A=file[:strip]> <B=file[:strip]> [--grid] [--yes]
//       "more personality/appeal" + "more natural", A vs B, both presentation orders, on untitled contact sheets
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { compileClip, poseMeta, sampleTrace } from '../src/humanoid/index.js';
import { createCapturer, type Capturer } from '../src/humanoid/capture.js';
import { recommendedSampleCount } from '../src/humanoid/judge/index.js';
import { runHumanoidTier3 } from '../src/humanoid/judge/tier3.js';
import { callVision as callVision0 } from '../src/judge/tier3.js';

/** callVision with retries (transient network errors on large image requests). */
async function callVision(...a: Parameters<typeof callVision0>): ReturnType<typeof callVision0> {
  for (let i = 0; ; i++) {
    try { return await callVision0(...a); } catch (e) { if (i >= 3) throw e; console.log(`  retry ${i + 1}: ${(e as Error).message.slice(0, 120)}`); await new Promise((r) => setTimeout(r, 3000 * (i + 1))); }
  }
}
import { estimateCost } from '../src/judge/pricing.js';
import { styleDistance, styleFeatures, type StyleFeatures } from '../src/humanoid/personality/features.js';
import { mulberry32 } from '../src/humanoid/personality/apply.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const OUT = 'out/personality';
mkdirSync(`${OUT}/sheets`, { recursive: true });
// GRID_FILE / MATCH_TAG env overrides (match on another recording of the grid, e.g. the liveliness pass's; a tag
// re-asks the cached questions, e.g. after a stage change)
const GRID_FILE = process.env.GRID_FILE ?? 'data/quality/decisions-personality-grid.json';
const MATCH_TAG = process.env.MATCH_TAG ?? '';

export const ACTIONS = [
  { id: 'wave', prompt: 'Waves hello' },
  { id: 'walk', prompt: 'Walks forward' },
  { id: 'sit', prompt: 'Sits down' },
  { id: 'bow', prompt: 'Bows' },
  { id: 'stretch', prompt: 'Stretches' },
];
export const PERSONAS = [
  { id: 'none', text: '' },
  { id: 'shy_kid', text: 'a shy kid' },
  { id: 'grumpy_old_man', text: 'a grumpy old man' },
  { id: 'cocky_athlete', text: 'a cocky athlete' },
  { id: 'bubbly_performer', text: 'a bubbly, theatrical performer' },
  { id: 'exhausted_worker', text: 'an exhausted office worker at the end of a long day' },
  { id: 'regal_queen', text: 'a regal, dignified queen' },
];

// ---------------- cache ----------------
const CACHE_PATH = `${OUT}/cache.json`;
const cache: Record<string, any> = existsSync(CACHE_PATH) ? JSON.parse(readFileSync(CACHE_PATH, 'utf8')) : {};
const saveCache = () => writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 1));
const hash = (...v: unknown[]) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20);
let spent = 0;

async function pool<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (next < xs.length) { const i = next++; out[i] = await fn(xs[i], i); } }));
  return out;
}

// ---------------- variants ----------------
type Entries = Record<string, { prompt: string; decision: SequenceDecision; costUsd?: number; stats?: Record<string, unknown> }>;
const readEntries = (f: string): Entries => JSON.parse(readFileSync(f, 'utf8')).entries;
/** "name=file[:strip]" -> compiled clips per id. ":strip" compiles without the personality profile. */
function variant(spec: string): { name: string; clips: Map<string, { clip: HumanoidClip; decision: SequenceDecision }> } {
  const [name, rest] = spec.split('=');
  const [file, mod] = rest.split(':');
  const clips = new Map<string, { clip: HumanoidClip; decision: SequenceDecision }>();
  for (const [id, e] of Object.entries(readEntries(file))) {
    const decision = mod === 'strip' ? { ...e.decision, personality: undefined } : e.decision;
    clips.set(id, { clip: compileClip(decision), decision });
  }
  return { name, clips };
}

// ---------------- rendering ----------------
let cap: Capturer | undefined;
async function sheet(clip: HumanoidClip): Promise<Buffer> {
  const p = `${OUT}/sheets/${clip.id}.png`;
  if (existsSync(p)) return readFileSync(p);
  cap ??= await createCapturer();
  const png = await cap.contactSheet(clip, { title: false });
  writeFileSync(p, png);
  return png;
}

function requireYes(est: number, what: string): boolean {
  console.log(`[personality] ${what}: estimate ~$${est.toFixed(2)} (uncached calls only)`);
  if (!has('--yes')) { console.log('  dry run: add --yes to spend'); return false; }
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set');
  return true;
}

// ---------------- record-grid ----------------
async function recordGrid() {
  const repeats = Number(val('--repeats') ?? 2);
  const prev: Entries = existsSync(GRID_FILE) ? readEntries(GRID_FILE) : {};
  const jobs = ACTIONS.flatMap((a) => PERSONAS.flatMap((p) => Array.from({ length: repeats }, (_, r) => ({ a, p, r, key: `${a.id}__${p.id}__r${r}` })))).filter((j) => !prev[j.key]);
  if (!requireYes(jobs.length * 0.0065, `record ${jobs.length} grid clips (writer + Decisions)`)) return;
  const { HumanoidRouter, HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRulesProvider, POSE_SLOTS, ScriptWriter, ScriptDirector } = await import('../src/humanoid/direct/index.js');
  const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const entries: Entries = { ...prev };
  await pool(jobs, 4, async ({ a, p, key }) => {
    const writer = new ScriptWriter();
    const t0 = performance.now();
    const plan = await writer.plan(a.prompt, p.text || undefined);
    const decisions = new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: 0 });
    const router = new HumanoidRouter({ primary: new ScriptDirector({ decisions, writer }), escalation: new HumanoidLlmProvider(), fallback: new HumanoidRulesProvider(), tau: 0.5 });
    const d = await router.decide(plan, POSES);
    const costUsd = (plan.costUsd ?? 0) + (d.costUsd ?? 0);
    spent += costUsd;
    const r = d.raw as { primary?: { inputTokens?: number; latencyMs?: number; raw?: { questionCount?: number } } };
    const { raw: _raw, ...slim } = d;
    entries[key] = {
      prompt: a.prompt, decision: { ...slim, raw: {} } as SequenceDecision, costUsd,
      stats: { plannerMs: Math.round(plan.latencyMs), directorMs: Math.round(d.latencyMs), e2eMs: Math.round(performance.now() - t0), plannerInputTokens: writer.last?.inputTokens, plannerOutputTokens: writer.last?.outputTokens, decisionsInputTokens: r.primary?.inputTokens, questions: r.primary?.raw?.questionCount },
    };
    console.log(`  ${key}: ${d.plan.script?.character.archetype ?? '?'} | ${d.personality ? Object.values(d.personality.knobs).join(',') : 'no profile'} | ${d.beats.map((b) => b.flourish?.kind ?? '-').join(',')} $${costUsd.toFixed(4)}`);
  });
  writeFileSync(GRID_FILE, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), entries }, null, 1) + '\n');
  console.log(`[personality] wrote ${GRID_FILE}: ${Object.keys(entries).length} entries, spent $${spent.toFixed(3)}`);
}

// ---------------- grid image ----------------
async function grid() {
  const entries = readEntries(GRID_FILE);
  const sharp = (await import('sharp')).default;
  cap ??= await createCapturer();
  const tw = 150, th = 200, gap = 4, frames = [0.3, 0.55, 0.8];
  const cellW = frames.length * tw + (frames.length - 1) * 2;
  const left = 190, top = 36;
  const W = left + ACTIONS.length * (cellW + gap * 3), H = top + PERSONAS.length * (th + gap * 3);
  const comps: { input: Buffer; left: number; top: number }[] = [];
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const text = (s: string, w: number, h: number, size = 15, weight = 600) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><text x="4" y="${h / 2 + 5}" font-family="Helvetica, Arial" font-size="${size}" font-weight="${weight}" fill="#2b241e">${esc(s)}</text></svg>`);
  ACTIONS.forEach((a, ci) => comps.push({ input: text(`"${a.prompt}"`, cellW, top), left: left + ci * (cellW + gap * 3), top: 0 }));
  for (const [ri, p] of PERSONAS.entries()) {
    const e0 = Object.values(entries).find((_, i) => false); void e0;
    comps.push({ input: text(p.id === 'none' ? '(no personality)' : p.text.replace(/^an? /, '').slice(0, 24), left, th, 14), left: 0, top: top + ri * (th + gap * 3) });
    for (const [ci, a] of ACTIONS.entries()) {
      const e = entries[`${a.id}__${p.id}__r0`];
      if (!e) continue;
      const clip = compileClip(e.decision);
      const tiles = await cap.frames(clip, frames.map((f) => Math.round(clip.durationMs * f)), { width: tw, height: th });
      tiles.forEach((buf, k) => comps.push({ input: buf, left: left + ci * (cellW + gap * 3) + k * (tw + 2), top: top + ri * (th + gap * 3) }));
    }
  }
  const png = await sharp({ create: { width: W, height: H, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toBuffer();
  writeFileSync(`${OUT}/grid.png`, png);
  console.log(`[personality] ${OUT}/grid.png (${W}x${H}); frames at ${frames.map((f) => `${f * 100}%`).join(', ')} of each clip`);
  // per action: rows = personas, 6 frames each (titled), for close inspection
  for (const a of ACTIONS) {
    const rows: Buffer[] = [];
    for (const p of PERSONAS) {
      const e = entries[`${a.id}__${p.id}__r0`];
      if (!e) continue;
      const clip = compileClip(e.decision);
      const tiles = await cap.frames(clip, Array.from({ length: 6 }, (_, i) => Math.round((clip.durationMs * i) / 5)), { width: 170, height: 220 });
      const label = `${p.id === 'none' ? '(none)' : p.text} — ${e.decision.plan.script?.character.archetype ?? ''} · ${e.decision.personality ? Object.entries(e.decision.personality.knobs).filter(([, v]) => !['medium', 'natural', 'neutral', 'none', 'asymmetric', 'arced', 'crisp'].includes(v)).map(([k, v]) => `${k}=${v}`).join(' ') : ''} · ${clip.durationMs} ms`;
      const rw = 6 * 172, rh = 220 + 24;
      rows.push(await sharp({ create: { width: rw, height: rh, channels: 3, background: '#f4f1ec' } })
        .composite([{ input: text(label.slice(0, 150), rw, 24, 12, 500), left: 0, top: 0 }, ...tiles.map((b, i) => ({ input: b, left: i * 172, top: 24 }))]).png().toBuffer());
    }
    const rh = 244;
    const img = await sharp({ create: { width: 6 * 172, height: rows.length * rh, channels: 3, background: '#f4f1ec' } }).composite(rows.map((b, i) => ({ input: b, left: 0, top: i * rh }))).png().toBuffer();
    writeFileSync(`${OUT}/action-${a.id}.png`, img);
  }
  console.log(`[personality] ${OUT}/action-<id>.png per action`);
}

// ---------------- distinctness (offline) ----------------
function distinct() {
  const entries = readEntries(GRID_FILE);
  const feats = new Map<string, StyleFeatures>();
  const clipOf = (key: string, mod?: 'strip' | { profileFrom: string }) => {
    const e = entries[key];
    if (!e) return undefined;
    let d = e.decision;
    if (mod === 'strip') d = { ...d, personality: undefined };
    else if (mod) d = { ...d, personality: entries[mod.profileFrom]?.decision.personality };
    return compileClip(d);
  };
  const feat = (k: string, mod?: 'strip' | { profileFrom: string }) => {
    const id = `${k}|${JSON.stringify(mod ?? null)}`;
    if (!feats.has(id)) { const c = clipOf(k, mod); if (c) feats.set(id, styleFeatures(c)); }
    return feats.get(id);
  };
  const named = PERSONAS.filter((p) => p.id !== 'none');
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  const rows: Record<string, unknown>[] = [];
  for (const a of ACTIONS) {
    const between: number[] = [], within: number[] = [], vsNone: number[] = [], knobsOnly: number[] = [], scriptOnly: number[] = [];
    for (let i = 0; i < named.length; i++) {
      const fi0 = feat(`${a.id}__${named[i].id}__r0`), fi1 = feat(`${a.id}__${named[i].id}__r1`);
      if (fi0 && fi1) within.push(styleDistance(fi0, fi1));
      const fn = feat(`${a.id}__none__r0`);
      if (fi0 && fn) vsNone.push(styleDistance(fi0, fn));
      for (let j = i + 1; j < named.length; j++) {
        for (const r of ['r0', 'r1']) {
          const x = feat(`${a.id}__${named[i].id}__${r}`), y = feat(`${a.id}__${named[j].id}__${r}`);
          if (x && y) between.push(styleDistance(x, y));
        }
        // System 0 only: the no-personality clip's decisions with each persona's profile swapped in
        const kx = feat(`${a.id}__none__r0`, { profileFrom: `${a.id}__${named[i].id}__r0` }), ky = feat(`${a.id}__none__r0`, { profileFrom: `${a.id}__${named[j].id}__r0` });
        if (kx && ky) knobsOnly.push(styleDistance(kx, ky));
        // script + System 1 poses only: personality profile stripped
        const sx = feat(`${a.id}__${named[i].id}__r0`, 'strip'), sy = feat(`${a.id}__${named[j].id}__r0`, 'strip');
        if (sx && sy) scriptOnly.push(styleDistance(sx, sy));
      }
    }
    rows.push({ action: a.id, between: mean(between), within: mean(within), ratio: mean(between) / mean(within), vsNone: mean(vsNone), knobsOnly: mean(knobsOnly), scriptOnly: mean(scriptOnly) });
  }
  // per persona feature means (r0+r1 over actions) for the table
  const perPersona = PERSONAS.map((p) => {
    const fs = ACTIONS.flatMap((a) => ['r0', 'r1'].map((r) => feat(`${a.id}__${p.id}__${r}`)).filter((f): f is StyleFeatures => !!f));
    const m = (k: keyof StyleFeatures) => mean(fs.map((f) => f[k] as number).filter((x) => typeof x === 'number'));
    return { persona: p.id, durationMs: m('durationMs'), chestPitch: m('chestPitch'), headPitch: m('headPitch'), headRoll: m('headRoll'), wristReach: m('wristReach'), wristAboveShoulder: m('wristAboveShoulder'), meanSpeed: m('meanSpeed'), hipDip: m('hipDip') };
  });
  const f2 = (x: unknown) => (typeof x === 'number' ? x.toFixed(2) : String(x));
  const md = [
    '# Personality distinctness (style-feature distance, normalised RMS; see src/humanoid/personality/features.ts)', '',
    '| action | between personas | same persona, re-run | ratio | persona vs none | System 0 only (profile swap) | script/poses only (profile stripped) |', '|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.action} | ${f2(r.between)} | ${f2(r.within)} | ${f2(r.ratio)} | ${f2(r.vsNone)} | ${f2(r.knobsOnly)} | ${f2(r.scriptOnly)} |`),
    '', '| persona | duration ms | chest pitch° | head pitch° | head roll° | wrist reach m | wrist above shoulder m | mean speed m/s | hip dip m |', '|---|---|---|---|---|---|---|---|---|',
    ...perPersona.map((p) => `| ${p.persona} | ${Math.round(p.durationMs)} | ${f2(p.chestPitch)} | ${f2(p.headPitch)} | ${f2(p.headRoll)} | ${f2(p.wristReach)} | ${f2(p.wristAboveShoulder)} | ${f2(p.meanSpeed)} | ${f2(p.hipDip)} |`),
  ].join('\n');
  writeFileSync(`${OUT}/distinct.md`, md + '\n');
  writeFileSync(`${OUT}/distinct.json`, JSON.stringify({ rows, perPersona }, null, 1));
  console.log(md);
}

// ---------------- VLM matching ----------------
async function match() {
  const entries = readEntries(GRID_FILE);
  const named = PERSONAS.filter((p) => p.id !== 'none');
  const reps = ['r0', 'r1'];
  const jobs = ACTIONS.flatMap((a) => reps.map((r) => ({ a, r })));
  const letters = 'ABCDEFGH'.slice(0, named.length).split('');
  if (!requireYes(jobs.length * 0.06, `VLM matching, ${jobs.length} calls x ${named.length} sheets`)) return;
  const results: { action: string; rep: string; correct: number; n: number; detail: string[] }[] = [];
  for (const { a, r } of jobs) {
    const clips = named.map((p) => ({ p, e: entries[`${a.id}__${p.id}__${r}`] })).filter((x) => x.e);
    const rnd = mulberry32(clips.length * 1000 + a.id.length * 31 + r.length + a.id.charCodeAt(0) + Number(r.slice(1)) * 7);
    const imgOrder = [...clips].sort(() => rnd() - 0.5);
    const descOrder = [...clips.map((c) => c.p)].sort(() => rnd() - 0.5);
    const compiled = imgOrder.map((c) => compileClip(c.e.decision));
    const key = hash('match-v1', ...(MATCH_TAG ? [MATCH_TAG] : []), a.id, r, compiled.map((c) => c.id), descOrder.map((p) => p.id));
    let res = cache[key];
    if (!res) {
      const sheets = [];
      for (const c of compiled) sheets.push(await sheet(c));
      const text = [
        `Prompt for every clip: "${a.prompt}". Each image is one animation of a plain wooden mannequin (3x3 contact sheet, time runs left to right, top to bottom).`,
        `The ${clips.length} animations were made for these ${clips.length} different characters (each used exactly once):`,
        ...descOrder.map((p, i) => `${letters[i]}: ${p.text}`),
        'Match each image to the character it portrays, from posture, gesture size, timing and mannerisms. Use each letter once.',
      ].join('\n');
      const schema = { type: 'object', additionalProperties: false, properties: { matches: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { image: { type: 'integer' }, character: { type: 'string', enum: letters }, why: { type: 'string' } }, required: ['image', 'character', 'why'] } } }, required: ['matches'] };
      const v = await callVision({ system: 'You are a senior character animator. You read character and attitude from body language.', text, images: sheets, schemaName: 'persona_match', schema }, {});
      const cost = estimateCost(v.model, v.inputTokens, v.outputTokens);
      spent += cost;
      res = { json: v.json, cost, model: v.model };
      cache[key] = res;
      saveCache();
    }
    const m = (res.json as { matches: { image: number; character: string; why: string }[] }).matches;
    let correct = 0;
    const detail: string[] = [];
    imgOrder.forEach((c, i) => {
      const got = m.find((x) => x.image === i + 1)?.character;
      const want = letters[descOrder.indexOf(c.p)];
      if (got === want) correct++;
      detail.push(`${c.p.id}:${got === want ? 'ok' : `as ${descOrder[letters.indexOf(got ?? '')]?.id ?? '?'}`}`);
    });
    results.push({ action: a.id, rep: r, correct, n: clips.length, detail });
    console.log(`  ${a.id}/${r}: ${correct}/${clips.length} (${detail.join(' ')})`);
  }
  const tot = results.reduce((s, x) => s + x.correct, 0), n = results.reduce((s, x) => s + x.n, 0);
  console.log(`[personality] VLM matching accuracy ${tot}/${n} = ${(tot / n).toFixed(2)} (chance ${(1 / named.length).toFixed(2)}); spent $${spent.toFixed(3)}`);
  writeFileSync(`${OUT}/match${MATCH_TAG ? `-${MATCH_TAG}` : ''}.json`, JSON.stringify({ accuracy: tot / n, chance: 1 / named.length, results }, null, 1));
}

// ---------------- Tier 3 rubric ----------------
async function tier3() {
  const specs = argv.slice(1).filter((x) => x.includes('='));
  const vs = specs.map(variant);
  const jobs = vs.flatMap((v) => [...v.clips.entries()].map(([id, x]) => ({ v: v.name, id, ...x, key: hash('tier3-v1', x.clip.id, x.decision.plan.beats) })));
  const todo = jobs.filter((j) => !cache[j.key]);
  if (!requireYes(todo.length * 0.03, `Tier 3 rubric on ${todo.length} uncached clips (${jobs.length} total)`)) return;
  for (const j of todo) await sheet(j.clip); // render serially (one browser)
  await pool(todo, 4, async (j) => {
    const args = { clip: j.clip, trace: sampleTrace(j.clip, recommendedSampleCount(j.clip)), decision: j.decision, sheetPng: await sheet(j.clip) };
    let r: Awaited<ReturnType<typeof runHumanoidTier3>> | undefined;
    for (let i = 0; !r; i++) {
      try { r = await runHumanoidTier3(args); } catch (e) { if (i >= 3) throw e; await new Promise((res) => setTimeout(res, 3000 * (i + 1))); }
    }
    spent += r.costUsd ?? 0;
    cache[j.key] = { scores: r.scores, critique: r.critique, cost: r.costUsd };
  });
  saveCache();
  const out: Record<string, Record<string, number>> = {};
  for (const v of vs) {
    const rs = jobs.filter((j) => j.v === v.name).map((j) => cache[j.key].scores as Record<string, number>);
    out[v.name] = Object.fromEntries(Object.keys(rs[0]).map((k) => [k, rs.reduce((s, x) => s + x[k], 0) / rs.length]));
    out[v.name].mean = Object.values(out[v.name]).reduce((a, b) => a + b, 0) / Object.keys(rs[0]).length;
  }
  const prev = existsSync(`${OUT}/tier3.json`) ? JSON.parse(readFileSync(`${OUT}/tier3.json`, 'utf8')) : {};
  writeFileSync(`${OUT}/tier3.json`, JSON.stringify({ ...prev, ...out }, null, 1));
  for (const [n, s] of Object.entries(out)) console.log(`  ${n.padEnd(22)} ${Object.entries(s).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(' | ')}`);
  console.log(`[personality] Tier 3 spent $${spent.toFixed(3)}`);
}

// ---------------- pairwise preference ----------------
const PREF_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    personality: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which reads as a specific character with more personality and appeal?' },
    natural: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more natural and physically plausible?' },
    overall: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which has more personality/appeal while still looking natural?' },
    reason: { type: 'string' },
  },
  required: ['personality', 'natural', 'overall', 'reason'],
};

async function pairwise() {
  const specs = argv.slice(1).filter((x) => x.includes('='));
  if (specs.length !== 2) throw new Error('pairwise needs A=file[:strip] B=file[:strip]');
  const [A, B] = specs.map(variant);
  const ids = [...A.clips.keys()].filter((id) => B.clips.has(id) && (!val('--only') || val('--only')!.split(',').includes(id)));
  const todo = ids.filter((id) => !cache[hash('pref-v1', A.clips.get(id)!.clip.id, B.clips.get(id)!.clip.id)]);
  if (!requireYes(todo.length * 0.07, `pairwise ${A.name} vs ${B.name} on ${todo.length} uncached prompts (2 orders each)`)) return;
  for (const id of todo) { await sheet(A.clips.get(id)!.clip); await sheet(B.clips.get(id)!.clip); }
  const ask = async (prompt: string, first: Buffer, second: Buffer) => {
    const text = [
      `Prompt: "${prompt}". Two candidate animations of the same prompt on a plain wooden mannequin. Image 1 is candidate 1, image 2 is candidate 2; each is a 3x3 contact sheet, time runs left to right, top to bottom.`,
      'Judge as a character animator. personality: which reads as a specific character with attitude and appeal (posture, gesture size, timing, overlap, small mannerisms) rather than a generic mannequin? natural: which looks more natural and physically plausible? overall: which has more personality/appeal while still looking natural? Answer "tie" only when genuinely equivalent.',
    ].join('\n');
    const v = await callVision({ system: 'You are a senior character animator comparing two humanoid animations of the same prompt.', text, images: [first, second], schemaName: 'personality_pref', schema: PREF_SCHEMA }, {});
    spent += estimateCost(v.model, v.inputTokens, v.outputTokens);
    return v.json as Record<string, string>;
  };
  await pool(todo, 4, async (id) => {
    const a = A.clips.get(id)!, b = B.clips.get(id)!;
    const sa = await sheet(a.clip), sb = await sheet(b.clip);
    const [ab, ba] = await Promise.all([ask(a.decision.prompt, sa, sb), ask(a.decision.prompt, sb, sa)]);
    cache[hash('pref-v1', a.clip.id, b.clip.id)] = { ab, ba };
  });
  saveCache();
  const tally: Record<string, { A: number; B: number; tie: number; orderA: number; orderB: number }> = {};
  const rows: string[] = [];
  for (const id of ids) {
    const { ab, ba } = cache[hash('pref-v1', A.clips.get(id)!.clip.id, B.clips.get(id)!.clip.id)];
    const cells: string[] = [];
    for (const q of ['personality', 'natural', 'overall']) {
      const o1 = ab[q] === '1' ? 'A' : ab[q] === '2' ? 'B' : 'tie';
      const o2 = ba[q] === '1' ? 'B' : ba[q] === '2' ? 'A' : 'tie';
      const w = o1 === o2 ? o1 : 'tie';
      const t = (tally[q] ??= { A: 0, B: 0, tie: 0, orderA: 0, orderB: 0 });
      t[w as 'A' | 'B' | 'tie']++;
      for (const o of [o1, o2]) { if (o === 'A') t.orderA++; if (o === 'B') t.orderB++; }
      cells.push(w === 'A' ? A.name : w === 'B' ? B.name : 'tie');
    }
    rows.push(`| ${id} | ${cells.join(' | ')} |`);
  }
  const md = [
    `# Pairwise preference: A = ${A.name} vs B = ${B.name} (${ids.length} prompts, both orders; inconsistent = tie)`, '',
    '| question | A wins | B wins | tie | per-order verdicts A / B (of ' + ids.length * 2 + ') |', '|---|---|---|---|---|',
    ...Object.entries(tally).map(([q, t]) => `| ${q} | ${t.A} | ${t.B} | ${t.tie} | ${t.orderA} / ${t.orderB} |`),
    '', '| prompt | personality | natural | overall |', '|---|---|---|---|', ...rows,
  ].join('\n');
  const name = val('--name') ?? `pairwise-${A.name}-vs-${B.name}`;
  writeFileSync(`${OUT}/${name}.md`, md + '\n');
  console.log(md);
  console.log(`[personality] pairwise spent $${spent.toFixed(3)}`);
}

async function main() {
  try {
    if (cmd === 'record-grid') await recordGrid();
    else if (cmd === 'grid') await grid();
    else if (cmd === 'distinct') distinct();
    else if (cmd === 'match') await match();
    else if (cmd === 'tier3') await tier3();
    else if (cmd === 'pairwise') await pairwise();
    else throw new Error('usage: personality-eval.ts record-grid|grid|distinct|match|tier3|pairwise ...');
  } finally {
    await cap?.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
