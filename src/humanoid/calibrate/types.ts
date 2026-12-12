// Human ratings: shared constants, types and request parsing (pure; imported by the browser page and the server).
// Stored as JSONL in data/ratings/ratings.jsonl, one line per save; the latest line per ratingId wins (docs/ratings.md).

export const RATING_AXES = ['matches', 'natural', 'character'] as const;
export type RatingAxis = (typeof RATING_AXES)[number];
export const RATING_AXIS_LABEL: Record<RatingAxis, string> = { matches: 'matches what I asked', natural: 'looks natural', character: 'has character' };

export const RATING_TAGS = ['wrong_pose', 'wrong_body_part', 'timing_off', 'stiff', 'weird_ending', 'feet_slide', 'too_subtle', 'too_much'] as const;
export type RatingTag = (typeof RATING_TAGS)[number];
export const RATING_TAG_LABEL: Record<RatingTag, string> = {
  wrong_pose: 'wrong pose', wrong_body_part: 'wrong body part', timing_off: 'timing off', stiff: 'stiff',
  weird_ending: 'weird ending', feet_slide: 'feet slide', too_subtle: 'too subtle', too_much: 'too much',
};

export type Thumb = 'up' | 'down';

/** What the person said about one clip (all optional except that at least one field is set). */
export interface HumanRating {
  thumb?: Thumb;
  axes?: Partial<Record<RatingAxis, number>>;
  tags?: RatingTag[];
  note?: string;
  /** Beats (0-based) the rating is about; absent = the whole clip. */
  beats?: number[];
}

/** UI settings at the moment of rating (route / mode). */
export interface RatingSettings {
  mode?: string;
  planner?: string;
  scriptMode?: string;
  system2?: boolean;
  personality?: string;
  rootMotion?: boolean;
  /** Visual self-correct requested for the run (when known). */
  selfCorrect?: boolean;
}

/** Feedback-flow context of the rated version (from the page's version history). */
export interface RatingVersionInfo {
  sessionId?: string;
  versionId?: string;
  parentVersionId?: string;
  n?: number;
  kind?: string;
  /** The feedback text that produced this version (absent on v1). */
  feedback?: string;
  /** The person clicked "👍 keep" on this version. */
  accepted?: boolean;
}

/** POST /api/humanoid/rate body. */
export interface RateRequest {
  /** Client-generated id; re-posting the same id updates the rating (append-only log, latest wins). */
  ratingId: string;
  clipId: string;
  prompt: string;
  rating: HumanRating;
  version?: RatingVersionInfo;
  settings?: RatingSettings;
  /** The run as the page has it: decision (to re-render) and optionally clip and the judge it received. */
  decision?: unknown;
  clip?: unknown;
  judge?: unknown;
}

/** One line of data/ratings/ratings.jsonl. */
export interface RatingRecord {
  v: 1;
  ratingId: string;
  ts: number;
  /** Times this rating was saved (1 on first save). */
  rev: number;
  prompt: string;
  rating: HumanRating;
  ids: { clipId: string; sessionId?: string; versionId?: string; parentVersionId?: string; versionN?: number; decisionId?: string; scriptId?: string };
  version?: RatingVersionInfo;
  seed?: number;
  settings: RatingSettings & { plannerSource?: string; scriptWriterMode?: string; userPersonality?: string; escalatedBeats?: number[] };
  beats: { index: number; phrase: string }[];
  /** Judge outputs at rating time: the server's own record of the SSE `hjudge` result and/or the page's copy. */
  judge?: unknown;
  judgeSource?: 'server' | 'client' | 'none';
  /** Offline realism tree judge on the clip, computed when the rating was saved. */
  realism?: { score: number; logit: number; flags: Record<string, boolean>; perBeat?: { beat: number; score: number }[] };
  /** Archived decision + clip for re-rendering: path relative to data/ratings/. */
  clipRef?: string;
}

export const MAX_NOTE = 600;

const ID_RE = /^[\w.:-]{1,100}$/;

