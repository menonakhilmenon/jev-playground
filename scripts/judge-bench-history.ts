// Re-judge past decisions with the new judges (scripts/judge-bench.ts history-build / history-report; docs/judges.md).
// Every past comparison is rebuilt from its recorded decisions: a = the OLD side (baseline), b = the NEW side (the
// change). Clips are baked like the benchmark's. Old verdicts come from the original reports (per pair where on disk,
// else the published tally).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import type { BenchPair, Verdict } from '../src/humanoid/judge/bench.js';
import { judgeAccuracy } from '../src/humanoid/judge/bench.js';
import { addClip, catalogClip, clipSignals, engine, genClip, groupGen, loadCache, newStore, pairVerdicts, performerOf, scalarVerdicts, type Loaded, type Store } from './judge-bench-lib.js';
import { combinedInputs, fitCombinedWeights } from './judge-bench-report.js';
import { combinedScore } from '../src/humanoid/judge/combined.js';

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
type Entries = Record<string, { prompt: string; decision: SequenceDecision }>;
const entriesOf = (p: string): Entries => readJson<{ entries: Entries }>(p).entries;
const DIR = 'data/judgebench/history';

export type Family = 'lively_vs_head' | 'script_fast_vs_r0' | 'script_quality_vs_r0' | 'personality_v1_vs_script' | 'personality_v2_vs_script' | 'realmotion_vs_poses' | 'realref_vs_poses' | 'anchor_after_vs_before' | 'anchor_sc_vs_after' | 'selfcorrect_after_vs_before';
export interface HistoryInfo {
  family: Family;
  /** Old verdict on this pair, in old/new terms, per question of the original eval (when on disk). */
  old?: Record<string, 'old' | 'new' | 'tie'>;
  /** For real motion: the category of the beats that play a segment (locomotion / whole_body / arm_gesture / idle ...). */
  segCategory?: string;
  segLabels?: string[];
}

export const FAMILY_INFO: Record<Family, { title: string; oldTally: string; source: string }> = {
  lively_vs_head: { title: 'liveliness pass vs the same decisions without it (77 prompts)', oldTally: 'sheet VLM: lively wins natural 28-12 (37 ties), overall 28-12 -> kept', source: 'docs/lively.md, out/lively/pairwise.md' },
  script_fast_vs_r0: { title: 'fast script writer (r10) vs the original writer (r0), 35 prompts', oldTally: 'sheet VLM: expressive 16-4, natural 11-7, prompt 12-8 -> fast mode default', source: 'docs/script-iterations.md, out/script-iter/r10/pairwise-vs-r0.json' },
  script_quality_vs_r0: { title: 'quality script writer (r9) vs the original writer (r0), 35 prompts', oldTally: 'sheet VLM: expressive 24-3, natural 9-9, prompt 18-9 -> quality mode', source: 'docs/script-iterations.md, out/script-iter/r9/pairwise-vs-r0.json' },
  personality_v1_vs_script: { title: 'personality pass (v1) vs script-easing, eval20', oldTally: 'sheet VLM: script-easing preferred 11-3 (6 ties) -> fixed to v2', source: 'docs/personality.md' },
  personality_v2_vs_script: { title: 'personality pass (v2, shipped) vs script-easing, eval20', oldTally: 'not re-run (pairwise skipped after the fix)', source: 'docs/personality.md' },
  realmotion_vs_poses: { title: 'real-motion segments vs the same decisions as poses (strict leakage), eval20 + broad57', oldTally: 'sheet VLM: poses win overall 10-1 (eval20) and 31-6 (broad57) -> real motion opt-in, off by default', source: 'docs/motionlib.md, out/motionlib/eval-*-performer_action.json' },
  realref_vs_poses: { title: 'CONTROL: the actual real mocap reference vs our posed clip, eval20', oldTally: 'sheet VLM: poses win 15-2 (natural 14-3)', source: 'docs/motionlib.md, out/motionlib/eval-control-realref.json' },
  anchor_after_vs_before: { title: 'signature-move anchoring: anchored vs unanchored, 59 named-move runs', oldTally: 'sheet VLM "looks more like <move>": anchored 39-14 (6 ties) -> kept', source: 'docs/anchor.md, out/anchor/report-v*.json' },
  anchor_sc_vs_after: { title: 'anchored + self-correct vs anchored, 59 runs', oldTally: 'sheet VLM: +self-correct 23-8 (28 ties)', source: 'out/anchor/report.md' },
  selfcorrect_after_vs_before: { title: 'visual self-correct after vs before, 16 named-move prompts', oldTally: 'sheet VLM shows-prompt after 6-3 (7 ties); natural after 4-2 (10 ties) -> kept', source: 'docs/selfcorrect.md, out/selfcorrect/report.json' },
};

