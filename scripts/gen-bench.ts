// Generation benchmark (docs/gen-bench.md): quality, cost and speed of ONE generation request through the web UI's
// code path (HumanoidService.run with the UI's default request, then the background judge the server runs after it),
// on a fixed prompt set: staged prompts (a whole-clip module claims them) and generic ones (nothing claims them).
// Measurement only: it never changes generation; it wraps fetch and a few methods with timers to attribute time,
// API calls and tokens to pipeline stages.
//
//   npx tsx scripts/gen-bench.ts --probe [--prompts 'a|b']      which prompts a staged module claims (offline, rules path)
//   npx tsx scripts/gen-bench.ts --label base [--seeds 9101,9102] [--only id,id] [--fresh] [--state <humanoid-state.json>] [--set bench|heldout|heldout2|heldout3|heldout4|lying|low]
//                                [--req '{"actorCritic":{"mode":"fast"}}']   merge into the UI request (A/B a request knob)
//   npx tsx scripts/gen-bench.ts --report base                  rebuild summary.md from results.json
//   npx tsx scripts/gen-bench.ts --compare base,other           side-by-side aggregate table
//   npx tsx scripts/gen-bench.ts --rejudge l1,l2 [--samples 3] [--tag m] [--clips-at <commit>]   re-judge saved decisions in one session
//   npx tsx scripts/gen-bench.ts --ab-compile <label,...> --env-a '{}' --env-b '{"HUMANOID_X":"0"}' [--samples 3] [--groups generic] [--pairwise [--max-pairs 40]] [--flow]
//   npx tsx scripts/gen-bench.ts --ab 'a1,a2|b1,b2' [--tag m] [--groups generic]   pipeline A/B, bootstrap over prompts and runs
//   npx tsx scripts/gen-bench.ts --ab-run --label X --env-a '{}' --env-b '{...}' --runs 2 [--set ...] [--state ...]
//   (A/B and re-judge: scripts/gen-bench-ab.ts, docs/gen-bench.md "Measurement")
//
// Env overrides (DECISIONS_MODEL, SCRIPT_MODEL, ANCHOR=0, ...) apply as in the server: set them on the command line to
// A/B a model or a switch. Output: out/bench/<label>/results.json (one record per prompt x seed, resumable) and
// out/bench/<label>/summary.md, plus out/bench/<label>/decisions/<id>@<seed>.json (the returned decisions). The learner state (bandit, tau) starts from a copy of --state (default: a snapshot of
// out/humanoid-state.json saved as out/bench/<label>/state-start.json on the first run, reused on resume), so the live
// server's state is never written.
import { AsyncLocalStorage } from 'node:async_hooks';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');

const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };

// ---------------- prompt set ----------------
// expect: what the prompt was picked to exercise; the run records the route it actually took.
export const BENCH_PROMPTS: { id: string; prompt: string; expect: 'staged' | 'generic' }[] = [
  { id: 'floss', prompt: 'do the floss dance', expect: 'staged' },
  { id: 'horse', prompt: 'ride a horse', expect: 'staged' },
  { id: 'pool', prompt: 'play pool', expect: 'staged' },
  { id: 'zombie', prompt: 'walk like a zombie', expect: 'staged' },
  { id: 'pullups', prompt: 'do pull-ups', expect: 'staged' },
  { id: 'handshake', prompt: 'shake hands', expect: 'staged' },
  { id: 'dance_happy', prompt: 'dance happily', expect: 'generic' },
  { id: 'surprised_run', prompt: 'act surprised then run away', expect: 'generic' },
  { id: 'stretch_wake', prompt: 'stretch after waking up', expect: 'generic' },
  { id: 'robot_bow', prompt: 'pretend to be a robot then bow', expect: 'generic' },
  { id: 'celebrate_win', prompt: 'celebrate winning a game', expect: 'generic' },
  { id: 'sneak', prompt: 'sneak across the room', expect: 'generic' },
  { id: 'victory_dance', prompt: 'do a victory dance', expect: 'generic' },
  { id: 'cat', prompt: 'act like a cat', expect: 'generic' },
  { id: 'story_hands', prompt: 'tell a funny story with your hands', expect: 'generic' },
  { id: 'nervous_hide', prompt: 'look around nervously and hide', expect: 'generic' },
];

