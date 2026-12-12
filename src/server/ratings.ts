// Human ratings routes (docs/ratings.md). Registered in ./index.ts:
//   POST /api/humanoid/rate                    -> { ok, ratingId, rev, n, judgeSource }   append to data/ratings/ratings.jsonl
//   GET  /api/humanoid/ratings/summary         -> counts, agreement of each judge signal with the ratings, reward model status
//   POST /api/humanoid/ratings/import-feedback -> { imported, skipped }   the page's feedback history as bootstrap evidence
// The judge result of every clip is recorded from the SSE `hjudge` broadcast (observe()), so a rating stores the judge
// outputs the server produced, not only the page's copy. The realism tree judge (free, ~ms) runs when a rating is saved.
import type { HumanoidClip, SequenceDecision } from '../humanoid/types.js';
import { compileClip } from '../humanoid/index.js';
import { judgeRealism, realismPerBeat } from '../humanoid/realism/index.js';
import { computeAgreement } from '../humanoid/calibrate/agreement.js';
import { recordToItem, type ImportedVersion } from '../humanoid/calibrate/items.js';
import { MIN_RATINGS, type HumanRewardModel } from '../humanoid/calibrate/reward.js';
import { buildRecord, RatingsStore } from '../humanoid/calibrate/store.js';
import { parseRateRequest, RATING_TAGS, type RatingRecord } from '../humanoid/calibrate/types.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from './service.js';

export interface RatingsServiceOptions {
  dir?: string;
  /** Compute the realism tree judge on save (default true). */
  realism?: boolean;
  log?: (m: string) => void;
}

export class RatingsService {
  readonly store: RatingsStore;
  private readonly judges = new Map<string, unknown>();

  constructor(readonly opts: RatingsServiceOptions = {}) {
    this.store = new RatingsStore(opts.dir);
  }

  /** Broadcast tap: keep the latest judge result per clip (LRU 500). */
  observe(event: string, data: unknown): void {
    if (event !== 'hjudge' || !data || typeof data !== 'object') return;
    const { clipId, judge } = data as { clipId?: string; judge?: unknown };
    if (typeof clipId !== 'string' || !judge) return;
    this.judges.delete(clipId);
    this.judges.set(clipId, judge);
    if (this.judges.size > 500) this.judges.delete(this.judges.keys().next().value!);
  }

  rate(body: unknown): { ok: true; ratingId: string; rev: number; n: number; judgeSource: RatingRecord['judgeSource'] } {
    let req: ReturnType<typeof parseRateRequest>;
    try { req = parseRateRequest(body); } catch (e) { throw new HttpError(400, (e as Error).message); }
    const all = this.store.read();
    const prev = all.find((r) => r.ratingId === req.ratingId);
    const fresh = !prev || prev.ids.clipId !== req.clipId;
    let realism: RatingRecord['realism'];
    let clipRef: string | undefined;
    if (fresh && req.decision) {
      const clip = this.clipFor(req.decision as SequenceDecision, req.clip as HumanoidClip | undefined);
      if (clip && this.opts.realism !== false) {
        try {
          const r = judgeRealism(clip);
          const pb = realismPerBeat(clip);
          realism = { score: r.score, logit: r.logit, flags: r.flags, perBeat: pb.filter((b) => Number.isFinite(b.score)).map((b) => ({ beat: b.beatIndex, score: b.score })) };
        } catch (e) {
          this.opts.log?.(`ratings: realism failed for ${req.clipId}: ${(e as Error).message}`);
        }
      }
      clipRef = this.store.archive(req.clipId, { prompt: req.prompt, decision: req.decision, clip: clip ?? req.clip });
    }
    const rec = buildRecord(req, { now: Date.now(), prev, serverJudge: this.judges.get(req.clipId), realism, clipRef });
    this.store.append(rec);
    const n = all.length + (prev ? 0 : 1);
    this.opts.log?.(`rating ${rec.ratingId} r${rec.rev} on ${req.clipId}: ${rec.rating.thumb ?? '-'} ${JSON.stringify(rec.rating.axes ?? {})} ${(rec.rating.tags ?? []).join(',')} (judge: ${rec.judgeSource}; ${n} ratings)`);
    return { ok: true, ratingId: rec.ratingId, rev: rec.rev, n, judgeSource: rec.judgeSource };
  }

  /** The clip the person saw (the page's copy), else compiled from the decision (System 0 is deterministic per code version). */
  private clipFor(decision: SequenceDecision, clip?: HumanoidClip): HumanoidClip | undefined {
    if (clip && Array.isArray((clip as { keys?: unknown[] }).keys) && typeof clip.durationMs === 'number') return clip;
    try {
      if (decision?.plan && Array.isArray(decision.beats)) return compileClip(decision);
    } catch (e) {
      this.opts.log?.(`ratings: compile failed (${(e as Error).message})`);
    }
    return undefined;
  }

