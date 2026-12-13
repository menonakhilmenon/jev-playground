// Defaults evaluation (improvement 12, docs/defaults.md): candidate default stacks through the server pipeline, judged
// by the combined judge (the default reward, docs/judges.md) and astra pairwise on evidence boards (both orders).
//
//   npx tsx scripts/defaults-eval.ts record --variants current,auto,timeline [--sets eval20,overlap,broad,moves] [--only id,id] [--fresh]
//       runs every prompt of the sets through HumanoidService.run with the variant's request options (same seed per
//       prompt across variants; eval/broad prompts whose reference take is in the motion library use the strict
//       performer+action leakage exclusion) -> out/defaults/runs.json (decisions, e2e latency, cost)
//   npx tsx scripts/defaults-eval.ts judge --pairs auto:current,timeline:current [--sets ...] [--no-astra]
//       per clip: combined judge (Tier 1, realism v2, Tier 2 matches_prompt on the rendered sheet, video Decisions on
//       the stick board, move reference for anchored moves); per pair: astra pairwise on rendered evidence boards in
//       both orders -> out/defaults/report-<pairs>.md|json, per category
//   npx tsx scripts/defaults-eval.ts export --variant auto [--out file]
//       the eval20 decisions of a variant for scripts/quality-scorecard.ts --decisions <file> --label <l> (history rows)
//
// Paid results are cached in out/defaults/judge-cache.json (clip id) and out/defaults/pair-cache.json (pair).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClip, compileClipDetailed, sampleTrace } from '../src/humanoid/index.js';
import { HUMANOID_HARD_CHECKS, judgeHumanoid, recommendedSampleCount } from '../src/humanoid/judge/index.js';
import { leakageExclusion, loadMotionLibrary } from '../src/humanoid/motionlib/library.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import type { Capturer } from '../src/humanoid/capture.js';
import { SIMULTANEOUS_RE } from '../src/server/humanoid.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const has = (f: string) => argv.includes(f);
const only = val('--only')?.split(',');
const OUT = 'out/defaults';
mkdirSync(OUT, { recursive: true });

// ---------------- sets ----------------
type SetName = 'eval20' | 'overlap' | 'broad' | 'moves' | 'simul';
interface Item { key: string; set: SetName; id: string; prompt: string; seed: number; ref?: string }
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
const seedOf = (id: string) => parseInt(hash(id).slice(0, 8), 16) >>> 0;

const OVERLAP = [
  { id: 'walk_wave', prompt: 'Walks forward while waving' },
  { id: 'talk_hands', prompt: 'Talks with their hands while shifting their weight' },
  { id: 'sit_phone', prompt: 'Sits down while looking at their phone' },
  { id: 'box_turn', prompt: 'Picks up a box and turns around' },
  { id: 'nervous', prompt: 'Nervously waits for news' },
  { id: 'bye_walk', prompt: 'Waves goodbye, then walks away' },
];
const BROAD_IDS = [
  'bandai_bow_angry', 'bandai_bow_proud', 'bandai_bow_old', 'cmu_113_02_bow', 'bandai_bye_sad', 'bandai_byebye_normal', 'rep_wave_0', 'bandai_respond_normal',
  'bandai_walk_tired', 'bandai_walk_happy', 'cmu_113_25_walk', 'cmu_143_32_walk', 'bandai_walk-left_normal', 'cmu_113_09_march',
  'bandai_punch_normal', 'bandai_dance-short_normal', 'cmu_75_20_low_sit', 'cmu_143_19_sit_stool', 'cmu_16_01_jump', 'cmu_111_17_pick_up',
  'cmu_143_11_pick_up_box', 'cmu_143_24_kick', 'cmu_143_33_peekaboo',
];
/** Prompts that ask for two things at once (the timeline routing question, docs/defaults.md). */
const SIMUL = [
  { id: 'nod_listen', prompt: 'Nods while listening to someone' },
  { id: 'walk_phone', prompt: 'Walks forward while looking at their phone' },
  { id: 'point_turn', prompt: 'Points at something while turning to look at it' },
  { id: 'shrug_walk', prompt: 'Shrugs while walking away' },
  { id: 'scratch_look', prompt: 'Scratches their head while looking around' },
  { id: 'watch_tap', prompt: 'Checks their watch while tapping a foot impatiently' },
  { id: 'walk_talk', prompt: 'Walks forward while talking with their hands' },
  { id: 'back_away', prompt: 'Backs away slowly while holding up both hands' },
  { id: 'clap_bounce', prompt: 'Claps while bouncing on their toes' },
  { id: 'wave_sit', prompt: 'Waves at someone while sitting down' },
];
const MOVES = [
  { id: 'gangnam', prompt: 'Does the Gangnam Style dance' }, { id: 'ymca', prompt: 'Does the YMCA dance' }, { id: 'macarena', prompt: 'do the macarena' },
  { id: 'floss', prompt: 'do the floss dance' }, { id: 'dab', prompt: 'do a dab' }, { id: 'salute', prompt: 'give a military salute' },
  { id: 'chicken', prompt: 'do the chicken dance' }, { id: 'victory', prompt: 'raise both arms in a victory V' },
];

