// Scorecard aggregation and reporting (pure): per-prompt metrics -> one scorecard, its markdown, a history row and
// a diff between two scorecards. Written by scripts/quality-scorecard.ts; definitions in docs/quality/README.md.
import { COMPONENTS, WEIGHTS, components, headline, mean, type ComponentName, type PromptMetrics } from './metrics.js';

export interface EvalItem {
  id: string;
  prompt: string;
  label: string;
  style: string;
  realDurationMs: number;
  sibling: string | null;
  sheet: boolean;
}
export interface EvalSet { version: number; description: string; items: EvalItem[] }

export interface Tier2Summary { matchesPrompt?: number; beatAdherence?: number; perBeat: Array<number | undefined>; costUsd: number }
export interface PairSummary { winner: 'real' | 'generated' | 'tie'; orders: Array<'real' | 'generated' | 'tie'>; reasons: string[]; costUsd: number }

export interface PromptRow {
  id: string;
  prompt: string;
  label: string;
  beats: string[];
  escalatedBeats: number[];
  genDurationMs: number;
  metrics: PromptMetrics;
  components: Partial<Record<ComponentName, number>>;
  headline: number;
  /** Another real take of the same action scored against the real clip (realistic ceiling). */
  sibling?: { id: string; headline: number; components: Partial<Record<ComponentName, number>> };
  tier2?: Tier2Summary;
  pairwise?: PairSummary;
}

export interface ScorecardSummary {
  durationRatioGeo: number;
  frozenGen: number;
  frozenReal: number;
  meanSpeedRatioGeo: number;
  peakSpeedRatioGeo: number;
  speedW1Rel: number;
  jerkP95RatioGeo: number;
  onsetSpreadGenMs: number;
  onsetSpreadRealMs: number;
  lockstepGen: number;
  lockstepReal: number;
  envelopeCorrGen: number;
  envelopeCorrReal: number;
  poseMeanDeg: number;
  poseP90Deg: number;
  t1PassGen: number;
  t1PassReal: number;
  hardFailsGen: number;
  hardFailsReal: number;
  tier2?: { matchesPrompt: number; beatAdherence: number; n: number };
  pairwise?: { preferRealRate: number; orderPreferRealRate: number; realWins: number; genWins: number; ties: number; n: number };
}

export interface Scorecard {
  label: string;
  date: string;
  git: string;
  decisionsFile: string;
  flags: string[];
  runtimeMs: number;
  costUsd: number;
  headline: number;
  /** Mean headline of real-vs-sibling-take pairs: what a different real performance scores. */
  siblingCeiling: number;
  components: Partial<Record<ComponentName, number>>;
  summary: ScorecardSummary;
  prompts: PromptRow[];
}

const geo = (xs: number[]) => {
  const v = xs.filter((x) => Number.isFinite(x) && x > 0);
  return v.length ? Math.exp(mean(v.map(Math.log))) : NaN;
};
const finite = (xs: Array<number | null | undefined>) => xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));

export function promptScore(m: PromptMetrics): { components: Partial<Record<ComponentName, number>>; headline: number } {
  const c = components(m);
  return { components: c, headline: headline(c) };
}