/** Validate and normalize a POST /api/humanoid/rate body. Throws Error (-> 400) on bad input. Pure. */
export function parseRateRequest(body: unknown): RateRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const id = (x: unknown, what: string) => {
    if (typeof x !== 'string' || !ID_RE.test(x)) throw new Error(`${what} must be an id string (got ${JSON.stringify(x)?.slice(0, 60)})`);
    return x;
  };
  const ratingId = id(b.ratingId, 'ratingId');
  const clipId = id(b.clipId, 'clipId');
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim().slice(0, 400) : '';
  if (!prompt) throw new Error('prompt is required');
  const r = (b.rating && typeof b.rating === 'object' ? b.rating : {}) as Record<string, unknown>;
  const rating: HumanRating = {};
  if (r.thumb === 'up' || r.thumb === 'down') rating.thumb = r.thumb;
  else if (r.thumb !== undefined && r.thumb !== null) throw new Error('rating.thumb must be "up" or "down"');
  if (r.axes && typeof r.axes === 'object') {
    const axes: Partial<Record<RatingAxis, number>> = {};
    for (const a of RATING_AXES) {
      const v = (r.axes as Record<string, unknown>)[a];
      if (v === undefined || v === null) continue;
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 5) throw new Error(`rating.axes.${a} must be an integer 1-5`);
      axes[a] = v as number;
    }
    if (Object.keys(axes).length) rating.axes = axes;
  }
  if (Array.isArray(r.tags)) {
    const tags = [...new Set(r.tags.filter((t): t is RatingTag => (RATING_TAGS as readonly string[]).includes(t as string)))];
    if (tags.length) rating.tags = tags;
  }
  if (typeof r.note === 'string' && r.note.trim()) rating.note = r.note.trim().slice(0, MAX_NOTE);
  if (Array.isArray(r.beats)) {
    const beats = [...new Set(r.beats.filter((x): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 32))].sort((x, y) => x - y);
    if (beats.length) rating.beats = beats;
  }
  if (!rating.thumb && !rating.axes && !rating.tags && !rating.note) throw new Error('rating is empty: give a thumb, an axis score, a tag or a note');
  const v = (b.version && typeof b.version === 'object' ? b.version : undefined) as Record<string, unknown> | undefined;
  const optId = (x: unknown) => (typeof x === 'string' && ID_RE.test(x) ? x : undefined);
  const version: RatingVersionInfo | undefined = v
    ? strip({
        sessionId: optId(v.sessionId), versionId: optId(v.versionId), parentVersionId: optId(v.parentVersionId),
        n: Number.isInteger(v.n) ? (v.n as number) : undefined, kind: typeof v.kind === 'string' ? v.kind.slice(0, 20) : undefined,
        feedback: typeof v.feedback === 'string' ? v.feedback.slice(0, 400) : undefined, accepted: v.accepted === true ? true : undefined,
      })
    : undefined;
  const s = (b.settings && typeof b.settings === 'object' ? b.settings : {}) as Record<string, unknown>;
  const str = (x: unknown, n = 40) => (typeof x === 'string' && x ? x.slice(0, n) : undefined);
  const settings: RatingSettings = strip({
    mode: str(s.mode), planner: str(s.planner), scriptMode: str(s.scriptMode), system2: typeof s.system2 === 'boolean' ? s.system2 : undefined,
    personality: str(s.personality, 120), rootMotion: typeof s.rootMotion === 'boolean' ? s.rootMotion : undefined,
    selfCorrect: typeof s.selfCorrect === 'boolean' ? s.selfCorrect : undefined,
  });
  return {
    ratingId, clipId, prompt, rating,
    ...(version && Object.keys(version).length ? { version } : {}),
    settings,
    ...(b.decision && typeof b.decision === 'object' ? { decision: b.decision } : {}),
    ...(b.clip && typeof b.clip === 'object' ? { clip: b.clip } : {}),
    ...(b.judge && typeof b.judge === 'object' ? { judge: b.judge } : {}),
  };
}

function strip<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

const SECRET_KEY = /^(api[_-]?key|apikey|x-api-key|authorization|auth|secret|client[_-]?secret|password|passwd|access[_-]?token|refresh[_-]?token|bearer|cookie|set-cookie|openai[_-]?api[_-]?key)$/i;
const SECRET_VALUE = /\b(sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/g;

/** Deep copy without secret-looking keys, with secret-looking string values redacted. Pure. */
export function sanitize<T>(x: T, depth = 0): T {
  if (depth > 40) return undefined as T;
  if (typeof x === 'string') return x.replace(SECRET_VALUE, '[redacted]') as T;
  if (Array.isArray(x)) return x.map((v) => sanitize(v, depth + 1)) as T;
  if (x && typeof x === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = sanitize(v, depth + 1);
    }
    return out as T;
  }
  return x;
}

/** Parse JSONL text, skipping blank and malformed lines. Pure. */
export function parseJsonl<T = unknown>(text: string): { rows: T[]; bad: number } {
  const rows: T[] = [];
  let bad = 0;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { rows.push(JSON.parse(t) as T); } catch { bad++; }
  }
  return { rows, bad };
}

/** Latest record per ratingId (file order = time order), in first-seen order. Pure. */
export function latestRatings(rows: RatingRecord[]): RatingRecord[] {
  const m = new Map<string, RatingRecord>();
  for (const r of rows) if (r && r.v === 1 && typeof r.ratingId === 'string') m.set(r.ratingId, r);
  return [...m.values()];
}

/** Human score 0..1 for ordering two ratings: thumb (up 1 / down 0) and the mean axis score, averaged. */
export function humanScore(r: HumanRating): number | undefined {
  const parts: number[] = [];
  if (r.thumb) parts.push(r.thumb === 'up' ? 1 : 0);
  const ax = RATING_AXES.map((a) => r.axes?.[a]).filter((v): v is number => typeof v === 'number');
  if (ax.length) parts.push((ax.reduce((a, b) => a + b, 0) / ax.length - 1) / 4);
  return parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : undefined;
}
