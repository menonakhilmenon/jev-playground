// Visual self-correct evaluation (docs/selfcorrect.md). Everything paid is cached in out/selfcorrect/.
//
//   npx tsx scripts/selfcorrect-eval.ts record [--only id,id] [--fresh] [--no-ref]
//       Base runs (server pipeline in-process: ScriptWriter fast -> router, fixed seed) for the signature-pose / dance
//       prompts, then HumanoidService.selfCorrect (3 rounds, reference images allowed unless --no-ref)
//       -> out/selfcorrect/record.json
//   npx tsx scripts/selfcorrect-eval.ts session [--fresh]
//       The user's gangnam session: v1 "do the gangnam style" + 3 feedback rounds, OLD (revise only) vs NEW
//       (self-correct after generation and after every revise, feedback as extra checks) -> out/selfcorrect/session.json
//   npx tsx scripts/selfcorrect-eval.ts eval20 [--rounds 2]
//       The 20 eval-set prompts (data/quality/decisions-lively.json decisions), self-correct on vs off: Tier 1 + realism
//       (no reference images) -> out/selfcorrect/eval20.json
//   npx tsx scripts/selfcorrect-eval.ts judge [--yes]
//       Tables: verifier pass rates before/after, VLM pairwise (gpt vision on untitled contact sheets, both orders,
//       inconsistent = tie) "which better shows <prompt / feedback>?" + "more natural", correction levels, rounds,
//       latency, Tier 1 hard fails, realism -> out/selfcorrect/report.md|json, before/after strips in out/selfcorrect/pairs/
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileClip, sampleTrace } from '../src/humanoid/index.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { keyMoments, type SelfCorrectReport, type SCLevel, SC_LEVELS } from '../src/humanoid/direct/selfcorrect.js';
import type { RevisionInfo } from '../src/humanoid/direct/revise.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const OUT = 'out/selfcorrect';
for (const d of ['sheets', 'pairs']) mkdirSync(`${OUT}/${d}`, { recursive: true });
const SEED = 4242;

export const PROMPTS: Record<string, string> = {
  gangnam: 'do the gangnam style',
  dab: 'do a dab',
  ymca: 'do the YMCA dance',
  disco: 'do the disco point',
  superhero: 'strike a superhero landing pose',
  salute_march: 'salute, then march in place',
  macarena: 'do a macarena-like arm sequence',
  jacks: 'do jumping jacks',
  chicken: 'do the chicken dance flaps',
  air_guitar: 'play air guitar',
  shrug_palms: 'shrug with palms up',
  facepalm: 'facepalm',
  thinker: 'thinking pose with hand on chin',
  victory_v: 'raise both arms in a victory V',
  floss: 'do the floss dance',
  point_sky: 'point up at the sky with the left hand',
};
export const SESSION = { prompt: 'do the gangnam style', feedback: ['the ending part looks super weird', "i still don't see the signature one hand above head and other forward step motion", 'it looks nothing like the original'] };

type Run = { prompt: string; decision: SequenceDecision; clip: HumanoidClip; ts: number; selfCorrect?: SelfCorrectReport; revision?: RevisionInfo };
interface Item { id: string; prompt: string; before: Run; after?: { decision: SequenceDecision; clip: HumanoidClip }; report?: SelfCorrectReport; ms?: number; error?: string }

const read = <T>(p: string, d: T): T => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : d);
const reg = (d: SequenceDecision) => { for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp); };
const compile = (d: SequenceDecision) => { reg(d); return compileClip(d); };

async function service() {
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const dir = mkdtempSync(join(tmpdir(), 'sc-eval-'));
  return new HumanoidService({ statePath: join(dir, 'state.json'), offlineJudge: true, log: (m) => { if (/self-correct|planner|revise|selfcorrect/.test(m)) console.log(`  [svc] ${m}`); } });
}