export function buildScorecard(meta: Omit<Scorecard, 'headline' | 'siblingCeiling' | 'components' | 'summary'>): Scorecard {
  const P = meta.prompts;
  const comp: Partial<Record<ComponentName, number>> = {};
  for (const k of COMPONENTS) {
    const v = finite(P.map((p) => p.components[k]));
    if (v.length) comp[k] = mean(v);
  }
  const phys = P.map((p) => p.metrics.physics).filter((x) => !!x);
  const t2 = P.map((p) => p.tier2).filter((x): x is Tier2Summary => !!x);
  const pw = P.map((p) => p.pairwise).filter((x): x is PairSummary => !!x);
  const summary: ScorecardSummary = {
    durationRatioGeo: geo(P.map((p) => p.metrics.timing.durationRatio)),
    frozenGen: mean(P.map((p) => p.metrics.timing.frozenFrac.gen)),
    frozenReal: mean(P.map((p) => p.metrics.timing.frozenFrac.real)),
    meanSpeedRatioGeo: geo(P.map((p) => p.metrics.timing.meanSpeed.ratio)),
    peakSpeedRatioGeo: geo(P.map((p) => p.metrics.timing.peakSpeed.ratio)),
    speedW1Rel: mean(finite(P.map((p) => p.metrics.texture.speedW1Rel))),
    jerkP95RatioGeo: geo(P.map((p) => p.metrics.texture.jerk.ratioP95)),
    onsetSpreadGenMs: mean(finite(P.map((p) => p.metrics.texture.lockstep.gen.onsetSpreadMs))),
    onsetSpreadRealMs: mean(finite(P.map((p) => p.metrics.texture.lockstep.real.onsetSpreadMs))),
    lockstepGen: mean(finite(P.map((p) => p.metrics.texture.lockstep.gen.index))),
    lockstepReal: mean(finite(P.map((p) => p.metrics.texture.lockstep.real.index))),
    envelopeCorrGen: mean(finite(P.map((p) => p.metrics.texture.lockstep.gen.envelopeCorr))),
    envelopeCorrReal: mean(finite(P.map((p) => p.metrics.texture.lockstep.real.envelopeCorr))),
    poseMeanDeg: mean(finite(P.map((p) => p.metrics.pose.meanDeg))),
    poseP90Deg: mean(finite(P.map((p) => p.metrics.pose.p90Deg))),
    t1PassGen: mean(phys.map((p) => p!.gen.passRate)),
    t1PassReal: mean(phys.map((p) => p!.real.passRate)),
    hardFailsGen: phys.reduce((a, p) => a + p!.gen.hardFails, 0),
    hardFailsReal: phys.reduce((a, p) => a + p!.real.hardFails, 0),
  };
  if (t2.length)
    summary.tier2 = {
      matchesPrompt: mean(finite(t2.map((t) => t.matchesPrompt))),
      beatAdherence: mean(finite(t2.map((t) => t.beatAdherence))),
      n: t2.length,
    };
  if (pw.length) {
    const orders = pw.flatMap((p) => p.orders);
    summary.pairwise = {
      preferRealRate: pw.filter((p) => p.winner === 'real').length / pw.length,
      orderPreferRealRate: orders.filter((o) => o === 'real').length / orders.length,
      realWins: pw.filter((p) => p.winner === 'real').length,
      genWins: pw.filter((p) => p.winner === 'generated').length,
      ties: pw.filter((p) => p.winner === 'tie').length,
      n: pw.length,
    };
  }
  return {
    ...meta,
    headline: mean(finite(P.map((p) => p.headline))),
    siblingCeiling: mean(finite(P.map((p) => p.sibling?.headline))),
    components: comp,
    summary,
  };
}

// ------------------------------------------------------------------------------------------------------------
// Formatting
// ------------------------------------------------------------------------------------------------------------

export const fmt = (v: number | undefined | null, d = 2) => (v === undefined || v === null || !Number.isFinite(v) ? '–' : v.toFixed(d));
const pct = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '–' : `${Math.round(v * 100)}%`);