function items(sets: SetName[]): Item[] {
  const out: Item[] = [];
  if (sets.includes('eval20')) {
    const e = JSON.parse(readFileSync('data/quality/decisions-lively.json', 'utf8')).entries as Record<string, { prompt: string; decision: SequenceDecision }>;
    for (const [id, x] of Object.entries(e)) out.push({ key: `eval20/${id}`, set: 'eval20', id, prompt: x.prompt, seed: x.decision.plan.seed ?? seedOf(id), ref: id });
  }
  if (sets.includes('overlap')) for (const x of OVERLAP) out.push({ key: `overlap/${x.id}`, set: 'overlap', id: x.id, prompt: x.prompt, seed: seedOf(x.id) });
  if (sets.includes('broad')) {
    const e = JSON.parse(readFileSync('out/blandness/decisions-broad-lively.json', 'utf8')).entries as Record<string, { prompt: string }>;
    for (const id of BROAD_IDS) if (e[id]) out.push({ key: `broad/${id}`, set: 'broad', id, prompt: e[id].prompt, seed: seedOf(id), ...(id.startsWith('rep_') ? {} : { ref: id }) });
  }
  if (sets.includes('simul')) for (const x of SIMUL) out.push({ key: `simul/${x.id}`, set: 'simul', id: x.id, prompt: x.prompt, seed: seedOf(x.id) });
  if (sets.includes('moves')) for (const x of MOVES) out.push({ key: `moves/${x.id}`, set: 'moves', id: x.id, prompt: x.prompt, seed: seedOf(x.id) });
  return out.filter((x) => !only || only.includes(x.id));
}

/** Reporting category of a prompt (matches the judge pass's real-motion categories where it can). */
export function categoryOf(it: Pick<Item, 'set' | 'prompt'>): string {
  if (it.set === 'moves') return 'named move';
  if (it.set === 'overlap' || it.set === 'simul') return SIMULTANEOUS_RE.test(it.prompt) ? 'overlap (while)' : 'overlap';
  const p = it.prompt.toLowerCase();
  if (/\b(walk|march|side-steps)/.test(p) && !/pick|squat|box/.test(p)) return /sad|happ|proud|tired|shy|old|depress|frail/.test(p) ? 'styled walk' : 'plain walk';
  if (/\b(wave|waves|raise|gesture|call|bye|goodbye|hello|answer)/.test(p)) return 'arm gesture';
  if (/\b(stand|wait|stretch)/.test(p)) return 'idle';
  return 'whole-body act';
}

