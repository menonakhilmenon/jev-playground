// Actor-critic evaluation (docs/critic.md).
//
//   npx tsx scripts/critic-eval.ts record [--sets gangnam,dances,acting,eval20] [--modes fast,quality] [--only key,key] [--pool 3]
//       base = HumanoidService.run with the UI defaults (no stored refinements); then the actor-critic loop on that
//       base decision per mode, learning off (independent arms) -> out/critic/eval/runs.json
//   npx tsx scripts/critic-eval.ts learn [--train 8] [--test 8]
//       gangnam training: seeds 1..N generated with the refinements learned so far + the fast loop with learning on
//       (store out/critic/eval/store); then N fresh seeds (101..) generated with vs without the learned refinements,
//       no loop -> runs.json variants learned / current
//   npx tsx scripts/critic-eval.ts judge [--sets ...] [--no-astra]
//   (--out <dir> on every command: a separate evaluation directory, default out/critic/eval)
//       per clip: combined judge (docs/judges.md), Tier 1 hard fails, reference critic (dance statistics, key-pose
//       references); per pair vs current: astra pairwise on rendered evidence boards, both orders
//       -> out/critic/eval/report.md|json
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { sampleTrace } from '../src/humanoid/index.js';
import { HUMANOID_HARD_CHECKS, judgeHumanoid, recommendedSampleCount } from '../src/humanoid/judge/index.js';
import { loadMotionLibrary } from '../src/humanoid/motionlib/library.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import type { Capturer } from '../src/humanoid/capture.js';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { CriticStore } from '../src/humanoid/critic/learn.js';
import { motionCritic } from '../src/humanoid/critic/motion.js';
import { clipMoments } from '../src/humanoid/critic/context.js';
import type { ActorCriticReport } from '../src/humanoid/critic/types.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const has = (f: string) => argv.includes(f);
const OUT = val('--out') ?? 'out/critic/eval';
mkdirSync(OUT, { recursive: true });
const RUNS = `${OUT}/runs.json`;
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);

type SetName = 'gangnam' | 'dances' | 'acting' | 'eval20' | 'learn';
interface Item { key: string; set: SetName; id: string; prompt: string; seed: number; base?: SequenceDecision }
interface VRun { decision: SequenceDecision; ms: number; costUsd: number; report?: ActorCriticReport; error?: string }
interface Entry { set: SetName; id: string; prompt: string; seed: number; variants: Record<string, VRun> }
// learning runs live in their own file (record and learn run concurrently; each owns one file)
const LEARN_RUNS = `${OUT}/runs-learn.json`;
const loadRuns = (f = RUNS): Record<string, Entry> => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {});
const saveRuns = (r: Record<string, Entry>, f = RUNS) => writeFileSync(f, JSON.stringify(r));

const DANCES = [
  { id: 'ymca', prompt: 'do the YMCA dance' }, { id: 'macarena', prompt: 'do the macarena' }, { id: 'floss', prompt: 'do the floss dance' },
  { id: 'chicken', prompt: 'do the chicken dance' }, { id: 'robot', prompt: 'do the robot dance' }, { id: 'twist', prompt: 'do the twist' },
];
const ACTING = [
  { id: 'bow', prompt: 'a deep bow' }, { id: 'tired_walk', prompt: 'a tired walk' }, { id: 'wave_bye', prompt: 'waves goodbye' },
  { id: 'shrug', prompt: 'shrugs' }, { id: 'nervous', prompt: 'nervously waiting' }, { id: 'box', prompt: 'picks up a box' },
];

function items(sets: SetName[]): Item[] {
  const out: Item[] = [];
  if (sets.includes('gangnam')) for (let s = 1; s <= 8; s++) out.push({ key: `gangnam/s${s}`, set: 'gangnam', id: 'gangnam', prompt: 'do the gangnam style', seed: s });
  if (sets.includes('dances')) for (const d of DANCES) for (const s of [1, 2]) out.push({ key: `dances/${d.id}/s${s}`, set: 'dances', id: d.id, prompt: d.prompt, seed: s });
  if (sets.includes('acting')) for (const d of ACTING) out.push({ key: `acting/${d.id}`, set: 'acting', id: d.id, prompt: d.prompt, seed: 1 });
  if (sets.includes('eval20')) {
    const e = JSON.parse(readFileSync('data/quality/decisions-defaults-final.json', 'utf8')).entries as Record<string, { prompt: string; decision: SequenceDecision }>;
    for (const [id, x] of Object.entries(e)) if (!x.decision.timeline) out.push({ key: `eval20/${id}`, set: 'eval20', id, prompt: x.prompt, seed: 0, base: x.decision });
  }
  return out;
}

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}