// ---------------- record ----------------
async function record() {
  const REC = `${OUT}/record.json`;
  const prev = has('--fresh') ? { items: [] as Item[] } : read(REC, { items: [] as Item[] });
  const only = val('--only')?.split(',');
  const svc = await service();
  const items = prev.items.filter((x) => !only || !only.includes(x.id));
  const done = new Set(items.filter((x) => x.after).map((x) => x.id));
  for (const [id, prompt] of Object.entries(PROMPTS)) {
    if (done.has(id) || (only && !only.includes(id))) continue;
    console.log(`${id}: "${prompt}"`);
    const before = (await svc.run({ prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: SEED })) as Run;
    const t0 = performance.now();
    try {
      const sc = await svc.selfCorrect(before.decision, { rounds: 3, allowReference: !has('--no-ref') });
      const ms = performance.now() - t0;
      items.push({ id, prompt, before, after: { decision: sc.decision, clip: compile(sc.decision) }, report: sc.report, ms });
      console.log(`  ${sc.report.initialScore.toFixed(2)} -> ${sc.report.finalScore.toFixed(2)} (${sc.report.stopReason}) ${Math.round(ms)} ms $${sc.report.costUsd.toFixed(4)} levels ${JSON.stringify(sc.report.acceptedLevels)}`);
    } catch (e) {
      items.push({ id, prompt, before, error: (e as Error).message });
      console.log(`  ERROR ${(e as Error).message}`);
    }
    writeFileSync(REC, JSON.stringify({ items }));
  }
  writeFileSync(REC, JSON.stringify({ items }));
  await svc.drain();
  await svc.close();
}

// ---------------- the user's session ----------------
interface SessionRec { v1: Run; old: Run[]; neu: Run[]; v1sc?: Run }
async function session() {
  const P = `${OUT}/session.json`;
  const rec: SessionRec = has('--fresh') ? ({} as SessionRec) : read(P, {} as SessionRec);
  const svc = await service();
  const save = () => writeFileSync(P, JSON.stringify(rec));
  rec.v1 ??= (await svc.run({ prompt: SESSION.prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: SEED })) as Run;
  save();
  const strip = (r: Run) => { const { revision: _r, selfCorrect: _s, ...base } = r; return base; };
  // OLD: revise only (what the user got)
  rec.old ??= [];
  for (let k = rec.old.length; k < SESSION.feedback.length; k++) {
    const base = k ? rec.old[k - 1] : rec.v1;
    console.log(`old v${k + 2}: "${SESSION.feedback[k]}"`);
    rec.old.push((await svc.revise({ sessionId: 's_old', baseVersionId: `v_${base.clip.id}`, base: strip(base), feedback: SESSION.feedback[k], history: SESSION.feedback.slice(0, k) })) as Run);
    console.log(`  ${rec.old[k].revision!.route.path} ${Math.round(rec.old[k].revision!.route.latencyMs.total)} ms`);
    save();
  }
  // NEW: self-correct after generation, then every revise with self-correct (the feedback becomes checks)
  if (!rec.v1sc) {
    console.log('new v1 + self-correct');
    const t0 = performance.now();
    const sc = await svc.selfCorrect(rec.v1.decision, { rounds: 3, allowReference: true });
    rec.v1sc = { prompt: rec.v1.prompt, decision: sc.decision, clip: compile(sc.decision), ts: Date.now(), selfCorrect: sc.report };
    console.log(`  ${sc.report.initialScore.toFixed(2)} -> ${sc.report.finalScore.toFixed(2)} ${Math.round(performance.now() - t0)} ms`);
    save();
  }
  rec.neu ??= [];
  for (let k = rec.neu.length; k < SESSION.feedback.length; k++) {
    const base = k ? rec.neu[k - 1] : rec.v1sc!;
    console.log(`new v${k + 2}: "${SESSION.feedback[k]}"`);
    const t0 = performance.now();
    const r = (await svc.revise({ sessionId: 's_new', baseVersionId: `v_${base.clip.id}`, base: strip(base), feedback: SESSION.feedback[k], history: SESSION.feedback.slice(0, k), selfCorrect: { rounds: 3, allowReference: true } })) as Run;
    rec.neu.push(r);
    const sc = r.revision?.selfCorrect;
    console.log(`  ${r.revision!.route.path} + self-correct ${sc ? `${sc.initialScore.toFixed(2)} -> ${sc.finalScore.toFixed(2)} (${sc.stopReason})` : 'n/a'} ${Math.round(performance.now() - t0)} ms`);
    save();
  }
  await svc.drain();
  await svc.close();
}