const SEG_CATEGORY: Record<string, string> = {};
function segCategory(d: SequenceDecision): { cat?: string; labels: string[] } {
  const segs = d.beats.filter((b) => b.segment).map((b) => b.segment!);
  if (!segs.length) return { labels: [] };
  const labels = segs.map((s) => s.label);
  const cat = (l: string, parts: string) => (/walk|turn|pace|march|run|hopscotch/.test(l) ? 'locomotion' : /idle|look_around|stretch/.test(l) ? 'idle' : /wave|bye|byebye|raise|direct_traffic|call|guide|give_directions|high_five|shake/.test(l) && parts !== 'whole_body' ? 'arm_gesture' : /wave|bye|byebye|raise|direct_traffic|call|guide|high_five/.test(l) ? 'arm_gesture' : 'whole_body_act');
  const cats = segs.map((s) => cat(s.label, s.parts));
  const c = cats.includes('locomotion') ? 'locomotion' : cats.includes('whole_body_act') ? 'whole_body_act' : cats.includes('idle') ? 'idle' : 'arm_gesture';
  void SEG_CATEGORY;
  return { cat: c, labels };
}

const mapOld = (v: string | undefined, oldName: string, newName: string): 'old' | 'new' | 'tie' => (v === newName ? 'new' : v === oldName ? 'old' : 'tie');

