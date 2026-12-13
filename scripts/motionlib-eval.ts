// Evaluate the real-motion pass (docs/motionlib.md): the SAME recorded decisions compiled with their segments
// (REAL MOTION) vs with the segments stripped (POSES), so only the real-motion pass differs.
//
//   npx tsx scripts/motionlib-eval.ts --decisions <file> --label <name> [--pairwise [--yes]] [--only id,id]
//
// Offline: coverage (beats that play a segment), Tier 1 (pass rate, hard fails) for both, the learned realism judge
// for both WITH leakage exclusion (its pose pool drops the prompt's reference clip and every clip a segment came
// from), latency (end-to-end, retrieval, guard).
// --pairwise (paid, ~$0.02/prompt, cached): VLM on untitled 3x3 sheets, both presentation orders (inconsistent = tie):
// which looks more alive / more natural / matches the prompt better / overall. Only prompts where a segment plays are
// judged (the others are byte-identical).
// --control: the same VLM pairwise, but "real" is the prompt's actual real mocap reference clip (the ceiling the
// judge can credit real motion with); all prompts are judged.
// Outputs: out/motionlib/eval-<label>.json|md, sheets in out/motionlib/pair/<label>/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClipDetailed } from '../src/humanoid/compile.js';
import { sampleTrace } from '../src/humanoid/sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism, loadPosePool } from '../src/humanoid/realism/index.js';
import type { PosePool } from '../src/humanoid/realism/posepool.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const FILE = val('--decisions')!;
const LABEL = val('--label') ?? 'motionlib';
const only = val('--only')?.split(',');
const OUT = 'out/motionlib';
mkdirSync(`${OUT}/pair/${LABEL}`, { recursive: true });

type Entry = { prompt: string; decision: SequenceDecision; stats?: { e2eMs?: number; directorMs?: number } };
const entries = JSON.parse(readFileSync(FILE, 'utf8')).entries as Record<string, Entry>;
const ids = Object.keys(entries).filter((id) => !only || only.includes(id));
const refOf = (id: string) => (id.startsWith('rep_wave') ? 'cmu_143_25_waving' : id.startsWith('rep_bye') ? 'bandai_bye_normal' : id);

/** The realism pose pool without the given source clips (leakage exclusion). */
function filteredPool(pool: PosePool, drop: Set<string>): PosePool {
  const keep: number[] = [];
  for (let i = 0; i < pool.src.length; i++) if (!drop.has(pool.sources[pool.src[i]])) keep.push(i);
  const B = pool.bones * 3;
  const dirs: number[] = new Array(keep.length * B);
  keep.forEach((i, k) => { for (let d = 0; d < B; d++) dirs[k * B + d] = pool.dirs[i * B + d]; });
  return { bones: pool.bones, sources: pool.sources, src: keep.map((i) => pool.src[i]), dirs };
}

function tier1(clip: HumanoidClip, d: SequenceDecision) {
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const r = runHumanoidChecks(clip, trace, d);
  return { pass: r.filter((c) => c.pass).length, total: r.length, hard: r.filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name), failed: r.filter((c) => !c.pass).map((c) => c.name) };
}

interface Row {
  id: string; prompt: string; beats: number; segBeats: number;
  segs: Array<{ beat: number; clip: string; label: string; parts: string; mirror: boolean; speed: number; amplitude: number; p: number }>;
  t1: { poses: ReturnType<typeof tier1>; real: ReturnType<typeof tier1> };
  realism: { poses: number; real: number; posesLogit: number; realLogit: number };
  latency: { e2eMs?: number; directorMs?: number; retrievalMs?: number; guardMs?: number };
  rejected: number;
  pair?: Record<string, 'real' | 'poses' | 'tie'>;
}

const basePool = loadPosePool();
const rows: Row[] = [];
const clips: Record<string, { poses: HumanoidClip; real: HumanoidClip }> = {};
for (const id of ids) {
  const e = entries[id];
  const d = e.decision;
  const poses = compileClipDetailed(d, { noSegments: true }).clip;
  const real = compileClipDetailed(d).clip;
  poses.id = `${id}-poses-${poses.id}`; real.id = `${id}-real-${real.id}`;
  clips[id] = { poses, real };
  const segBeats = d.beats.filter((b) => b.segment);
  const drop = new Set([refOf(id), ...segBeats.map((b) => b.segment!.clip)]);
  const pool = filteredPool(basePool, drop);
  const rp = judgeRealism(poses, undefined, { pool });
  const rr = judgeRealism(real, undefined, { pool });
  const ml = (d.raw as { primary?: { raw?: { motionlib?: { retrievalMs?: number; guardMs?: number; rejected?: unknown[] } } } })?.primary?.raw?.motionlib;
  rows.push({
    id, prompt: e.prompt, beats: d.beats.length, segBeats: segBeats.length,
    segs: segBeats.map((b) => ({ beat: b.beatIndex, clip: b.segment!.clip, label: b.segment!.label, parts: b.segment!.parts, mirror: b.segment!.mirror, speed: b.segment!.speed, amplitude: b.segment!.amplitude, p: b.segment!.p })),
    t1: { poses: tier1(poses, d), real: tier1(real, d) },
    realism: { poses: rp.score, real: rr.score, posesLogit: rp.logit, realLogit: rr.logit },
    latency: { e2eMs: e.stats?.e2eMs, directorMs: e.stats?.directorMs, retrievalMs: ml?.retrievalMs, guardMs: ml?.guardMs },
    rejected: ml?.rejected?.length ?? 0,
  });
}