function sharedCapturer(): { factory: () => Promise<Capturer>; close: () => Promise<void> } {
  let p: Promise<Capturer> | undefined;
  let q: Promise<unknown> = Promise.resolve();
  const lock = <T>(f: () => Promise<T>): Promise<T> => { const r = q.then(f); q = r.catch(() => undefined); return r; };
  const factory = async () => {
    p ??= import('../src/humanoid/capture.js').then((m) => m.createCapturer());
    const c = await p;
    return { url: c.url, sheetTimes: c.sheetTimes.bind(c), close: async () => {}, contactSheet: (clip, o) => lock(() => c.contactSheet(clip, o)), frames: (clip, t, o) => lock(() => c.frames(clip, t, o)) } as Capturer;
  };
  return { factory, close: async () => { if (p) await (await p).close(); } };
}

const UI = { mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: { rounds: 2, allowReference: false, allowScript: false }, realMotion: 'auto', timeline: 'auto' };
const EMPTY_STORE = `${OUT}/empty-store`;
const LEARN_STORE = `${OUT}/store`;

async function service(cap: ReturnType<typeof sharedCapturer>, storeDir: string, tag: string) {
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const dir = mkdtempSync(join(tmpdir(), 'critic-eval-'));
  const svc = new HumanoidService({ statePath: join(dir, 's.json'), benchPath: join(dir, 'b.json'), offlineJudge: true, capturer: cap.factory, motionLibrary: LIB, log: (m) => { if (/failed|error|critic r|actor-critic|refinement/i.test(m)) console.log(`  [${tag}] ${m}`); } });
  (svc as unknown as { criticStore: CriticStore }).criticStore = new CriticStore(storeDir);
  return svc;
}
const LIB = loadMotionLibrary();

async function record() {
  const sets = (val('--sets') ?? 'gangnam,dances,acting,eval20').split(',') as SetName[];
  const modes = (val('--modes') ?? 'fast,quality').split(',') as Array<'fast' | 'quality'>;
  const only = val('--only')?.split(',');
  const runs = loadRuns();
  const cap = sharedCapturer();
  const its = items(sets).filter((it) => !only || only.some((o) => it.key.includes(o)));
  console.log(`[critic-eval] ${its.length} items x ${modes.join(',')}`);
  let cost = 0;
  await pool(its, Number(val('--pool') ?? 3), async (it) => {
    const svc = await service(cap, EMPTY_STORE, it.key);
    const e = (runs[it.key] ??= { set: it.set, id: it.id, prompt: it.prompt, seed: it.seed, variants: {} });
    try {
      if (!e.variants.current || e.variants.current.error) {
        if (it.base) e.variants.current = { decision: it.base, ms: 0, costUsd: 0 };
        else {
          const t0 = performance.now();
          const run = await svc.run({ prompt: it.prompt, seed: it.seed, ...UI } as never);
          const d = run.decision;
          e.variants.current = { decision: d, ms: Math.round(performance.now() - t0), costUsd: (d.costUsd ?? 0) + (d.plan.costUsd ?? 0) + ((run as { selfCorrect?: { costUsd?: number } }).selfCorrect?.costUsd ?? 0) };
        }
      }
      for (const m of modes) {
        if (e.variants[m] && !e.variants[m].error) continue;
        const t0 = performance.now();
        // parallel items share one serialized renderer: scale the time budget so contention does not cut rounds
        const r = await svc.actorCritic(e.variants.current.decision, { mode: m, learn: false, budgetMs: (m === 'fast' ? 45_000 : 240_000) * Number(val('--budget-scale') ?? 3) });
        e.variants[m] = { decision: r.decision, ms: Math.round(performance.now() - t0), costUsd: r.report.costUsd, report: r.report };
        cost += r.report.costUsd;
        console.log(`  ${it.key.padEnd(26)} ${m.padEnd(7)} ${r.report.initial.ensemble.toFixed(3)} -> ${r.report.final.ensemble.toFixed(3)} (${r.report.accepted.length} kept) ${Math.round(r.report.latencyMs / 1000)} s $${r.report.costUsd.toFixed(3)}`);
      }
    } catch (err) {
      console.log(`  ${it.key} FAILED ${(err as Error).stack}`);
    }
    saveRuns(runs);
    await svc.drain();
    await svc.close();
  });
  saveRuns(runs);
  await cap.close();
  console.log(`[critic-eval] loop cost $${cost.toFixed(3)}`);
}

