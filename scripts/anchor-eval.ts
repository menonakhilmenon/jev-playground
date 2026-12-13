// Signature-move anchoring (docs/anchor.md): seeding and evaluation. Everything paid is cached in out/anchor/.
//
//   npx tsx scripts/anchor-eval.ts seed [--only id,id] [--force]
//       Draft a card for every catalog move with the card writer -> data/anchor/cards/<id>.json (source 'llm'; review
//       by hand, then set "source": "seed"). Existing seed cards are kept unless --force.
//   npx tsx scripts/anchor-eval.ts record [--only id,id] [--fresh] [--no-sc]
//       The 20 named-move prompts through the server pipeline in-process (ScriptWriter fast -> router, fixed seed):
//       before = anchoring off, after = anchoring on, after+sc = anchoring on + self-correct (2 rounds, verified
//       against the card) -> out/anchor/record.json
//   npx tsx scripts/anchor-eval.ts eval20
//       No-regression set (the 20 eval-set prompts): which ones the detector fires on, and before/after runs for those
//       -> out/anchor/eval20.json
//   npx tsx scripts/anchor-eval.ts latency
//       Card step latency: detection (API, then cache), card cache hit vs miss (writer into a temp store) -> out/anchor/latency.json
//   npx tsx scripts/anchor-eval.ts refs [--only id]
//       Reference images for every key pose of the seeded cards (cached in data/anchor/refs)
//   npx tsx scripts/anchor-eval.ts judge [--yes]
//       Tables -> out/anchor/report.md|json, sheets in out/anchor/sheets, before/after strips in out/anchor/pairs:
//       independent-description VLM score (1-5), pairwise "which looks more like <move>?" (both orders), blind
//       recognisability (a VLM names the move without being told; top-1), realism, Tier 1 hard fails, the
//       reference-aware judge, latency.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOVE_CATALOG } from '../src/humanoid/anchor/catalog.js';
import { writeCard } from '../src/humanoid/anchor/card.js';
import { CardStore } from '../src/humanoid/anchor/store.js';
import { planAnchor, type PlanAnchor } from '../src/humanoid/anchor/types.js';
import { compileClip, sampleTrace } from '../src/humanoid/index.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { keyMoments, type SelfCorrectReport } from '../src/humanoid/direct/selfcorrect.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const OUT = 'out/anchor';
for (const d of ['sheets', 'pairs']) mkdirSync(`${OUT}/${d}`, { recursive: true });
const SEED = 4242;

/** The 20 named-move prompts, with an INDEPENDENT description of each move (written for the eval, not the card) and a
 * pattern that recognises a correct blind guess. */