// ---------------- variants ----------------
const SC_LIGHT = { rounds: 2, allowReference: false, allowScript: false };
export const VARIANTS: Record<string, Record<string, unknown>> = {
  current: { realMotion: false, timeline: false },
  /** The dashboard's default until now: beat script, real motion off, self-correct light on (SELF_CORRECT_DEFAULT_ON). */
  current_sc: { realMotion: false, timeline: false, selfCorrect: SC_LIGHT },
  /** A second, independent run of `current`: current_b vs current is the null A/B (writer + decision + judge noise). */
  current_b: { realMotion: false, timeline: false },
  auto: { realMotion: 'auto', timeline: false },
  on: { realMotion: true, timeline: false },
  timeline: { realMotion: false, timeline: true },
  timeline_auto: { realMotion: 'auto', timeline: true },
  stack: { realMotion: 'auto', timeline: false, selfCorrect: SC_LIGHT },
  /** The proposed new default: real motion auto, timeline auto (simultaneous-action prompts), self-correct light. */
  stack_auto: { realMotion: 'auto', timeline: 'auto', selfCorrect: SC_LIGHT },
  /** Server defaults with nothing set in the request (what the dashboard sends minus self-correct). */
  defaults: {},
  stack_tl: { realMotion: 'auto', timeline: true, selfCorrect: SC_LIGHT },
  /** The shipped default (dashboard request): stack_auto after real-motion auto was narrowed to whole-body acts. */
  final: { realMotion: 'auto', timeline: 'auto', selfCorrect: SC_LIGHT },
};

interface VRun { decision: SequenceDecision; ms: number; writerMs: number; decideMs: number; costUsd: number; segments: number; error?: string }
type Runs = Record<string, { set: SetName; id: string; prompt: string; variants: Record<string, VRun> }>;
const RUNS = `${OUT}/runs.json`;
const loadRuns = (): Runs => (existsSync(RUNS) ? JSON.parse(readFileSync(RUNS, 'utf8')).entries : {});
const saveRuns = (r: Runs) => writeFileSync(RUNS, JSON.stringify({ version: 1, at: new Date().toISOString(), entries: r }) + '\n');

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}

/** One shared capturer, serialized (several services render through it). */
function sharedCapturer(): { factory: () => Promise<Capturer>; close: () => Promise<void> } {
  let p: Promise<Capturer> | undefined;
  let q: Promise<unknown> = Promise.resolve();
  const lock = <T>(f: () => Promise<T>): Promise<T> => { const r = q.then(f); q = r.catch(() => undefined); return r; };
  const factory = async () => {
    p ??= import('../src/humanoid/capture.js').then((m) => m.createCapturer());
    const c = await p;
    return {
      url: c.url, sheetTimes: c.sheetTimes.bind(c), close: async () => {},
      contactSheet: (clip, o) => lock(() => c.contactSheet(clip, o)),
      frames: (clip, t, o) => lock(() => c.frames(clip, t, o)),
    } as Capturer;
  };
  return { factory, close: async () => { if (p) await (await p).close(); } };
}