// ---------------- eval20 (realism / Tier 1 with self-correct on) ----------------
async function eval20() {
  const P = `${OUT}/eval20.json`;
  const prev = read(P, { items: [] as { id: string; prompt: string; before: SequenceDecision; after?: SequenceDecision; report?: SelfCorrectReport; error?: string }[] });
  const file = JSON.parse(readFileSync('data/quality/decisions-lively.json', 'utf8')) as { entries: Record<string, { prompt: string; decision: SequenceDecision }> };
  const svc = await service();
  const done = new Set(prev.items.filter((x) => x.after).map((x) => x.id));
  const items = prev.items.filter((x) => done.has(x.id));
  for (const [id, e] of Object.entries(file.entries)) {
    if (done.has(id)) continue;
    if (!e.decision.plan.script) { items.push({ id, prompt: e.prompt, before: e.decision, error: 'no script' }); continue; }
    console.log(`${id}: "${e.prompt}"`);
    try {
      const sc = await svc.selfCorrect(e.decision, { rounds: Number(val('--rounds') ?? 2), allowReference: false, allowScript: false });
      items.push({ id, prompt: e.prompt, before: e.decision, after: sc.decision, report: sc.report });
      console.log(`  ${sc.report.initialScore.toFixed(2)} -> ${sc.report.finalScore.toFixed(2)} (${sc.report.stopReason}) ${Math.round(sc.report.latencyMs)} ms`);
    } catch (err) {
      items.push({ id, prompt: e.prompt, before: e.decision, error: (err as Error).message });
    }
    writeFileSync(P, JSON.stringify({ items }));
  }
  writeFileSync(P, JSON.stringify({ items }));
  await svc.close();
}

// ---------------- judge ----------------
const CACHE_PATH = `${OUT}/cache.json`;
const cache: Record<string, any> = read(CACHE_PATH, {});
const saveCache = () => writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 1));
const hash = (...v: unknown[]) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20);
let spent = 0;
let capP: Promise<import('../src/humanoid/capture.js').Capturer> | undefined;
const cap = () => (capP ??= import('../src/humanoid/capture.js').then((m) => m.createCapturer()));
async function sheet(clip: HumanoidClip): Promise<Buffer> {
  const p = `${OUT}/sheets/${clip.id}.png`;
  if (existsSync(p)) return readFileSync(p);
  const png = await (await cap()).contactSheet(clip, { title: false });
  writeFileSync(p, png);
  return png;
}
/** Before/after strip: key moment of every beat, before on top, after below. */
async function pairStrip(name: string, a: { d: SequenceDecision; clip: HumanoidClip }, b: { d: SequenceDecision; clip: HumanoidClip }): Promise<string> {
  const p = `${OUT}/pairs/${name}.png`;
  if (existsSync(p)) return p;
  const sharp = (await import('sharp')).default;
  const c = await cap();
  const rows: Buffer[][] = [];
  for (const x of [a, b]) {
    const m = keyMoments(x.clip, x.d.beats);
    const times = x.d.beats.flatMap((bb) => m.get(bb.beatIndex)!);
    rows.push(await c.frames(x.clip, times, { view: 'front34', width: 300, height: 360 }));
  }
  const W = Math.max(...rows.map((r) => r.length)) * 304 + 4, H = 2 * 364 + 4;
  const comps = rows.flatMap((r, ri) => r.map((input, k) => ({ input, left: 4 + k * 304, top: 4 + ri * 364 })));
  await sharp({ create: { width: W, height: H, channels: 3, background: '#555' } }).composite(comps).png().toFile(p);
  return p;
}

