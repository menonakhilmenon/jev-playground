// Judge calibration against human ratings (docs/ratings.md).
//
//   npx tsx scripts/judge-calibration.ts [report]        ratings (data/ratings/ratings.jsonl) -> agreement of every judge
//                                                         signal (AUC 👍/👎, Spearman per axis, per-tag, pair agreement),
//                                                         human-aligned reward fit (logistic + CV; data/ratings/reward-model.json),
//                                                         out/ratings/calibration.{md,json}. Offline (no API calls).
//   npx tsx scripts/judge-calibration.ts bootstrap       evidence we already have, with n = 0 ratings:
//                                                         (a) pairwise VLM verdicts between script-iteration rounds
//                                                             (out/script-iter/r*/pairwise-vs-*.json) vs per-clip judge deltas;
//                                                         (b) imported feedback history (data/ratings/feedback-import.jsonl):
//                                                             negative feedback text = 👎, kept versions = 👍;
//                                                         (c) the gangnam probe (out/ratings/gangnam.json, below).
//                                                         -> out/ratings/bootstrap.{md,json}. Offline.
//   npx tsx scripts/judge-calibration.ts gangnam --yes   paid probe: "do the gangnam style" runs + the user's feedback
//                                                         ("looks super weird", "looks nothing like the original") through
//                                                         a private HumanoidService (own capturer, temp learner state), all
//                                                         judges, plus a reference-aware VLM question; -> out/ratings/gangnam.json
//   npx tsx scripts/judge-calibration.ts pairwise --yes  paid: VLM pairwise on rated version pairs with different human scores
//                                                         -> data/ratings/pairwise.jsonl (used by report)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClip, sampleTrace } from '../src/humanoid/index.js';
import { recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { agreementMarkdown, computeAgreement, humanPairs, type CalibItem, type VlmPair } from '../src/humanoid/calibrate/agreement.js';
import { bootstrapFromFeedback, recordToItem, type ImportedVersion } from '../src/humanoid/calibrate/items.js';
import { fitHumanReward, MIN_RATINGS } from '../src/humanoid/calibrate/reward.js';
import { judgeSignals, SIGNALS, SIGNAL_LABEL, type SignalName, type Signals, type JudgeLike } from '../src/humanoid/calibrate/signals.js';
import { signAgreement } from '../src/humanoid/calibrate/metrics.js';
import { scorecardHeadline } from '../src/humanoid/calibrate/scorecard.js';
import { RatingsStore } from '../src/humanoid/calibrate/store.js';
import { humanScore } from '../src/humanoid/calibrate/types.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'report';
const has = (f: string) => argv.includes(f);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = 'out/ratings';
mkdirSync(OUT, { recursive: true });
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const f2 = (v: number | undefined, d = 2) => (v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d));
const store = new RatingsStore(val('--dir') ?? undefined);

// ---------------- offline signals for a clip (cached) ----------------
const CACHE_P = `${OUT}/signal-cache.json`;
const cache: Record<string, Signals> = existsSync(CACHE_P) ? readJson(CACHE_P) : {};
function offlineSignals(key: string, decision: SequenceDecision, prompt: string, clip?: HumanoidClip): Signals {
  if (cache[key]) return cache[key];
  const c = clip ?? compileClip(decision);
  const trace = sampleTrace(c, recommendedSampleCount(c));
  const tier1 = runHumanoidChecks(c, trace, decision);
  const r = judgeRealism(c);
  const s = judgeSignals({ tier1 }, { realism: r, scorecard: scorecardHeadline(c, decision, prompt) });
  cache[key] = { tier1_pass_rate: s.tier1_pass_rate, tier1_no_hard_fail: s.tier1_no_hard_fail, realism_tree: s.realism_tree, realism_logit: s.realism_logit, ...(s.scorecard_headline !== undefined ? { scorecard_headline: s.scorecard_headline } : {}) };
  return cache[key];
}
const saveCache = () => writeFileSync(CACHE_P, JSON.stringify(cache));

