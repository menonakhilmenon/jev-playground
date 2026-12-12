// Rated records and bootstrap evidence -> CalibItems (pure). Bootstrap labels (docs/ratings.md, "Bootstrap"):
//   - feedback text on a version: clearly negative text ("looks super weird", "nothing like the original") = 👎 for the
//     version it was written about; clearly positive text = 👍; plain change requests ("bigger wave") are no label;
//   - a version the person kept (👍 keep in the feedback flow) = 👍;
//   - pairwise VLM verdicts are pair labels (VlmPair), not item labels.
import type { CalibItem } from './agreement.js';
import { judgeSignals, type JudgeLike } from './signals.js';
import type { HumanRating, RatingRecord, RatingTag } from './types.js';

export function recordToItem(r: RatingRecord, extra: { scorecard?: number; realism?: RatingRecord['realism'] } = {}): CalibItem {
  const realism = extra.realism ?? r.realism;
  return {
    id: r.ratingId,
    prompt: r.prompt,
    group: r.ids.sessionId ?? `prompt:${r.prompt.toLowerCase()}`,
    ...(r.ids.versionId ? { versionId: r.ids.versionId } : {}),
    rating: r.rating,
    signals: judgeSignals(r.judge as JudgeLike | undefined, { realism, scorecard: extra.scorecard, beats: r.rating.beats }),
    source: 'rating',
  };
}

const NEG = [
  /\bweird\b/, /\bnothing like\b/, /\bnot like\b/, /\bdoesn'?t look like\b/, /\bdoes not look like\b/, /\bwrong\b/, /\bbad\b/, /\bugly\b/,
  /\bbroken\b/, /\bawful\b/, /\bterrible\b/, /\bhorrible\b/, /\bworse\b/, /\brobotic\b/, /\bunnatural\b/, /\bstiff\b/, /\bcreepy\b/,
  /\bjanky\b/, /\bglitch/, /\bnonsense\b/, /\bmakes no sense\b/, /\bwhat is this\b/, /\bdoesn'?t (?:work|make sense)\b/, /\bnot (?:even )?close\b/,
  /\bno\b,? (?:that|this)/, /\bstill (?:not|doesn'?t|wrong|weird)\b/, /\bnope\b/, /\bmeh\b/, /\bboring\b/, /\blifeless\b/,
];
const POS = [/\b(?:looks )?(?:good|great|nice|perfect|awesome|excellent|amazing|love it|beautiful)\b/, /\bbetter\b/, /\bthat'?s it\b/, /\byes\b/];

/** -1 clearly negative, +1 clearly positive, 0 a neutral change request. "better but ..." counts as neutral. Pure. */
export function feedbackSentiment(text: string): -1 | 0 | 1 {
  const t = text.toLowerCase();
  const negated = /\b(?:not|isn'?t|wasn'?t|no|never) (?:very |that |so )?(?:good|great|nice|better|perfect|right)\b/.test(t);
  const neg = negated || NEG.some((re) => re.test(t));
  const pos = POS.some((re) => re.test(t)) && !negated;
  if (neg && !pos) return -1;
  if (pos && !neg && !/\bbut\b/.test(t)) return 1;
  return 0;
}

/** Tags a feedback text implies (for the per-tag bootstrap). Pure. */
export function feedbackTags(text: string): RatingTag[] {
  const t = text.toLowerCase();
  const out: RatingTag[] = [];
  if (/\bnothing like|not like|doesn'?t look like|wrong (?:move|pose|dance|action)|not the (?:dance|move)/.test(t)) out.push('wrong_pose');
  if (/\b(?:left|right|other) (?:hand|arm|leg|foot)|wrong (?:hand|arm|leg|side)/.test(t)) out.push('wrong_body_part');
  if (/\b(?:too )?(?:fast|slow)|timing|rhythm|tempo|beat/.test(t)) out.push('timing_off');
  if (/\bstiff|robotic|rigid|wooden|frozen|lifeless/.test(t)) out.push('stiff');
  if (/\bending|at the end|finish/.test(t)) out.push('weird_ending');
  if (/\bslid|skat|moonwalk|feet (?:slide|move)/.test(t)) out.push('feet_slide');
  if (/\btoo (?:subtle|small)|bigger|more energ|barely|tiny/.test(t)) out.push('too_subtle');
  if (/\btoo (?:much|big|crazy|wild)|calmer|smaller|less /.test(t)) out.push('too_much');
  return [...new Set(out)];
}

/** One version from an imported feedback store (src/app/humanoid/feedback.ts ClientVersion, slimmed by the page). */
export interface ImportedVersion {
  sessionId: string;
  id: string;
  n: number;
  parentId?: string;
  kind?: string;
  feedback?: string;
  accepted?: boolean;
  prompt: string;
  clipId: string;
  judge?: JudgeLike;
  decision?: unknown;
}

/**
 * Bootstrap items from feedback history: a version gets a label from the feedback written ON it (its children's
 * feedback texts) and from being kept. Versions with no evidence are skipped.
 */
export function bootstrapFromFeedback(versions: ImportedVersion[], realismOf?: (v: ImportedVersion) => { score: number; logit: number } | undefined): CalibItem[] {
  const out: CalibItem[] = [];
  for (const v of versions) {
    const children = versions.filter((c) => c.sessionId === v.sessionId && c.parentId === v.id && c.feedback && c.kind !== 'reprompt');
    const texts = children.map((c) => c.feedback!.replace(/^[⟳✎]\s*/, ''));
    const sents = texts.map(feedbackSentiment);
    let thumb: HumanRating['thumb'];
    if (v.accepted) thumb = 'up';
    else if (sents.includes(-1)) thumb = 'down';
    else if (sents.includes(1)) thumb = 'up';
    if (!thumb) continue;
    const tags = [...new Set(texts.flatMap(feedbackTags))];
    out.push({
      id: `${v.sessionId}/${v.id}`,
      prompt: v.prompt,
      group: v.sessionId,
      versionId: v.id,
      rating: { thumb, ...(tags.length ? { tags } : {}), ...(texts.length ? { note: texts.join(' | ') } : {}) },
      signals: judgeSignals(v.judge, { realism: realismOf?.(v) }),
      source: v.accepted ? 'accepted' : 'feedback-text',
    });
  }
  return out;
}