async function learn() {
  const nTrain = Number(val('--train') ?? 8), nTest = Number(val('--test') ?? 8);
  const runs = loadRuns(LEARN_RUNS);
  const cap = sharedCapturer();
  // training: sequential, each run starts from the refinements learned so far
  if (!has('--skip-train')) {
    for (let s = 1; s <= nTrain; s++) {
      const key = `learn/train/s${s}`;
      if (runs[key]?.variants.train && !has('--fresh')) continue;
      const svc = await service(cap, LEARN_STORE, key);
      const t0 = performance.now();
      const run = await svc.run({ prompt: 'do the gangnam style', seed: 1000 + s, ...UI, actorCritic: { mode: 'fast', learn: true } } as never);
      const rep = (run as { actorCritic?: ActorCriticReport }).actorCritic;
      runs[key] = { set: 'learn', id: 'gangnam', prompt: 'do the gangnam style', seed: 1000 + s, variants: { train: { decision: run.decision, ms: Math.round(performance.now() - t0), costUsd: rep?.costUsd ?? 0, ...(rep ? { report: rep } : {}) } } };
      console.log(`  train s${s}: ${rep ? `${rep.initial.ensemble.toFixed(3)} -> ${rep.final.ensemble.toFixed(3)} kept ${rep.accepted.map((a) => a.label).join(' | ')}${rep.applied?.length ? ` (started from ${rep.applied.join(', ')})` : ''}` : 'no report'}`);
      saveRuns(runs, LEARN_RUNS);
      await svc.drain(); await svc.close();
    }
  }
  // test: fresh seeds, no loop, with vs without the learned refinements
  const tests = Array.from({ length: nTest }, (_, i) => 101 + i);
  await pool(tests, 3, async (seed) => {
    const key = `learn/test/s${seed}`;
    const e = (runs[key] ??= { set: 'learn', id: 'gangnam', prompt: 'do the gangnam style', seed, variants: {} });
    for (const [v, store] of [['current', EMPTY_STORE], ['learned', LEARN_STORE]] as const) {
      if (e.variants[v] && !has('--fresh')) continue;
      const svc = await service(cap, store, `${key}/${v}`);
      const t0 = performance.now();
      const run = await svc.run({ prompt: 'do the gangnam style', seed, ...UI } as never);
      e.variants[v] = { decision: run.decision, ms: Math.round(performance.now() - t0), costUsd: 0 };
      await svc.drain(); await svc.close();
    }
    console.log(`  test s${seed} done`);
    saveRuns(runs, LEARN_RUNS);
  });
  saveRuns(runs, LEARN_RUNS);
  await cap.close();
}

// ---------------- judge ----------------
interface ClipJudge { combined: number; hardFails: string[]; ref: { score: number; dance_stats?: number; key_ref?: number; realism?: number; contact?: number } }
type PairV = { verdicts: Record<string, string>; costUsd: number };