export function table(head: string[], rows: Array<Array<string | number>>): string {
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

/** Key numbers in a fixed order: used by the history row, the markdown summary and --compare. */
export function keyMetrics(s: Scorecard): Array<{ key: string; label: string; value: number | undefined; better: 'up' | 'down' | 'one' | 'none'; digits?: number }> {
  const m = s.summary;
  return [
    { key: 'headline', label: 'realism score (0..1)', value: s.headline, better: 'up', digits: 3 },
    { key: 'siblingCeiling', label: 'sibling-take ceiling', value: s.siblingCeiling, better: 'none', digits: 3 },
    ...COMPONENTS.map((k) => ({ key: `c.${k}`, label: `component ${k} (w=${WEIGHTS[k]})`, value: s.components[k], better: 'up' as const, digits: 3 })),
    { key: 'durationRatioGeo', label: 'duration ratio gen/real (geo mean)', value: m.durationRatioGeo, better: 'one' },
    { key: 'frozenGen', label: 'frozen fraction gen', value: m.frozenGen, better: 'none' },
    { key: 'frozenReal', label: 'frozen fraction real', value: m.frozenReal, better: 'none' },
    { key: 'meanSpeedRatioGeo', label: 'mean speed ratio (hips/head/wrists)', value: m.meanSpeedRatioGeo, better: 'one' },
    { key: 'peakSpeedRatioGeo', label: 'peak (p95) speed ratio', value: m.peakSpeedRatioGeo, better: 'one' },
    { key: 'speedW1Rel', label: 'speed-distribution W1 / real mean speed', value: m.speedW1Rel, better: 'down' },
    { key: 'jerkP95RatioGeo', label: 'jerk p95 ratio gen/real', value: m.jerkP95RatioGeo, better: 'one' },
    { key: 'onsetSpreadGenMs', label: 'onset spread gen (ms)', value: m.onsetSpreadGenMs, better: 'none', digits: 0 },
    { key: 'onsetSpreadRealMs', label: 'onset spread real (ms)', value: m.onsetSpreadRealMs, better: 'none', digits: 0 },
    { key: 'lockstepGen', label: 'lockstep index gen', value: m.lockstepGen, better: 'none' },
    { key: 'lockstepReal', label: 'lockstep index real', value: m.lockstepReal, better: 'none' },
    { key: 'envelopeCorrGen', label: 'speed-envelope corr gen', value: m.envelopeCorrGen, better: 'none' },
    { key: 'envelopeCorrReal', label: 'speed-envelope corr real', value: m.envelopeCorrReal, better: 'none' },
    { key: 'poseMeanDeg', label: 'nearest-real-pose mean (deg)', value: m.poseMeanDeg, better: 'down', digits: 1 },
    { key: 'poseP90Deg', label: 'nearest-real-pose p90 (deg)', value: m.poseP90Deg, better: 'down', digits: 1 },
    { key: 't1PassGen', label: 'Tier 1 pass rate gen', value: m.t1PassGen, better: 'up' },
    { key: 't1PassReal', label: 'Tier 1 pass rate real', value: m.t1PassReal, better: 'none' },
    { key: 'hardFailsGen', label: 'Tier 1 hard fails gen (total)', value: m.hardFailsGen, better: 'down', digits: 0 },
    { key: 'hardFailsReal', label: 'Tier 1 hard fails real (total)', value: m.hardFailsReal, better: 'none', digits: 0 },
    { key: 't2.matchesPrompt', label: 'Tier 2 matches_prompt (gen)', value: m.tier2?.matchesPrompt, better: 'up' },
    { key: 't2.beatAdherence', label: 'Tier 2 per-beat adherence (gen)', value: m.tier2?.beatAdherence, better: 'up' },
    { key: 'pw.preferRealRate', label: 'judge prefers real (consistent verdicts)', value: m.pairwise?.preferRealRate, better: 'down' },
    { key: 'pw.orderPreferRealRate', label: 'judge prefers real (per order)', value: m.pairwise?.orderPreferRealRate, better: 'down' },
  ];
}

export function scorecardMarkdown(s: Scorecard): string {
  const m = s.summary;
  const lines: string[] = [];
  lines.push(`# Quality scorecard: ${s.label}`, '');
  lines.push(`${s.date} · git ${s.git} · decisions ${s.decisionsFile} · flags ${s.flags.join(' ') || '(none)'} · ${(s.runtimeMs / 1000).toFixed(1)} s · $${s.costUsd.toFixed(3)}`, '');
  lines.push(`**Realism score ${fmt(s.headline, 3)}** (real vs itself = 1.000; a different real take of the same action scores ${fmt(s.siblingCeiling, 3)} on average).`, '');
  lines.push('## Key metrics', '');
  lines.push(table(['metric', 'value'], keyMetrics(s).map((k) => [k.label, fmt(k.value, k.digits ?? 2)])));
  if (m.pairwise) lines.push('', `Pairwise (Tier 3 VLM, both orders): real ${m.pairwise.realWins} · generated ${m.pairwise.genWins} · tie ${m.pairwise.ties} of ${m.pairwise.n}.`);
  lines.push('', '## Per prompt', '');
  lines.push(
    table(
      ['id', 'prompt', 'score', 'sibling', 'dur g/r', 'frozen g/r', 'speed ratio', 'W1 rel', 'jerk ratio', 'spread g/r ms', 'pose°', 'T1 g/r', 'T2 match', 'pairwise'],
      s.prompts.map((p) => {
        const t = p.metrics.timing;
        const x = p.metrics.texture;
        return [
          p.id,
          p.prompt,
          fmt(p.headline, 3),
          p.sibling ? fmt(p.sibling.headline, 3) : '–',
          `${(p.genDurationMs / 1000).toFixed(1)}/${(t.durationRatio ? p.genDurationMs / t.durationRatio / 1000 : 0).toFixed(1)}s`,
          `${pct(t.frozenFrac.gen)}/${pct(t.frozenFrac.real)}`,
          fmt(t.meanSpeed.ratio),
          fmt(x.speedW1Rel),
          fmt(x.jerk.ratioP95),
          `${fmt(x.lockstep.gen.onsetSpreadMs, 0)}/${fmt(x.lockstep.real.onsetSpreadMs, 0)}`,
          fmt(p.metrics.pose.meanDeg, 1),
          p.metrics.physics ? `${pct(p.metrics.physics.gen.passRate)}/${pct(p.metrics.physics.real.passRate)}` : '–',
          p.tier2 ? fmt(p.tier2.matchesPrompt) : '–',
          p.pairwise ? p.pairwise.winner : '–',
        ];
      }),
    ),
  );
  lines.push('', '## Per-prompt components', '');
  lines.push(table(['id', ...COMPONENTS], s.prompts.map((p) => [p.id, ...COMPONENTS.map((k) => fmt(p.components[k], 2))])));
  const fails = s.prompts.filter((p) => p.metrics.physics && (p.metrics.physics.gen.fails.length || p.metrics.physics.real.fails.length));
  if (fails.length) {
    lines.push('', '## Tier 1 failures', '');
    lines.push(table(['id', 'generated', 'real'], fails.map((p) => [p.id, p.metrics.physics!.gen.fails.join(', ') || '–', p.metrics.physics!.real.fails.join(', ') || '–'])));
  }
  const reasons = s.prompts.filter((p) => p.pairwise);
  if (reasons.length) {
    lines.push('', '## Pairwise reasons (order 1: real shown first)', '');
    for (const p of reasons) lines.push(`- **${p.id}** → ${p.pairwise!.winner} (${p.pairwise!.orders.join(', ')}): ${p.pairwise!.reasons[0].replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  lines.push('', 'Definitions: docs/quality/README.md.', '');
  return lines.join('\n');
}

export const HISTORY_HEADER = [
  '| label | date | git | realism | ceiling | dur ratio | frozen g/r | speed mean/peak | W1 rel | jerk ratio | onset spread g/r ms | pose mean/p90° | T1 pass g/r | hard fails g/r | T2 match | prefers real | cost $ |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
];

export function historyRow(s: Scorecard): string {
  const m = s.summary;
  return `| ${[
    s.label,
    s.date.slice(0, 10),
    s.git,
    `**${fmt(s.headline, 3)}**`,
    fmt(s.siblingCeiling, 3),
    fmt(m.durationRatioGeo),
    `${fmt(m.frozenGen)}/${fmt(m.frozenReal)}`,
    `${fmt(m.meanSpeedRatioGeo)}/${fmt(m.peakSpeedRatioGeo)}`,
    fmt(m.speedW1Rel),
    fmt(m.jerkP95RatioGeo),
    `${fmt(m.onsetSpreadGenMs, 0)}/${fmt(m.onsetSpreadRealMs, 0)}`,
    `${fmt(m.poseMeanDeg, 1)}/${fmt(m.poseP90Deg, 1)}`,
    `${fmt(m.t1PassGen)}/${fmt(m.t1PassReal)}`,
    `${m.hardFailsGen}/${m.hardFailsReal}`,
    fmt(m.tier2?.matchesPrompt),
    m.pairwise ? `${pct(m.pairwise.preferRealRate)} (${m.pairwise.realWins}/${m.pairwise.n})` : '–',
    s.costUsd.toFixed(2),
  ].join(' | ')} |`;
}

/** Diff table A -> B over the key metrics and per-prompt scores. */
export function compareMarkdown(a: Scorecard, b: Scorecard): string {
  const ka = keyMetrics(a);
  const kb = new Map(keyMetrics(b).map((k) => [k.key, k]));
  const verdict = (k: (typeof ka)[number], va?: number, vb?: number) => {
    if (va === undefined || vb === undefined || !Number.isFinite(va) || !Number.isFinite(vb) || k.better === 'none') return '';
    const eps = 1e-9;
    let delta = 0;
    if (k.better === 'up') delta = vb - va;
    else if (k.better === 'down') delta = va - vb;
    else delta = Math.abs(Math.log(va)) - Math.abs(Math.log(vb));
    return delta > eps ? 'better' : delta < -eps ? 'worse' : 'same';
  };
  const rows = ka.map((k) => {
    const vb = kb.get(k.key)?.value;
    const d = k.value !== undefined && vb !== undefined ? vb - k.value : undefined;
    return [k.label, fmt(k.value, k.digits ?? 2), fmt(vb, k.digits ?? 2), d === undefined ? '–' : `${d >= 0 ? '+' : ''}${fmt(d, k.digits ?? 2)}`, verdict(k, k.value, vb)];
  });
  const pb = new Map(b.prompts.map((p) => [p.id, p]));
  const prow = a.prompts.map((p) => {
    const q = pb.get(p.id);
    return [p.id, fmt(p.headline, 3), fmt(q?.headline, 3), q ? `${q.headline - p.headline >= 0 ? '+' : ''}${fmt(q.headline - p.headline, 3)}` : '–'];
  });
  return [
    `# ${a.label} → ${b.label}`,
    '',
    `${a.label}: ${a.date.slice(0, 16)} git ${a.git} · ${b.label}: ${b.date.slice(0, 16)} git ${b.git}`,
    '',
    table(['metric', a.label, b.label, 'Δ', ''], rows),
    '',
    table(['prompt', a.label, b.label, 'Δ'], prow),
    '',
  ].join('\n');
}