export const MOVES: Record<string, { prompt: string; name: string; desc: string; guess: RegExp }> = {
  gangnam: { prompt: 'do the gangnam style', name: 'Gangnam Style', desc: "PSY's horse-riding dance: hands crossed at the wrists in front of the body as if holding reins, a bouncy side-to-side galloping hop on bent legs; in the second part one hand twirls overhead like a lasso.", guess: /gang\s*nam|horse[- ]?rid/i },
  ymca: { prompt: 'do the YMCA dance', name: 'YMCA', desc: 'The arms spell the letters Y (arms up in a wide V), M (hands touching the top of the head, elbows out), C (both arms curved to one side) and A (hands meeting above the head), one letter after another.', guess: /y\.?\s*m\.?\s*c\.?\s*a/i },
  macarena: { prompt: 'do the macarena', name: 'Macarena', desc: 'One arm at a time: arms straight out front palms down, palms up, hands to the opposite shoulders, hands behind the head, hands to the opposite hips, hands on the backside, then a hip swivel and a jump turn.', guess: /macarena/i },
  floss: { prompt: 'do the floss dance', name: 'the Floss', desc: 'Straight arms swing together from side to side, alternately in front of and behind the hips, while the hips swing the opposite way.', guess: /floss/i },
  dab: { prompt: 'do a dab', name: 'the Dab', desc: 'The head ducks into the crook of one bent elbow while the other arm points straight out and up on a diagonal.', guess: /\bdab/i },
  twist: { prompt: 'do the twist', name: 'the Twist', desc: 'Knees bent, the hips and feet swivel from side to side while the arms swing at waist height the opposite way.', guess: /twist/i },
  moonwalk: { prompt: 'do a moonwalk-style backward slide', name: 'the Moonwalk', desc: "Michael Jackson's backslide: one foot up on its toes, the other flat and sliding backward, alternating, so the dancer glides backward while seeming to walk forward.", guess: /moon\s*walk|backslide|back ?slide/i },
  disco: { prompt: 'do the disco point', name: 'the disco point', desc: 'One arm points diagonally up to the sky, then down across the body toward the opposite hip, the other hand on the hip, hips swaying (Saturday Night Fever).', guess: /disco|travolta|saturday night|fever/i },
  chicken: { prompt: 'do the chicken dance', name: 'the Chicken Dance', desc: 'Hands make beaks beside the face, then the elbows flap like wings, then the dancer wiggles down, then claps.', guess: /chicken|birdie|bird dance/i },
  salute: { prompt: 'give a military salute', name: 'a military salute', desc: 'Standing at attention, the right hand raised flat to the eyebrow with the elbow out to the side.', guess: /salut/i },
  superhero: { prompt: 'strike a superhero landing pose', name: 'a superhero landing', desc: 'Landing from a jump onto one knee, one fist touching the ground, the other arm out behind, head down then looking up.', guess: /super\s*hero|hero landing|three[- ]point/i },
  thinker: { prompt: 'strike the Thinker pose', name: "Rodin's Thinker", desc: "Rodin's sculpture: a seated figure hunched forward with the chin resting on the back of one hand and that elbow on a knee.", guess: /thinker|rodin|penseur/i },
  facepalm: { prompt: 'facepalm', name: 'a facepalm', desc: 'One hand pressed flat over the face or forehead, the head dropping into it.', guess: /face\s*-?\s*palm|hand (over|on) (the )?(face|forehead)|head in hand/i },
  air_guitar: { prompt: 'play air guitar', name: 'air guitar', desc: 'Miming a guitar: one hand high on an imaginary neck off to the side, the other strumming at the hip, rocking to the beat.', guess: /guitar/i },
  jacks: { prompt: 'do jumping jacks', name: 'jumping jacks', desc: 'Repeatedly jumping the feet apart while raising the arms overhead, then back together with the arms at the sides.', guess: /jumping jack|star jump/i },
  victory: { prompt: 'raise both arms in a victory V', name: 'a victory V', desc: 'Both arms raised high and wide in a V above the head in triumph.', guess: /victory|triumph|\bv\b|touchdown|celebrat/i },
  bow: { prompt: 'take a bow with a flourish', name: 'a bow with a flourish', desc: 'A theatrical bow: one arm sweeps out and then across the waist while the body bends forward from the hips, the other arm out or behind.', guess: /\bbow/i },
  cheer: { prompt: 'do a cheerleader jump', name: 'a cheerleader jump', desc: 'A jump with the legs spread wide to the sides in the air (a toe touch), arms in a high V or a T.', guess: /cheer|toe[- ]?touch|herkie|straddle|spread[- ]eagle|star jump/i },
  robot: { prompt: 'do the robot dance', name: 'the Robot', desc: 'Stiff, mechanical movement: arms bent at right angles moving in sharp stops, isolated joints, head ticks.', guess: /robot/i },
  shrug: { prompt: 'shrug with palms up', name: 'a shrug', desc: "Shoulders raised, elbows bent, palms turned up and out: 'I don't know'.", guess: /shrug|don.?t know|dunno/i },
};

type Run = { prompt: string; decision: SequenceDecision; clip: HumanoidClip; ts: number; selfCorrect?: SelfCorrectReport };
interface Item { id: string; prompt: string; before?: Run; after?: Run; afterSc?: { decision: SequenceDecision; report: SelfCorrectReport; ms: number }; ms: { before?: number; after?: number }; error?: string }

const read = <T>(p: string, d: T): T => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : d);
const reg = (d: SequenceDecision) => { for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp); };
const compile = (d: SequenceDecision) => { reg(d); return compileClip(d); };
const quiet = (m: string) => /anchor|self-correct|planner .* failed|revise/.test(m);

async function service() {
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const dir = mkdtempSync(join(tmpdir(), 'anchor-eval-'));
  return new HumanoidService({ statePath: join(dir, 'state.json'), offlineJudge: true, log: (m) => { if (quiet(m)) console.log(`  [svc] ${m}`); } });
}

// ---------------- seed ----------------
async function seed() {
  const store = new CardStore();
  const only = val('--only')?.split(',');
  await Promise.all(MOVE_CATALOG.filter((m) => !only || only.includes(m.id)).map(async (m) => {
    const old = store.get(m.id);
    if (old?.source === 'seed' && !has('--force')) { console.log(`${m.id}: seed kept`); return; }
    const w = await writeCard(m.name, `do the ${m.name}`, {}, { id: m.id });
    store.put(w.card, true);
    console.log(`${m.id}: ${w.card.keyPoses.length} key poses, ${w.card.cycles.length} cycles, ${Math.round(w.latencyMs)} ms $${w.costUsd.toFixed(4)}`);
  }));
}

