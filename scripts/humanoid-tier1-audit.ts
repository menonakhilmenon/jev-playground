// Tier 1 audit (no network): compile every prompt in data/humanoid-prompts.json with the rules pipeline and with the
// decisions recorded in out/humanoid-probe.json (5 directors on the LLM plan), sample densely and run the humanoid
// physics checks. Prints per-check pass rates and the worst offenders.
// Usage: npx tsx scripts/humanoid-tier1-audit.ts [--json out/humanoid-tier1-audit.json] [--verbose] [--decisions a.json,b.json]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { compileClip, poseMeta, sampleTrace, DEMO_DECISIONS } from '../src/humanoid/index.js';
import { HumanoidRulesProvider, RulesPlanner, type HumanoidPromptCase } from '../src/humanoid/direct/index.js';
import { recommendedSampleCount, runHumanoidChecks, HUMANOID_HARD_CHECKS } from '../src/humanoid/judge/index.js';
import { BODY_PARTS, type BeatDecision, type BodyPart, type SequenceDecision, type BeatPlan } from '../src/humanoid/types.js';

const args = process.argv.slice(2);
const flag = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const verbose = args.includes('--verbose');

const cases = (JSON.parse(readFileSync('data/humanoid-prompts.json', 'utf8')) as { prompts: HumanoidPromptCase[] }).prompts;
const poses = poseMeta();
const DEFAULTS: Record<BodyPart, string> = { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' };

/** Parse humanoid-probe picks lines: "0: head=look_down legs=sit | root=stay normal ease_in_out hold=short". */
export function parsePicks(lines: string[]): BeatDecision[] {
  return lines.map((line) => {
    const m = /^(\d+):\s*(.*?)\s*\|\s*root=(\S+)\s+(\S+)\s+(\S+)\s+hold=(\S+)/.exec(line);
    if (!m) throw new Error(`bad picks line ${line}`);
    const poses = { ...DEFAULTS };
    if (m[2] !== '(rest)') for (const kv of m[2].split(/\s+/)) {
      const [k, v] = kv.split('=');
      if ((BODY_PARTS as readonly string[]).includes(k)) poses[k as BodyPart] = v;
    }
    return { beatIndex: Number(m[1]), poses, root: m[3], tempo: m[4], easing: m[5], hold: m[6], confidence: 1, probabilities: {} } as BeatDecision;
  });
}

interface Item { label: string; decision: SequenceDecision }
const items: Item[] = [];
const planner = new RulesPlanner();
const rules = new HumanoidRulesProvider();
for (const c of cases) items.push({ label: `${c.id}/rules`, decision: rules.decideSync(planner.planSync(c.prompt), poses) });
if (existsSync('out/humanoid-probe.json')) {
  const probe = JSON.parse(readFileSync('out/humanoid-probe.json', 'utf8')) as {
    results: { id: string; prompt: string; plan: { beats: { phrase: string; emotion?: string }[] }; modes: Record<string, { picks: string[] }> }[];
  };
  for (const r of probe.results) {
    const plan: BeatPlan = { prompt: r.prompt, beats: r.plan.beats.map((b, index) => ({ index, phrase: b.phrase, ...(b.emotion ? { emotion: b.emotion } : {}) })), source: 'llm', latencyMs: 0 };
    for (const [mode, m] of Object.entries(r.modes)) {
      if (!m?.picks) continue;
      items.push({ label: `${r.id}/${mode}`, decision: { prompt: r.prompt, plan, beats: parsePicks(m.picks), source: 'decisions_api', confidence: 1, latencyMs: 0 } });
    }
  }
}
for (const [k, d] of Object.entries(DEMO_DECISIONS)) items.push({ label: `demo/${k}`, decision: d });
// --decisions a.json,b.json: also audit recorded decision files (e.g. the personality runs), compiled as recorded
for (const f of flag('--decisions')?.split(',') ?? []) {
  const entries = (JSON.parse(readFileSync(f, 'utf8')) as { entries: Record<string, { decision: SequenceDecision }> }).entries;
  for (const [id, e] of Object.entries(entries)) items.push({ label: `${f.replace(/^.*\//, '').replace(/\.json$/, '')}/${id}`, decision: e.decision });
}

const stats = new Map<string, { pass: number; total: number; fails: string[] }>();
let hardFail = 0;
for (const it of items) {
  const clip = compileClip(it.decision);
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, it.decision);
  if (res.some((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name))) hardFail++;
  for (const c of res) {
    const s = stats.get(c.name) ?? { pass: 0, total: 0, fails: [] };
    s.total++;
    if (c.pass) s.pass++;
    else s.fails.push(`${it.label}: ${c.detail}`);
    stats.set(c.name, s);
  }
}

console.log(`Tier 1 audit: ${items.length} clips (${cases.length} rules + recorded probe decisions + demos)`);
console.log(`hard-fail clips: ${hardFail}/${items.length} (${((100 * hardFail) / items.length).toFixed(1)}%)`);
const out: Record<string, { passRate: number; pass: number; total: number }> = {};
for (const [name, s] of stats) {
  out[name] = { passRate: s.pass / s.total, pass: s.pass, total: s.total };
  console.log(`${name.padEnd(24)} ${((100 * s.pass) / s.total).toFixed(1).padStart(5)}%  (${s.pass}/${s.total})`);
  for (const f of s.fails.slice(0, verbose ? 1000 : 4)) console.log(`    - ${f}`);
}
const jsonPath = flag('--json');
if (jsonPath) writeFileSync(jsonPath, JSON.stringify({ clips: items.length, hardFail, checks: out }, null, 2));