export async function historyBuild() {
  await engine();
  const { compileClipDetailed } = await import('../src/humanoid/compile.js');
  const { bakeClip } = await import('../src/humanoid/judge/degrade.js');
  const s: Store = newStore();
  const info: Record<string, HistoryInfo> = {};
  const pair = (id: string, prompt: string, oldKey: string, newKey: string, h: HistoryInfo) => {
    s.pairs.push({ id, cat: 'h' as never, sub: h.family, prompt, a: oldKey, b: newKey, expected: 'b', axis: 'natural' });
    info[id] = h;
  };
  const gen = (key: string, d: SequenceDecision, recipe: string, opts: { noSegments?: boolean; noLively?: boolean; cardId?: string } = {}) => {
    try {
      const c = { ...bakeClip(compileClipDetailed(d, opts).clip), id: key, prompt: d.prompt };
      return addClip(s, key, c, { kind: 'gen', recipe, group: groupGen(d.prompt), ...(opts.cardId ? { cardId: opts.cardId } : {}) }, d);
    } catch (e) { console.warn(`[history] ${key}: ${(e as Error).message}`); return undefined; }
  };

  // lively vs HEAD (same decisions without the lively answers)
  const livelyOld: Record<string, Record<string, string>> = {};
  for (const line of readFileSync('out/lively/pairwise.md', 'utf8').split('\n')) {
    const m = /^\| (\S+) \| (lively|HEAD|tie) \| (lively|HEAD|tie) \| (lively|HEAD|tie) \|/.exec(line);
    if (m) livelyOld[m[1]] = { alive: m[2], natural: m[3], overall: m[4] };
  }
  for (const [set, file] of [['eval20', 'data/quality/decisions-lively.json'], ['broad', 'out/blandness/decisions-broad-lively.json']] as const) {
    for (const [id, e] of Object.entries(entriesOf(file))) {
      const o = gen(`head:${id}`, e.decision, `${set} ${id} noLively`, { noLively: true });
      const n = gen(`lively:${id}`, e.decision, `${set} ${id} lively`);
      if (!o || !n) continue;
      const ov = livelyOld[id];
      pair(`lively:${id}`, e.prompt, o, n, { family: 'lively_vs_head', old: ov ? Object.fromEntries(Object.entries(ov).map(([k, v]) => [k, mapOld(v, 'HEAD', 'lively')])) : undefined });
    }
  }
  // script writers vs r0
  const r0 = entriesOf('out/script-iter/r0/decisions.json');
  for (const [round, fam] of [['r10', 'script_fast_vs_r0'], ['r9', 'script_quality_vs_r0']] as const) {
    const rr = entriesOf(`out/script-iter/${round}/decisions.json`);
    const res = readJson<{ res: Record<string, Record<string, string>> }>(`out/script-iter/${round}/pairwise-vs-r0.json`).res;
    for (const [id, e] of Object.entries(rr)) {
      if (!r0[id]) continue;
      const o = gen(`r0:${id}`, r0[id].decision, `script r0 ${id}`);
      const n = gen(`${round}:${id}`, e.decision, `script ${round} ${id}`);
      if (!o || !n) continue;
      const ov = res[id];
      pair(`${round}:${id}`, e.prompt, o, n, { family: fam, old: ov ? { expressive: mapOld(ov.expressive, 'ref', 'cand'), natural: mapOld(ov.natural, 'ref', 'cand'), prompt: mapOld(ov.prompt, 'ref', 'cand') } : undefined });
    }
  }
  // personality vs script-easing
  const scr = entriesOf('data/quality/decisions-script.json');
  for (const [file, fam] of [['data/quality/decisions-personality.json', 'personality_v1_vs_script'], ['data/quality/decisions-personality-v2.json', 'personality_v2_vs_script']] as const) {
    for (const [id, e] of Object.entries(entriesOf(file))) {
      if (!scr[id]) continue;
      const o = gen(`script:${id}`, scr[id].decision, `script-easing ${id}`);
      const n = gen(`${fam}:${id}`, e.decision, `${fam} ${id}`);
      if (o && n) pair(`${fam}:${id}`, e.prompt, o, n, { family: fam });
    }
  }
  // real motion vs poses (strict exclusion), and the control
  for (const [set, file, ev] of [['eval20', 'data/quality/decisions-motionlib-performer_action.json', 'out/motionlib/eval-eval20-performer_action.json'], ['broad', 'out/motionlib/decisions-broad-motionlib-performer_action.json', 'out/motionlib/eval-broad-performer_action.json']] as const) {
    const rows = existsSync(ev) ? readJson<{ rows: Array<{ id: string; pair?: Record<string, string> }> }>(ev).rows : [];
    for (const [id, e] of Object.entries(entriesOf(file))) {
      if (!e.decision.beats.some((b) => b.segment)) continue;
      const o = gen(`poses:${set}:${id}`, e.decision, `${set} ${id} poses`, { noSegments: true });
      const n = gen(`real:${set}:${id}`, e.decision, `${set} ${id} real motion`);
      if (!o || !n) continue;
      const ov = rows.find((r) => r.id === id)?.pair;
      const sc = segCategory(e.decision);
      pair(`realmotion:${set}:${id}`, e.prompt, o, n, { family: 'realmotion_vs_poses', segCategory: sc.cat, segLabels: sc.labels, old: ov ? Object.fromEntries(Object.entries(ov).map(([k, v]) => [k, mapOld(v, 'poses', 'real')])) : undefined });
    }
  }
  {
    const rows = readJson<{ rows: Array<{ id: string; prompt: string; pair?: Record<string, string> }> }>('out/motionlib/eval-control-realref.json').rows;
    const dec = entriesOf('data/quality/decisions-motionlib-performer_action.json');
    for (const r of rows) {
      if (!existsSync(`out/mocap/clips/${r.id}.json`) || !dec[r.id]) continue;
      const o = gen(`poses:eval20:${r.id}`, dec[r.id].decision, `eval20 ${r.id} poses`, { noSegments: true });
      const real = catalogClip(r.id, r.prompt);
      const n = addClip(s, `realref:${r.id}`, real, { kind: 'real', recipe: `mocap ${r.id}`, group: `perf:${performerOf(r.id)}`, take: r.id });
      if (o) pair(`realref:${r.id}`, r.prompt, o, n, { family: 'realref_vs_poses', old: r.pair ? Object.fromEntries(Object.entries(r.pair).map(([k, v]) => [k, mapOld(v, 'poses', 'real')])) : undefined });
    }
  }
  // anchoring
  for (const v of ['v1', 'v2', 'v3']) {
    const rec = readJson<{ items: Array<{ id: string; prompt: string; before: { decision: SequenceDecision }; after: { decision: SequenceDecision }; afterSc?: { decision: SequenceDecision } }> }>(`out/anchor/record-${v}.json`).items;
    // report-v*.json: pair / pairSc are 'a' (the earlier version) | 'b' (the later one) | 'tie'; anchor.card = the move card.
    const rep = readJson<Record<string, { pair?: string; pairSc?: string; anchor?: { card?: string } }>>(`out/anchor/report-${v}.json`);
    for (const it of rec) {
      const cardId = rep[it.id]?.anchor?.card;
      const b = gen(`anc:${v}:${it.id}:before`, it.before.decision, `anchor ${v} ${it.id} before`, { cardId });
      const a = gen(`anc:${v}:${it.id}:after`, it.after.decision, `anchor ${v} ${it.id} after`, { cardId });
      if (b && a) pair(`anchor:${v}:${it.id}`, it.prompt, b, a, { family: 'anchor_after_vs_before', old: typeof rep[it.id]?.pair === 'string' ? { looks_like: mapOld(rep[it.id].pair, 'a', 'b') } : undefined });
      if (it.afterSc?.decision && a) {
        const sc = gen(`anc:${v}:${it.id}:aftersc`, it.afterSc.decision, `anchor ${v} ${it.id} after+sc`, { cardId });
        if (sc) pair(`anchorsc:${v}:${it.id}`, it.prompt, a, sc, { family: 'anchor_sc_vs_after', old: typeof rep[it.id]?.pairSc === 'string' ? { looks_like: mapOld(rep[it.id].pairSc, 'a', 'b') } : undefined });
      }
    }
  }
  // self-correct
  {
    const rec = readJson<{ items: Array<{ id: string; prompt: string; before: { decision: SequenceDecision }; after: { decision: SequenceDecision } }> }>('out/selfcorrect/record.json').items;
    const rep = readJson<{ prompts: { pairwise: Array<{ shows: string; natural: string }> } }>('out/selfcorrect/report.json').prompts.pairwise;
    rec.forEach((it, i) => {
      const b = gen(`sc:${it.id}:before`, it.before.decision, `selfcorrect ${it.id} before`);
      const a = gen(`sc:${it.id}:after`, it.after.decision, `selfcorrect ${it.id} after`);
      const ov = rep?.[i];
      if (b && a) pair(`selfcorrect:${it.id}`, it.prompt, b, a, { family: 'selfcorrect_after_vs_before', old: ov ? { shows: mapOld(ov.shows, 'before', 'after'), natural: mapOld(ov.natural, 'before', 'after') } : undefined });
    });
  }
  mkdirSync(DIR, { recursive: true });
  writeFileSync(`${DIR}/set.json`, JSON.stringify({ version: 1, builtAt: new Date().toISOString(), clips: s.meta, pairs: s.pairs }, null, 1));
  writeFileSync(`${DIR}/info.json`, JSON.stringify(info, null, 1));
  writeFileSync(`${DIR}/clips.json.gz`, gzipSync(JSON.stringify(s.clips)));
  writeFileSync(`${DIR}/decisions.json.gz`, gzipSync(JSON.stringify(s.decisions)));
  const fams = new Map<string, number>();
  for (const p of s.pairs) fams.set(p.sub, (fams.get(p.sub) ?? 0) + 1);
  console.log(`[history] ${s.pairs.length} pairs, ${Object.keys(s.clips).length} clips`, Object.fromEntries(fams));
}