// ---------------- record ----------------
async function record() {
  const REC = `${OUT}/${val('--file') ?? 'record.json'}`;
  const prev = has('--fresh') ? { items: [] as Item[] } : read(REC, { items: [] as Item[] });
  // --reuse-before <file>: take the anchoring-off runs from an earlier recording (only "after" is re-run)
  const reuse = val('--reuse-before') ? read(`${OUT}/${val('--reuse-before')}`, { items: [] as Item[] }).items : [];
  const only = val('--only')?.split(',');
  const svc = await service();
  // --only re-runs those prompts' "after" (and "before" unless --reuse-before has it)
  const items = prev.items.filter((x) => !(only && only.includes(x.id)));
  for (const r of reuse) if (r.before && !items.some((x) => x.id === r.id)) items.push({ id: r.id, prompt: r.prompt, before: r.before, ms: { before: r.ms.before } });
  const save = () => writeFileSync(REC, JSON.stringify({ items }));
  const ids = Object.keys(MOVES).filter((id) => !only || only.includes(id));
  // a few in parallel (the capturer serializes renders; API calls overlap)
  const queue = [...ids];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const { prompt } = MOVES[id];
      let it = items.find((x) => x.id === id);
      if (!it) { it = { id, prompt, ms: {} }; items.push(it); }
      try {
        if (!it.before) {
          const t0 = performance.now();
          it.before = (await svc.run({ prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: SEED, anchor: false } as never)) as Run;
          it.ms.before = performance.now() - t0;
        }
        if (!it.after) {
          const t0 = performance.now();
          it.after = (await svc.run({ prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: SEED } as never)) as Run;
          it.ms.after = performance.now() - t0;
        }
        const a = planAnchor(it.after.decision.plan);
        console.log(`${id}: before ${Math.round(it.ms.before ?? 0)} ms, after ${Math.round(it.ms.after ?? 0)} ms; anchor ${a ? `${a.card.id} val ${a.validation?.score.toFixed(2)} staged ${a.staged?.length ?? 0}` : 'NONE'}`);
        save();
        if (!has('--no-sc') && !it.afterSc && a) {
          const t0 = performance.now();
          const sc = await svc.selfCorrect(it.after.decision, { rounds: 2, allowReference: true });
          it.afterSc = { decision: sc.decision, report: sc.report, ms: performance.now() - t0 };
          console.log(`  ${id} +sc: ${sc.report.initialScore.toFixed(2)} -> ${sc.report.finalScore.toFixed(2)} (${sc.report.stopReason}) ${Math.round(it.afterSc.ms)} ms`);
          save();
        }
      } catch (e) {
        it.error = (e as Error).message;
        console.log(`  ${id} ERROR ${it.error}`);
        save();
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  save();
  await svc.drain();
  await svc.close();
}

// ---------------- eval20 ----------------
async function eval20() {
  const P = `${OUT}/eval20.json`;
  const prev = read(P, { items: [] as { id: string; prompt: string; detected: boolean; moveId: string; pNamed: number; detectMs: number; before?: Run; after?: Run }[] });
  const set = JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string; prompt: string }[] };
  const { detectMove } = await import('../src/humanoid/anchor/detect.js');
  const svc = await service();
  const items = prev.items;
  for (const e of set.items) {
    let it = items.find((x) => x.id === e.id);
    if (!it) {
      const d = await detectMove(e.prompt);
      it = { id: e.id, prompt: e.prompt, detected: d.detected, moveId: d.moveId, pNamed: d.pNamed, detectMs: d.latencyMs };
      items.push(it);
      console.log(`${e.id}: "${e.prompt}" -> ${d.detected ? d.moveId : 'none'} (P ${d.pNamed.toFixed(2)}, ${Math.round(d.latencyMs)} ms)`);
    }
    if (it.detected && (!it.before || !it.after)) {
      it.before ??= (await svc.run({ prompt: e.prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: SEED, anchor: false } as never)) as Run;
      it.after ??= (await svc.run({ prompt: e.prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: SEED } as never)) as Run;
    }
    writeFileSync(P, JSON.stringify({ items }));
  }
  await svc.close();
}

