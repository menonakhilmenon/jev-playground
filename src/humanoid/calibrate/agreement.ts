// Human ratings vs automated judges (pure): AUC of each signal for 👍/👎, Spearman against each 1-5 axis, a per-tag
// breakdown, and pair agreement (two rated versions of the same prompt: does the signal order them like the person?).
// The pairwise VLM is scored the same way on the pairs it judged. docs/ratings.md explains how to read the numbers.
import { RATING_AXES, RATING_TAGS, humanScore, type HumanRating, type RatingAxis, type RatingTag } from './types.js';
import { SIGNALS, SIGNAL_LABEL, type SignalName, type Signals } from './signals.js';
import { auc, aucSE, meanOf, signAgreement, spearman } from './metrics.js';

/** One rated clip, flattened for calibration. */
export interface CalibItem {
  id: string;
  prompt: string;
  /** Groups versions that can be compared pairwise (feedback session id, else the prompt). */
  group: string;
  versionId?: string;
  rating: HumanRating;
  signals: Signals;
  /** Where the label came from: a real rating, or bootstrap evidence (feedback text, accepted version, VLM pairwise). */
  source?: string;
}

/** A pairwise VLM verdict on two rated items (a vs b). */
export interface VlmPair { a: string; b: string; winner: 'a' | 'b' | 'tie'; question?: string }

export interface SignalAgreement {
  name: SignalName;
  label: string;
  /** Items with this signal. */
  coverage: number;
  thumb: { auc: number; se: number; nUp: number; nDown: number };
  axes: Record<RatingAxis, { rho: number; n: number }>;
  pairs: { rate: number; n: number };
}

export interface TagAgreement {
  tag: RatingTag;
  n: number;
  /** Per signal: AUC of the signal for "not tagged" vs "tagged" (> 0.5: the judge scores tagged clips lower). */
  auc: Partial<Record<SignalName, number>>;
  /** Signals whose mean is lowest relative to untagged clips (most sensitive to this complaint). */
  best?: { name: SignalName; auc: number };
}

export interface AgreementReport {
  n: number;
  thumbs: { up: number; down: number };
  axes: Record<RatingAxis, number>;
  tags: Record<RatingTag, number>;
  beatAttached: number;
  signals: SignalAgreement[];
  tagBreakdown: TagAgreement[];
  pairs: number;
  vlm?: { n: number; decisive: number; agree: number; rate: number };
  warnings: string[];
}

/** Minimum labels for a number to be worth reading (below this the report says so). */
export const MIN_FOR_AUC = 10;

/** Pairs of items in the same group whose human scores differ: pref = +1 when a is better than b. */
export function humanPairs(items: CalibItem[]): Array<{ a: CalibItem; b: CalibItem; pref: number }> {
  const byGroup = new Map<string, CalibItem[]>();
  for (const it of items) (byGroup.get(it.group) ?? byGroup.set(it.group, []).get(it.group)!).push(it);
  const out: Array<{ a: CalibItem; b: CalibItem; pref: number }> = [];
  for (const g of byGroup.values()) {
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
      const sa = humanScore(g[i].rating), sb = humanScore(g[j].rating);
      if (sa === undefined || sb === undefined || Math.abs(sa - sb) < 1e-9) continue;
      out.push({ a: g[i], b: g[j], pref: Math.sign(sa - sb) });
    }
  }
  return out;
}