// ---------------- report ----------------
function report() {
  const recs = store.read();
  const items: CalibItem[] = recs.map((r) => {
    let extra: { scorecard?: number } = {};
    const arch = r.clipRef ? store.readArchive(r.clipRef) : undefined;
    if (arch?.decision) {
      const off = offlineSignals(`rating:${r.ids.clipId}`, arch.decision as SequenceDecision, r.prompt, arch.clip as HumanoidClip | undefined);
      extra = { scorecard: off.scorecard_headline };
      const it = recordToItem(r, { ...extra, realism: r.realism ?? (off.realism_tree !== undefined ? { score: off.realism_tree, logit: off.realism_logit!, flags: {} } : undefined) });
      if (r.judgeSource === 'none') Object.assign(it.signals, { tier1_pass_rate: off.tier1_pass_rate, tier1_no_hard_fail: off.tier1_no_hard_fail });
      return it;
    }
    return recordToItem(r);
  });
  saveCache();
  const pairsP = join(store.dir, 'pairwise.jsonl');
  const vlm: VlmPair[] = existsSync(pairsP) ? readFileSync(pairsP, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as VlmPair) : [];
  const ag = computeAgreement(items, vlm);
  const model = fitHumanReward(items);
  writeFileSync(join(store.dir, 'reward-model.json'), JSON.stringify(model, null, 1));
  const boot = existsSync(`${OUT}/bootstrap.md`) ? `\n\nBootstrap evidence (no ratings needed): see [bootstrap.md](bootstrap.md).` : '';
  const md = [
    '# Judge calibration vs human ratings', '',
    `Generated ${new Date().toISOString()} from ${store.ratingsPath} (${recs.length} ratings; latest revision per rating).`, '',
    agreementMarkdown(ag), '',
    '## Human-aligned reward', '',
    `Status: **${model.status}**. ${model.note}`,
    ...(model.topWeights ? ['', '| signal | weight (standardized) |', '|---|---|', ...model.topWeights.map((w) => `| ${w.name} | ${f2(w.w)} |`)] : []),
    '', `The learner uses it only with HUMAN_REWARD=1 and status ok with n >= ${MIN_RATINGS} (src/humanoid/calibrate/learner.ts).`,
    boot,
  ].join('\n');
  writeFileSync(`${OUT}/calibration.md`, md + '\n');
  writeFileSync(`${OUT}/calibration.json`, JSON.stringify({ agreement: ag, model }, null, 1));
  console.log(md);
  console.log(`\nwrote ${OUT}/calibration.md, ${OUT}/calibration.json, ${join(store.dir, 'reward-model.json')}`);
}

// ---------------- bootstrap ----------------
interface PairRow { source: string; id: string; question: string; winner: 'cand' | 'ref'; delta: Partial<Record<SignalName, number>> }

function scriptIterPairs(): { rows: PairRow[]; files: string[] } {
  const rows: PairRow[] = [];
  const files: string[] = [];
  const dir = 'out/script-iter';
  if (!existsSync(dir)) return { rows, files };
  const sig = new Map<string, Signals>();
  const signalsOf = (round: string, id: string): Signals | undefined => {
    const k = `${round}/${id}`;
    if (sig.has(k)) return sig.get(k);
    const dp = `${dir}/${round}/decisions.json`, jp = `${dir}/${round}/judges.json`;
    if (!existsSync(dp)) return undefined;
    const dec = readJson<{ entries: Record<string, { prompt: string; decision: SequenceDecision }> }>(dp).entries[id];
    if (!dec) return undefined;
    const j = existsSync(jp) ? readJson<Record<string, { t2?: { matches?: number; adherence?: number }; t3?: Record<string, number> }>>(jp)[id] : undefined;
    const off = offlineSignals(`si:${round}:${id}`, dec.decision, dec.prompt);
    const s: Signals = { ...off };
    if (j?.t2?.matches !== undefined) s.t2_matches_prompt = j.t2.matches;
    if (j?.t2?.adherence !== undefined) s.t2_beat_adherence = j.t2.adherence;
    if (j?.t3) {
      const t3 = judgeSignals({ tier3: { scores: j.t3 } });
      Object.assign(s, t3);
    }
    sig.set(k, s);
    return s;
  };
  for (const round of readdirSync(dir)) {
    if (!existsSync(`${dir}/${round}`) || !round.startsWith('r')) continue;
    for (const f of readdirSync(`${dir}/${round}`).filter((x) => /^pairwise-vs-.+\.json$/.test(x))) {
      const ref = f.replace(/^pairwise-vs-|\.json$/g, '');
      files.push(`${dir}/${round}/${f}`);
      const pw = readJson<{ res: Record<string, Record<string, string>> }>(`${dir}/${round}/${f}`);
      for (const [id, v] of Object.entries(pw.res)) {
        const a = signalsOf(round, id), b = signalsOf(ref, id);
        if (!a || !b) continue;
        const delta: Partial<Record<SignalName, number>> = {};
        for (const s of SIGNALS) if (a[s] !== undefined && b[s] !== undefined) delta[s] = a[s]! - b[s]!;
        for (const q of ['expressive', 'natural', 'prompt']) {
          if (v[q] === 'cand' || v[q] === 'ref') rows.push({ source: `${round} vs ${ref}`, id, question: q, winner: v[q] as 'cand' | 'ref', delta });
        }
      }
    }
  }
  saveCache();
  return { rows, files };
}

