// Move detection (docs/anchor.md): one Decisions API call answers whether the prompt names a specific, well-known
// move (predicate), its class (choice) and which catalog move it is (choice, 'other' = named but not in the catalog).
// The keyword matcher (catalog.ts) is passed as a hint and is the fallback when the API fails. Results are cached
// per normalized prompt in memory.
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionQuestion } from '../../decide/client.js';
import { MOVE_CATALOG, catalogMove, excludedMove, keywordDetect, type CatalogMove } from './catalog.js';
import { MOVE_CLASSES, type MoveClass, type MoveDetection } from './types.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/**
 * false = the old behaviour (env HUMANOID_ANCHOR_MATCH=0): a catalog move the decision model picks is taken whatever the
 * prompt says. On, a model pick no keyword pattern backs must share a content word with the move (its name, hint or
 * the words in its patterns), else it is a named move outside the catalog ('other'): "do the thriller dance" was
 * answered Gangnam Style (the first choice, and the preamble's example), and the Gangnam card played.
 */
export const ANCHOR_MATCH = { on: ENV?.HUMANOID_ANCHOR_MATCH !== '0' };
export const DETECT_THRESHOLD = 0.5;
/** Detection threshold when a catalog keyword pattern matches the prompt. */
export const KEYWORD_THRESHOLD = 0.2;
export const Q_NAMED = 'names_known_move';
export const Q_CLASS = 'move_class';
export const Q_MOVE = 'move_id';

export const DETECT_PREAMBLE =
  'You read a prompt for a humanoid character animation and decide whether it asks for a SPECIFIC, NAMED, well-known move whose real-world look ' +
  'is widely recognised and could be got wrong: a named dance (Gangnam Style, YMCA, the floss), a sports or celebration pose (a touchdown V, ' +
  'Usain Bolt\'s lightning bolt, jumping jacks), an iconic pose (the Thinker, a superhero landing) or a conventional named gesture (a military ' +
  'salute, a facepalm, a shrug, a dab). Everyday actions described in plain words (waves hello, bows, walks, sits down, raises a hand, stretches, ' +
  'kicks) are NOT named moves, even with a manner ("waves happily"); a stylised version with its own conventional form IS one (a theatrical ' +
  'bow with a flourish, a military salute, a cheerleader toe-touch jump).';

export function detectQuestions(): DecisionQuestion[] {
  return [
    { type: 'predicate', name: Q_NAMED, instructions: 'Does the prompt ask for a specific, named, well-known move, dance, celebration, iconic pose or named gesture (not an everyday action described in plain words)?' },
    { type: 'choice', name: Q_CLASS, instructions: 'What kind of move does the prompt name?', choices: [...MOVE_CLASSES.map((c) => ({ value: c, description: c.replace('_', ' ') })), { value: 'none', description: 'no named move: an everyday action' }] },
    {
      type: 'choice', name: Q_MOVE, instructions: 'Which known move does the prompt name?',
      choices: [
        ...MOVE_CATALOG.map((m) => ({ value: m.id, description: `${m.name}: ${m.hint}` })),
        { value: 'other', description: 'a different named move that is not in this list' },
        { value: 'none', description: 'no named move' },
      ],
    },
  ];
}

/** Combine the answers (+ keyword hint) into a detection. Pure; exported for tests. */
export function mapDetection(by: Record<string, DecisionAnswer>, keyword?: string): Pick<MoveDetection, 'pNamed' | 'moveClass' | 'moveId' | 'detected'> {
  const n = by[Q_NAMED];
  const pNamed = n?.type === 'predicate' && Number.isFinite(n.probability) ? n.probability : keyword ? 1 : 0;
  const c = by[Q_CLASS];
  const moveClass = c?.type === 'choice' && ([...MOVE_CLASSES, 'none'] as string[]).includes(c.choice) ? (c.choice as MoveClass | 'none') : 'none';
  const m = by[Q_MOVE];
  let moveId = m?.type === 'choice' ? m.choice : keyword ?? 'none';
  if (moveId !== 'other' && moveId !== 'none' && !MOVE_CATALOG.some((x) => x.id === moveId)) moveId = keyword ?? 'none';
  // the keyword matcher is specific: a catalog hit the decision model calls "other"/"none" with P(named) high is still that move
  // and its patterns are narrow ("bow with a flourish", not "bows"), so a hit needs less model confidence: models
  // hesitate to call a theatrical bow or a salute a "named move", yet the card still says what it should look like
  const threshold = keyword ? KEYWORD_THRESHOLD : DETECT_THRESHOLD;
  if (keyword && (moveId === 'other' || moveId === 'none') && pNamed >= threshold) moveId = keyword;
  const detected = pNamed >= threshold && moveId !== 'none';
  return { pNamed, moveClass, moveId: detected ? moveId : 'none', detected };
}

/** Words that say nothing about which move ("do the ... dance", "like a", "your arms"). */
const STOP = new Set(['dance', 'dances', 'dancing', 'danced', 'move', 'moves', 'pose', 'poses', 'posing', 'style', 'step', 'steps', 'do', 'does', 'doing', 'did', 'done', 'the', 'like', 'and', 'with', 'your', 'his', 'her', 'their', 'my', 'our', 'its', 'for', 'from', 'into', 'onto', 'then', 'that', 'this', 'some', 'one', 'two', 'make', 'makes', 'making', 'perform', 'performs', 'performing', 'show', 'shows', 'showing', 'strike', 'striking', 'famous', 'iconic', 'classic', 'signature', 'move', 'routine', 'little', 'big', 'while', 'over', 'under', 'out', 'off', 'up', 'down', 'back', 'arm', 'arms', 'hand', 'hands', 'head', 'body', 'leg', 'legs', 'foot', 'feet', 'side', 'sides', 'other', 'both', 'each', 'very', 'really', 'just', 'again', 'happily', 'slowly', 'quickly', 'person', 'character', 'someone', 'man', 'woman', 'guy', 'girl', 'let', 'lets', 'get', 'gets', 'go', 'goes', 'give', 'gives', 'try', 'time', 'times', 'you', 'can', 'all', 'are', 'was', 'not', 'but', 'has', 'had', 'who', 'how', 'way', 'around', 'about', 'any', 'too', 'now', 'when', 'where', 'what']);
/** A word's stem: its first 5 letters (the whole word when shorter). */
const stem = (w: string) => w.slice(0, 5);
function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().replace(/\\[bswdBSWD]/g, ' ').split(/[^a-z0-9]+/)) if (w.length >= 3 && !STOP.has(w)) out.add(stem(w));
  return out;
}
/** The content-word stems a catalog move is known by: its id, name, hint and the literal words of its patterns. */
export function moveStems(m: CatalogMove): Set<string> {
  return stems([m.id.replace(/_/g, ' '), m.name, m.hint, ...m.patterns.map((re) => re.source)].join(' '));
}
/** The prompt shares a content word (a 5-letter stem) with the catalog move. Pure. */
export function promptNamesMove(prompt: string, m: CatalogMove): boolean {
  const ms = moveStems(m);
  for (const s of stems(prompt)) if (ms.has(s)) return true;
  return false;
}
/**
 * The move id kept for a detection (ANCHOR_MATCH): a catalog pick the keyword matcher did not make and the prompt shares
 * no content word with becomes 'other' (a named move the catalog does not have). Pure; exported for tests.
 */