export function computeAgreement(items: CalibItem[], vlmPairs: VlmPair[] = []): AgreementReport {
  const thumbItems = items.filter((x) => x.rating.thumb);
  const y = thumbItems.map((x) => (x.rating.thumb === 'up' ? 1 : 0));
  const pairs = humanPairs(items);
  const signals: SignalAgreement[] = SIGNALS.map((name) => {
    const tv = thumbItems.map((x) => x.signals[name]);
    const nUp = thumbItems.filter((x, i) => x.rating.thumb === 'up' && Number.isFinite(tv[i])).length;
    const nDown = thumbItems.filter((x, i) => x.rating.thumb === 'down' && Number.isFinite(tv[i])).length;
    const a = auc(tv, y);
    const axes = Object.fromEntries(RATING_AXES.map((ax) => [ax, spearman(items.map((x) => x.signals[name]), items.map((x) => x.rating.axes?.[ax]))])) as SignalAgreement['axes'];
    const pa = signAgreement(pairs.map((p) => (p.a.signals[name] !== undefined && p.b.signals[name] !== undefined ? p.a.signals[name]! - p.b.signals[name]! : undefined)), pairs.map((p) => p.pref));
    return { name, label: SIGNAL_LABEL[name], coverage: items.filter((x) => x.signals[name] !== undefined).length, thumb: { auc: a, se: aucSE(a, nUp, nDown), nUp, nDown }, axes, pairs: pa };
  });

  const tagBreakdown: TagAgreement[] = RATING_TAGS.map((tag) => {
    const lab = items.map((x) => (x.rating.tags?.includes(tag) ? 0 : 1));
    const n = lab.filter((v) => v === 0).length;
    const aucs: Partial<Record<SignalName, number>> = {};
    if (n) for (const s of SIGNALS) { const a = auc(items.map((x) => x.signals[s]), lab); if (Number.isFinite(a)) aucs[s] = a; }
    const best = (Object.entries(aucs) as Array<[SignalName, number]>).sort((p, q) => q[1] - p[1])[0];
    return { tag, n, auc: aucs, ...(best ? { best: { name: best[0], auc: best[1] } } : {}) };
  });

  let vlm: AgreementReport['vlm'];
  if (vlmPairs.length) {
    const byId = new Map(items.map((x) => [x.id, x]));
    let decisive = 0, agree = 0, n = 0;
    for (const p of vlmPairs) {
      const a = byId.get(p.a), b = byId.get(p.b);
      const sa = a && humanScore(a.rating), sb = b && humanScore(b.rating);
      if (sa === undefined || sb === undefined || sa === sb) continue;
      n++;
      if (p.winner === 'tie') continue;
      decisive++;
      if ((p.winner === 'a') === sa > sb) agree++;
    }
    vlm = { n, decisive, agree, rate: decisive ? agree / decisive : NaN };
  }

  const warnings: string[] = [];
  if (!items.length) warnings.push('no ratings yet: every number below is empty');
  else {
    if (thumbItems.length < MIN_FOR_AUC) warnings.push(`only ${thumbItems.length} 👍/👎 ratings: AUCs are noise below ~${MIN_FOR_AUC} (and want both classes)`);
    if (!y.includes(0) || !y.includes(1)) warnings.push('all thumbs point the same way: AUC needs both 👍 and 👎');
    if (pairs.length < 5) warnings.push(`only ${pairs.length} within-session pairs with different human scores: rate two or more versions of the same run`);
  }
  return {
    n: items.length,
    thumbs: { up: y.filter((v) => v).length, down: y.filter((v) => !v).length },
    axes: Object.fromEntries(RATING_AXES.map((a) => [a, items.filter((x) => x.rating.axes?.[a] !== undefined).length])) as Record<RatingAxis, number>,
    tags: Object.fromEntries(RATING_TAGS.map((t) => [t, items.filter((x) => x.rating.tags?.includes(t)).length])) as Record<RatingTag, number>,
    beatAttached: items.filter((x) => x.rating.beats?.length).length,
    signals,
    tagBreakdown,
    pairs: pairs.length,
    ...(vlm ? { vlm } : {}),
    warnings,
  };
}

const f2 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(2));

/** Markdown tables of an agreement report. */
export function agreementMarkdown(r: AgreementReport, title = 'Judge agreement with human ratings'): string {
  const lines = [`## ${title}`, '', `n = ${r.n} rated clips · 👍 ${r.thumbs.up} / 👎 ${r.thumbs.down} · axes ${RATING_AXES.map((a) => `${a} ${r.axes[a]}`).join(', ')} · beat-attached ${r.beatAttached} · human pairs ${r.pairs}`, ''];
  for (const w of r.warnings) lines.push(`> ⚠ ${w}`);
  if (r.warnings.length) lines.push('');
  lines.push('| signal | coverage | AUC 👍/👎 (± SE) | ρ matches | ρ natural | ρ character | pair agreement |', '|---|---|---|---|---|---|---|');
  for (const s of r.signals) {
    if (!s.coverage) continue;
    lines.push(`| ${s.label} | ${s.coverage} | ${f2(s.thumb.auc)}${Number.isFinite(s.thumb.se) ? ` ± ${f2(s.thumb.se)}` : ''} | ${f2(s.axes.matches.rho)} | ${f2(s.axes.natural.rho)} | ${f2(s.axes.character.rho)} | ${f2(s.pairs.rate)}${s.pairs.n ? ` (${s.pairs.n})` : ''} |`);
  }
  const tagged = r.tagBreakdown.filter((t) => t.n);
  if (tagged.length) {
    lines.push('', '| tag | n | most sensitive signal (AUC untagged > tagged) | reward | t2 matches | t3 mean | realism |', '|---|---|---|---|---|---|---|');
    for (const t of tagged) lines.push(`| ${t.tag} | ${t.n} | ${t.best ? `${t.best.name} ${f2(t.best.auc)}` : '–'} | ${f2(t.auc.reward)} | ${f2(t.auc.t2_matches_prompt)} | ${f2(t.auc.t3_mean)} | ${f2(t.auc.realism_tree)} |`);
  }
  if (r.vlm) lines.push('', `Pairwise VLM vs the person on ${r.vlm.n} pairs: ${r.vlm.decisive} decisive, agrees on ${r.vlm.agree} (${f2(r.vlm.rate)}).`);
  return lines.join('\n');
}

export { meanOf };