interface GangnamClip {
  label: string; prompt: string; clipId: string; seed?: number; scriptMode?: string; feedback?: string; parent?: string;
  beats: string[]; judge?: JudgeLike & { critique?: string; perBeat?: Array<{ beat: number; score: number; issue?: string }> }; realism?: { score: number; flags: Record<string, boolean> };
  reference?: { recognizable: number; elements: Record<string, boolean>; verdict: string }; sheet?: string; userVerdict?: string;
}

function bootstrap() {
  const lines: string[] = ['# Bootstrap: what existing evidence says about the judges', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/judge-calibration.ts bootstrap\`. No human ratings are needed; every source below is a proxy and is labelled as such.`, ''];
  const json: Record<string, unknown> = {};

  // (a) pairwise VLM between script rounds
  const { rows, files } = scriptIterPairs();
  lines.push('## (a) Pairwise VLM verdicts between script-iteration rounds vs per-clip judge deltas', '',
    `Source: ${files.length} files out/script-iter/r*/pairwise-vs-*.json (a VLM compared the same prompt's clip from two rounds in both orders; order-inconsistent = tie, dropped here). Per-clip signals: Tier 2 / Tier 3 from each round's judges.json; Tier 1, realism tree and the mocap scorecard recomputed offline from the recorded decisions. A signal "agrees" when its delta (candidate - reference) has the sign of the VLM verdict; 0.5 = chance.`, '');
  const qs = ['prompt', 'natural', 'expressive'];
  const table: Record<string, Record<string, { rate: number; n: number; ties: number; rateUntied: number }>> = {};
  for (const s of SIGNALS) {
    table[s] = {};
    for (const q of qs) {
      const rr = rows.filter((r) => r.question === q);
      table[s][q] = signAgreement(rr.map((r) => r.delta[s]), rr.map((r) => (r.winner === 'cand' ? 1 : -1)));
    }
  }
  lines.push(`Decisive verdicts: ${qs.map((q) => `${q} ${rows.filter((r) => r.question === q).length}`).join(', ')}.`, '',
    'Cell: agreement with ties counted 1/2 · [agreement when the signal moved at all] · share of pairs where the signal did not move (n pairs).', '',
    '| signal | agrees on "performs the prompt more clearly" | on "more natural" | on "more expressive" |', '|---|---|---|---|');
  for (const s of SIGNALS) {
    if (!qs.some((q) => table[s][q].n)) continue;
    lines.push(`| ${SIGNAL_LABEL[s]} | ${qs.map((q) => { const t = table[s][q]; return `**${f2(t.rate)}** · [${f2(t.rateUntied)}] · ${Math.round((100 * t.ties) / Math.max(1, t.n))}% flat (${t.n})`; }).join(' | ')} |`);
  }
  json.scriptIter = { files, n: rows.length, table };

  // (b) imported feedback history
  const imports = store.readImports<ImportedVersion>();
  lines.push('', '## (b) Feedback history from the page (negative feedback text = 👎, kept = 👍)', '');
  if (!imports.length) {
    lines.push('No feedback history imported yet. The page keeps it in the browser only (localStorage), and the server keeps sessions in memory (lost on restart), so the gangnam session is not on disk. To include it: open the humanoid page in the browser where you ran the session, click **your ratings → import feedback history**, then re-run this command.');
  } else {
    const realismOf = (v: ImportedVersion) => {
      if (!v.decision) return undefined;
      try { const r = judgeRealism(compileClip(v.decision as SequenceDecision)); return { score: r.score, logit: r.logit }; } catch { return undefined; }
    };
    const items = bootstrapFromFeedback(imports, realismOf);
    const ag = computeAgreement(items);
    lines.push(`${imports.length} versions in ${new Set(imports.map((v) => v.sessionId)).size} sessions; ${items.length} got a label (${items.filter((i) => i.rating.thumb === 'down').length} 👎 from feedback text, ${items.filter((i) => i.rating.thumb === 'up').length} 👍).`, '');
    lines.push('| session / version | prompt | label | evidence | reward | t2 matches | t3 adherence | t3 natural | realism |', '|---|---|---|---|---|---|---|---|---|');
    for (const it of items) lines.push(`| ${it.id} | ${it.prompt.slice(0, 40)} | ${it.rating.thumb === 'up' ? '👍' : '👎'} | ${(it.rating.note ?? it.source ?? '').slice(0, 60)} | ${f2(it.signals.reward)} | ${f2(it.signals.t2_matches_prompt)} | ${f2(it.signals.t3_prompt_adherence, 0)} | ${f2(it.signals.t3_naturalness, 0)} | ${f2(it.signals.realism_tree)} |`);
    lines.push('', agreementMarkdown(ag, 'Agreement on feedback-derived labels'));
    json.feedback = { items, agreement: ag };
  }

  // (c) gangnam probe
  lines.push('', '## (c) "do the gangnam style": would the judges have flagged it?', '');
  if (existsSync(`${OUT}/gangnam.json`)) {
    const g = readJson<{ ranAt: string; codeNote: string; clips: GangnamClip[]; control?: GangnamClip[] }>(`${OUT}/gangnam.json`);
    lines.push(`Probe run ${g.ranAt} (\`judge-calibration.ts gangnam\`). ${g.codeNote}`, '',
      'Flag thresholds used by the pipeline: reward < 0.5 is shown red, a beat < 0.5 is a weak beat; matches_prompt < 0.5 means the VLM does not see the requested action. "reference" = a separate VLM question that names what the real dance looks like (gallop with crossed wrists, lasso arm, side-to-side hop): recognizability 1-5.', '',
      '| clip | how made | user verdict | reward | T1 pass | t2 matches | t2 beats (mean / min) | T3 adh / nat / expr | realism | reference recognizable (1-5) | flagged? |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const c of [...g.clips, ...(g.control ?? [])]) {
      const s = judgeSignals(c.judge, { realism: c.realism ? { score: c.realism.score, logit: 0 } : undefined });
      const flagged = [
        (s.reward ?? 1) < 0.5 ? 'reward' : '', (s.t2_matches_prompt ?? 1) < 0.5 ? 'matches_prompt' : '', (s.t2_beat_min ?? 1) < 0.5 ? 'a beat' : '',
        (s.t3_prompt_adherence ?? 5) <= 2 ? 'T3 adherence' : '', (s.t3_naturalness ?? 5) <= 2 ? 'T3 natural' : '',
      ].filter(Boolean);
      lines.push(`| ${c.label} (${c.clipId.slice(0, 10)}) | ${c.feedback ? `feedback “${c.feedback}”` : `${c.scriptMode ?? 'fast'} seed ${c.seed ?? '–'}`} | ${c.userVerdict ?? '–'} | ${f2(s.reward)} | ${f2(s.tier1_pass_rate)} | ${f2(s.t2_matches_prompt)} | ${f2(s.t2_beat_adherence)} / ${f2(s.t2_beat_min)} | ${f2(s.t3_prompt_adherence, 0)} / ${f2(s.t3_naturalness, 0)} / ${f2(s.t3_expressiveness, 0)} | ${f2(s.realism_tree)} | ${c.reference ? `${c.reference.recognizable}` : '–'} | ${flagged.length ? flagged.join(', ') : '**no**'} |`);
    }
    // why the combined reward stays "fine": matches_prompt is one predicate among many in the Tier 2 mean
    const all = [...g.clips, ...(g.control ?? [])];
    const w = all.map((c) => { const n = (c.judge?.tier2 ?? []).length; return n ? 0.2 / n : NaN; }).filter(Number.isFinite);
    const neg = g.clips.filter((c) => c.userVerdict?.startsWith('👎'));
    const t3vals = new Set(all.flatMap((c) => Object.values(c.judge?.tier3?.scores ?? {})));
    const gated = (c: GangnamClip) => { const s = judgeSignals(c.judge); return (s.t2_matches_prompt ?? 1) < 0.5 ? Math.min(s.reward ?? 0, 0.4) : s.reward; };
    lines.push('', '**Why the reward said "fine"**', '',
      `- matches_prompt carries ${f2(Math.min(...w) * 100, 1)}-${f2(Math.max(...w) * 100, 1)}% of the reward: it is 1 of ${Math.min(...all.map((c) => (c.judge?.tier2 ?? []).length))}-${Math.max(...all.map((c) => (c.judge?.tier2 ?? []).length))} Tier 2 predicates averaged into Tier 2's 20% (bad-polarity predicates near 0 and the beat predicates, which check the LLM's own beat phrases, pull the mean up).`,
      `- Tier 3 rubric values used across all ${all.length} clips: {${[...t3vals].sort().join(', ')}}; it gives the same 3s to the user-rejected versions as to the control.`,
      `- On the clips the user rejected (${neg.length}): reward ${neg.map((c) => f2(judgeSignals(c.judge).reward)).join(', ')}; with a matches_prompt < 0.5 gate (cap 0.4) they would read ${neg.map((c) => f2(gated(c))).join(', ')}.`,
      `- Per-beat "shows X" is circular: it checks the script's own phrases ("sets up with a jaunty bounce"), so a version that does what its script says scores high even when the script is not the dance (v2: ${f2(judgeSignals(g.clips.find((c) => c.label.startsWith('v2'))?.judge).t2_beat_adherence)}).`,
    );
    lines.push('', 'Beat plans and the reference judge\'s verdicts:', '');
    for (const c of g.clips) {
      lines.push(`- **${c.label}**: ${c.beats.map((b, i) => `${i + 1}. ${b}`).join(' · ')}`);
      if (c.reference) lines.push(`  - reference VLM (${c.reference.recognizable}/5; ${Object.entries(c.reference.elements).map(([k, v]) => `${k} ${v ? '✓' : '✗'}`).join(', ')}): ${c.reference.verdict}`);
      if (c.judge?.critique) lines.push(`  - Tier 3 critique: ${c.judge.critique.replace(/\n/g, ' ').slice(0, 300)}`);
    }
    json.gangnam = g;
  } else lines.push('Not run yet: `npx tsx scripts/judge-calibration.ts gangnam --yes`.');

  writeFileSync(`${OUT}/bootstrap.md`, lines.join('\n') + '\n');
  writeFileSync(`${OUT}/bootstrap.json`, JSON.stringify(json, null, 1));
  console.log(lines.join('\n'));
  console.log(`\nwrote ${OUT}/bootstrap.md`);
}