// ---------------- latency of the card step ----------------
async function latency() {
  const { detectMove, clearDetectCache } = await import('../src/humanoid/anchor/detect.js');
  const { MoveAnchor } = await import('../src/humanoid/anchor/anchor.js');
  const out: Record<string, unknown> = {};
  const detect: number[] = [], detectCached: number[] = [], hit: number[] = [], miss: number[] = [];
  clearDetectCache();
  for (const id of Object.keys(MOVES)) {
    const d = await detectMove(MOVES[id].prompt);
    detect.push(d.latencyMs);
    const d2 = await detectMove(MOVES[id].prompt);
    detectCached.push(d2.latencyMs);
  }
  const seeded = new MoveAnchor();
  for (const id of Object.keys(MOVES)) {
    const t0 = performance.now();
    const r = await seeded.resolve(MOVES[id].prompt);
    if (r) hit.push(r.latencyMs.card);
    void t0;
  }
  // misses: a temp store, 4 moves (the writer runs)
  const tmp = new CardStore(mkdtempSync(join(tmpdir(), 'anchor-cards-')));
  const fresh = new MoveAnchor({ store: tmp });
  for (const id of ['gangnam', 'ymca', 'dab', 'robot']) {
    const r = await fresh.resolve(MOVES[id].prompt);
    if (r) miss.push(r.latencyMs.card);
    console.log(`miss ${id}: ${Math.round(r?.latencyMs.card ?? NaN)} ms`);
  }
  // an uncatalogued named move ('other'): detection + card writer
  const t0 = performance.now();
  const other = await fresh.resolve('do the worm dance move');
  out.other = { prompt: 'do the worm dance move', id: other?.card.id, detected: !!other, ms: performance.now() - t0 };
  Object.assign(out, { detect, detectCached, hit, miss });
  writeFileSync(`${OUT}/latency.json`, JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out));
}

// ---------------- reference images of the key poses ----------------
async function refs() {
  const { CardReferences } = await import('../src/humanoid/anchor/reference.js');
  const store = new CardStore();
  const r = new CardReferences();
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  const rest = compileClip({ prompt: 'rest', plan: { prompt: 'rest', beats: [], source: 'rules', latencyMs: 0 }, beats: [], source: 'rules', confidence: 1, latencyMs: 0 } as unknown as SequenceDecision);
  const [base] = await cap.frames(rest, [0], { view: 'front34' });
  const mp = await import('../src/humanoid/imagekeys/mediapipe.js').then((m) => m.createPoseLandmarker()).catch(() => null);
  const only = val('--only')?.split(',');
  const jobs = store.list().filter((c) => !only || only.includes(c.id)).flatMap((c) => c.keyPoses.map((k) => ({ c, k })));
  let cost = 0;
  const queue = [...jobs];
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      try {
        const got = await r.get(j.c, j.k.id, async () => base, { landmarker: async () => mp });
        cost += got?.costUsd ?? 0;
        console.log(`${j.c.id}/${j.k.id}: ${got?.cached ? 'cached' : `generated (${got?.method})`}`);
      } catch (e) { console.log(`${j.c.id}/${j.k.id}: ERROR ${(e as Error).message}`); }
    }
  }));
  console.log(`refs: ${jobs.length} key poses, $${cost.toFixed(3)}`);
  await cap.close();
}

// ---------------- judge ----------------
const CACHE_PATH = `${OUT}/cache.json`;
const cache: Record<string, any> = read(CACHE_PATH, {});
const saveCache = () => writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 1));
const hash = (...v: unknown[]) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20);
let spent = 0;
let capP: Promise<import('../src/humanoid/capture.js').Capturer> | undefined;
const cap = () => (capP ??= import('../src/humanoid/capture.js').then((m) => m.createCapturer()));
async function sheet(clip: HumanoidClip): Promise<Buffer> {
  const p = `${OUT}/sheets/${clip.id}.png`;
  if (existsSync(p)) return readFileSync(p);
  const png = await (await cap()).contactSheet(clip, { title: false });
  writeFileSync(p, png);
  return png;
}
async function strip(name: string, rows: { d: SequenceDecision; clip: HumanoidClip }[]): Promise<string> {
  const p = `${OUT}/pairs/${name}.png`;
  if (existsSync(p)) return p;
  const sharp = (await import('sharp')).default;
  const c = await cap();
  const imgs: Buffer[][] = [];
  for (const x of rows) {
    const m = keyMoments(x.clip, x.d.beats);
    const times = x.d.beats.flatMap((bb) => m.get(bb.beatIndex)!);
    imgs.push(await c.frames(x.clip, times.slice(0, 8), { view: 'front34', width: 260, height: 312 }));
  }
  const W = Math.max(...imgs.map((r) => r.length)) * 264 + 4, H = rows.length * 316 + 4;
  const comps = imgs.flatMap((r, ri) => r.map((input, k) => ({ input, left: 4 + k * 264, top: 4 + ri * 316 })));
  await sharp({ create: { width: W, height: H, channels: 3, background: '#555' } }).composite(comps).png().toFile(p);
  return p;
}

