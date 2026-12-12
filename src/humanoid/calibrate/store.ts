// Ratings store (Node): append-only JSONL at data/ratings/ratings.jsonl (latest line per ratingId wins), decision + clip
// archive under data/ratings/clips/<clipId>.json (written once, enough to re-render or re-judge the clip later), and
// imported feedback history under data/ratings/feedback-import.jsonl. docs/ratings.md.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestRatings, parseJsonl, sanitize, type RateRequest, type RatingRecord } from './types.js';

export const DEFAULT_RATINGS_DIR = fileURLToPath(new URL('../../../data/ratings/', import.meta.url));

const sha = (v: unknown) => createHash('sha1').update(typeof v === 'string' ? v : JSON.stringify(v ?? null)).digest('hex').slice(0, 16);

interface DecisionLike {
  prompt?: string;
  beats?: Array<{ beatIndex: number; poses?: unknown; root?: unknown; tempo?: unknown; easing?: unknown; hold?: unknown; active?: unknown; hand?: unknown }>;
  plan?: { beats?: Array<{ index: number; phrase: string }>; script?: unknown; seed?: number; source?: string; scriptWriter?: { mode?: string }; userPersonality?: string };
  raw?: { escalatedBeats?: number[] };
}

/** Pure: the stored record for a rate request. `prev` = the latest record with the same ratingId (an update). */
export function buildRecord(req: RateRequest, ctx: { now: number; prev?: RatingRecord; serverJudge?: unknown; realism?: RatingRecord['realism']; clipRef?: string }): RatingRecord {
  const d = (req.decision ?? {}) as DecisionLike;
  const prevSame = ctx.prev && ctx.prev.ids.clipId === req.clipId ? ctx.prev : undefined;
  const decisionId = req.decision ? sha(d.beats?.map(({ beatIndex, poses, root, tempo, easing, hold, active, hand }) => ({ beatIndex, poses, root, tempo, easing, hold, active, hand }))) : prevSame?.ids.decisionId;
  const scriptId = d.plan?.script ? sha(d.plan.script) : prevSame?.ids.scriptId;
  const judge = ctx.serverJudge ?? req.judge ?? prevSame?.judge;
  const judgeSource: RatingRecord['judgeSource'] = ctx.serverJudge ? 'server' : req.judge ? 'client' : prevSame?.judgeSource ?? 'none';
  const v = req.version ?? {};
  const settings: RatingRecord['settings'] = {
    ...(req.settings ?? {}),
    ...(d.plan?.source ? { plannerSource: d.plan.source } : {}),
    ...(d.plan?.scriptWriter?.mode ? { scriptWriterMode: d.plan.scriptWriter.mode } : {}),
    ...(d.plan?.userPersonality ? { userPersonality: d.plan.userPersonality } : {}),
    ...(d.raw?.escalatedBeats ? { escalatedBeats: d.raw.escalatedBeats } : {}),
  };
  return sanitize({
    v: 1,
    ratingId: req.ratingId,
    ts: ctx.now,
    rev: (ctx.prev?.rev ?? 0) + 1,
    prompt: req.prompt,
    rating: req.rating,
    ids: {
      clipId: req.clipId,
      ...(v.sessionId ? { sessionId: v.sessionId } : {}),
      ...(v.versionId ? { versionId: v.versionId } : {}),
      ...(v.parentVersionId ? { parentVersionId: v.parentVersionId } : {}),
      ...(v.n !== undefined ? { versionN: v.n } : {}),
      ...(decisionId ? { decisionId } : {}),
      ...(scriptId ? { scriptId } : {}),
    },
    ...(req.version ? { version: req.version } : {}),
    ...(typeof d.plan?.seed === 'number' ? { seed: d.plan.seed } : prevSame?.seed !== undefined ? { seed: prevSame.seed } : {}),
    settings,
    beats: d.plan?.beats?.map((b) => ({ index: b.index, phrase: b.phrase })) ?? prevSame?.beats ?? [],
    ...(judge ? { judge } : {}),
    judgeSource,
    ...(ctx.realism ? { realism: ctx.realism } : prevSame?.realism ? { realism: prevSame.realism } : {}),
    ...(ctx.clipRef ? { clipRef: ctx.clipRef } : prevSame?.clipRef ? { clipRef: prevSame.clipRef } : {}),
  } satisfies RatingRecord);
}

export class RatingsStore {
  constructor(readonly dir: string = DEFAULT_RATINGS_DIR) {}
  get ratingsPath() { return join(this.dir, 'ratings.jsonl'); }
  get clipsDir() { return join(this.dir, 'clips'); }
  get importPath() { return join(this.dir, 'feedback-import.jsonl'); }

  /** Every line (including superseded revisions). */
  readRaw(): RatingRecord[] {
    if (!existsSync(this.ratingsPath)) return [];
    return parseJsonl<RatingRecord>(readFileSync(this.ratingsPath, 'utf8')).rows;
  }
  /** Latest record per ratingId. */
  read(): RatingRecord[] { return latestRatings(this.readRaw()); }

  append(r: RatingRecord): void {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.ratingsPath, JSON.stringify(r) + '\n');
  }

  /** Archive decision (+ clip) once per clip id. Returns the path relative to the store dir, or undefined. */
  archive(clipId: string, payload: { prompt: string; decision?: unknown; clip?: unknown }): string | undefined {
    if (!/^[\w.:-]{1,100}$/.test(clipId) || !payload.decision) return undefined;
    const rel = `clips/${clipId.replace(/[:]/g, '_')}.json`;
    const p = join(this.dir, rel);
    if (!existsSync(p)) {
      mkdirSync(this.clipsDir, { recursive: true });
      writeFileSync(p, JSON.stringify(sanitize({ clipId, prompt: payload.prompt, archivedAt: new Date().toISOString(), decision: payload.decision, ...(payload.clip ? { clip: payload.clip } : {}) })));
    }
    return rel;
  }

  readArchive(rel: string): { clipId: string; prompt: string; decision: unknown; clip?: unknown } | undefined {
    const p = join(this.dir, rel);
    if (!rel.startsWith('clips/') || rel.includes('..') || !existsSync(p)) return undefined;
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return undefined; }
  }

  appendImport(row: unknown): void {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.importPath, JSON.stringify(sanitize(row)) + '\n');
  }
  readImports<T = unknown>(): T[] {
    if (!existsSync(this.importPath)) return [];
    return parseJsonl<T>(readFileSync(this.importPath, 'utf8')).rows;
  }
}