// ---------------- report ----------------

type Side = 'old' | 'new' | 'tie';
const toSide = (v: Verdict | undefined): Side | undefined => (v === 'a' ? 'old' : v === 'b' ? 'new' : v === 'tie' ? 'tie' : undefined);

export async function historyReport(L: Loaded) {
  const info = readJson<Record<string, HistoryInfo>>(`${DIR}/info.json`);
  const bench = (await import('./judge-bench-lib.js')).loadSet('bench');
  const benchSig = await clipSignals(bench);
  const w = fitCombinedWeights(bench, benchSig);
  const sig = await clipSignals(L);
  const combined = scalarVerdicts(L, sig, (s) => combinedScore(combinedInputs(s), w).score, 1e-6);
  const judges: Record<string, Record<string, Verdict | undefined>> = {
    'combined (new default)': combined,
    'combined motion part': scalarVerdicts(L, sig, (s) => combinedScore(combinedInputs(s), w).motion, 1e-6),
    'combined intent part': scalarVerdicts(L, sig, (s) => combinedScore(combinedInputs(s), w).intent, 1e-6),
    'realism v2': scalarVerdicts(L, sig, (s) => s.realism2Logit, 1e-6),
    'video Decisions motion': scalarVerdicts(L, sig, (s) => s.vdecMotion, 1e-6),
    'video Decisions intent': scalarVerdicts(L, sig, (s) => s.vdecIntent, 1e-6),
    'Tier 2 matches_prompt': scalarVerdicts(L, sig, (s) => s.match, 1e-6),
    'video pairwise astra natural': pairVerdicts(L, 'vpair_astra', 'natural'),
    'video pairwise astra prompt': pairVerdicts(L, 'vpair_astra', 'matches_prompt'),
    'video pairwise astra overall': pairVerdicts(L, 'vpair_astra', 'overall'),
    'video pairwise gpt-5.5 overall': pairVerdicts(L, 'vpair', 'overall'),
  };
  const fams = [...new Set(L.set.pairs.map((p) => info[p.id].family))] as Family[];
  const tally = (ps: BenchPair[], v: Record<string, Verdict | undefined>) => {
    const t = { new: 0, old: 0, tie: 0, n: 0 };
    for (const p of ps) { const s = toSide(v[p.id]); if (!s) continue; t[s]++; t.n++; }
    return t;
  };
  const fmt = (t: { new: number; old: number; tie: number; n: number }) => (t.n ? `${t.new}-${t.old} (${t.tie} ties)` : '–');
  const md: string[] = ['# Re-judging past decisions with the new judges', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/judge-bench.ts history-report\`. Cell = new-side wins - old-side wins (ties). Clips recompiled from the recorded decisions with today's engine and baked (30 fps), like the benchmark. Combined weights: fitted on the benchmark.`, ''];
  md.push('| past comparison | old verdict (source) | ' + Object.keys(judges).join(' | ') + ' |', '|---|---|' + Object.keys(judges).map(() => '---').join('|') + '|');
  const summary: Record<string, unknown> = {};
  for (const f of fams) {
    const ps = L.set.pairs.filter((p) => info[p.id].family === f);
    md.push(`| ${FAMILY_INFO[f].title} (n=${ps.length}) | ${FAMILY_INFO[f].oldTally} | ${Object.values(judges).map((v) => fmt(tally(ps, v))).join(' | ')} |`);
    summary[f] = Object.fromEntries(Object.entries(judges).map(([k, v]) => [k, tally(ps, v)]));
  }
  // per-pair flips vs the old per-pair verdicts
  md.push('', '## Per-pair agreement with the old verdicts', '', 'Where the original eval stored a per-pair verdict: on decisive old verdicts, how often the new combined judge / astra pairwise agree, and how many flip (old said new-side wins, new judge says old-side wins, or vice versa).', '', '| comparison | old question | decisive old | combined agrees / flips | astra overall agrees / flips |', '|---|---|---|---|---|');
  for (const f of fams) {
    const ps = L.set.pairs.filter((p) => info[p.id].family === f && info[p.id].old);
    if (!ps.length) continue;
    const q = Object.keys(info[ps[0].id].old!).includes('overall') ? 'overall' : Object.keys(info[ps[0].id].old!).includes('natural') ? 'natural' : Object.keys(info[ps[0].id].old!)[0];
    const dec = ps.filter((p) => info[p.id].old![q] && info[p.id].old![q] !== 'tie');
    const agree = (v: Record<string, Verdict | undefined>) => { let a = 0, fl = 0; for (const p of dec) { const s = toSide(v[p.id]); if (s === info[p.id].old![q]) a++; else if (s && s !== 'tie') fl++; } return `${a} / ${fl}`; };
    md.push(`| ${f} | ${q} | ${dec.length} | ${agree(combined)} | ${agree(judges['video pairwise astra overall'])} |`);
  }
  // real motion by category
  const rm = L.set.pairs.filter((p) => info[p.id].family === 'realmotion_vs_poses');
  if (rm.length) {
    md.push('', '## Real motion vs poses by segment category', '', '| category | n | combined | combined motion | realism v2 | video Decisions motion | astra natural | astra prompt | astra overall | old sheet VLM overall |', '|---|---|---|---|---|---|---|---|---|---|');
    const cats = [...new Set(rm.map((p) => info[p.id].segCategory ?? '?'))].sort();
    for (const c of cats) {
      const ps = rm.filter((p) => (info[p.id].segCategory ?? '?') === c);
      const old = { new: 0, old: 0, tie: 0, n: 0 };
      for (const p of ps) { const o = info[p.id].old?.overall; if (o) { old[o]++; old.n++; } }
      md.push(`| ${c} | ${ps.length} | ${fmt(tally(ps, combined))} | ${fmt(tally(ps, judges['combined motion part']))} | ${fmt(tally(ps, judges['realism v2']))} | ${fmt(tally(ps, judges['video Decisions motion']))} | ${fmt(tally(ps, judges['video pairwise astra natural']))} | ${fmt(tally(ps, judges['video pairwise astra prompt']))} | ${fmt(tally(ps, judges['video pairwise astra overall']))} | ${fmt(old)} |`);
    }
    md.push('', 'Per prompt (real motion): segment labels -> combined / astra overall', '');
    for (const p of rm) md.push(`- ${p.id} "${p.prompt}" [${info[p.id].segCategory}: ${(info[p.id].segLabels ?? []).join(', ')}] -> combined ${toSide(combined[p.id]) ?? '–'}, astra ${toSide(judges['video pairwise astra overall'][p.id]) ?? '–'}, old ${info[p.id].old?.overall ?? '–'}`);
  }
  writeFileSync('data/judgebench/history-report.md', md.join('\n') + '\n');
  writeFileSync('data/judgebench/history-report.json', JSON.stringify({ generatedAt: new Date().toISOString(), weights: w, summary }, null, 1));
  console.log(md.slice(0, 20).join('\n'));
  void judgeAccuracy;
}