async function vision<T>(name: string, text: string, images: Buffer[], schema: Record<string, unknown>, system = 'You are a senior choreographer and character animator reviewing animations of a plain wooden mannequin (no face, no fingers, no props).'): Promise<T> {
  const { callVision } = await import('../src/judge/tier3.js');
  const { estimateCost } = await import('../src/judge/pricing.js');
  for (let i = 0; ; i++) {
    try {
      const v = await callVision({ system, text, images, schemaName: name, schema }, {});
      spent += estimateCost(v.model, v.inputTokens, v.outputTokens);
      return v.json as T;
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
    }
  }
}
const SHEET_NOTE = 'The image is a 3x3 contact sheet of one character animation (time runs left to right, top to bottom).';
/** Independent description judge: "does this look like <move>?" 1-5. */
async function looksLike(id: string, clip: HumanoidClip): Promise<number | undefined> {
  const m = MOVES[id];
  const key = hash('anchor-looks-v1', id, clip.id);
  if (!cache[key]) {
    if (!has('--yes')) return undefined;
    cache[key] = await vision<{ score: number; reason: string }>('looks_like', `${SHEET_NOTE}\nThe animation is supposed to be ${m.name}. What ${m.name} really looks like: ${m.desc}\nscore: how much does this animation look like the real ${m.name}? 1 = not at all, 2 = a vague hint, 3 = partly recognisable, 4 = clearly recognisable with flaws, 5 = unmistakable.`, [await sheet(clip)], { type: 'object', additionalProperties: false, properties: { score: { type: 'integer', enum: [1, 2, 3, 4, 5] }, reason: { type: 'string' } }, required: ['score', 'reason'] });
    saveCache();
  }
  return cache[key].score;
}
/** Pairwise both orders: 'a' | 'b' | 'tie' (inconsistent = tie). */
async function pairwise(id: string, a: HumanoidClip, b: HumanoidClip): Promise<{ winner: string; reasons: string[] } | undefined> {
  if (a.id === b.id) return { winner: 'tie', reasons: ['identical'] };
  const m = MOVES[id];
  const key = hash('anchor-pair-v1', id, a.id, b.id);
  if (!cache[key]) {
    if (!has('--yes')) return undefined;
    const [sa, sb] = [await sheet(a), await sheet(b)];
    const schema = { type: 'object', additionalProperties: false, properties: { more_like: { type: 'string', enum: ['1', '2', 'tie'] }, reason: { type: 'string' } }, required: ['more_like', 'reason'] };
    const text = `Image 1 and image 2 are two animations (3x3 contact sheets, time left to right, top to bottom). Which looks more like ${m.name}? (${m.desc}) Answer "tie" only when they are genuinely equivalent.`;
    cache[key] = { ab: await vision<{ more_like: string; reason: string }>('pair', text, [sa, sb], schema), ba: await vision<{ more_like: string; reason: string }>('pair', text, [sb, sa], schema) };
    saveCache();
  }
  const { ab, ba } = cache[key];
  const x = ab.more_like === '1' ? 'a' : ab.more_like === '2' ? 'b' : 'tie';
  const y = ba.more_like === '2' ? 'a' : ba.more_like === '1' ? 'b' : 'tie';
  return { winner: x === y ? x : 'tie', reasons: [ab.reason, ba.reason] };
}
/** Blind recognisability: the VLM names the move without being told. */
async function blind(id: string, clip: HumanoidClip): Promise<{ guess: string; correct: boolean } | undefined> {
  const key = hash('anchor-blind-v1', clip.id);
  if (!cache[key]) {
    if (!has('--yes')) return undefined;
    cache[key] = await vision<{ guess: string; alternatives: string[] }>('blind', `${SHEET_NOTE}\nThe character is performing a specific, well-known named dance, gesture, celebration or pose. Which one? Give your single best guess as its common name (e.g. "the Macarena", "a military salute"), plus up to two alternatives.`, [await sheet(clip)], { type: 'object', additionalProperties: false, properties: { guess: { type: 'string' }, alternatives: { type: 'array', items: { type: 'string' } } }, required: ['guess', 'alternatives'] });
    saveCache();
  }
  const g = String(cache[key].guess ?? '');
  return { guess: g, correct: MOVES[id].guess.test(g) };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const ms = (x: number) => (Number.isFinite(x) ? (x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(1)} s`) : '–');
const hard = (clip: HumanoidClip, d: SequenceDecision) => runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);

/** The reference-aware judge itself (judge/reference.ts) on a clip, against the card. */
async function refJudge(card: PlanAnchor['card'], prompt: string, clip: HumanoidClip): Promise<number | undefined> {
  const key = hash('anchor-refjudge-v1', card.id, clip.id);
  if (!cache[key]) {
    if (!has('--yes')) return undefined;
    const { runMoveReference } = await import('../src/humanoid/judge/reference.js');
    const r = await runMoveReference({ card, prompt, sheetPng: await sheet(clip) });
    spent += r.costUsd;
    cache[key] = { score: r.score, p: r.p };
    saveCache();
  }
  return cache[key].score;
}

async function judge() {
  const rec = read(`${OUT}/${val('--file') ?? 'record.json'}`, { items: [] as Item[] });
  const tag = val('--tag') ? `-${val('--tag')}` : '';
  const e20 = read(`${OUT}/eval20.json`, { items: [] as { id: string; prompt: string; detected: boolean; moveId: string; pNamed: number; detectMs: number; before?: Run; after?: Run }[] });
  const lat = read<Record<string, any>>(`${OUT}/latency.json`, {});
  const store = new CardStore();
  const lines: string[] = ['# Signature-move anchoring eval', '', `Generated ${new Date().toISOString()} by scripts/anchor-eval.ts (seed ${SEED}, ScriptWriter fast, Decisions API staging).`, ''];
  const json: Record<string, unknown> = {};
  const rows: string[] = [];
  const agg = { looks: { b: [] as number[], a: [] as number[], s: [] as number[] }, blind: { b: 0, a: 0, s: 0, n: 0, ns: 0 }, pair: { a: 0, b: 0, tie: 0 }, pairSc: { a: 0, b: 0, tie: 0 }, real: { b: [] as number[], a: [] as number[], s: [] as number[] }, hard: { b: 0, a: 0, s: 0 }, ref: { b: [] as number[], a: [] as number[], s: [] as number[] }, lat: { b: [] as number[], a: [] as number[], anchor: [] as number[], sc: [] as number[] } };
  const items = rec.items.filter((x) => x.before && x.after);
  for (const it of items) {
    const anchor = planAnchor(it.after!.decision.plan);
    const card = anchor?.card ?? store.get(MOVE_CATALOG.find((m) => m.patterns.some((re) => re.test(it.prompt)))?.id ?? '');
    const cb = compile(it.before!.decision), ca = compile(it.after!.decision);
    const cs = it.afterSc ? compile(it.afterSc.decision) : undefined;
    const [lb, la, ls] = [await looksLike(it.id, cb), await looksLike(it.id, ca), cs ? await looksLike(it.id, cs) : undefined];
    const [bb, ba, bs] = [await blind(it.id, cb), await blind(it.id, ca), cs ? await blind(it.id, cs) : undefined];
    const pw = await pairwise(it.id, cb, ca);
    const pws = cs ? await pairwise(it.id, ca, cs) : undefined;
    const [rb, ra, rs] = card ? [await refJudge(card, it.prompt, cb), await refJudge(card, it.prompt, ca), cs ? await refJudge(card, it.prompt, cs) : undefined] : [];
    if (lb !== undefined) agg.looks.b.push(lb);
    if (la !== undefined) agg.looks.a.push(la);
    if (ls !== undefined) agg.looks.s.push(ls);
    if (bb && ba) { agg.blind.n++; agg.blind.b += +bb.correct; agg.blind.a += +ba.correct; }
    if (bs) { agg.blind.ns++; agg.blind.s += +bs.correct; }
    if (pw) agg.pair[pw.winner === 'b' ? 'a' : pw.winner === 'a' ? 'b' : 'tie']++;
    if (pws) agg.pairSc[pws.winner === 'b' ? 'a' : pws.winner === 'a' ? 'b' : 'tie']++;
    const realB = judgeRealism(cb).score, realA = judgeRealism(ca).score, realS = cs ? judgeRealism(cs).score : NaN;
    agg.real.b.push(realB); agg.real.a.push(realA); if (cs) agg.real.s.push(realS);
    const hb = hard(cb, it.before!.decision), ha = hard(ca, it.after!.decision), hs = cs ? hard(cs, it.afterSc!.decision) : [];
    agg.hard.b += hb.length ? 1 : 0; agg.hard.a += ha.length ? 1 : 0; agg.hard.s += hs.length ? 1 : 0;
    if (rb !== undefined) agg.ref.b.push(rb);
    if (ra !== undefined) agg.ref.a.push(ra);
    if (rs !== undefined) agg.ref.s.push(rs);
    if (it.ms.before) agg.lat.b.push(it.ms.before);
    if (it.ms.after) agg.lat.a.push(it.ms.after);
    if (anchor) agg.lat.anchor.push(anchor.latencyMs.total);
    if (it.afterSc) agg.lat.sc.push(it.afterSc.ms);
    if (has('--yes') || existsSync(`${OUT}/pairs/${it.id}${tag}.png`)) await strip(`${it.id}${tag}`, [{ d: it.before!.decision, clip: cb }, { d: it.after!.decision, clip: ca }, ...(cs ? [{ d: it.afterSc!.decision, clip: cs }] : [])]);
    const v = anchor?.validation;
    rows.push(`| ${it.id} | ${anchor ? `${anchor.card.id}${anchor.cardCached ? '' : ' (written)'}` : '**none**'} | ${v ? `${f2(v.before?.score ?? v.score)}${v.repaired ? ` → ${f2(v.score)}` : ''}${v.pass ? ' ✓' : ''}` : '–'} | ${anchor?.staged?.length ?? 0} | ${lb ?? '–'} → ${la ?? '–'}${cs ? ` → ${ls ?? '–'}` : ''} | ${bb ? `${bb.correct ? '✓' : '✗'} ${bb.guess.slice(0, 22)}` : '–'} | ${ba ? `${ba.correct ? '✓' : '✗'} ${ba.guess.slice(0, 22)}` : '–'} | ${bs ? `${bs.correct ? '✓' : '✗'} ${bs.guess.slice(0, 22)}` : '–'} | ${pw ? (pw.winner === 'b' ? 'after' : pw.winner === 'a' ? 'before' : 'tie') : '–'} | ${pws ? (pws.winner === 'b' ? '+sc' : pws.winner === 'a' ? 'after' : 'tie') : '–'} | ${f2(rb ?? NaN)} → ${f2(ra ?? NaN)}${cs ? ` → ${f2(rs ?? NaN)}` : ''} | ${f2(realB)} → ${f2(realA)}${cs ? ` → ${f2(realS)}` : ''} | ${hb.length} / ${ha.length}${cs ? ` / ${hs.length}` : ''} |`);
    json[it.id] = { anchor: anchor ? { card: anchor.card.id, validation: v?.score, staged: anchor.staged } : null, looks: [lb, la, ls], blind: [bb, ba, bs], pair: pw?.winner, pairSc: pws?.winner, ref: [rb, ra, rs], realism: [realB, realA, realS], hard: [hb, ha, hs] };
  }
  lines.push(`## Named-move prompts (${items.length})`, '',
    'before = anchoring off; after = anchoring on (detect -> card -> anchored script -> validate/repair -> card staging); +sc = after, then self-correct 2 rounds verified against the card (reference images allowed). Same seed. ' +
    '"looks like" = a VLM (GPT vision) given an INDEPENDENT description of the move (written for this eval, not the card): 1-5. Blind = the VLM names the move from the contact sheet without being told (top-1, regex on its answer). ' +
    'Pairwise = "which looks more like <move>?" both orders, inconsistent = tie. Move judge = our reference-aware check (judge/reference.ts, told the CARD: biased toward the card, shown for calibration).', '',
    '| prompt | card | script validation | beats staged | looks like (1-5) b → a → sc | blind before | blind after | blind +sc | pairwise b vs a | pairwise a vs sc | move judge b → a → sc | realism b → a → sc | Tier 1 hard fails b / a / sc |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows, '');
  lines.push('| metric | before | after | after + self-correct |', '|---|---|---|---|',
    `| looks like the real move (independent VLM, 1-5) mean | ${f2(mean(agg.looks.b))} | ${f2(mean(agg.looks.a))} | ${f2(mean(agg.looks.s))} |`,
    `| looks like >= 4 (clearly recognisable) | ${agg.looks.b.filter((x) => x >= 4).length}/${agg.looks.b.length} | ${agg.looks.a.filter((x) => x >= 4).length}/${agg.looks.a.length} | ${agg.looks.s.filter((x) => x >= 4).length}/${agg.looks.s.length} |`,
    `| blind recognisability (top-1) | ${agg.blind.b}/${agg.blind.n} | ${agg.blind.a}/${agg.blind.n} | ${agg.blind.s}/${agg.blind.ns} |`,
    `| move judge (reference-aware, card) mean | ${f2(mean(agg.ref.b))} | ${f2(mean(agg.ref.a))} | ${f2(mean(agg.ref.s))} |`,
    `| realism (tree model) mean | ${f2(mean(agg.real.b))} | ${f2(mean(agg.real.a))} | ${f2(mean(agg.real.s))} |`,
    `| prompts with a Tier 1 hard fail | ${agg.hard.b} | ${agg.hard.a} | ${agg.hard.s} |`,
    `| end-to-end run latency p50 / p95 | ${ms(pct(agg.lat.b, 50))} / ${ms(pct(agg.lat.b, 95))} | ${ms(pct(agg.lat.a, 50))} / ${ms(pct(agg.lat.a, 95))} | + self-correct p50 ${ms(pct(agg.lat.sc, 50))} |`, '',
    `Pairwise "which looks more like <move>?" before vs after: after wins ${agg.pair.a}, before wins ${agg.pair.b}, tie ${agg.pair.tie}. after vs after+self-correct: +sc wins ${agg.pairSc.a}, after wins ${agg.pairSc.b}, tie ${agg.pairSc.tie}.`, '',
    `Anchoring step latency (detect + card + anchored writer + validation/repair) p50 ${ms(pct(agg.lat.anchor, 50))}, p95 ${ms(pct(agg.lat.anchor, 95))}.`, '');
  json.summary = agg;

  if (lat.detect) {
    lines.push('## Card step latency', '', '| step | p50 | p95 | n |', '|---|---|---|---|',
      `| detection (Decisions API) | ${ms(pct(lat.detect, 50))} | ${ms(pct(lat.detect, 95))} | ${lat.detect.length} |`,
      `| detection (in-process cache) | ${ms(pct(lat.detectCached, 50))} | ${ms(pct(lat.detectCached, 95))} | ${lat.detectCached.length} |`,
      `| card: cache hit (seeded, disk) | ${ms(pct(lat.hit, 50))} | ${ms(pct(lat.hit, 95))} | ${lat.hit.length} |`,
      `| card: cache miss (card writer) | ${ms(pct(lat.miss, 50))} | ${ms(pct(lat.miss, 95))} | ${lat.miss.length} |`,
      `| uncatalogued move ("${lat.other?.prompt}" -> ${lat.other?.id ?? 'not detected'}): detect + write | ${ms(lat.other?.ms)} | | 1 |`, '');
  }

  const e = e20.items;
  if (e.length) {
    const fired = e.filter((x) => x.detected);
    lines.push('## No-regression set (eval20)', '', `Detector fired on ${fired.length}/${e.length}: ${fired.map((x) => `"${x.prompt}" -> ${x.moveId} (P ${f2(x.pNamed)})`).join('; ') || 'none'}. On every other prompt the pipeline is unchanged except the detection call (p50 ${ms(pct(e.map((x) => x.detectMs), 50))}; the writer, staging and judge paths are byte-identical without an anchor).`, '');
    const both = fired.filter((x) => x.before && x.after);
    if (both.length) {
      lines.push('| prompt | card | realism b → a | Tier 1 hard fails b / a | looks like the prompt (VLM 1-5) b → a |', '|---|---|---|---|---|');
      for (const x of both) {
        const cb = compile(x.before!.decision), ca = compile(x.after!.decision);
        const k = hash('anchor-e20-v1', x.prompt, cb.id, ca.id);
        if (!cache[k] && has('--yes')) {
          const schema = { type: 'object', additionalProperties: false, properties: { score: { type: 'integer', enum: [1, 2, 3, 4, 5] } }, required: ['score'] };
          cache[k] = { b: (await vision<{ score: number }>('e20', `${SHEET_NOTE}\nHow well does it show "${x.prompt}"? 1-5`, [await sheet(cb)], schema)).score, a: (await vision<{ score: number }>('e20', `${SHEET_NOTE}\nHow well does it show "${x.prompt}"? 1-5`, [await sheet(ca)], schema)).score };
          saveCache();
        }
        lines.push(`| ${x.prompt} | ${planAnchor(x.after!.decision.plan)?.card.id ?? '–'} | ${f2(judgeRealism(cb).score)} → ${f2(judgeRealism(ca).score)} | ${hard(cb, x.before!.decision).length} / ${hard(ca, x.after!.decision).length} | ${cache[k]?.b ?? '–'} → ${cache[k]?.a ?? '–'} |`);
      }
      lines.push('');
    }
    json.eval20 = e.map((x) => ({ id: x.id, prompt: x.prompt, detected: x.detected, moveId: x.moveId, pNamed: x.pNamed }));
  }
  lines.push(`Judging spend this run: $${spent.toFixed(3)}. Strips: out/anchor/pairs/<id>.png (rows: before, after, after + self-correct; one frame per beat key moment).`);
  writeFileSync(`${OUT}/report${tag}.md`, lines.join('\n'));
  writeFileSync(`${OUT}/report${tag}.json`, JSON.stringify(json, null, 1));
  console.log(lines.join('\n'));
  if (capP) await (await capP).close();
}

if (cmd === 'seed') await seed();
else if (cmd === 'record') await record();
else if (cmd === 'eval20') await eval20();
else if (cmd === 'latency') await latency();
else if (cmd === 'refs') await refs();
else if (cmd === 'judge') await judge();
else console.log('usage: anchor-eval.ts seed|record|eval20|latency|refs|judge');
process.exit(0);