// ---------------- pairwise (paid) ----------------
const QUESTIONS = ['alive', 'natural', 'matches_prompt', 'overall'] as const;
if (has('--pairwise')) {
  if (has('--control')) {
    for (const r of rows) {
      const p = `out/mocap/clips/${refOf(r.id)}.json`;
      if (existsSync(p)) clips[r.id].real = JSON.parse(readFileSync(p, 'utf8')) as HumanoidClip;
      r.segBeats = existsSync(p) ? 1 : 0;
    }
  }
  const todo = rows.filter((r) => r.segBeats > 0);
  console.log(`[motionlib-eval] pairwise on ${todo.length} prompts (estimate ~$${(todo.length * 0.02).toFixed(2)})`);
  if (!has('--yes')) { console.log('add --yes to spend'); process.exit(0); }
  const { callVision } = await import('../src/judge/tier3.js');
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { inPlace, rootSpread } = await import('../src/humanoid/quality/series.js');
  const SCHEMA = {
    type: 'object', additionalProperties: false,
    properties: {
      alive: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more alive and human, less like a stiff, bland mannequin?' },
      natural: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more natural and physically plausible?' },
      matches_prompt: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which performs the prompt better (right action, hand, emotion)?' },
      overall: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which would an animation director rather ship?' },
      reason: { type: 'string' },
    },
    required: ['alive', 'natural', 'matches_prompt', 'overall', 'reason'],
  };
  const CACHE = `${OUT}/pairwise-cache.json`;
  const cache: Record<string, Record<string, string>> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
  const cap = await createCapturer();
  const show = (c: HumanoidClip) => (rootSpread(c) > 2.5 ? inPlace(c) : c);
  const sheets: Record<string, [Buffer, Buffer]> = {};
  try {
    for (const r of todo) {
      const c = clips[r.id];
      const a = await cap.contactSheet(show(c.poses), { title: false });
      const b = await cap.contactSheet(show(c.real), { title: false });
      writeFileSync(`${OUT}/pair/${LABEL}/${r.id}-poses.png`, a);
      writeFileSync(`${OUT}/pair/${LABEL}/${r.id}-real.png`, b);
      sheets[r.id] = [a, b];
    }
  } finally { await cap.close(); }
  const ask = async (prompt: string, a: Buffer, b: Buffer) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const v = await callVision({ system: 'You are a senior character animator comparing two humanoid animations of the same prompt.', text: `Prompt: "${prompt}". Two candidate animations of the same prompt on a plain wooden mannequin. Image 1 is candidate 1, image 2 is candidate 2; each is a 3x3 contact sheet, time runs left to right, top to bottom. Judge as a character animator. Answer "tie" only when genuinely equivalent.`, images: [a, b], schemaName: 'alive_pref', schema: SCHEMA }, {});
        return v.json as Record<string, string>;
      } catch (e) { if (attempt >= 4) throw e; await new Promise((res) => setTimeout(res, 4000 * (attempt + 1))); }
    }
  };
  let next = 0;
  const work = async () => {
    while (next < todo.length) {
      const r = todo[next++];
      const [sp, sr] = sheets[r.id];
      const key = createHash('sha1').update(sp).update(sr).update(r.prompt).digest('hex');
      if (!cache[key]) {
        const [ab, ba] = await Promise.all([ask(r.prompt, sp, sr), ask(r.prompt, sr, sp)]);
        cache[key] = { ...Object.fromEntries(Object.entries(ab).map(([k, v]) => [`ab_${k}`, v])), ...Object.fromEntries(Object.entries(ba).map(([k, v]) => [`ba_${k}`, v])) };
        writeFileSync(CACHE, JSON.stringify(cache, null, 1));
      }
      const v = cache[key];
      r.pair = Object.fromEntries(QUESTIONS.map((q) => {
        const o1 = v[`ab_${q}`] === '1' ? 'poses' : v[`ab_${q}`] === '2' ? 'real' : 'tie';
        const o2 = v[`ba_${q}`] === '1' ? 'real' : v[`ba_${q}`] === '2' ? 'poses' : 'tie';
        return [q, o1 === o2 ? o1 : 'tie'];
      })) as Row['pair'];
      (r as Row & { reason?: string }).reason = v.ba_reason;
    }
  };
  await Promise.all([work(), work(), work(), work()]);
}