export function matchGuard(moveId: string, prompt: string, keyword?: string): string {
  if (!ANCHOR_MATCH.on || keyword || moveId === 'other' || moveId === 'none') return moveId;
  const m = catalogMove(moveId);
  return m && !promptNamesMove(prompt, m) ? 'other' : moveId;
}

export interface DetectOptions { callFn?: typeof callDecisions; call?: CallOptions }

const cache = new Map<string, MoveDetection>();
const norm = (p: string) => p.toLowerCase().replace(/\s+/g, ' ').trim();
export const clearDetectCache = () => cache.clear();

export async function detectMove(prompt: string, opts: DetectOptions = {}): Promise<MoveDetection> {
  const key = norm(prompt);
  const hit = cache.get(key);
  if (hit) return { ...hit, via: 'cache', latencyMs: 0, costUsd: 0 };
  const kw = keywordDetect(prompt)?.id;
  const t0 = performance.now();
  try {
    const r = await (opts.callFn ?? callDecisions)(
      { input: [{ role: 'developer', content: DETECT_PREAMBLE }, { role: 'user', content: `Prompt: ${JSON.stringify(prompt)}${kw ? `\n(keyword hint: it may name "${MOVE_CATALOG.find((m) => m.id === kw)!.name}")` : ''}` }], questions: detectQuestions() },
      { timeoutMs: 20_000, ...opts.call },
    );
    const mapped = mapDetection(r.byName, kw);
    // a catalog move the prompt rules out ("walk like a robot" is not the robot dance) is no detection
    const det0 = excludedMove(mapped.moveId, prompt) ? { ...mapped, moveId: 'none', detected: false } : mapped;
    // a catalog pick the prompt shares no word with is a move the catalog does not have (ANCHOR_MATCH)
    const det = det0.detected ? { ...det0, moveId: matchGuard(det0.moveId, prompt, kw) } : det0;
    const out: MoveDetection = { ...det, ...(kw ? { keyword: kw } : {}), via: 'decisions', latencyMs: performance.now() - t0, costUsd: r.costUsd };
    cache.set(key, out);
    return out;
  } catch (e) {
    return { pNamed: kw ? 1 : 0, moveClass: kw ? MOVE_CATALOG.find((m) => m.id === kw)!.class : 'none', moveId: kw ?? 'none', detected: !!kw, ...(kw ? { keyword: kw } : {}), via: 'keyword', latencyMs: performance.now() - t0, costUsd: 0, error: (e as Error).message.slice(0, 200) };
  }
}