const PREF_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    shows: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which animation better shows the requested action (and the feedback, if given)?' },
    natural: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more natural and physically plausible?' },
    reason: { type: 'string' },
  },
  required: ['shows', 'natural', 'reason'],
};
async function vlmPref(prompt: string, feedback: string | undefined, first: Buffer, second: Buffer): Promise<Record<string, string>> {
  const { callVision } = await import('../src/judge/tier3.js');
  const { estimateCost } = await import('../src/judge/pricing.js');
  const text = [
    `Requested action: "${prompt}".${feedback ? ` A director also gave this feedback on an earlier version: "${feedback}".` : ''}`,
    'Image 1 and image 2 are two candidate animations of a plain wooden mannequin (3x3 contact sheets, time runs left to right, top to bottom).',
    `shows: which better shows the requested action${feedback ? ' and satisfies the feedback' : ''}, recognisably (signature poses, the right moves)? natural: which looks more natural and physically plausible? Answer "tie" only when genuinely equivalent.`,
  ].join('\n');
  for (let i = 0; ; i++) {
    try {
      const v = await callVision({ system: 'You are a senior character animator and choreographer reviewing animations.', text, images: [first, second], schemaName: 'sc_pref', schema: PREF_SCHEMA }, {});
      spent += estimateCost(v.model, v.inputTokens, v.outputTokens);
      return v.json as Record<string, string>;
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
}
/** Both orders; 'after' / 'before' / 'tie' (inconsistent orders = tie). */
async function pairwise(prompt: string, feedback: string | undefined, before: HumanoidClip, after: HumanoidClip): Promise<{ shows: string; natural: string; reasons: string[] } | undefined> {
  const key = hash('sc-pref-v1', before.id, after.id, prompt, feedback ?? '');
  if (!cache[key]) {
    if (!has('--yes')) return undefined;
    const [sb, sa] = [await sheet(before), await sheet(after)];
    cache[key] = { ab: await vlmPref(prompt, feedback, sb, sa), ba: await vlmPref(prompt, feedback, sa, sb) };
    saveCache();
  }
  const { ab, ba } = cache[key] as { ab: Record<string, string>; ba: Record<string, string> };
  const v = (q: string) => {
    const x = ab[q] === '2' ? 'after' : ab[q] === '1' ? 'before' : 'tie';
    const y = ba[q] === '1' ? 'after' : ba[q] === '2' ? 'before' : 'tie';
    return x === y ? x : 'tie';
  };
  return { shows: v('shows'), natural: v('natural'), reasons: [ab.reason, ba.reason] };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const ms = (x: number) => (Number.isFinite(x) ? (x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(1)} s`) : '–');
const hard = (clip: HumanoidClip, d: SequenceDecision) => runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
const partPass = (r: SelfCorrectReport, which: 'first' | 'last') => {
  const round = which === 'first' ? r.rounds[0] : r.final ?? r.rounds[0];
  // the best version's verify: for partial rounds the accepted beats' checks
  const cs = round.beats.flatMap((b) => b.checks).filter((c) => c.kind === 'part' || c.kind === 'feature' || c.kind === 'angle');
  return { pass: cs.filter((c) => c.pass).length, total: cs.length };
};

async function judge() {
  const rec = read(`${OUT}/record.json`, { items: [] as Item[] });
  const ses = read(`${OUT}/session.json`, {} as SessionRec);
  const e20 = read(`${OUT}/eval20.json`, { items: [] as { id: string; prompt: string; before: SequenceDecision; after?: SequenceDecision; report?: SelfCorrectReport }[] });
  const lines: string[] = ['# Self-correct eval', '', `Generated ${new Date().toISOString()} by scripts/selfcorrect-eval.ts.`, ''];
  const json: Record<string, unknown> = {};

  // ---- prompts ----
  const ok = rec.items.filter((x) => x.after && x.report);
  const rows: string[] = [];
  const lv = Object.fromEntries(SC_LEVELS.map((l) => [l, { tried: 0, kept: 0 }])) as Record<SCLevel, { tried: number; kept: number }>;
  const roundsMs: number[] = [], totalMs: number[] = [], verifyMs: number[] = [], correctMs: number[] = [];
  let ppB = 0, ppBt = 0, ppA = 0, ppAt = 0, allB = 0, allBt = 0, allA = 0, allAt = 0;
  const pw: { shows: string; natural: string }[] = [];
  const realB: number[] = [], realA: number[] = [];
  let hardB = 0, hardA = 0;
  for (const it of ok) {
    const r = it.report!;
    for (const rd of r.rounds) for (const c of rd.corrections) { lv[c.level].tried++; if (c.accepted) lv[c.level].kept++; }
    for (const rd of r.rounds.slice(1)) { roundsMs.push(rd.latencyMs.total); verifyMs.push(rd.latencyMs.capture + rd.latencyMs.verify); correctMs.push(rd.latencyMs.correct); }
    totalMs.push(r.latencyMs);
    const b = partPass(r, 'first'), a = partPass(r, 'last');
    ppB += b.pass; ppBt += b.total; ppA += a.pass; ppAt += a.total;
    allB += r.checks.before.pass; allBt += r.checks.before.total; allA += r.checks.after.pass; allAt += r.checks.after.total;
    const beforeClip = compile(it.before.decision), afterClip = compile(it.after!.decision);
    const p = beforeClip.id === afterClip.id ? { shows: 'tie', natural: 'tie', reasons: ['unchanged'] } : await pairwise(it.prompt, undefined, beforeClip, afterClip);
    if (p) pw.push(p);
    realB.push(judgeRealism(beforeClip).score); realA.push(judgeRealism(afterClip).score);
    const hb = hard(beforeClip, it.before.decision), ha = hard(afterClip, it.after!.decision);
    hardB += hb.length ? 1 : 0; hardA += ha.length ? 1 : 0;
    if (beforeClip.id !== afterClip.id) await pairStrip(it.id, { d: it.before.decision, clip: beforeClip }, { d: it.after!.decision, clip: afterClip });
    const accepted = r.rounds.flatMap((x) => x.corrections.filter((c) => c.accepted).map((c) => `b${c.beat + 1}${c.part ? ` ${c.part.replace('_', ' ')}` : ''} ${c.level}`));
    rows.push(`| ${it.id} | ${f2(r.initialScore)} → ${f2(r.finalScore)} | ${b.pass}/${b.total} → ${a.pass}/${a.total} | ${r.bestRound}/${r.rounds.length - 1} | ${accepted.join(', ') || '–'} | ${p ? `${p.shows} / ${p.natural}` : '(not judged)'} | ${ms(r.latencyMs)} | ${ha.length ? ha.join(',') : '0'} |`);
  }
  const cnt = (q: 'shows' | 'natural', v: string) => pw.filter((x) => x[q] === v).length;
  lines.push(`## Signature-pose / dance prompts (${ok.length})`, '',
    'Self-correct: 3 rounds max, reference images allowed. Verifier = the Decisions API checks the loop optimises (biased: the guard selects on it); pairwise = GPT vision on untitled contact sheets, both orders (independent).', '',
    '| prompt | verify score | part checks pass | best round / rounds | accepted corrections | pairwise shows / natural (winner) | latency | Tier 1 hard fails after |', '|---|---|---|---|---|---|---|---|', ...rows, '',
    '| metric | before | after |', '|---|---|---|',
    `| per-part check pass rate (verifier) | ${f2(ppB / ppBt)} (${ppB}/${ppBt}) | ${f2(ppA / ppAt)} (${ppA}/${ppAt}) |`,
    `| all checks pass rate (verifier) | ${f2(allB / allBt)} | ${f2(allA / allAt)} |`,
    `| prompts with a Tier 1 hard fail | ${hardB} | ${hardA} |`,
    `| realism (tree model) mean | ${f2(mean(realB))} | ${f2(mean(realA))} |`, '',
    `Pairwise "which better shows the prompt": after wins ${cnt('shows', 'after')}, before wins ${cnt('shows', 'before')}, tie ${cnt('shows', 'tie')}; "more natural": after ${cnt('natural', 'after')}, before ${cnt('natural', 'before')}, tie ${cnt('natural', 'tie')}.`, '',
    '| level | tried | kept by the guard |', '|---|---|---|', ...SC_LEVELS.map((l) => `| ${l} | ${lv[l].tried} | ${lv[l].kept} |`), '',
    `Latency: total p50 ${ms(pct(totalMs, 50))}, p95 ${ms(pct(totalMs, 95))}; per correction round p50 ${ms(pct(roundsMs, 50))} (correct ${ms(pct(correctMs, 50))} + capture/verify ${ms(pct(verifyMs, 50))}), p95 ${ms(pct(roundsMs, 95))}. Rounds to the best version: ${ok.map((x) => x.report!.bestRound).join(', ')}. Converged (all checks pass): ${ok.filter((x) => x.report!.converged).length}/${ok.length}.`, '');
  json.prompts = { n: ok.length, partPass: [ppB / ppBt, ppA / ppAt], allPass: [allB / allBt, allA / allAt], hard: [hardB, hardA], realism: [mean(realB), mean(realA)], pairwise: pw, levels: lv, latency: { totalP50: pct(totalMs, 50), roundP50: pct(roundsMs, 50) } };

  // ---- session ----
  if (ses.v1 && ses.old?.length && ses.neu?.length) {
    lines.push('## The gangnam session (old = revise only, new = self-correct after generation and after each revise)', '', '| version | feedback | old route | new: verify score | new: accepted corrections | pairwise old vs new: shows / natural | new latency |', '|---|---|---|---|---|---|---|');
    const v1c = compile(ses.v1.decision), v1s = compile(ses.v1sc!.decision);
    const p1 = await pairwise(SESSION.prompt, undefined, v1c, v1s);
    const r1 = ses.v1sc!.selfCorrect!;
    lines.push(`| v1 | – | – | ${f2(r1.initialScore)} → ${f2(r1.finalScore)} | ${r1.rounds.flatMap((x) => x.corrections.filter((c) => c.accepted).map((c) => `b${c.beat + 1} ${c.part ?? ''} ${c.level}`)).join(', ') || '–'} | ${p1 ? `${p1.shows.replace('after', 'new').replace('before', 'old')} / ${p1.natural.replace('after', 'new').replace('before', 'old')}` : '–'} | ${ms(r1.latencyMs)} |`);
    await pairStrip('session_v1', { d: ses.v1.decision, clip: v1c }, { d: ses.v1sc!.decision, clip: v1s });
    for (let k = 0; k < Math.min(ses.old.length, ses.neu.length); k++) {
      const o = ses.old[k], n = ses.neu[k];
      const oc = compile(o.decision), nc = compile(n.decision);
      const sc = n.revision?.selfCorrect;
      const p = await pairwise(SESSION.prompt, SESSION.feedback[k], oc, nc);
      await pairStrip(`session_v${k + 2}`, { d: o.decision, clip: oc }, { d: n.decision, clip: nc });
      lines.push(`| v${k + 2} | ${SESSION.feedback[k]} | ${o.revision?.route.path} | ${sc ? `${f2(sc.initialScore)} → ${f2(sc.finalScore)}` : '–'} | ${sc?.rounds.flatMap((x) => x.corrections.filter((c) => c.accepted).map((c) => `b${c.beat + 1} ${c.part ?? ''} ${c.level}`)).join(', ') || '–'} | ${p ? `${p.shows.replace('after', 'new').replace('before', 'old')} / ${p.natural.replace('after', 'new').replace('before', 'old')}` : '–'} | ${ms(n.revision?.route.latencyMs.total ?? NaN)} |`);
    }
    lines.push('', 'Strips: out/selfcorrect/pairs/session_v*.png (top = old, bottom = new; one frame per beat key moment).', '');
  }

  // ---- eval20 ----
  const e = e20.items.filter((x) => x.after);
  if (e.length) {
    const rb: number[] = [], ra: number[] = [];
    let hb = 0, ha = 0, changed = 0;
    for (const it of e) {
      const cb = compile(it.before), ca = compile(it.after!);
      if (cb.id !== ca.id) changed++;
      rb.push(judgeRealism(cb).score); ra.push(judgeRealism(ca).score);
      hb += hard(cb, it.before).length ? 1 : 0; ha += hard(ca, it.after!).length ? 1 : 0;
    }
    lines.push(`## eval20 with self-correct on (2 rounds, no reference images, no script level)`, '', '| metric | off | on |', '|---|---|---|',
      `| realism (tree model) mean | ${f2(mean(rb))} | ${f2(mean(ra))} |`, `| prompts with a Tier 1 hard fail | ${hb} | ${ha} |`, `| clips changed | – | ${changed}/${e.length} |`,
      `| verify score mean | ${f2(mean(e.map((x) => x.report!.initialScore)))} | ${f2(mean(e.map((x) => x.report!.finalScore)))} |`, '');
    json.eval20 = { n: e.length, realism: [mean(rb), mean(ra)], hard: [hb, ha], changed };
  }
  lines.push(`Judging spend this run: $${spent.toFixed(3)}.`);
  writeFileSync(`${OUT}/report.md`, lines.join('\n'));
  writeFileSync(`${OUT}/report.json`, JSON.stringify(json, null, 1));
  console.log(lines.join('\n'));
  if (capP) await (await capP).close();
}

if (cmd === 'record') await record();
else if (cmd === 'session') await session();
else if (cmd === 'eval20') await eval20();
else if (cmd === 'judge') await judge();
else console.log('usage: selfcorrect-eval.ts record|session|eval20|judge');
process.exit(0); // open handles (headless Chrome, keep-alive sockets) would keep the process alive