async function record() {
  const sets = (val('--sets') ?? 'eval20,overlap,broad,moves').split(',') as SetName[];
  const variants = (val('--variants') ?? 'current,auto,timeline').split(',');
  for (const v of variants) if (!VARIANTS[v]) throw new Error(`unknown variant ${v}`);
  const runs = loadRuns();
  const lib = loadMotionLibrary();
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const cap = sharedCapturer();
  const its = items(sets);
  let cost = 0, n = 0;
  const jobs = its.flatMap((it) => variants.filter((v) => has('--fresh') || !runs[it.key]?.variants[v] || runs[it.key].variants[v].error).map((v) => ({ it, v })));
  console.log(`[defaults] ${jobs.length} runs (${its.length} prompts x ${variants.join(',')})`);
  await pool(jobs, 5, async ({ it, v }) => {
    const dir = mkdtempSync(join(tmpdir(), 'defaults-eval-'));
    const motionLibrary = lib && it.ref && lib.index.clips.some((c) => c.id === it.ref) ? lib.withOptions({ exclude: leakageExclusion(it.ref, 'performer_action', lib.index) }) : lib;
    const svc = new HumanoidService({ statePath: join(dir, 'state.json'), benchPath: join(dir, 'bench.json'), offlineJudge: true, capturer: cap.factory, motionLibrary, log: (m) => { if (/failed|error/i.test(m)) console.log(`  [svc ${it.id}/${v}] ${m}`); } });
    const t0 = performance.now();
    const e = (runs[it.key] ??= { set: it.set, id: it.id, prompt: it.prompt, variants: {} });
    try {
      const run = await svc.run({ prompt: it.prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: it.seed, ...VARIANTS[v] } as never);
      const d = run.decision;
      const ms = Math.round(performance.now() - t0);
      const c = (d.costUsd ?? 0) + (d.plan.costUsd ?? 0) + ((run as { selfCorrect?: { costUsd?: number } }).selfCorrect?.costUsd ?? 0);
      e.variants[v] = { decision: d, ms, writerMs: Math.round(d.plan.latencyMs ?? 0), decideMs: Math.round(d.latencyMs ?? 0), costUsd: c, segments: d.beats.filter((b) => b.segment).length };
      cost += c;
      console.log(`  ${it.key.padEnd(36)} ${v.padEnd(13)} ${String(ms).padStart(6)} ms $${c.toFixed(4)} ${d.timeline ? `tl ${d.timeline.actions.length} acts` : `${d.beats.length} beats`}${e.variants[v].segments ? ` seg ${e.variants[v].segments}` : ''}${planAnchor(d.plan) ? ' anchored' : ''}`);
    } catch (err) {
      e.variants[v] = { error: (err as Error).message } as VRun;
      console.log(`  ${it.key} ${v} FAILED ${(err as Error).message}`);
    }
    if (++n % 10 === 0) saveRuns(runs);
  });
  saveRuns(runs);
  await cap.close();
  console.log(`[defaults] wrote ${RUNS}; new cost $${cost.toFixed(3)}`);
}

// ---------------- judge ----------------
interface ClipJudge { combined: number; intent?: number; motion?: number; parts: Record<string, number>; hardFails: string[]; t1Pass: number; realismLogit?: number; costUsd?: number }
type PairV = { verdicts: Record<string, string>; costUsd: number };