// ---------------- gangnam probe (paid) ----------------
const REF_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    recognizable: { type: 'integer', enum: [1, 2, 3, 4, 5], description: '5 = anyone who knows the dance would recognize it from these frames; 1 = not at all' },
    gallop_crossed_wrists: { type: 'boolean', description: 'Both forearms held forward at chest height with wrists crossed, as if holding reins, while the legs do a hopping gallop' },
    lasso_arm: { type: 'boolean', description: 'One hand raised over the head circling as if swinging a lasso' },
    side_hop_rhythm: { type: 'boolean', description: 'A bouncy side-to-side or in-place hop with bent knees, on a clear rhythm' },
    verdict: { type: 'string', description: 'One or two sentences: what reads as the dance and what does not' },
  },
  required: ['recognizable', 'gallop_crossed_wrists', 'lasso_arm', 'side_hop_rhythm', 'verdict'],
};

async function gangnam() {
  if (!has('--yes')) { console.log('paid probe (~$1-3: script writer, Decisions, Tier 2/3, reference VLM): add --yes'); return; }
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set');
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const { callVision } = await import('../src/judge/tier3.js');
  const tmp = mkdtempSync(join(tmpdir(), 'gangnam-'));
  const sheetDir = `${OUT}/gangnam`;
  mkdirSync(sheetDir, { recursive: true });
  const judges = new Map<string, unknown>();
  const svc = new HumanoidService({ statePath: join(tmp, 'state.json'), sheetDir, log: (m) => console.log(`  [svc] ${m}`) });
  svc.onBroadcast((ev, data) => { if (ev === 'hjudge') { const d = data as { clipId: string; judge: unknown }; judges.set(d.clipId, d.judge); } });
  const prompt = val('--prompt') ?? 'do the gangnam style';
  const seeds = (val('--seeds') ?? '11,22,33').split(',').map(Number);
  const clips: GangnamClip[] = [];
  const record = async (label: string, run: { prompt: string; decision: SequenceDecision; clip: HumanoidClip }, meta: Partial<GangnamClip>) => {
    await svc.drain();
    const j = judges.get(run.clip.id) as GangnamClip['judge'];
    const r = judgeRealism(run.clip);
    const sheet = `${sheetDir}/${run.clip.id}.png`;
    let reference: GangnamClip['reference'];
    if (existsSync(sheet) && /gangnam/i.test(run.prompt)) {
      try {
        const v = await callVision({
          system: 'You are a dance expert who knows the Gangnam Style music video (PSY, 2012) well.',
          text: 'The image is a contact sheet of an animation of a plain wooden mannequin (no face, no fingers), frames left to right, top to bottom. The animation was meant to be "the Gangnam Style dance". Judge only what the frames show. How recognizable is it as the Gangnam Style dance, and which signature elements are present?',
          images: [readFileSync(sheet)], schemaName: 'gangnam_ref', schema: REF_SCHEMA,
        }, {});
        const o = v.json as Record<string, unknown>;
        reference = { recognizable: Number(o.recognizable), elements: { gallop_crossed_wrists: !!o.gallop_crossed_wrists, lasso_arm: !!o.lasso_arm, side_hop_rhythm: !!o.side_hop_rhythm }, verdict: String(o.verdict ?? '') };
      } catch (e) { console.warn(`reference VLM failed: ${(e as Error).message}`); }
    }
    const c: GangnamClip = { label, prompt: run.prompt, clipId: run.clip.id, beats: run.decision.plan.beats.map((b) => b.phrase), ...(j ? { judge: j } : {}), realism: { score: r.score, flags: r.flags }, ...(reference ? { reference } : {}), ...(existsSync(sheet) ? { sheet } : {}), ...meta };
    console.log(`${label}: reward ${f2((j as JudgeLike | undefined)?.reward)} realism ${f2(r.score)} ref ${reference?.recognizable ?? '–'} · ${c.beats.join(' | ')}`);
    clips.push(c);
    return c;
  };
  try {
    const runs: Array<{ prompt: string; decision: SequenceDecision; clip: HumanoidClip; ts: number }> = [];
    for (const seed of seeds) {
      const run = await svc.run({ prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed });
      runs.push(run as typeof runs[number]);
      await record(`v1 seed ${seed}`, run, { seed, scriptMode: 'fast' });
    }
    if (!has('--no-quality')) {
      const run = await svc.run({ prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'quality', seed: seeds[0] });
      await record('v1 quality', run, { seed: seeds[0], scriptMode: 'quality' });
    }
    // the user's session: feedback on v1, then on v2
    const base = runs[0];
    const sid = `s_probe${Date.now().toString(36)}`;
    const v2 = await svc.revise({ sessionId: sid, baseVersionId: `v_${base.clip.id}`.slice(0, 80), base, feedback: 'looks super weird', scriptMode: 'fast' } as never);
    clips[0].userVerdict = '👎 (replayed) “looks super weird”';
    const c2 = await record('v2 after “looks super weird”', v2, { feedback: 'looks super weird', parent: base.clip.id });
    const v3 = await svc.revise({ sessionId: sid, baseVersionId: v2.revision.versionId, feedback: 'looks nothing like the original', scriptMode: 'fast' } as never);
    c2.userVerdict = '👎 (replayed) “looks nothing like the original”';
    await record('v3 after “nothing like the original”', v3, { feedback: 'looks nothing like the original', parent: v2.clip.id });
    // a control prompt the judges should handle (plain, script-checkable)
    const control: GangnamClip[] = [];
    if (!has('--no-control')) {
      const run = await svc.run({ prompt: 'wave hello, then take a bow', mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: 7 });
      control.push(await record('control: wave + bow', run, { seed: 7 }));
      clips.pop();
    }
    const codeNote = 'Runs on the current working tree (includes the in-progress gallop cycle work in src/humanoid/cycles.ts by the self-correction agent), so v1 may already look better than what the user saw; the user\'s own versions are not on disk. The 👎 labels are the user\'s feedback texts replayed on these regenerated versions (same prompt, same words), not the user\'s own clips.';
    writeFileSync(`${OUT}/gangnam.json`, JSON.stringify({ ranAt: new Date().toISOString(), prompt, codeNote, clips, control }, null, 1));
    console.log(`wrote ${OUT}/gangnam.json`);
  } finally {
    await svc.drain().catch(() => {});
    await svc.close();
  }
}