  summary() {
    const recs = this.store.read();
    const items = recs.map((r) => recordToItem(r));
    const ag = computeAgreement(items);
    const modelPath = join(this.store.dir, 'reward-model.json');
    let rewardModel: Pick<HumanRewardModel, 'status' | 'n' | 'note' | 'cv' | 'fittedAt'> | undefined;
    if (existsSync(modelPath)) {
      try { const m = JSON.parse(readFileSync(modelPath, 'utf8')) as HumanRewardModel; rewardModel = { status: m.status, n: m.n, note: m.note, cv: m.cv, fittedAt: m.fittedAt }; } catch { /* ignore */ }
    }
    const imports = this.store.readImports<ImportedVersion>();
    const top = ag.signals.filter((s) => Number.isFinite(s.thumb.auc)).sort((a, b) => b.thumb.auc - a.thumb.auc);
    return {
      n: recs.length,
      thumbs: ag.thumbs,
      axes: ag.axes,
      tags: ag.tags,
      beatAttached: ag.beatAttached,
      sessions: new Set(recs.map((r) => r.ids.sessionId).filter(Boolean)).size,
      prompts: new Set(recs.map((r) => r.prompt.toLowerCase())).size,
      judgeSource: { server: recs.filter((r) => r.judgeSource === 'server').length, client: recs.filter((r) => r.judgeSource === 'client').length, none: recs.filter((r) => r.judgeSource === 'none' || !r.judgeSource).length },
      lastTs: recs.reduce((a, r) => Math.max(a, r.ts), 0) || undefined,
      agreement: {
        warnings: ag.warnings,
        pairs: ag.pairs,
        signals: ag.signals.filter((s) => s.coverage).map((s) => ({ name: s.name, coverage: s.coverage, auc: round(s.thumb.auc), se: round(s.thumb.se), rhoMatches: round(s.axes.matches.rho), rhoNatural: round(s.axes.natural.rho), rhoCharacter: round(s.axes.character.rho), pairAgreement: round(s.pairs.rate) })),
        bestForThumb: top.slice(0, 3).map((s) => ({ name: s.name, auc: round(s.thumb.auc) })),
        worstForThumb: top.slice(-3).reverse().map((s) => ({ name: s.name, auc: round(s.thumb.auc) })),
        tags: ag.tagBreakdown.filter((t) => t.n).map((t) => ({ tag: t.tag, n: t.n, best: t.best ? { name: t.best.name, auc: round(t.best.auc) } : undefined })),
      },
      humanReward: { minRatings: MIN_RATINGS, flag: process.env.HUMAN_REWARD === '1', model: rewardModel, active: process.env.HUMAN_REWARD === '1' && rewardModel?.status === 'ok' && (rewardModel?.n ?? 0) >= MIN_RATINGS },
      feedbackImport: { versions: imports.length, sessions: new Set(imports.map((v) => v.sessionId)).size },
      tagsKnown: RATING_TAGS,
      report: 'npx tsx scripts/judge-calibration.ts  ->  out/ratings/calibration.md',
    };
  }

  /** The page's feedback history (localStorage) -> data/ratings/feedback-import.jsonl, one line per new version. */
  importFeedback(body: unknown): { imported: number; skipped: number } {
    const vs = (body && typeof body === 'object' ? (body as { versions?: unknown }).versions : undefined);
    if (!Array.isArray(vs)) throw new HttpError(400, 'versions must be an array');
    const seen = new Set(this.store.readImports<ImportedVersion>().map((v) => `${v.sessionId}/${v.id}`));
    let imported = 0, skipped = 0;
    for (const x of vs.slice(0, 400)) {
      const v = x as Partial<ImportedVersion>;
      const ok = typeof v.sessionId === 'string' && typeof v.id === 'string' && typeof v.prompt === 'string' && typeof v.clipId === 'string' && /^[\w.:-]{1,100}$/.test(v.id) && /^[\w.:-]{1,100}$/.test(v.sessionId);
      if (!ok || seen.has(`${v.sessionId}/${v.id}`)) { skipped++; continue; }
      seen.add(`${v.sessionId}/${v.id}`);
      const judge = v.judge ?? this.judges.get(v.clipId!);
      this.store.appendImport({
        sessionId: v.sessionId, id: v.id, n: Number.isInteger(v.n) ? v.n : 0, ...(typeof v.parentId === 'string' ? { parentId: v.parentId } : {}),
        ...(typeof v.kind === 'string' ? { kind: v.kind.slice(0, 20) } : {}), ...(typeof v.feedback === 'string' ? { feedback: v.feedback.slice(0, 400) } : {}),
        ...(v.accepted === true ? { accepted: true } : {}), prompt: v.prompt!.slice(0, 400), clipId: v.clipId,
        ...(judge ? { judge } : {}), ...(v.decision ? { decision: v.decision } : {}), importedAt: new Date().toISOString(),
      });
      imported++;
    }
    this.opts.log?.(`ratings: imported ${imported} feedback versions (${skipped} skipped)`);
    return { imported, skipped };
  }
}

const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