async function judge() {
  const sets = (val('--sets') ?? 'eval20,overlap,broad,moves').split(',') as SetName[];
  const pairs = (val('--pairs') ?? 'auto:current').split(',').map((p) => p.split(':') as [string, string]);
  const wantAstra = !has('--no-astra');
  const runs = loadRuns();
  const its = items(sets).filter((it) => runs[it.key]);
  const jc: Record<string, ClipJudge> = existsSync(`${OUT}/judge-cache.json`) ? JSON.parse(readFileSync(`${OUT}/judge-cache.json`, 'utf8')) : {};
  const pc: Record<string, PairV> = existsSync(`${OUT}/pair-cache.json`) ? JSON.parse(readFileSync(`${OUT}/pair-cache.json`, 'utf8')) : {};
  const save = () => { writeFileSync(`${OUT}/judge-cache.json`, JSON.stringify(jc)); writeFileSync(`${OUT}/pair-cache.json`, JSON.stringify(pc)); };
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  const cap = await createCapturer();
  mkdirSync(`${OUT}/boards`, { recursive: true });
  mkdirSync(`${OUT}/sheets`, { recursive: true });
  let cost = 0;
  const variantsUsed = [...new Set(pairs.flat())];
  // 1. renders (one capturer, sequential): sheet + rendered evidence board per clip (follow camera on walks)
  const rend = new Map<string, { clip: HumanoidClip; sheet: Buffer; board: Buffer; decision: SequenceDecision }>();
  try {
    for (const it of its) for (const v of variantsUsed) {
      // '<variant>~poses': the same decision with its real-motion segments stripped (isolates real motion from writer noise)
      const strip = v.endsWith('~poses');
      const r0 = runs[it.key].variants[strip ? v.slice(0, -6) : v];
      if (!r0 || r0.error) continue;
      const r = strip ? { ...r0, decision: { ...r0.decision, beats: r0.decision.beats.map(({ segment: _s, ...b }) => b) } as SequenceDecision, segments: 0 } : r0;
      const clip = strip ? compileClipDetailed(r0.decision, { noSegments: true }).clip : compileClip(r.decision);
      const sp = `${OUT}/sheets/${clip.id}.png`, bp = `${OUT}/boards/${clip.id}.png`;
      const sheet = existsSync(sp) ? readFileSync(sp) : await cap.contactSheet(clip, { title: false });
      if (!existsSync(sp)) writeFileSync(sp, sheet);
      let board: Buffer;
      if (existsSync(bp)) board = readFileSync(bp);
      else {
        board = (await evidenceBoard(clip, sampleTrace(clip, Math.max(48, recommendedSampleCount(clip))), { capturer: cap })).png;
        writeFileSync(bp, board);
      }
      rend.set(`${it.key}/${v}`, { clip, sheet, board, decision: r.decision });
    }
  } finally {
    await cap.close();
  }
  console.log(`[defaults] rendered ${rend.size} clips`);
  // 2. per-clip combined judge (cached by clip id)
  await pool([...rend.entries()], 6, async ([k, r]) => {
    if (jc[r.clip.id]) return;
    const anchor = planAnchor(r.decision.plan);
    const d = await judgeHumanoid({ clip: r.clip, trace: sampleTrace(r.clip, recommendedSampleCount(r.clip)), decision: r.decision, sheetPng: r.sheet, ...(anchor ? { moveCard: anchor.card } : {}) }, { tier2: true, tier3: false, video: true, rewardMode: 'combined' });
    for (const e of d.errors) console.log(`  judge ${k} ${e.tier}: ${e.message}`);
    const c = d.combined;
    jc[r.clip.id] = {
      combined: c.score, ...(c.intent !== undefined ? { intent: c.intent } : {}), ...(c.motion !== undefined ? { motion: c.motion } : {}), parts: c.parts,
      hardFails: d.tier1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).map((x) => x.name),
      t1Pass: d.tier1.filter((x) => x.pass).length / Math.max(1, d.tier1.length), ...(d.realismV2 ? { realismLogit: d.realismV2.logit } : {}),
    };
    save();
  });
  // 3. astra pairwise, both orders (cached by pair)
  const pairJobs = its.flatMap((it) => pairs.map(([a, b]) => ({ it, a, b }))).filter(({ it, a, b }) => rend.has(`${it.key}/${a}`) && rend.has(`${it.key}/${b}`));
  // a stripped variant is only compared where segments played (elsewhere the two clips are identical)
  if (wantAstra) {
    await pool(pairJobs, 6, async ({ it, a, b }) => {
      const A = rend.get(`${it.key}/${a}`)!, B = rend.get(`${it.key}/${b}`)!;
      if (A.clip.id === B.clip.id) return;
      const k = `astra:${hash([A.clip.id, B.clip.id, it.prompt])}`;
      if (pc[k]) return;
      try {
        const [ab, ba] = await Promise.all([videoPairOnce(it.prompt, A.board, B.board, { model: 'gpt-6.3-astra' }), videoPairOnce(it.prompt, B.board, A.board, { model: 'gpt-6.3-astra' })]);
        pc[k] = { verdicts: combineOrders(ab.json, ba.json, PAIR_KEYS), costUsd: ab.costUsd + ba.costUsd };
        cost += pc[k].costUsd;
        save();
      } catch (e) {
        console.log(`  astra ${it.key} ${a}:${b} failed: ${(e as Error).message}`);
      }
    });
  }
  save();
  // 4. report
  const md: string[] = [`# Defaults eval: ${pairs.map((p) => p.join(' vs ')).join(', ')}`, '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/defaults-eval.ts judge\`. Sets: ${sets.join(', ')}. Cells: first-variant wins - second-variant wins (ties). Combined = the default reward (docs/judges.md); a combined "win" needs a margin > 0.01. Astra = gpt-6.3-astra pairwise on rendered evidence boards, both orders, disagreement = tie.`, ''];
  const json: Record<string, unknown> = {};
  for (const [a, b] of pairs) {
    const rows = pairJobs.filter((x) => x.a === a && x.b === b).map(({ it }) => {
      const A = rend.get(`${it.key}/${a}`)!, B = rend.get(`${it.key}/${b}`)!;
      const ja = jc[A.clip.id], jb = jc[B.clip.id];
      const same = A.clip.id === B.clip.id;
      const pv = same ? undefined : pc[`astra:${hash([A.clip.id, B.clip.id, it.prompt])}`];
      const vr = (v: string) => (v.endsWith('~poses') ? { ...runs[it.key].variants[v.slice(0, -6)], segments: 0 } : runs[it.key].variants[v]);
      const ra = vr(a), rb = vr(b);
      return { key: it.key, prompt: it.prompt, cat: categoryOf(it), same, ja, jb, astra: pv?.verdicts, msA: ra.ms, msB: rb.ms, segA: ra.segments, segB: rb.segments, costA: ra.costUsd, costB: rb.costUsd };
   }).filter((r) => !(r.same && (a.endsWith('~poses') || b.endsWith('~poses'))));
    const tally = (xs: typeof rows) => {
      const t = { comb: [0, 0, 0], motion: [0, 0, 0], intent: [0, 0, 0], astra: [0, 0, 0], astraNat: [0, 0, 0], astraPrompt: [0, 0, 0], hardA: 0, hardB: 0, meanA: 0, meanB: 0, n: xs.length };
      const w = (arr: number[], x: number | undefined, y: number | undefined, eps = 0.01) => { if (x === undefined || y === undefined) return; if (x - y > eps) arr[0]++; else if (y - x > eps) arr[1]++; else arr[2]++; };
      const v = (arr: number[], s: string | undefined, same: boolean) => { if (same) { arr[2]++; return; } if (s === 'a') arr[0]++; else if (s === 'b') arr[1]++; else if (s === 'tie') arr[2]++; };
      for (const r of xs) {
        w(t.comb, r.ja?.combined, r.jb?.combined); w(t.motion, r.ja?.motion, r.jb?.motion); w(t.intent, r.ja?.intent, r.jb?.intent);
        v(t.astra, r.astra?.overall, r.same); v(t.astraNat, r.astra?.natural, r.same); v(t.astraPrompt, r.astra?.matches_prompt, r.same);
        t.hardA += r.ja?.hardFails.length ? 1 : 0; t.hardB += r.jb?.hardFails.length ? 1 : 0;
        t.meanA += (r.ja?.combined ?? 0) / xs.length; t.meanB += (r.jb?.combined ?? 0) / xs.length;
      }
      return t;
    };
    const cell = (x: number[]) => `${x[0]}-${x[1]} (${x[2]})`;
    md.push(`## ${a} vs ${b}`, '', '| category | n | combined | mean combined | combined motion | combined intent | astra overall | astra natural | astra prompt | hard-fail clips | segments played |', '|---|---|---|---|---|---|---|---|---|---|---|');
    const cats = [...new Set(rows.map((r) => r.cat))].sort();
    for (const c of [...cats, 'ALL']) {
      const xs = c === 'ALL' ? rows : rows.filter((r) => r.cat === c);
      const t = tally(xs);
      md.push(`| ${c === 'ALL' ? '**all**' : c} | ${t.n} | ${cell(t.comb)} | ${t.meanA.toFixed(3)} / ${t.meanB.toFixed(3)} | ${cell(t.motion)} | ${cell(t.intent)} | ${cell(t.astra)} | ${cell(t.astraNat)} | ${cell(t.astraPrompt)} | ${t.hardA} / ${t.hardB} | ${xs.reduce((s, r) => s + (r.segA ?? 0), 0)} / ${xs.reduce((s, r) => s + (r.segB ?? 0), 0)} |`);
    }
    const lat = (v: string) => { const ms = its.map((it) => runs[it.key]?.variants[v]).filter((r) => r && !r.error).map((r) => r.ms).sort((x, y) => x - y); const q = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]; return ms.length ? `P50 ${q(0.5)} ms, P95 ${q(0.95)} ms (n=${ms.length})` : '–'; };
    md.push('', `Latency e2e (server run, incl. writer): ${a} ${lat(a)}; ${b} ${lat(b)}.`, '', '<details><summary>per prompt</summary>', '', '| prompt | cat | combined a/b | astra overall | segs a/b | ms a/b |', '|---|---|---|---|---|---|');
    for (const r of rows) md.push(`| ${r.prompt} | ${r.cat} | ${r.ja?.combined.toFixed(3) ?? '–'} / ${r.jb?.combined.toFixed(3) ?? '–'} | ${r.same ? 'identical' : r.astra?.overall === 'a' ? a : r.astra?.overall === 'b' ? b : r.astra ? 'tie' : '–'} | ${r.segA ?? 0}/${r.segB ?? 0} | ${r.msA}/${r.msB} |`);
    md.push('', '</details>', '');
    json[`${a}:${b}`] = rows;
  }
  const name = pairs.map((p) => p.join('-')).join('_');
  writeFileSync(`${OUT}/report-${name}.md`, md.join('\n') + '\n');
  writeFileSync(`${OUT}/report-${name}.json`, JSON.stringify(json, null, 1));
  console.log(md.join('\n'));
  console.log(`[defaults] new paid judge cost $${cost.toFixed(3)} (astra pairs); report ${OUT}/report-${name}.md`);
}