// ---------------- pairwise on rated pairs (paid) ----------------
async function pairwise() {
  const recs = store.read();
  const items = recs.map((r) => recordToItem(r));
  const pairs = humanPairs(items);
  console.log(`${pairs.length} rated pairs with different human scores`);
  if (!pairs.length) return;
  if (!has('--yes')) { console.log(`~$${(pairs.length * 0.06).toFixed(2)}: add --yes`); return; }
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { compareClips } = await import('../src/humanoid/judge/tier3.js');
  const cap = await createCapturer();
  const pairsP = join(store.dir, 'pairwise.jsonl');
  const done = new Set(existsSync(pairsP) ? readFileSync(pairsP, 'utf8').split('\n').filter(Boolean).map((l) => { const p = JSON.parse(l) as VlmPair; return `${p.a}|${p.b}`; }) : []);
  try {
    for (const p of pairs) {
      if (done.has(`${p.a.id}|${p.b.id}`)) continue;
      const ra = recs.find((r) => r.ratingId === p.a.id)!, rb = recs.find((r) => r.ratingId === p.b.id)!;
      const aa = ra.clipRef ? store.readArchive(ra.clipRef) : undefined, ab = rb.clipRef ? store.readArchive(rb.clipRef) : undefined;
      if (!aa || !ab) continue;
      const ca = (aa.clip as HumanoidClip | undefined) ?? compileClip(aa.decision as SequenceDecision), cb = (ab.clip as HumanoidClip | undefined) ?? compileClip(ab.decision as SequenceDecision);
      const res = await compareClips(
        { clip: ca, trace: sampleTrace(ca, recommendedSampleCount(ca)), decision: aa.decision as SequenceDecision, sheetPng: await cap.contactSheet(ca) },
        { clip: cb, trace: sampleTrace(cb, recommendedSampleCount(cb)), decision: ab.decision as SequenceDecision, sheetPng: await cap.contactSheet(cb) },
      );
      const row: VlmPair = { a: p.a.id, b: p.b.id, winner: res.winner === 'A' ? 'a' : res.winner === 'B' ? 'b' : 'tie' };
      appendFileSync(pairsP, JSON.stringify({ ...row, reasons: res.reasons, human: { a: humanScore(p.a.rating), b: humanScore(p.b.rating) }, costUsd: res.costUsd }) + '\n');
      console.log(`${p.a.id} vs ${p.b.id}: VLM ${row.winner}, human ${p.pref > 0 ? 'a' : 'b'}`);
    }
  } finally { await cap.close(); }
}

const main = async () => {
  if (cmd === 'report') report();
  else if (cmd === 'bootstrap') bootstrap();
  else if (cmd === 'gangnam') await gangnam();
  else if (cmd === 'pairwise') await pairwise();
  else throw new Error('usage: judge-calibration.ts [report|bootstrap|gangnam --yes|pairwise --yes]');
};
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