// Held-out generic prompts (`--set heldout`, docs/gen-bench.md "Facing"): everyday actions, sports moves, emotions and
// dances that no staged module claims and no move card anchors (checked with --probe and the anchor detection), to check
// a change against prompts the bench was not tuned on.
export const HELDOUT_PROMPTS: typeof BENCH_PROMPTS = [
  { id: 'bored_wait', prompt: 'act bored while waiting for a bus', expect: 'generic' },
  { id: 'karate', prompt: 'do a karate chop', expect: 'generic' },
  { id: 'shy_hi', prompt: 'act shy when someone says hi', expect: 'generic' },
  { id: 'exhausted', prompt: 'act exhausted after a long run', expect: 'generic' },
  { id: 'proud', prompt: 'act proud of yourself', expect: 'generic' },
  { id: 'swat_fly', prompt: 'swat away a fly', expect: 'generic' },
  { id: 'sleepy_yawn', prompt: 'act sleepy and yawn', expect: 'generic' },
  { id: 'spider_scared', prompt: 'pretend to be scared of a spider', expect: 'generic' },
  { id: 'impatient_tap', prompt: 'act impatient tapping your foot', expect: 'generic' },
  { id: 'dance_free', prompt: 'dance like nobody is watching', expect: 'generic' },
];
// A second held-out set (`--set heldout2`, docs/gen-bench.md "Motion coverage"): written after the motion-coverage pass
// was tuned and used nowhere before it, so neither held-out set is fitted. None is staged (--probe, stagedClaim) and the
// anchor detection names no move for any (P(named) <= 0.12).
export const HELDOUT2_PROMPTS: typeof BENCH_PROMPTS = [
  { id: 'monkey', prompt: 'act like a monkey', expect: 'generic' },
  { id: 'lost_keys', prompt: 'look for your lost keys', expect: 'generic' },
  { id: 'cheer_team', prompt: 'cheer for your team', expect: 'generic' },
  { id: 'chicken', prompt: 'act like a chicken', expect: 'generic' },
  { id: 'hail_taxi', prompt: 'hail a taxi', expect: 'generic' },
  { id: 'confused', prompt: 'act confused', expect: 'generic' },
  { id: 'jig', prompt: 'do a happy little jig', expect: 'generic' },
  { id: 'lava', prompt: 'pretend the floor is lava', expect: 'generic' },
  { id: 'interview', prompt: 'act nervous before a job interview', expect: 'generic' },
  { id: 'muscles', prompt: 'show off your muscles', expect: 'generic' },
];
// A third held-out set (`--set heldout3`, docs/gen-bench.md "Vocabulary"): prompts that need the extra vocabulary
// (animal postures, foot taps, bounces, sways, a guard, a hand on the heart, shaking the hands out), written after the
// vocabulary pass and different from the 51 survey prompts it was audited on. None is staged (--probe).
export const HELDOUT3_PROMPTS: typeof BENCH_PROMPTS = [
  { id: 'dinosaur', prompt: 'act like a dinosaur', expect: 'generic' },
  { id: 'duck', prompt: 'act like a duck', expect: 'generic' },
  { id: 'sleepy_dog', prompt: 'pretend to be a sleepy dog', expect: 'generic' },
  { id: 'earring', prompt: 'search the floor on your hands and knees for a lost earring', expect: 'generic' },
  { id: 'tap_music', prompt: 'tap your foot to the music', expect: 'generic' },
  { id: 'present_bounce', prompt: 'bounce with excitement before opening a present', expect: 'generic' },
  { id: 'fist_fight', prompt: 'get ready for a fist fight', expect: 'generic' },
  { id: 'concert_sway', prompt: 'sway along at a concert', expect: 'generic' },
  { id: 'heart_promise', prompt: 'put your hand on your heart and make a promise', expect: 'generic' },
  { id: 'test_nerves', prompt: 'shake out your hands before a big test', expect: 'generic' },
];
// A fourth held-out set (`--set heldout4`, docs/gen-bench.md "Prompt critic"): animals, emotions, sports and two-part
// everyday prompts written for the prompt-critic pass and used nowhere before it. None is staged (--probe, stagedClaim)
// and the anchor detection names no move for any (P(named) = 0).
export const HELDOUT4_PROMPTS: typeof BENCH_PROMPTS = [
  { id: 'penguin', prompt: 'act like a penguin', expect: 'generic' },
  { id: 'jealous', prompt: 'act jealous of a friend', expect: 'generic' },
  { id: 'trip_embarrassed', prompt: 'act embarrassed after tripping', expect: 'generic' },
  { id: 'watch_hurry', prompt: 'check your watch then hurry off', expect: 'generic' },
  { id: 'frog', prompt: 'act like a frog', expect: 'generic' },
  { id: 'soccer_goal', prompt: 'celebrate a goal like a soccer player', expect: 'generic' },
  { id: 'disgusted', prompt: 'act disgusted by a bad smell', expect: 'generic' },
  { id: 'goodbye_walk', prompt: 'wave goodbye and walk away', expect: 'generic' },
  { id: 'elephant', prompt: 'act like an elephant', expect: 'generic' },
  { id: 'goalie', prompt: 'block a shot like a goalie', expect: 'generic' },
];
// Lying-down prompts (`--set lying`, docs/gen-bench.md "Lying down"): prompts a person would play lying on the floor,
// for the lie_back / lie_front legs. Kept out of the held-out sets (it is the set the pass was built on). None is staged.
export const LYING_PROMPTS: typeof BENCH_PROMPTS = [
  { id: 'nap', prompt: 'lie down and take a nap', expect: 'generic' },
  { id: 'play_dead', prompt: 'play dead', expect: 'generic' },
  { id: 'sunbathe', prompt: 'sunbathe on the beach', expect: 'generic' },
  { id: 'stars', prompt: 'lie on your back and look at the stars', expect: 'generic' },
  { id: 'read_front', prompt: 'lie on your stomach and read a book', expect: 'generic' },
  { id: 'roll_dog', prompt: 'roll over like a dog', expect: 'generic' },
  { id: 'snow_angel', prompt: 'make a snow angel', expect: 'generic' },
  { id: 'floor_rest', prompt: 'lie down on the floor and rest', expect: 'generic' },
  { id: 'pretend_sleep', prompt: 'pretend to sleep', expect: 'generic' },
];
// Low-posture prompts (`--set low`, docs/gen-bench.md "Low transitions"): getting down to and up from a kneel, a floor
// sit, a crouch, a squat, all fours and lying, and between them. Kept out of the held-out sets: the set that pass was built on.
export const LOW_PROMPTS: typeof BENCH_PROMPTS = [
  { id: 'propose', prompt: 'kneel down on one knee and propose', expect: 'generic' },
  { id: 'puppy', prompt: 'sit on the floor and play with a puppy', expect: 'generic' },
  { id: 'hide', prompt: 'crouch and hide, then stand up', expect: 'generic' },
  { id: 'under_bed', prompt: 'get on all fours and look under the bed', expect: 'generic' },
  { id: 'beg', prompt: 'get down on your knees and beg', expect: 'generic' },
  { id: 'bug', prompt: 'squat down to look at a bug, then stand up', expect: 'generic' },
  { id: 'sit_lie', prompt: 'sit on the floor, then lie back and stretch', expect: 'generic' },
  { id: 'crawl_sit', prompt: 'crawl onto the rug and sit down', expect: 'generic' },
];
const PROMPT_SETS: Record<string, typeof BENCH_PROMPTS> = { bench: BENCH_PROMPTS, heldout: HELDOUT_PROMPTS, heldout2: HELDOUT2_PROMPTS, heldout3: HELDOUT3_PROMPTS, heldout4: HELDOUT4_PROMPTS, lying: LYING_PROMPTS, low: LOW_PROMPTS };
const activePrompts = (): typeof BENCH_PROMPTS => {
  const i = process.argv.indexOf('--set');
  const name = i >= 0 ? process.argv[i + 1] : 'bench';
  if (!PROMPT_SETS[name]) throw new Error(`--set ${name}: unknown (${Object.keys(PROMPT_SETS).join(', ')})`);
  return PROMPT_SETS[name];
};

// The UI's default generation request (src/app/humanoid/main.ts generate(): mode decisions, planner script, scriptMode
// fast, system2 on, self-correct checkbox on by default -> SELF_CORRECT_AUTO, actor-critic off, realMotion auto,
// timeline auto; decisionTree flat, coupling off, idle normal, gaitStyle default are omitted by the UI).
const SELF_CORRECT_AUTO = { rounds: 2, allowReference: false, allowScript: false };
export const UI_DEFAULT_REQUEST = { mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: SELF_CORRECT_AUTO, realMotion: 'auto', timeline: 'auto' } as const;
function checkUiDefaults(): string[] {
  const warn: string[] = [];
  try {
    const fb = readFileSync('src/app/humanoid/feedback.ts', 'utf8');
    if (!/SELF_CORRECT_AUTO = \{ rounds: 2, allowReference: false, allowScript: false \}/.test(fb)) warn.push('SELF_CORRECT_AUTO changed in src/app/humanoid/feedback.ts: update UI_DEFAULT_REQUEST');
    if (!/SELF_CORRECT_DEFAULT_ON = true/.test(fb)) warn.push('SELF_CORRECT_DEFAULT_ON is no longer true: update UI_DEFAULT_REQUEST');
    const cr = readFileSync('src/app/humanoid/critic.ts', 'utf8');
    if (!/: 'off';\s*\n\}/.test(cr)) warn.push('actor-critic default may have changed (src/app/humanoid/critic.ts loadActorCritic)');
    const mn = readFileSync('src/app/humanoid/main.ts', 'utf8');
    if (!/mode: 'decisions', planner: 'script', scriptMode: 'fast', system2: true/.test(mn)) warn.push('UI state defaults changed (src/app/humanoid/main.ts S = {...})');
  } catch (e) { warn.push(`could not check UI defaults: ${(e as Error).message}`); }
  return warn;
}

// whole-clip staged modules record one of these on the compiled clip (src/humanoid/compile.ts CompiledClip)
const STAGED_KEYS = ['ball', 'board', 'chore', 'door', 'fencebowl', 'fishbow', 'floorwall', 'flow', 'greet', 'groom', 'gym', 'handtool', 'hop', 'jugyoga', 'march', 'mlb', 'phone', 'pray', 'react', 'swim', 'swing', 'table', 'acro'];
const PARTIAL_KEYS = ['dance', 'seats', 'falls', 'held', 'real'];
function stagedKeys(clip: Record<string, unknown>): string[] {
  return STAGED_KEYS.filter((k) => Array.isArray(clip[k]) && (clip[k] as unknown[]).length);
}

// ---------------- instrumentation ----------------
interface CallRec {
  stage: string; endpoint: string; model: string; status: number; ms: number; t0: number; t1: number;
  inTok?: number; outTok?: number; cachedTok?: number; reasoningTok?: number; questions?: number; images?: number; schema?: string;
}
interface SpanRec { path: string; ms: number; t0: number }
const als = new AsyncLocalStorage<string[]>();
let calls: CallRec[] = [];
let spans: SpanRec[] = [];
let tBase = 0;
const now = () => performance.now() - tBase;