/** eval20 decisions of one variant in the scorecard's format (scripts/quality-scorecard.ts --decisions <file>). */
async function exportVariant() {
  const v = val('--variant') ?? 'auto';
  const out = val('--out') ?? `data/quality/decisions-defaults-${v}.json`;
  const runs = loadRuns();
  const entries = Object.fromEntries(Object.values(runs).filter((e) => e.set === 'eval20' && e.variants[v] && !e.variants[v].error).map((e) => [e.id, { prompt: e.prompt, decision: e.variants[v].decision, costUsd: e.variants[v].costUsd, stats: { e2eMs: e.variants[v].ms } }]));
  writeFileSync(out, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), models: { variant: v, request: VARIANTS[v] }, tau: 0.5, entries }) + '\n');
  console.log(`[defaults] wrote ${out} (${Object.keys(entries).length} prompts)`);
}

/** Composite variant: `name` = `whenSimul` for prompts matching SIMULTANEOUS_RE, else `otherwise` (no new runs). */
function compose() {
  const [name, whenSimul, otherwise] = [val('--name') ?? 'stack_auto', val('--simul') ?? 'stack_tl', val('--else') ?? 'stack'];
  const runs = loadRuns();
  let n = 0;
  for (const e of Object.values(runs)) {
    const src = e.variants[SIMULTANEOUS_RE.test(e.prompt) ? whenSimul : otherwise];
    if (src && !src.error) { e.variants[name] = src; n++; }
  }
  saveRuns(runs);
  console.log(`[defaults] composed ${name} for ${n} prompts`);
}

const main = cmd === 'compose' ? async () => compose() : cmd === 'record' ? record : cmd === 'judge' ? judge : cmd === 'export' ? exportVariant : undefined;
if (!main) { console.error('usage: defaults-eval.ts record|judge ...'); process.exit(1); }
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