// ---------------- report ----------------
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const totalBeats = rows.reduce((a, r) => a + r.beats, 0), segBeats = rows.reduce((a, r) => a + r.segBeats, 0);
const used = rows.filter((r) => r.segBeats);
const summary = {
  label: LABEL, file: FILE, prompts: rows.length, beats: totalBeats, segBeats, coverage: segBeats / totalBeats, promptsWithSegment: used.length,
  rejected: rows.reduce((a, r) => a + r.rejected, 0),
  tier1: {
    poses: { passRate: mean(rows.map((r) => r.t1.poses.pass / r.t1.poses.total)), hard: rows.reduce((a, r) => a + r.t1.poses.hard.length, 0) },
    real: { passRate: mean(rows.map((r) => r.t1.real.pass / r.t1.real.total)), hard: rows.reduce((a, r) => a + r.t1.real.hard.length, 0) },
  },
  realism: {
    all: { poses: mean(rows.map((r) => r.realism.poses)), real: mean(rows.map((r) => r.realism.real)), posesLogit: mean(rows.map((r) => r.realism.posesLogit)), realLogit: mean(rows.map((r) => r.realism.realLogit)) },
    used: { poses: mean(used.map((r) => r.realism.poses)), real: mean(used.map((r) => r.realism.real)), posesLogit: mean(used.map((r) => r.realism.posesLogit)), realLogit: mean(used.map((r) => r.realism.realLogit)) },
  },
  latency: {
    e2eP50: med(rows.map((r) => r.latency.e2eMs ?? NaN).filter(Number.isFinite)), e2eP90: pct(rows.map((r) => r.latency.e2eMs ?? NaN).filter(Number.isFinite), 0.9),
    retrievalP50: med(rows.map((r) => r.latency.retrievalMs ?? NaN).filter(Number.isFinite)), guardP50: med(rows.map((r) => r.latency.guardMs ?? NaN).filter(Number.isFinite)), guardMax: Math.max(...rows.map((r) => r.latency.guardMs ?? 0)),
  },
  pairwise: has('--pairwise') ? Object.fromEntries(QUESTIONS.map((q) => [q, { real: used.filter((r) => r.pair?.[q] === 'real').length, poses: used.filter((r) => r.pair?.[q] === 'poses').length, tie: used.filter((r) => r.pair?.[q] === 'tie').length }])) : undefined,
};
writeFileSync(`${OUT}/eval-${LABEL}.json`, JSON.stringify({ summary, rows }, null, 1));
const md = [
  `# Real motion vs poses: ${LABEL}`, '', `decisions: ${FILE}`, '',
  `coverage ${segBeats}/${totalBeats} beats (${f(summary.coverage, 2)}), ${used.length}/${rows.length} prompts; guard rejections ${summary.rejected}`, '',
  '| | poses | real motion |', '|---|---|---|',
  `| Tier 1 pass rate | ${f(summary.tier1.poses.passRate)} | ${f(summary.tier1.real.passRate)} |`,
  `| Tier 1 hard fails | ${summary.tier1.poses.hard} | ${summary.tier1.real.hard} |`,
  `| realism score (all prompts, pool excl. ref + segment sources) | ${f(summary.realism.all.poses)} | ${f(summary.realism.all.real)} |`,
  `| realism logit (all) | ${f(summary.realism.all.posesLogit, 2)} | ${f(summary.realism.all.realLogit, 2)} |`,
  `| realism score (prompts with a segment) | ${f(summary.realism.used.poses)} | ${f(summary.realism.used.real)} |`,
  '', `latency: e2e p50 ${f(summary.latency.e2eP50, 0)} ms, p90 ${f(summary.latency.e2eP90, 0)} ms; retrieval p50 ${f(summary.latency.retrievalP50, 0)} ms; guard p50 ${f(summary.latency.guardP50, 0)} ms (max ${summary.latency.guardMax})`, '',
  ...(summary.pairwise ? ['| VLM pairwise (both orders) | real motion wins | poses wins | tie |', '|---|---|---|---|', ...QUESTIONS.map((q) => `| ${q} | ${summary.pairwise![q].real} | ${summary.pairwise![q].poses} | ${summary.pairwise![q].tie} |`), ''] : []),
  '| prompt | segments | T1 poses / real | realism poses / real | pair alive/natural/prompt/overall |', '|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.id} | ${r.segs.map((s) => `b${s.beat + 1} ${s.clip} [${s.label}] ${s.parts}${s.mirror ? ' mirror' : ''} x${s.speed} a${s.amplitude} p${s.p}`).join('; ') || '–'} | ${r.t1.poses.pass}/${r.t1.real.pass}${r.t1.real.hard.length ? ` HARD ${r.t1.real.hard.join(',')}` : ''} | ${f(r.realism.poses, 2)} / ${f(r.realism.real, 2)} | ${r.pair ? QUESTIONS.map((q) => r.pair![q]).join(' / ') : '–'} |`),
];
writeFileSync(`${OUT}/eval-${LABEL}.md`, md.join('\n') + '\n');
console.log(md.slice(0, 22).join('\n'));