function installFetchSpy() {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/api\.openai\.com|api\.anthropic\.com/.test(url)) return orig(input as RequestInfo, init);
    const stage = (als.getStore() ?? ['?']).join('>');
    let model = '?', questions: number | undefined, images = 0, schema: string | undefined;
    try {
      const b = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (b) {
        model = String(b.model ?? '?');
        if (Array.isArray(b.questions)) questions = b.questions.length;
        schema = b.text?.format?.name;
        images = (JSON.stringify(b).match(/data:image\//g) ?? []).length;
      }
    } catch { /* non-JSON body (multipart image edit) */ }
    const t0 = now();
    let res: Response;
    try {
      res = await orig(input as RequestInfo, init);
    } catch (e) {
      // an aborted (timed-out) or failed attempt: recorded with status 0, so a retry's lost seconds show up
      const t1 = now();
      calls.push({ stage, endpoint: url.replace(/^https:\/\/api\.[a-z]+\.com\/v1\//, ''), model, status: 0, ms: t1 - t0, t0, t1, ...(questions ? { questions } : {}), ...(images ? { images } : {}), ...(schema ? { schema } : {}) });
      throw e;
    }
    const t1 = now();
    const rec: CallRec = { stage, endpoint: url.replace(/^https:\/\/api\.[a-z]+\.com\/v1\//, ''), model, status: res.status, ms: t1 - t0, t0, t1, ...(questions ? { questions } : {}), ...(images ? { images } : {}), ...(schema ? { schema } : {}) };
    calls.push(rec);
    res.clone().json().then((j: any) => {
      const u = j?.usage;
      if (j?.model) rec.model = String(j.model);
      if (u) {
        rec.inTok = u.input_tokens ?? u.prompt_tokens;
        rec.outTok = u.output_tokens ?? u.completion_tokens;
        rec.cachedTok = u.input_tokens_details?.cached_tokens;
        rec.reasoningTok = u.output_tokens_details?.reasoning_tokens;
      }
    }).catch(() => { /* not JSON */ });
    return res;
  }) as typeof fetch;
}

function wrap(proto: any, method: string, label: string) {
  const fn = proto?.[method];
  if (typeof fn !== 'function' || fn.__benchWrapped) return;
  const w = function (this: unknown, ...args: unknown[]) {
    const stack = [...(als.getStore() ?? []), label];
    const t0 = now();
    const done = () => spans.push({ path: stack.join('>'), ms: now() - t0, t0 });
    return als.run(stack, () => {
      let r: unknown;
      try { r = fn.apply(this, args); } catch (e) { done(); throw e; }
      if (r && typeof (r as Promise<unknown>).then === 'function') return (r as Promise<unknown>).finally(done);
      done();
      return r;
    });
  };
  (w as any).__benchWrapped = true;
  proto[method] = w;
}

// ---------------- pricing ----------------
// The code's own table (src/judge/pricing.ts PRICES, USD / 1M tokens, marked estimates). Models it lacks fall back to
// its FALLBACK (5 / 30): flagged in the summary.
let priceFor: (m: string) => { inputPerM: number; outputPerM: number; cachedInputPerM?: number };
let PRICES: Record<string, unknown>;
/** Same arithmetic as the pipeline's usageCostUsd (cached input at the model's cached rate when it has one). */
function callUsd(c: CallRec): number {
  const p = priceFor(c.model);
  const inTok = c.inTok ?? 0, cached = Math.min(c.cachedTok ?? 0, inTok);
  return ((inTok - cached) * p.inputPerM + cached * (p.cachedInputPerM ?? p.inputPerM) + (c.outTok ?? 0) * p.outputPerM) / 1e6;
}

// ---------------- results ----------------
interface RunRecord {
  key: string; id: string; prompt: string; expect: string; seed: number; at: string; error?: string;
  route: { staged: string[]; partial: string[]; anchor?: string; timeline: boolean; segments: number; beats: number; escalated: number; plannerError?: string; plannerSource?: string; fast?: string;
    /** Anchored runs: the card validation of the first draft and the kept script, the anchored writes, the director's script repair. */
    anchorVal?: { firstPass: boolean; writes: number; pass: boolean; score: number; noRetry?: boolean; firstProblems?: string[]; problems: string[]; directorRepair: boolean } };
  latency: { runMs: number; judgeMs: number; stages: Record<string, number>; spans: Record<string, { n: number; ms: number }>; compileMs: number };
  calls: CallRec[];
  callsByModel: Record<string, { n: number; inTok: number; outTok: number; usd: number; ms: number }>;
  cost: { estUsd: number; estRunUsd: number; estJudgeUsd: number; codeUsd: { plan: number; decide: number; selfCorrect: number; judge: number; total: number } };
  clip: { durationMs: number; keys: number };
  judge?: {
    hardFails: string[]; softFails: string[]; tier1Pass: number; tier1N: number;
    combined: number; intent?: number; motion?: number; gated: boolean; capped: boolean; parts: Record<string, number>;
    matchesPrompt?: number; tier3?: number; realismV2?: number; realismV2Logit?: number; reward: number; moveReference?: number; errors: string[];
  };
  selfCorrect?: {
    initial: number; final: number; rounds: number; bestRound: number; stopReason: string; costUsd: number; latencyMs: number;
    /** Per round (0 = the verify of the input): score, which corrections the guard kept, the corrections (level / accepted), latency. */
    detail?: { n: number; score: number; accepted: string; allPass: boolean; mismatches?: number; corrections: { beat: number; part?: string; level: string; accepted?: boolean }[]; ms: { correct: number; capture: number; verify: number; total: number } }[];
  };
  /** The prompt critic (docs/gen-bench.md "Prompt critic"), when it ran: per round its outcome, check orders, edits, time and cost. */
  promptCritic?: {
    kept: boolean; latencyMs: number; costUsd: number; model: string;
    rounds: { n: number; outcome: string; scores?: Record<string, number>; ok?: boolean; edits?: { op: string; beat: number; change: string }[]; viewerRead?: string; missing?: string[]; check?: string[]; changedBeats?: number[]; ms: Record<string, number>; costUsd: number }[];
  };
  quality?: number;
}

/**
 * Bench quality (0..1, higher is better) per run: the judge's combined score (intent from Tier 2 matches_prompt / the
 * move reference, motion from realism v2 + the Tier 1 pass rate, gated by intent and capped by hard fails: the same
 * reward the server learns from), x 0.5 on any hard fail. This is the number to move; its parts are reported too.
 */
function benchQuality(j: RunRecord['judge']): number | undefined {
  if (!j) return undefined;
  return j.combined * (j.hardFails.length ? 0.5 : 1);
}

const TOP_STAGES = ['anchor.resolve', 'anchor.plan', 'script.write', 'timeline.write', 'router.decide', 'stageAnchor', 'selfCorrect', 'promptCritic', 'actorCritic'];

function summarizeSpans(runT0: number, runT1: number) {
  const agg: Record<string, { n: number; ms: number }> = {};
  for (const s of spans) { const a = (agg[s.path] ??= { n: 0, ms: 0 }); a.n++; a.ms += s.ms; }
  // top-level stages: spans directly under run
  const stages: Record<string, number> = {};
  for (const s of spans) {
    const parts = s.path.split('>');
    if (parts[0] !== 'run' || parts.length !== 2 || parts[1] === 'judgeAndLearn') continue;
    stages[parts[1]] = (stages[parts[1]] ?? 0) + s.ms;
  }
  const covered = Object.values(stages).reduce((a, b) => a + b, 0);
  stages['other (compile, local)'] = Math.max(0, runT1 - runT0 - covered);
  return { agg, stages };
}

const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const s1 = (ms: number) => (Number.isFinite(ms) ? (ms / 1000).toFixed(1) : '–');

function summaryMd(label: string, recs: RunRecord[], meta: Record<string, unknown>): string {
  const ok = recs.filter((r) => !r.error);
  const L: string[] = [];
  L.push(`# Generation bench: ${label}`, '');
  L.push(`${meta.at} · git ${meta.git} · ${ok.length}/${recs.length} runs ok · request ${JSON.stringify(meta.request)}${meta.env ? ` · env ${JSON.stringify(meta.env)}` : ''}`, '');
  L.push('Latency = what the UI waits for (HumanoidService.run); judge = the server\'s background judge after the response (not user-facing).',
    'Cost "est" = tokens from the API responses x src/judge/pricing.ts PRICES (cached input at the cached rate); "code" = the costUsd fields the pipeline reports (before 2026-12-25 the Responses calls were priced at a flat 1.25/10 whatever the model; now each call by its own model).',
    'Quality = judge combined score (x0.5 on a hard fail); see docs/gen-bench.md.', '');
  const group = (name: string, rs: RunRecord[]) => {
    const run = rs.map((r) => r.latency.runMs), jd = rs.map((r) => r.latency.judgeMs);
    const q = rs.map((r) => r.quality).filter((x): x is number => x !== undefined);
    const hard = rs.filter((r) => r.judge && r.judge.hardFails.length).length;
    const allPass = rs.filter((r) => r.judge && !r.judge.hardFails.length && !r.judge.softFails.length).length;
    const soft = mean(rs.filter((r) => r.judge).map((r) => r.judge!.softFails.length / Math.max(1, r.judge!.tier1N)));
    const mp = rs.map((r) => r.judge?.matchesPrompt).filter((x): x is number => x !== undefined);
    const rv = rs.map((r) => r.judge?.realismV2).filter((x): x is number => x !== undefined);
    return `| ${name} | ${rs.length} | ${s1(pct(run, 50))} | ${s1(pct(run, 90))} | ${s1(mean(run))} | ${s1(pct(jd, 50))} | ${f(mean(rs.map((r) => r.calls.length)), 1)} | ${f(mean(rs.map((r) => r.cost.estRunUsd)), 4)} | ${f(mean(rs.map((r) => r.cost.estUsd)), 4)} | ${f(mean(rs.map((r) => r.cost.codeUsd.total)), 4)} | ${f(hard / Math.max(1, rs.length), 2)} | ${f(allPass / Math.max(1, rs.length), 2)} | ${f(soft, 3)} | ${f(mean(mp), 3)} | ${f(mean(rv), 3)} | **${f(mean(q), 3)}** |`;
  };
  const head = '| group | runs | run p50 s | run p90 s | run mean s | judge p50 s | API calls | est $ run | est $ run+judge | code $ | hard-fail rate | all-pass rate | soft-fail frac | matches_prompt | realism v2 | quality |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
  const staged = ok.filter((r) => r.route.staged.length), generic = ok.filter((r) => !r.route.staged.length);
  L.push('## Aggregate', '', head, group('all', ok), group('staged (whole-clip module)', staged), group('generic', generic), group('generic, anchored (move card)', generic.filter((r) => r.route.anchor)), group('generic, not anchored', generic.filter((r) => !r.route.anchor)), '');

  const av = ok.filter((r) => r.route.anchorVal);
  if (av.length) {
    const n = av.length, c = (fn: (x: NonNullable<RunRecord['route']['anchorVal']>) => boolean) => av.filter((r) => fn(r.route.anchorVal!)).length;
    const rules: Record<string, number> = {};
    const rule = (p: string) => p.startsWith('a defining feature') ? 'feature' : p.startsWith('it makes a common') ? 'mistake' : /card's order|inside the move/.test(p) ? 'order' : p.startsWith('key pose(s) not staged') ? 'key pose missing' : p.startsWith("the move's rhythm") ? 'cycle' : /reads as "hold"/.test(p) ? 'hold' : 'other';
    for (const r of av) for (const k of new Set((r.route.anchorVal!.firstProblems ?? []).map(rule))) rules[k] = (rules[k] ?? 0) + 1;
    L.push('## Anchored script (card validation)', '', '| runs | first draft passes | anchored writes / run | rewrite skipped (high score, model-only) | kept script passes | mean score | director script repair | escalated beats / run | first-draft problems (runs) |', '|---|---|---|---|---|---|---|---|---|',
      `| ${n} | ${c((x) => x.firstPass)} | ${f(mean(av.map((r) => r.route.anchorVal!.writes)), 2)} | ${c((x) => !!x.noRetry)} | ${c((x) => x.pass)} | ${f(mean(av.map((r) => r.route.anchorVal!.score)), 3)} | ${c((x) => x.directorRepair)} | ${f(mean(av.map((r) => r.route.escalated)), 2)} | ${Object.entries(rules).map(([k, v]) => `${k} ${v}`).join(', ') || '–'} |`, '');
  }

  // stage breakdown (user-facing run)
  const stageNames = [...new Set(ok.flatMap((r) => Object.keys(r.latency.stages)))];
  const totRun = ok.reduce((a, r) => a + r.latency.runMs, 0);
  L.push('## Where the run time goes (user-facing)', '', '| stage | mean s | share | p90 s | runs with it |', '|---|---|---|---|---|');
  for (const st of stageNames.sort((a, b) => ok.reduce((x, r) => x + (r.latency.stages[b] ?? 0), 0) - ok.reduce((x, r) => x + (r.latency.stages[a] ?? 0), 0))) {
    const v = ok.map((r) => r.latency.stages[st] ?? 0);
    L.push(`| ${st} | ${s1(mean(v))} | ${f((100 * v.reduce((a, b) => a + b, 0)) / Math.max(1, totRun), 1)}% | ${s1(pct(v, 90))} | ${ok.filter((r) => r.latency.stages[st] !== undefined).length} |`);
  }
  L.push('');

  // nested spans: where inside each stage the time goes, and how much of it is API time (serial = API sum ~ wall)
  const spanAgg: Record<string, { n: number; ms: number }> = {};
  for (const r of ok) for (const [k, a] of Object.entries(r.latency.spans)) { if (k.split('>').length > 4) continue; const b = (spanAgg[k] ??= { n: 0, ms: 0 }); b.n += a.n; b.ms += a.ms; }
  const apiUnder = (path: string) => ok.reduce((a, r) => a + r.calls.filter((c) => c.stage === path || c.stage.startsWith(`${path}>`)).reduce((x, c) => x + c.ms, 0), 0);
  L.push('## Spans (mean per run; API s = summed duration of the API calls under the span: ~ wall means they run one after another)', '', '| span | calls/run | wall s/run | API s/run |', '|---|---|---|---|');
  for (const [k, a] of Object.entries(spanAgg).filter(([k]) => k !== 'run').sort((x, y) => (x[0] < y[0] ? -1 : 1))) L.push(`| ${k} | ${f(a.n / ok.length, 2)} | ${s1(a.ms / ok.length)} | ${s1(apiUnder(k) / ok.length)} |`);
  L.push('');

  // API calls by stage x model
  const byStage: Record<string, { n: number; ms: number; inTok: number; outTok: number; usd: number; maxPar: number }> = {};
  for (const r of ok) for (const c of r.calls) {
    const parts = c.stage.split('>');
    const st = parts.length > 1 ? parts.slice(1, 3).join('>') : parts[0];
    const k = `${st} | ${c.endpoint} | ${c.model}`;
    const a = (byStage[k] ??= { n: 0, ms: 0, inTok: 0, outTok: 0, usd: 0, maxPar: 0 });
    a.n++; a.ms += c.ms; a.inTok += c.inTok ?? 0; a.outTok += c.outTok ?? 0; a.usd += callUsd(c);
  }
  L.push('## API calls (all runs; per run = total / runs)', '', '| stage | endpoint | model | calls/run | mean call s | in tok/run | out tok/run | est $/run |', '|---|---|---|---|---|---|---|---|');
  for (const [k, a] of Object.entries(byStage).sort((x, y) => y[1].usd - x[1].usd)) {
    L.push(`| ${k} | ${f(a.n / ok.length, 2)} | ${f(a.ms / a.n / 1000, 2)} | ${Math.round(a.inTok / ok.length)} | ${Math.round(a.outTok / ok.length)} | ${f(a.usd / ok.length, 4)} |`);
  }
  const unpriced = [...new Set(ok.flatMap((r) => r.calls.map((c) => c.model)))].filter((m) => !Object.keys(PRICES).some((k) => m.startsWith(k)));
  if (unpriced.length) L.push('', `Not in PRICES (priced at its FALLBACK 5 / 30 per 1M): ${unpriced.join(', ')}.`);
  L.push('');

  // per prompt
  L.push('## Per prompt (mean over seeds)', '', '| id | prompt | route | beats | clip s | run s | judge s | calls | est $ | hard | soft fails | matches | combined | quality | SC init→final |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const p of [...BENCH_PROMPTS, ...HELDOUT_PROMPTS, ...HELDOUT2_PROMPTS, ...HELDOUT3_PROMPTS, ...HELDOUT4_PROMPTS]) {
    const rs = recs.filter((r) => r.id === p.id);
    if (!rs.length) continue;
    const g = rs.filter((r) => !r.error);
    if (!g.length) { L.push(`| ${p.id} | ${p.prompt} | ERROR ${rs[0].error?.slice(0, 60)} |`); continue; }
    const route = [...new Set(g.map((r) => (r.route.staged.length ? `staged:${r.route.staged.join("+")}${r.route.fast ? " (fast)" : ""}` : r.route.anchor ? `card:${r.route.anchor}` : r.route.timeline ? 'timeline' : 'generic')))].join(' / ');
    const softs = [...new Set(g.flatMap((r) => r.judge?.softFails ?? []))].join(', ');
    L.push(`| ${p.id} | ${p.prompt} | ${route} | ${f(mean(g.map((r) => r.route.beats)), 1)} | ${s1(mean(g.map((r) => r.clip.durationMs)))} | ${s1(mean(g.map((r) => r.latency.runMs)))} | ${s1(mean(g.map((r) => r.latency.judgeMs)))} | ${f(mean(g.map((r) => r.calls.length)), 1)} | ${f(mean(g.map((r) => r.cost.estUsd)), 4)} | ${g.filter((r) => r.judge?.hardFails.length).length}/${g.length} | ${softs || '–'} | ${f(mean(g.map((r) => r.judge?.matchesPrompt ?? NaN)), 2)} | ${f(mean(g.map((r) => r.judge?.combined ?? NaN)), 3)} | ${f(mean(g.map((r) => r.quality ?? NaN)), 3)} | ${g.map((r) => (r.selfCorrect ? `${f(r.selfCorrect.initial)}→${f(r.selfCorrect.final)}` : '–')).join(' ')} |`);
  }
  L.push('');
  // calls by model
  const bm: Record<string, { n: number; usd: number; inTok: number; outTok: number }> = {};
  for (const r of ok) for (const [m, a] of Object.entries(r.callsByModel)) { const b = (bm[m] ??= { n: 0, usd: 0, inTok: 0, outTok: 0 }); b.n += a.n; b.usd += a.usd; b.inTok += a.inTok; b.outTok += a.outTok; }
  L.push('## By model (per run)', '', '| endpoint:model | calls | in tok | out tok | est $ |', '|---|---|---|---|---|');
  for (const [m, a] of Object.entries(bm).sort((x, y) => y[1].usd - x[1].usd)) L.push(`| ${m} | ${f(a.n / ok.length, 2)} | ${Math.round(a.inTok / ok.length)} | ${Math.round(a.outTok / ok.length)} | ${f(a.usd / ok.length, 4)} |`);
  L.push('');
  const sc = ok.filter((r) => r.selfCorrect);
  if (sc.length) {
    const gain = sc.map((r) => r.selfCorrect!.final - r.selfCorrect!.initial);
    L.push('## Self-correct (UI default: 2 rounds)', '', `${sc.length} runs: mean ${s1(mean(sc.map((r) => r.selfCorrect!.latencyMs)))} s, reported $${f(mean(sc.map((r) => r.selfCorrect!.costUsd)), 4)}, verify score ${f(mean(sc.map((r) => r.selfCorrect!.initial)), 3)} → ${f(mean(sc.map((r) => r.selfCorrect!.final)), 3)} (mean gain ${f(mean(gain), 3)}; improved ${gain.filter((g) => g > 1e-6).length}, unchanged ${gain.filter((g) => Math.abs(g) <= 1e-6).length}, best round > 0 in ${sc.filter((r) => r.selfCorrect!.bestRound > 0).length}).`);
    const stops: Record<string, number> = {};
    for (const r of sc) stops[r.selfCorrect!.stopReason] = (stops[r.selfCorrect!.stopReason] ?? 0) + 1;
    L.push('', 'Stop reasons: ' + Object.entries(stops).map(([k, v]) => `${k} (${v})`).join('; '), '');
    const det = sc.filter((r) => r.selfCorrect!.detail?.length);
    if (det.length) {
      // per round: how many runs reached it, its mean time over all self-correct runs, how many kept corrections
      L.push('| round | runs | mean s (all runs) | correct s | capture s | verify s | kept corrections |', '|---|---|---|---|---|---|---|');
      const maxN = Math.max(...det.flatMap((r) => r.selfCorrect!.detail!.map((x) => x.n)));
      for (let n = 0; n <= maxN; n++) {
        const at = det.map((r) => r.selfCorrect!.detail!.find((x) => x.n === n));
        const has = at.filter((x): x is NonNullable<typeof x> => !!x);
        const ms = (k: 'total' | 'correct' | 'capture' | 'verify') => f(mean(at.map((x) => x?.ms[k] ?? 0)) / 1000);
        const kept = n === 0 ? has.filter((x) => x.corrections.some((c) => c.accepted)).length : has.filter((x) => x.accepted === 'all' || x.accepted === 'partial').length;
        L.push(`| ${n}${n === 0 ? ' (verify + segment fallback)' : ''} | ${has.length} | ${ms('total')} | ${ms('correct')} | ${ms('capture')} | ${ms('verify')} | ${kept} |`);
      }
      L.push('');
    }
  }
  const pcs = ok.filter((r) => r.promptCritic);
  if (pcs.length) {
    const outc: Record<string, number> = {};
    for (const r of pcs) for (const rd of r.promptCritic!.rounds) outc[`r${rd.n} ${rd.outcome}`] = (outc[`r${rd.n} ${rd.outcome}`] ?? 0) + 1;
    L.push('## Prompt critic', '', `${pcs.length} runs (${pcs[0].promptCritic!.model}): kept ${pcs.filter((r) => r.promptCritic!.kept).length}, mean ${s1(mean(pcs.map((r) => r.promptCritic!.latencyMs)))} s, $${f(mean(pcs.map((r) => r.promptCritic!.costUsd)), 4)} / run. Outcomes: ${Object.entries(outc).map(([k, v]) => `${k} (${v})`).join('; ')}.`, '');
  }
  return L.join('\n');
}

/** The anchored run's card validation (plan.anchor.validation) and whether the director repaired the script. */
function anchorVal(d: { plan: { anchor?: { validation?: { pass: boolean; score: number; repaired: boolean; noRetry?: boolean; before?: { pass: boolean; problems?: string[] }; problems: string[] } } }; raw?: { script?: { repair?: unknown } } }): NonNullable<RunRecord['route']['anchorVal']> {
  const v = d.plan.anchor!.validation!;
  // repaired: the first draft failed (before); kept after a lower-scoring rewrite: problems end with "(repair scored lower ...)"
  const lower = !v.repaired && !!v.before;
  const firstPass = !v.repaired && !lower && v.pass;
  return {
    firstPass, writes: v.repaired || lower ? 2 : 1, pass: v.pass, score: v.score, ...(v.noRetry ? { noRetry: true } : {}),
    ...(v.repaired && v.before?.problems ? { firstProblems: v.before.problems } : !firstPass && !v.repaired ? { firstProblems: v.problems.filter((p) => !p.startsWith('(repair')) } : {}),
    problems: v.problems, directorRepair: !!d.raw?.script?.repair,
  };
}

// ---------------- main ----------------
const OUT = 'out/bench';

async function probe() {
  const { RulesPlanner, HumanoidRulesProvider } = await import('../src/humanoid/direct/index.js');
  const { poseMeta } = await import('../src/humanoid/index.js');
  const { compileClipDetailed } = await import('../src/humanoid/compile.js');
  const poses = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const rp = new RulesPlanner(), rules = new HumanoidRulesProvider();
  const extra = val('--prompts')?.split('|').map((prompt, i) => ({ id: `extra${i + 1}`, prompt, expect: '?' }));
  for (const p of extra ?? activePrompts()) {
    const plan = { ...rp.planSync(p.prompt), seed: 1 };
    const d = rules.decideSync(plan, poses);
    const clip = compileClipDetailed(d).clip as unknown as Record<string, unknown>;
    const st = stagedKeys(clip);
    console.log(`${p.id.padEnd(16)} ${p.expect.padEnd(8)} ${st.length ? `STAGED ${st.join('+')}` : 'generic'}${st.length ? '' : PARTIAL_KEYS.filter((k) => Array.isArray(clip[k]) && (clip[k] as unknown[]).length).map((k) => ` (${k})`).join('')}  "${p.prompt}"`);
  }
}

async function bench(label: string) {
  const dir = `${OUT}/${label}`;
  mkdirSync(`${dir}/sheets`, { recursive: true });
  const resultsPath = `${dir}/results.json`;
  const prev: { meta?: Record<string, unknown>; runs: RunRecord[] } = existsSync(resultsPath) && !has('--fresh') ? JSON.parse(readFileSync(resultsPath, 'utf8')) : { runs: [] };
  const seeds = (val('--seeds') ?? '9101,9102').split(',').map(Number);
  const only = val('--only')?.split(',');
  const reqExtra = val('--req') ? JSON.parse(val('--req')!) : {};
  const request = { ...UI_DEFAULT_REQUEST, ...reqExtra };
  for (const w of checkUiDefaults()) console.warn(`WARN ${w}`);

  // learner state: a frozen snapshot, copied to a temp working file (never the live server's)
  const stateStart = `${dir}/state-start.json`;
  if (!existsSync(stateStart) || has('--fresh')) {
    const src = val('--state') ?? 'out/humanoid-state.json';
    if (existsSync(src)) copyFileSync(src, stateStart); else writeFileSync(stateStart, '{}');
  }
  const work = mkdtempSync(join(tmpdir(), 'gen-bench-'));
  copyFileSync(stateStart, join(work, 'state.json'));

  const pricing = await import('../src/judge/pricing.js');
  priceFor = pricing.priceFor; PRICES = pricing.PRICES;
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const direct = await import('../src/humanoid/direct/index.js');
  const { SelfCorrector } = await import('../src/humanoid/direct/selfcorrect.js');
  const { MoveAnchor } = await import('../src/humanoid/anchor/anchor.js');
  const { clearDetectCache } = await import('../src/humanoid/anchor/detect.js');
  const { TimelineWriter } = await import('../src/humanoid/timeline/script.js');
  const { TimelineDirector } = await import('../src/humanoid/timeline/decide.js');
  const { HumanoidDecisionsProvider } = await import('../src/humanoid/direct/decisions.js');
  const { compileWithEdits } = await import('../src/humanoid/critic/edits.js');
  const { ScriptReviser } = await import('../src/humanoid/direct/revise.js');

  installFetchSpy();
  const S = HumanoidService.prototype as any;
  wrap(S, 'run', 'run');
  for (const m of ['stageAnchor', 'selfCorrect', 'promptCritic', 'actorCritic', 'subtreeLoop', 'judgeAndLearn', 'contactSheet', 'captureFrames', 'anchorJudgeInputs']) wrap(S, m, m);
  wrap(MoveAnchor.prototype, 'resolve', 'anchor.resolve');
  wrap(MoveAnchor.prototype, 'plan', 'anchor.plan');
  wrap(MoveAnchor.prototype, 'validate', 'anchor.validate');
  wrap(direct.ScriptWriter.prototype, 'write', 'script.write');
  wrap(direct.ScriptWriter.prototype, 'writeAnchored', 'script.writeAnchored');
  wrap(direct.ScriptWriter.prototype, 'repair', 'script.repair');
  wrap(direct.ScriptWriter.prototype, 'cast', 'script.cast');
  wrap(TimelineWriter.prototype, 'write', 'timeline.write');
  wrap(direct.HumanoidRouter.prototype, 'decide', 'router.decide');
  wrap(direct.ScriptDirector.prototype, 'decide', 'scriptDirector.decide');
  wrap(TimelineDirector.prototype, 'decide', 'timelineDirector.decide');
  wrap(HumanoidDecisionsProvider.prototype, 'decide', 'decisions.decide');
  wrap(HumanoidDecisionsProvider.prototype, 'decideCharacter', 'decisions.character');
  wrap(direct.HumanoidLlmProvider.prototype, 'decideBeats', 'llm.escalate');
  wrap(SelfCorrector.prototype, 'verify', 'sc.verify');
  wrap(SelfCorrector.prototype, 'correctOne', 'sc.correctOne');
  wrap(SelfCorrector.prototype, 'chooseLevels', 'sc.chooseLevels');
  wrap(ScriptReviser.prototype, 'revise', 'scriptReviser.revise');

  // the prompt critic's input (the decision before it): saved next to the returned one, for a paired re-judge
  let preCritic: unknown;
  const pcm = S.promptCritic;
  if (typeof pcm === 'function') S.promptCritic = function (this: unknown, ...a: unknown[]) { preCritic = a[0]; return pcm.apply(this, a); };

  // judge results: judgeAndLearn's return value (it runs in the background after run() returns)
  let lastJudge: any;
  const jl = S.judgeAndLearn;
  S.judgeAndLearn = function (this: unknown, ...a: unknown[]) { return (jl.apply(this, a) as Promise<unknown>).then((r) => { lastJudge = r; return r; }); };

  const svc = new HumanoidService({ statePath: join(work, 'state.json'), benchPath: join(work, 'bench.json'), sheetDir: `${dir}/sheets`, log: (m) => { if (/failed|error|WARN/i.test(m)) console.log(`  [svc] ${m}`); } });
  await (svc as any).getCapturer?.(); // warm the headless-Chrome capturer first (the live server's is warm)
  const meta = { at: new Date().toISOString(), git: gitShort(), request, env: envOverrides(), seeds, stateStart };
  const runs = prev.runs.filter((r) => !r.error);
  const save = () => { writeFileSync(resultsPath, JSON.stringify({ meta, runs }, null, 1)); writeFileSync(`${dir}/summary.md`, summaryMd(label, runs, meta)); };
  const items = activePrompts().filter((p) => !only || only.includes(p.id)).flatMap((p) => seeds.map((seed) => ({ ...p, seed, key: `${p.id}@${seed}` })));
  let n = 0;
  for (const it of items) {
    n++;
    if (runs.some((r) => r.key === it.key)) continue;
    clearDetectCache(); // a fresh prompt for every run (the server's detection cache would make seed 2 free)
    calls = []; spans = []; lastJudge = undefined; preCritic = undefined;
    tBase = performance.now();
    const rec: RunRecord = { key: it.key, id: it.id, prompt: it.prompt, expect: it.expect, seed: it.seed, at: new Date().toISOString() } as RunRecord;
    let run: any;
    const t0 = now();
    try {
      run = await svc.run({ prompt: it.prompt, seed: it.seed, ...request } as never);
    } catch (e) {
      rec.error = (e as Error).message;
    }
    const t1 = now();
    await svc.drain();
    const t2 = now();
    if (run) {
      // the decision as returned (recompile it to A/B a compile-only change without paying for generation again)
      mkdirSync(`${dir}/decisions`, { recursive: true });
      writeFileSync(`${dir}/decisions/${it.key.replace(/[^\w@-]/g, '_')}.json`, JSON.stringify(run.decision));
      if (preCritic && run.promptCritic?.kept) writeFileSync(`${dir}/decisions/${it.key.replace(/[^\w@-]/g, '_')}.pre.json`, JSON.stringify(preCritic));
      const d = run.decision, clip = run.clip as Record<string, unknown> & { durationMs: number; keys: unknown[] };
      const { agg, stages } = summarizeSpans(t0, t1);
      const tc0 = performance.now(); compileWithEdits(d); const compileMs = performance.now() - tc0;
      // let usage parsing of the last responses settle
      await new Promise((r) => setTimeout(r, 50));
      const isJudge = (c: CallRec) => c.stage.includes('judgeAndLearn') || !c.stage.startsWith('run');
      const runCalls = calls.filter((c) => !isJudge(c));
      const judgeCalls = calls.filter(isJudge);
      const byModel: RunRecord['callsByModel'] = {};
      for (const c of calls) { const a = (byModel[`${c.endpoint}:${c.model}`] ??= { n: 0, inTok: 0, outTok: 0, usd: 0, ms: 0 }); a.n++; a.inTok += c.inTok ?? 0; a.outTok += c.outTok ?? 0; a.usd += callUsd(c); a.ms += c.ms; }
      const scR = run.selfCorrect;
      const j = lastJudge;
      const codePlan = d.plan.costUsd ?? 0, codeDecide = d.costUsd ?? 0, codeSc = scR?.costUsd ?? 0, codeJudge = j?.costUsd ?? 0;
      Object.assign(rec, {
        route: { staged: stagedKeys(clip), partial: PARTIAL_KEYS.filter((k) => Array.isArray(clip[k]) && (clip[k] as unknown[]).length), ...(d.plan.anchor ? { anchor: d.plan.anchor.card.id } : {}), timeline: !!d.timeline, segments: d.beats.filter((b: { segment?: unknown }) => b.segment).length, beats: d.beats.length, escalated: d.raw?.escalatedBeats?.length ?? 0, ...(d.raw?.plannerError ? { plannerError: d.raw.plannerError } : {}), plannerSource: d.plan.source, ...(d.raw?.staged ? { fast: d.raw.staged.module } : {}), ...(d.plan.anchor?.validation ? { anchorVal: anchorVal(d) } : {}) },
        latency: { runMs: t1 - t0, judgeMs: t2 - t1, stages, spans: agg, compileMs },
        calls,
        callsByModel: byModel,
        cost: { estUsd: calls.reduce((a, c) => a + callUsd(c), 0), estRunUsd: runCalls.reduce((a, c) => a + callUsd(c), 0), estJudgeUsd: judgeCalls.reduce((a, c) => a + callUsd(c), 0), codeUsd: { plan: codePlan, decide: codeDecide, selfCorrect: codeSc, judge: codeJudge, total: codePlan + codeDecide + codeSc + codeJudge } },
        clip: { durationMs: clip.durationMs, keys: clip.keys.length },
        ...(scR ? { selfCorrect: { initial: scR.initialScore, final: scR.finalScore, rounds: scR.rounds.length - 1, bestRound: scR.bestRound, stopReason: scR.stopReason, costUsd: scR.costUsd, latencyMs: scR.latencyMs, detail: (scR.rounds ?? []).map((rd: any) => ({ n: rd.n, score: rd.score, accepted: rd.accepted, allPass: rd.allPass, corrections: (rd.corrections ?? []).map((c: any) => ({ beat: c.beat, ...(c.part ? { part: c.part } : {}), level: c.level, ...(c.accepted !== undefined ? { accepted: c.accepted } : {}) })), ms: rd.latencyMs })) } } : {}),
      });
      const pcR = run.promptCritic;
      if (pcR) rec.promptCritic = {
        kept: pcR.kept, latencyMs: pcR.latencyMs, costUsd: pcR.costUsd, model: pcR.model,
        rounds: pcR.rounds.map((rd: any) => ({ n: rd.n, outcome: rd.outcome, ...(rd.critique ? { scores: rd.critique.scores, ok: rd.critique.ok, edits: rd.critique.edits, viewerRead: rd.critique.viewerRead, missing: rd.critique.missing } : {}), ...(rd.check ? { check: rd.check.orders } : {}), ...(rd.changedBeats ? { changedBeats: rd.changedBeats } : {}), ms: rd.ms, costUsd: rd.costUsd })),
      };
      if (j) {
        const hard = new Set(['floor_penetration', 'limb_through_body', 'bone_length_stability', 'anatomically_impossible']);
        const t3 = j.tier3?.scores ? Object.values(j.tier3.scores as Record<string, number>) : [];
        rec.judge = {
          hardFails: j.tier1.filter((c: any) => !c.pass && hard.has(c.name)).map((c: any) => c.name),
          softFails: j.tier1.filter((c: any) => !c.pass && !hard.has(c.name)).map((c: any) => c.name),
          tier1Pass: j.tier1.filter((c: any) => c.pass).length, tier1N: j.tier1.length,
          combined: j.combined.score, intent: j.combined.intent, motion: j.combined.motion, gated: j.combined.gated, capped: j.combined.capped, parts: j.combined.parts,
          matchesPrompt: j.tier2?.find((r: any) => r.name === 'matches_prompt')?.probability,
          tier3: t3.length ? (mean(t3) - 1) / 4 : undefined,
          realismV2: j.realismV2?.score, realismV2Logit: j.realismV2?.logit, reward: j.reward,
          moveReference: j.moveReference?.score,
          errors: j.errors.map((e: any) => `${e.tier}: ${String(e.message).slice(0, 120)}`),
        };
        rec.quality = benchQuality(rec.judge);
      }
    } else {
      Object.assign(rec, { route: { staged: [], partial: [], timeline: false, segments: 0, beats: 0, escalated: 0 }, latency: { runMs: t1 - t0, judgeMs: t2 - t1, stages: {}, spans: {}, compileMs: 0 }, calls, callsByModel: {}, cost: { estUsd: 0, estRunUsd: 0, estJudgeUsd: 0, codeUsd: { plan: 0, decide: 0, selfCorrect: 0, judge: 0, total: 0 } }, clip: { durationMs: 0, keys: 0 } });
    }
    runs.push(rec);
    save();
    console.log(`[${n}/${items.length}] ${it.key.padEnd(22)} ${rec.error ? `ERROR ${rec.error.slice(0, 80)}` : `${s1(rec.latency.runMs)} s (+judge ${s1(rec.latency.judgeMs)} s) ${rec.calls.length} calls $${f(rec.cost.estUsd, 4)} ${rec.route.staged.length ? `staged:${rec.route.staged.join('+')}` : rec.route.anchor ? `card:${rec.route.anchor}` : 'generic'} q=${f(rec.quality ?? NaN, 3)} hard=${rec.judge?.hardFails.length ?? '?'} soft=${rec.judge?.softFails.join(',') || '-'}`}`);
  }
  save();
  await svc.close();
  console.log(`wrote ${resultsPath} and ${dir}/summary.md`);
}

function gitShort(): string {
  try {
    const head = readFileSync('.git/HEAD', 'utf8').trim();
    const ref = head.startsWith('ref: ') ? readFileSync(`.git/${head.slice(5)}`, 'utf8').trim() : head;
    return ref.slice(0, 7);
  } catch { return '?'; }
}
function envOverrides(): Record<string, string> | undefined {
  const keys = Object.keys(process.env).filter((k) => /^(REAL_MOTION|TIMELINE|ANCHOR|ANCHOR_\w+|JUDGE_\w+|DECISIONS_\w+|DECISION_TREE|SCRIPT_MODEL|LLM_MODEL|PLANNER_MODEL|CRITIC_\w+|HUMANOID_\w+|HUMAN_REWARD|IMAGE_MODEL)$/.test(k) && !/KEY|TOKEN|SECRET/.test(k));
  return keys.length ? Object.fromEntries(keys.map((k) => [k, process.env[k]!])) : undefined;
}

function compare(labels: string[]) {
  const load = (l: string) => (JSON.parse(readFileSync(`${OUT}/${l}/results.json`, 'utf8')) as { runs: RunRecord[] }).runs.filter((x) => !x.error);
  const sets = labels.map(load);
  const rows = labels.map((l, i) => {
    const ok = sets[i];
    const run = ok.map((x) => x.latency.runMs), jd = ok.map((x) => x.latency.judgeMs);
    const js = ok.filter((x) => x.judge);
    const allPass = js.filter((x) => !x.judge!.hardFails.length && !x.judge!.softFails.length).length / Math.max(1, js.length);
    const soft = mean(js.map((x) => x.judge!.softFails.length / Math.max(1, x.judge!.tier1N)));
    const mp = mean(js.map((x) => x.judge!.matchesPrompt).filter((v): v is number => v !== undefined));
    const est = mean(ok.map((x) => x.cost.estUsd)), code = mean(ok.map((x) => x.cost.codeUsd.total));
    return `| ${l} | ${ok.length} | ${s1(pct(run, 50))} | ${s1(pct(run, 90))} | ${s1(mean(run))} | ${s1(pct(jd, 50))} | ${s1(mean(jd))} | ${f(mean(ok.map((x) => x.cost.estRunUsd)), 4)} | ${f(est, 4)} | ${f(code, 4)} (${f(code / Math.max(1e-12, est), 2)}x) | ${f(mean(ok.map((x) => x.calls.length)), 1)} | ${f(mean(ok.map((x) => (x.judge?.hardFails.length ? 1 : 0))), 2)} | ${f(allPass, 2)} | ${f(soft, 3)} | ${f(mp, 3)} | ${f(mean(ok.map((x) => x.quality ?? NaN).filter(Number.isFinite)), 3)} |`;
  });
  console.log(['| label | runs | run p50 s | run p90 s | run mean s | judge p50 s | judge mean s | est $ run | est $ run+judge | code $ (code/est) | calls | hard-fail rate | all-pass rate | soft-fail frac | matches_prompt | quality |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows].join('\n'));
  // paired per-prompt quality deltas against the first label (prompt means over the seeds both labels have)
  const base = sets[0];
  for (let i = 1; i < labels.length; i++) {
    const ids = [...new Set(base.map((r) => r.id))];
    const d: number[] = [];
    for (const id of ids) {
      const keys = base.filter((r) => r.id === id).map((r) => r.key).filter((k) => sets[i].some((r) => r.key === k));
      const q = (rs: RunRecord[]) => mean(keys.map((k) => rs.find((r) => r.key === k)?.quality ?? NaN).filter(Number.isFinite));
      if (keys.length) { const v = q(sets[i]) - q(base); if (Number.isFinite(v)) d.push(v); }
    }
    const m = mean(d), sd = Math.sqrt(mean(d.map((x) => (x - m) ** 2)) * d.length / Math.max(1, d.length - 1));
    console.log(`\n${labels[i]} vs ${labels[0]}: paired per-prompt quality delta ${m >= 0 ? '+' : ''}${f(m, 3)} +- ${f(sd / Math.sqrt(Math.max(1, d.length)), 3)} (se, ${d.length} prompts; ${d.filter((x) => x > 0).length} up, ${d.filter((x) => x < 0).length} down)`);
  }
}

if (has('--probe')) await probe();
else if (val('--report')) {
  const l = val('--report')!;
  const r = JSON.parse(readFileSync(`${OUT}/${l}/results.json`, 'utf8'));
  priceFor = (await import('../src/judge/pricing.js')).priceFor; PRICES = (await import('../src/judge/pricing.js')).PRICES;
  writeFileSync(`${OUT}/${l}/summary.md`, summaryMd(l, r.runs, r.meta));
  console.log(`wrote ${OUT}/${l}/summary.md`);
} else if (val('--compare')) compare(val('--compare')!.split(','));
else if (val('--rejudge')) {
  const ab = await import('./gen-bench-ab.js');
  await ab.rejudge(val('--rejudge')!.split(','), { samples: Number(val('--samples') ?? 3), tag: val('--tag') ?? 'm', clipsAt: val('--clips-at'), only: val('--only')?.split(',') });
  process.exit(0);
} else if (val('--ab-compile')) {
  const ab = await import('./gen-bench-ab.js');
  await ab.abCompile(val('--ab-compile')!.split(','), JSON.parse(val('--env-a') ?? '{}'), JSON.parse(val('--env-b') ?? '{}'), { samples: Number(val('--samples') ?? 3), only: val('--only')?.split(','), groups: val('--groups')?.split(','), pairwise: has('--pairwise') ? (val('--pairwise-model') ?? 'gpt-6.3-astra') : undefined, maxPairs: Number(val('--max-pairs') ?? 40), flow: has('--flow') });
  process.exit(0);
} else if (val('--ab')) {
  const ab = await import('./gen-bench-ab.js');
  console.log(ab.abReport(val('--ab')!, val('--tag'), val('--groups')?.split(',')));
} else if (has('--ab-run')) {
  const ab = await import('./gen-bench-ab.js');
  const pass = ['--set', '--seeds', '--state', '--only', '--req'].flatMap((k) => (val(k) ? [k, val(k)!] : []));
  await ab.abRun(val('--label') ?? 'ab', JSON.parse(val('--env-a') ?? '{}'), JSON.parse(val('--env-b') ?? '{}'), Number(val('--runs') ?? 2), pass, Number(val('--samples') ?? 3));
  process.exit(0);
}
else await bench(val('--label') ?? new Date().toISOString().slice(0, 10));