async function judge() {
  const sets = (val('--sets') ?? 'gangnam,dances,acting,eval20,learn').split(',') as SetName[];
  const runs = { ...loadRuns(), ...loadRuns(LEARN_RUNS) };
  const keys = Object.keys(runs).filter((k) => sets.includes(runs[k].set));
  const jc: Record<string, ClipJudge> = existsSync(`${OUT}/judge-cache.json`) ? JSON.parse(readFileSync(`${OUT}/judge-cache.json`, 'utf8')) : {};
  const pc: Record<string, PairV> = existsSync(`${OUT}/pair-cache.json`) ? JSON.parse(readFileSync(`${OUT}/pair-cache.json`, 'utf8')) : {};
  const save = () => { writeFileSync(`${OUT}/judge-cache.json`, JSON.stringify(jc)); writeFileSync(`${OUT}/pair-cache.json`, JSON.stringify(pc)); };
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  const cap = await createCapturer();
  mkdirSync(`${OUT}/boards`, { recursive: true });
  mkdirSync(`${OUT}/sheets`, { recursive: true });
  const rend = new Map<string, { clip: HumanoidClip; sheet: Buffer; board: Buffer; decision: SequenceDecision }>();
  try {
    for (const k of keys) for (const [v, r] of Object.entries(runs[k].variants)) {
      if (r.error || v === 'train') continue;
      const clip = compileWithEdits(r.decision);
      const sp = `${OUT}/sheets/${clip.id}.png`, bp = `${OUT}/boards/${clip.id}.png`;
      const sheet = existsSync(sp) ? readFileSync(sp) : await cap.contactSheet(clip, { title: false });
      if (!existsSync(sp)) writeFileSync(sp, sheet);
      const board = existsSync(bp) ? readFileSync(bp) : (await evidenceBoard(clip, sampleTrace(clip, Math.max(48, recommendedSampleCount(clip))), { capturer: cap })).png;
      if (!existsSync(bp)) writeFileSync(bp, board);
      rend.set(`${k}|${v}`, { clip, sheet, board, decision: r.decision });
    }
  } finally { await cap.close(); }
  console.log(`[critic-eval] rendered ${rend.size} clips`);
  await pool([...rend.entries()], 6, async ([k, r]) => {
    if (jc[r.clip.id]) return;
    const anchor = planAnchor(r.decision.plan);
    const d = await judgeHumanoid({ clip: r.clip, trace: sampleTrace(r.clip, recommendedSampleCount(r.clip)), decision: r.decision, sheetPng: r.sheet, ...(anchor ? { moveCard: anchor.card } : {}) }, { tier2: true, tier3: false, video: true, rewardMode: 'combined' });
    for (const e of d.errors) console.log(`  judge ${k} ${e.tier}: ${e.message}`);
    const mc = motionCritic(r.decision, r.clip, { moments: clipMoments(r.decision, r.clip), library: LIB });
    jc[r.clip.id] = { combined: d.combined.score, hardFails: d.tier1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).map((x) => x.name), ref: { score: mc.score, ...mc.parts } };
    save();
  });
  const pairs: Array<[string, string]> = [];
  for (const k of keys) for (const v of Object.keys(runs[k].variants)) if (v !== 'current' && v !== 'train' && rend.has(`${k}|${v}`) && rend.has(`${k}|current`)) pairs.push([k, v]);
  if (!has('--no-astra')) {
    await pool(pairs, 6, async ([k, v]) => {
      const A = rend.get(`${k}|${v}`)!, B = rend.get(`${k}|current`)!;
      if (A.clip.id === B.clip.id) return;
      const pk = `astra:${hash([A.clip.id, B.clip.id, runs[k].prompt])}`;
      if (pc[pk]) return;
      try {
        const [ab, ba] = await Promise.all([videoPairOnce(runs[k].prompt, A.board, B.board, { model: 'gpt-6.3-astra' }), videoPairOnce(runs[k].prompt, B.board, A.board, { model: 'gpt-6.3-astra' })]);
        pc[pk] = { verdicts: combineOrders(ab.json, ba.json, PAIR_KEYS), costUsd: ab.costUsd + ba.costUsd };
        save();
      } catch (e) { console.log(`  astra ${k} ${v}: ${(e as Error).message}`); }
    });
  }
  save();
  // report
  const groups: Array<[string, (k: string) => boolean]> = [['gangnam', (k) => k.startsWith('gangnam/')], ['other dances', (k) => k.startsWith('dances/')], ['acting', (k) => k.startsWith('acting/')], ['eval20', (k) => k.startsWith('eval20/')], ['gangnam fresh seeds (learning)', (k) => k.startsWith('learn/test/')]];
  const lines: string[] = ['# Actor-critic eval', '', `${new Date().toISOString()} · held-out: astra pairwise (both orders, evidence boards) vs current; combined judge; Tier 1 hard fails. Reference critic = motion critic (in-loop for fast/quality, so not held-out).`, ''];
  const json: Record<string, unknown> = {};
  for (const [g, f] of groups) {
    const ks = keys.filter(f);
    if (!ks.length) continue;
    const variants = [...new Set(ks.flatMap((k) => Object.keys(runs[k].variants)))].filter((v) => v !== 'train');
    lines.push(`## ${g} (${ks.length})`, '', '| variant | n | combined | ref score | dance stats | key ref | hard fails | astra vs current W/T/L | changed | loop s (p50) | $/run |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const v of variants) {
      const rows = ks.map((k) => ({ k, r: rend.get(`${k}|${v}`), run: runs[k].variants[v] })).filter((x) => x.r && jc[x.r.clip.id]);
      const J = rows.map((x) => jc[x.r!.clip.id]);
      const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
      const ps = rows.map((x) => pc[`astra:${hash([x.r!.clip.id, rend.get(`${x.k}|current`)?.clip.id, runs[x.k].prompt])}`]).filter(Boolean);
      const w = ps.filter((p) => p.verdicts.overall === 'a').length, l = ps.filter((p) => p.verdicts.overall === 'b').length, t = ps.length - w - l;
      const changed = rows.filter((x) => x.r!.clip.id !== rend.get(`${x.k}|current`)?.clip.id).length;
      const ms = rows.map((x) => x.run.report?.latencyMs ?? 0).filter((m) => m > 0).sort((a, b) => a - b);
      const cost = mean(rows.map((x) => x.run.report?.costUsd ?? 0));
      const st = { n: rows.length, combined: mean(J.map((j) => j.combined)), ref: mean(J.map((j) => j.ref.score)), dance: mean(J.map((j) => j.ref.dance_stats ?? NaN).filter(Number.isFinite)), keyref: mean(J.map((j) => j.ref.key_ref ?? NaN).filter(Number.isFinite)), hard: J.filter((j) => j.hardFails.length).length, w, t, l, changed, p50: ms.length ? ms[Math.floor(ms.length / 2)] : 0, cost };
      (json[g] ??= {} as Record<string, unknown>) && ((json[g] as Record<string, unknown>)[v] = st);
      const f3 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : '-');
      lines.push(`| ${v} | ${st.n} | ${f3(st.combined)} | ${f3(st.ref)} | ${f3(st.dance)} | ${f3(st.keyref)} | ${st.hard} | ${v === 'current' ? '-' : `${w}/${t}/${l}`} | ${v === 'current' ? '-' : `${changed}/${rows.length}`} | ${st.p50 ? (st.p50 / 1000).toFixed(0) : '-'} | ${st.cost ? st.cost.toFixed(3) : '-'} |`);
    }
    lines.push('');
  }
  // calibration: in-loop critics vs held-out on every candidate the loop scored
  const ag = keys.flatMap((k) => Object.values(runs[k].variants).map((r) => r.report?.agreement).filter(Boolean)) as Array<NonNullable<ActorCriticReport['agreement']>>;
  const tot = (f: (a: NonNullable<ActorCriticReport['agreement']>) => number, w: (a: NonNullable<ActorCriticReport['agreement']>) => number) => { const ws = ag.reduce((s, a) => s + (Number.isFinite(f(a)) ? w(a) : 0), 0); return ws ? ag.reduce((s, a) => s + (Number.isFinite(f(a)) ? f(a) * w(a) : 0), 0) / ws : NaN; };
  lines.push('## Critic agreement', '', `decision vs reference critic sign agreement on ${ag.reduce((s, a) => s + a.n, 0)} candidates: ${(tot((a) => a.decision_vs_motion, (a) => a.n) * 100).toFixed(0)}%; held-out judge agreed with the critics on ${(tot((a) => a.heldout_agrees, (a) => a.heldout_n) * 100).toFixed(0)}% of ${ag.reduce((s, a) => s + a.heldout_n, 0)} critic-accepted candidates; decision before/after vote agreed on ${(tot((a) => a.vote_agrees, (a) => a.heldout_n) * 100).toFixed(0)}%.`, '');
  json.agreement = ag;
  writeFileSync(`${OUT}/report.md`, lines.join('\n'));
  writeFileSync(`${OUT}/report.json`, JSON.stringify(json, null, 1));
  console.log(lines.join('\n'));
}

if (cmd === 'record') await record();
else if (cmd === 'learn') await learn();
else if (cmd === 'judge') await judge();
else console.log('usage: critic-eval.ts record|learn|judge');
